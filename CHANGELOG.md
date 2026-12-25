# Changelog

All notable changes to this repository are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- A `site` recipe may carry a `build`, so a site written as many ES modules is bundled before it is served and
  published. `site` stays the source folder, which `check:no-upstream` still admits; `build.command` runs in the
  app directory, and `build.output`, a directory below it that is neither the site folder nor holds it, is what
  `prepare`, `serve`, `hash` and `release` use in place of `site`; one that holds a tracked file is refused rather than
  emptied. A site with no `build` is served as before.
  `docs/recipe-format.md` shows a minimal Vite config for a site (relative URLs, no minifying, no module-preload
  polyfill, which is an inline script, one input per page) and a small script that calls Vite's `build()` with it.
  Vite comes with vitest; nothing is added to `package.json`.
- `apps/bitsocial-node/`: Bitsocial Node, a full Bitsocial node that runs in Orivon. A Worker the page starts runs
  pkc-js 0.0.132's RPC server over Orivon's own IPFS node, through `node/kubo/`, a layer in plain JavaScript that
  answers kubo's HTTP RPC from that node (a mutable file system, the gateway pkc-js reads IPNS records from). The
  IPFS node component is fetched by its CID and checked against a pinned size and sha256 for each file, or read from
  `BITSOCIAL_IPFS_NODE_DIR`. A dashboard shows the node's boards and their managers, listing, names, seeding,
  anti-spam challenges, reachability and traffic. `npm run bitsocial-node:install` installs the dependencies of
  `node/`, which `typecheck` and `test` do first.
- `apps/5chan/` and `apps/seedit/`: 5chan v0.10.4 and seedit v0.6.3, community builds of the two Bitsocial desktop
  clients (early access). Each is upstream's own Electron renderer with the preload's window values and members
  stood in for by a bridge, and each starts a full Bitsocial node inside Orivon, Bitsocial Node's Worker over
  Orivon's IPFS node, from the files served with the app; the app's node link opens the node dashboard. The imgur
  and imgbb upload pages and the Forge Turnstile check run in a `<webview>`. In any other browser each runs as
  upstream's web version. The manifest names each app's own loopback ports and peer range so both run at once.
- `apps/share/copy/`: an optional copy of a Share on Orivon's server. A box on the Send page, off unless ticked,
  sends the share's CAR (for a protected share, only the locked file) to a Node service that checks every block
  against its address and pins the share on Orivon's own IPFS node and on Orivon's Filebase account for 30 days,
  so the IPFS address and the gateway link open with the sender's computer off. The page accepts the copy only
  when the service answers with the address it computed, and the result page says until when or why it was
  refused. The service is its own, with its own budgets (200 MiB a copy, 1 GiB kept, 512 MiB a day from one
  address; provisional), not a second run of DecentraWiki's free pinning. A share without a password is public
  on Orivon's server; `expire.mjs <address>` takes a share down. `scripts/app-files.ts` admits an app's `copy/`
  directory beside its `relay/`.
- `apps/share/relay/`: a libp2p circuit relay (v2) for Orivon Share, a Node service on js-libp2p that Orivon runs
  at `/ip4/152.228.138.30/tcp/4003`. It sends no limit in its reservation and connect answers, because Kubo and
  gateways refuse to fetch blocks over a connection a relay marked as limited; its tests read the answers as
  bytes and move 3 MiB each way over one relayed stream. Bounded by count (512 reservations, one-hour
  reservations, connection limits), stores nothing and keeps no address.
- `apps/actualbudget/`: Actual Budget, a community build of its desktop app at v26.10.0 (early access). Upstream's
  own Electron renderer and its own backend bundle run unchanged: the backend is bundled for orivon-mvp's Node shim
  and forked into a Worker by the page, with the budget database a file in the app's folder and the five SQL
  functions Actual registers running through the shim's `db.function`. Exporting a budget and the first upload of a
  budget to a sync server open the budget's database from bytes through the shim's `new Database(buffer)`.
- `apps/decentrawiki/`: DecentraWiki, wikis anyone can edit, published on IPFS, written here on TiddlyWiki
  5.4.1. The editor (`editor.decentrawiki.eth`) keeps a library of wikis in the browser, edits each in a
  sandboxed TiddlyWiki frame, and publishes it: it computes the IPFS address itself, pins with the person's own
  node, Filebase, Pinata, any Kubo-compatible service or free pinning by Orivon, and accepts only the address it
  computed. Free pinning (`apps/decentrawiki/relay/`) is a Kubo-compatible `add` on Orivon's server that takes
  published DecentraWiki wikis only and keeps each version pinned on Orivon's Filebase account for 30 days, once. Every
  published wiki carries a pen that hands it to the editor. The build also makes the DecentraWiki guide,
  published at `decentrawiki.eth`.
