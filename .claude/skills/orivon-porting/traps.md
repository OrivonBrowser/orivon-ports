# Traps that cost a session an afternoon

Each line is a symptom, its cause, and what to do. A trap true of one app only belongs in that
app's README Design notes instead. Add to this page when a session pays for something a later
session would pay for again.

## A page that is blank, white or stuck, with no error

- **White after consent, fine before it.** The tab becomes an app tab after the grant and its
  globals change. A library that assigns to a global through a prototype chain (`F.prototype =
  window; this.fetch = ...`) throws in a module's strict mode when the inherited property is not
  writable, and nothing names it. Attach `pageerror` before navigating; compare both tabs.
- **Blank on a gateway, fine locally.** Compressed bytes the local server decoded, a server fallback
  for history routes, or a root-absolute URL that escapes a `/ipfs/<cid>/` mount. `src/portable.ts`
  and `_redirects` are the answers (guide section The output has to survive a host that does
  nothing).
- **Fine on the development origin, broken once installed.** The dev origin carries no Orivon CSP
  and no size caps. WASM, `eval`, `new Function`, `blob:` workers and big chunks fail only once
  installed, and a `new Function` install fails silently under a strict CSP.
- **A frame the app builds from a string stays blank, or its helper never answers.** A `srcdoc`,
  `data:` or `about:blank` frame inherits the app's policy, which has no `'unsafe-inline'`: its inline
  `<script>` and `onclick="..."` are refused with one console line and nothing else. The policy does
  admit the app's own files and string evaluation, so the port serves a script file into the frame and
  has it evaluate the frame's inline texts where they stood (the bridge rewrites the string as the app
  sets `srcdoc`): `apps/superproductivity/README.md`, Design notes, Plugin pages. A frame with an opaque
  origin (`sandbox` without `allow-same-origin`) is the other pattern: `apps/freetube/README.md`, The
  sigFrame. Never ask the shell for `'unsafe-inline'`.
- **A spinner forever on first run.** The bridge rejected a read that upstream's main process
  answers with a default; the renderer turned it into an empty list. See
  [new-port.md](new-port.md) step 5.
- **A flow that hangs.** A refused member the app awaits on every run (a search index deleted at
  login) breaks the flow: answer what upstream answers when the feature is absent ("not installed").
- **Quirks-mode layout.** Anything injected into the HTML before the doctype. `prepare` matches
  `<head\b`, not `<head` (which also matches `<header>`): keep it so when editing `src/prepare.ts`.
- **An Electron call that throws a bare `TypeError`.** The shim's stand-in for that `electron` API is
  partial; `../orivon-mvp/docs/planning/compatibility/table-2b-electron.md` says what exists.

## Building

- **A copy rule writing outside the port's output.** Upstream webpack's `CopyWebpackPlugin` with an
  absolute `to:`, or `output.copy`, ignores `output.path`. `retargetOutput` throws on any that
  escapes; extend it, never silence it.
- **The desktop icon missing from the renderer build.** Vite does not copy `public/` into a
  renderer-only output, and desktop icons live in `resources/` or `_icons/`. The recipe's `icon` copies it and links it.
- **A server bundled from `dist/`.** tsc's CommonJS output turns computed `import()` into `require`
  a bundler cannot follow, and handlers vanish without an error. Bundle the TypeScript sources with
  esbuild, `platform: 'node'` (`'browser'` swaps in transports that throw). The guide's Node server
  apps section has the rest: the glob-extension gate, `sqlite-ready` first, `shimAssets()`.
- **Features missing at run time, "CORS error" in the console.** A build-time API key was not set,
  or a third party answered 429. Check the response body: some APIs answer 200 with a rejection.
- **`npm ci` failing on GitHub with a 500 during the Electron download.** A flake: rerun the job.
- **`npm ci` passing here and failing in CI with `Missing: <package> from lock file`.** CI's
  `node-version: '24'` takes the newest Node 24, whose npm can check a lock file harder than the one
  here (npm 11.19 wants a dependency's optional dependencies listed; 11.6 did not). Write the lock
  file with CI's npm: its version is the `npm` field of that Node in
  <https://nodejs.org/dist/index.json>, then `npx -y npm@<that version> install --package-lock-only`.
- **ASGARDEX's renderer build killed with exit 143 under `heavy`.** Its `build` script lifts the
  heap limit to 8 GB, and `heavy`'s 5 GB cap OOM-kills it (`journalctl --user` says so). Lower the
  heap to 3584 MB in the clone's `package.json` (`out/` only, never tracked) for a local
  build: 3072 fails on the heap, 4096 on the cap, and the heap limit changes no output byte.
- **Two builds of one commit give different file names, every size unchanged.** A chunk's name hashes
  the chunk and the chunks it imports, so one small difference renames many. Build twice and `diff -rq`
  the two outputs, then find the module: a Vite plugin placed first (`enforce: 'pre'`) and another
  last, each pushing `[id, sha1(code)]` from `transform` into a list written at `generateBundle`, run in
  a config that wraps upstream's (copy it into the clone's root), names the module whose code differs
  and whether it differs on arrival or after the transformers. A config that runs two transformers over
  the same sources is the first suspect: ASGARDEX's `@rollup/plugin-typescript` beside Vite compiled a
  module with `tsc` in one build and esbuild in the next (its README, Two builds, one tree).
