import type { EventTemplate, VerifiedEvent } from 'nostr-tools';
import type { BunkerPointer } from 'nostr-tools/nip46';
import type { TimeoutConfig } from './async.js';

export type { BunkerPointer };

/** How the user is signing. Open to extension (NIP-55 etc.) without a breaking change. */
export type SignerType = 'nip07' | 'nip46' | 'nsec';

export type EncryptionScheme = 'nip44' | 'nip04';

/**
 * The one interface every signing method implements, so app code never branches
 * on how the user logged in. This is the piece that removes the duplicated
 * `signingMethod === 'nip07' ? ... : ...` ladders found in all four apps.
 */
export interface OrbitalSigner {
  readonly type: SignerType;

  getPublicKey(): Promise<string>;
  signEvent(event: EventTemplate): Promise<VerifiedEvent>;

  /**
   * Encrypt/decrypt with automatic scheme selection: NIP-44 first, falling back
   * to NIP-04. Bunkers commonly deny nip04 permissions, and legacy data is
   * commonly nip04 — so both directions need handling.
   */
  encrypt(pubkey: string, plaintext: string, scheme?: EncryptionScheme): Promise<string>;
  decrypt(pubkey: string, ciphertext: string, scheme?: EncryptionScheme): Promise<string>;

  nip44Encrypt(pubkey: string, plaintext: string): Promise<string>;
  nip44Decrypt(pubkey: string, ciphertext: string): Promise<string>;
  nip04Encrypt(pubkey: string, plaintext: string): Promise<string>;
  nip04Decrypt(pubkey: string, ciphertext: string): Promise<string>;

  /** Release sockets/subscriptions. Safe to call more than once. */
  close(): Promise<void>;
}

/** Progress stages, so consumers can show what is actually happening rather
 *  than one indefinite spinner. */
export type ConnectStage =
  | 'parsing'
  | 'checking-relays'
  | 'connecting'
  | 'awaiting-approval'
  | 'auth-url'
  | 'fetching-pubkey'
  | 'ready';

export interface StageEvent {
  stage: ConnectStage;
  authUrl?: string;
}

/** Serializable session, safe to persist. */
export interface OrbitalSession {
  type: SignerType;
  pubkey: string;
  /** NIP-46 only. */
  bunkerPointer?: BunkerPointer;
  /** NIP-46 only: hex client secret key. Reused on restore so the signer
   *  recognizes us and skips re-approval. */
  clientSecretKey?: string;
  /** Unix ms. Used for expiry. */
  createdAt: number;
}

/** Pluggable storage. Sync on purpose: localStorage is sync, and an async
 *  interface would force every consumer to await restore paths that don't
 *  need it. Async backends can wrap this with their own cache. */
export interface StorageAdapter {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface Logger {
  debug(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface OrbitalConfig {
  /** Shown to the user inside their signer app. */
  appName: string;
  /** Your app's origin. Defaults to window.location.origin when available. */
  appUrl?: string;
  /** Icon shown by the signer. */
  appImage?: string;
  /**
   * Methods to request up front, e.g.
   * ['sign_event', 'nip44_encrypt', 'nip44_decrypt'].
   *
   * No surveyed app passed this, though nostr-tools supports it — which is a
   * likely cause of the mid-session "signer denied permission" failures they
   * each work around after the fact. Declaring intent at pairing time lets the
   * signer grant everything in one prompt.
   */
  perms?: string[];
  /** Relays for client-initiated (QR) pairing. Defaults to DEFAULT_PAIRING_RELAYS. */
  pairingRelays?: string[];
  /** Namespace for persisted keys. Keep distinct per app. */
  storagePrefix?: string;
  storage?: StorageAdapter;
  logger?: Logger;
  timeouts?: Partial<TimeoutConfig>;
  /** Session lifetime in ms. Default 7 days. 0 disables expiry. */
  sessionMaxAge?: number;
  /** Max concurrent remote crypto operations. Default 3. */
  maxConcurrentCrypt?: number;
}

/** Result of a completed pairing. */
export interface ConnectResult {
  signer: OrbitalSigner;
  session: OrbitalSession;
  pubkey: string;
}

/** Handle for an in-flight QR pairing. */
export interface PairingHandle {
  /** The nostrconnect:// URI to render as a QR code. */
  uri: string;
  /** Resolves when a signer completes the handshake. */
  completed: Promise<ConnectResult>;
  /** Abandon the attempt and release the subscription. */
  cancel(): void;
}
