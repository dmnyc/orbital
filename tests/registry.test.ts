import { describe, it, expect } from 'vitest';
import {
  SIGNERS,
  explainLocalRelayFailure,
  findSigner,
  pairingUnreliable,
  recommendFlow,
  requiresStickyClientKey,
  signersForPlatform,
} from '../src/index.js';

describe('registry integrity', () => {
  it('has unique ids', () => {
    const ids = SIGNERS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('uses lowercase ids so lookups are predictable', () => {
    for (const signer of SIGNERS) {
      expect(signer.id).toBe(signer.id.toLowerCase());
    }
  });

  it('gives every signer a name, a platform and a flow', () => {
    for (const signer of SIGNERS) {
      expect(signer.name.length, signer.id).toBeGreaterThan(0);
      expect(signer.platforms.length, signer.id).toBeGreaterThan(0);
      expect(['bunker', 'nostrconnect']).toContain(signer.preferredFlow);
    }
  });

  it('never claims a quirk without marking the entry verified', () => {
    // An unverified guess that steers a user to the wrong flow is worse than
    // no entry, so quirks require evidence.
    for (const signer of SIGNERS) {
      if (signer.quirks.length > 0) {
        expect(signer.verified, `${signer.id} asserts quirks but is unverified`).toBe(true);
      }
    }
  });

  it('recommends QR for any signer running an on-device relay', () => {
    // A bunker:// URL from a local-relay signer cannot work cross-device, so
    // recommending it would send the user into a dead end.
    for (const signer of SIGNERS) {
      if (signer.quirks.includes('local-relay')) {
        expect(signer.preferredFlow, signer.id).toBe('nostrconnect');
      }
    }
  });

  it('does not recommend QR to signers whose QR handshake is known broken', () => {
    for (const signer of SIGNERS) {
      if (signer.quirks.includes('nostrconnect-ack-mismatch')) {
        expect(signer.preferredFlow, signer.id).toBe('bunker');
      }
    }
  });
});

describe('findSigner', () => {
  it('finds a known signer', () => {
    expect(findSigner('aegis')?.name).toBe('Aegis');
  });

  it('is case- and whitespace-insensitive', () => {
    expect(findSigner('  AEGIS ')?.id).toBe('aegis');
  });

  it('returns undefined for an unknown signer', () => {
    expect(findSigner('nonexistent-signer')).toBeUndefined();
  });
});

describe('recommendFlow', () => {
  it('defaults to QR when no signer is named', () => {
    // QR pairs over relays the client chooses, so it does not depend on what a
    // bunker URL happens to advertise.
    expect(recommendFlow().flow).toBe('nostrconnect');
    expect(recommendFlow().reason).toBeTruthy();
  });

  it('degrades safely for an unknown signer', () => {
    const result = recommendFlow('some-new-signer-2027');
    expect(result.flow).toBe('nostrconnect');
    expect(result.signer).toBeUndefined();
  });

  it('steers Aegis to QR and explains why', () => {
    const result = recommendFlow('aegis');
    expect(result.flow).toBe('nostrconnect');
    expect(result.reason).toMatch(/relay on your device/i);
    expect(result.signer?.id).toBe('aegis');
  });

  it('steers Amber to the bunker URL flow', () => {
    const result = recommendFlow('amber');
    expect(result.flow).toBe('bunker');
    expect(result.reason).toMatch(/bunker/i);
  });
});

describe('explainLocalRelayFailure', () => {
  it('names the affected signers and points at the working flow', () => {
    const copy = explainLocalRelayFailure();
    expect(copy).toContain('Aegis');
    expect(copy).toMatch(/QR code/);
    expect(copy).toMatch(/same device/);
  });

  it('agrees subject and verb for the current registry size', () => {
    // Generated copy is user-facing; "Aegis run a relay" shipped once already.
    const affected = SIGNERS.filter((s) => s.quirks.includes('local-relay'));
    const copy = explainLocalRelayFailure();
    if (affected.length === 1) {
      expect(copy).toMatch(/runs a relay/);
      expect(copy).toMatch(/from it only/);
    } else {
      expect(copy).toMatch(/run a relay/);
      expect(copy).toMatch(/from them only/);
    }
  });

  it('stays in sync with the registry rather than hardcoding names', () => {
    // The whole point: a new local-relay signer appears here automatically.
    const expected = SIGNERS.filter((s) => s.quirks.includes('local-relay'));
    const copy = explainLocalRelayFailure();
    for (const signer of expected) {
      expect(copy).toContain(signer.name);
    }
  });
});

describe('quirk helpers', () => {
  it('flags Primal as needing a sticky client key', () => {
    expect(requiresStickyClientKey('primal')).toBe(true);
  });

  it('defaults to sticky for unknown signers', () => {
    // Restore never re-connects anyway; the safe default matches that.
    expect(requiresStickyClientKey('who-knows')).toBe(true);
    expect(requiresStickyClientKey()).toBe(true);
  });

  it('flags Amber QR pairing as unreliable', () => {
    expect(pairingUnreliable('amber')).toBe(true);
  });

  it('does not flag signers with working QR pairing', () => {
    expect(pairingUnreliable('primal')).toBe(false);
    expect(pairingUnreliable('aegis')).toBe(false);
    expect(pairingUnreliable()).toBe(false);
  });
});

describe('signersForPlatform', () => {
  it('lists iOS signers', () => {
    const ids = signersForPlatform('ios').map((s) => s.id);
    expect(ids).toContain('aegis');
    expect(ids).toContain('clave');
  });

  it('lists Amber only for Android', () => {
    expect(signersForPlatform('android').map((s) => s.id)).toContain('amber');
    expect(signersForPlatform('ios').map((s) => s.id)).not.toContain('amber');
  });

  it('returns an empty list rather than throwing for an unused platform', () => {
    expect(Array.isArray(signersForPlatform('linux'))).toBe(true);
  });
});
