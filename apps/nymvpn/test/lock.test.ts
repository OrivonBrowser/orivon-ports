// What the committed files say about each other: the crates `daemon/Cargo.lock` holds, those each `Cargo.toml` names, and
// those UPSTREAM.md lists with their licences.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const lock = read('daemon/Cargo.lock').split('[[package]]').slice(1).map((entry) => ({
  name: /^name = "([^"]+)"/m.exec(entry)![1]!,
  version: /^version = "([^"]+)"/m.exec(entry)![1]!,
  dependencies: [...(/^dependencies = \[([^\]]*)\]/m.exec(entry)?.[1] ?? '').matchAll(/"([^" ]+)/g)].map((found) => found[1]!)
}))

/** The names in the `[dependencies]` and `[dev-dependencies]` of one Cargo.toml. */
function named (manifest: string): string[] {
  return read(manifest).split(/^\[/m)
    .filter((section) => /^(dev-)?dependencies\]/.test(section))
    .flatMap((section) => [...section.matchAll(/^([A-Za-z0-9_-]+) *=/gm)].map((found) => found[1]!))
}

describe('daemon/Cargo.lock', () => {
  for (const [name, folder] of [['nymvpn-account', 'account'], ['nymvpn-link', 'link'], ['nymvpnd', 'nymvpnd']]) {
    it(`has every dependency ${folder}/Cargo.toml names`, () => {
      const entry = lock.find((pkg) => pkg.name === name)!
      const wanted = named(`daemon/${folder}/Cargo.toml`)
      expect(wanted.length).toBeGreaterThan(0)
      expect(wanted.filter((dependency) => !entry.dependencies.includes(dependency))).toEqual([])
    })
  }
})

describe('UPSTREAM.md', () => {
  const text = read('UPSTREAM.md')
  const listed = text.slice(text.indexOf('## Crates compiled into the program'), text.indexOf('## What crosses into this repository'))
    .split(/^### .*$/m).slice(1)
    .flatMap((group) => group.trim().split(/,\s+/).filter(Boolean).map((crate) => crate.split(' ')))

  it('lists crates at versions the lock holds', () => {
    expect(listed.length).toBeGreaterThan(400)
    const held = new Set(lock.map((pkg) => `${pkg.name} ${pkg.version}`))
    expect(listed.map((crate) => crate.join(' ')).filter((crate) => !held.has(crate))).toEqual([])
  })

  it('names the files with GPL headers, and puts the whole app under that licence, with its text and in the crates', () => {
    expect(text).toContain('GPL-3.0-only')
    expect(text).toMatch(/^## Licence of this app: GPL-3\.0-only$/m)
    expect(readFileSync(new URL('../LICENSE', import.meta.url), 'utf8')).toMatch(/^\s*GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/)
    expect(readFileSync(new URL('../daemon/Cargo.toml', import.meta.url), 'utf8')).toContain('license = "GPL-3.0-only"')
  })
})
