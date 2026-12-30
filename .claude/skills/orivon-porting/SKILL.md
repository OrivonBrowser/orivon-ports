---
name: "orivon-porting"
description: Use when porting a third-party app (Electron, web or Node server) to run in Orivon, when judging whether a named app is portable, when writing or reviewing anything under `apps/<app>/`, when updating a port to a new upstream release, when the owner reports something broken in a ported app, when rebuilding or republishing ports (IPFS, IPNS, Explore, Web3 Score) after a change here or in orivon-mvp, when deciding whether a gap belongs in the bridge, the shell or a new capability, and when deciding which orivon-mvp app-behaviour rows and specs a port needs so that a future Orivon change cannot break it silently.
---

# Porting and maintaining apps in orivon-ports

**[`docs/porting-guide.md`](../../../docs/porting-guide.md) is the method and the one copy of it**:
the buckets, the escape test, the build traps, server apps, native code, Step 7. This skill is what
an agent needs on top of it: which job this is, the decisions that cost the most when taken wrong,
and the order of work. `CLAUDE.md` and `README.md` of this repository still apply in full.

A session started in `orivon-mvp` reaches this file through that repository's `orivon-porting`
pointer skill. Paths written `../orivon-mvp/...` are in that sibling checkout, and `../orivon-shim/...`
in the checkout of the Node shim, which this repository installs as the package `orivon-shim`.

## Which job is this?

| The ask | Read next | Done when |
|---|---|---|
| "Port the app X", or "is X portable?" | [new-port.md](new-port.md), then [verify.md](verify.md) and [mvp-tests.md](mvp-tests.md) | The checklist below holds and the PR is merged |
| "X in app Y does not work" | [Port or Orivon?](#port-or-orivon) below, then [verify.md](verify.md) section The whole-app sweep | Every screen of Y was driven, not only the one reported |
| "Update Y to the latest release" | [maintain.md](maintain.md) section A new upstream release | The new pin builds from an empty `out/`, and the sweep passes |
| Orivon changed something a port uses (the shim, the broker, CSP, consent) | [maintain.md](maintain.md) section After an Orivon change | Every affected port is rebuilt, and republished if it is published |
| "Publish" or "republish" an app | [maintain.md](maintain.md) section Publishing | The name answers with the new build, and Explore and its scores follow |
| "Check all the ports" | [maintain.md](maintain.md) section Port health | Each app's row in that section is answered |

A one-line ask such as "Port the app X" means the whole method, done by you: recon, build, bridge,
manifest, tests, a live drive, the app's docs, the mvp behaviour check and the PR. The owner asks
for short replies and few tokens on small asks; a port is not a small ask.

## The rules that decide most calls

- **A port is upstream plus a bridge, never a fork.** Editing their source is allowed only where
  the guide's escape test says so.
- **The port supports everything a user does in the app**, not the first screen. The owner tests
  whole apps and reports what one-screen verification missed.
- **Build the app's Electron renderer target, never its web target** (`CLAUDE.md` Rule 8). The two
  differ in what the code does at run time, and the web target often cannot do the app's main job.
- **A gap in Orivon is fixed generically in Orivon, never patched in the port**
  (`../orivon-mvp/docs/development/code-guidelines.md` Rule 8). The port's job is to say what it relies on;
  [mvp-tests.md](mvp-tests.md) turns that into tests Orivon's CI runs.
- **Refuse by name, with a reason.** A member nobody can honour ships refused; silence ships as a
  hang.
- **The served tree works on a host that does nothing**: an IPFS path gateway, any static server.
  No compressed bytes, no reliance on a server fallback, relative injected URLs.
- **Each app stands alone** (`CLAUDE.md` Rule 7). Copy a sibling's pattern; `src/` is where a
  pattern goes once every future port should get it free.

## Port or Orivon?

Triage every reported failure before fixing anything:

- **Orivon's fault** when a platform behaviour a page can see is wrong (a property descriptor, a
  permission, CSP, a secure context, consent), or a shell guard refuses something a legitimate app
  does. The same served bytes in plain Electron with Orivon's `webPreferences` are the control:
  change one variable at a time.
- **The port's fault** when the bridge breaks the contract upstream's preload keeps, the build
  wrapper emits something a static host cannot serve, or the manifest under-declares.
- **Neither**: live network state (a chain halted), a third party's limit (429, a missing API
  key), upstream's own behaviour, or the owner's checkout being behind. Say which, with evidence.

Before calling it a new Orivon bug, check open mvp pull requests and how old the owner's build is:
the fix may exist on a branch, or their `out/` may predate it.

