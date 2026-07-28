/**
 * Signer registry.
 *
 * Signer interop knowledge is currently tribal, duplicated, and going stale.
 * One app hardcodes "Best with Primal. Amber users should use the Bunker URL
 * flow instead" directly in its JSX; two others independently carry the same
 * comment about Primal rejecting reconnects. Every new signer means editing
 * every app.
 *
 * Here that knowledge is data: versioned, published once, consumed everywhere.
 * A new signer quirk becomes a registry entry and an `npm update`.
 *
 * Each quirk below cites how it was established. Entries are deliberately
 * conservative — an unverified guess that steers a user to the wrong flow is
 * worse than no entry at all, because `recommendFlow()` degrades safely for
 * signers it does not recognize.
 */

export type PairingFlow = 'bunker' | 'nostrconnect';

export type SignerQuirk =
  /**
   * Runs a relay on the signing device and advertises it in the bunker URL.
   * Such a URL is unusable from a browser on any other device, so QR pairing
   * is the only flow that works cross-device.
   * Verified: Aegis `lib/services/nip46_bunker_url.dart` builds
   * `bunker://<pubkey>?relay=ws://127.0.0.1:8081`.
   */
  | 'local-relay'
  /**
   * Rejects a reconnect that presents a fresh secret, so session restore must
   * reuse the original client keypair and must not re-send `connect`.
   * Verified: independently commented in two production codebases.
   */
  | 'rejects-reconnect-with-new-secret'
  /**
   * Answers a nostrconnect:// handshake with an 'ack' rather than echoing the
   * secret. nostr-tools' `fromURI` only matches the secret-echo form and
   * silently ignores the ack, so QR pairing never completes.
   * Verified: wordswithzaps commit df46776 ("Stabilize NIP-46 sign-in").
   */
  | 'nostrconnect-ack-mismatch'
  /**
   * Degrades or stalls under concurrent decrypt requests.
   * Verified: ghostr caps unwraps at 3 with a comment naming this signer.
   */
  | 'serializes-decrypts'
  /**
   * Denies NIP-04 permissions, so NIP-44 must be used and fallback will fail.
   */
  | 'nip44-only';

export interface SignerProfile {
  id: string;
  name: string;
  platforms: Array<'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'web'>;
  /** Flow to steer users toward, given the quirks below. */
  preferredFlow: PairingFlow;
  quirks: SignerQuirk[];
  /** One sentence a UI can show verbatim. Omitted when there is nothing useful
   *  to say — better silence than filler. */
  note?: string;
  url?: string;
  /** False when this entry's quirks are inferred rather than confirmed. */
  verified: boolean;
}

export const SIGNERS: readonly SignerProfile[] = [
  {
    id: 'aegis',
    name: 'Aegis',
    platforms: ['ios', 'android', 'macos', 'windows', 'linux'],
    preferredFlow: 'nostrconnect',
    quirks: ['local-relay'],
    note: 'Aegis runs a relay on your device, so a bunker:// URL only works on that same device. Scan the QR code instead.',
    url: 'https://github.com/ZharlieW/Aegis',
    verified: true,
  },
  {
    id: 'amber',
    name: 'Amber',
    platforms: ['android'],
    preferredFlow: 'bunker',
    quirks: ['nostrconnect-ack-mismatch', 'serializes-decrypts'],
    note: 'Amber pairs most reliably with a bunker:// URL. Copy one from the app and paste it here.',
    verified: true,
  },
  {
    id: 'primal',
    name: 'Primal',
    platforms: ['ios', 'android', 'web'],
    preferredFlow: 'nostrconnect',
    quirks: ['rejects-reconnect-with-new-secret'],
    note: 'Primal pairs well by scanning the QR code.',
    verified: true,
  },
  {
    id: 'clave',
    name: 'Clave',
    platforms: ['ios'],
    // No confirmed quirks. QR is the safer default for a mobile signer because
    // it does not depend on the relays a bunker URL happens to advertise.
    preferredFlow: 'nostrconnect',
    quirks: [],
    verified: false,
  },
];

export function findSigner(id: string): SignerProfile | undefined {
  const needle = id.trim().toLowerCase();
  return SIGNERS.find((signer) => signer.id === needle);
}

/** Signers worth listing for a given platform, preferred flow first. */
export function signersForPlatform(platform: SignerProfile['platforms'][number]): SignerProfile[] {
  return SIGNERS.filter((signer) => signer.platforms.includes(platform));
}

export interface FlowRecommendation {
  flow: PairingFlow;
  /** Why, when there is a specific reason. */
  reason?: string;
  signer?: SignerProfile;
}

/**
 * Which pairing flow to offer.
 *
 * With no signer named, recommends QR: it is the flow that works regardless of
 * what relays a bunker URL advertises, which is the single most common cause of
 * pairing failure.
 */
export function recommendFlow(signerId?: string): FlowRecommendation {
  if (!signerId) {
    return {
      flow: 'nostrconnect',
      reason: 'Scanning a QR code pairs over public relays, which works with most signers.',
    };
  }

  const signer = findSigner(signerId);
  if (!signer) {
    return {
      flow: 'nostrconnect',
      reason: 'Scanning a QR code pairs over public relays, which works with most signers.',
    };
  }

  return {
    flow: signer.preferredFlow,
    ...(signer.note ? { reason: signer.note } : {}),
    signer,
  };
}

/**
 * Explain a failed bunker:// attempt by pointing at signers known to cause it.
 *
 * Called when pairing fails with LOOPBACK_RELAY or MIXED_CONTENT: rather than
 * each app hardcoding "if this is Aegis…", the registry answers it.
 */
export function explainLocalRelayFailure(): string {
  const affected = SIGNERS.filter((s) => s.quirks.includes('local-relay')).map((s) => s.name);

  // Subject and verb have to agree as the registry grows: one signer "runs",
  // several "run", and an empty registry falls back to a generic plural.
  const plural = affected.length !== 1;
  const names = plural
    ? affected.length === 0
      ? 'Some signers'
      : `${affected.slice(0, -1).join(', ')} and ${affected[affected.length - 1]}`
    : (affected[0] as string);
  const verb = plural ? 'run' : 'runs';
  const pronoun = plural ? 'them' : 'it';

  return `${names} ${verb} a relay on your own device, so a bunker:// URL from ${pronoun} only works on that same device. Scan the QR code instead — it pairs over public relays.`;
}

/** Signers that must not be re-`connect()`ed on restore. */
export function requiresStickyClientKey(signerId?: string): boolean {
  if (!signerId) return true; // safe default: restore never re-connects anyway
  return (
    findSigner(signerId)?.quirks.includes('rejects-reconnect-with-new-secret') ?? true
  );
}

/** True when QR pairing is known to be unreliable for this signer. */
export function pairingUnreliable(signerId?: string): boolean {
  if (!signerId) return false;
  return findSigner(signerId)?.quirks.includes('nostrconnect-ack-mismatch') ?? false;
}