- `recipe.json` takes `website: true` for an app Orivon must serve as an ordinary website: its page names no
  `orivon-manifest` link, and its tree holds its record in `.well-known/orivon-website.json` instead of
  `orivon.json`, because Orivon installs a `.eth` or `ipfs://` site whose root holds `orivon.json`. `hash`, `release`
  and `verify` read either. It declares no capability (`check:manifest`). DecentraWiki uses it, because Orivon opens a
  page from another site into an installed app with no `window.opener`.
- `apps/restfox/`: Restfox v0.41.0 as an Orivon app: upstream's own `desktop-electron` renderer build, unwrapped, and a
  bridge for the 35 members of `window.electronIPC`. `sendRequest` is a call to the page's `fetch`, so the headers a
  user types, `Cookie` and `Origin` included, go out as written with no browser extension. The manifest asks for https
  to public hosts and plain http to ten named `localhost` ports. A custom proxy, a CA file and a refused certificate fail
  with a message instead of being ignored, and the file workspaces are refused by name.
- `recipe.json` takes `website: true` for an app Orivon must serve as an ordinary website: the manifest still
  ships, but the page names it in no `orivon-manifest` link, so Orivon never installs it, and it declares no
  capability (`check:manifest`). DecentraWiki uses it, because Orivon opens a page from another site into an
  installed app with no `window.opener`.
- `apps/ollamagui/`: upstream Ollama GUI (v2.0.5) as an Orivon app. A web build with no bridge; the manifest declares
  one connection, `localhost:11434`. Listed in Explore as not yet published.
- `orivon-port release <app>` raises a published app's version by itself: it builds the app and compares the
  tree with `apps/<app>/published.json`, the record of the last release. A tree that differs gets its last version
  number raised by one (in `orivon.json`, the built tree and the record); the same tree keeps its version, so
  republishing the same bytes is not an update. `hash --check` refuses a changed tree that still has its
  published version, and `check:version` keeps each record at or below its manifest's version.
- `prepare` writes `support.issues` into every manifest: the `port-problem.yml` form address the Orivon hint's
  report link opens, built once in `src/report-url.ts` and written to the hint's script tag as `data-report-url`.
  A manifest that already names a `support` keeps it. Orivon builds that read the field offer it as "Report a
  problem" in the site panel; older builds ignore it. It reaches an app when that app is next republished.
- The Orivon hint says something true about each app. `recipe.json` takes a `hint` (`tier`, `name`,
  `officialUrl`, optional `text` and `notice`). A tier 2 app, one that needs Orivon to work at all (The
  Lounge, WebTorrent, ASGARDEX, Ledger Wallet, FreeTube, AirGap Vault), shows a landing instead of the
  app in another browser, decided before any of the app's scripts run, with Get Orivon, the official
  downloads, a report link and a way on to the app anyway. A tier 1 app (Element, Explore, Status) shows a
  small pill that can be closed. Inside Orivon nothing shows, except AirGap Vault's notice that this build
  has no secure storage.
- `.github/ISSUE_TEMPLATE/port-problem.yml`: problems with a community build are reported here, not to the
  upstream project. Every `apps/<id>/README.md` opens with what the build is, its pin, licence, known gaps and
  where problems go.
- `recipe.json` takes an `icon`: an image in the clone that `prepare` copies to `orivon/<id>-icon.<ext>`
  and names in the entry document's one `<link rel="icon">`, replacing any link the build wrote. ASGARDEX,
  FreeTube, Ledger Wallet and WebTorrent use it, and their hand-written icon code is gone (ASGARDEX's
  `hooks.mjs` with it).
- `src/build/esbuild-kit.mjs`, for an esbuild config that bundles for the Orivon shim: `loadShimPlugin`,
  `checkMetafile`, `readFiles` and `stampOf`, and `printWarnings` and `printBuildFailure`. The Lounge and
  WebTorrent use it; their bundles are byte for byte what they were. A WebTorrent build that needs a Node
  builtin the shim lacks now lists it with its importers, as The Lounge's did.
