/**
 * NIP-07 browser extension signer.
 *
 * Wrapped in the same interface and the same timeout discipline as the remote
 * signer: extensions can also hang (waiting on a prompt the user never sees, or
 * a locked wallet), and some return junk instead of a string.
 */

import type { EventTemplate, VerifiedEvent } from 'nostr-tools';

import { DEFAULT_TIMEOUTS, guard, type TimeoutConfig } from '../async.js';
import { OrbitalError } from '../errors.js';
import type { EncryptionScheme, Logger, OrbitalSigner, SignerType } from '../types.js';

interface Nip07Provider {
  getPublicKey(): Promise<string>;
  signEvent(event: EventTemplate): Promise<VerifiedEvent>;
  getRelays?(): Promise<Record<string, { read: boolean; write: boolean }>>;
  nip04?: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
    decrypt(pubkey: string, ciphertext: string): Promise<string>;
  };
  nip44?: {
    encrypt(pubkey: string, plaintext: string): Promise<string>;
    decrypt(pubkey: string, ciphertext: string): Promise<string>;
  };
}

function provider(): Nip07Provider | null {
  if (typeof window === 'undefined') return null;
  const candidate = (window as { nostr?: Nip07Provider }).nostr;
  return candidate ?? null;
}

export function hasNip07(): boolean {
  return provider() !== null;
}

/**
 * Extensions inject `window.nostr` asynchronously, so a check at page load can
 * miss one that appears a moment later.
 */
export async function waitForNip07(timeoutMs = 3000, intervalMs = 100): Promise<boolean> {
  if (hasNip07()) return true;
  if (typeof window === 'undefined') return false;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    if (hasNip07()) return true;
  }
  return false;
}

export interface Nip07Options {
  timeouts?: TimeoutConfig;
  logger?: Logger;
}

export class Nip07Signer implements OrbitalSigner {
  readonly type: SignerType = 'nip07';

  private readonly timeouts: TimeoutConfig;
  private cachedPubkey: string | null = null;

  constructor(private readonly options: Nip07Options = {}) {
    this.timeouts = options.timeouts ?? DEFAULT_TIMEOUTS;
  }

  static async create(options: Nip07Options & { wait?: boolean } = {}): Promise<Nip07Signer> {
    const available = options.wait === false ? hasNip07() : await waitForNip07();
    if (!available) {
      throw new OrbitalError(
        'UNSUPPORTED',
        'No NIP-07 browser extension found. Install one, or connect a remote signer instead.',
      );
    }
    return new Nip07Signer(options);
  }

  private get api(): Nip07Provider {
    const api = provider();
    if (!api) {
      throw new OrbitalError('UNSUPPORTED', 'The NIP-07 extension is no longer available');
    }
    return api;
  }

  async getPublicKey(): Promise<string> {
    if (this.cachedPubkey) return this.cachedPubkey;
    this.cachedPubkey = await guard(
      this.api.getPublicKey(),
      this.timeouts.publicKey,
      'APPROVAL_TIMEOUT',
      'Extension public key',
    );
    return this.cachedPubkey;
  }

  async signEvent(event: EventTemplate): Promise<VerifiedEvent> {
    return guard(this.api.signEvent(event), this.timeouts.sign, 'SIGN_TIMEOUT', 'Event signing');
  }

  async nip44Encrypt(pubkey: string, plaintext: string): Promise<string> {
    const nip44 = this.api.nip44;
    if (!nip44) {
      throw new OrbitalError('UNSUPPORTED', 'This extension does not support NIP-44 encryption');
    }
    return this.text(
      guard(nip44.encrypt(pubkey, plaintext), this.timeouts.crypt, 'ENCRYPT_TIMEOUT', 'NIP-44 encrypt'),
    );
  }

  async nip44Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    const nip44 = this.api.nip44;
    if (!nip44) {
      throw new OrbitalError('UNSUPPORTED', 'This extension does not support NIP-44 encryption');
    }
    return this.text(
      guard(nip44.decrypt(pubkey, ciphertext), this.timeouts.crypt, 'DECRYPT_TIMEOUT', 'NIP-44 decrypt'),
    );
  }

  async nip04Encrypt(pubkey: string, plaintext: string): Promise<string> {
    const nip04 = this.api.nip04;
    if (!nip04) {
      throw new OrbitalError('UNSUPPORTED', 'This extension does not support NIP-04 encryption');
    }
    return this.text(
      guard(nip04.encrypt(pubkey, plaintext), this.timeouts.crypt, 'ENCRYPT_TIMEOUT', 'NIP-04 encrypt'),
    );
  }

  async nip04Decrypt(pubkey: string, ciphertext: string): Promise<string> {
    const nip04 = this.api.nip04;
    if (!nip04) {
      throw new OrbitalError('UNSUPPORTED', 'This extension does not support NIP-04 encryption');
    }
    return this.text(
      guard(nip04.decrypt(pubkey, ciphertext), this.timeouts.crypt, 'DECRYPT_TIMEOUT', 'NIP-04 decrypt'),
    );
  }

  async encrypt(pubkey: string, plaintext: string, scheme?: EncryptionScheme): Promise<string> {
    if (scheme === 'nip04') return this.nip04Encrypt(pubkey, plaintext);
    if (scheme === 'nip44') return this.nip44Encrypt(pubkey, plaintext);
    return this.api.nip44
      ? this.nip44Encrypt(pubkey, plaintext)
      : this.nip04Encrypt(pubkey, plaintext);
  }

  async decrypt(pubkey: string, ciphertext: string, scheme?: EncryptionScheme): Promise<string> {
    if (scheme === 'nip04') return this.nip04Decrypt(pubkey, ciphertext);
    if (scheme === 'nip44') return this.nip44Decrypt(pubkey, ciphertext);
    if (ciphertext.includes('?iv=')) return this.nip04Decrypt(pubkey, ciphertext);
    return this.api.nip44
      ? this.nip44Decrypt(pubkey, ciphertext)
      : this.nip04Decrypt(pubkey, ciphertext);
  }

  async getRelays(): Promise<string[]> {
    if (!this.api.getRelays) return [];
    try {
      const relays = await guard(
        this.api.getRelays(),
        this.timeouts.crypt,
        'UNKNOWN',
        'Extension relay list',
      );
      return Object.entries(relays ?? {})
        .filter(([, policy]) => policy?.write !== false)
        .map(([url]) => url);
    } catch (error) {
      this.options.logger?.debug('extension getRelays failed', error);
      return [];
    }
  }

  async close(): Promise<void> {
    // Nothing to release; the extension owns its own lifecycle.
    this.cachedPubkey = null;
  }

  /** Some extensions resolve with `{}` instead of a string. */
  private async text(promise: Promise<unknown>): Promise<string> {
    const value = await promise;
    if (typeof value !== 'string' || !value.trim()) {
      throw new OrbitalError(
        'UNKNOWN',
        'The extension returned an invalid encryption result',
      );
    }
    return value;
  }
}
