import { describe, it, expect, beforeEach } from 'vitest';
import {
  MemoryStorage,
  NsecSigner,
  OrbitalClient,
  OrbitalError,
  SessionStore,
  silentLogger,
  type OrbitalSession,
} from '../src/index.js';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { bytesToHex } from 'nostr-tools/utils';

const DAY = 24 * 60 * 60 * 1000;

function session(overrides: Partial<OrbitalSession> = {}): OrbitalSession {
  return {
    type: 'nip46',
    pubkey: 'a'.repeat(64),
    bunkerPointer: { pubkey: 'b'.repeat(64), relays: ['wss://relay.example'], secret: null },
    clientSecretKey: 'c'.repeat(64),
    createdAt: Date.now(),
    ...overrides,
  };
}

describe('SessionStore', () => {
  let storage: MemoryStorage;
  let store: SessionStore;

  beforeEach(() => {
    storage = new MemoryStorage();
    store = new SessionStore(storage, 'test', 7 * DAY, silentLogger);
  });

  it('round-trips a session', () => {
    const original = session();
    store.save(original);
    expect(store.load()).toEqual(original);
  });

  it('namespaces its key by prefix', () => {
    store.save(session());
    expect(storage.get('test:session')).toBeTruthy();
    expect(new SessionStore(storage, 'other', 7 * DAY).load()).toBeNull();
  });

  it('returns null when nothing is stored', () => {
    expect(store.load()).toBeNull();
  });

  it('discards and clears an expired session', () => {
    store.save(session({ createdAt: Date.now() - 8 * DAY }));
    expect(store.load()).toBeNull();
    // Must be cleared, not merely rejected, or it is re-read on every load.
    expect(storage.get('test:session')).toBeNull();
  });

  it('keeps a session inside the window', () => {
    store.save(session({ createdAt: Date.now() - 6 * DAY }));
    expect(store.load()).not.toBeNull();
  });

  it('honors a disabled expiry', () => {
    const forever = new SessionStore(storage, 'test', 0, silentLogger);
    forever.save(session({ createdAt: 0 }));
    expect(forever.load()).not.toBeNull();
  });

  it('discards unparseable JSON', () => {
    storage.set('test:session', '{not json');
    expect(store.load()).toBeNull();
    expect(storage.get('test:session')).toBeNull();
  });

  it('discards a structurally invalid session', () => {
    storage.set('test:session', JSON.stringify({ nope: true }));
    expect(store.load()).toBeNull();
  });

  it('clears on request', () => {
    store.save(session());
    store.clear();
    expect(store.load()).toBeNull();
  });
});

describe('OrbitalClient', () => {
  it('requires an appName', () => {
    // @ts-expect-error deliberately invalid config
    expect(() => new OrbitalClient({})).toThrow(OrbitalError);
  });

  it('starts disconnected', () => {
    const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
    expect(client.isConnected).toBe(false);
    expect(client.signer).toBeNull();
    expect(client.pubkey).toBeNull();
    expect(client.hasSavedSession()).toBe(false);
  });

  it('requireSigner throws NOT_CONNECTED before login', () => {
    const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
    expect(() => client.requireSigner()).toThrow(OrbitalError);
    try {
      client.requireSigner();
    } catch (error) {
      expect(OrbitalError.is(error, 'NOT_CONNECTED')).toBe(true);
    }
  });

  it('connects with an nsec and exposes a unified signer', async () => {
    const secretKey = generateSecretKey();
    const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });

    const result = await client.connectNsec(bytesToHex(secretKey));

    expect(result.pubkey).toBe(getPublicKey(secretKey));
    expect(client.isConnected).toBe(true);
    expect(client.signer?.type).toBe('nsec');
  });

  it('never persists an nsec session', async () => {
    const storage = new MemoryStorage();
    const client = new OrbitalClient({ appName: 'Test', storage });
    await client.connectNsec(bytesToHex(generateSecretKey()));

    // A local key must not survive a reload, so restore can never resurrect it.
    expect(client.hasSavedSession()).toBe(false);
    expect(storage.get('orbital:session')).toBeNull();
  });

  it('emits connected and disconnected', async () => {
    const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
    const events: string[] = [];
    client.on('connected', () => events.push('connected'));
    client.on('disconnected', () => events.push('disconnected'));

    await client.connectNsec(bytesToHex(generateSecretKey()));
    await client.disconnect();

    expect(events).toEqual(['connected', 'disconnected']);
  });

  it('emits a normalized error and rethrows it', async () => {
    const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
    const seen: OrbitalError[] = [];
    client.on('error', (error) => seen.push(error));

    await expect(client.connectNsec('npub1definitelynotansec')).rejects.toThrow(OrbitalError);
    expect(seen[0]?.code).toBe('INVALID_INPUT');
  });

  it('clears signer state on disconnect', async () => {
    const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
    await client.connectNsec(bytesToHex(generateSecretKey()));
    await client.disconnect();

    expect(client.isConnected).toBe(false);
    expect(client.signer).toBeNull();
    expect(client.session).toBeNull();
  });

  it('lets listeners unsubscribe', async () => {
    const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
    let count = 0;
    const off = client.on('connected', () => count++);
    off();
    await client.connectNsec(bytesToHex(generateSecretKey()));
    expect(count).toBe(0);
  });

  it('survives a throwing listener', async () => {
    const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
    client.on('connected', () => {
      throw new Error('listener blew up');
    });
    await expect(client.connectNsec(bytesToHex(generateSecretKey()))).resolves.toBeTruthy();
  });

  describe('restore', () => {
    it('returns null with no saved session', async () => {
      const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
      await expect(client.restore()).resolves.toBeNull();
    });

    it('clears a stale nsec record instead of resurrecting it', async () => {
      const storage = new MemoryStorage();
      storage.set(
        'orbital:session',
        JSON.stringify({ type: 'nsec', pubkey: 'a'.repeat(64), createdAt: Date.now() }),
      );
      const client = new OrbitalClient({ appName: 'Test', storage });

      await expect(client.restore()).resolves.toBeNull();
      expect(storage.get('orbital:session')).toBeNull();
    });

    it('resolves null and clears when a nip46 session lacks bunker details', async () => {
      const storage = new MemoryStorage();
      storage.set(
        'orbital:session',
        JSON.stringify({ type: 'nip46', pubkey: 'a'.repeat(64), createdAt: Date.now() }),
      );
      const client = new OrbitalClient({ appName: 'Test', storage });

      // A failed restore is a logged-out state, not an exception to surface —
      // and the bad record must be cleared or it wedges every page load.
      await expect(client.restore()).resolves.toBeNull();
      expect(storage.get('orbital:session')).toBeNull();
    });

    it('does not resurrect an expired session', async () => {
      const storage = new MemoryStorage();
      storage.set('orbital:session', JSON.stringify(session({ createdAt: Date.now() - 30 * DAY })));
      const client = new OrbitalClient({ appName: 'Test', storage });
      await expect(client.restore()).resolves.toBeNull();
    });
  });

  it('rejects a second concurrent connect attempt', async () => {
    const client = new OrbitalClient({ appName: 'Test', storage: new MemoryStorage() });
    const hex = bytesToHex(generateSecretKey());
    const first = client.connectNsec(hex);
    await expect(client.connectNsec(hex)).rejects.toThrow(OrbitalError);
    await first;
  });
});

