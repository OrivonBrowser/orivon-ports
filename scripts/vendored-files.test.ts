import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { vendoredFiles } from './vendored-files.ts'

const roots: string[] = []

function repository (sources: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'vendored-files-'))
  roots.push(root)
  for (const [app, text] of Object.entries(sources)) {
    mkdirSync(join(root, 'apps', app, 'site', 'vendor'), { recursive: true })
    writeFileSync(join(root, 'apps', app, 'site', 'vendor', 'SOURCES.json'), text)
  }
  return root
}

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

describe('vendoredFiles', () => {
  it('lists each file a SOURCES.json names, in that app\'s vendor folder', async () => {
    const root = repository({ x: JSON.stringify({ files: { 'a.js': {}, 'b.wasm': {} } }), y: JSON.stringify({ files: { 'c.js': {} } }) })
    expect([...await vendoredFiles(root)].sort()).toEqual([
      join(root, 'apps/x/site/vendor/a.js'), join(root, 'apps/x/site/vendor/b.wasm'), join(root, 'apps/y/site/vendor/c.js')
    ])
  })

  it('takes no name that leaves the vendor folder, and nothing from a SOURCES.json that is not one', async () => {
    const root = repository({
      x: JSON.stringify({ files: { '../recipe.js': {}, 'sub/a.js': {}, '/etc/a.js': {}, '.hidden.js': {}, 'ok.js': {} } }),
      broken: '{ not json',
      empty: JSON.stringify({}),
      array: JSON.stringify({ files: null })
    })
    expect([...await vendoredFiles(root)]).toEqual([join(root, 'apps/x/site/vendor/ok.js')])
  })

  it('lists nothing in a repository with no apps', async () => {
    expect((await vendoredFiles(mkdtempSync(join(tmpdir(), 'vendored-files-')))).size).toBe(0)
  })
})
