/**
 * Typed errors.
 *
 * Every app surveyed threw user-facing English prose from its service layer and
 * then substring-matched that prose to decide what to show. That contract breaks
 * on any i18n attempt and on any upstream message change — nostr-tools rewording
 * a rejection silently disables a whole branch of error handling.
 *
 * Orbital throws codes. Copy is the consumer's business; `describeError()` ships
 * the default English so nobody has to write it from scratch.
 */

export type OrbitalErrorCode =
  // --- input ---
  | 'INVALID_INPUT' // not a bunker:// URL, NIP-05, or nostrconnect:// URI
  | 'NO_RELAYS' // bunker URL carried no ?relay= parameter
  // --- transport reachability (checked before connecting) ---
  | 'LOOPBACK_RELAY' // relay is on the signer's own device, unreachable from here
  | 'MIXED_CONTENT' // ws:// relay cannot be opened by an https:// page
  | 'RELAYS_UNREACHABLE' // every relay failed at connect time
  // --- handshake ---
  | 'APPROVAL_TIMEOUT' // signer never approved the connect request
  | 'PAIRING_TIMEOUT' // nostrconnect:// QR was never scanned
  | 'CANCELLED' // consumer aborted the flow
  | 'AUTH_REQUIRED' // signer replied auth_url and it was not completed
  | 'USER_REJECTED' // signer explicitly refused
  // --- operations ---
  | 'NOT_CONNECTED'
  | 'SIGN_TIMEOUT' // remote sign request never came back
  | 'ENCRYPT_TIMEOUT'
  | 'DECRYPT_TIMEOUT'
  | 'PERMISSION_DENIED' // signer refused the method (often nip04 vs nip44)
  | 'EVENT_TOO_LARGE' // exceeds the NIP-46 transport limit
  | 'UNSUPPORTED' // signing method unavailable in this environment
  | 'UNKNOWN';

export interface OrbitalErrorDetail {
  /** Relays involved, when the failure is transport-related. */
  relays?: string[];
  /** Per-relay explanation, for reachability failures. */
  relayReasons?: Array<{ relay: string; reason: string }>;
  /** Approval URL, for AUTH_REQUIRED. */
  authUrl?: string;
  /** Milliseconds waited, for the *_TIMEOUT codes. */
  timeoutMs?: number;
  /** Byte size and cap, for EVENT_TOO_LARGE. */
  size?: number;
  limit?: number;
}

export class OrbitalError extends Error {
  readonly code: OrbitalErrorCode;
  readonly detail: OrbitalErrorDetail;

  constructor(
    code: OrbitalErrorCode,
    message: string,
    detail: OrbitalErrorDetail = {},
    options?: { cause?: unknown },
  ) {
    super(message);
    this.name = 'OrbitalError';
    this.code = code;
    this.detail = detail;
    // `cause` is set explicitly rather than via super(msg, {cause}) so this
    // works on the ES2020 target without lib juggling.
    if (options && 'cause' in options) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }

  static is(error: unknown, code?: OrbitalErrorCode): error is OrbitalError {
    if (!(error instanceof OrbitalError)) return false;
    return code === undefined || error.code === code;
  }
}

/**
 * Normalize whatever a signer or nostr-tools threw into an OrbitalError.
 *
 * Handles the shapes seen in the wild:
 *  - `AggregateError` from `Promise.any(pool.publish(...))`, whose message is
 *    the infamously unhelpful "All promises were rejected". This is *the*
 *    signature NIP-46 failure and no surveyed app mapped it.
 *  - bare strings — nostr-tools' nip46 rejects with `handler.reject(error)`
 *    where `error` is a raw string, so `instanceof Error` is false.
 *  - `{ message }` / `{ error }` objects.
 */
