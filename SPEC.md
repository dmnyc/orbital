# Orbital — spec and integration plan

Status: **draft for review.** Core, registry and stylesheet are built; components and
adapters are specified but not yet written. Nothing is published and no app depends on
this yet.

## The problem being solved

Four apps (`plebs-vs-zombies`, `mutable`, `ghostr`, `wordswithzaps`) each grew their own
NIP-46 implementation. A survey of all four found that every one solved a *different
subset* of the same interop problems:

| capability | plebs | mutable | ghostr | wwz |
|---|---|---|---|---|
| `AggregateError` → readable cause | ✅ | ❌ | ❌ | ❌ *wrong advice* |
| loopback / mixed-content preflight | ✅ | ❌ | ❌ | ❌ |
| staged progress | ❌ | ❌ | partial | ✅ |
| per-step timeout budgets | ❌ | partial | partial | ✅ |
| **`signEvent` timeout** | ❌ | ❌ | ❌ | ❌ |
| `auth_url` handling | ✅ | ✅ | ❌ | ✅ |
| `ping()`-only restore | ✅ | ✅ | ❌ | ❌ |
| relays from live handshake | ❌ | ❌ | ❌ | ✅ |
| NIP-42 relay AUTH | ❌ | ❌ | partial | ✅ |
| `perms` at pairing time | ❌ | ❌ | ❌ | ❌ |
| session expiry | ✅ | ❌ | ❌ | ❌ |
| tests | ✅ | ❌ | ❌ | ❌ |

Two of them carry the same hand-written comment about Primal rejecting reconnects —
copy-pasted, and since diverged. The duplication is not theoretical.

**Goal:** adding support for a new signer, or fixing a new signer bug, should be one
change in one package plus `npm update` — not four independent patches.

## Non-goals

- Relay/event querying. Orbital signs and encrypts; it is not a Nostr client.
- Replacing NDK. Apps that use NDK for relay work keep it; `@dmnyc/orbital/ndk` bridges.
- Persisting private keys. `connectNsec()` is memory-only, by design.

## Architecture

```
@dmnyc/orbital              core, framework-agnostic, zero NDK        [built]
@dmnyc/orbital/vue          useOrbital() + <OrbitalConnect>      [hook built]
@dmnyc/orbital/react        useOrbital() + <OrbitalConnect />       [planned]
@dmnyc/orbital/ndk          NDKSigner bridge                        [planned]
@dmnyc/orbital/styles.css   skinnable stylesheet                     [built]
```

Built on `nostr-tools` `BunkerSigner`, **not** NDK's `NDKNip46Signer`. Two of the four apps
migrated off NDK independently for the same reasons: `blockUntilReady()` has no timeout,
no relay pre-connect and no diagnostic, and `sendRequest` returns a promise that never
settles. `nostr-tools` gives real promises plus `ping()`, `fromURI()` and `onauth`.

`nostr-tools` is a **peer dependency** so there is one copy in the tree and `BunkerPointer`
types line up with the host app's.

### One signer interface

The duplication was never only in the NIP-46 code — it was in every app branching on
*how* the user logged in. `OrbitalSigner` removes that:

```ts
interface OrbitalSigner {
  readonly type: 'nip46' | 'nip07' | 'nsec';
  getPublicKey(): Promise<string>;
  signEvent(event: EventTemplate): Promise<VerifiedEvent>;
  encrypt(pubkey, plaintext, scheme?): Promise<string>;   // nip44 → nip04 fallback
  decrypt(pubkey, ciphertext, scheme?): Promise<string>;  // ?iv= detection inbound
  nip44Encrypt / nip44Decrypt / nip04Encrypt / nip04Decrypt
  close(): Promise<void>;
}
```

App code calls `orbital.requireSigner()` and stops caring.

## Three adoption tiers

Apps differ too much for one answer, so there are three, all backed by the same core.

| tier | what you import | for |
|---|---|---|
| **1 — drop-in** | `<OrbitalConnect>` + `styles.css` | plebs-vs-zombies, mutable, wordswithzaps |
| **2 — headless** | `useOrbital()` only | ghostr (keeps its shadcn components) |
| **3 — core** | `OrbitalClient` | scripts, bots, non-UI |

Tier 1 is where the "consistent look and feel" comes from. Tier 2 exists because forcing
ghostr to abandon working shadcn/Radix components would be a bad trade — it still gets
identical *behavior*, staged progress, typed errors, and registry guidance.

## Theming contract

The four apps use Tailwind v3, Tailwind v4 + shadcn tokens, Tailwind, and **no Tailwind at
all**. Utility classes, a Tailwind preset, and a shadcn dependency each fail at least one
app. Plain CSS with custom properties is the only portable mechanism.

Skinning is token overrides — never class surgery:

```css
/* plebs-vs-zombies */
.orbital { --orbital-accent: #39ff14; --orbital-radius: 12px; }

/* wordswithzaps */
.orbital { --orbital-accent: #ffcc00; --orbital-radius: 9999px; --orbital-font: 'Inter', sans-serif; }
```

Rules are scoped under `.orbital` so the stylesheet cannot leak into app styles, and kept
to single-class specificity so overrides win without `!important`.

Tokens: `--orbital-bg` `--orbital-surface` `--orbital-surface-hover` `--orbital-border`
`--orbital-text` `--orbital-text-muted` `--orbital-accent` `--orbital-accent-text`
`--orbital-danger` `--orbital-danger-bg` `--orbital-warning` `--orbital-warning-bg`
`--orbital-radius` `--orbital-radius-sm` `--orbital-border-width` `--orbital-gap`
`--orbital-pad` `--orbital-font` `--orbital-font-mono` `--orbital-text-size`
`--orbital-text-size-sm` `--orbital-transition`

