/**
 * OrbitalClient — the single object an app talks to.
 *
 * Owns: which signer is active, session persistence, restore, and the event
 * stream a UI subscribes to. App code asks for `client.signer` and never
 * branches on login method; that branching is the duplication Orbital exists to
 * delete.
 */

import { ConcurrencyLimiter, DEFAULT_TIMEOUTS, type TimeoutConfig } from './async.js';
import { OrbitalError, normalizeError } from './errors.js';
import { DEFAULT_PAIRING_RELAYS } from './relays.js';
import { Nip07Signer, hasNip07 } from './signers/nip07.js';
import { Nip46Signer } from './signers/nip46.js';
import { NsecSigner } from './signers/nsec.js';
import { SessionStore, consoleLogger, defaultStorage, silentLogger } from './storage.js';
import type {
  ConnectResult,
  Logger,
  OrbitalConfig,
  OrbitalSession,
  OrbitalSigner,
  PairingHandle,
  StageEvent,
  StorageAdapter,
} from './types.js';

const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

export interface OrbitalEvents {
  stage: StageEvent;
  authUrl: string;
  connected: ConnectResult;
  disconnected: void;
  error: OrbitalError;
}

type Listener<K extends keyof OrbitalEvents> = (payload: OrbitalEvents[K]) => void;

export class OrbitalClient {
  readonly config: Required<Pick<OrbitalConfig, 'appName'>> & OrbitalConfig;

  private readonly timeouts: TimeoutConfig;
  private readonly logger: Logger;
  private readonly storage: StorageAdapter;
  private readonly sessions: SessionStore;
  private readonly limiter: ConcurrencyLimiter;
  private readonly listeners = new Map<keyof OrbitalEvents, Set<Listener<never>>>();

  private activeSigner: OrbitalSigner | null = null;
  private activeSession: OrbitalSession | null = null;
  private connecting = false;

  constructor(config: OrbitalConfig) {
    if (!config?.appName) {
      throw new OrbitalError('INVALID_INPUT', 'OrbitalClient requires an appName');
    }
    this.config = config;
    this.timeouts = { ...DEFAULT_TIMEOUTS, ...(config.timeouts ?? {}) };
    this.logger = config.logger ?? silentLogger;
    this.storage = config.storage ?? defaultStorage(this.logger);
    this.sessions = new SessionStore(
      this.storage,
      config.storagePrefix ?? 'orbital',
      config.sessionMaxAge ?? SEVEN_DAYS,
      this.logger,
    );
    this.limiter = new ConcurrencyLimiter(config.maxConcurrentCrypt ?? 3);
  }

  // --- state ---------------------------------------------------------------

  get signer(): OrbitalSigner | null {
    return this.activeSigner;
  }

  get session(): OrbitalSession | null {
    return this.activeSession;
  }

  get pubkey(): string | null {
    return this.activeSession?.pubkey ?? null;
  }

  get isConnected(): boolean {
    return this.activeSigner !== null;
  }

  get isConnecting(): boolean {
    return this.connecting;
  }

  /** Throws instead of returning null, for call sites that require a signer. */
  requireSigner(): OrbitalSigner {
    if (!this.activeSigner) {
      throw new OrbitalError('NOT_CONNECTED', 'No signer is connected');
    }
    return this.activeSigner;
  }

  hasSavedSession(): boolean {
    return this.sessions.load() !== null;
  }

  // --- events --------------------------------------------------------------

