# Upstream: The Lounge

| | |
|---|---|
| Source | `https://github.com/thelounge/thelounge` |
| Pinned commit | `14590bfda615b3f3ee0ee8301a404d79a8076743` (v4.5.2) |
| Licence | MIT |

## What crosses into this repository

**Nothing of The Lounge's.** The clone lives in `the-lounge/source/` in the build folder and everything built from
it in `out/the-lounge/static/`, neither tracked and both reproducible from
[`recipe.json`](recipe.json). `npm run check:no-upstream` fails the build if either is ever
tracked.

What is ours, and written from scratch:

- [`recipe.json`](recipe.json) and [`orivon.json`](orivon.json).
- [`esbuild.orivon.config.mjs`](esbuild.orivon.config.mjs), which bundles the clone's own
  TypeScript sources at build time, and [`bridge/`](bridge/), which holds the build's decisions as
  pure functions (`bundle-plan.js`, with its tests), the server bundle's entry (`server-entry.js`),
  and the modules that refuse a dependency by name (`refusal.js`, `refused-dev-server.js`,
  `refused-undici.js`, with a test). None holds a line of upstream's code.
- [`launcher/`](launcher/), the page that starts the server and shows what it serves. It is
  written here and is not derived from upstream's client, which is served as upstream built it.
  It is a shape of file `scripts/app-files.ts` admits only under `apps/<id>/launcher/`: hand-written
  `.html`, `.css`, `.js` and `.svg`, plus its unit tests. A port with no `site/` has no other place
  for a page of its own, and a font or an image stays refused there as it does everywhere else
  under `apps/`.

## What we never do

- **Edit The Lounge's source.** The clone on disk is never edited. The server that runs is the one
  upstream ships, bundled as it is: the port changes where each module believes it lives
  (`__dirname`) and which module a builtin or a named dependency resolves to. The text esbuild reads
  differs from upstream's in three one-line rewrites (`SOURCE_REWRITES` in `bridge/bundle-plan.js`):
  an extension on each of the two computed imports, and the static `"../server"` in place of the
  variable `require` in `server/command-line/start.ts`. The build throws when any of the three no
  longer matches.
- **Fork its build.** Upstream's own `yarn build` runs first, unmodified; the port's step runs after
  it and reads the result.

## Redistribution

This repository distributes none of The Lounge. The tree a build produces does: the client upstream
built, and the server bundled from its sources together with its npm dependencies (MIT, ISC, BSD,
Apache-2.0 and similar), the Node shim from the package `@orivon/shim` (MIT) and SQLite's
WebAssembly build, `sqlite3.wasm` (from `@sqlite.org/sqlite-wasm`, Apache-2.0). The dependencies'
legal comments are extracted to `server.mjs.LEGAL.txt` beside the bundle, and upstream's `LICENSE`
is copied into the served tree. A build served to other people carries each part under its own
licence, with upstream's MIT notice travelling with its part.