- **An Angular port with a service worker writes the clock into its output.** `serviceWorker` in a
  configuration of `angular.json` makes the builder write `ngsw.json` with `Date.now()` as its
  `timestamp`, so two builds of one pin are two trees and `release`, `verify` and the attested build
  cannot agree on a hash. End `build.also` with `node {recipe}/ngsw.orivon.config.mjs <build.output>`,
  a config that calls `pinNgswTimestamp` (`src/build/ngsw-kit.mjs`; Super Productivity's is the
  example) and sets it to the pinned commit's date. Never drop the service worker to get a stable
  hash: its offline start is the app. Look for the same shape in any other build that stamps a date
  (`grep -rn "Date.now()\|new Date()"` in the builder, then build twice and `diff -r`).
- **An Angular port whose service worker never installs: `/ngsw/state` says `Hash mismatch`, driver state
  `EXISTING_CLIENTS_ONLY`.** The builder writes the sha1 of every file the worker caches into `ngsw.json`'s
  `hashTable`, and the worker refuses the whole app version when one file hashes differently. A port edits
  `index.html` afterwards (a hook, the icon link, the hint, the bridge), so the page opens online and an offline
  reload gets a 504 from the worker, with nothing in the console that says why. Files the port adds beside the app
  (`orivon/`) are in no asset group, so they are never cached either. Export `finishTree` from the hooks file and
  call `refreshNgswHashes(dirs.static, { cacheFolders: ['orivon'] })` (`src/build/ngsw-kit.mjs`; Super
  Productivity's `hooks.mjs`): it runs after `prepare` has written everything, which `build.also` cannot (that
  step runs before `prepare`). Check an Angular port by serving the tree, waiting for the worker, reading
  `/ngsw/state` (it must say `NORMAL`), stopping the server and reloading: the app must start.
- **A new member of an already-bucketed global is invisible to `recon --emit`.** It leaves a bucketed
  global alone entirely. After a pin move, compare the `recon` member list with `members.json` by
  hand, and check that the app's own `Window` declaration (the types file the test roster cites)
  has no member the declaration lacks.
- **`release` names a tree with no `source.portsCommit`, or one at another commit.** `build` and
  `release` prepare a fresh build again when its manifest names another orivon-ports commit than the
  checkout is at, so a built `out/<app>` moved into a clean worktree at the merged commit is
  corrected. They cannot when the clone no longer holds a file prepare reads (stderr says so), and
  `release --no-build` never prepares: run `build --rebuild` or restore the clone, then `release`.

## The bridge

- **A helper named like a kit function** (`refuse`, `recorder`, `kit`, `exposed`) at the bridge's top
  level redeclares the kit's own in the shared scope and silently replaces it. Keep helpers inside
  `appMembers`.
- **A settings page that never renders, with one `GLOBAL_ERROR_HANDLER` line naming a refused member.** The preload's
  version of that member returns a promise, and a call site outside an async function (a component constructor) has no
  `try` to turn the kit's synchronous refusal into a rejection. Declare the refusal `"async": true`, and decide per
  member whether it should reject, resolve upstream's empty answer, or never settle.
- **A renderer that tests for Electron at run time** (a user-agent token plus a global, Super Productivity's
  `app.constants.ts`) takes its browser branches in Orivon and never calls the bridge. Orivon's user agent is Chrome's;
  the bridge adds the token only when `window.orivon` exists, and the same page elsewhere stays the web app.
- **`instanceof` across the test harness.** The `node:vm` sandbox has its own realm; compare errors
  by `name`.
- **A grant test that checks the declaration only.** Run the manifest through the same parse and
  connect check Orivon runs; `apps/the-lounge/bridge/grants.test.ts` is the shape. A preflight-only
  test passed a manifest that could not reach the network.

## A WASI program an app spawns

- **Seconds under wasmtime, minutes in Orivon.** Every file call a program makes is a round trip to
  the broker, about a millisecond, so a program that is fine natively can stall without an error.
  SQLite with its defaults made some 50,000 calls during Arti's first bootstrap; exclusive locking,
  16 KB pages, a large page cache and no fsync made it 3,400 (`apps/torsocks/` README, Design
  notes). Count before guessing: run the program in Node against the shim package's real WASI host with a
  counting proxy over `orivon.fs` (`node_modules/@orivon/shim/src/shim/wasi-p2/tests/support/real-program.ts` is the harness).
