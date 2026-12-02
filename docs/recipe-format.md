# `recipe.json`

One file per app. For a port it says where the app is, at which commit, how to build it, and
what to add so the result is an Orivon app. `orivon-port new <id>` writes a filled-in skeleton
for a port. An app written in this repository has no upstream, and its recipe names the directory
it is served from instead, with a build of its own only when it is written as many modules: see
[A `site` recipe](#a-site-recipe).

Every rejection names the field, so a wrong recipe tells you which line to fix.

## The fields

| Field | Required | What it is |
|---|:--:|---|
| `id` | yes | Lowercase letters, digits and dashes. It is a directory name in three places, so nothing else is accepted |
| `name` | yes | What a person calls the app |
| `port` | yes | 1024–65535. **One origin per app** — a grant attaches to the origin, so two apps on one port would share permissions. `check:pinned` rejects a duplicate |
| `eth` | no | A development `.eth` name — lowercase labels plus `.eth`, e.g. `freetube.orivonstack.eth`. An app whose manifest names a `domain` takes that name here (`check:manifest` fails otherwise), because a Web3 Score provider's judged level counts only at the manifest's `domain`: under any other name the app in development shows a different level from its published build. This is not name resolution: it is a name `orivon-port names` steers at the app's own port, and while the shell honours it, it shadows the real ENS name of the same spelling. Session-scoped like any plain-`http` grant — see the app's own README. `check:pinned` rejects a duplicate the same way it rejects a duplicate port. Steered with `--host-resolver-rules`, not a PAC — a `file://` PAC url did not take effect against a real Electron 44 window in testing, while `--host-resolver-rules` reached both the default session and a partitioned one identically. **The name resolves to nothing until the shell is launched with `ORIVON_ETH_NAMES_FILE` set** — [`README.md`](../README.md)'s "Opening it by name instead of by port" has the exact command; there is no default, and nothing infers it |
| `site` | no | An app written in this repository: the directory, relative to the app directory, that is served as it is, or, beside a `build`, the source that build reads. It replaces `upstream`, and cannot sit beside any field that fetches or patches something. See [A `site` recipe](#a-site-recipe) |
| `upstream.repo` | yes, for a port | An `https://` git URL |
| `upstream.ref` | yes, for a port | A **full 40-character commit sha**. A branch or tag makes the build unreproducible, so it is rejected |
| `upstream.licence` | yes, for a port | SPDX id, from the allowlist in `scripts/check-licences.ts`. A licence not on that list needs a person to decide, and adding it is that decision being recorded |
| `upstream.tagPattern` | no | A regular expression (JavaScript syntax, not anchored for you) a release tag must match to count as one of this app's releases. For a repository whose tags name more than the app: Ledger Live tags its mobile and desktop apps in one repository, so Ledger Wallet's, as written in JSON, is `^@ledgerhq/live-desktop@\\d+\\.\\d+\\.\\d+$`. Only the upstream release watcher reads it |
| `upstream.prerelease` | no | `true` when upstream publishes its releases marked pre-release (FreeTube marks every release `-beta` that way), so the release watcher counts those; without it a pre-release is skipped. Drafts are never counted |
| `upstream.library` | no | `true` when upstream is a library that an app written in this repository is built on, not the app itself: TorSocks is a page and a daemon written here, built on Arti. Such an app has no official build, so its hint names none (`hint.officialUrl` is refused beside it) and calls it no community build. The pin, the build and the release watcher work as for any port |
| `install` | no | POSIX `sh` command run in the source tree before the build |
| `build.command` | yes, for a port | POSIX `sh` command run in the source tree. Beside `site`, run in the app directory |
| `build.output` | yes, for a port | Where the build writes, relative to the source root. Beside `site`, relative to the app directory |
| `build.also` | no | Further commands, run in order after the build. Not beside `site` |
| `manifest` | yes | Path to the Orivon manifest, relative to the app directory |
| `entry` | no | The HTML document inside `build.output`, or inside `site` for a site with no `build`. Default `index.html` |
| `bridge.members` | no | The member declaration, relative to the app directory. The executor composes it into the served bridge — [`src/bridge/README.md`](../src/bridge/README.md) |
| `bridge.file` | no | The app's own bridge members. With `members`, it supplies the `hand` members and is spliced into the composed script; without it, it is a complete bridge script copied as it is. Required when any global declares a `hand` member |
| `extraFiles` | no | `[{ from, to }]` — `from` is relative to the source tree, `to` to the served tree |
| `icon` | no | An image in the source tree that becomes the tab icon: `.png`, `.ico`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp`, `.avif` or `.svg`, the types Orivon's favicon capture reads (up to 128 KB). `prepare` copies it to `orivon/<id>-icon.<ext>` in the served tree and writes `<link rel="icon">` into the entry document, relative to it, **replacing** any icon link the build wrote (a root-absolute `/favicon.ico` the build never emitted, say) so the page names exactly one. Any other file is rejected, since the tab would show a globe. The destination is derived rather than written, so there is no second path to keep in step with the link |
| `hint` | no | What a visitor in another browser is told about the app: `{ tier, name, officialUrl, text?, notice? }`. Every app in `apps/` sets one. See [The hint](#the-hint) |
| `hooks` | no | A `.mjs` file exporting `transformHtml(html, context)`, for HTML surgery the fields above cannot express, and optionally `finishTree(context)`, which runs when the tree is complete |
| `website` | no | `true` for an app Orivon must serve as an ordinary website, never install. Orivon installs a page that names a manifest in `<link rel="orivon-manifest">`, and a `.eth` or `ipfs://` site whose root holds `.well-known/orivon.json`, so a website has neither: `prepare` writes its record (the manifest's fields, with `assets` and `source`) to `.well-known/orivon-website.json`, which `hash`, `release` and `verify` read in its place. For a page that pages of other sites open with `window.open` and talk to with `postMessage`: Orivon opens a page from another origin into an installed app as a new tab with no opener, and serves an installed app under a policy that limits whom it may `fetch`. Its manifest declares no capability (`check:manifest`), since nothing would grant it, and `bridge` is refused beside it. No app sets it now |

An unknown field is an error, not something ignored: a typo in a field name is otherwise a
setting that silently does nothing.

## What `prepare` adds to the manifest

`assets` (generated from the tree) and `source` are written by `prepare`, so `check:manifest` fails
an `orivon.json` that carries either. `source.portsCommit` is the full sha of the orivon-ports
commit the tree was built at. It is written only when the checkout is exactly at a commit (no
changed or untracked file) and the app is one of `apps/`'s own: a tree built from a modified
checkout carries no `source`, so a manifest never names a commit it was not built from. It is
inside the bundle hash, so a tree built at another commit has another hash even when the app is
unchanged, and `orivon-port verify <app>` reads it to know which commit to rebuild. Orivon's
client does not use the field and notes it among the fields it ignores.

## The manifest's `support`

`prepare` writes `support.issues` into every manifest: the address of the port-problem form with the app's
name (its `hint.name`, else its own) and a title filled in, which is also the address the Orivon hint's report
link opens (`src/report-url.ts` builds both). An Orivon build that reads the field offers it as "Report a
problem" in the site panel of any site that serves the manifest; a build that does not ignores it. A manifest
that already names its own `support` keeps it.

## The manifest's `domain` and `version`

Every published app's `orivon.json` names the one place it is addressed from, in `domain`: an ENS
name or a DNS host such as `freetube.orivonstack.eth`. Orivon v0.0.1 and later read it: the shell
rejects a manifest whose domain is malformed, trusts a judged level for the app's content only at
that name, and offers a new version to a person who opened the app there.

`domain` is one lowercase host exactly as a URL spells it: two labels at least, 253 characters at
most, each label letters, digits and inner hyphens and 63 characters at most. No scheme, port,
path, IP address, numeric top-level label, `localhost` or `*.orivon` name.
`check:manifest` requires it and applies that shape. `bisq-fake`, a mock that is never published,
is the one app exempt, by name, in `NO_DOMAIN_APPS` in `src/manifest-domain.ts`, and it must not
carry one. `orivon-port new` writes `<id>.orivonstack.eth`; change it to the name the app is
published at.

A ported app's `version` is `<upstream>.<build>`: the upstream release, then a build number that
starts at 1 and rises with every published build of the same upstream release (`0.25.3.1` sorts
above `0.25.3`). An app written here keeps its own version, and its last number is the build. The
app's in-app update checker is left as upstream wrote it: it compares upstream releases and cannot
see a build number.

Nobody edits the build number. `orivon-port release <app>` builds the app and compares the tree
with `apps/<app>/published.json`, the record of the last release: `{ "version", "contentHash",
"upstreamRef" }`. `contentHash` is the bundle hash with the manifest's `version` and `source`
left out, so raising the number does not change the hash that decides whether to raise it.

- A tree that differs from the recorded one (or an app with no hash recorded yet) gets its
  `orivon.json` version raised by one in its last number (`0.24.0.2` to `0.24.0.3`; `0.1.0` to
  `0.1.1`), the built manifest restamped and declared again, and the record written. Commit
  `orivon.json` and `published.json`; run `release` again on the merged commit for the tree to
  publish.
- The same tree changes nothing and says it is the one already published, so republishing the same
  bytes keeps its version. A manifest edited by hand off the recorded version for the same bytes is
  refused.
- A new upstream release: set `orivon.json`'s version to the release's own version with no build
  number (`1.12.33`) when the pin moves. `upstreamRef` in the record tells `release` the pin moved,
  and it appends `.1`; it refuses a moved pin whose version was left as published.

`hash <dir> --check` refuses the tree of an app with a record whose version does not go with its
content (a changed tree still carrying the published version, or the published content under
another), and names `release`; `--unreleased` skips that for a tree that will not be published.
It finds the app by the `id` in the tree's manifest (`eth.decentrawiki.editor`), which is not the
recipe's (`decentrawiki`), and prints a second line saying which record it compared with, or that
it compared nothing (no app carries that id, or the app has no `published.json`). The first line
ends with the tree's content hash, which is what the record holds.
`npm run check:version` needs no build: every `published.json` must parse, and its version must
not be above the manifest's. The browser offers an update only when the new manifest's version is
higher, so a republish that kept the version would reach people as an unverified change.

## Tokens in commands

A command runs on a machine whose paths nobody can predict, so it names directories by token:

| Token | Expands to |
|---|---|
| `{recipe}` | `apps/<id>/` |
| `{source}` | `<build folder>/<id>/source/` (below) |
| `{static}` | `out/<id>/static/` |

Each expands single-quoted, so a checkout path with a space in it stays one argument:
`--config {recipe}/w.cjs` reaches the shell as `--config '/home/jo/orivon-ports/apps/x'/w.cjs`.
Write a token bare, never inside quotes of your own.

An unknown token is an error rather than a silent empty string — `rm -rf {oout}/x` expands to
`rm -rf /x` under a substitution that leaves unknowns alone.

## Commands are POSIX `sh`, on every platform

A recipe is written once, so `install`, `build.command` and `build.also` are POSIX shell on
Linux, macOS and Windows alike: `VAR=x cmd`, `&&`, single quotes and `rm -rf` all work. On
Windows the executor runs them in the bash that ships with Git for Windows, found beside `git`;
`cmd.exe` is never used. `ORIVON_PORTS_SHELL` names a different shell on any platform, and
`orivon-port doctor` reports which one this machine uses.

## What `build` runs, and where

`install`, then `build.command`, then each of `build.also`, all with **the source tree as the
working directory**. That is the app's own tree, so its own `npx`, its own lockfile and its own
node_modules are what resolve.

### Where a build runs

The clone and the build are not in the checkout. Every build, from any checkout on a machine and in
the attested job, runs in one folder: `/tmp/orivon-ports-build/<id>/source/` on Linux and macOS,
`%SystemDrive%\orivon-ports-build\<id>\source\` on Windows. A tool writes the absolute path of what
it builds into what it makes (a source map names its sources, a bundle names its modules, a bundler
bakes in `__dirname`), so a build under the checkout's `out/` made other bytes in every folder a
checkout sat in, and `release`, `verify` and the attested build could not agree on a tree. In this
folder the same commit gives the same bytes wherever the checkout is.

- What a build records stays in the checkout: `out/<id>/static/` and the state beside it. What a
  recipe installs beside the clone (`../pnpm`, `../esbuild`, `../node-tools`) is in
  `<build folder>/<id>/`, next to `source/`.
- `ORIVON_PORTS_BUILD_DIR` names another folder (a `/tmp` too small for a toolchain, a disk with
  room). A tree built there differs from one built elsewhere wherever the app writes its paths.
- One build per app at a time on the machine, whichever checkout runs it: the second is refused,
  naming the process that holds the folder. The folder must be this user's own, and not a link;
  a build refuses otherwise, because `fetch` cleans the clone with `git clean -ffdx`.
- The folder is a cache a person may delete (`rm -rf /tmp/orivon-ports-build/<id>`), and a reboot or a
  `/tmp` cleaner may empty it. `build` clones again only when it has to build, or to prepare a tree
  again from a clone that no longer holds the build it made (another checkout built there since).
- Two paths stay where the machine put them: this checkout (`{recipe}`, `apps/<id>/`) and the
  installed `@orivon/shim` package, which may be a link to a checkout of orivon-shim. A recipe whose build writes either into its output has to
  make them the same on every machine itself (`stableBundlePaths`, `src/build/esbuild-kit.mjs`, which `npm run check:shim-paths` requires of a wrapper that bundles the Orivon shim).

Each build starts clean so the published tree depends on the pin and the recipe alone. `fetch`
checks the pinned commit out and removes every untracked and ignored file from the clone (a
previous install's `node_modules` included, so a forced fetch is followed by a full install), and
`build` removes `build.output` before it runs `install`. A reused clone that `fetch` finds already
at the pin keeps its `node_modules`, and still gets an empty output directory. A reused clone is
shared with every other checkout on the machine: a checkout that has built the app never before
fetches it again from empty, and a build that has to be clean after that starts with `--force`
(`verify` passes it).

After the build, the executor checks that `build.output/<entry>` exists. A build that reports
success and produces no entry document is the most common recipe mistake, and the error names
the path it looked for.

## An example

[`apps/freetube/recipe.json`](../apps/freetube/recipe.json), in full. It wraps upstream's own
webpack config rather than forking it, which is why `build.command` names `{recipe}`:

```json
{
  "id": "freetube",
  "name": "FreeTube",
  "port": 8875,
  "eth": "freetube.orivonstack.eth",

  "upstream": {
    "repo": "https://github.com/FreeTubeApp/FreeTube.git",
    "ref": "60e9d7fa186d2cad88f999e5b728cad0fa2e420c",
    "licence": "AGPL-3.0-or-later"
  },

  "install": "pnpm install --frozen-lockfile",
  "build": {
    "command": "npx webpack --mode=production --config-node-env=production --config {recipe}/webpack.orivon.config.cjs",
    "output": "dist/orivon-electron-web",
    "also": ["pnpm run pack:botGuardScript"]
  },

  "manifest": "orivon.json",
  "bridge": { "members": "bridge/members.json", "file": "bridge/ft-electron.js" },
  "hooks": "hooks.mjs",
  "extraFiles": [
    { "from": "dist/botGuardScript.js", "to": "orivon/botGuardScript.js" }
  ],
  "icon": "_icons/iconColor.png"
}
```

## The bridge

`bridge.members` names a declaration; `bridge.file` names the app's own members. Together they
produce one classic script, served at `/orivon/<global>-bridge.js` and injected first in
`<head>`.

```
apps/freetube/bridge/
  members.json      32 of the 34 members, by name and by the reason each is answered that way
  ft-electron.js    the 2 that carry a decision, as `function appMembers (kit)`
```

[`src/bridge/README.md`](../src/bridge/README.md) is the declaration format, the behaviour
catalog and the two-global forms. A port with no declaration still works: `bridge.file` alone is
copied to `/orivon/<name>` unchanged.

## The hint

`hint` decides what `prepare` adds for a visitor whose browser is not Orivon
([`src/orivon-hint/README.md`](../src/orivon-hint/README.md) is what each result looks like):

```json
"hint": {
  "tier": 2,
  "name": "The Lounge",
  "officialUrl": "https://thelounge.chat/"
}
```

| Field | Required | What it is |
|---|:--:|---|
| `tier` | yes | `1`: the app works in any browser, so a small pill is shown that can be closed. `2`: the app needs Orivon to work at all, so a landing is shown **instead of** the app, with a way on to the app anyway. Decide it from what the app needs that a plain browser lacks (a file store the bridge provides, a raw socket, a device, a request a page may not make), not from how much it uses `orivon.*`: run the prepared page in another browser and see |
| `name` | yes | The app as its own project spells it: "A community build by Orivon, not the official `<name>`." and the issue form's app dropdown both use it. For a port it is the recipe's `name` |
| `officialUrl` | for a port | An `https://` page on the upstream project's own site where the app is downloaded. A `site` recipe, or one with `upstream.library`, is rejected if it sets one, because an app written here has no official build, and it then shows neither the community-build line nor the link |
| `text` | no | One more line (280 characters at most) in the landing, and under the pill's sentence |
| `notice` | no | A line (280 characters at most) shown **inside** Orivon, where the hint is otherwise silent: a limit a person should know before using the app |

An app with no `hint` gets a tier 1 pill named after the recipe, so a new port works at once;
`src/orivon-hint/hint-recipes.test.ts` fails until every app in `apps/` decides, and until
`.github/ISSUE_TEMPLATE/port-problem.yml` lists its `name`. A tier 2 app also needs an `eth` name,
which the landing's **Open in Orivon** button is built from once it is switched on.

## A `site` recipe

Not every app in `apps/` is somebody else's. A page written here, such as the
[`apps/bisq-fake/`](../apps/bisq-fake/) mock, has nothing to clone and nothing to build, so its
recipe has no `upstream` and no `build`:

```json
{
  "id": "bisq-fake",
  "name": "Bisq (mock)",
  "port": 8885,
  "eth": "bisq.eth",
  "site": "site",
  "manifest": "orivon.json"
}
```

`run` and `build` skip the clone and go straight to `prepare` (after the site's own build, when it has
one: see [A site written as many modules](#a-site-written-as-many-modules)), which copies
`apps/<id>/<site>/` into the served tree and adds the manifest, the discovery hint and the Orivon
hint, exactly as it does for a port. It prepares the tree again on every run, because a copy is cheap and there is
no ref to compare against. `fetch` refuses a site.

`upstream`, `install`, `bridge`, `extraFiles`, `hooks` and `icon` are rejected beside `site`, and so is `hint.officialUrl`. The page is
ours, so a change it needs goes into the page itself, and it calls `orivon.*` directly rather
than through a bridge. `check:licences` skips a site, since there is no third-party licence to
state, and `check:no-upstream` admits only `.html`, `.css`, `.js` and `.svg` files under the
declared directory: a font or an image is still somebody else's work. The one exception, named
in `scripts/app-files.ts`, is Explore's `site/icons/*.png`: each listed site's own icon, whose
source `apps/explore/UPSTREAM.md` records.

A site's unit tests live in `apps/<id>/test/<name>.test.ts`, beside `site/` rather than in it, so
they are never served or published; `check:no-upstream` admits that one shape there.

### A site written as many modules

A site written as many ES modules is bundled before it is served, so the browser fetches a few files
rather than one per module, and the manifest lists those few. Put a `build` beside `site`:

```json
{
  "id": "demo",
  "name": "Demo",
  "port": 8890,
  "site": "site",
  "build": { "command": "node build/vite.mjs", "output": "dist" },
  "manifest": "orivon.json"
}
```

| Field | What it is |
|---|---|
| `site` | The source the build reads: the folder of hand-written files that `check:no-upstream` admits (`.html`, `.css`, `.js`, `.svg`). It is not served |
| `build.command` | POSIX `sh` command, run in the app directory (`apps/<id>/`), that bundles with any bundler the checkout installs. `{recipe}` names that directory, quoted. The only other field of `build` is `output`: a second command is written in the first |
| `build.output` | Where the command writes, relative to the app directory. Preparing, serving, hashing and publishing use it in place of `site`, and `entry` is read from it |

`build.output` is emptied before every build, so it must be a directory below the app directory: not the
app directory itself, and not the site folder, a folder that holds it or one inside it. The recipe is
rejected otherwise, naming the field. A folder that holds a file this repository tracks, such as `build/` with
the build's own script, is refused when the build runs rather than emptied. It is a build product, never tracked: `check:no-upstream` admits no
file there, so a committed bundle fails it. Name it `dist`, which `.gitignore` already ignores; any other name
needs a line there, because an untracked folder makes the checkout count as changed, and a tree prepared from a
changed checkout carries no `source.portsCommit`.

`run`, `build` and `release` build the site every time, then prepare it; `serve` builds nothing and serves the
tree already prepared. A site with no `build` is served from `site` itself.

**An example with Vite.** Vite is installed in this checkout as a dependency of vitest, so a script in the app
directory can `import 'vite'` and call its `build()`; this repository does not list it as a dependency of its own.
A minimal `vite.config.mjs` beside the recipe, for a site of two pages:

```js
import { fileURLToPath } from 'node:url'

const here = (path) => fileURLToPath(new URL(path, import.meta.url))

/** @type {import('vite').UserConfig} */
export default {
  root: here('./site'),
  base: './',
  publicDir: false,
  build: {
    outDir: here('./dist'),
    emptyOutDir: true,
    minify: false,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: {
        index: here('./site/index.html'),
        settings: here('./site/settings.html')
      }
    }
  }
}
```

- `root` is the site folder, and `outDir` is written as a path of its own because Vite reads a relative one from `root`,
  which would put the bundle inside the source.
- `base: './'` writes every URL relative to its page, so the tree works at a host's root and under an IPFS gateway's
  `/ipfs/<cid>/`, as `prepare`'s own tags do.
- `publicDir: false` copies nothing from a `public/` folder: a file of the site is one the page names.
- `minify: false` keeps the output readable for review.
- `modulePreload: { polyfill: false }` leaves out the inline script Vite adds to every page, which an app's content
  security policy refuses.
- `rollupOptions.input` names one entry per HTML page. A page not listed there is not built.

The recipe's `build.command` runs a small script, `apps/<id>/build/vite.mjs`, which calls Vite's `build()` with
that config. `check:no-upstream` admits a `.mjs` file in `build/`, flat, and a `*config.mjs` beside the recipe:

```js
import { build } from 'vite'
import config from '../vite.config.mjs'

await build({ ...config, configFile: false })
```

## When the fields are not enough

`hooks` is the escape hatch, and it exists so the format does not have to grow a field for every
app's particular quirk. It exports one function:

```js
export function transformHtml (html, { recipe, dirs }) {
  return html.replace('</body>', '<iframe id="thing"></iframe></body>')
}
```

It runs **before** the manifest hint, the bridge script and the Orivon hint are injected, so those
always end up where they belong regardless of what a hook does. Make it idempotent: `prepare` may run twice.

It may be `async`, and `dirs.static` is the served tree it is working on, so a hook that takes
something out of the HTML can write it beside the page, as a file the hash then covers. FreeTube's
uses that to move its inline sigFrame script to `orivon/sig-frame.js`. A hook never edits the
app's own bundles: the bytes a build produced are what the tree serves.

A hook file may also export `finishTree({ recipe, dirs })`, which runs once, after every file of
`dirs.static` is written (the page with the manifest hint, the bridge and the Orivon hint injected,
the manifest, the icon, `extraFiles`) and before the tree is checked and hashed. It is for a file
of the build that holds hashes or names of other files, which only the finished tree can answer
for. Super Productivity's makes the service worker manifest agree with the tree there
(`refreshNgswHashes`, `src/build/ngsw-kit.mjs`): the worker refuses an app version whose
`index.html` hashes differently from the manifest's `hashTable`, and a file the port adds beside the
app is cached only if the manifest names it.
