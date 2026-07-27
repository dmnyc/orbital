import { describe, it, expect } from 'vitest';
import { OrbitalError, describeError, normalizeError } from '../src/index.js';

describe('normalizeError', () => {
  // The signature NIP-46 failure. nostr-tools publishes the connect request via
  // Promise.any(pool.publish(...)), so when every relay fails the raw message is
  // "All promises were rejected" — which no surveyed app mapped, and one turned
  // into the actively wrong advice "Create a new bunker URL in your signer."
  it('maps AggregateError to RELAYS_UNREACHABLE and names the relays', () => {
    const relays = ['wss://relay.powr.build'];
    const normalized = normalizeError(new AggregateError([], 'All promises were rejected'), {
      relays,
    });

    expect(normalized.code).toBe('RELAYS_UNREACHABLE');
    expect(normalized.detail.relays).toEqual(relays);
    expect(normalized.message).toContain('wss://relay.powr.build');
    expect(normalized.message).not.toContain('All promises were rejected');
  });

  it('matches the aggregate message even when not an AggregateError instance', () => {
    const normalized = normalizeError(new Error('All promises were rejected'));
    expect(normalized.code).toBe('RELAYS_UNREACHABLE');
  });

  it('uses singular or plural to match the relay count', () => {
    const one = normalizeError(new AggregateError([], 'All promises were rejected'), {
      relays: ['wss://a.example'],
    });
    const two = normalizeError(new AggregateError([], 'All promises were rejected'), {
      relays: ['wss://a.example', 'wss://b.example'],
    });
    expect(one.message).toMatch(/relay:/);
    expect(two.message).toMatch(/relays:/);
  });

  // nostr-tools' nip46 rejects with `handler.reject(error)` where error is a
  // raw string, so `instanceof Error` is false. ghostr discards the real message
  // for exactly this reason.
  it('handles bare string rejections', () => {
    const normalized = normalizeError('user rejected the request');
    expect(normalized.code).toBe('USER_REJECTED');
    expect(normalized.message).toBe('user rejected the request');
  });

  it('handles { message } and { error } shapes', () => {
    expect(normalizeError({ message: 'boom' }).message).toBe('boom');
    expect(normalizeError({ error: 'kaboom' }).message).toBe('kaboom');
  });

  it('maps timeouts, permission denials and oversize payloads', () => {
    expect(normalizeError(new Error('Signer approval timed out after 30s')).code).toBe(
      'APPROVAL_TIMEOUT',
    );
    expect(normalizeError(new Error('no permission for nip04_decrypt')).code).toBe(
      'PERMISSION_DENIED',
    );
    expect(normalizeError(new Error('plaintext size must be under 65535')).code).toBe(
      'EVENT_TOO_LARGE',
    );
  });

  it('preserves an existing OrbitalError untouched', () => {
    const original = new OrbitalError('NO_RELAYS', 'nope');
    expect(normalizeError(original)).toBe(original);
  });

  it('retains the original error as cause', () => {
    const cause = new Error('All promises were rejected');
    const normalized = normalizeError(cause);
    expect((normalized as { cause?: unknown }).cause).toBe(cause);
  });

  it('falls back to UNKNOWN rather than throwing on odd input', () => {
    expect(normalizeError(null).code).toBe('UNKNOWN');
    expect(normalizeError(undefined).code).toBe('UNKNOWN');
    expect(normalizeError(42).code).toBe('UNKNOWN');
  });
});

describe('OrbitalError.is', () => {
  it('narrows by code', () => {
    const error = new OrbitalError('SIGN_TIMEOUT', 'slow');
    expect(OrbitalError.is(error)).toBe(true);
    expect(OrbitalError.is(error, 'SIGN_TIMEOUT')).toBe(true);
    expect(OrbitalError.is(error, 'NO_RELAYS')).toBe(false);
    expect(OrbitalError.is(new Error('plain'))).toBe(false);
  });
});

describe('describeError', () => {
  it('tells the user what to do for an unreachable on-device relay', () => {
    const copy = describeError(
      new OrbitalError('LOOPBACK_RELAY', 'raw', { relays: ['ws://127.0.0.1:8081'] }),
    );
    expect(copy).toMatch(/QR code/);
    expect(copy).toContain('ws://127.0.0.1:8081');
  });

  it('mentions the relay may be offline for RELAYS_UNREACHABLE', () => {
    const copy = describeError(
      new OrbitalError('RELAYS_UNREACHABLE', 'raw', { relays: ['wss://relay.powr.build'] }),
    );
    expect(copy).toMatch(/offline/);
    expect(copy).toContain('wss://relay.powr.build');
  });

  it('quotes size and limit for EVENT_TOO_LARGE', () => {
    const copy = describeError(
      new OrbitalError('EVENT_TOO_LARGE', 'raw', { size: 120_000, limit: 60_000 }),
    );
    expect(copy).toMatch(/117 KB/);
    expect(copy).toMatch(/59 KB/);
  });

  it('falls back to the raw message for UNKNOWN', () => {
    expect(describeError(new OrbitalError('UNKNOWN', 'something odd'))).toBe('something odd');
  });

  it('produces non-empty copy for every code', () => {
    const codes = [
      'INVALID_INPUT', 'NO_RELAYS', 'LOOPBACK_RELAY', 'MIXED_CONTENT', 'RELAYS_UNREACHABLE',
      'APPROVAL_TIMEOUT', 'PAIRING_TIMEOUT', 'CANCELLED', 'AUTH_REQUIRED', 'USER_REJECTED',
      'NOT_CONNECTED', 'SIGN_TIMEOUT', 'ENCRYPT_TIMEOUT', 'DECRYPT_TIMEOUT',
      'PERMISSION_DENIED', 'EVENT_TOO_LARGE', 'UNSUPPORTED', 'UNKNOWN',
    ] as const;

    for (const code of codes) {
      const copy = describeError(new OrbitalError(code, 'fallback message'));
      expect(copy.length, `code ${code} produced empty copy`).toBeGreaterThan(0);
    }
  });
});