- `orivon-port recon <clone>` ends with **What Orivon can run**: the Electron exports and members,
  Node modules and members, spawned programs and listed packages the app's source uses. Uses in
  code that runs in Orivon get a verdict (works, works with limits, excluded, missing, not in the
  tables) read from orivon-mvp's compatibility tables when the command runs; uses found only in
  main or preload files, which a port drops, are listed as bridge hints and not counted, and a dependency no scanned file imports is listed apart. The whole clone is read with TypeScript's parser.
  `--mvp <path>` names the checkout (default `ORIVON_MVP_ROOT`, else `../orivon-mvp`); `--json`
  prints the report and verdicts as JSON.
- `apps/ledger-wallet/`: upstream Ledger Wallet 4.23.0 (the desktop app once called Ledger Live) as an Orivon app: its own rspack
  renderer build wrapped for a tab, its preload and `ipcMain` re-created in a bridge (a password-protected data file stays
  compatible), and a `devices.hid` grant for Ledger devices over WebHID.
- `apps/element/`: declares `media.camera`, `media.microphone` and `media.screen`, so calls ask for the camera and
  microphone in the tab's panel and a screen share meets Orivon's picker.
- `run`, `fetch`, `build` and `test` take several app ids, and every app command takes `--all`
  (`orivon-port run --all --rebuild`). Apps are done one at a time; one that fails is reported,
  the rest still run, and the command exits 1. `run` and `serve` serve every app that built or
  started. `--all` beside named apps is refused rather than silently ignored.
- Every `apps/*/orivon.json` names its `domain` (a subname of `orivonstack.eth`, such as `freetube.orivonstack.eth`) and `check:manifest`
  requires it, with `bisq-fake` exempt by name. Ported apps' versions are `<upstream>.<build>`.
- The Orivon hint (`src/orivon-hint/`): `build` and `run` add it to every app, for a visitor in
  another browser. `--no-orivon-hint` leaves it out.
- The executor: `run`, `fetch`, `build`, `serve`, `test`, `list`, `new`, `recon`, `doctor`.
- `apps/freetube/`: upstream FreeTube as an Orivon app, pinned at v0.25.3.
- `apps/freetube/`: moved to upstream `development` at `60e9d7f` (63 commits past the previous pin;
  v0.25.3-beta is the latest release). The build kit's `retargetOutput` now also polices
  `output.copy`.
- `serve` warns when an app's build is from a commit other than its recipe's pin.
- Gates: `check:no-upstream`, `check:pinned`, `check:licences`, `check:manifest`, `check:size`,
  `check:comments`, `check:secrets`, and `check:skill`, which fails when the porting skill cites a
  path or a command that no longer exists, or leaves an app out of its shapes table.
- `docs/porting-guide.md` and `docs/recipe-format.md`.
- The bridge kit (`src/bridge/`): a port declares its members in `apps/<id>/bridge/members.json`
  and the executor composes the served bridge. Seven behaviours, five buckets, a required `why`
  on each, and apps that expose more than one global.
- The build kit (`src/build/webpack-kit.cjs`): `patchPlugins`, `retargetOutput`,
  `addBrowserFallbacks` and `requireFromClone`, which close both traps in the porting guide.
- The bridge test harness (`src/testing/bridge-harness.ts`): the composed bridge in a fresh
  `node:vm` realm per test.
- `orivon-port recon <clone> --emit <app> [--global <name>]`, which writes the member list into a
  declaration with every name unclassified, merging rather than replacing what is already there.
- `bridge.members` in `recipe.json`.
- `apps/freetube/hooks.mjs`: a tab icon for the port. Upstream's Electron renderer declares no
  favicon, so `recipe.json` copies `_icons/iconColor.png` out of the clone and the hook points the
  page at it; a browser tab no longer falls back to a globe.
- `apps/asgardex/hooks.mjs`: the same, for a renderer whose favicon is declared but never emitted.
  Upstream points at a root-absolute `/favicon.ico` that the Vite build leaves out of
  `build/renderer`; the hook rewrites it to the relative copy `recipe.json` makes from
  `resources/icons/128x128.png`.
- `eth` in `recipe.json`: a fake `.eth` name for an app, validated and unique across apps
  (`check:pinned`). `orivon-port names` turns every declared name into a name→port map and a
  PAC; `serve.ts` refuses a request whose authority names a different declared app with 421.
  The name is not ENS and gets a session-scoped grant like any other plain-`http` origin.
