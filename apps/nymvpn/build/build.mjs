// NymVPN's build, run by `orivon-port build nymvpn` inside the clone of Nym's repository (the recipe's pin). It writes the
// served tree to ./orivon-dist:
//
//   index.html, gui.html, host.html, styles.css, assets/   the pages (../page/), copied
//   host.js, gui.js, site.js                               their code, bundled
//   THIRD_PARTY_LICENSES.txt                               the licence texts of what is compiled and bundled in
//   bin/nymvpnd.p2/                                        the program (../daemon/), built for wasm32-wasip2 and
//                                                          transpiled for Orivon's WASI 0.2 host
//
// The program is built in one directory per machine, RUST_ROOT, which holds its source copy, the patched sources, Cargo's
// home and target and the WASI SDK, so the build is the same bytes from any checkout. It needs Rust from rustup.

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { shimRoot } from '../../../src/build/esbuild-kit.mjs'
import { ensureNodeTools, ensureRustTarget, ensureWasiSdk, findRust, RUST_TARGET, wasiBuildEnv } from '../../torsocks/build/toolchain.mjs'
import { transpileComponent } from '../../torsocks/build/transpile.mjs'
import { bundlePage } from './bundle.mjs'
import { checkPin, layoutCrates, layoutDaemon, layoutNym } from './crates.mjs'
import { bundledPackages, compiledCrates, standardLicences, thirdPartyText } from './licences.mjs'

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PROGRAM = 'nymvpnd'
/** The same directory on every machine of a platform, as TorSocks' build is, and for the same reason. */
const RUST_ROOT = process.platform === 'win32' ? join(process.env.SystemDrive ?? 'C:', '\\', 'orivon-nymvpn-build') : '/tmp/orivon-nymvpn-build'
const STAND_IN = '/nymvpn'

/** Holds RUST_ROOT for this build; another build running there at the same time is refused by name. */
async function lockRustRoot () {
  const lock = join(RUST_ROOT, 'build.lock')
  const holder = existsSync(lock) ? Number(readFileSync(lock, 'utf8')) : NaN
  if (Number.isInteger(holder) && holder !== process.pid) {
    let alive = false
    try { process.kill(holder, 0); alive = true } catch {}
    if (alive) throw new Error(`another NymVPN build (process ${String(holder)}) is using ${RUST_ROOT}; wait for it to finish`)
  }
  await writeFile(lock, String(process.pid))
  return async () => { await rm(lock, { force: true }) }
}

async function buildProgram (rust, wasiSdk, clone, work) {
  await layoutNym(clone, RUST_ROOT)
  await layoutCrates(RUST_ROOT)
  const daemon = await layoutDaemon(join(APP_DIR, 'daemon'), RUST_ROOT)
  if (!existsSync(join(daemon, 'Cargo.lock'))) throw new Error('apps/nymvpn/daemon/Cargo.lock is missing: the build takes every crate at the version and checksum it names')
  const env = {
    ...wasiBuildEnv(wasiSdk, [[RUST_ROOT, STAND_IN]]),
    CARGO_HOME: join(RUST_ROOT, 'cargo-home'),
    CARGO_TARGET_DIR: join(RUST_ROOT, 'target'),
    // The rustc found above: cargo would otherwise take the first on PATH, which may be a system one without the target.
    RUSTC: rust.rustc
  }
  const args = ['build', '--release', '--locked', '--target', RUST_TARGET, '-p', PROGRAM]
  console.log(`cargo ${args.join(' ')}`)
  if (spawnSync(rust.cargo, args, { cwd: daemon, env, stdio: 'inherit' }).status !== 0) throw new Error('cargo build failed')
  const built = join(work, `${PROGRAM}.wasm`)
  await cp(join(RUST_ROOT, 'target', RUST_TARGET, 'release', `${PROGRAM}.wasm`), built)
  const read = (args) => {
    const result = spawnSync(rust.cargo, args, { cwd: daemon, env, encoding: 'utf8', maxBuffer: 1 << 28 })
    if (result.status !== 0) throw new Error(`cargo ${args[0]} failed: ${result.stderr || result.error?.message}`)
    return result.stdout
  }
  const metadata = JSON.parse(read(['metadata', '--locked', '--format-version', '1', '--filter-platform', RUST_TARGET]))
  const tree = read(['tree', '--locked', '-p', PROGRAM, '--target', RUST_TARGET, '-e', 'normal,no-proc-macro', '--prefix', 'none', '-f', '{p}'])
  return { component: built, crates: compiledCrates(metadata, tree) }
}

/** What is linked in from the toolchain, which Cargo does not list. */
function toolchainParts (rust, wasiSdk) {
  const sysroot = spawnSync(rust.rustc, ['--print', 'sysroot'], { encoding: 'utf8' }).stdout.trim()
  return [
    { name: 'rust-std', version: rust.version, licence: 'MIT OR Apache-2.0', authors: ['The Rust Project contributors'], dir: join(sysroot, 'share', 'doc', 'rust') },
    { name: 'wasi-libc', version: basename(wasiSdk), licence: 'Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT', authors: ['the wasi-libc authors'] }
  ]
}

async function main () {
  const clone = process.cwd()
  const work = resolve(clone, '..')
  const out = join(clone, 'orivon-dist')
  const recipe = JSON.parse(readFileSync(join(APP_DIR, 'recipe.json'), 'utf8'))
  checkPin(clone, recipe.upstream.ref)
  const rust = findRust()
  ensureRustTarget(rust.rustup)
  const toolsDir = join(work, 'node-tools')
  await mkdir(toolsDir, { recursive: true })
  ensureNodeTools(toolsDir)
  await mkdir(RUST_ROOT, { recursive: true })
  const unlock = await lockRustRoot()
  let program
  let toolchain
  try {
    const wasiSdk = await ensureWasiSdk(join(RUST_ROOT, 'toolchain'))
    console.log(`Rust ${rust.version}, ${wasiSdk}`)
    program = await buildProgram(rust, wasiSdk, clone, work)
    toolchain = toolchainParts(rust, wasiSdk)
  } finally {
    await unlock()
  }
  await rm(out, { recursive: true, force: true })
  await mkdir(join(out, 'bin'), { recursive: true })
  const programDir = await transpileComponent({ component: program.component, name: PROGRAM, outDir: join(out, 'bin'), toolsDir, shimDir: shimRoot() })
  const inputs = await bundlePage({ appDir: APP_DIR, outDir: out, toolsDir, programDir })
  const parts = [...program.crates, ...await bundledPackages(inputs), ...toolchain]
  await writeFile(join(out, 'THIRD_PARTY_LICENSES.txt'), await thirdPartyText(parts, await standardLicences(join(RUST_ROOT, 'src', 'nym'))))
  console.log(`orivon-dist: pages, scripts, bin/${PROGRAM}.p2 and THIRD_PARTY_LICENSES.txt written`)
}

await main()
