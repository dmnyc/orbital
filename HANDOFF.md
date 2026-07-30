# Handoff: Orbital + plebs-vs-zombies NIP-46 migration

**Last updated:** 2026-07-30
**Context:** Built Orbital (a shared Nostr signer library) and began migrating plebs-vs-zombies to it. The user goes by The Daniel. Copyright holder is "The Daniel". Do not add Claude as co-author in commits. Ask before committing/pushing. Use US English spellings. Do not use nostr.band (defunct) or reference nsec.app (unsupported — use Amber or Primal as NIP-46 examples).

---

## Two repos

### 1. Orbital — `github.com/dmnyc/orbital` (public, MIT, pushed)

A shared Nostr signer client for NIP-46, NIP-07, and nsec. One `OrbitalSigner` interface over all three, so app code never branches on login method. Built on `nostr-tools` `BunkerSigner`, not NDK's `NDKNip46Signer` (two of four apps migrated off NDK independently because `blockUntilReady()` has no timeout and `sendRequest` returns a promise that never settles).

**Local path:** `/Users/daniel/GitHub/orbital`
**Branch:** `main` (all work pushed)
**Tests:** 114 passing (`npm test`)
**Build:** `npm run build` clean
**npm:** `@dmnyc/orbital` — **NOT published yet. Needs explicit user go-ahead.**

```
src/
  index.ts                  public API barrel export
  client.ts                 OrbitalClient — session, restore, events, connect flows
  errors.ts                 18 typed error codes + describeError() + normalizeError()
  relays.ts                 relay reachability preflight (loopback, mixed content)
  async.ts                  per-operation timeout budgets + ConcurrencyLimiter
  storage.ts                SSR-safe pluggable storage (localStorage / memory)
  types.ts                  OrbitalSigner interface, OrbitalConfig, OrbitalSession
  registry.ts               signer registry — quirks as data (Aegis, Amber, Primal, Clave)
  styles.css                21 CSS custom properties, scoped under .orbital
  signers/
    nip46.ts                BunkerSigner wrapper — connect, pair, restore, sign, encrypt
    nip07.ts                window.nostr wrapper with timeout + async-injection wait
    nsec.ts                 local key signer — memory only, zeroed on close
  adapters/
    vue.ts                  useOrbital() composable
    OrbitalConnect.ts       <OrbitalConnect> Vue component (render function)
    react.ts                useOrbital() hook
    OrbitalConnectReact.tsx <OrbitalConnect> React component
```

**Key design decisions (already made with the user):**
- Distribution: npm as `@dmnyc/orbital` (scope is free, name `orbital` is taken)
- Scope: unified signer (NIP-46 + NIP-07 + nsec), not NIP-46 only
- Styling: CSS custom properties (not Tailwind/shadcn — apps span Tailwind v3, v4, and no-Tailwind)
- Signer registry: built now, not later — components derive guidance from it
- Built on nostr-tools, not NDK
- First migration target: plebs-vs-zombies

**SPEC.md** at repo root has the full architecture, integration plan per app, and four open questions (NIP-42 relay AUTH, 64KB transport limit, NIP-55, QR renderer).

### 2. plebs-vs-zombies — `github.com/dmnyc/plebs-vs-zombies`

Vue 3 + Vite + Tailwind + nostr-tools/NDK. Nostr follow-list manager that scans for dormant accounts ("zombies").

**Local path:** `/Users/daniel/GitHub/plebs-vs-zombies`
**Website:** plebsvszombies.cc
**Current branch:** `feature/orbital-migration`

---

## Three open branches in plebs-vs-zombies

### `fix/nip46-local-relay-bunker` — NIP-46 error-message fix
- **1 commit ahead of main, unpushed, no PR.**
- Adds: AggregateError → readable cause, loopback/mixed-content relay preflight, `onauth` callback wiring, 18 tests.
- **Partially superseded by Orbital** — the same logic now lives in Orbital's `errors.ts` and `relays.ts`. This branch can be either (a) pushed and merged standalone to ship the fix before the Orbital migration is complete, or (b) abandoned since the Orbital migration supersedes it. User has not decided.
- Files: `src/components/Nip46Connection.vue`, `src/services/nip46Service.js`, `tests/nip46-relay-reachability.test.js`

### `feature/orbital-migration` — Orbital integration (current branch)
- **1 commit ahead of main, unpushed, local only.**
- Orbital installed from local path (`file:../orbital`).
- `src/services/orbitalService.js` — a shim that wraps OrbitalClient behind the existing `nip46Service` API surface, so every call site works unchanged.
- `src/services/nostrService.js` line 3: import swapped from `./nip46Service.js` to `./orbitalService.js`.
- Old `nip46Service.js` left in tree but no longer imported.
- Build passes. Existing tests pass (9 tests). **Not tested against a real signer.**

### `feature/heads-will-roll` — avatar marquee during scan (paused)
- 8 commits ahead, has unpushed WIP stashed.
- `stash@{0}`: "WIP: heads-will-roll v1 (marquee w/ drip timer) - to be redesigned as live zombie feed"
- User chose "live zombie feed" direction: only dormant follows appear, the instant each is actually classified — no timer, no placeholder flood. Implementation not started; `HEADS-WILL-ROLL-PLAN.md` on that branch describes the old (rejected) approach.

---

## What to do next

### Immediate (Orbital → pvz migration, continued)

The shim is wired in but these steps remain:

1. **Test against a real signer.** The dev server is running at `http://localhost:3000` (background process, Vite). Connect with a NIP-07 extension first (simplest path), then try a bunker:// URL, then QR pairing. The QR flow is the one most likely to have issues — Orbital's `startPairing()` returns a handle whose `.completed` promise the shim stores internally, which differs from the old flow where `generateConnectionString()` returned a data object passed to `connectFromURI()`.