- `site` in `recipe.json`: an app written in this repository rather than ported. `run` and
  `build` prepare its directory directly, with no clone and no build, and `fetch` refuses it.
  `check:no-upstream` admits the hand-written `.html`, `.css`, `.js` and `.svg` files under a
  declared site and nothing else there; its allowlist moved to `scripts/app-files.ts`, with tests.
- `apps/bisq-fake/`: a static mock of Bisq's *Buy BTC* offer book, served as `bisq.eth`, for
  filming the shell. It is not Bisq, runs no Bisq code and opens no socket; its manifest declares
  what Bisq itself would need so the consent dialog shows a realistic request.
- A list of app ids on `orivon-port serve` (`serve <app> <app> ...`): each already-built app is
  served on the port its recipe declares. `--port` stays single-app, and `--all` still serves
  every app.
- `apps/airgap-vault/`: upstream AirGap Vault as an Orivon app, pinned at v3.34.4. No preload to
  route — the renderer imports no `electron` and no Node builtin — so this port ships no bridge,
  only `hooks.mjs` rewriting the base href for history routing on a root-mounted origin.
- `apps/element/`: Element Desktop as an Orivon app, pinned at `v1.12.29`. `window.electron` is a
  generic forwarder over a 19-channel allowlist plus two nested `{id,name,args}` protocols
  (`ipcCall`, `seshat`), not named members, so the whole surface is 3 `hand` members and 2
  refusals in `bridge/members.json`. The bridge reproduces Element Web's own pickle-key scheme so
  upstream's unmodified service worker can still serve authenticated media; see the app's README
  for what that means and the orivon-mvp hand-off it links.
- `.wasm` in `src/serve.ts`'s MIME table (`application/wasm`), so
  `WebAssembly.instantiateStreaming` works against a served port — needed by `apps/element/`'s
  bundled crypto.
- The prepared tree's declaration (`src/declare.ts`, `src/bundle-hash.ts`): `prepare` generates
  the served manifest's `assets` list from the finished tree and writes
  `.well-known/orivon-ddoc.json`, the Orivon bundle hash and every per-path leaf, computed the way
  the client recomputes it and pinned by its frozen vectors. `orivon-port hash <dir> [--check]`
  declares or verifies a tree; `build` and `run` declare an already-built tree that has no ddoc
  file; `check:manifest` refuses a committed manifest that carries `assets`; the `build-ports` CI
  job checks FreeTube's declaration.

- `apps/the-lounge/`: The Lounge v4.5.2 as an Orivon app, running upstream's own Node server,
  unmodified, in a Worker of the app through orivon-mvp's Node shim. The build bundles the server's
  TypeScript sources with esbuild, gates the bundle (a `require` nobody answers, a module loaded by a
  computed name that is missing, Vite in the graph) and writes the install tree the server reads;
  a launcher page writes it into the app's files, forks the server, makes the first account with
  upstream's `add` command and shows the server's page in a `<webview>`. Needs `ORIVON_MVP_ROOT`.
- `apps/<id>/launcher/` in `scripts/app-files.ts`: hand-written `.html`, `.css`, `.js`, `.svg` and
  their unit tests, for a port with no `site/`.
- "Node server apps" in `docs/porting-guide.md`, and a `server` shape in `docs/port-candidates.md`.

### Changed

- `orivon-shim` is pinned at 0.10.0, its first version under that name. An app that uses `child_process` ships three
  gzipped programs of the shim in `orivon-programs/`, about 1 MB, which a page loads only when a program asks for a
  shell. `prepare` lets them through, since the shim unpacks them itself, and still refuses any other compressed file.
- `apps/bitsocial-node/`: Orivon's own challenge is named `orivon-id-challenge`. A board whose settings hold
  `@orivon/id-challenge` is still answered.
- Orivon's Node shim comes from the npm package `orivon-shim`, a devDependency of this repository, and no longer
  from an orivon-mvp checkout found through `ORIVON_MVP_ROOT`. The apps that bundle Node code (Actual Budget,
  Bitsocial Node, DecentraWiki, Share, The Lounge, TorSocks, WebTorrent, WikiFolder and ZenNotes) load its esbuild
  plugin, and TorSocks its WASI host's rules, from `node_modules`, with no environment override; to build against a
  shim that is not released, `npm install --no-save <path to a checkout of orivon-shim>`. `orivon-port recon` reads
  the table of Node modules, the generated refusal lists and the list of Node exports from the package, and still
  reads the Electron and native-package tables from an orivon-mvp checkout (`--mvp`, `ORIVON_MVP_ROOT`).
  `stableBundlePaths()` names the shim's files `orivon-shim/...`, so the module comments of each such bundle read
  differently and a rebuild is a new build. `Build attested` clones no orivon-mvp checkout, has no `mvp-ref` input,
  and its summary names the `orivon-shim` the lockfile pins.
