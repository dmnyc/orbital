/**
 * <OrbitalConnect> — React version.
 *
 * Identical behavior, DOM structure, CSS classes, and stage order to the Vue
 * component. Skinned via the same CSS custom properties in styles.css. Works
 * on React 18 and 19.
 */

import { useState, type ReactNode } from 'react';

import { OrbitalError } from '../errors.js';
import { recommendFlow } from '../registry.js';
import { useOrbital } from './react.js';
import { OrbitalClient } from '../client.js';
import type { OrbitalConfig, SignerType } from '../types.js';

const METHOD_LABELS: Record<SignerType, string> = {
  nip46: 'Remote Signer',
  nip07: 'Browser Extension',
  nsec: 'Private Key',
};

const METHOD_HINTS: Record<SignerType, string> = {
  nip46: 'Connect with a bunker:// URL or scan a QR code',
  nip07: 'Use a NIP-07 browser extension (Alby, nos2x)',
  nsec: 'Sign in with your private key — stays in memory only',
};

type View = 'choose' | 'bunker' | 'qr' | 'nsec';

export interface OrbitalConnectProps {
  client?: OrbitalClient;
  config?: OrbitalConfig;
  methods?: SignerType[];
  signerHint?: string;
  className?: string;
  unstyled?: boolean;
  /** Render the QR code from `uri`. Each app already has a QR library. */
  qrRenderer?: (uri: string) => ReactNode;
  onConnected?: (result: { pubkey: string; type: SignerType }) => void;
  onError?: (error: OrbitalError) => void;
  onDisconnected?: () => void;
}

