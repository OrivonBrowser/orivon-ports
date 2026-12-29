// The sources the program is built from: Nym's repository at the pinned commit, and four published crates, each with its
// patch (patches/). Laid out as daemon/Cargo.toml names them.

import { spawnSync } from 'node:child_process'
import { cp, mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { fetchArchive } from '../../torsocks/build/toolchain.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const PATCHES = join(HERE, 'patches')

/** `sha256` is the checksum crates.io publishes for the version. */
export const CRATES = [
  { name: 'boringtun', version: '0.7.1', sha256: '15dd6a8a89cbe8997f37ca0cf035e6ea4d64cd2ecea4aed83ffb9f99f7126939' },
  { name: 'tokio-smoltcp', version: '0.6.0', sha256: '27cf6575ca43b2f8587858db2ee55c4b6454695c500126d1182bf8fdbdef36d9' },
  { name: 'smoltcp', version: '0.14.0', sha256: 'b6f8b28ad56c6e35524a37dd492af5d1a47e31e1a4d175cd12f89c075f01980f' },
  { name: 'hyper-util', version: '0.1.22', sha256: '94af64f0498600fb68aac31ebe9a148489f3f12b989fc22072be2b82368e268a' }
]

export const crateUrl = ({ name, version }) => `https://static.crates.io/crates/${name}/${name}-${version}.crate`

export const patchFileOf = (crate) => join(PATCHES, `${crate.name}-${crate.version}.patch`)

function git (args, cwd, env) {
  const result = spawnSync('git', args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 1 << 28 })
  if (result.status !== 0) throw new Error(`git ${args[0]} failed in ${cwd}: ${result.stderr || result.error?.message}`)
  return result.stdout
}

/**
 * Applies `patch` to the plain tree at `dir`. `git apply` inside a repository skips paths outside its folder without a word, so
 * git is kept from finding one above `dir`, and a patch that does not apply whole fails.
 */
export function applyPatch (dir, patch) {
  git(['apply', '--whitespace=nowarn', patch], dir, { GIT_CEILING_DIRECTORIES: dirname(dir) })
}

/** The clone's HEAD must be the pin: what is built is what the recipe names. */
export function checkPin (clone, ref) {
  const head = git(['rev-parse', 'HEAD'], clone).trim()
  if (head !== ref) throw new Error(`${clone} is at ${head}, not the pinned ${ref}: run this from the app's clone, as orivon-port build does`)
}

/** `root/src/nym`: the files of the clone's HEAD, patched. */
export async function layoutNym (clone, root) {
  const dir = join(root, 'src', 'nym')
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const archive = join(root, 'src', 'nym.tar')
  git(['archive', '--format=tar', `--output=${archive}`, 'HEAD'], clone)
  const unpacked = spawnSync('tar', ['-xf', archive, '-C', dir], { encoding: 'utf8' })
  await rm(archive, { force: true })
  if (unpacked.status !== 0) throw new Error(`tar could not unpack ${archive}: ${unpacked.stderr}`)
  applyPatch(dir, join(PATCHES, 'nym.patch'))
  return dir
}

/** `root/<name>` for each crate: the published source, checked against its checksum, patched. */
export async function layoutCrates (root, { crates = CRATES, fetch = fetchArchive } = {}) {
  for (const crate of crates) {
    const unpackedAs = join(root, `${crate.name}-${crate.version}`)
    const dir = join(root, crate.name)
    await rm(unpackedAs, { recursive: true, force: true })
    await rm(dir, { recursive: true, force: true })
    await fetch(crateUrl(crate), crate.sha256, root)
    await rename(unpackedAs, dir)
    applyPatch(dir, patchFileOf(crate))
  }
}

export async function layoutDaemon (daemon, root) {
  const dir = join(root, 'nymvpnd')
  await rm(dir, { recursive: true, force: true })
  // A `target/` a person's own cargo run left is not part of the source.
  await cp(daemon, dir, { recursive: true, filter: (path) => !path.split(/[\\/]/).includes('target') })
  return dir
}