- `apps/id/`: Orivon ID is served as `id.orivon.eth`, and every sign-in message names that as its domain. The
  verifier and the bridge page accept that one name and no other, so a relying site serves the current `site/sdk/`,
  and a sign-in made for another domain is made again. The manifest `id` is unchanged.
- `apps/bitsocial-node/`: the Orivon ID challenge's refusal message and its listing send people to `id.orivon.eth`.
- `apps/id/`: Orivon ID's sign-in is protocol version 2, which does not interoperate with version 1. The relying
  site keeps its request in its own storage and hands it to the ID site through a fixed bridge page of its own
  (`site/sdk/bridge.html`, served under a content policy), so a link carries only the audience, and the ID site
  checks the referrer of the answer visit. It refuses a version 1 link as `olderVersion` and tells the person to
  ask the relying site to update, so every relying site must serve the version 2 `site/sdk/` before its sign-in
  works. My IDs and the sign-in screen also list the IDs an address holds from what the device remembers and the
  registry's recent activity, each checked on chain, without scanning old logs.
- `apps/id/`: Orivon ID is drawn as one of the browser's own pages: a side column with the pages and the account,
  settings-style panels, and the sign-in request as a permission sheet headed by the site that asks. Inter and
  JetBrains Mono are files of the site under the SIL Open Font License (`site/fonts/OFL.txt`), so the page asks no
  font host; `scripts/app-files.ts` admits exactly those three files. The protocol and the facts each screen states
  are unchanged.
- `apps/id/`: a name check that fails because the Ethereum node or the wallet did not answer, or took too long, is
  made once more after a second before the page says so; it only reads, so asking again sends nothing. When it still
  fails, the verdict carries what Orivon, the node or the wallet said under "Technical detail", as the registration
  panel already does, so a report names the step that failed.
- `apps/id/`: Orivon ID is a username system for Orivon users. The site no longer carries the `.orv` name-resolver
  integration (`site/resolver/`, the `orv-names` entry of its manifest, which now declares no integration), and nothing
  on the page or in its README presents a name as a domain or a website address. The form that adds an ID by name takes
  the username (`alice`) or its whole name (`alice.v1.orivonid.eth`), and its help and refusal say "username". A
  username is still the label under `v1.orivonid.eth` on ENS and is checked on chain as before; sign-in, My IDs and
  registration are unchanged, and `site/sdk/` is byte for byte what it was.
- `apps/superproductivity/`: Angular's service worker now installs in a browser that is not Orivon. `ngsw.json` held the
  sha1 of the `index.html` the builder wrote, and the port edits that page afterwards (its hook, the icon link, the hint,
  the bridge), so the worker refused the app version ("Hash mismatch", state `EXISTING_CLIENTS_ONLY`) and the page never
  started offline. A recipe's hooks file may export `finishTree`, which runs when the prepared tree is complete;
  Super Productivity's calls `refreshNgswHashes` (`src/build/ngsw-kit.mjs`), which sets every hash to the file as served
  and adds the files under `orivon/` to one prefetch group. The next release of the app is a new build (20.0.0.4).
- `apps/asgardex/`: two builds of the pinned commit give one tree. A build wrapper, `electron.vite.orivon.config.mjs`,
  takes upstream's electron-vite config and removes the renderer's `@rollup/plugin-typescript`, whose output reached
  Rollup for a module or not depending on the order parallel module loads finished in, so one module (and every chunk
  importing it) was compiled by `tsc` in one build and by esbuild in the next. The recipe copies the wrapper into the
  clone and builds with it. The renderer builds in about half the time. The published 1.47.0.2 tree is a build made
  before this change; the next release raises the version.
