import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bundlePage } from '../build/bundle.mjs'
import { bundledPackages } from '../build/licences.mjs'
import { applyPatch, checkPin, CRATES, crateUrl, layoutCrates, layoutDaemon, layoutNym, patchFileOf, PATCHES } from '../build/crates.mjs'

const APP = fileURLToPath(new URL('..', import.meta.url))
const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const json = (name: string) => JSON.parse(readFileSync(join(APP, name), 'utf8'))

let temp: string
beforeAll(async () => { temp = await mkdtemp(join(tmpdir(), 'nymvpn-build-test-')) })
afterAll(async () => { await rm(temp, { recursive: true, force: true }) })

const PATCH = '--- x/a.txt\n+++ x/a.txt\n@@ -1 +1 @@\n-old\n+new\n'

async function tree (name: string, content = 'old\n') {
  const dir = join(temp, name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'a.txt'), content)
  await writeFile(join(temp, `${name}.patch`), PATCH)
  return { dir, patch: join(temp, `${name}.patch`) }
}

describe('the sources', () => {
  it('patches a plain tree, even one inside a repository', async () => {
    const outer = join(temp, 'repository')
    await mkdir(outer)
    execFileSync('git', ['init', '-q'], { cwd: outer })
    const { dir, patch } = await tree('repository/inner')
    applyPatch(dir, patch)
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('new\n')
  })

  it('fails when the pinned source moved the line', async () => {
    const { dir, patch } = await tree('moved', 'other\n')
    expect(() => applyPatch(dir, patch)).toThrow(/git apply failed/)
  })

  it('holds the clone to the pin, and takes its committed files only', async () => {
    const clone = join(temp, 'clone')
    await mkdir(clone)
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: clone, encoding: 'utf8' })
    git('init', '-q')
    await writeFile(join(clone, 'committed'), 'x')
    git('add', 'committed')
    git('commit', '-q', '-m', 'one')
    const head = git('rev-parse', 'HEAD').trim()
    checkPin(clone, head)
    expect(() => checkPin(clone, '0'.repeat(40))).toThrow(/not the pinned/)
    // The real patch does not fit this tree: the layout stops by name, after writing only what was committed.
    await writeFile(join(clone, 'untracked'), 'y')
    await expect(layoutNym(clone, join(temp, 'root'))).rejects.toThrow(/git apply failed/)
    expect(existsSync(join(temp, 'root', 'src', 'nym', 'committed'))).toBe(true)
    expect(existsSync(join(temp, 'root', 'src', 'nym', 'untracked'))).toBe(false)
  })

  it('fetches each crate with its checksum and puts it where the program names it', async () => {
    const asked: Array<[string, string]> = []
    const root = join(temp, 'crates')
    await mkdir(root)
    const crate = { name: 'demo', version: '1.0.0', sha256: 'f'.repeat(64) }
    await writeFile(join(PATCHES, 'demo-1.0.0.patch'), PATCH)
    try {
      await layoutCrates(root, {
        crates: [crate],
        fetch: async (url: string, sha256: string, dir: string) => {
          asked.push([url, sha256])
          await mkdir(join(dir, 'demo-1.0.0'))
          await writeFile(join(dir, 'demo-1.0.0', 'a.txt'), 'old\n')
        }
      })
    } finally {
      await rm(join(PATCHES, 'demo-1.0.0.patch'))
    }
    expect(asked).toEqual([['https://static.crates.io/crates/demo/demo-1.0.0.crate', 'f'.repeat(64)]])
    expect(await readFile(join(root, 'demo', 'a.txt'), 'utf8')).toBe('new\n')
  })

  it('has a patch and a checksum for every crate the program replaces', () => {
    const workspace = readFileSync(join(APP, 'daemon', 'Cargo.toml'), 'utf8')
    for (const crate of CRATES) {
      expect(existsSync(patchFileOf(crate))).toBe(true)
      expect(crate.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(workspace).toContain(`${crate.name} = { path = "../${crate.name}" }`)
      expect(crateUrl(crate)).toContain(`${crate.name}-${crate.version}.crate`)
    }
    expect(existsSync(join(PATCHES, 'nym.patch'))).toBe(true)
  })

  it('copies the program without a person\'s own target folder', async () => {
    const daemon = join(temp, 'daemon')
    await mkdir(join(daemon, 'target'), { recursive: true })
    await writeFile(join(daemon, 'Cargo.toml'), '')
    await writeFile(join(daemon, 'target', 'big'), '')
    const copy = await layoutDaemon(daemon, join(temp, 'layout'))
    expect(existsSync(join(copy, 'Cargo.toml'))).toBe(true)
    expect(existsSync(join(copy, 'target'))).toBe(false)
  })
})

