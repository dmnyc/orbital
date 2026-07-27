/**
 * Relay reachability preflight.
 *
 * A bunker:// URL names the relays the signer is listening on. If a browser
 * can't open a socket to any of them, `BunkerSigner.connect()` fails instantly
 * with an AggregateError reading "All promises were rejected" — which tells the
 * user nothing. Two cases are detectable *before* any network I/O:
 *
 *  1. Loopback relays. iOS signers (Aegis, Clave) run an on-device relay and
 *     advertise `ws://127.0.0.1:8081`. Unreachable from a browser on any other
 *     device — and unfixable, so the user needs to be told to switch flows.
 *  2. Mixed content. An https:// page cannot open a ws:// socket; the browser
 *     blocks it synchronously, before any connection attempt.
 *
 * Both checks are context-aware: serving from http://localhost in development
 * makes a loopback relay perfectly reachable, and that must keep working.
 */

import { OrbitalError } from './errors.js';

/** Relays used for client-initiated (nostrconnect://) pairing. */
export const DEFAULT_PAIRING_RELAYS = [
  'wss://relay.primal.net',
  'wss://relay.damus.io',
  'wss://nos.lol',
] as const;

/**
 * Hostnames meaning "this device". A relay here is reachable only if the page
 * is running on the same device as the signer.
 */
const LOOPBACK_HOSTS = new Set([
  '127.0.0.1',
  'localhost',
  '0.0.0.0',
  '::1',
  '[::1]',
]);

export interface PageContext {
  /** e.g. 'https:' */
  protocol: string;
  /** e.g. 'plebsvszombies.cc' */
  hostname: string;
}

/**
 * Read the current page context, or null when there is no DOM.
 *
 * Deliberately a function rather than a module constant: Orbital must be
 * importable during server rendering (Next.js), so nothing may touch `window`
 * at module load.
 */
export function getPageContext(): PageContext | null {
  if (typeof window === 'undefined' || !window.location) return null;
  return {
    protocol: window.location.protocol,
    hostname: window.location.hostname,
  };
}

export type RelayUnreachableCode = 'LOOPBACK_RELAY' | 'MIXED_CONTENT' | 'INVALID_INPUT';

export interface RelayVerdict {
  relay: string;
  /** null when the relay looks reachable. */
  code: RelayUnreachableCode | null;
  reason: string | null;
}

/**
 * Classify one relay URL for reachability from `page`.
 *
 * With no page context (SSR, Node) every syntactically valid relay is treated
 * as reachable — the checks are browser-sandbox rules, so they don't apply.
 */
export function inspectRelay(relay: string, page = getPageContext()): RelayVerdict {
  let url: URL;
  try {
    url = new URL(relay);
  } catch {
    return { relay, code: 'INVALID_INPUT', reason: 'is not a valid relay URL' };
  }

  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    return {
      relay,
      code: 'INVALID_INPUT',
      reason: `uses ${url.protocol} — a relay URL must be ws:// or wss://`,
    };
  }

  if (!page) return { relay, code: null, reason: null };

  const pageIsSecure = page.protocol === 'https:';
  const pageIsLoopback = LOOPBACK_HOSTS.has(page.hostname);

  if (pageIsSecure && url.protocol === 'ws:') {
    return {
      relay,
      code: 'MIXED_CONTENT',
      reason: 'uses insecure ws://, which this secure page is blocked from opening (mixed content)',
    };
  }

  if (LOOPBACK_HOSTS.has(url.hostname) && !pageIsLoopback) {
    return {
      relay,
      code: 'LOOPBACK_RELAY',
      reason: `points at ${url.hostname}, a relay on the signer's own device that this browser cannot reach`,
    };
  }

  return { relay, code: null, reason: null };
}

export interface ReachabilityReport {
  reachable: string[];
  unreachable: RelayVerdict[];
}

export function inspectRelays(relays: string[], page = getPageContext()): ReachabilityReport {
  const verdicts = relays.map((relay) => inspectRelay(relay, page));
  return {
    reachable: verdicts.filter((v) => v.code === null).map((v) => v.relay),
    unreachable: verdicts.filter((v) => v.code !== null),
  };
}

/**
 * Throw unless at least one relay is worth trying.
 *
 * Only throws when *every* relay is unreachable — a mixed list still connects,
 * because nostr-tools publishes with `Promise.any` and one working relay is
 * enough to carry the session.
 */
export function assertRelaysReachable(relays: string[], page = getPageContext()): void {
  if (!relays || relays.length === 0) {
    throw new OrbitalError('NO_RELAYS', 'This connection string specifies no relay', {
      relays: [],
    });
  }

  const { reachable, unreachable } = inspectRelays(relays, page);
  if (reachable.length > 0) return;

  const relayReasons = unreachable.map((v) => ({
    relay: v.relay,
    reason: v.reason ?? 'is unreachable',
  }));

  // Report the dominant cause so the consumer can show one targeted message.
  const codes = unreachable.map((v) => v.code);
  const code = codes.every((c) => c === 'LOOPBACK_RELAY')
    ? 'LOOPBACK_RELAY'
    : codes.every((c) => c === 'MIXED_CONTENT')
      ? 'MIXED_CONTENT'
      : codes.every((c) => c === 'INVALID_INPUT')
        ? 'INVALID_INPUT'
        : 'RELAYS_UNREACHABLE';

  throw new OrbitalError(
    code,
    `No reachable relay: ${relayReasons.map((r) => `${r.relay} ${r.reason}`).join('; ')}`,
    { relays, relayReasons },
  );
}

/** Lowercase, strip trailing slash, so duplicates collapse. */
export function normalizeRelay(relay: string): string {
  try {
    const url = new URL(relay);
    const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
    return `${url.protocol}//${url.host}${path}`.toLowerCase();
  } catch {
    return relay.trim().toLowerCase().replace(/\/$/, '');
  }
}

export function dedupeRelays(relays: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const relay of relays) {
    const key = normalizeRelay(relay);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(relay);
  }
  return out;
}