- **What wasmtime allows and Orivon refuses.** `set-times` (setting a file's times) answers
  `ENOTSUP`, since `orivon.fs` has no times to set; a library that "touches" files fails there and
  nowhere else. Test a fresh state directory as well as one an earlier run made.
- **A Rust program names the machine that built it, and two checkouts build different bytes.** Every
  crate's source path is written in for panic messages (the registry's under the builder's home
  directory among them), and remapping them with `--remap-path-prefix` is not enough: Cargo folds the
  flags into the hashes that name every symbol, so the remap's own paths still differ per checkout.
  Build in one fixed directory per machine with `CARGO_HOME` and the target inside it, remap that
  one directory (`apps/torsocks/build/build.mjs`), and check the built program with `strings`.
- **The daemon ends when the app's last page goes.** A drive that navigates the app's own tab to
  another site closes that page and the program with it: open other sites in a new tab.

## Network and grants

- `*:*` never reaches loopback or private addresses, nor a reserved port (6667, 6697) unless a
  pattern names it exactly. A TLS dial is checked against `https.connect`, not `tcp.connect`.
- A local listener is IPv4: tell the app `127.0.0.1`, not `localhost`.
- A TLS failure against a self-signed server: run upstream on plain Node first. When Node fails the
  same way, the app's own setting is the answer and Orivon's only possible bug is the error text.
- A live service failing (a halted chain, a dead public instance, a minimum amount) looks like a port
  bug. Reproduce in upstream's official app before fixing anything.
- **A page that other sites open and talk to is a `website`, not an installed app.** Orivon opens a page
  from another origin into an installed app as a new tab with no `window.opener`, so `postMessage`
  between them has nobody to reach. Orivon installs a `.eth` or `ipfs://` site whose root holds
  `.well-known/orivon.json` even when no page names it, so dropping the hint is not enough:
  `recipe.json`'s `website: true` keeps the record in `orivon-website.json` instead. A developer
  `.eth` name served from loopback does not show this; only the published tree does.
- **A CAR from a public gateway names the file, not the address asked for.** For
  `/ipfs/<root>/<path>?format=car`, gateways put the file's CID in the header roots. Trust the
  hashes, not the header: check every block and walk from the CID you asked for. Filebase's gateway
  also answers a whole TiddlyWiki page with a "Content Blocked" page while serving its blocks.

## A bundle built for Node with esbuild

- **A Node feature missing although every builtin resolves.** A package's `browser` field mapped it
  to nothing (webtorrent drops TCP, the DHT and its server), or a library read `process.versions.node`
  or `process.browser` and took its browser path (old iconv-lite has no stream API without them).
  Build with `platform: 'node'`, and compile in what the app's runtime reports (`apps/webtorrent/`'s
  `electronRendererDefines`).
- **"Cannot create property … on number" or `this` undefined in upstream code.** esbuild applies the
  nearest `tsconfig.json` to JavaScript too, and this repository's is strict, so every CommonJS
  module of the clone became strict. Put a non-strict `tsconfig.json` beside the clone, outside it.
- **`x.mask is not a function` after a refused native addon.** esbuild caches a module that threw
  while loading and gives the next `require()` its empty exports, where Node throws again. Give each
  importer its own refusing module.
- **Audio plays many times faster than real time in a headless drive**, so tracks "end" at once: the
  silent launch sends sound to a null device. Judge playback by the stream and the events, not the clock.

## This machine and these repositories

- **The heavy-command hook matches words in command text**, heredoc bodies and commit messages
  included. Write scripts, PR bodies and commit messages to files with the Write tool and pass the
  file.
- **`pkill -f <pattern>`** matches the shell running it and kills your own command. Use PIDs.
- **`| tail`** hides the exit code and buffers a long command's output until it ends.
- **A symlinked `node_modules`** in an mvp worktree breaks the shim's bundles; use `cp -al`.
- **`check:no-upstream` reads `git ls-files`**: an untracked file passes until it is staged. Stage
  new files before trusting the guard.
- **`vitest run <path>` that matches nothing exits 0**, and `orivon-port test` on an app with no
  tests runs nothing. Read the file count.
- **GitHub code search rate-limits recon.** Clone, or read `raw.githubusercontent.com`.
- **The pinning host's shell**: each SSH session has its own `/tmp`, long background commands die
  with the session, heredocs break over SSH (copy a script, then run it), and a copy loses the
  executable bit.
- **The owner's uncommitted files** (in either repository) never go into your commits. Stage paths
  by name.
- **A direct push to `main` here may be refused** by the session's permission layer. Push a branch,
  open a PR, merge it when green.
- **A remote branch named `<app>`** blocks every `<app>/<topic>` branch (a directory file conflict
  on push). Name branches `<app>-<topic>`.
- **A feature nobody can turn on is a bug.** When a port needs an environment variable or a command
  to work, the tool prints it and the README says it.
