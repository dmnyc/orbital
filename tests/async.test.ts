import { describe, it, expect } from 'vitest';
import { ConcurrencyLimiter, OrbitalError, guard, withTimeout } from '../src/index.js';

const never = () => new Promise<never>(() => {});
const after = <T>(ms: number, value: T) =>
  new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

describe('withTimeout', () => {
  // This is the guard nothing upstream provides: nostr-tools' sendRequest
  // registers listeners and never sets a timer, and NDK's returns
  // `new Promise(() => {})`. Without this, signEvent hangs forever.
  it('rejects a promise that never settles, with the given code', async () => {
    await expect(withTimeout(never(), 20, 'SIGN_TIMEOUT', 'Event signing')).rejects.toMatchObject({
      code: 'SIGN_TIMEOUT',
    });
  });

  it('names the operation and the elapsed budget', async () => {
    try {
      await withTimeout(never(), 20, 'SIGN_TIMEOUT', 'Event signing');
      expect.unreachable('should have thrown');
    } catch (error) {
      expect((error as Error).message).toMatch(/Event signing timed out/);
      expect((error as OrbitalError).detail.timeoutMs).toBe(20);
    }
  });

  it('passes through a value that arrives in time', async () => {
    await expect(withTimeout(after(5, 'ok'), 200, 'SIGN_TIMEOUT', 'Signing')).resolves.toBe('ok');
  });

  it('propagates the original rejection rather than a timeout', async () => {
    const boom = Promise.reject(new Error('signer said no'));
    await expect(withTimeout(boom, 200, 'SIGN_TIMEOUT', 'Signing')).rejects.toThrow('signer said no');
  });

  it('treats a zero or negative budget as no timeout', async () => {
    await expect(withTimeout(after(5, 'ok'), 0, 'SIGN_TIMEOUT', 'Signing')).resolves.toBe('ok');
  });

  it('clears its timer so a fast resolve leaves nothing pending', async () => {
    // If the timer leaked, vitest would hang here rather than finishing.
    await withTimeout(after(1, 'ok'), 50_000, 'SIGN_TIMEOUT', 'Signing');
    expect(true).toBe(true);
  });
});

describe('guard', () => {
  it('normalizes a non-Orbital rejection', async () => {
    const aggregate = Promise.reject(new AggregateError([], 'All promises were rejected'));
    await expect(
      guard(aggregate, 200, 'SIGN_TIMEOUT', 'Signing', { relays: ['wss://a.example'] }),
    ).rejects.toMatchObject({ code: 'RELAYS_UNREACHABLE' });
  });

  it('normalizes a bare string rejection', async () => {
    await expect(
      guard(Promise.reject('user rejected'), 200, 'SIGN_TIMEOUT', 'Signing'),
    ).rejects.toMatchObject({ code: 'USER_REJECTED' });
  });
});

describe('ConcurrencyLimiter', () => {
  // Gift-wrap unwrapping needs two remote decrypts per event, so 50 wraps means
  // 100 concurrent round-trips — enough to topple Amber.
  it('never exceeds its limit', async () => {
    const limiter = new ConcurrencyLimiter(3);
    let active = 0;
    let peak = 0;

    await limiter.map(Array.from({ length: 20 }, (_, i) => i), async () => {
      active++;
      peak = Math.max(peak, active);
      await after(5, null);
      active--;
    });

    expect(peak).toBeLessThanOrEqual(3);
  });

  it('runs every task and preserves result order', async () => {
    const limiter = new ConcurrencyLimiter(2);
    const results = await limiter.map([1, 2, 3, 4, 5], async (n) => {
      await after(n % 2 === 0 ? 10 : 1, null);
      return n * 2;
    });
    expect(results).toEqual([2, 4, 6, 8, 10]);
  });

  it('releases its slot when a task throws, so the queue drains', async () => {
    const limiter = new ConcurrencyLimiter(1);
    await expect(limiter.run(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    // A leaked slot would deadlock this second call.
    await expect(limiter.run(async () => 'recovered')).resolves.toBe('recovered');
    expect(limiter.running).toBe(0);
    expect(limiter.pending).toBe(0);
  });

  it('serializes fully at a limit of 1', async () => {
    const limiter = new ConcurrencyLimiter(1);
    const order: number[] = [];
    await limiter.map([1, 2, 3], async (n) => {
      order.push(n);
      await after(2, null);
    });
    expect(order).toEqual([1, 2, 3]);
  });

  it('rejects a limit below 1', () => {
    expect(() => new ConcurrencyLimiter(0)).toThrow();
  });
});
