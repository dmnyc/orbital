/**
 * React adapter.
 *
 * Mirrors the Vue adapter: a useOrbital hook that tracks OrbitalClient state
 * reactively, and an <OrbitalConnect> component. Both work on React 18 and 19.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { OrbitalClient } from '../client.js';
import { describeError, OrbitalError } from '../errors.js';
import type {
  ConnectResult,
  ConnectStage,
  OrbitalConfig,
  OrbitalSession,
  OrbitalSigner,
} from '../types.js';

const STAGE_COPY: Record<ConnectStage, string> = {
  parsing: 'Validating connection string…',
  'checking-relays': 'Checking relay reachability…',
  connecting: 'Connecting to the signer…',
  'awaiting-approval': 'Waiting for approval in your signer app…',
  'auth-url': 'Open this link to approve the connection:',
  'fetching-pubkey': 'Almost there…',
  ready: 'Connected.',
};

export interface UseOrbitalReturn {
  client: OrbitalClient;
  signer: OrbitalSigner | null;
  session: OrbitalSession | null;
  pubkey: string | null;
  isConnected: boolean;
  isConnecting: boolean;
  stage: ConnectStage | null;
  stageCopy: string | null;
  authUrl: string | null;
  error: OrbitalError | null;
  errorMessage: string | null;
  pairingUri: string | null;

  connectBunker(input: string): Promise<ConnectResult | null>;
  connectExtension(): Promise<ConnectResult | null>;
  connectNsec(input: string): Promise<ConnectResult | null>;
  startPairing(): void;
  cancelPairing(): void;
  restore(): Promise<ConnectResult | null>;
  disconnect(options?: { forget?: boolean }): Promise<void>;
  clearError(): void;
}

export function useOrbital(config: OrbitalConfig | OrbitalClient): UseOrbitalReturn {
  // The client is created once and kept stable across re-renders. If a config
  // object is passed, a new client is built lazily on first render.
  const clientRef = useRef<OrbitalClient | null>(null);
  if (clientRef.current === null) {
    clientRef.current =
      config instanceof OrbitalClient ? config : new OrbitalClient(config);
  }
  const client = clientRef.current;

  const [signer, setSigner] = useState<OrbitalSigner | null>(client.signer);
  const [session, setSession] = useState<OrbitalSession | null>(client.session);
  const [isConnecting, setIsConnecting] = useState(false);
  const [stage, setStage] = useState<ConnectStage | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [error, setError] = useState<OrbitalError | null>(null);
  const [pairingUri, setPairingUri] = useState<string | null>(null);
  const activePairingRef = useRef<{ cancel(): void } | null>(null);

  // Subscribe to the client's event stream. Re-subscribing on every render
  // would double-fire events, so this effect runs once.
  useEffect(() => {
    const offStage = client.on('stage', (event) => {
      setStage(event.stage);
      if (event.authUrl) setAuthUrl(event.authUrl);
    });
    const offConnected = client.on('connected', () => {
      setError(null);
      setAuthUrl(null);
      setPairingUri(null);
      setSigner(client.signer);
      setSession(client.session);
      setIsConnecting(false);
    });
    const offDisconnected = client.on('disconnected', () => {
      setStage(null);
      setAuthUrl(null);
      setPairingUri(null);
      setSigner(null);
      setSession(null);
    });
    const offError = client.on('error', (err) => {
      setError(err);
      setSigner(client.signer);
      setSession(client.session);
      setIsConnecting(false);
    });
    return () => {
      offStage();
      offConnected();
      offDisconnected();
      offError();
    };
  }, [client]);

  // Cancel any in-flight pairing if the component using this hook unmounts.
  useEffect(() => {
    return () => activePairingRef.current?.cancel();
  }, []);

  const attempt = useCallback(
    async (run: () => Promise<ConnectResult>): Promise<ConnectResult | null> => {
      setError(null);
      setIsConnecting(true);
      try {
        const result = await run();
        setSigner(client.signer);
        setSession(client.session);
        return result;
      } catch {
        // The 'error' listener already stored it.
        setSigner(client.signer);
        setSession(client.session);
        return null;
      } finally {
        setIsConnecting(false);
      }
    },
    [client],
  );

  const connectBunker = useCallback(
    (input: string) => attempt(() => client.connectBunker(input)),
    [attempt, client],
  );
  const connectExtension = useCallback(
    () => attempt(() => client.connectExtension()),
    [attempt, client],
  );
  const connectNsec = useCallback(
    (input: string) => attempt(() => client.connectNsec(input)),
    [attempt, client],
  );

  const startPairing = useCallback(() => {
    activePairingRef.current?.cancel();
    setError(null);
    const handle = client.startPairing();
    activePairingRef.current = handle;
    setPairingUri(handle.uri);
    handle.completed
      .then(() => {
        setSigner(client.signer);
        setSession(client.session);
      })
      .catch(() => {
        setSigner(client.signer);
        setSession(client.session);
      });
  }, [client]);

  const cancelPairing = useCallback(() => {
    activePairingRef.current?.cancel();
    activePairingRef.current = null;
    setPairingUri(null);
    setStage(null);
  }, []);

  const restore = useCallback(async () => {
    const result = await client.restore();
    setSigner(client.signer);
    setSession(client.session);
    return result;
  }, [client]);

  const disconnect = useCallback(
    async (options?: { forget?: boolean }) => {
      await client.disconnect(options ?? {});
      setSigner(null);
      setSession(null);
    },
    [client],
  );

  const clearError = useCallback(() => setError(null), []);

  return {
    client,
    signer,
    session,
    pubkey: session?.pubkey ?? null,
    isConnected: signer !== null,
    isConnecting,
    stage,
    stageCopy: stage ? STAGE_COPY[stage] : null,
    authUrl,
    error,
    errorMessage: error ? describeError(error) : null,
    pairingUri,
    connectBunker,
    connectExtension,
    connectNsec,
    startPairing,
    cancelPairing,
    restore,
    disconnect,
    clearError,
  };
}

export { OrbitalConnect } from './OrbitalConnectReact.js';
export { STAGE_COPY };
