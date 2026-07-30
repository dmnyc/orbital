/**
 * Vue adapter.
 *
 * A thin reactive mirror of OrbitalClient — no UI, no styling. The four
 * consuming apps span Tailwind v3, Tailwind v4 with shadcn tokens, and plain
 * hand-written CSS, so no shared component could serve them. They get state and
 * render it themselves.
 */

import { computed, onScopeDispose, readonly, ref, shallowRef, type Ref } from 'vue';

import { OrbitalClient } from '../client.js';
import { OrbitalError, describeError } from '../errors.js';
import type {
  ConnectResult,
  ConnectStage,
  OrbitalConfig,
  OrbitalSession,
  OrbitalSigner,
  PairingHandle,
} from '../types.js';

export interface UseOrbitalReturn {
  client: OrbitalClient;

  // state
  signer: Readonly<Ref<OrbitalSigner | null>>;
  session: Readonly<Ref<OrbitalSession | null>>;
  pubkey: Readonly<Ref<string | null>>;
  isConnected: Readonly<Ref<boolean>>;
  isConnecting: Readonly<Ref<boolean>>;
  stage: Readonly<Ref<ConnectStage | null>>;
  authUrl: Readonly<Ref<string | null>>;
  error: Readonly<Ref<OrbitalError | null>>;
  /** Ready-to-render copy for `error`, or null. Override by ignoring it. */
  errorMessage: Readonly<Ref<string | null>>;

  // QR pairing
  pairingUri: Readonly<Ref<string | null>>;

  // actions
  connectBunker(input: string): Promise<ConnectResult | null>;
  connectExtension(): Promise<ConnectResult | null>;
  connectNsec(input: string): Promise<ConnectResult | null>;
  startPairing(): PairingHandle;
  cancelPairing(): void;
  restore(): Promise<ConnectResult | null>;
  disconnect(options?: { forget?: boolean }): Promise<void>;
  clearError(): void;
}

export function useOrbital(config: OrbitalConfig | OrbitalClient): UseOrbitalReturn {
  const client = config instanceof OrbitalClient ? config : new OrbitalClient(config);

  // shallowRef: a signer holds sockets and must not be deeply proxied.
  const signer = shallowRef<OrbitalSigner | null>(client.signer);
  const session = shallowRef<OrbitalSession | null>(client.session);
  const isConnecting = ref(client.isConnecting);
  const stage = ref<ConnectStage | null>(null);
  const authUrl = ref<string | null>(null);
  const error = shallowRef<OrbitalError | null>(null);
  const pairingUri = ref<string | null>(null);

  let activePairing: PairingHandle | null = null;

  const sync = () => {
    signer.value = client.signer;
    session.value = client.session;
    isConnecting.value = client.isConnecting;
  };

  const offStage = client.on('stage', (event) => {
    stage.value = event.stage;
    if (event.authUrl) authUrl.value = event.authUrl;
  });
  const offConnected = client.on('connected', () => {
    error.value = null;
    authUrl.value = null;
    pairingUri.value = null;
    sync();
  });
  const offDisconnected = client.on('disconnected', () => {
    stage.value = null;
    authUrl.value = null;
    pairingUri.value = null;
    sync();
  });
  const offError = client.on('error', (err) => {
    error.value = err;
    sync();
  });

  onScopeDispose(() => {
    offStage();
    offConnected();
    offDisconnected();
    offError();
    // Don't disconnect here: the client usually outlives the component that
    // rendered the login form, and tearing down the signer on unmount would
    // silently log the user out.
    activePairing?.cancel();
  });

  /** Errors are captured into `error` and returned as null, so templates can
   *  bind without every call site needing its own try/catch. */
  const attempt = async (run: () => Promise<ConnectResult>): Promise<ConnectResult | null> => {
    error.value = null;
    isConnecting.value = true;
    try {
      const result = await run();
      sync();
      return result;
    } catch {
      // The 'error' listener already stored the normalized error.
      sync();
      return null;
    } finally {
      isConnecting.value = false;
    }
  };

  return {
    client,

    signer: readonly(signer) as Readonly<Ref<OrbitalSigner | null>>,
    session: readonly(session) as Readonly<Ref<OrbitalSession | null>>,
    pubkey: computed(() => session.value?.pubkey ?? null),
    isConnected: computed(() => signer.value !== null),
    isConnecting: readonly(isConnecting),
    stage: readonly(stage),
    authUrl: readonly(authUrl),
    error: readonly(error) as Readonly<Ref<OrbitalError | null>>,
    errorMessage: computed(() => (error.value ? describeError(error.value) : null)),
    pairingUri: readonly(pairingUri),

    connectBunker: (input) => attempt(() => client.connectBunker(input)),
    connectExtension: () => attempt(() => client.connectExtension()),
    connectNsec: (input) => attempt(() => client.connectNsec(input)),

    startPairing() {
      activePairing?.cancel();
      error.value = null;
      const handle = client.startPairing();
      activePairing = handle;
      pairingUri.value = handle.uri;

      // Surface the outcome through the same reactive state, while still
      // handing the caller the promise if it wants to await directly.
      handle.completed
        .then(() => sync())
        .catch(() => sync());

      return handle;
    },

    cancelPairing() {
      activePairing?.cancel();
      activePairing = null;
      pairingUri.value = null;
      stage.value = null;
    },

    async restore() {
      const result = await client.restore();
      sync();
      return result;
    },

    async disconnect(options) {
      await client.disconnect(options ?? {});
      sync();
    },

    clearError() {
      error.value = null;
    },
  };
}

export { OrbitalConnect } from './OrbitalConnect.js';
