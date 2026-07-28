/**
 * Orbital — a Nostr signer client.
 *
 * The satellite (signer) holds the keys; the planet (your app) asks it to sign.
 * One interface over NIP-46 remote signers, NIP-07 extensions, and local keys.
 */

export { OrbitalClient } from './client.js';
export type { OrbitalEvents } from './client.js';

export { OrbitalError, normalizeError, describeError } from './errors.js';
export type { OrbitalErrorCode, OrbitalErrorDetail } from './errors.js';

export { Nip46Signer, NIP46_PAYLOAD_LIMIT } from './signers/nip46.js';
export { Nip07Signer, hasNip07, waitForNip07 } from './signers/nip07.js';
export { NsecSigner } from './signers/nsec.js';

export {
  DEFAULT_PAIRING_RELAYS,
  assertRelaysReachable,
  dedupeRelays,
  getPageContext,
  inspectRelay,
  inspectRelays,
  normalizeRelay,
} from './relays.js';
export type { PageContext, RelayVerdict, ReachabilityReport } from './relays.js';

export { ConcurrencyLimiter, DEFAULT_TIMEOUTS, guard, withTimeout } from './async.js';
export type { TimeoutConfig } from './async.js';

export {
  SIGNERS,
  explainLocalRelayFailure,
  findSigner,
  pairingUnreliable,
  recommendFlow,
  requiresStickyClientKey,
  signersForPlatform,
} from './registry.js';
export type {
  FlowRecommendation,
  PairingFlow,
  SignerProfile,
  SignerQuirk,
} from './registry.js';

export {
  LocalStorage,
  MemoryStorage,
  SessionStore,
  consoleLogger,
  defaultStorage,
  silentLogger,
} from './storage.js';

export type {
  BunkerPointer,
  ConnectResult,
  ConnectStage,
  EncryptionScheme,
  Logger,
  OrbitalConfig,
  OrbitalSession,
  OrbitalSigner,
  PairingHandle,
  SignerType,
  StageEvent,
  StorageAdapter,
} from './types.js';
