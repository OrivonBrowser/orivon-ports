// What a file under apps/ may be. Separate from check-no-upstream.ts so the
// rule can be tested without the gate running on import.
import { isSite } from '../src/recipe.ts'
import type { Recipe } from '../src/recipe.ts'

/**
 * Everything a port is allowed to be. It is an allowlist rather than a
 * heuristic because the thing being prevented -- somebody's AGPL source
 * landing in a public repository -- is not a thing to catch nine times in ten.
 */
const PORT_FILES = [
  /^apps\/[a-z0-9-]+\/recipe\.json$/,
  /^apps\/[a-z0-9-]+\/orivon\.json$/,
  // The version and content hash `orivon-port release` last recorded: ours, no code of theirs.
  /^apps\/[a-z0-9-]+\/published\.json$/,
  /^apps\/[a-z0-9-]+\/README\.md$/,
  /^apps\/[a-z0-9-]+\/UPSTREAM\.md$/,
  /^apps\/[a-z0-9-]+\/hooks\.mjs$/,
  /^apps\/[a-z0-9-]+\/[a-z0-9.-]*config\.(?:cjs|mjs|js)$/,
  /^apps\/[a-z0-9-]+\/bridge\/[a-zA-Z0-9.-]+\.(?:js|ts)$/,
  // A member declaration (src/bridge/): ours, written from the app's call
  // sites, holding no code of theirs.
  /^apps\/[a-z0-9-]+\/bridge\/members\.json$/
]

/**
 * A port whose upstream is a server has no `site/`: the page that starts the
 * server and shows what it serves is ours, and lives in `launcher/`. The same
 * reason as SITE_FILE bounds it, so a font or an image, which is somebody
 * else's work, stays out. A launcher's unit tests are ours too (`.test.ts`,
 * like a bridge's), and it is one flat directory.
 */
const LAUNCHER_FILE = /^apps\/[a-z0-9-]+\/launcher\/[a-zA-Z0-9.-]+\.(?:html|css|js|svg|test\.ts)$/

/**
 * A site's unit tests are ours too, and they sit beside the site rather than
 * in it, so the served tree and anything published from it never carry them.
 */
const SITE_TEST_FILE = /^apps\/[a-z0-9-]+\/test\/[a-zA-Z0-9.-]+\.test\.ts$/

/**
 * Inside a recipe's `site` directory, the text formats a person writes by
 * hand. A font or an image is what somebody else's work looks like when it
 * is dropped into a directory that is otherwise ours, so it stays out here
 * as it does everywhere else under apps/, apart from the exceptions below
 * that each name their files.
 */
const SITE_FILE = /\.(?:html|css|js|svg)$/

/**
 * The one image exception, and it names its app: Explore's cards show each
 * listed site's own icon, a mark that is the site's and is shown only to name
 * it. One flat directory of PNGs; apps/explore/UPSTREAM.md says where each
 * came from.
 */
const DIRECTORY_ICON = /^apps\/explore\/site\/icons\/[a-z0-9-]+\.png$/

/**
 * A port's verification helper, ours and never upstream's: Ledger Wallet's emulated device for mvp's
 * virtual HID tool (`speculos-responder.ts`, which mvp runs as the device's responder) and the command
 * that starts it (`emulated-ledger.ts`). They are TypeScript that is not a test, so the two names are
 * admitted; their unit tests are `.test.ts` files and need nothing here.
 */
const VERIFICATION_HELPER = /^apps\/ledger-wallet\/test\/(?:speculos-responder|emulated-ledger)\.ts$/

/**
 * DecentraWiki's stand-in for the few parts of a document its views are built with (`fake-dom.ts`): ours, and
 * shared by the test files that draw a view, which a test file of its own could not hold under the size limit.
 */
const TEST_SUPPORT = /^apps\/decentrawiki\/test\/fake-dom\.ts$/

/**
 * Orivon ID's fork tests start a local anvil, and its chain tests stand in for the page's `orivon` and for a
 * JSON-RPC node (`test/support/`). Test code that is not itself a test file, ours, and never served.
 */
const ID_TEST_SUPPORT = /^apps\/id\/test\/support\/[a-z0-9-]+\.ts$/

/**
 * Orivon ID's screenshot driver: draws every view of `site/` in a headless browser for a person to read, and the scenes it
 * takes from files beside it in `test/support/` so that it stays one readable file. Ours, and never served.
 */
const ID_SHOTS = /^apps\/id\/test\/(?:shoot\.mjs|support\/shoot-[a-z0-9-]+\.mjs)$/