2. **Migrate `Nip46Connection.vue` to `<OrbitalConnect>`.** The component is 571 lines of bespoke UI. Replace its internals with `import { OrbitalConnect } from '@dmnyc/orbital/vue'` plus `import '@dmnyc/orbital/styles.css'`. Keep the surrounding card/styling wrapper. The component's `qr` slot needs a QR renderer — the app already has `qrcode-generator` installed (used in the current component).

3. **Delete `nip46Service.js`** once the shim is confirmed working.

4. **Retire the `signingMethod` branching.** `nostrService.js` has a `signEventWithCurrentMethod()` that branches on `nip07`/`nip46`/`nsec`. With Orbital, `client.requireSigner()` returns a unified `OrbitalSigner` — the branching collapses to one line. Call sites to update: `backupService.js`, `ScoutModeView.vue`, `SettingsView.vue`, `ZombiePurgeCelebration.vue`.

5. **Skin the component.** Override `--orbital-accent` to match the `zombie-green` theme. The app's green is likely `#22c55e` or similar — check `tailwind.config.js`.

### Then (Orbital itself)

6. **Publish to npm.** `npm publish --access public` from the Orbital repo. Requires user go-ahead. After publishing, change pvz's dependency from `file:../orbital` to `^0.1.0`.

7. **React component tests.** The Vue component has 14 render tests; the React component has zero (typechecked only). Add `@testing-library/react` and write equivalent tests before mutable/ghostr/wordswithzaps migrate.

8. **NDK adapter** (`@dmnyc/orbital/ndk`). Needed for ghostr (migration target #4). Bridge OrbitalSigner to NDK's `NDKSigner` interface, porting the pattern from wordswithzaps' `BunkerSignerWrapper`.

### Then (other apps)

9. **wordswithzaps** (React 18, Vite) — migration target #2. Best existing implementation; strongest check that Orbital doesn't regress staged progress or timeout budgets. Its `nostr-tools` range (`^2.10.0`) is stale but resolves to 2.23.5.

10. **mutable** (React 18, Next 16) — target #3. Validates SSR: Orbital never touches `window`/`localStorage` at module load, and relay checks take page context as a parameter.

11. **ghostr** (React 19) — target #4. The NDK outlier. Needs `@dmnyc/orbital/ndk` first, plus rewriting its `NDKSigner`-typed call sites in `nip37.ts`, `nip59.ts`, `nip78.ts`, `ghostNote.ts`, `favoritesStore.ts`. Three latent bugs to fix during migration (not port): dead `catch` in `restoreSession`, `instanceof Error` swallowing NDK string rejections, `onSuccess()` firing on failed logins.

---

## API surface the pvz shim must match

These are the `nip46Service` methods called across the codebase. The shim in `orbitalService.js` implements all of them:

```
connectWithBunkerUrl(url)              → Nip46Connection.vue
connectFromURI(connectionData, maxWait) → Nip46Connection.vue
generateConnectionString()              → Nip46Connection.vue
restoreConnection()                     → nostrService.js, Nip46Connection.vue
disconnect(clearSaved)                  → nostrService.js, Nip46Connection.vue
isConnected()                           → nostrService.js, backupService.js, SettingsView.vue
getConnectionStatus()                   → Nip46Connection.vue
getPublicKey()                          → nostrService.js, backupService.js
signEvent(event)                        → nostrService.js
nip44Encrypt/nip44Decrypt               → nostrService.js
nip04Encrypt/nip04Decrypt               → nostrService.js
hasSavedConnection()                    → Nip46Connection.vue
clearSavedConnection()                  → Nip46Connection.vue
getSigner()                             → nostrService.js (returns BunkerSigner for NDK)
```

---

## How the NIP-46 failure was diagnosed (context for the fix)

The user tried connecting Clave and Aegis (iOS signers) via bunker:// URL and got `"Failed to connect to bunker: All promises were rejected"` instantly. Investigation:

1. Both iOS signers run an **on-device relay** and advertise `ws://127.0.0.1:8081` in their bunker URL (confirmed in Aegis source: `lib/services/nip46_bunker_url.dart`).
2. An `https://` page cannot open a `ws://` socket (mixed content) — blocked synchronously, no network attempt.
3. `127.0.0.1` on the desktop isn't the phone anyway.
4. nostr-tools' `sendRequest` ends with `Promise.any(pool.publish(relays, event))` — every relay fails → `AggregateError` with message "All promises were rejected".
5. **The QR / nostrconnect:// flow works** because the *client* picks public relays (`DEFAULT_PAIRING_RELAYS`).

A second failure case: `wss://relay.powr.build` returned HTTP 530 (Cloudflare error 1033 — tunnel down). Diagnosed via:
```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://relay.powr.build   # 530 = down
curl -sS -o /dev/null -w '%{http_code}\n' https://nos.lol            # 200 = up
```

The error message was correct — it said "The relay may be offline" and it was.

---

## Dev environment notes

- pvz dev server: `npm run dev` (Vite, port 3000). Was running in background as of last session.
- Orbital dev: `cd /Users/daniel/GitHub/orbital && npm test` (114 tests, vitest + happy-dom)
- Orbital is linked into pvz via `file:../orbital` — changes to Orbital's `src/` require `cd /Users/daniel/GitHub/orbital && npm run build` before pvz picks them up (pvz imports from `dist/`).
- pvz uses JS (no TypeScript); Orbital is TypeScript compiled to JS + `.d.ts`. The `.d.ts` files are consumed transparently.
- The `assets/orbital-logo-white.svg` and `assets/orbital-logo-black.svg` are a color pair (identical geometry). README uses a `<picture>` with `prefers-color-scheme` to swap them.
