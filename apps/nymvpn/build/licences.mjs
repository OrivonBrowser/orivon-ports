// THIRD_PARTY_LICENSES.txt: the licence texts of what is compiled into the program and bundled into the pages, read from each
// crate's and package's own files. A licence this module does not know fails the build, so that a person decides.

import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

// Each can be combined into a work under GPL-3.0, which this app is. In the order an "OR" is settled: the first of these that can
// be taken, is.
const KNOWN = [
  'Apache-2.0', 'MIT', 'BSD-3-Clause', 'BSD-2-Clause', 'ISC', 'Zlib', '0BSD', 'CC0-1.0', 'MIT-0', 'Unlicense', 'BSL-1.0',
  'Unicode-3.0', 'CDLA-Permissive-2.0', 'BlueOak-1.0.0', 'MPL-2.0'
]

const BSD_3 = `Copyright (c) <copyright holders>

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following
conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials provided with the distribution.
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products
   derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING,
BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT
SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR
TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
`

/** The licences to carry out an SPDX expression, or undefined when it cannot be met with known ones. */
export function licenceIds (expression) {
  const tokens = String(expression ?? '').replaceAll('/', ' OR ').match(/[()]|[^\s()]+/g) ?? []
  let at = 0
  let broken = false
  const rank = (ids) => ids === undefined ? Infinity : KNOWN.indexOf(ids[0])
  const either = () => {
    let best = all()
    while (tokens[at] === 'OR') {
      at += 1
      const other = all()
      if (rank(other) < rank(best)) best = other
    }
    return best
  }
  const all = () => {
    let ids = one()
    while (tokens[at] === 'AND') {
      at += 1
      const next = one()
      ids = ids === undefined || next === undefined ? undefined : [...new Set([...ids, ...next])]
    }
    return ids
  }
  const one = () => {
    const token = tokens[at++]
    if (token === '(') {
      const inside = either()
      if (tokens[at++] !== ')') broken = true
      return inside
    }
    if (token === undefined || token === ')') broken = true
    // An exception only adds permissions.
    if (tokens[at] === 'WITH') at += 2
    return KNOWN.includes(token) ? [token] : undefined
  }
  const ids = either()
  return broken || at !== tokens.length ? undefined : ids
}

/**
 * The crates linked into the program, without our own. `tree` is `cargo tree --prefix none -e normal,no-proc-macro`, which
 * knows the features that are on; `metadata` is `cargo metadata`, which knows each crate's licence and folder but also lists
 * crates that are not compiled.
 */
export function compiledCrates (metadata, tree) {
  const compiled = new Set(tree.split('\n').map((line) => line.split(' ')).map(([name, version]) => `${name} ${String(version)}`))
  return metadata.packages
    .filter((pkg) => compiled.has(`${pkg.name} v${pkg.version}`) && !metadata.workspace_members.includes(pkg.id))
    .map((pkg) => ({ name: pkg.name, version: pkg.version, licence: pkg.license ?? undefined, authors: pkg.authors, dir: dirname(pkg.manifest_path) }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
}

/** The npm packages among a bundle's input files. */
export async function bundledPackages (inputs) {
  const dirs = new Set()
  for (const input of inputs) {
    const found = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(resolve(input))
    if (found !== null) dirs.add(found[1])
  }
  return await Promise.all([...dirs].sort().map(async (dir) => {
    const json = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    const author = typeof json.author === 'string' ? json.author : json.author?.name
    return { name: json.name, version: json.version, licence: json.license, authors: author === undefined ? [] : [author], dir }
  }))
}

const LICENCE_NAME = /^(licen[cs]es?|copying|notice|unlicense|copyright)([-._]|$)/i

async function ownTexts (dir) {
  const texts = []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return texts
    throw error
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!LICENCE_NAME.test(entry.name) || entry.name.endsWith('.html') || entry.name.endsWith('.rs')) continue
    const path = join(dir, entry.name)
    if (!entry.isDirectory()) texts.push(await readFile(path, 'utf8'))
    else for (const file of (await readdir(path)).sort()) texts.push(await readFile(join(path, file), 'utf8'))
  }
  return texts
}

/** The texts of `standard` for a component that ships no licence file, with its authors as the holders. */
function standardTexts (component, ids, standard) {
  const holders = component.authors.join(', ') || `the ${component.name} authors`
  return ids.map((id) => {
    if (standard[id] === undefined) throw new Error(`${component.name} ${component.version} ships no licence file, and there is no standard text for ${id}`)
    return standard[id].replace(/(<year> )?<copyright holders>/g, holders)
  })
}

/** `components` are `{ name, version, licence, authors, dir }`; `standard` maps an SPDX identifier to its text. */
export async function thirdPartyText (components, standard) {
  const texts = new Map()
  const list = []
  for (const component of components) {
    const label = `${component.name} ${component.version}`
    const ids = licenceIds(component.licence)
    if (ids === undefined) throw new Error(`${label} is under "${String(component.licence)}", a licence build/licences.mjs does not know`)
    list.push(`${label} (${component.licence})`)
    let found = component.dir === undefined ? [] : await ownTexts(component.dir)
    if (found.length === 0) found = standardTexts(component, ids, standard)
    for (const text of found) {
      const key = text.replace(/\r/g, '').trim()
      if (!texts.has(key)) texts.set(key, new Set())
      texts.get(key).add(label)
    }
  }
  const rule = '-'.repeat(100)
  const blocks = [...texts].map(([text, labels]) => `${rule}\nApplies to: ${[...labels].join(', ')}\n${rule}\n\n${text}\n`)
  return `Third party licences of NymVPN for Orivon\n\nThe program and the pages are built from:\n\n${list.join('\n')}\n\n${blocks.join('\n')}`
}

/** The texts written for a component that ships none, from the licence folder of Nym's repository. */
export async function standardLicences (nym) {
  const read = async (name) => await readFile(join(nym, 'LICENSES', name), 'utf8')
  return {
    'Apache-2.0': await read('Apache-2.0.txt'),
    MIT: (await read('MIT.txt')).split('Standard License Header')[0],
    'CC0-1.0': await read('CC0-1.0.txt'),
    'BSD-3-Clause': BSD_3
  }
}
