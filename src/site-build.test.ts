import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSite } from './build.ts'
import { declareBundle } from './declare.ts'
import { EXTRA_APPS_ENV, OUT_DIR, REPO_ROOT } from './paths.ts'
import { prepareApp } from './prepare.ts'
import { isSite, parseRecipe } from './recipe.ts'
import { shellQuote } from './shell.ts'
import type { RecipeDirs } from './recipe.ts'

// A site with a `build`, end to end: through Vite as docs/recipe-format.md configures it, and
// through the command line, which is where a person meets it.

const PAGE = (script: string): string => `<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Demo</title><link rel="stylesheet" href="./style.css"></head>\n<body><p id="out"></p><script type="module" src="${script}"></script></body>\n</html>\n`

let base: string
let dirs: RecipeDirs

/** The js block of docs/recipe-format.md that holds `marker`: what the page shows is what runs, so the two cannot differ. */
async function documented (marker: string): Promise<string> {
  const page = await readFile(join(REPO_ROOT, 'docs', 'recipe-format.md'), 'utf8')
  const found = [...page.matchAll(/```js\n([\s\S]*?)```/g)].map((match) => match[1] ?? '').find((code) => code.includes(marker))
  if (found === undefined) throw new Error(`docs/recipe-format.md shows no js block holding ${marker}`)
  return found
}

async function writeSite (appDir: string): Promise<void> {
  await mkdir(join(appDir, 'site', 'lib'), { recursive: true })
  await writeFile(join(appDir, 'site', 'index.html'), PAGE('./main.js'))
  await writeFile(join(appDir, 'site', 'settings.html'), PAGE('./settings.js'))
  await writeFile(join(appDir, 'site', 'style.css'), 'body { margin: 0 }\n')
  await writeFile(join(appDir, 'site', 'main.js'), "import { greet } from './lib/greet.js'\nimport { shout } from './lib/shout.js'\ndocument.getElementById('out').textContent = shout(greet('a'))\nimport('./lib/later.js').then((m) => m.later())\n")
  await writeFile(join(appDir, 'site', 'settings.js'), "import { greet } from './lib/greet.js'\ndocument.getElementById('out').textContent = greet('b')\n")
  await writeFile(join(appDir, 'site', 'lib', 'greet.js'), "export const greet = (name) => 'hello ' + name\n")
  await writeFile(join(appDir, 'site', 'lib', 'shout.js'), 'export const shout = (text) => text.toUpperCase()\n')
  await writeFile(join(appDir, 'site', 'lib', 'later.js'), 'export const later = () => 1\n')
  await writeFile(join(appDir, 'orivon.json'), '{"id":"demo","entry":"index.html"}')
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'orivon-site-build-'))
  dirs = { recipe: join(base, 'demo'), source: join(base, 'unused', 'source'), static: join(base, 'out', 'static') }
  await mkdir(dirs.recipe, { recursive: true })
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

// The app sits under this checkout's `out/`, so the script's `import 'vite'` resolves to the copy vitest installs, as
// it does from an app directory in `apps/`.
describe('a site built by the script and the Vite config of docs/recipe-format.md', () => {
  const command = `${shellQuote(process.execPath)} build/vite.mjs`
  let appBase: string

  async function writeBuild (): Promise<void> {
    await writeSite(dirs.recipe)
    await mkdir(join(dirs.recipe, 'build'), { recursive: true })
    await writeFile(join(dirs.recipe, 'vite.config.mjs'), await documented('rollupOptions'))
    await writeFile(join(dirs.recipe, 'build', 'vite.mjs'), await documented("from 'vite'"))
  }

  beforeEach(async () => {
    await mkdir(OUT_DIR, { recursive: true })
    appBase = await mkdtemp(join(OUT_DIR, 'site-vite-'))
    dirs = { recipe: join(appBase, 'demo'), source: join(appBase, 'unused', 'source'), static: join(appBase, 'static') }
    await mkdir(dirs.recipe, { recursive: true })
  })
  afterEach(async () => { await rm(appBase, { recursive: true, force: true }) })

  it('is bundled into a tree that needs no inline script and no absolute URL, and prepare serves that tree', async () => {
    await writeBuild()
    const recipe = parseRecipe({ id: 'demo', name: 'Demo', port: 8890, site: 'site', build: { command, output: 'dist' }, manifest: 'orivon.json' }, 'recipe.json')
    if (!isSite(recipe)) throw new Error('the test recipe is a site')

    await buildSite(recipe, dirs)
    for (const page of ['index.html', 'settings.html']) {
      const html = await readFile(join(dirs.recipe, 'dist', page), 'utf8')
      expect(html, page).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/)
      expect(html, page).not.toMatch(/(?:src|href)="\//)
      expect(html, page).toMatch(/<script type="module" crossorigin src="\.\/assets\/[^"]+\.js">/)
    }

    await prepareApp(recipe, dirs, { orivonHint: false })
    const assets = await readdir(join(dirs.static, 'assets'))
    expect(assets.filter((file) => file.endsWith('.js')).length).toBeGreaterThan(1)
    expect(assets.some((file) => file.endsWith('.css'))).toBe(true)
    // One file per module is what the build replaces: the sources are not served beside their bundle.
    await expect(readFile(join(dirs.static, 'main.js'), 'utf8')).rejects.toThrow()
    await expect(readFile(join(dirs.static, 'lib', 'greet.js'), 'utf8')).rejects.toThrow()
    const bundle = (await Promise.all(assets.filter((file) => file.endsWith('.js')).map((file) => readFile(join(dirs.static, 'assets', file), 'utf8')))).join('\n')
    expect(bundle).toContain('hello ')
    expect(bundle).toContain('toUpperCase')
    // Not minified: the output stays readable for review.
    expect(bundle).toContain('.textContent = ')
    await expect(declareBundle(dirs.static, { check: true })).resolves.toBeDefined()
  })

  it('builds the same files twice, so a published tree is the one a rebuild makes', async () => {
    await writeBuild()
    const recipe = parseRecipe({ id: 'demo', name: 'Demo', port: 8890, site: 'site', build: { command, output: 'dist' }, manifest: 'orivon.json' }, 'recipe.json')
    if (!isSite(recipe)) throw new Error('the test recipe is a site')
    const bundleHash = async (): Promise<string> => {
      await buildSite(recipe, dirs)
      await prepareApp(recipe, dirs, { orivonHint: false, portsCommit: null })
      return (await declareBundle(dirs.static, { check: true })).bundleHash
    }
    expect(await bundleHash()).toBe(await bundleHash())
  })
})

