import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { buildApp, buildSite, outputDirectory } from './build.ts'
import { isSite, parseRecipe } from './recipe.ts'
import type { PortRecipe, RecipeDirs, SiteRecipe } from './recipe.ts'
import { readState, recipeDigest } from './state.ts'

let base: string
let dirs: RecipeDirs

function recipeFor (build: Record<string, unknown>, extra: Record<string, unknown> = {}): PortRecipe {
  const recipe = parseRecipe({
    id: 'demo',
    name: 'Demo',
    port: 8890,
    upstream: { repo: 'https://example.com/x.git', ref: 'a'.repeat(40), licence: 'MIT' },
    build,
    manifest: 'orivon.json',
    ...extra
  }, 'recipe.json')
  if (isSite(recipe)) throw new Error('the test recipe is a port')
  return recipe
}

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'orivon-build-'))
  dirs = { recipe: join(base, 'recipe'), source: join(base, 'app', 'source'), static: join(base, 'app', 'static') }
  await mkdir(join(dirs.source, 'dist'), { recursive: true })
})
afterEach(async () => { await rm(base, { recursive: true, force: true }) })

describe('buildApp', () => {
  // Whatever sits in the output directory is copied into the published tree,
  // so a file a previous build wrote there would be published with this one.
  it('starts from an empty output directory, so a file an earlier build left is not published', async () => {
    await writeFile(join(dirs.source, 'dist', 'stale.css'), 'old')
    await writeFile(join(dirs.source, 'dist', 'index.html'), 'old')
    await buildApp(recipeFor({ command: "mkdir -p dist && echo '<html></html>' > dist/index.html", output: 'dist' }), dirs)
    await expect(stat(join(dirs.source, 'dist', 'stale.css'))).rejects.toThrow(/ENOENT/)
    expect(await readFile(join(dirs.source, 'dist', 'index.html'), 'utf8')).toBe('<html></html>\n')
  })

  it('clears the output before the install, which may write there too', async () => {
    await writeFile(join(dirs.source, 'dist', 'stale.css'), 'old')
    await buildApp(recipeFor(
      { command: 'test ! -e dist/stale.css && mkdir -p dist && echo ok > dist/index.html', output: 'dist' },
      { install: 'test ! -e dist/stale.css' }
    ), dirs)
    expect(await readFile(join(dirs.source, 'dist', 'index.html'), 'utf8')).toBe('ok\n')
  })

  it('does not touch the rest of the source tree', async () => {
    await writeFile(join(dirs.source, 'keep.txt'), 'kept')
    await buildApp(recipeFor({ command: 'mkdir -p dist && echo x > dist/index.html', output: 'dist' }), dirs)
    expect(await readFile(join(dirs.source, 'keep.txt'), 'utf8')).toBe('kept')
  })

  it('still refuses a build that writes no entry document', async () => {
    await expect(buildApp(recipeFor({ command: 'true', output: 'dist' }), dirs)).rejects.toThrow(/produced no index\.html/)
  })

  // An app written here on a library builds its own code from the recipe directory, so the
  // build records that directory's digest and an edit there is not served from an old build.
  it('records the recipe directory a library app was built from, and only for one', async () => {
    await mkdir(dirs.recipe, { recursive: true })
    await writeFile(join(dirs.recipe, 'main.rs'), 'fn main() {}')
    const build = { command: 'mkdir -p dist && echo x > dist/index.html', output: 'dist' }
    await buildApp(recipeFor(build), dirs)
    expect(await readState(join(base, 'app'))).not.toHaveProperty('builtFromRecipe')
    const library = recipeFor(build, { upstream: { repo: 'https://example.com/x.git', ref: 'a'.repeat(40), licence: 'MIT', library: true } })
    await buildApp(library, dirs)
    expect((await readState(join(base, 'app'))).builtFromRecipe).toBe(await recipeDigest(dirs.recipe))
  })
})

describe('outputDirectory', () => {
  const source = join(tmpdir(), 'orivon-guard', 'source')

  it.each(['', '.', '..', '../x', '/abs', 'a/../..', './', 'dist/../..'])('refuses %j before anything is deleted', (output) => {
    expect(() => outputDirectory(source, output, 'demo')).toThrow(/inside the source tree/)
  })

  it('accepts a directory below the source root', () => {
    expect(outputDirectory(source, 'dist/web', 'demo')).toBe(join(source, 'dist', 'web'))
    expect(outputDirectory(source, 'dist', 'demo')).toBe(join(source, 'dist'))
  })

  it('does not delete the source tree for a refused output', async () => {
    await writeFile(join(dirs.source, 'keep.txt'), 'kept')
    const bad = { ...recipeFor({ command: 'true', output: 'dist' }), build: { command: 'true', output: '.' } } as PortRecipe
    await expect(buildApp(bad, dirs)).rejects.toThrow(/inside the source tree/)
    expect(await readFile(join(dirs.source, 'keep.txt'), 'utf8')).toBe('kept')
  })

  it('names the app directory when it is a site\'s root that is refused', () => {
    expect(() => outputDirectory(dirs.recipe, '..', 'demo', 'app directory')).toThrow(/inside the app directory, not the app directory itself/)
  })
})

