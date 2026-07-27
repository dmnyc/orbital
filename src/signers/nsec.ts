/**
 * Local secret key signer.
 *
 * Signs in-process, so there is no timeout or concurrency concern. The security
 * posture is deliberately conservative: the key is held in memory, never
 * serialized into a session, and `close()` zeroes it. Orbital will not persist
 * an nsec — if an app wants that, it has to opt in explicitly with its own
 * storage, and own the consequences.
 */

import { finalizeEvent, getPublicKey, nip19 } from 'nostr-tools';
import { nip04, nip44 } from 'nostr-tools';
import { hexToBytes } from 'nostr-tools/utils';
import type { EventTemplate, VerifiedEvent } from 'nostr-tools';

import { OrbitalError } from '../errors.js';
import type { EncryptionScheme, OrbitalSigner, SignerType } from '../types.js';

export class NsecSigner implements OrbitalSigner {
  readonly type: SignerType = 'nsec';

  private secretKey: Uint8Array | null;
  private readonly pubkey: string;

  constructor(secretKey: Uint8Array) {
    if (!secretKey || secretKey.length !== 32) {
      throw new OrbitalError('INVALID_INPUT', 'A secret key must be 32 bytes');
    }
    this.secretKey = secretKey;
    this.pubkey = getPublicKey(secretKey);
  }

  /** Accepts an `nsec1…` bech32 string or 64-char hex. */
  static fromString(input: string): NsecSigner {
    const trimmed = input.trim();

    if (trimmed.startsWith('nsec')) {
      let decoded: nip19.DecodedResult;
      try {
        decoded = nip19.decode(trimmed);
      } catch {
        throw new OrbitalError('INVALID_INPUT', 'That is not a valid nsec key');
      }
      if (decoded.type !== 'nsec') {
        throw new OrbitalError(
          'INVALID_INPUT',
          `That is a ${decoded.type} key, not a private key (nsec)`,
        );
      }
      return new NsecSigner(decoded.data as Uint8Array);
    }

    // Reject other bech32 identities with a message that names what was pasted,
    // rather than a generic failure.
    const identity = /^(npub|nprofile|nevent|naddr|note)/.exec(trimmed);
    if (identity) {
      throw new OrbitalError(
        'INVALID_INPUT',
        `That is a ${identity[1]} (public) identifier, not a private key (nsec)`,
      );
    }

    if (!/^[0-9a-f]{64}$/i.test(trimmed)) {
      throw new OrbitalError('INVALID_INPUT', 'Expected an nsec key or 64 hex characters');
    }
    return new NsecSigner(hexToBytes(trimmed));
  }

  private get key(): Uint8Array {
    if (!this.secretKey) {
      throw new OrbitalError('NOT_CONNECTED', 'This signer has been destroyed');
    }
    return this.secretKey;
  }

  async getPublicKey(): Promise<string> {
    this.key; // throws if destroyed
    return this.pubkey;
  }

  async signEvent(event: EventTemplate): Promise<VerifiedEvent> {
    return finalizeEvent(event, this.key);
  }

  async nip44Encrypt(pubkey: string, plaintext: string): Promise<string> {
    return nip44.v2.encrypt(plaintext, nip44.v2.utils.getConversationKey(this.key, pubkey));
  }

  async nip44Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    return nip44.v2.decrypt(ciphertext, nip44.v2.utils.getConversationKey(this.key, pubkey));
  }

  async nip04Encrypt(pubkey: string, plaintext: string): Promise<string> {
    return nip04.encrypt(this.key, pubkey, plaintext);
  }

  async nip04Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    return nip04.decrypt(this.key, pubkey, ciphertext);
  }

  async encrypt(pubkey: string, plaintext: string, scheme?: EncryptionScheme): Promise<string> {
    return scheme === 'nip04'
      ? this.nip04Encrypt(pubkey, plaintext)
      : this.nip44Encrypt(pubkey, plaintext);
  }

  async decrypt(pubkey: string, ciphertext: string, scheme?: EncryptionScheme): Promise<string> {
    if (scheme === 'nip04') return this.nip04Decrypt(pubkey, ciphertext);
    if (scheme === 'nip44') return this.nip44Decrypt(pubkey, ciphertext);
    return ciphertext.includes('?iv=')
      ? this.nip04Decrypt(pubkey, ciphertext)
      : this.nip44Decrypt(pubkey, ciphertext);
  }

  async close(): Promise<void> {
    // Overwrite before dropping the reference so the key doesn't linger in a
    // heap snapshot any longer than necessary.
    if (this.secretKey) this.secretKey.fill(0);
    this.secretKey = null;
  }
}