/**
 * Bitsocial's plain-browser check: serves each built app to a headless browser with no Orivon, at a site's root and under
 * a gateway's `/ipfs/<cid>/` path, and asserts the app runs as its web version. Ours, and never served.
 */
const BITSOCIAL_PLAIN_BROWSER = /^apps\/bitsocial-node\/test\/plain-browser\.mjs$/

/**
 * Orivon ID's two fonts, Inter and JetBrains Mono: variable fonts under the SIL Open Font License, served as files of the
 * site so that the page asks no font host for them, with the licence text they are distributed with (`OFL.txt`). Exactly
 * these three names, in one flat directory, that app only: a third font file is somebody else's work and is refused.
 */
const ID_FONTS = /^apps\/id\/site\/fonts\/(?:inter-normal-100-900\.woff2|jetbrains-mono-normal-100-800\.woff2|OFL\.txt)$/

/** The sign-in protocol Orivon ID serves as a file of its own site for the sites that use it: ours, a spec and no code of anyone's. */
const ID_PROTOCOL = /^apps\/id\/site\/PROTOCOL\.md$/

/**
 * The QR Wallet signs with libraries it does not write: UR text and Bytewords, the QR signers' message types, PSBTs, curves, QR drawing and
 * reading. `tools/vendor.mjs` bundles them from exact versions pinned in `tools/package.json` and its lockfile into unminified ES modules in
 * `site/vendor/` (the `.js` files are SITE_FILE's), with the WebAssembly reader copied as it is, a licence text beside each output and
 * `SOURCES.json` naming every package and the sha256 of every output; `vendor.mjs --check` rebuilds them and fails on a byte of difference.
 * The tool is plain Node (`.mjs`), its entries and shims are the few lines of glue each bundle starts from, and the licence text of the C++
 * reader sits beside them. Exactly these names, flat, that app only. The support files, and the software Keystone's (`test/soft-keystone/`), are test code that is not itself a test file.
 * `LICENSE` is the app's own, BUSL-1.1.
 */
const QR_WALLET_VENDOR = /^apps\/qr-wallet\/site\/vendor\/(?:(?:ur|bitcoin|eth-digest|qr-draw|qr-read|zxing_reader)\.LICENSE|SOURCES\.json|zxing_reader\.wasm)$/
const QR_WALLET_TOOLS = /^apps\/qr-wallet\/tools\/(?:[a-z0-9-]+\.mjs|package\.json|package-lock\.json|(?:entries|shims)\/[a-z0-9-]+\.js|licences\/zxing-cpp\.LICENSE)$/
const QR_WALLET_TEST_SUPPORT = /^apps\/qr-wallet\/test\/(?:support|soft-keystone)\/[a-z0-9-]+\.ts$/
const QR_WALLET_LICENCE = /^apps\/qr-wallet\/LICENSE$/

/**
 * An app written here on an upstream library (`upstream.library`, TorSocks on
 * Arti) has three directories of its own beside the recipe:
 *
 * - `page/`: its page, the text formats SITE_FILE admits, nested;
 * - `daemon/`: a program it runs, written here in Rust and compiled to
 *   WebAssembly by its build, as Rust sources and Cargo files, nested (a crate
 *   may hold small crates of its own that stand in for a dependency);
 * - `build/`: its build's modules.
 *
 * All three are ours: the upstream is fetched into out/ like any port's.
 */
const PAGE_FILE = /^apps\/[a-z0-9-]+\/page\/(?:[a-z0-9-]+\/)*[a-zA-Z0-9.-]+\.(?:html|css|js|svg)$/
const DAEMON_FILE = /^apps\/[a-z0-9-]+\/daemon\/(?:[a-z0-9-]+\/)*(?:[a-z0-9_-]+\.rs|Cargo\.toml|Cargo\.lock)$/
const BUILD_MODULE = /^apps\/[a-z0-9-]+\/build\/[a-z0-9-]+\.mjs$/

/**
 * An app written here on TiddlyWiki (DecentraWiki) keeps its plugins and editions in `wiki/`, in
 * TiddlyWiki's own source formats: tiddlers as `.tid`, modules as `.js`, and the `plugin.info` and
 * `tiddlywiki.info` that describe a plugin and an edition. They are text a person writes by hand,
 * ours like `page/`; TiddlyWiki itself is fetched into out/ like any upstream.
 */
const WIKI_FILE = /^apps\/[a-z0-9-]+\/wiki\/(?:[a-z0-9-]+\/)*(?:[a-z0-9-]+\.(?:tid|js|css)|plugin\.info|tiddlywiki\.info)$/