export function OrbitalConnect({
  client,
  config,
  methods = ['nip46', 'nip07', 'nsec'],
  signerHint,
  className = '',
  unstyled = false,
  qrRenderer,
  onConnected,
  onError,
  onDisconnected,
}: OrbitalConnectProps) {
  const orbital = useOrbital(client ?? (config as OrbitalConfig));
  const [view, setView] = useState<View>('choose');
  const [bunkerInput, setBunkerInput] = useState('');
  const [nsecInput, setNsecInput] = useState('');

  const flowRec = recommendFlow(signerHint ?? undefined);
  const rootClass = [unstyled ? '' : 'orbital', 'orbital-stack', className]
    .filter(Boolean)
    .join(' ');

  // --- handlers ----------------------------------------------------------

  const handleConnectBunker = async () => {
    const input = bunkerInput.trim();
    if (!input) return;
    const result = await orbital.connectBunker(input);
    if (result) {
      onConnected?.({ pubkey: result.pubkey, type: 'nip46' });
      setBunkerInput('');
    } else if (orbital.error) {
      onError?.(orbital.error);
    }
  };

  const handleStartQR = () => {
    orbital.startPairing();
    setView('qr');
  };

  const handleCancelQR = () => {
    orbital.cancelPairing();
    setView('choose');
  };

  const handleConnectExtension = async () => {
    const result = await orbital.connectExtension();
    if (result) onConnected?.({ pubkey: result.pubkey, type: 'nip07' });
    else if (orbital.error) onError?.(orbital.error);
  };

  const handleConnectNsec = async () => {
    const input = nsecInput.trim();
    if (!input) return;
    const result = await orbital.connectNsec(input);
    if (result) {
      onConnected?.({ pubkey: result.pubkey, type: 'nsec' });
      setNsecInput('');
    } else if (orbital.error) {
      onError?.(orbital.error);
    }
  };

  const handleDisconnect = async () => {
    await orbital.disconnect();
    onDisconnected?.();
    setView('choose');
  };

  const goBack = () => {
    orbital.clearError();
    setView('choose');
  };

  const showQRInstead = () => {
    orbital.clearError();
    handleStartQR();
  };

  // --- render: connected state ------------------------------------------

  if (orbital.isConnected && orbital.signer) {
    const pubkey = orbital.pubkey ?? '';
    const shortKey = pubkey ? `${pubkey.slice(0, 12)}…${pubkey.slice(-8)}` : '';
    return (
      <div className={rootClass}>
        <div className="orbital-identity">
          <span className="orbital-identity__key">{shortKey}</span>
          <span className="orbital-identity__method">
            {METHOD_LABELS[orbital.signer.type]}
          </span>
          <button className="orbital-btn orbital-btn--ghost" onClick={handleDisconnect}>
            Disconnect
          </button>
        </div>
        <div className="orbital-sr-only" aria-live="polite">
          Connected.
        </div>
      </div>
    );
  }

  // --- render: forms ----------------------------------------------------

  const showProgress = orbital.isConnecting && view !== 'choose';

  const isRelayError =
    orbital.error &&
    (OrbitalError.is(orbital.error, 'LOOPBACK_RELAY') ||
      OrbitalError.is(orbital.error, 'MIXED_CONTENT') ||
      OrbitalError.is(orbital.error, 'RELAYS_UNREACHABLE'));

  return (
    <div className={rootClass}>
      {showProgress ? (
        <div className="orbital-stack">
          <div className="orbital-status">
            <span className="orbital-spinner" aria-hidden="true" />
            <span>{orbital.stageCopy ?? 'Connecting…'}</span>
          </div>
          {orbital.authUrl && (
            <a
              className="orbital-btn orbital-btn--primary"
              href={orbital.authUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open approval page
            </a>
          )}
        </div>
      ) : view === 'bunker' ? (
        <div className="orbital-stack">
          <div className="orbital-field">
            <label className="orbital-label" htmlFor="orbital-bunker-input">
              Bunker URL or NIP-05
            </label>
            <input
              id="orbital-bunker-input"
              className="orbital-input"
              type="text"
              placeholder="bunker://… or name@domain.com"
              value={bunkerInput}
              onChange={(e) => setBunkerInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleConnectBunker();
              }}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <div className="orbital-row">
            <button
              className="orbital-btn orbital-btn--primary"
              onClick={handleConnectBunker}
              disabled={orbital.isConnecting || !bunkerInput.trim()}
            >
              Connect
            </button>
            <button className="orbital-btn orbital-btn--ghost" onClick={goBack}>
              Back
            </button>
          </div>
        </div>
      ) : view === 'qr' ? (
        <div className="orbital-stack">
          <div className="orbital-qr">
            {orbital.pairingUri && qrRenderer
              ? qrRenderer(orbital.pairingUri)
              : orbital.pairingUri && (
                  <div className="orbital-uri">
                    <span className="orbital-uri__text">{orbital.pairingUri}</span>
                  </div>
                )}
            {!orbital.pairingUri && (
              <p className="orbital-status">Generating QR code…</p>
            )}
          </div>
          <div className="orbital-row">
            <button className="orbital-btn orbital-btn--ghost" onClick={handleCancelQR}>
              Cancel
            </button>
          </div>
        </div>
      ) : view === 'nsec' ? (
        <div className="orbital-stack">
          <div className="orbital-field">
            <label className="orbital-label" htmlFor="orbital-nsec-input">
              Private key (nsec)
            </label>
            <input
              id="orbital-nsec-input"
              className="orbital-input"
              type="password"
              placeholder="nsec1…"
              value={nsecInput}
              onChange={(e) => setNsecInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleConnectNsec();
              }}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <p className="orbital-status">Your key stays in memory and is never saved.</p>
          <div className="orbital-row">
            <button
              className="orbital-btn orbital-btn--primary"
              onClick={handleConnectNsec}
              disabled={orbital.isConnecting || !nsecInput.trim()}
            >
              Sign in
            </button>
            <button className="orbital-btn orbital-btn--ghost" onClick={goBack}>
              Back
            </button>
          </div>
        </div>
      ) : (
        // Method chooser
        <div className="orbital-methods">
          {methods.map((method) => {
            const isRecommended =
              method === 'nip46' && flowRec.signer?.preferredFlow !== undefined;
            const showQR = method === 'nip46' && flowRec.flow === 'nostrconnect';

            const handleClick = () => {
              if (method === 'nip07') handleConnectExtension();
              else if (method === 'nsec') setView('nsec');
              else if (showQR) handleStartQR();
              else setView('bunker');
            };

            return (
              <button
                key={method}
                className={[
                  'orbital-method',
                  isRecommended ? 'orbital-method--recommended' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={handleClick}
                disabled={orbital.isConnecting}
              >
                <span className="orbital-method__label">{METHOD_LABELS[method]}</span>
                <span className="orbital-method__hint">{METHOD_HINTS[method]}</span>
                {isRecommended && flowRec.reason && (
                  <span className="orbital-badge">Recommended</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {orbital.error && (
        <div className="orbital-alert orbital-alert--error" role="alert">
          <p>{orbital.errorMessage}</p>
          {isRelayError ? (
            <a className="orbital-alert__action" onClick={showQRInstead}>
              Try QR code instead →
            </a>
          ) : (
            <a className="orbital-alert__action" onClick={goBack}>
              Try again
            </a>
          )}
        </div>
      )}

      <div className="orbital-sr-only" aria-live="polite" role="status">
        {orbital.stageCopy ?? ''}
        {orbital.errorMessage ?? ''}
      </div>
    </div>
  );
}