  on<K extends keyof OrbitalEvents>(event: K, listener: Listener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as Listener<never>);
    return () => set?.delete(listener as Listener<never>);
  }

  private emit<K extends keyof OrbitalEvents>(event: K, payload: OrbitalEvents[K]): void {
    for (const listener of this.listeners.get(event) ?? []) {
      try {
        (listener as Listener<K>)(payload);
      } catch (error) {
        this.logger.warn('listener threw', error);
      }
    }
  }

  private get signerOptions() {
    return {
      timeouts: this.timeouts,
      logger: this.logger,
      limiter: this.limiter,
      ...(this.config.perms ? { perms: this.config.perms } : {}),
      onStage: (event: StageEvent) => {
        this.emit('stage', event);
        if (event.authUrl) this.emit('authUrl', event.authUrl);
      },
    };
  }

  // --- connect -------------------------------------------------------------

  /** Connect a NIP-46 signer from a bunker:// URL or a NIP-05 address. */
  async connectBunker(input: string): Promise<ConnectResult> {
    return this.runConnect(async () => {
      const signer = await Nip46Signer.connect(input, this.signerOptions);
      const pubkey = await signer.getPublicKey();
      return this.adopt(signer, {
        type: 'nip46',
        pubkey,
        bunkerPointer: signer.pointer,
        clientSecretKey: signer.clientSecretKeyHex,
        createdAt: Date.now(),
      });
    });
  }

  /**
   * Begin QR pairing. Returns immediately with the URI to display; await
   * `handle.completed` for the result.
   *
   * This is the flow that works with on-device iOS signers, because the client
   * chooses reachable public relays instead of trusting a bunker URL that may
   * advertise 127.0.0.1.
   */
  startPairing(): PairingHandle {
    const pairing = Nip46Signer.createPairingUri({
      appName: this.config.appName,
      ...(this.resolveAppUrl() ? { appUrl: this.resolveAppUrl() as string } : {}),
      ...(this.config.appImage ? { appImage: this.config.appImage } : {}),
      ...(this.config.perms ? { perms: this.config.perms } : {}),
      relays: this.config.pairingRelays ?? [...DEFAULT_PAIRING_RELAYS],
    });

    const controller = new AbortController();

    const completed = this.runConnect(async () => {
      const signer = await Nip46Signer.awaitPairing(
        { uri: pairing.uri, clientSecretKey: pairing.clientSecretKey, relays: pairing.relays },
        { ...this.signerOptions, signal: controller.signal },
      );
      const pubkey = await signer.getPublicKey();
      return this.adopt(signer, {
        type: 'nip46',
        pubkey,
        bunkerPointer: signer.pointer,
        clientSecretKey: signer.clientSecretKeyHex,
        createdAt: Date.now(),
      });
    });

    return {
      uri: pairing.uri,
      completed,
      cancel: () => controller.abort(),
    };
  }

  /** Connect the browser extension. */
  async connectExtension(options: { wait?: boolean } = {}): Promise<ConnectResult> {
    return this.runConnect(async () => {
      const signer = await Nip07Signer.create({
        timeouts: this.timeouts,
        logger: this.logger,
        ...(options.wait === false ? { wait: false as const } : {}),
      });
      const pubkey = await signer.getPublicKey();
      return this.adopt(signer, { type: 'nip07', pubkey, createdAt: Date.now() });
    });
  }

  /**
   * Connect with a local secret key.
   *
   * Not persisted: `restore()` will never bring an nsec session back, by design.
   */
  async connectNsec(input: string): Promise<ConnectResult> {
    return this.runConnect(async () => {
      const signer = NsecSigner.fromString(input);
      const pubkey = await signer.getPublicKey();
      return this.adopt(signer, { type: 'nsec', pubkey, createdAt: Date.now() }, { persist: false });
    });
  }

  static extensionAvailable(): boolean {
    return hasNip07();
  }

  // --- restore / disconnect ------------------------------------------------

  /**
   * Rebuild the previous session, or return null if there is nothing usable.
   *
   * Resolves rather than throwing on failure — a failed restore is a normal
   * "you're logged out" state, not an error to surface. A bad session is cleared
   * so it cannot wedge every subsequent page load.
   */
  async restore(): Promise<ConnectResult | null> {
    const saved = this.sessions.load();
    if (!saved) return null;

    try {
      if (saved.type === 'nip46') {
        if (!saved.bunkerPointer || !saved.clientSecretKey) {
          throw new OrbitalError('INVALID_INPUT', 'Saved session is missing bunker details');
        }
        const signer = await Nip46Signer.restore(
          saved.bunkerPointer,
          Nip46Signer.parseClientSecretKey(saved.clientSecretKey),
          this.signerOptions,
        );
        return this.adopt(signer, saved);
      }

      if (saved.type === 'nip07') {
        const signer = await Nip07Signer.create({
          timeouts: this.timeouts,
          logger: this.logger,
        });
        const pubkey = await signer.getPublicKey();
        // A different key in the extension means a different user; trust the
        // extension over the stored value.
        return this.adopt(signer, { ...saved, pubkey });
      }

      // nsec is never persisted, so reaching here means a stale record.
      this.sessions.clear();
      return null;
    } catch (error) {
      const normalized = normalizeError(error);
      this.logger.warn('session restore failed', normalized.code, normalized.message);
      this.sessions.clear();
      this.activeSigner = null;
      this.activeSession = null;
      return null;
    }
  }

  async disconnect(options: { forget?: boolean } = {}): Promise<void> {
    const signer = this.activeSigner;
    this.activeSigner = null;
    this.activeSession = null;

    if (signer) {
      // Always close: leaving the subscription open leaks a socket and a relay
      // pool for the rest of the page's life.
      try {
        await signer.close();
      } catch (error) {
        this.logger.debug('error closing signer', error);
      }
    }

    if (options.forget !== false) this.sessions.clear();
    this.emit('disconnected', undefined as never);
  }

  // --- internals -----------------------------------------------------------

  private async runConnect(task: () => Promise<ConnectResult>): Promise<ConnectResult> {
    if (this.connecting) {
      throw new OrbitalError('INVALID_INPUT', 'A connection attempt is already in progress');
    }
    this.connecting = true;
    try {
      const result = await task();
      this.emit('connected', result);
      return result;
    } catch (error) {
      const normalized = normalizeError(error);
      this.emit('error', normalized);
      throw normalized;
    } finally {
      this.connecting = false;
    }
  }

  private adopt(
    signer: OrbitalSigner,
    session: OrbitalSession,
    options: { persist?: boolean } = {},
  ): ConnectResult {
    this.activeSigner = signer;
    this.activeSession = session;
    if (options.persist !== false) this.sessions.save(session);
    return { signer, session, pubkey: session.pubkey };
  }

  private resolveAppUrl(): string | undefined {
    if (this.config.appUrl) return this.config.appUrl;
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin;
    }
    return undefined;
  }
}

export { consoleLogger, silentLogger };
