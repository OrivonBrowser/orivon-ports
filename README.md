# orivon-ports

**Somebody else's desktop app, running as an Orivon app, without forking it.**

An Electron application is two programs: a web page, and a privileged helper that does what a
web page is not allowed to do. Orivon takes the helper's place and grants those powers to the
page directly, per app, with the user's consent. This repository is how an app gets from
"someone's desktop program" to "a URL you can open".

A port here is **never a fork**. It is a recipe, a manifest, and one bridge file. The app's own
source is cloned at a pinned commit, built by its own toolchain, and never committed.

## Try it

```bash
npm install
npm run doctor              # is this machine able to build and serve?
node src/cli.ts run freetube
```

That clones FreeTube at the commit [`apps/freetube/recipe.json`](apps/freetube/recipe.json)
pins, builds it, and serves it on `http://127.0.0.1:8875`. Open that URL in Orivon and accept
the prompt.

### On Windows

Every command above works from PowerShell, `cmd.exe` or Git Bash. The one extra need is
[Git for Windows](https://gitforwindows.org/) from its full installer: recipe commands are POSIX
`sh` on every platform, and on Windows the executor runs them in the bash that ships beside
`git` (MinGit has none). `npm run doctor` names the shell it found, or fails saying what to
install. Paths with spaces and upstream paths over 260 characters are handled for you. In
PowerShell, an environment variable below is set as `$env:NAME = 'value'; npm run dev`.

### Opening it by name instead of by port

```bash
node src/cli.ts names
```

writes `out/names.json` — every declared app's fake `.eth` name mapped to its port, e.g.
`{"freetube.orivonstack.eth": 8875}`. It resolves nothing real; see
[`docs/recipe-format.md`](docs/recipe-format.md)'s `eth` field for what it is and is not.
`serve` and `run` rewrite the same files from every recipe before their servers start, so a new
or changed `eth` name needs no separate step.

**The shell only honours it if it is told to**, with one environment variable set *before*
`npm run dev` (in `orivon-mvp`, not here):

```bash
ORIVON_ETH_NAMES_FILE=/absolute/path/to/orivon-ports/out/names.json npm run dev
```

`npm run dev` already sets `ORIVON_DEV_ORIGINS=1` for you; `npm start` does not, and needs it set
alongside `ORIVON_ETH_NAMES_FILE`. With neither set, `freetube.orivonstack.eth` resolves through
ENS like any other name, to the published build: it will not reach this repository's server.
Restart the shell whenever a port's `eth` name or port changes: the files are rewritten on every
`serve` and `run`, but the shell reads the map once, at its own startup, and watches nothing.

There is no build step for this repository itself — Node runs the TypeScript directly.

## The commands

```
orivon-port run <app>...       fetch, build and serve them  (the one command)
orivon-port fetch <app>...     clone upstream at the pinned commit
orivon-port build <app>...     run each app's own build, then prepare its static tree
orivon-port serve <app>...     serve already-built apps, each on its own port   (warns when a
                               build predates the recipe's pin, never rebuilds)
orivon-port test <app>...      run the apps' bridge tests
orivon-port list               what exists, what is fetched, what is built
orivon-port new <app> [name]   scaffold a new port
orivon-port recon <clone>      measure somebody's app before committing to porting it
orivon-port names              write a name→port map + PAC for every app.eth
orivon-port hash <dir>         declare a prepared tree: its assets list and bundle hash   (--check to verify; also refuses a changed build that still has its published version)
orivon-port release <app>      build the app and raise its version when the build differs from the one
                               last published (apps/<app>/published.json); the same build keeps its version
orivon-port cid <dir>          the CID `ipfs add` gives a tree, with the one flag set app trees use
orivon-port verify <app>       rebuild the app at the commit its published manifest names, from an
                               empty clone, and compare its bundle hash and CID with the published ones
orivon-port doctor             check this machine can build and serve
```

`run`, `fetch`, `build`, `serve` and `test` take one app, several, or `--all` for every app
(`orivon-port run --all --rebuild`). An app already built from its pin is not rebuilt, but it is
prepared again (a copy, no toolchain) when anything in `apps/<app>/` changed since, or when its manifest
names another orivon-ports commit than the checkout is at, so a manifest edit and a merge reach the served tree;
`serve` never prepares, and says when its tree is out of date. Several apps are done one at a time, never side by side. One
that fails is reported and the rest still run; the failures are named again at the end, and the
command exits 1. `run` serves every app that built. `--port` moves a single app, so it refuses a
list.

`build` and `run` add the Orivon hint to every app: for a visitor whose browser is not Orivon, a
landing in place of an app that needs Orivon to work at all, or a small corner pill for one that
does not. Inside Orivon it shows nothing, bar a notice an app's recipe asks for.
`--no-orivon-hint` leaves it out ([`src/orivon-hint/`](src/orivon-hint/README.md)).

`fetch`, `build` and `run` take `--ref <full commit sha or tag>` for one app, to build a new upstream
version before editing the recipe's pin (`orivon-port build freetube --ref v0.25.3-beta`); the recipe
is not changed.

`npm link` puts `orivon-port` on your PATH; without it, `node src/cli.ts <command>` is the same
thing.

Orivon Share's relay ([`apps/share/relay/`](apps/share/relay/README.md)) is a service with its own
dependencies and lockfile, and so is Bitsocial Node's kubo facade
([`apps/bitsocial-node/node/`](apps/bitsocial-node/README.md)). `npm run typecheck` and `npm test`,
which check them and run their tests, install them first (`npm run relay:install`,
`npm run bitsocial-node:install`) when the checkout has none.

Orivon's Node shim, which lets Node code run inside an Orivon page, is the npm package
[`orivon-shim`](https://github.com/OrivonBrowser/orivon-shim), a devDependency of this repository.
The apps that bundle Node code load its esbuild plugin from `node_modules`, and `recon` reads its
table of Node modules from there, so building them needs no Orivon checkout. To build against a
shim that is not released, run `npm install` in a checkout of orivon-shim, then
`npm install --no-save <path to it>` here: the dependency becomes a link to that checkout until the
next `npm install` here. An orivon-mvp checkout (`../orivon-mvp`, or `ORIVON_MVP_ROOT`) is still
what runs an app, and what `recon` reads the Electron and native-package tables from.

## Where things are

```
src/          the executor: fetch, build, prepare, serve, scaffold, recon
apps/<app>/   one directory per app: a port's recipe, manifest, bridge and build wrapper,
              a Node server's recipe, manifest, esbuild config and launcher/ page,
              or a recipe, a manifest and a site/ written here
              An app kept outside this repository is found through ORIVON_PORTS_EXTRA_APPS,
              a list of directories (separated as PATH is). Each is one app, or a directory of
              apps laid out like apps/; every command then sees them beside the ones here.
out/<app>/    the cache. static/ is what was built, beside the state that says from what.
              Never committed, always reproducible from the recipe.
              Their clone is built in /tmp/orivon-ports-build/<app>/source/, the same folder for
              every checkout on the machine (ORIVON_PORTS_BUILD_DIR moves it), so the path a tool
              writes into its output is the same whichever folder the checkout sits in.
docs/         the porting guide, the recipe format, and the port candidates
```

## Porting something

1. **`orivon-port recon <path-to-their-clone>`** — before committing to an app. It answers the
   one question that separates a cheap port from an open-ended one: does the app's preload
   expose named members, or a single generic forwarder? It also lists what the app's source uses
   that Orivon lacks, excludes or limits, read from Orivon's compatibility tables: the Electron and
   native-package tables from an orivon-mvp checkout (`../orivon-mvp`, `ORIVON_MVP_ROOT` or
   `--mvp <path>`), the Node-module table from the installed `orivon-shim`.
2. **`orivon-port new <id>`** — scaffolds the recipe, the manifest, a bridge skeleton and its
   test.
3. Fill in the recipe, write the bridge, run it.

[`docs/porting-guide.md`](docs/porting-guide.md) is the method in full;
[`docs/recipe-format.md`](docs/recipe-format.md) is every field.
[`apps/freetube/`](apps/freetube/) is the worked example, and every number in the guide is
measured there.

## What never enters this repository

No third-party source, no third-party build output, no patches against either. Each port states
its pin and its licence in its own `UPSTREAM.md`, and `npm run check:no-upstream` fails the build
if anything else appears under `apps/`.

This matters beyond tidiness: the apps worth porting are often copyleft, and a repository that
distributes none of their code takes on none of their distribution obligations. A build you serve
to other people is a different question, and that one is yours —
[`apps/freetube/UPSTREAM.md`](apps/freetube/UPSTREAM.md) spells out the shape of it.

## Building somebody's app runs their code

`orivon-port build` runs the app's own install and build scripts on your machine, with your
privileges. There is no way to build an app without running its toolchain. That is why every
recipe pins a commit rather than a branch, and why [`SECURITY.md`](SECURITY.md) says so out loud
rather than leaving it implied.

## Licence

AGPL-3.0-only. See [`LICENSE`](LICENSE). An app whose folder holds a `LICENSE` of its own is under that one instead.
