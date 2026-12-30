import { describe, expect, it } from 'vitest'
import { parseRecipe } from '../src/recipe.ts'
import type { Recipe } from '../src/recipe.ts'
import { declaredSites, isAllowedAppFile } from './app-files.ts'

describe('isAllowedAppFile', () => {
  it('allows the files a port consists of', () => {
    for (const path of ['apps/x/recipe.json', 'apps/x/orivon.json', 'apps/x/published.json', 'apps/x/bridge/x.js', 'apps/x/bridge/members.json', 'apps/x/webpack.orivon.config.cjs']) {
      expect(isAllowedAppFile(path, [])).toBe(true)
    }
  })

  it('refuses anything else in a port', () => {
    for (const path of ['apps/x/src/main.js', 'apps/x/dist/index.html', 'apps/x/patch.diff']) {
      expect(isAllowedAppFile(path, [])).toBe(false)
    }
  })

  it('allows Orivon ID\'s test support, flat and in that app only', () => {
    expect(isAllowedAppFile('apps/id/test/support/anvil.ts', [])).toBe(true)
    expect(isAllowedAppFile('apps/id/test/support/nested/anvil.ts', [])).toBe(false)
    expect(isAllowedAppFile('apps/x/test/support/anvil.ts', [])).toBe(false)
  })

  it('allows Orivon ID\'s protocol page, in its site and in that app only', () => {
    expect(isAllowedAppFile('apps/id/site/PROTOCOL.md', [])).toBe(true)
    expect(isAllowedAppFile('apps/id/test/shoot.mjs', [])).toBe(true)
    expect(isAllowedAppFile('apps/id/test/support/shoot-known-scenes.mjs', [])).toBe(true)
    expect(isAllowedAppFile('apps/id/test/support/shoot-connect-scenes.mjs', [])).toBe(true)
    expect(isAllowedAppFile('apps/id/test/support/known-scenes.mjs', [])).toBe(false)
    expect(isAllowedAppFile('apps/id/site/shoot.mjs', [])).toBe(false)
    expect(isAllowedAppFile('apps/id/PROTOCOL.md', [])).toBe(false)
    expect(isAllowedAppFile('apps/id/site/OTHER.md', [])).toBe(false)
    expect(isAllowedAppFile('apps/x/site/PROTOCOL.md', [])).toBe(false)
  })

  it('allows the QR Wallet\'s vendored libraries, their licence texts and the tool that builds them, by name, in that app only', () => {
    for (const path of [
      'apps/qr-wallet/site/vendor/ur.js', 'apps/qr-wallet/site/vendor/ur.LICENSE', 'apps/qr-wallet/site/vendor/zxing_reader.LICENSE', 'apps/qr-wallet/site/vendor/zxing_reader.wasm',
      'apps/qr-wallet/site/vendor/SOURCES.json', 'apps/qr-wallet/tools/vendor.mjs', 'apps/qr-wallet/tools/vendor-build.mjs', 'apps/qr-wallet/tools/package.json',
      'apps/qr-wallet/tools/package-lock.json', 'apps/qr-wallet/tools/entries/ur.js', 'apps/qr-wallet/tools/shims/bs58check.js', 'apps/qr-wallet/tools/licences/zxing-cpp.LICENSE',
      'apps/qr-wallet/test/support/browser.ts', 'apps/qr-wallet/LICENSE'
    ]) {
      expect(isAllowedAppFile(path, ['apps/qr-wallet/site']), path).toBe(true)
    }
    for (const path of [
      'apps/qr-wallet/site/vendor/other.wasm', 'apps/qr-wallet/site/vendor/other.LICENSE', 'apps/qr-wallet/site/vendor/nested/SOURCES.json', 'apps/qr-wallet/site/SOURCES.json',
      'apps/qr-wallet/site/zxing_reader.wasm', 'apps/qr-wallet/tools/other.json', 'apps/qr-wallet/tools/nested/vendor.mjs', 'apps/qr-wallet/tools/entries/nested/ur.js',
      'apps/qr-wallet/tools/entries/ur.ts', 'apps/qr-wallet/tools/licences/other.LICENSE', 'apps/qr-wallet/tools/node_modules/x/index.js', 'apps/qr-wallet/test/support/nested/browser.ts',
      'apps/x/site/vendor/SOURCES.json', 'apps/x/site/vendor/zxing_reader.wasm', 'apps/x/tools/vendor.mjs', 'apps/x/tools/package.json', 'apps/x/test/support/browser.ts'
    ]) {
      expect(isAllowedAppFile(path, []), path).toBe(false)
    }
  })

  it('allows Orivon ID\'s fonts and their licence, flat, in that app\'s site only', () => {
    expect(isAllowedAppFile('apps/id/site/fonts/inter-normal-100-900.woff2', [])).toBe(true)
    expect(isAllowedAppFile('apps/id/site/fonts/jetbrains-mono-normal-100-800.woff2', [])).toBe(true)
    expect(isAllowedAppFile('apps/id/site/fonts/OFL.txt', [])).toBe(true)
    for (const path of [
      'apps/id/site/fonts/nested/inter-normal-100-900.woff2', 'apps/id/site/fonts/inter.ttf', 'apps/id/site/inter-normal-100-900.woff2', 'apps/id/site/fonts/other.txt',
      'apps/id/site/fonts/third-party.woff2', 'apps/id/site/fonts/inter-normal-100-900.woff2.bak',
      'apps/x/site/fonts/inter-normal-100-900.woff2', 'apps/x/site/fonts/OFL.txt'
    ]) {
      expect(isAllowedAppFile(path, ['apps/id/site', 'apps/x/site']), path).toBe(false)
    }
  })

  it('allows hand-written text files inside a declared site, nested or not', () => {
    for (const path of ['apps/x/site/index.html', 'apps/x/site/app.css', 'apps/x/site/js/app.js', 'apps/x/site/logo.svg']) {
      expect(isAllowedAppFile(path, ['apps/x/site'])).toBe(true)
    }
  })

  it('allows the page, daemon and build of an app written here on a library', () => {
    for (const path of [
      'apps/x/page/index.html', 'apps/x/page/src/ui/mount.js', 'apps/x/page/assets/logo.svg',
      'apps/x/daemon/Cargo.toml', 'apps/x/daemon/Cargo.lock', 'apps/x/daemon/src/main.rs', 'apps/x/daemon/stand-in/src/lib.rs',
      'apps/x/build/build.mjs',
      'apps/x/relay/relay.mjs', 'apps/x/relay/x-relay.service', 'apps/x/relay/x-expire.timer', 'apps/x/relay/install.sh',
      'apps/x/relay/package.json', 'apps/x/relay/package-lock.json', 'apps/x/relay/README.md', 'apps/x/relay/test/relay.test.ts',
      'apps/x/copy/copy.mjs', 'apps/x/copy/x-copy.service', 'apps/x/copy/x-copy-expire.timer', 'apps/x/copy/install.sh', 'apps/x/copy/README.md', 'apps/x/copy/test/service.test.ts'
    ]) {
      expect(isAllowedAppFile(path, [])).toBe(true)
    }
  })

  it('keeps binaries and build output out of those directories', () => {
    for (const path of [
      'apps/x/page/font.woff2', 'apps/x/page/assets/shot.png', 'apps/x/page/app.wasm',
      'apps/x/daemon/target/release/x.wasm', 'apps/x/daemon/src/main.o', 'apps/x/daemon/vendor/lib.c',
      'apps/x/build/sub/build.mjs', 'apps/x/build/tool.exe',
      'apps/x/relay/sub/relay.mjs', 'apps/x/relay/relay.js', 'apps/x/relay/secrets.env',
      'apps/x/relay/node_modules/p/index.js', 'apps/x/relay/test/helper.ts', 'apps/x/relay/test/sub/a.test.ts', 'apps/x/relay/peer-key.pb',
      'apps/x/copy/sub/copy.mjs', 'apps/x/copy/secrets.env', 'apps/x/copy/test/helper.ts', 'apps/x/copy/pins.jsonl'
    ]) {
      expect(isAllowedAppFile(path, [])).toBe(false)
    }
  })

  it('allows the node directory of an app that runs its library\'s own code, and no binary or installed package in it', () => {
    for (const path of [
      'apps/x/node/package.json', 'apps/x/node/package-lock.json', 'apps/x/node/kubo/SURFACE.md', 'apps/x/node/kubo/index.js',
      'apps/x/node/kubo/mfs/dag.js', 'apps/x/node/test/facade.test.ts', 'apps/x/node/test/support/mock-node.ts'
    ]) {
      expect(isAllowedAppFile(path, [])).toBe(true)
    }
    for (const path of [
      'apps/x/node/node_modules/p/index.js', 'apps/x/node/kubo/blob.wasm', 'apps/x/node/kubo/secrets.env',
      'apps/x/node/kubo/Mixed.js', 'apps/x/node/test/helper.ts', 'apps/x/node/test/support/Mock.ts'
    ]) {
      expect(isAllowedAppFile(path, [])).toBe(false)
    }
  })

  it('allows the licence notice of a package of ours in node/, and no other file of that name', () => {
    expect(isAllowedAppFile('apps/x/node/orivon-id-challenge/LICENSE', [])).toBe(true)
    for (const path of ['apps/x/node/LICENSE', 'apps/x/node/kubo/LICENSE', 'apps/x/node/theirs-challenge/LICENSE', 'apps/x/node/orivon-id-challenge/LICENSE.txt', 'apps/x/node/orivon-id-challenge/sub/LICENSE']) {
      expect(isAllowedAppFile(path, [])).toBe(false)
    }
  })

  // A font or an image under a site is somebody else's work in a directory
  // that is otherwise ours -- the one shape the site allowance must not open.
  it('refuses binary assets even inside a declared site', () => {
    for (const path of ['apps/x/site/font.woff2', 'apps/x/site/shot.png', 'apps/x/site/app.wasm']) {
      expect(isAllowedAppFile(path, ['apps/x/site'])).toBe(false)
    }
  })

  // Explore's site icons are the single image allowance: that app, that
  // directory, flat, PNG only.
  it('allows a PNG icon in Explore\'s icons directory and nowhere else', () => {
    expect(isAllowedAppFile('apps/explore/site/icons/aave.png', ['apps/explore/site'])).toBe(true)
    for (const path of ['apps/x/site/icons/aave.png', 'apps/explore/site/aave.png', 'apps/explore/site/icons/sub/aave.png', 'apps/explore/site/icons/aave.webp', 'apps/explore/icons/aave.png']) {
      expect(isAllowedAppFile(path, ['apps/explore/site', 'apps/x/site'])).toBe(false)
    }
  })

  // The site is matched as a directory, so neither a sibling that shares its
  // prefix nor another app's directory rides on the declaration.
  it('allows a site only for the app and directory that declare it', () => {
    expect(isAllowedAppFile('apps/x/site-old/index.html', ['apps/x/site'])).toBe(false)
    expect(isAllowedAppFile('apps/y/site/index.html', ['apps/x/site'])).toBe(false)
    expect(isAllowedAppFile('apps/x/index.html', ['apps/x/site'])).toBe(false)
  })

  it('treats a trailing slash on the declared directory the same', () => {
    expect(isAllowedAppFile('apps/x/site/index.html', ['apps/x/site/'])).toBe(true)
  })

  // A port whose upstream is a Node server has no site/: the page that starts
  // the server is ours, and lives beside the recipe.
  it('allows a port\'s launcher files, and their unit tests, and nothing else in it', () => {
    for (const path of ['apps/x/launcher/index.html', 'apps/x/launcher/launcher.css', 'apps/x/launcher/launcher.js', 'apps/x/launcher/plan.js', 'apps/x/launcher/plan.test.ts', 'apps/x/launcher/logo.svg']) {
      expect(isAllowedAppFile(path, [])).toBe(true)
    }
    for (const path of ['apps/x/launcher/x.png', 'apps/x/launcher/font.woff2', 'apps/x/launcher/app.wasm', 'apps/x/launcher/sub/plan.js', 'apps/x/launcher/plan.ts', 'apps/x/launcher.js', 'apps/x/launchers/plan.js']) {
      expect(isAllowedAppFile(path, [])).toBe(false)
    }
  })

  it('allows the two verification helpers by name, and no other file in a test/ directory', () => {
    for (const path of ['apps/ledger-wallet/test/speculos-responder.ts', 'apps/ledger-wallet/test/emulated-ledger.ts']) {
      expect(isAllowedAppFile(path, []), path).toBe(true)
    }
    for (const path of [
      'apps/ledger-wallet/test/other.ts', 'apps/ledger-wallet/test/speculos-responder.js', 'apps/x/test/speculos-responder.ts',
      'apps/ledger-wallet/test/sub/speculos-responder.ts', 'apps/ledger-wallet/test/emulated-ledger.js', 'apps/x/test/emulated-ledger.ts',
      'apps/ledger-wallet/test/emulated-ledger.ts.bak', 'apps/ledger-wallet/test/sub/emulated-ledger.ts'
    ]) {
      expect(isAllowedAppFile(path, []), path).toBe(false)
    }
  })

  it('allows DecentraWiki\'s fake document by name, and no other file called that', () => {
    expect(isAllowedAppFile('apps/decentrawiki/test/fake-dom.ts', [])).toBe(true)
    for (const path of ['apps/x/test/fake-dom.ts', 'apps/decentrawiki/test/fake-dom.js', 'apps/decentrawiki/test/sub/fake-dom.ts', 'apps/decentrawiki/test/fake-dom.ts.bak']) {
      expect(isAllowedAppFile(path, []), path).toBe(false)
    }
  })

  // A site's unit tests sit in test/, beside site/, so they are never served.
  it('allows a site\'s unit tests in test/, and nothing else there', () => {
    expect(isAllowedAppFile('apps/x/test/catalog.test.ts', ['apps/x/site'])).toBe(true)
    for (const path of ['apps/x/test/catalog.js', 'apps/x/test/helper.ts', 'apps/x/test/sub/catalog.test.ts', 'apps/x/tests/catalog.test.ts', 'apps/x/test/data.json']) {
      expect(isAllowedAppFile(path, ['apps/x/site'])).toBe(false)
    }
  })

  it('admits the files of NymVPN by their names, and no others beside them', () => {
    for (const path of ['LICENSE', 'PROTOCOL.md', 'plan.json', 'referral.json', 'build/patches/nym.patch', 'build/patches/smoltcp-0.14.0.patch', 'daemon/link/tests/data/dvpn.json', 'test/harness.ts', 'test/nym-page.ts', 'test/plan.live.mjs']) {
      expect(isAllowedAppFile(`apps/nymvpn/${path}`, []), path).toBe(true)
      expect(isAllowedAppFile(`apps/x/${path}`, []), path).toBe(false)
    }
    for (const path of ['NOTICE', 'keys.json', 'build/patches/other-1.0.0.patch', 'daemon/link/tests/data/more.json', 'test/other.mjs']) {
      expect(isAllowedAppFile(`apps/nymvpn/${path}`, []), path).toBe(false)
    }
  })
})

