/**
 * Timeout and concurrency primitives.
 *
 * Both exist because a NIP-46 signer is a network round-trip pretending to be a
 * function call, and nothing upstream guards it:
 *
 *  - nostr-tools' `sendRequest` registers `listeners[id] = {resolve, reject}`
 *    and never sets a timer, so `signEvent` can hang forever.
 *  - NDK's equivalent literally returns `new Promise(() => {})` and delivers
 *    results by callback, so it can never settle on its own.
 *
 * Every app surveyed guarded some subset of calls; none guarded signing.
 */

import { OrbitalError, type OrbitalErrorCode, normalizeError } from './errors.js';

/** Timeout budgets, in ms. Per-operation rather than one global value, so the
 *  error names the step that actually hung. */
export interface TimeoutConfig {
  /** Waiting for the signer to approve a connect request. Generous: mobile
   *  signers may need a push notification to wake the app. */
  connect: number;
  /** get_public_key after a successful connect. */
  publicKey: number;
  /** Waiting for a QR code to be scanned. */
  pairing: number;
  /** A single sign_event round-trip. */
  sign: number;
  /** A single encrypt/decrypt round-trip. */
  crypt: number;
  /** Liveness probe during session restore. */
  ping: number;
}

export const DEFAULT_TIMEOUTS: TimeoutConfig = {
  connect: 30_000,
  publicKey: 10_000,
  pairing: 120_000,
  sign: 60_000,
  crypt: 15_000,
  ping: 5_000,
};

/**
 * Race `promise` against a timer.
 *
 * `code` is carried into the thrown OrbitalError so callers can distinguish a
 * hung signature from a hung connection without parsing strings. The timer is
 * always cleared, so a resolved promise never leaves a dangling handle.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  code: OrbitalErrorCode,
  label: string,
): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return promise;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new OrbitalError(code, `${label} timed out after ${Math.round(timeoutMs / 1000)}s`, {
          timeoutMs,
        }),
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** As above, but normalizes any non-Orbital rejection on the way out. */
export async function guard<T>(
  promise: Promise<T>,
  timeoutMs: number,
  code: OrbitalErrorCode,
  label: string,
  context?: { relays?: string[] },
): Promise<T> {
  try {
    return await withTimeout(promise, timeoutMs, code, label);
  } catch (error) {
    throw normalizeError(error, context ?? {});
  }
}

/**
 * Cap how many operations run at once.
 *
 * Remote signers serialize badly: gift-wrap unwrapping needs two decrypts per
 * event, so an inbox of 50 wraps fires 100 concurrent RPC round-trips and most
 * bunkers — Amber especially — fall over. Default 3 is the value ghostr arrived
 * at in production.
 */
export class ConcurrencyLimiter {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly limit: number = 3) {
    if (limit < 1) throw new Error('ConcurrencyLimiter limit must be >= 1');
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }

  /** Map over items with the concurrency cap applied. */
  async map<T, R>(items: T[], fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
    return Promise.all(items.map((item, i) => this.run(() => fn(item, i))));
  }

  get pending(): number {
    return this.queue.length;
  }

  get running(): number {
    return this.active;
  }
}