describe('buildSite', () => {
  function siteFor (build?: Record<string, unknown>): SiteRecipe {
    const recipe = parseRecipe({ id: 'demo', name: 'Demo', port: 8890, site: 'src', ...(build === undefined ? {} : { build }), manifest: 'orivon.json' }, 'recipe.json')
    if (!isSite(recipe)) throw new Error('the test recipe is a site')
    return recipe
  }

  beforeEach(async () => {
    await mkdir(join(dirs.recipe, 'src'), { recursive: true })
    await writeFile(join(dirs.recipe, 'src', 'index.html'), '<html>source</html>')
  })

  // The command runs where `site` and `build.output` are both relative to.
  it('runs the command in the app directory, where the site folder is, and writes build.output there', async () => {
    await buildSite(siteFor({ command: 'mkdir -p dist && cp src/index.html dist/index.html', output: 'dist' }), dirs)
    expect(await readFile(join(dirs.recipe, 'dist', 'index.html'), 'utf8')).toBe('<html>source</html>')
  })

  it('names the app directory by token, quoted', async () => {
    await buildSite(siteFor({ command: 'mkdir -p dist && cp {recipe}/src/index.html dist/index.html', output: 'dist' }), dirs)
    expect(await readFile(join(dirs.recipe, 'dist', 'index.html'), 'utf8')).toBe('<html>source</html>')
  })

  it('starts from an empty output directory, and leaves the source folder as it was', async () => {
    await mkdir(join(dirs.recipe, 'dist'), { recursive: true })
    await writeFile(join(dirs.recipe, 'dist', 'stale.js'), 'old')
    await buildSite(siteFor({ command: 'test ! -e dist/stale.js && mkdir -p dist && echo ok > dist/index.html', output: 'dist' }), dirs)
    await expect(stat(join(dirs.recipe, 'dist', 'stale.js'))).rejects.toThrow(/ENOENT/)
    expect(await readFile(join(dirs.recipe, 'src', 'index.html'), 'utf8')).toBe('<html>source</html>')
  })

  // The app directory sits in this repository: a folder of tracked files named as the output is refused, not emptied.
  it('refuses an output folder that holds a tracked file, and empties one that holds only untracked files', async () => {
    const git = promisify(execFile)
    await git('git', ['init', '-q', dirs.recipe])
    await mkdir(join(dirs.recipe, 'build'), { recursive: true })
    await writeFile(join(dirs.recipe, 'build', 'vite.mjs'), 'script')
    await git('git', ['-C', dirs.recipe, 'add', 'build/vite.mjs'])
    await expect(buildSite(siteFor({ command: 'true', output: 'build' }), dirs)).rejects.toThrow(/build\.output "build" holds build\/vite\.mjs, a file this repository tracks/)
    expect(await readFile(join(dirs.recipe, 'build', 'vite.mjs'), 'utf8')).toBe('script')

    await mkdir(join(dirs.recipe, 'dist'), { recursive: true })
    await writeFile(join(dirs.recipe, 'dist', 'stale.js'), 'old')
    await buildSite(siteFor({ command: 'mkdir -p dist && echo ok > dist/index.html', output: 'dist' }), dirs)
    await expect(stat(join(dirs.recipe, 'dist', 'stale.js'))).rejects.toThrow(/ENOENT/)
  })

  it('runs nothing for a site with no build', async () => {
    await buildSite(siteFor(), dirs)
    await expect(stat(join(dirs.recipe, 'dist'))).rejects.toThrow(/ENOENT/)
  })

  it('refuses a build that writes no entry document, relative to the app directory', async () => {
    await expect(buildSite(siteFor({ command: 'true', output: 'dist' }), dirs)).rejects.toThrow(/produced no index\.html[\s\S]*relative to the app directory/)
  })

  it('stops on a failing command, and says which', async () => {
    await expect(buildSite(siteFor({ command: 'exit 3', output: 'dist' }), dirs)).rejects.toThrow(/\[demo\] failed \(exit code 3\)/)
  })
})
