<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/orbital-logo-white.svg">
    <img alt="Orbital" src="assets/orbital-logo-black.svg" width="340">
  </picture>
</p>

<p align="center">
  <em>A Nostr signer client. The satellite holds the keys; the planet asks it to sign.</em>
</p>

---

One interface over **NIP-46 remote signers**, **NIP-07 extensions**, and **local keys** — so app code never branches on how the user logged in, and signer interop fixes land in one place instead of four.

```bash
npm install @dmnyc/orbital nostr-tools
```

## Why

Four apps independently implemented NIP-46, and each solved a different subset of the same problems:

| | app A | app B | app C |
|---|---|---|---|
| `AggregateError` → readable cause | ✅ | ❌ | ❌ *(gave wrong advice)* |
| loopback / mixed-content preflight | ✅ | ❌ | ❌ |
| staged progress | ❌ | ❌ | ✅ |
| per-step timeouts | ❌ | partial | ✅ |
| **`signEvent` timeout** | ❌ | ❌ | ❌ |
| `ping()`-only restore (Primal fix) | ✅ | ✅ | ❌ |
| relays from live handshake | ❌ | ❌ | ✅ |
| `perms` at pairing time | ❌ | ❌ | ❌ |

Orbital is the union, plus the gaps none of them covered.

## Quick start

```ts
import { OrbitalClient, describeError } from '@dmnyc/orbital';

const orbital = new OrbitalClient({
  appName: 'My App',
  appUrl: 'https://myapp.example',
  // Requested up front so the signer grants everything in one prompt,
  // instead of denying a method mid-session.
  perms: ['sign_event', 'nip44_encrypt', 'nip44_decrypt'],
  storagePrefix: 'myapp',
});

// Resume a previous session. Resolves null when there is nothing usable —
// a failed restore is a logged-out state, not an error to surface.
await orbital.restore();

// One interface, whatever the login method was.
const signer = orbital.requireSigner();
const signed = await signer.signEvent({ kind: 1, content: 'gm', tags: [], created_at: now });
```

### Pairing flows

```ts
// Paste a bunker:// URL — or a name@domain NIP-05 address, which works for free.
await orbital.connectBunker(input);

// QR pairing. Use this for on-device signers (Aegis, Clave on iOS): their
// bunker:// URLs advertise ws://127.0.0.1, unreachable from another device.
const pairing = orbital.startPairing();
render(pairing.uri);        // draw the QR
const result = await pairing.completed;
pairing.cancel();           // releases the subscription

await orbital.connectExtension();  // NIP-07
await orbital.connectNsec(nsec);   // local key — never persisted
```

### Errors are codes, not prose

Every surveyed app threw user-facing English from its service layer and then substring-matched that English to decide what to show — which breaks on any i18n attempt or upstream reword. Orbital throws codes:

```ts
import { OrbitalError, describeError } from '@dmnyc/orbital';

try {
  await orbital.connectBunker(input);
} catch (error) {
  if (OrbitalError.is(error, 'LOOPBACK_RELAY')) {
    showQrTabInstead();
  } else if (OrbitalError.is(error, 'RELAYS_UNREACHABLE')) {
    console.log(error.detail.relays); // exactly which relays failed
  }
  // Or take the shipped English and move on:
  setError(describeError(error as OrbitalError));
}
```

Codes: `INVALID_INPUT` `NO_RELAYS` `LOOPBACK_RELAY` `MIXED_CONTENT` `RELAYS_UNREACHABLE` `APPROVAL_TIMEOUT` `PAIRING_TIMEOUT` `CANCELLED` `AUTH_REQUIRED` `USER_REJECTED` `NOT_CONNECTED` `SIGN_TIMEOUT` `ENCRYPT_TIMEOUT` `DECRYPT_TIMEOUT` `PERMISSION_DENIED` `EVENT_TOO_LARGE` `UNSUPPORTED` `UNKNOWN`

### Progress and auth_url

```ts
orbital.on('stage', ({ stage }) => setStatus(stage));
// parsing → checking-relays → connecting → awaiting-approval
//         → auth-url → fetching-pubkey → ready

// Render this as a link, not a popup: it arrives outside the original click,
// so popup blockers eat window.open().
orbital.on('authUrl', (url) => setApprovalLink(url));
```

## Framework adapters

Headless by design — Orbital ships state, not components, because consuming apps span Tailwind v3, Tailwind v4 with shadcn tokens, and hand-written CSS.

```ts
// Vue
import { useOrbital } from '@dmnyc/orbital/vue';
const { connectBunker, isConnected, stage, errorMessage, pairingUri } = useOrbital({
  appName: 'My App',
});
```

## What it handles that raw nostr-tools does not

- **`signEvent` cannot hang forever.** `sendRequest` registers its listeners and never sets a timer; NDK's equivalent returns a promise that never settles. Every remote call here has a budget.
- **Unreachable relays are caught before connecting.** Loopback relays and `ws://`-from-`https://` mixed content are detected synchronously, so users get a cause instead of `"All promises were rejected"`. The check is context-aware — a loopback relay still works when serving from `localhost`.
- **Restore does not re-`connect()`.** The signer already remembers the client keypair, and re-sending `connect` with a fresh secret is rejected by some signers (Primal). A `ping()` probes liveness, and its failure is tolerated because not every signer implements it.
- **Pairing persists the relays the signer settled on**, not the ones advertised — `fromURI` runs `switchRelays()` internally, and hardcoding here is how sessions break when a relay dies.
- **Remote crypto is concurrency-capped** (default 3). Gift-wrap unwrapping needs two decrypts per event, so 50 wraps means 100 concurrent round-trips — enough to topple some signers.
- **NIP-44 first, NIP-04 fallback**, and `?iv=` detection on the way in. Fallback only on capability failures, never on timeouts.
- **Subscriptions are closed** on failed handshakes, cancelled pairings, and disconnect.
- **SSR-safe.** Nothing touches `window` or `localStorage` at module load.

## Configuration

| option | default | notes |
|---|---|---|
| `appName` | *required* | shown inside the signer app |
| `appUrl` | `window.location.origin` | |
| `appImage` | — | icon shown by the signer |
| `perms` | — | e.g. `['sign_event', 'nip44_encrypt']` |
| `pairingRelays` | primal, damus, nos.lol | QR pairing transport |
| `storagePrefix` | `orbital` | keep distinct per app |
| `storage` | `localStorage`, else memory | any `StorageAdapter` |
| `logger` | silent | `consoleLogger()` available |
| `sessionMaxAge` | 7 days | `0` disables expiry |
| `maxConcurrentCrypt` | `3` | |
| `timeouts` | see below | per-operation, in ms |

Timeouts: `connect` 30s, `publicKey` 10s, `pairing` 120s, `sign` 60s, `crypt` 15s, `ping` 5s. Per-operation rather than one global value, so the error names the step that actually hung.

## Development

```bash
npm install
npm test
npm run typecheck
npm run build
```

`nostr-tools` is a peer dependency so there is exactly one copy in the tree and `BunkerPointer` types line up with your app's.

## License

MIT
