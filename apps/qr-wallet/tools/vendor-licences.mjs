// The licence side of the vendoring: which packages an output holds, whether each licence is one the QR Wallet may carry,
// and the text of the `.LICENSE` file that sits beside each output.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** The licences a vendored file may be under. An expression passes when every `AND` side and one `OR` side is on this list. */
export const ALLOWED_LICENCES = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Unlicense', 'CC0-1.0'])

/** Packages that must never be in an output, whatever their licence says. */
export const FORBIDDEN_PACKAGES = [/^hdkey$/, /^@ethereumjs\//, /^ethereum-cryptography$/, /^secp256k1$/]

/** Packages that must be bundled from one directory only: a second copy would make `instanceof` and shared state disagree. */
export const SINGLE_COPY = ['@keystonehq/bc-ur-registry', '@ngraveio/bc-ur', 'buffer', '@noble/curves', '@noble/hashes', '@scure/base']

/** The names a package's licence file goes by. */
const LICENCE_FILE = /^(?:licen[cs]e|copying)(?:[.-][a-z0-9]+)?$/i

/** Whether an SPDX expression (`MIT`, `(MIT AND BSD-3-Clause)`, `MIT OR CC0-1.0`) is on the allowed list. */
export function licenceAllowed (expression) {
  const tokens = expression.replace(/[()]/g, ' ').split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return false
  const sides = []
  let current = []
  for (const token of tokens) {
    if (token === 'OR') {
      sides.push(current)
      current = []
    } else if (token !== 'AND') {
      current.push(token)
    }
  }
  sides.push(current)
  return sides.some((side) => side.length > 0 && side.every((id) => ALLOWED_LICENCES.has(id)))
}

/** The licence file of a package directory, or null when the package ships none. */
export function licenceTextOf (directory) {
  const found = readdirSync(directory).filter((name) => LICENCE_FILE.test(name)).sort()
  const name = found.find((candidate) => !candidate.endsWith('.d.ts'))
  return name === undefined ? null : readFileSync(join(directory, name), 'utf8').replace(/\r\n/g, '\n').trimEnd()
}

/** The URL a package says its source is at, without the `git+` prefix and `.git` suffix. */
export function sourceUrlOf (manifest) {
  const repository = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url
  if (repository === undefined) return manifest.homepage ?? 'not stated by the package'
  return repository.replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:\/\//, 'https://')
}

/**
 * The copyright notice at the top of a package's main file, for a package that ships no licence file: the leading `//`
 * and block comments, when they say "Copyright". Null when there is none.
 */
export function noticeOf (directory, manifest) {
  const main = [manifest.module, manifest.main, 'index.js'].find((file) => typeof file === 'string' && existsSync(join(directory, file)))
  if (main === undefined) return null
  const lines = []
  for (const line of readFileSync(join(directory, main), 'utf8').split('\n').slice(0, 40)) {
    const text = line.trim()
    if (text === '' && lines.length === 0) continue
    if (!text.startsWith('//') && !text.startsWith('/*') && !text.startsWith('*')) break
    lines.push(text.replace(/^(?:\/\/|\/\*+|\*+\/?)\s?/, '').replace(/\*\/$/, '').trimEnd())
  }
  const notice = lines.join('\n').trim()
  return /copyright/i.test(notice) ? notice.replace(/^-+\n|\n-+$/g, '').replace(/-{10,}/g, '').trim() : null
}

/**
 * The text of an output's `.LICENSE`: one block per package that has code in the file, the package's own licence file
 * when it ships one, and what it does say (its declared licence, its author, a copyright notice in its source) when it
 * does not.
 */
export function licenceFileFor (packages) {
  const blocks = packages.map((one) => {
    const head = `==== ${one.name}@${one.version}: ${one.licence} ====\nSource: ${one.source}\n`
    if (one.text !== null) return `${head}\n${one.text}\n`
    const author = one.author === null ? '' : `Author: ${one.author}\n`
    const notice = one.notice === null ? '' : `\nNotice at the top of its source:\n\n${one.notice}\n`
    return `${head}${author}\nThe package ships no licence file; its manifest declares ${one.licence}.\n${notice}`
  })
  return blocks.join('\n')
}

/** Extra licence blocks for a file that is not built from packages' JavaScript: the WebAssembly reader, built from C++. */
export function wasmLicenceFile (zxingWasm, zxingCppLicence) {
  const wrapper = licenceFileFor([zxingWasm])
  return `${wrapper}\n==== ZXing-C++ (the reader this file is built from): Apache-2.0 ====\nSource: https://github.com/zxing-cpp/zxing-cpp\n\n${zxingCppLicence.trimEnd()}\n\n` +
    '==== ZXingWasm.cpp (the C++ glue of zxing-wasm): Apache-2.0 ====\nSource: https://github.com/Sec-ant/zxing-wasm/blob/main/src/cpp/ZXingWasm.cpp\n\nSame text as above.\n\n' +
    'zxing-wasm also names zint (BSD-3-Clause), which is in its writer file only; this reader file holds none of it.\n'
}
