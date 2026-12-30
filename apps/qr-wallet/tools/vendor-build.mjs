// Builds `site/vendor/` in memory: one esbuild run over the entries, the WebAssembly reader copied as it is, and for each
// file its `.LICENSE` and a line of `SOURCES.json`. `vendor.mjs` writes the result or compares it with what is committed.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FORBIDDEN_PACKAGES, SINGLE_COPY, licenceAllowed, licenceFileFor, licenceTextOf, noticeOf, sourceUrlOf, wasmLicenceFile } from './vendor-licences.mjs'

export const TOOLS = dirname(fileURLToPath(import.meta.url))

/** One output per entry in `entries/`, each the one place a job's libraries are loaded from. */
export const ENTRIES = ['ur', 'bitcoin', 'eth-digest', 'qr-draw', 'qr-read']

/** Node modules that stand in a browser for a package the bundle does not take; each is a few lines in `shims/`. */
export const SHIMS = { assert: './shims/assert.js', bs58check: './shims/bs58check.js' }

/** The WebAssembly file `qr-read.js` loads, copied from its package without a build. */
export const WASM = { name: 'zxing_reader.wasm', from: 'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm', package: 'zxing-wasm' }

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** Declares a package free of side effects, so an output that never touches it does not load it. */
const quietPackage = (pattern) => ({
  name: 'quiet-package',
  setup (build) {
    build.onResolve({ filter: pattern }, async (args) => {
      if (args.pluginData === 'inner') return undefined
      const found = await build.resolve(args.path, { resolveDir: args.resolveDir, kind: args.kind, pluginData: 'inner' })
      return found.errors.length > 0 ? found : { ...found, sideEffects: false }
    })
  }
})

async function esbuild () {
  try {
    return await import('esbuild')
  } catch {
    throw new Error('esbuild is not installed: run `npm ci --prefix apps/qr-wallet/tools --ignore-scripts --no-audit --no-fund` from the repository root')
  }
}

/** The directory of the package an input path sits in, the innermost `node_modules/<name>`, or null for our own file. */
export function packageDirOf (input) {
  const at = input.lastIndexOf('node_modules/')
  if (at === -1) return null
  const rest = input.slice(at + 'node_modules/'.length).split('/')
  const length = rest[0].startsWith('@') ? 2 : 1
  return input.slice(0, at + 'node_modules/'.length) + rest.slice(0, length).join('/')
}

function readPackage (directory, lock) {
  const root = join(TOOLS, directory)
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const licence = typeof manifest.license === 'string' ? manifest.license : (manifest.licenses?.map((one) => one.type).join(' OR ') ?? lock.packages[directory]?.license ?? '')
  return {
    name: manifest.name,
    version: manifest.version,
    licence,
    directory,
    integrity: lock.packages[directory]?.integrity ?? null,
    source: sourceUrlOf(manifest),
    author: typeof manifest.author === 'string' ? manifest.author : (manifest.author?.name ?? null),
    text: licenceTextOf(root),
    notice: noticeOf(root, manifest)
  }
}

function describeOutput (name, bytes, packages, shims) {
  return { name, sha256: sha256(bytes), bytes: bytes.length, packages: packages.map((one) => `${one.name}@${one.version}`), shims }
}

/** The faults a build has that no byte comparison would show: a forbidden package, a licence not on the list, a second copy. */
export function problemsOf (builds) {
  const problems = []
  const directoriesOf = new Map()
  for (const one of builds) {
    for (const entry of one.packages) {
      if (FORBIDDEN_PACKAGES.some((pattern) => pattern.test(entry.name))) problems.push(`${one.file} holds ${entry.name}, which must never be bundled`)
      if (!licenceAllowed(entry.licence)) problems.push(`${one.file} holds ${entry.name}@${entry.version} under "${entry.licence}", which is not MIT, ISC, Apache-2.0, BSD or public domain`)
      if (entry.integrity === null) problems.push(`${entry.name}@${entry.version} is not in package-lock.json`)
      directoriesOf.set(entry.name, new Set([...(directoriesOf.get(entry.name) ?? []), entry.directory]))
    }
  }
  for (const name of SINGLE_COPY) {
    const directories = directoriesOf.get(name)
    if (directories !== undefined && directories.size > 1) problems.push(`${name} is bundled from ${directories.size} directories (${[...directories].join(', ')}); there must be one copy`)
  }
  return problems
}