describe('the served tree', () => {
  it('bundles the three scripts and copies the pages the manifest names', async () => {
    // Inside the repository, as jco's output is inside the clone: the bundle names no other place.
    await mkdir(join(ROOT, 'out'), { recursive: true })
    const programDir = await mkdtemp(join(ROOT, 'out', 'nymvpn-test-'))
    await writeFile(join(programDir, 'nymvpnd.js'), 'export async function instantiate () {}\n')
    const out = join(temp, 'dist')
    const inputs = await bundlePage({ appDir: APP, outDir: out, toolsDir: ROOT, programDir })
    // The shim's notice goes into THIRD_PARTY_LICENSES.txt from these.
    expect((await bundledPackages(inputs)).map((found) => found.name)).toContain('orivon-shim')
    const manifest = json('orivon.json')
    const [tunnel] = manifest.integrations
    for (const file of [manifest.entry, manifest.package.gui, tunnel.entry, tunnel.icon, 'host.js', 'gui.js', 'site.js', 'styles.css', 'LICENSE.txt']) {
      expect(existsSync(join(out, file)), file).toBe(true)
    }
    expect(readFileSync(join(out, 'LICENSE.txt'), 'utf8')).toMatch(/^\s*GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/)
    for (const page of ['index.html', 'gui.html']) expect(readFileSync(join(out, page), 'utf8'), page).toContain('github.com/OrivonBrowser/orivon-ports')
    // The hidden page as bundled: the opener is there as soon as the script has run, and a program that cannot start refuses a stream.
    let opener: ((target: unknown) => Promise<unknown>) | undefined
    runInNewContext(await readFile(join(out, 'host.js'), 'utf8'), {
      window: { orivonIntegration: { net: {}, secrets: { available: async () => false }, provideTunnel: (open: typeof opener) => { opener = open } } },
      indexedDB: { open: () => { throw new Error('none') } },
      location: { href: 'https://x.invalid/host.html' },
      BroadcastChannel: class { addEventListener () {} postMessage () {} },
      console: { log () {}, warn () {}, error () {} },
      TextEncoder, TextDecoder, ReadableStream, WritableStream, TransformStream, AbortController, AbortSignal, URL, setTimeout, clearTimeout, queueMicrotask, crypto, performance, MessageChannel, WebAssembly: (globalThis as { WebAssembly?: unknown }).WebAssembly
    })
    await expect(opener!({ host: 'a', port: 1, isolation: 'i' })).rejects.toMatchObject({ code: 'unreachable' })
    await rm(programDir, { recursive: true, force: true })
  }, 60_000)
})

describe('the manifest', () => {
  const manifest = json('orivon.json')
  const [tunnel] = manifest.integrations

  it('declares one tunnel that draws the settings page', () => {
    expect(manifest.integrations).toHaveLength(1)
    expect(tunnel).toMatchObject({ type: 'tunnel', kinds: ['tcp'], hosting: 'page' })
    expect(manifest.package.guiHost).toBe(tunnel.id)
    expect(manifest.capabilities).toEqual({})
  })

  it('grants HTTPS to exactly the hosts the page will ask', () => {
    const program = readFileSync(join(APP, 'page', 'src', 'program.js'), 'utf8')
    const allowed = /ALLOWED_HOSTS = new Set\(\[([^\]]+)\]/.exec(program)![1]!.match(/'[^']+'/g)!.map((host) => `${host.slice(1, -1)}:443`)
    // nym.com is not asked by the program: the grant is what lets the settings page's links open it in a tab.
    expect(tunnel.capabilities.net.https.connect).toEqual([...allowed, 'nym.com:443'])
  })

  it('agrees with the recipe', () => {
    const recipe = json('recipe.json')
    expect(manifest.domain).toBe(recipe.eth)
    expect(recipe.upstream.ref).toHaveLength(40)
    expect(readFileSync(join(APP, 'build', 'build.mjs'), 'utf8')).toContain('recipe.upstream.ref')
  })
})