An Orivon fault is fixed in orivon-mvp, and a fault of the Node shim (a builtin it lacks, a wrong answer) in
orivon-shim, which this repository installs as `orivon-shim`: to prove a fix there before it is released,
`npm install --no-save <path to the orivon-shim checkout>` here. From a session started in orivon-ports, hand the owner a
self-contained prompt for an mvp session (`CLAUDE.md` Rule 9): the behaviour in one generic
sentence, the evidence, and the test it needs ([mvp-tests.md](mvp-tests.md)). From a session started
in orivon-mvp, make the fix there yourself, in an mvp worktree, under that repository's rules. In
either case never weaken a security property from a porting session without asking the owner.

## Where a missing power goes

- **The per-app bridge**: the name is this app's own invention. Almost everything lands here.
- **The `electron` module of `orivon-shim`** (`../orivon-shim/src/shim-electron/`): the app calls the real `electron` module, and covering it
  there gives every future port the same call free.
- **A new capability**: only when no existing `orivon.*` power can honour it. That is a change to
  `../orivon-mvp/src/contracts/`, the most expensive kind Orivon has.

If none of these is honest, the member is refused by name, and that ships.

## The shapes, and which app to copy

`npm run check:skill` fails while an app under `apps/` is missing from this table.

| App | Shape | Copy it for |
|---|---|---|
| `apps/freetube/` | Electron renderer built with a wrapped webpack config; named-member bridge; one web context | `src/build/webpack-kit.cjs` use, a `hooks.mjs` that moves an inline script out, a minted-token flow |
| `apps/asgardex/` | Upstream's own electron-vite build through a wrapper config that drops its renderer's TypeScript plugin; fourteen preload globals; file-backed stores | Stores that must resolve defaults on first run, listeners that return an unsubscribe, a Vite config wrapper copied into the clone |
| `apps/ledger-wallet/` | An Electron renderer built by wrapping upstream's rspack config (target switched to a page, Node builtins answered by Orivon's shim); a preload plus an `ipcMain` handler set re-created in one bridge, the `electron` module answered by a bridge-installed object; a hardware (WebHID) grant; a monorepo built with pnpm and nx | `devices.hid` in a manifest, an rspack wrapper that asserts each patch, a bridge that keeps a password-protected file format byte-compatible, a recipe that provisions its own pnpm |
| `apps/restfox/` | Electron renderer built with upstream's own vite script (no wrapper); one global of 35 named members, five hand-written, 26 refused by name (the file workspaces) | An app whose main job is the routed `fetch`: `sendRequest` rebuilt over `fetch`, and a setting the page cannot honour that fails closed instead of being ignored |
| `apps/zennotes/` | Upstream's own electron-vite build for the renderer; its preload bundled for the page with esbuild against the shim, together with the main-process modules that read and write a notes folder, so the preload's calls are answered by upstream's own functions; a folder the person picks as `/orivon/picked/<id>`; capability flags turned off for the screens the build cannot back | A wide preload (hundreds of members) whose main side is one module over a root path: run that module in the page instead of writing a member each, answer every channel (the build lists the unanswered), `fs.watch` answered by a watcher that never fires |
| `apps/element/` | Web build of a monorepo plus a generic-forwarder preload | A forwarder where every channel must be answered, a pnpm toolchain pinned into `out/` |
| `apps/fluux/` | Upstream's web bundle, because its desktop app is Tauri and no Electron build exists; no preload, no bridge, a manifest with `https.connect` only; a hook that moves one inline script out of the built HTML | A web-only port: a root-level monorepo `npm ci` and `npm run build`, a hook that asserts the inline script it moves, a service worker left as built |
| `apps/airgap-vault/` | No preload, no bridge, `capabilities: {}` | The cheapest port: a recipe, a manifest and one HTML hook |
| `apps/the-lounge/` | Node server bundled with esbuild against Orivon's Node shim, run in a forked Worker, shown through a launcher page | Server apps (guide section Node server apps) |
| `apps/wikifolder/` | A Node server that is not bundled: its boot kernel and the directories it loads modules from are packed, unpacked into the app's files by the launcher, and required from there by a small server entry run in a forked Worker; a stand-in answers the two `vm` calls the shim refuses | A server that loads its own code from the disk at run time (guide section Node server apps): a pack and an index instead of thousands of served files, writes paced to the broker's rate limit, a build gate on the `vm` members the kernel calls |
| `apps/ollamagui/` | A Vue web app with no Electron build: upstream's own build run with Vite's `--base ./`, no preload, no bridge, a manifest that declares one loopback port | The cheapest web-app port: a recipe, a manifest and `extraFiles` for the licence; a `localhost:<port>` grant for an app that talks to a local server |
| `apps/webtorrent/` | `nodeIntegration` renderer: two windows bundled for Node with esbuild against the shim into one page, a stand-in for main and `@electron/remote` | Apps whose windows `require()` Node and `electron` (guide section A renderer that requires Node itself): every main channel answered, sloppy CommonJS, stand-ins for packages |
| `apps/actualbudget/` | Electron renderer built with upstream's own scripts, unchanged; its backend (a prebuilt CommonJS bundle) re-bundled with esbuild against the Node shim and forked into a Worker from the page; a 23-member `window.Actual` bridge whose `ipcConnect` is that fork | A backend that upstream runs in an Electron utility process: `process.parentPort` over the fork's channel, `__dirname` given to one prebuilt file, a database template and migrations written into the app's files, `better-sqlite3` through the shim |
| `apps/decentrawiki/` | An app written here on TiddlyWiki (`upstream.library`), built by TiddlyWiki's own command line into two trees (the editor, and a wiki it publishes); `net` only, so its page can spawn Orivon's IPFS node, a WASI component the build fetches by CID; no bridge | A page that pages of other sites hand data to in the address they open, code the app does not trust run in a sandboxed frame, a build that also makes a second published tree, a page that publishes from its own IPFS node |
| `apps/share/` | An app written here on an upstream library (`upstream.library`: typage, the age encryption library): a `page/` that encrypts with age in a Worker, addresses a share exactly as Kubo does and reads it back block by block checked; a loopback HTTP server written in the page and shown through `web.embed`'s local pattern; no bridge | A page that encrypts with age in a Worker, a loopback HTTP server shown through web.embed's local pattern, publishing from the page's own IPFS node |
| `apps/explore/` | A `site` recipe written here: no upstream, calls `orivon.*` itself | A page that must declare exactly what it probes |
| `apps/status/` | A `site` recipe written here: plain web, no `orivon.*` calls; the manifest declares only `net.https.connect` for the hosts it fetches | A page that checks public services from the visitor's browser: pure modules with real fixtures, a manifest test that pins the host list |
| `apps/id/` | A `site` recipe written here: reaches Ethereum only through `ETH_NET_0_1_READONLY`, `ETH_NET_0_1` and `ETH_0_1` (or `window.ethereum` elsewhere), behind one Chain interface; no network host | A page that reads and writes a chain: pure encoding modules tested against `cast` vectors, adapter tests against a scripted `orivon`, and fork tests that start their own `anvil` |
| `apps/qr-wallet/` | A `site` recipe written here whose integration is an `account` (`hosting: page`, `camera: true`, descriptors for the key lists a watch-only key can derive): a hidden host page and a panel page; the UR, PSBT, curve, digest and QR libraries bundled by `tools/vendor.mjs` from pinned versions into `site/vendor/`; no network host | An app that carries third-party code it never edits: one build tool that rebuilds every vendored file byte for byte (`--check`), a licence text and a `SOURCES.json` beside it, a gate that refuses a package by name or licence, tests that make each library answer published vectors and read the manifest with the browser's own loader |
| `apps/superproductivity/` | An Angular renderer built by upstream's own `ng build`; a named-member bridge of 73 members (68 declared, 5 by hand), the Electron token added to the user agent inside Orivon, a Web Lock keeping a second tab out, a hook that moves an inline script out of `index.html`, and a rewrite of the srcdoc frame of a plugin page so that its inline scripts run from a served file | An app that decides at run time it is Electron (user agent plus a global), refusals that must reject (`"async": true`), one `https.connect` line for servers the user types, a frame the app builds from a string that holds inline scripts (traps.md) |
| `apps/torsocks/` | An app written here on an upstream library (`upstream.library`: Arti): a `page/` bundled with Orivon's shim, and a Rust `daemon/` built for `wasm32-wasip2`, transpiled by jco and spawned by the page, which reaches it again on a loopback control port | A program that must keep running and serve other programs (a proxy, a node, a server): a WASI 0.2 component under the app's grants, a control port a reloaded page can rejoin, build-time crate patches that assert what they change |
| `apps/nymvpn/` | An app written here on an upstream library (`upstream.library`: Nym's), under a licence of its own (`LICENSE`, GPL-3.0-only, which some of the library's files are): a `tunnel` integration whose hidden page runs a Rust program built for `wasm32-wasip2` on Orivon's shim and reaches it over an in-memory door, with a settings page drawn by the integration and patches to five crates | A tunnel integration that runs a program of its own, or an app that must carry its library's stricter licence |
| `apps/5chan/` | Upstream's desktop renderer, built with its own `vite build`; a named-member bridge for its 13 preload members, a bridge-started Bitsocial node (a Worker the page spawns from files copied out of a build of `apps/bitsocial-node`, each checked by sha256), and upstream's web version everywhere outside Orivon | An app that talks to a node on this computer: the node started by the page and kept while a tab is open, a pinned bundle copied from another app's build, `<webview>` embeds and uploads, desktop values installed only inside Orivon so the same files run as the web version elsewhere |
| `apps/seedit/` | The same shape as `apps/5chan/` on its own ports, over upstream's Vite build with its own preload members | A second app on the same node bundle, with ports and a peer range of its own so both run at once |
| `apps/bitsocial-node/` | An app written here on an upstream library (`upstream.library`: pkc-js): a Worker bundled with Orivon's shim that runs pkc-js's RPC server over a layer answering kubo's HTTP RPC from Orivon's IPFS node, the node component fetched by CID and checked against a pin, a page module and a dashboard other apps copy | A node other apps start: a facade over a loopback API with no socket, patches that assert what they change, a pinned component, a build output other ports copy by hash instead of importing |
| `apps/bisq-fake/` | A `site` recipe mock for filming; no domain, not a port | Nothing; it is exempt from the domain rule by name |

