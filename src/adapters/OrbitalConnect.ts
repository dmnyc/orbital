/**
 * <OrbitalConnect> — tier-1 drop-in connect component.
 *
 * Same DOM structure, behavior, stage order, error codes, and accessible
 * landmarks in every app. Skinned via the CSS custom properties in styles.css.
 * The only slot is the QR renderer, because each consuming app already has a
 * QR library (qrcode.react, qrcode-generator) and Orbital adds no dependency.
 *
 * Apps that want total visual control use useOrbital() (tier 2) instead.
 */

import { computed, defineComponent, h, ref, type PropType } from 'vue';

import { OrbitalClient } from '../client.js';
import { OrbitalError, describeError } from '../errors.js';
import { recommendFlow } from '../registry.js';
import { useOrbital } from './vue.js';
import type { ConnectStage, OrbitalConfig, SignerType } from '../types.js';

const STAGE_COPY: Record<ConnectStage, string> = {
  parsing: 'Validating connection string…',
  'checking-relays': 'Checking relay reachability…',
  connecting: 'Connecting to the signer…',
  'awaiting-approval': 'Waiting for approval in your signer app…',
  'auth-url': 'Open this link to approve the connection:',
  'fetching-pubkey': 'Almost there…',
  ready: 'Connected.',
};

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