- The esbuild configs of Actual Budget, ZenNotes, WebTorrent, The Lounge and Wikifolder end their `plugins` with
  `stableBundlePaths()` (TorSocks's too, which writes the same bytes with or without it), so their server and page
  bundles no longer carry the folder orivon-mvp was checked out in: one orivon-mvp commit gives one tree from any
  checkout path. `npm run check:shim-paths` (in `npm run check`) fails a build wrapper that passes
  `orivonShimPlugin()` to esbuild without ending that list with `stableBundlePaths()`. WebTorrent's bundle entry
  resolves in the clone instead of the machine's temp folder, which its bundle named. The next release of each of the
  five is a new build.
- Every build runs in one folder per machine, `/tmp/orivon-ports-build/<app>/source` (`%SystemDrive%\orivon-ports-build` on
  Windows; `ORIVON_PORTS_BUILD_DIR` moves it), not in the checkout's `out/<app>/source`. A tool that writes the path of
  what it builds into its output (Angular's component-style source maps among them) now writes the same path from any
  checkout and in the attested job, so the same commit gives the same bytes in each. The folder is claimed private to the
  user, locked per app across checkouts, and `build` clones into it only when it has to build. `verify` fetches the
  app again from empty. A tree built before this change names another path in such a file, so `hash --check` reports
  it changed.
- `apps/ledger-wallet/`: moved to upstream 4.26.1 (`8b363b1`). Upstream's renderer now reads one typed bridge,
  `window.lld` (bridge version 7), and imports nothing from `electron`, so the bridge answers the 14 members of that
  contract (`db`, `store`, `files`, `webview`, `power` and the rest) in place of the old channel table, the build bundles
  no Node shim and no longer needs `ORIVON_MVP_ROOT`, and the build wrapper fails, naming the difference, when the
  contract's versions, members or channels change. A Live App's message reaches the app only from the guest's main frame
  on an origin of its manifest's domains, as upstream's main process decides it. pnpm is 12.15.0. The renderer keeps its
  source map while upstream's `ProcessReadGuard` reads it, and the maps are removed once the build is done.
- `build`, `run` and `release` prepare a build fresh from its pin again, from the clone and without a rebuild, when
  its manifest's `source.portsCommit` differs from the one prepare would write at the checkout now (a commit against
  none counts). A built `out/<app>` moved into a clean worktree at the merged commit no longer keeps the provenance
  it had on the branch, so `release` names a tree `verify` can rebuild.
- `apps/explore/`: the entries for Element and TorSocks name the builds their names serve now, and the Web3 Score
  snapshot follows them. Element's icon source points at the commit its port now pins, where the icon file is the
  same blob; TorSocks's icon is taken from its current build, whose icon file is unchanged.
- `apps/explore/`: the entries for Restfox, FreeTube, Fluux Messenger, ZenNotes, ASGARDEX, Super Productivity and
  Actual Budget name the builds their IPNS names serve now, and the Web3 Score snapshot follows them. The icon
  sources of those seven apps point at the commit each port now pins; the icon files are the same bytes there.
- `apps/restfox/`: moved to upstream v0.42.0 (`e776d9e`). Restfox now reads a response only from messages
  pushed through `onRequestEvent`, so `sendRequest` pushes `head`, one `data` message per piece of the body as
  `fetch` delivers it, and `end`, with a `bodyError` after the head and a `responseError` before it; server-sent
  events, JSON lines and other slow replies show live, and Stop keeps what arrived. The seven gRPC members are
  refused by name as rejected promises, so the gRPC panel opens and says a page has no HTTP/2 client. GET and HEAD
  go out without a body whatever the method's letter case. OpenAPI and OpenAPI URL import fail in Orivon (the
  Node-shaped `process` sends the bundled converter down its Node path); the README lists it with the other gaps.
- `orivon-port hash <dir> --check` compares a tree with its app's release record for every app. It looked the app up
  by the `id` in the tree's manifest (`eth.decentrawiki.editor`) among the recipes' ids (`decentrawiki`), which no app
  has the same, so the comparison was skipped and a changed tree that kept its published version passed. It now says
  on a second line which record it compared with, or that it compared nothing, and its first line ends with the
  tree's content hash, the value `published.json` holds. `apps/decentrawiki/published.json` holds the content hash of
  the attested 0.1.11 tree that is pinned.
- `stableBundlePaths()` in `src/build/esbuild-kit.mjs` writes the module names of an unminified esbuild bundle from
  the checkouts instead of from the directories they sit in, and `apps/decentrawiki/` and `apps/share/` end the plugins
  of their `node-launch.js` with it. The same sources now build the same bytes in any checkout path; the next release
  of each app is a new build.
