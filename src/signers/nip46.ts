/**
 * NIP-46 remote signer (bunker).
 *
 * Built on nostr-tools' `BunkerSigner` rather than NDK's `NDKNip46Signer`. Two
 * of the four apps surveyed migrated off NDK for the same reason: its
 * `blockUntilReady()` has no timeout, no relay pre-connect and no diagnostic,
 * and its `sendRequest` returns a promise that never settles — results arrive
 * only by callback. nostr-tools gives real promises, plus `ping()`, `fromURI()`
 * and `onauth` support.
 */

import { generateSecretKey, getPublicKey } from 'nostr-tools';
import {
  BunkerSigner,
  createNostrConnectURI,
  parseBunkerInput,
  type BunkerPointer,
  type BunkerSignerParams,
} from 'nostr-tools/nip46';
import { bytesToHex, hexToBytes } from 'nostr-tools/utils';
import type { EventTemplate, VerifiedEvent } from 'nostr-tools';

import { DEFAULT_TIMEOUTS, ConcurrencyLimiter, guard, type TimeoutConfig } from '../async.js';
import { OrbitalError, normalizeError } from '../errors.js';
import { assertRelaysReachable, DEFAULT_PAIRING_RELAYS, dedupeRelays } from '../relays.js';
import type {
  EncryptionScheme,
  Logger,
  OrbitalSigner,
  SignerType,
  StageEvent,
} from '../types.js';

/** NIP-44 caps plaintext at 65535 bytes; leave room for the RPC envelope. */
export const NIP46_PAYLOAD_LIMIT = 60_000;

export interface Nip46Options {
  timeouts?: TimeoutConfig;
  logger?: Logger;
  limiter?: ConcurrencyLimiter;
  onStage?: (event: StageEvent) => void;
  onAuthUrl?: (url: string) => void;
  /** Requested up front so the signer can grant everything in one prompt. */
  perms?: string[];
}

interface Nip46Internal {
  bunker: BunkerSigner;
  pointer: BunkerPointer;
  clientSecretKey: Uint8Array;
}

export class Nip46Signer implements OrbitalSigner {
  readonly type: SignerType = 'nip46';

  private readonly timeouts: TimeoutConfig;
  private readonly logger?: Logger;
  private readonly limiter: ConcurrencyLimiter;
  private cachedPubkey: string | null = null;
  private closed = false;

  private constructor(
    private readonly internal: Nip46Internal,
    options: Nip46Options,
  ) {
    this.timeouts = options.timeouts ?? DEFAULT_TIMEOUTS;
    this.logger = options.logger;
    this.limiter = options.limiter ?? new ConcurrencyLimiter(3);
  }

  // --- factories -----------------------------------------------------------

  /**
   * Connect using a bunker:// URL or a name@domain NIP-05 address.
   *
   * `parseBunkerInput` resolves NIP-05 for free — a capability every surveyed
   * app had available and hid behind a `startsWith('bunker://')` check.
   */
  static async connect(
    input: string,
    options: Nip46Options & { clientSecretKey?: Uint8Array } = {},
  ): Promise<Nip46Signer> {
    const { onStage, logger } = options;

    onStage?.({ stage: 'parsing' });
    const pointer = await parseBunkerInput(input.trim());
    if (!pointer) {
      throw new OrbitalError(
        'INVALID_INPUT',
        'Could not parse that as a bunker:// URL or NIP-05 address',
      );
    }

    const relays = dedupeRelays(pointer.relays ?? []);
    // Fail before any I/O when the relays cannot work from this page, so the
    // user gets a cause instead of "All promises were rejected".
    onStage?.({ stage: 'checking-relays' });
    assertRelaysReachable(relays);

    const clientSecretKey = options.clientSecretKey ?? generateSecretKey();
    const bunker = BunkerSigner.fromBunker(
      clientSecretKey,
      { ...pointer, relays },
      buildParams(options),
    );

    try {
      onStage?.({ stage: 'awaiting-approval' });
      await guard(
        bunker.connect(),
        options.timeouts?.connect ?? DEFAULT_TIMEOUTS.connect,
        'APPROVAL_TIMEOUT',
        'Signer approval',
        { relays },
      );
    } catch (error) {
      // Don't leak the kind-24133 subscription on a failed handshake.
      await safeClose(bunker, logger);
      throw error;
    }

    const signer = new Nip46Signer(
      { bunker, pointer: { ...pointer, relays }, clientSecretKey },
      options,
    );

    try {
      onStage?.({ stage: 'fetching-pubkey' });
      signer.cachedPubkey = await guard(
        bunker.getPublicKey(),
        options.timeouts?.publicKey ?? DEFAULT_TIMEOUTS.publicKey,
        'APPROVAL_TIMEOUT',
        'Signer public key',
        { relays },
      );
    } catch (error) {
      await safeClose(bunker, logger);
      throw error;
    }

    onStage?.({ stage: 'ready' });
    return signer;
  }

