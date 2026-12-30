// Builds `site/vendor/` from the libraries pinned in this folder's package-lock.json, or checks that what is committed is
// exactly what the build gives.
//
//   node apps/qr-wallet/tools/vendor.mjs            write site/vendor/
//   node apps/qr-wallet/tools/vendor.mjs --check    rebuild into a temporary folder; fail unless every committed file is equal
//
// Needs `npm ci --prefix apps/qr-wallet/tools --ignore-scripts --no-audit --no-fund` first (README, section Vendored libraries).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildVendor, TOOLS } from './vendor-build.mjs'

export const VENDOR_DIR = join(TOOLS, '..', 'site', 'vendor')

/** What a folder of vendored files holds: every file in it, by name. */
const listing = (directory) => (existsSync(directory) ? readdirSync(directory).sort() : [])

function writeAll (directory, files) {
  mkdirSync(directory, { recursive: true })
  for (const [name, bytes] of files) writeFileSync(join(directory, name), bytes)
}

/** The differences between a folder and the files a build gave: a file missing, one that differs, one nothing builds. */
export function differences (directory, files) {
  const problems = []
  for (const name of listing(directory)) {
    if (!files.has(name)) problems.push(`${name} is committed but nothing builds it`)
  }
  for (const [name, bytes] of files) {
    if (!existsSync(join(directory, name))) problems.push(`${name} is not committed`)
    else if (!readFileSync(join(directory, name)).equals(bytes)) problems.push(`${name} is not what the build gives`)
  }
  return problems
}

/** Writes a build over `site/vendor/` and removes what nothing builds any more. */
export async function writeVendor () {
  const { files, problems } = await buildVendor()
  if (problems.length > 0) return { problems }
  for (const name of listing(VENDOR_DIR)) {
    if (!files.has(name)) rmSync(join(VENDOR_DIR, name))
  }
  writeAll(VENDOR_DIR, files)
  return { problems, files: [...files.keys()] }
}

/** Rebuilds into a temporary folder and compares it with `site/vendor/`. */
export async function checkVendor () {
  const { files, problems } = await buildVendor()
  const scratch = mkdtempSync(join(tmpdir(), 'qr-wallet-vendor-'))
  try {
    writeAll(scratch, files)
    return { problems: [...problems, ...differences(VENDOR_DIR, new Map([...files.keys()].map((name) => [name, readFileSync(join(scratch, name))])))], files: [...files.keys()] }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  const { problems, files } = await (check ? checkVendor() : writeVendor())
  if (problems.length > 0) {
    process.stderr.write(`vendor: ${String(problems.length)} problem(s)\n${problems.map((problem) => `  ${problem}`).join('\n')}\n`)
    process.exitCode = 1
  } else {
    process.stdout.write(`vendor: ${check ? 'ok' : 'written'} (${String(files?.length ?? 0)} files)\n`)
  }
}