Light mode is honored via `prefers-color-scheme` unless `.orbital--force-dark` is set.
The QR quiet zone stays white in all themes because scanners need the contrast.

### What is deliberately *not* themeable

Behavior, stage order, error codes, and the accessible structure. If an app could restyle
its way into a different flow, the consistency guarantee is gone.

## The signer registry

Shared UI alone does not solve "a growing list of signers." Today that knowledge is
hardcoded per app — one has this string sitting in its JSX:

> *"Best with Primal. Amber users should use the Bunker URL flow instead."*

The registry (`src/registry.ts`) makes it data, with provenance on every quirk:

```ts
{ id: 'aegis',  preferredFlow: 'nostrconnect', quirks: ['local-relay'], verified: true }
{ id: 'amber',  preferredFlow: 'bunker',
  quirks: ['nostrconnect-ack-mismatch', 'serializes-decrypts'], verified: true }
{ id: 'primal', preferredFlow: 'nostrconnect',
  quirks: ['rejects-reconnect-with-new-secret'], verified: true }
```

Quirks currently modeled: `local-relay`, `rejects-reconnect-with-new-secret`,
`nostrconnect-ack-mismatch`, `serializes-decrypts`, `nip44-only`.

Entries are conservative. `verified: false` marks inferred behavior, and
`recommendFlow()` degrades safely for unknown signers by recommending QR — the flow that
does not depend on what relays a bunker URL happens to advertise.

Components *derive* guidance via `recommendFlow()` and `explainLocalRelayFailure()`
instead of hardcoding names. **Adding a signer is a registry entry, a test, and a minor
version bump.**

## Component spec (`<OrbitalConnect>`)

Same behavior and DOM structure in Vue and React.

**Props:** `client` (or `config`), `methods` (default `['nip46','nip07','nsec']`),
`signerHint` (registry id, to pre-recommend a flow), `qrRenderer` (slot/render-prop —
each app already has a QR library, so Orbital adds no dependency), `class`, `unstyled`.

**Emits/callbacks:** `connected(result)`, `error(OrbitalError)`, `cancel`.

**States:** method chooser → input or QR → staged progress → `auth_url` prompt → error →
connected identity.

Requirements:
- `auth_url` renders as a **link, not `window.open()`** — it arrives outside the original
  click, so popup blockers eat it. This is the one place plebs-vs-zombies got it wrong and
  mutable got it right.
- Stage text in an `aria-live="polite"` region; the spinner is decorative.
- Error copy comes from `describeError()` by default, overridable per app.
- Cancelling QR pairing calls `handle.cancel()` so the subscription is released.

## Integration plan

Order chosen so each step de-risks the next.

**1. plebs-vs-zombies (Vue, JS) — first.** Has the only NIP-46 test suite (18 tests) as a
regression net, and is the sole Vue/JS consumer, so it proves the framework-agnostic core
and the `.d.ts`-consumed-from-JS story at once.
- Replace `nip46Service.js` with `OrbitalClient`; delete the reachability guard and error
  mapping now duplicated in Orbital.
- Route `nostrService.signEventWithCurrentMethod()` through `orbital.requireSigner()`.
- Swap `Nip46Connection.vue` internals for `<OrbitalConnect>`; keep the surrounding card.
- Retire the `signingMethod` ladders in `backupService.js`, `ScoutModeView.vue`,
  `SettingsView.vue`, `ZombiePurgeCelebration.vue`.

**2. wordswithzaps (React 18, Vite).** Best existing implementation, so it is the strongest
check that Orbital does not regress staged progress or timeout budgets. Also fixes a real
bug found in the survey: its `encryption.ts` throws for NIP-46 users without an extension.
Needs its `nostr-tools` range bumped from `^2.10.0` (already resolving to 2.23.5).

**3. mutable (React 18, Next 16).** Validates SSR: nothing in Orbital touches `window` or
`localStorage` at module load, and the relay preflight takes page context as a parameter
rather than reading a global. Its gzip+chunking for the 64 KB limit stays app-side.

**4. ghostr (React 19).** Largest change: it is the NDK outlier, so its `NDKSigner`-typed
call sites in `nip37`/`nip59`/`nip78`/`ghostNote`/`favoritesStore` go through
`@dmnyc/orbital/ndk`. Fixes three latent bugs found in the survey rather than porting them:
a dead `catch` that never clears a revoked bunker URI (so every page load burns the full
60s timeout), an `instanceof Error` check that discards NDK's string rejections, and
`onSuccess()` firing on failed logins.

## Versioning

Semver. Registry-only additions are minor. Anything changing `OrbitalSigner`,
`OrbitalErrorCode` semantics, or a token name is major. Apps pin a caret range and update
deliberately; a signer fix reaches all four with `npm update`.

## Open questions

1. **NIP-42 relay AUTH** is unreachable through `BunkerSignerParams` — nip46's
   `sendRequest` calls `pool.publish()` with no options. Fixing it properly means injecting
   a custom pool. Only wordswithzaps handles it today, via NDK's `relayAuthDefaultPolicy`.
   Worth doing in the core?
2. **The 64 KB transport limit.** Orbital detects and reports it. mutable additionally
   gzips and chunks; plebs-vs-zombies falls back to NIP-07. Should either strategy move
   into Orbital, or stay app-side?
3. **NIP-55** (Android intents) is unimplemented everywhere. Add as a fourth `SignerType`?
4. **QR rendering** is a render-prop to avoid a dependency, since the apps use
   `qrcode.react` and `qrcode-generator`. Acceptable, or should Orbital ship one?