export function normalizeError(
  error: unknown,
  context: { relays?: string[] } = {},
): OrbitalError {
  if (error instanceof OrbitalError) return error;

  const relays = context.relays ?? [];
  const raw = extractMessage(error);
  const lower = raw.toLowerCase();

  const isAggregate =
    (typeof AggregateError !== 'undefined' && error instanceof AggregateError) ||
    raw.includes('All promises were rejected');

  if (isAggregate) {
    return new OrbitalError(
      'RELAYS_UNREACHABLE',
      relays.length
        ? `Could not reach the signer's relay${relays.length === 1 ? '' : 's'}: ${relays.join(', ')}`
        : "Could not reach any of the signer's relays",
      { relays },
      { cause: error },
    );
  }

  if (lower.includes('timed out') || lower.includes('timeout')) {
    return new OrbitalError('APPROVAL_TIMEOUT', raw, { relays }, { cause: error });
  }

  if (lower.includes('rejected') || lower.includes('denied') || lower.includes('unauthorized')) {
    return new OrbitalError('USER_REJECTED', raw, {}, { cause: error });
  }

  if (lower.includes('no permission') || lower.includes('not permitted')) {
    return new OrbitalError('PERMISSION_DENIED', raw, {}, { cause: error });
  }

  // nostr-tools throws this when a NIP-44 payload exceeds the transport limit.
  if (lower.includes('plaintext size') || lower.includes('65535')) {
    return new OrbitalError('EVENT_TOO_LARGE', raw, {}, { cause: error });
  }

  return new OrbitalError('UNKNOWN', raw || 'Unknown signer error', { relays }, { cause: error });
}

function extractMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object') {
    const obj = error as Record<string, unknown>;
    if (typeof obj.message === 'string') return obj.message;
    if (typeof obj.error === 'string') return obj.error;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error ?? '');
}

/**
 * Default English copy, keyed by code. Consumers are free to ignore this and
 * write their own — that is the point of the codes. Each string states the
 * cause *and* the next action, because "it failed" sends users in circles.
 */
export function describeError(error: OrbitalError): string {
  const { code, detail } = error;
  const relayList = detail.relays?.length ? ` (${detail.relays.join(', ')})` : '';

  switch (code) {
    case 'INVALID_INPUT':
      return "That doesn't look like a connection string. Expected a bunker:// URL or a name@domain NIP-05 address.";

    case 'NO_RELAYS':
      return 'This bunker URL specifies no relay, so there is no way to reach the signer. Copy the full URL (it should contain "?relay="), or pair with a QR code instead.';

    case 'LOOPBACK_RELAY':
      return `This bunker URL points at a relay running on the signer's own device${relayList}, which this browser cannot reach. Signers that run an on-device relay can't be paired by pasting a bunker:// URL from another device — use the QR code option, which pairs over public relays.`;

    case 'MIXED_CONTENT':
      return `This bunker URL uses an insecure ws:// relay${relayList}, which a secure page is not allowed to open. Ask the signer for a wss:// URL, or pair with a QR code instead.`;

    case 'RELAYS_UNREACHABLE':
      return `Could not reach the signer's relay${detail.relays?.length === 1 ? '' : 's'}${relayList}. The relay may be offline, require authentication, or be on a network this browser can't see. Check the relay is up, or pair with a QR code instead.`;

    case 'APPROVAL_TIMEOUT':
      return 'The signer never responded. Make sure the signer app is open and that you approved the connection request.';

    case 'PAIRING_TIMEOUT':
      return 'Nobody scanned the code in time. Generate a new one and try again.';

    case 'CANCELLED':
      return 'Connection canceled.';

    case 'AUTH_REQUIRED':
      return 'The signer needs you to approve this connection in a browser window before it can continue.';

    case 'USER_REJECTED':
      return 'The signer refused the request. Approve it in your signer app and try again.';

    case 'NOT_CONNECTED':
      return 'No signer is connected. Log in first.';

    case 'SIGN_TIMEOUT':
      return 'The signing request timed out. Check your signer app — it may be offline or waiting for approval.';

    case 'ENCRYPT_TIMEOUT':
    case 'DECRYPT_TIMEOUT':
      return 'The signer took too long to respond. It may be offline, or may not support the encryption this app needs.';

    case 'PERMISSION_DENIED':
      return 'The signer denied permission for this operation. Grant it in your signer app, or reconnect to request permissions again.';

    case 'EVENT_TOO_LARGE':
      return detail.size && detail.limit
        ? `This event is too large for a remote signer (${Math.round(detail.size / 1024)} KB, limit ${Math.round(detail.limit / 1024)} KB). Sign with a browser extension instead, or split the operation into smaller batches.`
        : 'This event is too large for a remote signer. Sign with a browser extension instead, or split the operation into smaller batches.';

    case 'UNSUPPORTED':
      return 'That signing method is not available in this browser.';

    case 'UNKNOWN':
    default:
      return error.message || 'Something went wrong talking to the signer.';
  }
}