/**
 * Everything `site/vendor/` holds: a map of file name to its bytes, the `SOURCES.json` text inside it, and the problems
 * `problemsOf` found. Nothing is written.
 */
export async function buildVendor () {
  const { build } = await esbuild()
  const lock = JSON.parse(readFileSync(join(TOOLS, 'package-lock.json'), 'utf8'))
  const result = await build({
    absWorkingDir: TOOLS,
    entryPoints: Object.fromEntries(ENTRIES.map((name) => [name, `./entries/${name}.js`])),
    outdir: 'out',
    entryNames: '[name]',
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: false,
    legalComments: 'none',
    write: false,
    metafile: true,
    logLevel: 'silent',
    inject: ['./shims/buffer.js'],
    alias: SHIMS,
    define: { global: 'globalThis' },
    plugins: [quietPackage(/^buffer\/?$/)]
  })
  const files = new Map()
  const builds = []
  const described = []
  const cache = new Map()
  const packageAt = (directory) => {
    if (!cache.has(directory)) cache.set(directory, readPackage(directory, lock))
    return cache.get(directory)
  }
  const shimFiles = new Set()
  for (const file of [...result.outputFiles].sort((a, b) => a.path.localeCompare(b.path))) {
    const name = file.path.slice(file.path.lastIndexOf('/') + 1)
    const inputs = Object.keys(result.metafile.outputs[`out/${name}`].inputs)
    const packages = [...new Set(inputs.map(packageDirOf).filter((directory) => directory !== null))].sort().map(packageAt)
    const shims = inputs.filter((input) => input.startsWith('shims/'))
    shims.forEach((shim) => shimFiles.add(shim))
    files.set(name, Buffer.from(file.contents))
    files.set(name.replace(/\.js$/, '.LICENSE'), Buffer.from(licenceFileFor(packages)))
    builds.push({ file: name, packages })
    described.push(describeOutput(name, file.contents, packages, shims))
  }
  const wasm = readFileSync(join(TOOLS, WASM.from))
  const zxing = packageAt(`node_modules/${WASM.package}`)
  files.set(WASM.name, wasm)
  files.set(WASM.name.replace(/\.wasm$/, '.LICENSE'), Buffer.from(wasmLicenceFile(zxing, readFileSync(join(TOOLS, 'licences', 'zxing-cpp.LICENSE'), 'utf8'))))
  builds.push({ file: WASM.name, packages: [zxing] })
  described.push(describeOutput(WASM.name, wasm, [zxing], []))
  const packages = {}
  for (const one of builds.flatMap((entry) => entry.packages)) packages[`${one.name}@${one.version}`] = { licence: one.licence, integrity: one.integrity, source: one.source }
  const sources = {
    note: 'Written by tools/vendor.mjs. `node tools/vendor.mjs --check` rebuilds every file named here and fails unless each is equal byte for byte.',
    esbuild: lock.packages['node_modules/esbuild'].version,
    packages: Object.fromEntries(Object.entries(packages).sort(([a], [b]) => a.localeCompare(b))),
    shims: Object.fromEntries([...shimFiles].sort().map((file) => [file, sha256(readFileSync(join(TOOLS, file)))])),
    files: Object.fromEntries(described.map(({ name, ...rest }) => [name, rest]))
  }
  files.set('SOURCES.json', Buffer.from(`${JSON.stringify(sources, null, 2)}\n`))
  return { files, problems: problemsOf(builds.map((one) => ({ file: one.file, packages: one.packages }))) }
}