describe('NsecSigner', () => {
  it('accepts hex and derives the right pubkey', async () => {
    const secretKey = generateSecretKey();
    const signer = new NsecSigner(secretKey);
    await expect(signer.getPublicKey()).resolves.toBe(getPublicKey(secretKey));
  });

  it('names the key type when given a public identifier', () => {
    try {
      NsecSigner.fromString('npub1' + 'q'.repeat(58));
      expect.unreachable('should have thrown');
    } catch (error) {
      expect((error as Error).message).toMatch(/npub/);
      expect((error as Error).message).toMatch(/not a private key/);
    }
  });

  it('rejects malformed input', () => {
    expect(() => NsecSigner.fromString('hello')).toThrow(OrbitalError);
    expect(() => NsecSigner.fromString('')).toThrow(OrbitalError);
  });

  it('rejects a wrong-length key', () => {
    expect(() => new NsecSigner(new Uint8Array(16))).toThrow(OrbitalError);
  });

  it('round-trips NIP-44 encryption', async () => {
    const alice = new NsecSigner(generateSecretKey());
    const bobKey = generateSecretKey();
    const bob = new NsecSigner(bobKey);

    const ciphertext = await alice.encrypt(await bob.getPublicKey(), 'zombie hunt');
    const plaintext = await bob.decrypt(await alice.getPublicKey(), ciphertext);

    expect(plaintext).toBe('zombie hunt');
  });

  it('routes a nip04 payload by its ?iv= marker', async () => {
    const alice = new NsecSigner(generateSecretKey());
    const bob = new NsecSigner(generateSecretKey());

    const ciphertext = await alice.nip04Encrypt(await bob.getPublicKey(), 'legacy');
    expect(ciphertext).toContain('?iv=');
    // decrypt() must detect the scheme rather than guessing nip44 and failing.
    await expect(bob.decrypt(await alice.getPublicKey(), ciphertext)).resolves.toBe('legacy');
  });

  it('signs a verifiable event', async () => {
    const signer = new NsecSigner(generateSecretKey());
    const signed = await signer.signEvent({
      kind: 1,
      content: 'brains',
      tags: [],
      created_at: Math.floor(Date.now() / 1000),
    });

    expect(signed.pubkey).toBe(await signer.getPublicKey());
    expect(signed.sig).toMatch(/^[0-9a-f]{128}$/);
  });

  it('zeroes the key on close and refuses further use', async () => {
    const secretKey = generateSecretKey();
    const signer = new NsecSigner(secretKey);
    await signer.close();

    expect(secretKey.every((byte) => byte === 0)).toBe(true);
    await expect(signer.signEvent({ kind: 1, content: '', tags: [], created_at: 0 })).rejects.toThrow(
      OrbitalError,
    );
  });
});
