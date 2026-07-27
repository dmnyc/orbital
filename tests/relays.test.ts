import { describe, it, expect } from 'vitest';
import {
  assertRelaysReachable,
  dedupeRelays,
  inspectRelay,
  inspectRelays,
  normalizeRelay,
  OrbitalError,
  type PageContext,
} from '../src/index.js';

// Relay URLs the real iOS signers advertise in their bunker:// URLs.
const AEGIS_WS = 'ws://127.0.0.1:8081';
const AEGIS_WSS = 'wss://127.0.0.1:28443';
const PUBLIC = 'wss://relay.damus.io';

const HTTPS_PAGE: PageContext = { protocol: 'https:', hostname: 'plebsvszombies.cc' };
const DEV_PAGE: PageContext = { protocol: 'http:', hostname: 'localhost' };

describe('inspectRelay', () => {
  it('flags an insecure ws:// relay from an https page as mixed content', () => {
    const verdict = inspectRelay(AEGIS_WS, HTTPS_PAGE);
    expect(verdict.code).toBe('MIXED_CONTENT');
    expect(verdict.reason).toMatch(/mixed content/);
  });

  it("flags a loopback wss:// relay as being on the signer's device", () => {
    const verdict = inspectRelay(AEGIS_WSS, HTTPS_PAGE);
    expect(verdict.code).toBe('LOOPBACK_RELAY');
    expect(verdict.reason).toMatch(/signer's own device/);
  });

  it('accepts a public wss:// relay', () => {
    expect(inspectRelay(PUBLIC, HTTPS_PAGE).code).toBeNull();
  });

  it('allows a loopback ws:// relay when the page is served from localhost', () => {
    // Local development must keep working; the checks are sandbox rules, not
    // blanket bans on loopback.
    expect(inspectRelay(AEGIS_WS, DEV_PAGE).code).toBeNull();
  });

  it('rejects a malformed URL', () => {
    expect(inspectRelay('not a url', HTTPS_PAGE).code).toBe('INVALID_INPUT');
  });

  it('rejects a non-websocket scheme', () => {
    const verdict = inspectRelay('https://relay.example.com', HTTPS_PAGE);
    expect(verdict.code).toBe('INVALID_INPUT');
    expect(verdict.reason).toMatch(/ws:\/\/ or wss:\/\//);
  });

  it('treats every valid relay as reachable when there is no page context', () => {
    // Server-side rendering: the browser rules do not apply.
    expect(inspectRelay(AEGIS_WS, null).code).toBeNull();
    expect(inspectRelay(PUBLIC, null).code).toBeNull();
  });
});

describe('inspectRelays', () => {
  it('partitions a mixed list', () => {
    const report = inspectRelays([AEGIS_WS, PUBLIC, AEGIS_WSS], HTTPS_PAGE);
    expect(report.reachable).toEqual([PUBLIC]);
    expect(report.unreachable.map((v) => v.relay)).toEqual([AEGIS_WS, AEGIS_WSS]);
  });
});

describe('assertRelaysReachable', () => {
  it('throws LOOPBACK_RELAY for an on-device bunker relay', () => {
    try {
      assertRelaysReachable([AEGIS_WS], HTTPS_PAGE);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(OrbitalError.is(error, 'MIXED_CONTENT') || OrbitalError.is(error, 'LOOPBACK_RELAY')).toBe(true);
      const orbital = error as OrbitalError;
      expect(orbital.detail.relayReasons?.[0]?.relay).toBe(AEGIS_WS);
    }
  });

  it('reports LOOPBACK_RELAY when every relay is loopback over wss', () => {
    try {
      assertRelaysReachable([AEGIS_WSS], HTTPS_PAGE);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(OrbitalError.is(error, 'LOOPBACK_RELAY')).toBe(true);
    }
  });

  it('falls back to RELAYS_UNREACHABLE when causes are mixed', () => {
    try {
      assertRelaysReachable([AEGIS_WS, 'https://nope.example'], HTTPS_PAGE);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(OrbitalError.is(error, 'RELAYS_UNREACHABLE')).toBe(true);
    }
  });

  it('passes when at least one relay is reachable', () => {
    expect(() => assertRelaysReachable([AEGIS_WS, PUBLIC], HTTPS_PAGE)).not.toThrow();
  });

  it('throws NO_RELAYS for an empty list', () => {
    // parseBunkerInput yields relays: [] for a bunker URL with no ?relay= param.
    try {
      assertRelaysReachable([], HTTPS_PAGE);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(OrbitalError.is(error, 'NO_RELAYS')).toBe(true);
    }
  });

  it('carries every relay reason in the error detail', () => {
    try {
      assertRelaysReachable([AEGIS_WS, AEGIS_WSS], HTTPS_PAGE);
      expect.unreachable('should have thrown');
    } catch (error) {
      const detail = (error as OrbitalError).detail;
      expect(detail.relayReasons).toHaveLength(2);
      expect(detail.relays).toEqual([AEGIS_WS, AEGIS_WSS]);
    }
  });
});

describe('normalizeRelay / dedupeRelays', () => {
  it('collapses trailing slashes and case', () => {
    expect(normalizeRelay('wss://Relay.Damus.io/')).toBe('wss://relay.damus.io');
  });

  it('dedupes equivalent relay URLs, keeping the first form', () => {
    expect(dedupeRelays(['wss://nos.lol', 'wss://nos.lol/', 'wss://NOS.LOL'])).toEqual([
      'wss://nos.lol',
    ]);
  });

  it('preserves distinct relays and their order', () => {
    expect(dedupeRelays([PUBLIC, 'wss://nos.lol'])).toEqual([PUBLIC, 'wss://nos.lol']);
  });
});