## Environment facts that bite every session

- **The owner's own `serve` usually holds every app's recipe port**, and their `npm run dev` watches
  `../orivon-mvp/out/`. Build in a worktree, serve on a spare `--port`, drive the shell from a
  scratch mvp worktree ([verify.md](verify.md)). Never stop a server you did not start.
- **Heavy commands go through `~/.claude/orivon-fleet/bin/heavy`**: builds, installs, vitest, any
  Electron launch. A hook refuses them otherwise, and the owner's machine crashes under load.
- **`ELECTRON_RUN_AS_NODE=1` is set in the ambient shell**: Electron launches only through
  `../orivon-mvp/scripts/run-headless.mjs`, which also keeps windows and sound off the owner's desktop.
- **Every worktree builds an app in the same folder**, `/tmp/orivon-ports-build/<app>/source`, so the
  same commit gives the same bytes in any of them. Two sessions building one app at once are refused
  by name: wait, do not delete the folder under a running build. It holds a clone and its toolchain
  per app (gigabytes): remove `/tmp/orivon-ports-build/<app>` when you are done with it.
- **The owner's checkouts are often dirty.** Work in a worktree off `origin/main`; never discard or
  commit their files; say what their checkout lacks once yours merges.
- **Other sessions work in the same repositories.** Re-read a file before editing it, and agree by
  message before moving an IPNS key or stopping anything shared.

