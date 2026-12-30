import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

const APP = new URL('..', import.meta.url).pathname
const TOOLS = join(APP, 'tools')
const VENDOR = join(APP, 'site', 'vendor')

interface Tools {
  buildVendor: () => Promise<{ files: Map<string, Buffer>, problems: string[] }>
  problemsOf: (builds: Array<{ file: string, packages: any[] }>) => string[]
  differences: (directory: string, files: Map<string, Buffer>) => string[]
  checkVendor: () => Promise<{ problems: string[] }>
  licenceAllowed: (expression: string) => boolean
}

let tools: Tools

beforeAll(async () => {
  // The libraries the build reads sit in a folder of their own, git-ignored; a fresh checkout installs them first.
  if (!existsSync(join(TOOLS, 'node_modules', 'esbuild'))) {
    const run = spawnSync('npm', ['ci', '--prefix', TOOLS, '--ignore-scripts', '--no-audit', '--no-fund'], { stdio: 'inherit', shell: process.platform === 'win32' })
    if (run.status !== 0) throw new Error('npm ci of apps/qr-wallet/tools failed')
  }
  const build = await import(pathToFileURL(join(TOOLS, 'vendor-build.mjs')).href)
  const licences = await import(pathToFileURL(join(TOOLS, 'vendor-licences.mjs')).href)
  const vendor = await import(pathToFileURL(join(TOOLS, 'vendor.mjs')).href)
  tools = { buildVendor: build.buildVendor, problemsOf: build.problemsOf, differences: vendor.differences, checkVendor: vendor.checkVendor, licenceAllowed: licences.licenceAllowed }
}, 300_000)

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')
const sources = (): any => JSON.parse(readFileSync(join(VENDOR, 'SOURCES.json'), 'utf8'))

describe('vendor.mjs --check', () => {
  it('finds every committed file equal, byte for byte, to a rebuild', async () => {
    const result = await tools.checkVendor()
    expect(result.problems).toEqual([])
  }, 120_000)

  it('fails when a committed file differs by one byte, one is missing, or one is not built', async () => {
    const { files } = await tools.buildVendor()
    const copy = mkdtempSync(join(tmpdir(), 'qr-wallet-vendor-test-'))
    try {
      cpSync(VENDOR, copy, { recursive: true })
      expect(tools.differences(copy, files)).toEqual([])
      const bytes = readFileSync(join(copy, 'ur.js'))
      bytes[100] = bytes[100] === 0x20 ? 0x21 : 0x20
      writeFileSync(join(copy, 'ur.js'), bytes)
      rmSync(join(copy, 'qr-draw.LICENSE'))
      writeFileSync(join(copy, 'extra.js'), 'export {}\n')
      expect(tools.differences(copy, files).sort()).toEqual([
        'extra.js is committed but nothing builds it', 'qr-draw.LICENSE is not committed', 'ur.js is not what the build gives'
      ])
    } finally {
      rmSync(copy, { recursive: true, force: true })
    }
  }, 120_000)
})

describe('the gates a byte comparison would not show', () => {
  const entry = (name: string, licence: string, directory = `node_modules/${name}`): any => ({ name, version: '1.0.0', licence, directory, integrity: 'sha512-x' })

  it('finds nothing wrong in the build as committed', async () => {
    expect((await tools.buildVendor()).problems).toEqual([])
  }, 120_000)

  it('refuses a package that must never be bundled, whatever its licence says', () => {
    for (const name of ['hdkey', '@ethereumjs/util', '@ethereumjs/rlp', 'ethereum-cryptography', 'secp256k1']) {
      expect(tools.problemsOf([{ file: 'ur.js', packages: [entry(name, 'MIT')] }]).join('\n'), name).toContain('must never be bundled')
    }
  })

  it('refuses a licence that is not MIT, ISC, Apache-2.0, BSD or public domain, and a package the lockfile does not hold', () => {
    for (const licence of ['MPL-2.0', 'GPL-3.0-only', 'LGPL-2.1-or-later', 'AGPL-3.0-only', '', 'UNLICENSED']) {
      expect(tools.problemsOf([{ file: 'ur.js', packages: [entry('x', licence)] }]), licence).toHaveLength(1)
    }
    expect(tools.problemsOf([{ file: 'ur.js', packages: [{ ...entry('x', 'MIT'), integrity: null }] }])).toEqual(['x@1.0.0 is not in package-lock.json'])
  })

  it('reads an SPDX expression: every AND side must be allowed, one OR side is enough', () => {
    expect([
      'MIT', '(MIT AND BSD-3-Clause)', 'MIT OR CC0-1.0', '(MIT OR CC0-1.0)', 'MPL-2.0 OR MIT', '0BSD', 'Unlicense'
    ].map(tools.licenceAllowed)).toEqual([true, true, true, true, true, true, true])
    expect(['MIT AND MPL-2.0', 'MPL-2.0', 'GPL-3.0-or-later OR LGPL-3.0', ''].map(tools.licenceAllowed)).toEqual([false, false, false, false])
  })

  it('refuses a second copy of the base registry, of the UR codec, of Buffer, or of the curves', () => {
    for (const name of ['@keystonehq/bc-ur-registry', '@ngraveio/bc-ur', 'buffer', '@noble/curves', '@noble/hashes', '@scure/base']) {
      const two = [entry(name, 'MIT'), entry(name, 'MIT', `node_modules/other/node_modules/${name}`)]
      expect(tools.problemsOf([{ file: 'ur.js', packages: two }]).join('\n'), name).toContain('there must be one copy')
    }
  })
})