  /**
   * Build a nostrconnect:// URI for QR pairing.
   *
   * The client picks the relays here, which is why this flow works with
   * on-device signers whose bunker:// URLs advertise an unreachable
   * 127.0.0.1 relay.
   */
  static createPairingUri(config: {
    appName: string;
    appUrl?: string;
    appImage?: string;
    perms?: string[];
    relays?: string[];
  }): { uri: string; clientSecretKey: Uint8Array; secret: string; relays: string[] } {
    const clientSecretKey = generateSecretKey();
    const clientPubkey = getPublicKey(clientSecretKey);
    // 128 bits of the hex encoding is ample for a one-time handshake matcher.
    const secret = bytesToHex(generateSecretKey()).slice(0, 32);
    const relays = dedupeRelays(config.relays ?? [...DEFAULT_PAIRING_RELAYS]);

    const uri = createNostrConnectURI({
      clientPubkey,
      relays,
      secret,
      name: config.appName,
      ...(config.appUrl ? { url: config.appUrl } : {}),
      ...(config.appImage ? { image: config.appImage } : {}),
      ...(config.perms?.length ? { perms: config.perms } : {}),
    });

    return { uri, clientSecretKey, secret, relays };
  }

  /** Wait for a signer to complete a nostrconnect:// handshake. */
  static async awaitPairing(
    pairing: { uri: string; clientSecretKey: Uint8Array; relays: string[] },
    options: Nip46Options & { signal?: AbortSignal } = {},
  ): Promise<Nip46Signer> {
    const { onStage } = options;
    const maxWait = options.timeouts?.pairing ?? DEFAULT_TIMEOUTS.pairing;

    onStage?.({ stage: 'awaiting-approval' });

    let bunker: BunkerSigner;
    try {
      bunker = await BunkerSigner.fromURI(
        pairing.clientSecretKey,
        pairing.uri,
        buildParams(options),
        maxWait,
      );
    } catch (error) {
      if (options.signal?.aborted) {
        throw new OrbitalError('CANCELLED', 'Pairing canceled');
      }
      const normalized = normalizeError(error, { relays: pairing.relays });
      // fromURI's own expiry is a pairing timeout, not an approval timeout.
      if (normalized.code === 'APPROVAL_TIMEOUT') {
        throw new OrbitalError('PAIRING_TIMEOUT', normalized.message, {
          relays: pairing.relays,
          timeoutMs: maxWait,
        });
      }
      throw normalized;
    }

    // The consumer may have given up while the handshake was completing; close
    // rather than leaving a live subscription behind.
    if (options.signal?.aborted) {
      await safeClose(bunker, options.logger);
      throw new OrbitalError('CANCELLED', 'Pairing canceled');
    }

    // Use the relays the signer actually settled on: fromURI runs switchRelays()
    // internally, so bunker.bp.relays can differ from what we advertised. A
    // hardcoded list here is how sessions break when a relay dies.
    const pointer: BunkerPointer = {
      pubkey: bunker.bp.pubkey,
      relays: dedupeRelays(bunker.bp.relays ?? pairing.relays),
      // The nostrconnect secret is a one-time matcher; reconnects identify us
      // by client pubkey, so persisting it would be misleading.
      secret: null,
    };

    const signer = new Nip46Signer(
      { bunker, pointer, clientSecretKey: pairing.clientSecretKey },
      options,
    );

    try {
      onStage?.({ stage: 'fetching-pubkey' });
      signer.cachedPubkey = await guard(
        bunker.getPublicKey(),
        options.timeouts?.publicKey ?? DEFAULT_TIMEOUTS.publicKey,
        'APPROVAL_TIMEOUT',
        'Signer public key',
        { relays: pointer.relays },
      );
    } catch (error) {
      await safeClose(bunker, options.logger);
      throw error;
    }

    onStage?.({ stage: 'ready' });
    return signer;
  }

