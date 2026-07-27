/**
 * Storage adapters.
 *
 * Session persistence is pluggable because the consuming apps span a Vite SPA,
 * a Next.js app that renders on the server, and potentially React Native. A
 * direct `localStorage` call at the wrong moment throws during SSR, so nothing
 * here touches a global until it is actually called.
 */

import type { Logger, OrbitalSession, StorageAdapter } from './types.js';

/** In-memory fallback. Used automatically when there is no DOM. */
export class MemoryStorage implements StorageAdapter {
  private map = new Map<string, string>();

  get(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  set(key: string, value: string): void {
    this.map.set(key, value);
  }

  remove(key: string): void {
    this.map.delete(key);
  }
}

/** localStorage wrapper that degrades instead of throwing (Safari private mode
 *  rejects writes, and quota errors are real). */
export class LocalStorage implements StorageAdapter {
  constructor(private readonly logger?: Logger) {}

  private get backing(): Storage | null {
    try {
      if (typeof globalThis === 'undefined') return null;
      const store = (globalThis as { localStorage?: Storage }).localStorage;
      return store ?? null;
    } catch {
      // Accessing localStorage can itself throw when cookies are blocked.
      return null;
    }
  }

  get(key: string): string | null {
    try {
      return this.backing?.getItem(key) ?? null;
    } catch (error) {
      this.logger?.warn('[orbital] storage read failed', error);
      return null;
    }
  }

  set(key: string, value: string): void {
    try {
      this.backing?.setItem(key, value);
    } catch (error) {
      this.logger?.warn('[orbital] storage write failed', error);
    }
  }

  remove(key: string): void {
    try {
      this.backing?.removeItem(key);
    } catch (error) {
      this.logger?.warn('[orbital] storage remove failed', error);
    }
  }
}

/** Pick a sensible default for the current environment. */
export function defaultStorage(logger?: Logger): StorageAdapter {
  const hasDom =
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as { localStorage?: unknown }).localStorage !== 'undefined';
  return hasDom ? new LocalStorage(logger) : new MemoryStorage();
}

/**
 * Reads and writes the session record.
 *
 * Owning serialization here — rather than leaving each app to hex-encode the
 * client key itself, as mutable and wordswithzaps both do in their React
 * layers — keeps the persistence format consistent and versioned.
 */
export class SessionStore {
  private readonly key: string;

  constructor(
    private readonly storage: StorageAdapter,
    prefix: string,
    private readonly maxAge: number,
    private readonly logger?: Logger,
  ) {
    this.key = `${prefix}:session`;
  }

  load(): OrbitalSession | null {
    const raw = this.storage.get(this.key);
    if (!raw) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.logger?.warn('[orbital] discarding unparseable session');
      this.clear();
      return null;
    }

    const session = parsed as OrbitalSession;
    if (!session || typeof session !== 'object' || !session.type || !session.pubkey) {
      this.logger?.warn('[orbital] discarding malformed session');
      this.clear();
      return null;
    }

    if (this.maxAge > 0 && session.createdAt && Date.now() - session.createdAt > this.maxAge) {
      this.logger?.debug('[orbital] session expired');
      this.clear();
      return null;
    }

    return session;
  }

  save(session: OrbitalSession): void {
    try {
      this.storage.set(this.key, JSON.stringify(session));
    } catch (error) {
      this.logger?.warn('[orbital] could not persist session', error);
    }
  }

  clear(): void {
    this.storage.remove(this.key);
  }
}

export const silentLogger: Logger = {
  debug: () => {},
  warn: () => {},
  error: () => {},
};

export function consoleLogger(prefix = '[orbital]'): Logger {
  return {
    debug: (...args) => console.debug(prefix, ...args),
    warn: (...args) => console.warn(prefix, ...args),
    error: (...args) => console.error(prefix, ...args),
  };
}
