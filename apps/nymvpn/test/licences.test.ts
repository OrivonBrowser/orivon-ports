import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bundledPackages, compiledCrates, licenceIds, thirdPartyText } from '../build/licences.mjs'

let temp: string
beforeAll(async () => { temp = await mkdtemp(join(tmpdir(), 'nymvpn-licences-')) })
afterAll(async () => { await rm(temp, { recursive: true, force: true }) })

async function folder (name: string, files: Record<string, string>) {
  const dir = join(temp, name)
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(dir, file, '..'), { recursive: true })
    await writeFile(join(dir, file), text)
  }
  await mkdir(dir, { recursive: true })
  return dir
}

const standard = { 'Apache-2.0': 'THE APACHE TEXT', MIT: 'MIT for <copyright holders>', 'BSD-3-Clause': 'BSD for <copyright holders>', 'CC0-1.0': 'THE CC0 TEXT' }

describe('the licences the build knows', () => {
  it('reads an expression and takes what it must of it', () => {
    expect(licenceIds('MIT OR Apache-2.0')).toEqual(['Apache-2.0'])
    expect(licenceIds('MIT/Apache-2.0')).toEqual(['Apache-2.0'])
    expect(licenceIds('BlueOak-1.0.0')).toEqual(['BlueOak-1.0.0'])
    expect(licenceIds('(MIT OR Apache-2.0) AND Unicode-3.0')).toEqual(['Apache-2.0', 'Unicode-3.0'])
    expect(licenceIds('Apache-2.0 WITH LLVM-exception OR MIT')).toEqual(['Apache-2.0'])
    expect(licenceIds('GPL-3.0-only OR MIT')).toEqual(['MIT'])
  })

  it('knows no other', () => {
    for (const expression of ['GPL-3.0-only', 'MIT AND GPL-3.0-or-later', 'LicenseRef-mine', '', undefined, 'MIT OR', '(MIT']) expect(licenceIds(expression), String(expression)).toBeUndefined()
  })
})

describe('what is compiled in', () => {
  const pkg = (name: string, version = '1.0.0') => ({ id: `${name}@${version}`, name, version, license: 'MIT', authors: ['A'], manifest_path: `/c/${name}-${version}/Cargo.toml` })

  it('is what cargo tree names, described by cargo metadata, without our own crates', () => {
    const metadata = { workspace_members: ['nymvpnd@1.0.0'], packages: [pkg('nymvpnd'), pkg('used', '2.0.0'), pkg('used', '1.0.0'), pkg('listed-only'), pkg('deep')] }
    const tree = 'nymvpnd v1.0.0 (/w/nymvpnd)\nused v2.0.0\ndeep v1.0.0 (/w/deep) (*)\n'
    expect(compiledCrates(metadata, tree)).toEqual([
      { name: 'deep', version: '1.0.0', licence: 'MIT', authors: ['A'], dir: '/c/deep-1.0.0' },
      { name: 'used', version: '2.0.0', licence: 'MIT', authors: ['A'], dir: '/c/used-2.0.0' }
    ])
  })
})

describe('THIRD_PARTY_LICENSES.txt', () => {
  it('carries each crate\'s own files, once for those that share a text', async () => {
    const one = await folder('one', { 'LICENSE-MIT': 'SHARED TEXT', NOTICE: 'a notice', 'src/lib.rs': 'not a licence' })
    const two = await folder('two', { LICENSE: 'SHARED TEXT' })
    const three = await folder('three', { 'LICENSES/BSD.txt': 'IN A FOLDER', 'copyright.html': 'skipped' })
    const text = await thirdPartyText([
      { name: 'one', version: '1.0.0', licence: 'MIT', authors: [], dir: one },
      { name: 'two', version: '2.0.0', licence: 'MIT', authors: [], dir: two },
      { name: 'three', version: '3.0.0', licence: 'BSD-3-Clause', authors: [], dir: three }
    ], standard)
    expect(text.match(/SHARED TEXT/g)).toHaveLength(1)
    expect(text).toContain('one 1.0.0, two 2.0.0')
    expect(text).toContain('a notice')
    expect(text).toContain('IN A FOLDER')
    expect(text).not.toContain('not a licence')
    expect(text).not.toContain('skipped')
    expect(text).toContain('three 3.0.0 (BSD-3-Clause)')
  })

  it('writes the standard text for a crate that ships none, with its authors', async () => {
    const empty = await folder('empty', {})
    const text = await thirdPartyText([
      { name: 'apache', version: '1.0.0', licence: 'MIT OR Apache-2.0', authors: ['A'], dir: empty },
      { name: 'mit', version: '1.0.0', licence: 'MIT', authors: ['Ann <a@x>', 'Bo'], dir: empty }
    ], standard)
    expect(text).toContain('THE APACHE TEXT')
    expect(text).toContain('MIT for Ann <a@x>, Bo')
  })

  it('fails for a licence it does not know, and for one it has no text of', async () => {
    const own = await folder('own', { LICENSE: 'x' })
    const empty = await folder('none', {})
    await expect(thirdPartyText([{ name: 'gpl', version: '1.0.0', licence: 'GPL-3.0-only', authors: [], dir: own }], standard)).rejects.toThrow('gpl 1.0.0')
    await expect(thirdPartyText([{ name: 'bare', version: '1.0.0', licence: 'ISC', authors: [], dir: empty }], standard)).rejects.toThrow(/bare 1\.0\.0.*ISC/)
  })

  it('takes the packages a bundle holds from its inputs', async () => {
    const at = await folder('app/node_modules/@a/b', { 'package.json': JSON.stringify({ name: '@a/b', version: '4.0.0', license: 'MIT', author: { name: 'C' } }) })
    const found = await bundledPackages([join(at, 'src/x.js'), join(at, 'y.js'), join(temp, 'app/page.js')])
    expect(found).toEqual([{ name: '@a/b', version: '4.0.0', licence: 'MIT', authors: ['C'], dir: at }])
  })
})