  /**
   * Rebuild a signer from a persisted session.
   *
   * Deliberately does NOT call connect(): the remote signer already remembers
   * this client keypair, and re-sending connect with a fresh secret is rejected
   * by some signers (Primal). A ping is used as a soft liveness probe, and its
   * failure is tolerated because not every signer implements ping.
   */
  static async restore(
    pointer: BunkerPointer,
    clientSecretKey: Uint8Array,
    options: Nip46Options = {},
  ): Promise<Nip46Signer> {
    const relays = dedupeRelays(pointer.relays ?? []);
    assertRelaysReachable(relays);

    const bunker = BunkerSigner.fromBunker(
      clientSecretKey,
      { ...pointer, relays },
      buildParams(options),
    );

    try {
      await guard(
        bunker.ping(),
        options.timeouts?.ping ?? DEFAULT_TIMEOUTS.ping,
        'APPROVAL_TIMEOUT',
        'Signer ping',
        { relays },
      );
    } catch (error) {
      options.logger?.debug('ping failed during restore; continuing anyway', error);
    }

    return new Nip46Signer({ bunker, pointer: { ...pointer, relays }, clientSecretKey }, options);
  }

  // --- session -------------------------------------------------------------

  get pointer(): BunkerPointer {
    return this.internal.pointer;
  }

  get clientSecretKeyHex(): string {
    return bytesToHex(this.internal.clientSecretKey);
  }

  static parseClientSecretKey(hex: string): Uint8Array {
    return hexToBytes(hex);
  }

  /** Escape hatch for advanced use (sendRequest, create_account, …). */
  get bunkerSigner(): BunkerSigner {
    return this.internal.bunker;
  }

  // --- OrbitalSigner -------------------------------------------------------

  async getPublicKey(): Promise<string> {
    if (this.cachedPubkey) return this.cachedPubkey;
    this.assertOpen();
    this.cachedPubkey = await this.call(
      () => this.internal.bunker.getPublicKey(),
      this.timeouts.publicKey,
      'APPROVAL_TIMEOUT',
      'Signer public key',
    );
    return this.cachedPubkey;
  }

  async signEvent(event: EventTemplate): Promise<VerifiedEvent> {
    this.assertOpen();
    this.assertPayloadSize(JSON.stringify(event).length);
    return this.call(
      () => this.internal.bunker.signEvent(event),
      this.timeouts.sign,
      'SIGN_TIMEOUT',
      'Event signing',
    );
  }

  async nip44Encrypt(pubkey: string, plaintext: string): Promise<string> {
    this.assertOpen();
    this.assertPayloadSize(plaintext.length);
    return this.call(
      () => this.internal.bunker.nip44Encrypt(pubkey, plaintext),
      this.timeouts.crypt,
      'ENCRYPT_TIMEOUT',
      'NIP-44 encrypt',
    );
  }