- `apps/explore/`: the DecentraWiki entry names the guide's current build and says in its summary that a wiki is
  hosted from the person's computer; its Web3 Score snapshot follows that build.
- `apps/decentrawiki/`: hosting and publishing from the page's own IPFS node start only in a tab that runs as the app.
  A first visit loads the editor as an ordinary website while Orivon asks, with `window.orivon` there and no `process`,
  and the editor tried to start the node anyway, which wrote "hosting could not start the IPFS node: Your IPFS node
  could not start: process is not defined." to `orivon://report` before the person had answered. Until the answer the
  editor now starts nothing and writes no line, Settings shows hosting as not allowed, and Publish offers free pinning
  as an upload, as in any other browser; after Allow the tab reloads as the app and hosts the stored wikis. A tab Orivon
  has let in but that lacks the Node globals (they are installed fail-open) is told apart from a first visit by its
  `tcp.connect` grant: Settings says hosting cannot start in this tab and to reload the editor, and the load writes one
  "hosting could not start the IPFS node" line to `orivon://report`. A tab where Orivon exposed its fail-closed
  `window.orivon` (no `net.connect`, and `app.grants()` refuses, so no grant can be read) is told apart from a page in
  another browser, which has no `window.orivon`: Settings says Orivon did not give the tab the network access the node
  needs, not "Needs Orivon", and the load writes one "hosting could not start the IPFS node" line to `orivon://report`.
- `apps/torsocks/`: the page tests each onion service through Tor by itself (the daemon's `check`, a first time a
  minute after the address appears, then every two minutes until one passes) and the card says Online as soon as one
  passes, whatever Arti reports. Arti's own state stays `publishing` until descriptor uploads succeed for both time
  periods and reads `degraded` while some of the directory servers refuse an upload, so a service that visitors
  could already open read as not started for many minutes. Arti's state and problem stay on the card in plain words.
  The daemon is unchanged.
- `apps/status/`: a `.eth` name counts as right when its contenthash is the site's `ipns://` key or the site's Swarm
  feed (`bzz://` and the feed manifest). `site/targets.js` lists each site's feed, the contenthash decoder reads Swarm
  values, and the names column says which of the two a name points at. The porting skill's `maintain.md` says Orivon's
  own names point at their feed, and what a new app needs for one.
- `apps/zennotes/`: a vault of a few hundred notes lists in full, and in a fraction of the time. Upstream lists with up
  to 256 notes' reads at once and drops a note whose read threw; against Orivon's per-app budget for calls on a picked
  folder the list came back with some notes missing, a different set each time, and took ten seconds or more. The
  build now stands in for `node:fs` and `node:fs/promises` with the shim's own functions kept to twelve calls in
  flight, a short-lived memory of `stat` answers and of files that are not there, and folder entries typed from the one
  `stat` each. A first run starts with Vim keys off and the window title bar hidden (its three buttons had nothing to
  act on), and still shows the welcome steps; the build fails when upstream's preferences key moves.
- DecentraWiki's editor is an app in Orivon: its manifest declares `net`, so its page runs Orivon's IPFS
  node (a WASI 0.2 component, `OrivonBrowser/ipfs-node`, fetched by its CID at build time into `bin/`) and
  publishes from it. Free pinning reads the wiki from that node through the Kubo node beside the relay
  (`/api/v0/pin-from`, `/api/v0/node`), checking the folder before fetching the rest, so no HTTP request
  carries the wiki; another browser still uploads it. In Orivon a published wiki's pen hands a wiki over in the
  address only, and a wiki too large for that goes by file ("download a copy" in its sidebar).
- `prepare` writes the bridge and a tier 2 Orivon hint right after the page's `<base>` when it has one. Ahead of
  `<base href="/">` their relative URLs resolved against the document, so reloading a client-side route such as
  AirGap Vault's `/tabs/tab-secrets` asked for `/tabs/orivon/hint/hint.js` and the landing and the "no secure
  storage" notice never showed there.
- A build starts clean. `fetch` removes every untracked and ignored file from the clone after the
  checkout (`git clean -ffdx`), and `build` removes `build.output` before it installs, so a file an
  earlier build left behind is not published. FreeTube built twice from a clean clone gives one
  bundle hash.
- FreeTube, ASGARDEX and Element ship upstream's licence as `/LICENSE` (`extraFiles`), and FreeTube's
  page has a static `<title>`.