describe('a site with a build', () => {
  const recipe = (extra: Record<string, unknown>): Recipe => parseRecipe({ id: 'x', name: 'X', port: 8890, manifest: 'orivon.json', ...extra }, 'recipe.json')
  const BUILT = recipe({ site: 'src', build: { command: 'node build/vite.mjs', output: 'dist' } })

  it('declares its source folder as the site, as a site with no build does', () => {
    expect(declaredSites([BUILT, recipe({ site: 'site' })])).toEqual(['apps/x/src', 'apps/x/site'])
  })

  it('admits the hand-written files of the source and its build config, and never the build\'s output', () => {
    const sites = declaredSites([BUILT])
    for (const path of ['apps/x/src/index.html', 'apps/x/src/js/main.js', 'apps/x/src/js/lib/a.js', 'apps/x/src/style.css', 'apps/x/vite.config.mjs', 'apps/x/build/vite.mjs']) {
      expect(isAllowedAppFile(path, sites), path).toBe(true)
    }
    for (const path of ['apps/x/dist/index.html', 'apps/x/dist/assets/index-abc.js', 'apps/x/dist/assets/index-abc.css', 'apps/x/src/logo.png', 'apps/x/src/main.ts']) {
      expect(isAllowedAppFile(path, sites), path).toBe(false)
    }
  })
})