  async nip44Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    this.assertOpen();
    return this.call(
      () => this.internal.bunker.nip44Decrypt(pubkey, ciphertext),
      this.timeouts.crypt,
      'DECRYPT_TIMEOUT',
      'NIP-44 decrypt',
    );
  }

  async nip04Encrypt(pubkey: string, plaintext: string): Promise<string> {
    this.assertOpen();
    this.assertPayloadSize(plaintext.length);
    return this.call(
      () => this.internal.bunker.nip04Encrypt(pubkey, plaintext),
      this.timeouts.crypt,
      'ENCRYPT_TIMEOUT',
      'NIP-04 encrypt',
    );
  }

  async nip04Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    this.assertOpen();
    return this.call(
      () => this.internal.bunker.nip04Decrypt(pubkey, ciphertext),
      this.timeouts.crypt,
      'DECRYPT_TIMEOUT',
      'NIP-04 decrypt',
    );
  }

  /** NIP-44 preferred, NIP-04 as fallback when the signer denies or lacks it. */
  async encrypt(pubkey: string, plaintext: string, scheme?: EncryptionScheme): Promise<string> {
    if (scheme === 'nip04') return this.nip04Encrypt(pubkey, plaintext);
    if (scheme === 'nip44') return this.nip44Encrypt(pubkey, plaintext);
    try {
      return await this.nip44Encrypt(pubkey, plaintext);
    } catch (error) {
      if (!isSchemeFallbackWorthy(error)) throw error;
      this.logger?.debug('nip44 encrypt unavailable, falling back to nip04', error);
      return this.nip04Encrypt(pubkey, plaintext);
    }
  }

  async decrypt(pubkey: string, ciphertext: string, scheme?: EncryptionScheme): Promise<string> {
    if (scheme === 'nip04') return this.nip04Decrypt(pubkey, ciphertext);
    if (scheme === 'nip44') return this.nip44Decrypt(pubkey, ciphertext);
    // The '?iv=' marker is how NIP-04 payloads identify themselves.
    if (ciphertext.includes('?iv=')) return this.nip04Decrypt(pubkey, ciphertext);
    try {
      return await this.nip44Decrypt(pubkey, ciphertext);
    } catch (error) {
      if (!isSchemeFallbackWorthy(error)) throw error;
      this.logger?.debug('nip44 decrypt failed, trying nip04', error);
      return this.nip04Decrypt(pubkey, ciphertext);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await safeClose(this.internal.bunker, this.logger);
  }

  // --- internals -----------------------------------------------------------

  /** Every remote call goes through the limiter and a timeout. */
  private call<T>(
    task: () => Promise<T>,
    timeoutMs: number,
    code: Parameters<typeof guard>[2],
    label: string,
  ): Promise<T> {
    return this.limiter.run(() =>
      guard(task(), timeoutMs, code, label, { relays: this.internal.pointer.relays }),
    );
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new OrbitalError('NOT_CONNECTED', 'This signer has been closed');
    }
  }

  private assertPayloadSize(size: number): void {
    if (size > NIP46_PAYLOAD_LIMIT) {
      throw new OrbitalError(
        'EVENT_TOO_LARGE',
        `Payload of ${size} bytes exceeds the NIP-46 transport limit`,
        { size, limit: NIP46_PAYLOAD_LIMIT },
      );
    }
  }
}

function buildParams(options: Nip46Options): BunkerSignerParams {
  return {
    onauth: (url: string) => {
      options.logger?.debug('signer requested authorization', url);
      options.onStage?.({ stage: 'auth-url', authUrl: url });
      options.onAuthUrl?.(url);
    },
  };
}

async function safeClose(bunker: BunkerSigner, logger?: Logger): Promise<void> {
  try {
    await bunker.close();
  } catch (error) {
    logger?.debug('error closing bunker signer', error);
  }
}

/**
 * Only fall back to the other encryption scheme for capability failures. A
 * timeout or an unreachable relay means the signer never answered, and retrying
 * with a different method just doubles the wait.
 */
function isSchemeFallbackWorthy(error: unknown): boolean {
  if (OrbitalError.is(error)) {
    return error.code === 'PERMISSION_DENIED' || error.code === 'UNKNOWN';
  }
  return true;
}