- `apps/actualbudget/` is pinned at upstream v26.11.0 (`1766241e`). The bridge's roster is unchanged (23 members).
  Upstream's file writes now resolve their target with `fs.promises.realpath` and `readlink` before a temporary-file
  write and rename, so the build needs an Orivon whose shim answers `readlink` (orivon-mvp's
  `node-fs-readlink-finds-no-links`): without it a budget cannot be created. The README names the rows.
- `apps/zennotes/` is rebuilt against an Orivon whose Node shim has `FileHandle#readFile`: a vault's own settings
  (`.zennotes/vault.json`) and a note's undo history are read back after the page loads again. A build made against
  an older orivon-mvp reads the settings as the defaults.
- `apps/zennotes/` is pinned at upstream v2.83.0 (`9e989aad`). The bridge answers the 23 channels the
  release adds: the Notion and Obsidian imports and the Unsplash cover search are off in this build (the imports
  behind upstream's own `supportsImport` switch), task reminders are not drawn because the two preload members that
  carry them are removed, and showing a vault folder in the file manager is refused by name.
- `apps/superproductivity/` is pinned at upstream v20.0.0 (`4db0e112`). The bridge declares the seven members the
  release adds: the due-task badge is inert, the local REST API's state and switch and assistant access (an MCP
  endpoint) are refused by name, and `getAssistantAccessState` never answers so the two switches in Settings stay
  greyed out. The hook moves the release's three inline scripts of `index.html` to files instead of one, and its deferred
  stylesheet now carries `data-beasties-media` where it used to carry an `onload`.
- `apps/asgardex/` is pinned at upstream v1.47.0 (`df0b8be7`). The bridge answers the new
  `apiAssetFavouritesStorage` as an eighth JSON store (`assetFavourites.json`, default: no favourites on any
  network), and its defaults still equal upstream's `DEFAULT_STORAGES`, evaluated from the new pin.
- `apps/asgardex/` is pinned at upstream v1.46.1 (`1c65abbd`): it fixes a bug that could swap a
  wallet's whole ADA balance. The bridge answers the new `apiExport.saveCsv`.
- `apps/airgap-vault/` is pinned at upstream v3.35.0 (`5bae09fa`): a transaction decoder for Ethereum
  and other EVM chains, a Secure Setup Guide and a confirmation before the vault is wiped. Its
  secure-storage factory is unchanged, so the build still keeps secrets as plain data in browser storage
  and still says so.
- `apps/element/` is pinned at upstream v1.12.32 (`ed0a1239`), which removes support for guest access
  tokens and for starter links in messages. The bridge answers the new `window.electron.x509` as an
  Element Desktop with no PKCS#11 library configured does.
- `apps/element/` is pinned at upstream v1.12.33 (`45671bc8`). Its install uses pnpm 12.11.2 and sets
  `PNPM_CONFIG_PM_ON_FAIL=ignore`, so the install step of the git dependency `@element-hq/element-call-component`
  runs with that pnpm instead of downloading the native one it pins. The desktop-facing surface (preload,
  channels, `ipc` and `seshat` names) is the same as v1.12.32.
- CI pins each action by commit SHA.
- Every published app's development `eth` name is the `domain` its manifest names
  (`thelounge.orivonstack.eth`, `freetube.orivonstack.eth`, ...), so a Web3 Score provider's
  judged level counts in development as it does at the published name; `check:manifest` fails a
  recipe whose `eth` differs from its `domain`. A recipe `eth` name may carry several labels.
  Element gains one. `bisq-fake` keeps `bisq.eth`: it has no home.
- `apps/explore/`: the Orivon app cards link each app's `.orivonstack.eth` name and list the
  builds that name their home.
- `build` and `run` prepare a built app again, without rebuilding it, when anything in its recipe
  directory changed since it was prepared (a manifest field, a bridge), and `serve` says when the
  tree it serves predates such a change. A tree prepared before this records nothing, so it is
  prepared again once.
- `serve` and `run` rewrite `out/names.json` and `out/orivon-names.pac` from every recipe before
  their servers start, so the map the shell reads can no longer outlive the recipes that produced
  it. All declared names go in whether or not they are being served, and a failed rewrite is
  reported loudly without stopping the servers.
- `apps/freetube/` is ported onto the kits: 34 members as 86 lines of declaration plus the two
  that carry a decision, and a build wrapper of 89 lines rather than 143.