## Done: the checklist for any change to a port

1. `npm run typecheck && npm test && npm run check`, and a new gate proven to fail on a real
   violation first.
2. `node src/cli.ts build <app> --rebuild --force` from an empty `out/<app>/` in your worktree (heavy).
3. The app driven headless in a real Orivon shell: the thing it is for, then every screen
   ([verify.md](verify.md)). Pass and skip counts read, not the exit code.
4. Step 7 done: the app's README lists the catalogue ids it relies on, and each gap has an mvp row
   and spec, or a prompt for one ([mvp-tests.md](mvp-tests.md)).
5. The app's README and `UPSTREAM.md` say what is true now: the pin, what works, what does not, what
   is blocked on Orivon (a fixed blocker is deleted, not annotated).
6. If the app is published: `node src/cli.ts release <app>` run, its two files committed,
   republished, Explore updated ([maintain.md](maintain.md)).
7. A branch, a PR, CI green, merged by you (`../orivon-mvp/CLAUDE.md` Rule 14 covers this
   repository); the owner told which of their builds is now stale.
8. What cost you the most is in [traps.md](traps.md), or in the app README's Design notes when it
   is true of that app only.

## Keeping this skill true

This skill rots exactly where the repositories move: a new CLI command, a new app shape, a new
capability, a check renamed. `npm run check:skill` keeps the mechanical half honest: every
repository path these files cite exists, every `orivon-port` command they name is one the CLI has,
and every app under `apps/` has a row above. The judgement half is yours: when a session teaches
something a later session would otherwise pay for again, put it here in the same pull request, as
what is true now (`CLAUDE.md` Rule 3), never as a story.

To improve this skill from what past sessions paid for, read their digests rather than their
transcripts. `node ../orivon-mvp/scripts/ai/session-report.mjs --grep '<regex>' --min 20 --digest`
prints what the owner said and what the model concluded in each matching session. The heaviest
sessions come first. Transcripts are kept per checkout, and porting sessions were started in both
repositories, so run it once from each.