describe('orivon-port build on a site with a build', () => {
  const id = `site-build-${String(process.pid)}`
  let appDir: string

  const cli = (...args: string[]): Promise<{ code: number, out: string, err: string }> =>
    new Promise((resolve) => {
      execFile(process.execPath, ['src/cli.ts', ...args], { cwd: REPO_ROOT, env: { ...process.env, [EXTRA_APPS_ENV]: appDir } }, (error, out, err) => {
        resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1, out, err })
      })
    })

  beforeEach(async () => {
    appDir = join(base, id)
    await mkdir(join(appDir, 'site'), { recursive: true })
    await writeFile(join(appDir, 'site', 'index.html'), '<!doctype html><html><head></head><body>source</body></html>')
    await writeFile(join(appDir, 'orivon.json'), JSON.stringify({ id: 'eth.demo.app', entry: 'index.html' }))
    await writeFile(join(appDir, 'recipe.json'), JSON.stringify({
      id, name: 'Demo', port: 8997, hint: { tier: 1, name: 'Demo' }, site: 'site', manifest: 'orivon.json',
      build: { command: 'mkdir -p dist && echo \'<!doctype html><html><head></head><body>built</body></html>\' > dist/index.html && echo \'run()\' > dist/app.js', output: 'dist' }
    }))
  })
  afterEach(async () => { await rm(join(OUT_DIR, id), { recursive: true, force: true }) })

  it('builds, then prepares build.output into the tree that is served and published, and not the site folder', async () => {
    const result = await cli('build', id)
    expect(result.err).toBe('')
    expect(result.code).toBe(0)
    const tree = join(OUT_DIR, id, 'static')
    expect(await readFile(join(tree, 'index.html'), 'utf8')).toContain('<body>built</body>')
    expect(await readFile(join(tree, 'app.js'), 'utf8')).toBe('run()\n')
    expect(JSON.parse(await readFile(join(tree, '.well-known', 'orivon.json'), 'utf8'))).toMatchObject({ entry: 'index.html', assets: expect.arrayContaining(['app.js']) as unknown })
    await expect(declareBundle(tree, { check: true })).resolves.toBeDefined()
    // The source is read by the build and is never what a person is served.
    expect(await readFile(join(appDir, 'site', 'index.html'), 'utf8')).toContain('source')
  })

  it('names the build in the failure of one that writes no page, and prepares nothing', async () => {
    await writeFile(join(appDir, 'recipe.json'), JSON.stringify({ id, name: 'Demo', port: 8997, hint: { tier: 1, name: 'Demo' }, site: 'site', manifest: 'orivon.json', build: { command: 'true', output: 'dist' } }))
    const result = await cli('build', id)
    expect(result.code).not.toBe(0)
    expect(result.err).toMatch(new RegExp(`\\[${id}\\] the build reported success but produced no index\\.html`))
    await expect(readFile(join(OUT_DIR, id, 'static', 'index.html'), 'utf8')).rejects.toThrow()
  })
})