export const OrbitalConnect = defineComponent({
  name: 'OrbitalConnect',

  props: {
    /** An existing client, or a config object to create one. */
    client: { type: Object as PropType<OrbitalClient>, default: null },
    config: { type: Object as PropType<OrbitalConfig>, default: null },
    /** Which sign-in methods to offer, in display order. */
    methods: {
      type: Array as PropType<SignerType[]>,
      default: () => ['nip46', 'nip07', 'nsec'] as SignerType[],
    },
    /** A registry signer id (e.g. 'aegis') to pre-recommend a flow. */
    signerHint: { type: String, default: null },
    /** Extra class for the root element — apps theme via tokens, not classes. */
    class: { type: String, default: '' },
    /** Skip the wrapper class so the app controls all styling. */
    unstyled: { type: Boolean, default: false },
  },

  emits: {
    connected: (_payload: { pubkey: string; type: SignerType }) => true,
    error: (_error: OrbitalError) => true,
    disconnected: () => true,
  },

  setup(props, { emit, slots }) {
    const orbital =
      props.client instanceof OrbitalClient
        ? useOrbital(props.client)
        : useOrbital(props.config as OrbitalConfig);

    const flowRec = computed(() => recommendFlow(props.signerHint ?? undefined));

    const view = ref<View>('choose');
    const bunkerInput = ref('');
    const nsecInput = ref('');

    // --- actions ----------------------------------------------------------

    const handleConnectBunker = async () => {
      const input = bunkerInput.value.trim();
      if (!input) return;
      const result = await orbital.connectBunker(input);
      if (result) {
        emit('connected', { pubkey: result.pubkey, type: 'nip46' });
        bunkerInput.value = '';
      } else if (orbital.error.value) {
        emit('error', orbital.error.value);
      }
    };

    const handleStartQR = () => {
      orbital.startPairing();
      view.value = 'qr';
    };

    const handleCancelQR = () => {
      orbital.cancelPairing();
      view.value = 'choose';
    };

    const handleConnectExtension = async () => {
      const result = await orbital.connectExtension();
      if (result) emit('connected', { pubkey: result.pubkey, type: 'nip07' });
      else if (orbital.error.value) emit('error', orbital.error.value);
    };

    const handleConnectNsec = async () => {
      const input = nsecInput.value.trim();
      if (!input) return;
      const result = await orbital.connectNsec(input);
      if (result) {
        emit('connected', { pubkey: result.pubkey, type: 'nsec' });
        nsecInput.value = '';
      } else if (orbital.error.value) {
        emit('error', orbital.error.value);
      }
    };

    const handleDisconnect = async () => {
      await orbital.disconnect();
      emit('disconnected');
      view.value = 'choose';
    };

    const handleRetry = () => {
      orbital.clearError();
      view.value = 'choose';
    };

    const goBack = () => {
      orbital.clearError();
      view.value = 'choose';
    };

    // --- render helpers ---------------------------------------------------

    const renderAlert = (error: OrbitalError) => {
      const children = [h('p', describeError(error))];

      // Offer the working alternative for relay-reachability failures.
      if (
        OrbitalError.is(error, 'LOOPBACK_RELAY') ||
        OrbitalError.is(error, 'MIXED_CONTENT') ||
        OrbitalError.is(error, 'RELAYS_UNREACHABLE')
      ) {
        children.push(
          h('a', { class: 'orbital-alert__action', onClick: handleStartQR }, 'Try QR code instead →'),
        );
      } else {
        children.push(
          h('a', { class: 'orbital-alert__action', onClick: handleRetry }, 'Try again'),
        );
      }

      return h('div', { class: 'orbital-alert orbital-alert--error', role: 'alert' }, children);
    };

    const renderProgress = () => {
      const stage = orbital.stage.value;
      const copy = stage ? STAGE_COPY[stage] : 'Connecting…';

      return h('div', { class: 'orbital-stack' }, [
        h('div', { class: 'orbital-status' }, [
          h('span', { class: 'orbital-spinner', 'aria-hidden': 'true' }),
          h('span', copy),
        ]),
        // auth_url arrives as a link — never window.open(), since it fires
        // outside the original click and popup blockers eat it.
        orbital.authUrl.value
          ? h('a', {
              class: 'orbital-btn orbital-btn--primary',
              href: orbital.authUrl.value,
              target: '_blank',
              rel: 'noopener noreferrer',
            }, 'Open approval page')
          : null,
      ]);
    };

    const renderBunkerForm = () =>
      h('div', { class: 'orbital-stack' }, [
        h('div', { class: 'orbital-field' }, [
          h('label', { class: 'orbital-label', for: 'orbital-bunker-input' }, 'Bunker URL or NIP-05'),
          h('input', {
            id: 'orbital-bunker-input',
            class: 'orbital-input',
            type: 'text',
            placeholder: 'bunker://… or name@domain.com',
            value: bunkerInput.value,
            onInput: (e: Event) => {
              bunkerInput.value = (e.target as HTMLInputElement).value;
            },
            onKeydown: (e: KeyboardEvent) => {
              if (e.key === 'Enter') handleConnectBunker();
            },
            autocomplete: 'off',
            spellcheck: false,
          }),
        ]),
        h('div', { class: 'orbital-row' }, [
          h(
            'button',
            {
              class: 'orbital-btn orbital-btn--primary',
              onClick: handleConnectBunker,
              disabled: orbital.isConnecting.value || !bunkerInput.value.trim(),
            },
            'Connect',
          ),
          h('button', { class: 'orbital-btn orbital-btn--ghost', onClick: goBack }, 'Back'),
        ]),
      ]);

    const renderQRForm = () =>
      h('div', { class: 'orbital-stack' }, [
        h('div', { class: 'orbital-qr' }, [
          // The QR itself is the app's responsibility — each consuming app
          // already has a QR library, and Orbital adds no dependency.
          slots.qr
            ? slots.qr({ uri: orbital.pairingUri.value })
            : h('p', { class: 'orbital-status' }, 'QR code renderer not provided'),
        ]),
        orbital.pairingUri.value
          ? h('div', { class: 'orbital-uri' }, [
              h('span', { class: 'orbital-uri__text' }, orbital.pairingUri.value),
            ])
          : null,
        h('div', { class: 'orbital-row' }, [
          h('button', { class: 'orbital-btn orbital-btn--ghost', onClick: handleCancelQR }, 'Cancel'),
        ]),
      ]);

    const renderNsecForm = () =>
      h('div', { class: 'orbital-stack' }, [
        h('div', { class: 'orbital-field' }, [
          h('label', { class: 'orbital-label', for: 'orbital-nsec-input' }, 'Private key (nsec)'),
          h('input', {
            id: 'orbital-nsec-input',
            class: 'orbital-input',
            type: 'password',
            placeholder: 'nsec1…',
            value: nsecInput.value,
            onInput: (e: Event) => {
              nsecInput.value = (e.target as HTMLInputElement).value;
            },
            onKeydown: (e: KeyboardEvent) => {
              if (e.key === 'Enter') handleConnectNsec();
            },
            autocomplete: 'off',
            spellcheck: false,
          }),
        ]),
        h('p', { class: 'orbital-status' }, 'Your key stays in memory and is never saved.'),
        h('div', { class: 'orbital-row' }, [
          h(
            'button',
            {
              class: 'orbital-btn orbital-btn--primary',
              onClick: handleConnectNsec,
              disabled: orbital.isConnecting.value || !nsecInput.value.trim(),
            },
            'Sign in',
          ),
          h('button', { class: 'orbital-btn orbital-btn--ghost', onClick: goBack }, 'Back'),
        ]),
      ]);

    const renderMethodChooser = () => {
      const buttons = props.methods.map((method) => {
        const isRecommended =
          method === 'nip46' && flowRec.value.signer?.preferredFlow !== undefined;
        const showQR = method === 'nip46' && flowRec.value.flow === 'nostrconnect';

        const children = [
          h('span', { class: 'orbital-method__label' }, METHOD_LABELS[method]),
          h('span', { class: 'orbital-method__hint' }, METHOD_HINTS[method]),
        ];

        if (isRecommended && flowRec.value.reason) {
          children.push(h('span', { class: 'orbital-badge' }, 'Recommended'));
        }

        const onClick = () => {
          if (method === 'nip07') handleConnectExtension();
          else if (method === 'nsec') view.value = 'nsec';
          else if (showQR) handleStartQR();
          else view.value = 'bunker';
        };

        return h(
          'button',
          {
            class: ['orbital-method', isRecommended ? 'orbital-method--recommended' : ''],
            onClick,
            disabled: orbital.isConnecting.value,
          },
          children,
        );
      });

      return h('div', { class: 'orbital-methods' }, buttons);
    };

    const renderConnected = () => {
      const pubkey = orbital.pubkey.value ?? '';
      const shortKey = pubkey ? `${pubkey.slice(0, 12)}…${pubkey.slice(-8)}` : '';
      const method = orbital.signer.value
        ? METHOD_LABELS[orbital.signer.value.type]
        : '';

      return h('div', { class: 'orbital-identity' }, [
        h('span', { class: 'orbital-identity__key' }, shortKey),
        h('span', { class: 'orbital-identity__method' }, method),
        h(
          'button',
          { class: 'orbital-btn orbital-btn--ghost', onClick: handleDisconnect },
          'Disconnect',
        ),
      ]);
    };

    // --- main render ------------------------------------------------------

    return () => {
      const rootClass = [props.unstyled ? '' : 'orbital', props.class].filter(Boolean);

      // Connected: show identity, nothing else.
      if (orbital.isConnected.value) {
        return h('div', { class: [rootClass, 'orbital-stack'].join(' ') }, [
          renderConnected(),
          // Live region for screen readers — the stage and error text should
          // be announced without the user having to hunt for them.
          h('div', { class: 'orbital-sr-only', 'aria-live': 'polite' }, 'Connected.'),
        ]);
      }

      const children: ReturnType<typeof h>[] = [];

      // Connecting overlay takes priority over form chrome.
      if (orbital.isConnecting.value && view.value !== 'choose') {
        children.push(renderProgress());
      } else {
        switch (view.value) {
          case 'bunker':
            children.push(renderBunkerForm());
            break;
          case 'qr':
            children.push(renderQRForm());
            break;
          case 'nsec':
            children.push(renderNsecForm());
            break;
          default:
            children.push(renderMethodChooser());
        }
      }

      // Error always shows below the active form/progress.
      if (orbital.error.value) {
        children.push(renderAlert(orbital.error.value));
      }

      children.push(
        h('div', { class: 'orbital-sr-only', 'aria-live': 'polite', role: 'status' }, [
          orbital.stage.value ? STAGE_COPY[orbital.stage.value] : '',
          orbital.errorMessage.value ?? '',
        ]),
      );

      return h('div', { class: [rootClass, 'orbital-stack'].join(' ') }, children);
    };
  },
});