/**
 * A small service an app runs on Orivon's own host keeps its code and its systemd units in `relay/`
 * (DecentraWiki's free pinning, Share's circuit relay), or in `copy/` when an app has a second one (Share's
 * copy on Orivon's server). It runs under plain Node on that host, so it
 * is ES modules beside the page modules it shares, and the units and install script that deploy it.
 * No build step touches it. A service with dependencies of its own (Share's relay, on js-libp2p) also
 * holds its `package.json`, the `package-lock.json` that pins them, a README, and tests that start it.
 */
const RELAY_FILE = /^apps\/[a-z0-9-]+\/(?:relay|copy)\/(?:[a-z0-9-]+\.(?:mjs|service|timer|sh)|package\.json|package-lock\.json|README\.md|test\/[a-zA-Z0-9.-]+\.test\.ts)$/

/**
 * An app written here on an upstream library whose own code runs under plain Node in the app's Worker (Bitsocial Node's
 * kubo facade) keeps it in `node/`, as ES modules in nested directories, with the `package.json` and
 * `package-lock.json` that pin its dependencies, the notes that say what it answers (`SURFACE.md`), and its tests.
 * The tests' stand-in for the node it talks to is test code that is not itself a test file. All ours; nothing of
 * the library's is copied in.
 */
const NODE_FILE = /^apps\/[a-z0-9-]+\/node\/(?:[a-z0-9-]+\/)*(?:[a-z0-9-]+\.js|package\.json|package-lock\.json|SURFACE\.md|[a-zA-Z0-9.-]+\.test\.ts)$/
const NODE_TEST_SUPPORT = /^apps\/[a-z0-9-]+\/node\/test\/support\/[a-z0-9-]+\.ts$/
/** A package of ours kept in `node/` (`node/orivon-<name>/`, a challenge the Worker bundles) carries its own licence notice, which is plain text of ours with no extension. */
const NODE_PACKAGE_LICENCE = /^apps\/[a-z0-9-]+\/node\/orivon-[a-z0-9-]+\/LICENSE$/

/**
 * NymVPN, an app written here on Nym's libraries and under GPL-3.0-only as a whole (`LICENSE`): the contract between its program and
 * its page, the plan and the referral code the payment page opens with, the changes its build makes to five crates (patches, whose context lines are those
 * crates'), two answers of Nym's public directory its tests read, and test code that is not itself a test file. Each is named.
 */
const NYMVPN_FILE = /^apps\/nymvpn\/(?:LICENSE|PROTOCOL\.md|plan\.json|referral\.json|build\/patches\/(?:nym|(?:boringtun|hyper-util|smoltcp|tokio-smoltcp)-[0-9.]+)\.patch|daemon\/\.gitignore|daemon\/link\/tests\/data\/(?:described|dvpn)\.json|test\/(?:harness|nym-page|page)\.ts|test\/(?:fake-program|live|node-launch|node-net|plan\.live|shim-host)\.mjs)$/

/**
 * Each site's own folder as a repository path, the `sites` of `isAllowedAppFile`. It is the
 * `site` field whether or not the recipe has a `build`: with one, the folder is the source
 * and stays admitted, and what the build writes is a folder no rule here admits.
 */
export function declaredSites (recipes: readonly Recipe[]): string[] {
  return recipes.filter(isSite).map((recipe) => `apps/${recipe.id}/${recipe.site}`)
}

/** `sites` holds each site directory as a repository path, e.g. `apps/x/site`. */
export function isAllowedAppFile (path: string, sites: readonly string[]): boolean {
  if (PORT_FILES.some((pattern) => pattern.test(path)) || LAUNCHER_FILE.test(path) || SITE_TEST_FILE.test(path)) return true
  if (DIRECTORY_ICON.test(path) || VERIFICATION_HELPER.test(path) || TEST_SUPPORT.test(path) || ID_TEST_SUPPORT.test(path) || ID_PROTOCOL.test(path) || ID_SHOTS.test(path) || ID_FONTS.test(path) || BITSOCIAL_PLAIN_BROWSER.test(path)) return true
  if (QR_WALLET_VENDOR.test(path) || QR_WALLET_TOOLS.test(path) || QR_WALLET_TEST_SUPPORT.test(path) || QR_WALLET_LICENCE.test(path)) return true
  if (PAGE_FILE.test(path) || DAEMON_FILE.test(path) || BUILD_MODULE.test(path) || WIKI_FILE.test(path) || RELAY_FILE.test(path) || NODE_FILE.test(path) || NODE_TEST_SUPPORT.test(path) || NODE_PACKAGE_LICENCE.test(path) || NYMVPN_FILE.test(path)) return true
  return SITE_FILE.test(path) && sites.some((site) => path.startsWith(`${site.replace(/\/+$/, '')}/`))
}