describe('what is committed in site/vendor', () => {
  it('holds each output with a licence file beside it, and SOURCES.json', () => {
    const names = readdirSync(VENDOR).sort()
    expect(names).toEqual([
      'SOURCES.json', 'bitcoin.LICENSE', 'bitcoin.js', 'eth-digest.LICENSE', 'eth-digest.js', 'qr-draw.LICENSE', 'qr-draw.js', 'qr-read.LICENSE', 'qr-read.js', 'ur.LICENSE', 'ur.js', 'zxing_reader.LICENSE', 'zxing_reader.wasm'
    ].sort())
  })

  it('records the sha256 of each output, and the package, version, licence and lockfile integrity behind it', () => {
    const record = sources()
    for (const [name, one] of Object.entries<any>(record.files)) {
      expect(sha256(readFileSync(join(VENDOR, name))), name).toBe(one.sha256)
      for (const key of one.packages) {
        expect(record.packages[key], key).toMatchObject({ licence: expect.any(String), integrity: expect.stringMatching(/^sha512-/) })
      }
    }
    expect(Object.keys(record.files).sort()).toEqual(['bitcoin.js', 'eth-digest.js', 'qr-draw.js', 'qr-read.js', 'ur.js', 'zxing_reader.wasm'])
  })

  it('pins the versions the browser runs, and the exact versions of the UR libraries', () => {
    const packages = Object.keys(sources().packages)
    for (const pinned of ['@scure/btc-signer@1.8.1', '@scure/bip32@1.7.0', '@scure/base@1.2.6', '@noble/curves@1.9.1', '@noble/hashes@1.8.0', 'qrcode-generator@2.0.4', '@ngraveio/bc-ur@1.1.13', '@keystonehq/bc-ur-registry@0.7.1', '@keystonehq/bc-ur-registry-eth@0.23.2', '@keystonehq/bc-ur-registry-btc@0.1.1', 'zxing-wasm@3.1.7']) {
      expect(packages, pinned).toContain(pinned)
    }
    expect(packages.filter((name) => /^@keystonehq\/bc-ur-registry@/.test(name))).toEqual(['@keystonehq/bc-ur-registry@0.7.1'])
    expect(packages.filter((name) => /^@ngraveio\/bc-ur@/.test(name))).toEqual(['@ngraveio/bc-ur@1.1.13'])
  })

  it('holds no MPL, GPL or LGPL code and none of the packages that bring it', () => {
    const record = sources()
    for (const [key, one] of Object.entries<any>(record.packages)) {
      expect(tools.licenceAllowed(one.licence), key).toBe(true)
      expect(key, key).not.toMatch(/^(?:hdkey|@ethereumjs\/|ethereum-cryptography|secp256k1|bs58check)/)
    }
    for (const name of readdirSync(VENDOR).filter((file) => file.endsWith('.js'))) {
      const text = readFileSync(join(VENDOR, name), 'utf8')
      expect(text, name).not.toMatch(/node_modules\/(?:hdkey|@ethereumjs)\//)
    }
  })

  it('names, in each licence file, every package that has code in its output', () => {
    const record = sources()
    for (const [name, one] of Object.entries<any>(record.files)) {
      const licence = readFileSync(join(VENDOR, name.replace(/\.(?:js|wasm)$/, '.LICENSE')), 'utf8')
      for (const key of one.packages) expect(licence, `${name}: ${String(key)}`).toContain(`==== ${String(key)}:`)
    }
  })

  it('has outputs that import no other file: everything they run is inside the file', () => {
    for (const name of readdirSync(VENDOR).filter((file) => file.endsWith('.js'))) {
      expect(readFileSync(join(VENDOR, name), 'utf8'), name).not.toMatch(/^\s*import\s[^(]*from\s*["']/m)
    }
  })

  it('has no address of a CDN in an output but the reader\'s default, which the reader\'s entry replaces before anything runs', () => {
    for (const name of readdirSync(VENDOR).filter((file) => file.endsWith('.js'))) {
      const found = readFileSync(join(VENDOR, name), 'utf8').match(/https?:\/\/(?:cdn|fastly|unpkg|esm\.sh|cdnjs)[^\s"'`)]*/gi) ?? []
      expect(found, name).toEqual(name === 'qr-read.js' ? ['https://fastly.jsdelivr.net/npm/zxing-wasm@3.1.7/dist/${n2[1]}/${e2}'] : [])
    }
  })

  it('carries the reader\'s WebAssembly file as its package ships it', async () => {
    const reader = await import(pathToFileURL(join(VENDOR, 'qr-read.js')).href)
    expect(sha256(readFileSync(join(VENDOR, 'zxing_reader.wasm')))).toBe(reader.ZXING_WASM_SHA256 ?? sources().files['zxing_reader.wasm'].sha256)
  })
})
