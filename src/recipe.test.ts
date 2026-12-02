import { describe, expect, it } from 'vitest'
import { parseRecipe, expandTokens, iconMimeType, iconTarget, isSite, RecipeError, siteServedDir } from './recipe.ts'

const VALID = {
  id: 'freetube',
  name: 'FreeTube',
  port: 8875,
  upstream: {
    repo: 'https://github.com/FreeTubeApp/FreeTube.git',
    ref: 'e910be68e49015a61af9d6de71632ae3bfc65ba0',
    licence: 'AGPL-3.0-or-later'
  },
  build: { command: 'npx webpack', output: 'dist/orivon-electron-web' },
  manifest: 'orivon.json'
}

// What a site never has: nothing to fetch, nothing to patch. A site's own `build` is not among them.
const PORT_ONLY = [
  ['upstream', VALID.upstream],
  ['install', 'npm ci'],
  ['bridge', { file: 'bridge/b.js' }],
  ['extraFiles', []],
  ['hooks', 'hooks.mjs'],
  ['icon', 'icon.png']
] as const

const withField = (path: string, value: unknown): unknown => {
  const copy = structuredClone(VALID) as Record<string, unknown>
  const parts = path.split('.')
  let cursor = copy
  for (const part of parts.slice(0, -1)) cursor = cursor[part] as Record<string, unknown>
  const last = parts[parts.length - 1] as string
  if (value === undefined) delete cursor[last]
  else cursor[last] = value
  return copy
}

describe('parseRecipe', () => {
  it('accepts a minimal valid recipe', () => {
    const recipe = parseRecipe(VALID, 'apps/freetube/recipe.json')
    expect(recipe.id).toBe('freetube')
    expect(isSite(recipe)).toBe(false)
    if (!isSite(recipe)) expect(recipe.upstream.ref).toBe('e910be68e49015a61af9d6de71632ae3bfc65ba0')
  })

  // Every failure names the field. A recipe is the one file a newcomer writes
  // by hand, and "invalid recipe" with no field name is what makes them give up.
  it.each([
    ['id', undefined],
    ['name', undefined],
    ['port', undefined],
    ['upstream', undefined],
    ['upstream.repo', undefined],
    ['upstream.ref', undefined],
    ['upstream.licence', undefined],
    ['build', undefined],
    ['build.command', undefined],
    ['build.output', undefined],
    ['manifest', undefined]
  ])('names the field when %s is missing', (path) => {
    expect(() => parseRecipe(withField(path, undefined), 'r.json')).toThrow(RecipeError)
    expect(() => parseRecipe(withField(path, undefined), 'r.json')).toThrow(path)
  })

  it('rejects an id that is not a safe directory name', () => {
    for (const bad of ['../escape', 'Has Space', 'UPPER', '', 'a/b']) {
      expect(() => parseRecipe(withField('id', bad), 'r.json')).toThrow(/id/)
    }
  })

  // A branch or tag makes the build unreproducible: the same recipe produces a
  // different app tomorrow, and a port that worked cannot be shown to still work.
  it('rejects an upstream ref that is not a full commit sha', () => {
    for (const bad of ['main', 'v0.25.3', 'e910be6', 'HEAD', 'e910be68e49015a61af9d6de71632ae3bfc65bag']) {
      expect(() => parseRecipe(withField('upstream.ref', bad), 'r.json')).toThrow(/ref/)
    }
  })

  it('rejects a non-https upstream repo', () => {
    for (const bad of ['git@github.com:a/b.git', 'http://x/y.git', 'file:///tmp/x']) {
      expect(() => parseRecipe(withField('upstream.repo', bad), 'r.json')).toThrow(/repo/)
    }
  })

  it('rejects a port outside the unprivileged range', () => {
    for (const bad of [0, 80, 1023, 70000, 8875.5, -1]) {
      expect(() => parseRecipe(withField('port', bad), 'r.json')).toThrow(/port/)
    }
  })

  // `output`, `manifest` and every other path is joined onto a directory we
  // own. One that climbs out writes into the repository, or worse.
  it('rejects paths that escape their base', () => {
    expect(() => parseRecipe(withField('build.output', '../../etc'), 'r.json')).toThrow(/output/)
    expect(() => parseRecipe(withField('manifest', '/etc/passwd'), 'r.json')).toThrow(/manifest/)
  })

  // The build removes `build.output` before it runs, so the source root itself is never a valid value.
  it('rejects a build.output that names the source root', () => {
    for (const output of ['.', './', '']) {
      expect(() => parseRecipe(withField('build.output', output), 'r.json')).toThrow(/output/)
    }
  })

  it('defaults entry to index.html and bridge injection to head-first', () => {
    const recipe = parseRecipe(withField('bridge', { file: 'bridge/b.js' }), 'r.json')
    expect(recipe.entry).toBe('index.html')
    expect(recipe.bridge?.inject).toBe('head-first')
  })

  it('rejects an unknown top-level key rather than ignoring it', () => {
    expect(() => parseRecipe(withField('bulid', {}), 'r.json')).toThrow(/bulid/)
  })

  it('accepts an eth name and leaves it off when absent', () => {
    expect(parseRecipe(withField('eth', 'freetube.eth'), 'r.json').eth).toBe('freetube.eth')
    expect(parseRecipe(withField('eth', 'freetube.orivonstack.eth'), 'r.json').eth).toBe('freetube.orivonstack.eth')
    expect(parseRecipe(VALID, 'r.json').eth).toBeUndefined()
  })

  // A PAC steers by this string verbatim, so the shape a browser can type is
  // the only shape accepted -- lowercase labels, nothing upstream's
  // "supported TLDs" list would need to grow for.
  it('rejects an eth name that is not lowercase labels plus ".eth"', () => {
    for (const bad of ['freetube', 'FreeTube.eth', 'free tube.eth', 'a..eth', '-a.b.eth', 'a.-b.eth', 'a,b.eth', 'freetube.com', '.eth', 'freetube.eth.evil.com']) {
      expect(() => parseRecipe(withField('eth', bad), 'r.json')).toThrow(/eth/)
    }
  })
})

describe('parseRecipe release rules', () => {
  const upstreamOf = (value: unknown): unknown => {
    const recipe = parseRecipe(value, 'r.json')
    return isSite(recipe) ? undefined : recipe.upstream
  }

  it('are optional, and kept as written', () => {
    expect(upstreamOf(VALID)).not.toHaveProperty('tagPattern')
    expect(upstreamOf(withField('upstream.tagPattern', '^v\\d+\\.\\d+\\.\\d+-beta$'))).toMatchObject({ tagPattern: '^v\\d+\\.\\d+\\.\\d+-beta$' })
    expect(upstreamOf(withField('upstream.prerelease', true))).toMatchObject({ prerelease: true })
  })

  it('refuse a pattern that is not a regular expression, and a prerelease that is not true, naming the field', () => {
    expect(() => parseRecipe(withField('upstream.tagPattern', '(['), 'r.json')).toThrow(/upstream\.tagPattern.*regular expression/)
    expect(() => parseRecipe(withField('upstream.prerelease', false), 'r.json')).toThrow(/upstream\.prerelease.*true/)
  })
})

describe('parseRecipe icon', () => {
  it('is optional, and a port\'s icon is the path in the clone as written', () => {
    expect('icon' in parseRecipe(VALID, 'r.json')).toBe(false)
    const recipe = parseRecipe(withField('icon', '_icons/iconColor.png'), 'r.json')
    expect(isSite(recipe) ? undefined : recipe.icon).toBe('_icons/iconColor.png')
  })

  it('names where the icon lands and what type its link carries', () => {
    expect(iconTarget({ id: 'freetube', icon: '_icons/iconColor.PNG' })).toBe('orivon/freetube-icon.png')
    expect(iconTarget({ id: 'x', icon: 'dir.d/icon' })).toBe('orivon/x-icon')
    expect(iconMimeType('a.jpg')).toBe('image/jpeg')
    expect(iconMimeType('a.ico')).toBe('image/x-icon')
    expect(iconMimeType('a.webp')).toBe('image/webp')
    expect(iconMimeType('a.svg')).toBe('image/svg+xml')
  })

  // A page naming a file the capture cannot read shows a globe with nothing
  // logged, so the recipe is where it is refused.
  it('refuses a file that is not an image the favicon capture reads, naming the field', () => {
    expect(() => parseRecipe(withField('icon', 'static/logo.pdf'), 'r.json')).toThrow(/icon.*favicon capture/)
    expect(() => parseRecipe(withField('icon', 'static/logo'), 'r.json')).toThrow(/icon.*favicon capture/)
    expect(parseRecipe(withField('icon', 'static/logo.svg'), 'r.json')).toMatchObject({ icon: 'static/logo.svg' })
  })

  it('stays inside the clone, like every other path', () => {
    expect(() => parseRecipe(withField('icon', '../x.png'), 'r.json')).toThrow(/icon.*climb/)
    expect(() => parseRecipe(withField('icon', '/etc/x.png'), 'r.json')).toThrow(/icon.*relative/)
  })
})

describe('parseRecipe with a site', () => {
  const SITE = { id: 'demo', name: 'Demo', port: 8890, site: 'site', manifest: 'orivon.json' }

  it('accepts a site in place of upstream and build', () => {
    const recipe = parseRecipe({ ...SITE, eth: 'demo.eth' }, 'r.json')
    expect(isSite(recipe)).toBe(true)
    if (isSite(recipe)) expect(recipe.site).toBe('site')
    expect(recipe.entry).toBe('index.html')
    expect(recipe.extraFiles).toEqual([])
    expect(recipe.eth).toBe('demo.eth')
  })

  it('still names upstream when neither it nor a site is given', () => {
    const { site: _site, ...neither } = SITE
    expect(() => parseRecipe(neither, 'r.json')).toThrow(/upstream.*site/)
  })

  it('serves the site folder itself when it has no build', () => {
    const recipe = parseRecipe(SITE, 'r.json')
    expect(recipe).not.toHaveProperty('build')
    expect(isSite(recipe) ? siteServedDir(recipe) : undefined).toBe('site')
  })

  // A site is served as it is written, or as its own build writes it. A bridge
  // or an upstream beside it would be a setting that silently does nothing, the
  // same reason an unknown key is an error rather than ignored.
  it.each(PORT_ONLY)('rejects %s beside a site', (key, value) => {
    expect(() => parseRecipe({ ...SITE, [key]: value }, 'r.json')).toThrow(new RegExp(`${key}.*site`))
  })

  it('rejects a site path that escapes the app directory', () => {
    expect(() => parseRecipe({ ...SITE, site: '../freetube' }, 'r.json')).toThrow(/site/)
    expect(() => parseRecipe({ ...SITE, site: '/srv/www' }, 'r.json')).toThrow(/site/)
  })

  it('rejects `also` in a site\'s build: a second command is written in the first', () => {
    expect(() => parseRecipe({ ...SITE, build: { command: 'a', output: 'dist', also: ['b'] } }, 'r.json')).toThrow(/build\.also.*not a recipe field/)
  })
})

describe('parseRecipe with a site that has a build', () => {
  const BUILT = { id: 'demo', name: 'Demo', port: 8890, site: 'src', build: { command: 'npx vite build', output: 'dist' }, manifest: 'orivon.json' }

  it('keeps site as the source and serves build.output in its place', () => {
    const recipe = parseRecipe(BUILT, 'r.json')
    expect(isSite(recipe)).toBe(true)
    if (!isSite(recipe)) return
    expect(recipe.site).toBe('src')
    expect(recipe.build).toEqual({ command: 'npx vite build', output: 'dist' })
    expect(siteServedDir(recipe)).toBe('dist')
    expect(recipe.extraFiles).toEqual([])
  })

  it('is still a site for the rest of the recipe: a hint without an official URL, and a website', () => {
    expect(parseRecipe({ ...BUILT, hint: { tier: 1, name: 'Demo' } }, 'r.json').hint).toEqual({ tier: 1, name: 'Demo' })
    expect(() => parseRecipe({ ...BUILT, hint: { tier: 1, name: 'Demo', officialUrl: 'https://demo.example/' } }, 'r.json')).toThrow(/hint\.officialUrl.*site/)
    expect(parseRecipe({ ...BUILT, website: true }, 'r.json').website).toBe(true)
  })

  it.each(PORT_ONLY)('still rejects %s beside a site with a build', (key, value) => {
    expect(() => parseRecipe({ ...BUILT, [key]: value }, 'r.json')).toThrow(new RegExp(`${key}.*site`))
  })

  it.each(['command', 'output'])('names build.%s when it is missing or empty', (field) => {
    for (const value of [undefined, '', '  ']) {
      const build = { ...BUILT.build, [field]: value }
      expect(() => parseRecipe({ ...BUILT, build }, 'r.json')).toThrow(new RegExp(`build\\.${field}`))
    }
  })

  it('names the field of a build that is not an object, or carries a field a site build does not have', () => {
    expect(() => parseRecipe({ ...BUILT, build: 'npx vite build' }, 'r.json')).toThrow(/build.*must be an object/)
    expect(() => parseRecipe({ ...BUILT, build: { ...BUILT.build, install: 'npm ci' } }, 'r.json')).toThrow(/build\.install.*command, output/)
  })

  // The output is emptied before every build, and it is read relative to the app directory.
  it.each(['.', './', '', '..', '../x', 'a/../..', '/abs', 'C:\\out', 'dist/../..'])('refuses build.output %j before anything is emptied', (output) => {
    expect(() => parseRecipe({ ...BUILT, build: { ...BUILT.build, output } }, 'r.json')).toThrow(/build\.output/)
  })

  it.each([
    ['src', 'the site folder itself'],
    ['./src/', 'the site folder spelled with a dot and a slash'],
    ['SRC', 'the site folder in another case'],
    ['src\\', 'the site folder with a backslash'],
    ['src/dist', 'a folder inside the site folder']
  ])('refuses build.output %j: %s', (output) => {
    expect(() => parseRecipe({ ...BUILT, build: { ...BUILT.build, output } }, 'r.json')).toThrow(/build\.output.*apart from "site"/)
  })

  it('refuses a build.output that holds the site folder, which emptying it would delete', () => {
    const nested = { ...BUILT, site: 'web/src' }
    expect(() => parseRecipe({ ...nested, build: { ...BUILT.build, output: 'web' } }, 'r.json')).toThrow(/build\.output.*apart from "site"/)
    expect(() => parseRecipe({ ...nested, site: '.' }, 'r.json')).toThrow(/build\.output.*apart from "site"/)
  })

  it('accepts an output that only shares a name prefix with the site folder, or sits beside it', () => {
    for (const [site, output] of [['src', 'src-dist'], ['src', 'dist/web'], ['web/src', 'web/dist'], ['site', 'build']]) {
      const recipe = parseRecipe({ ...BUILT, site, build: { ...BUILT.build, output } }, 'r.json')
      expect(isSite(recipe) ? siteServedDir(recipe) : undefined).toBe(output)
    }
  })
})

describe('parseRecipe hint', () => {
  const HINT = { tier: 2, name: 'FreeTube', officialUrl: 'https://freetubeapp.io/' }
  const SITE = { id: 'demo', name: 'Demo', port: 8890, site: 'site', manifest: 'orivon.json' }

  it('keeps a hint beside upstream, with its optional lines', () => {
    const hint = { ...HINT, text: 'One line.', notice: 'Another.' }
    expect(parseRecipe(withField('hint', hint), 'r.json').hint).toEqual(hint)
  })

  it('has no hint when the recipe names none', () => {
    expect(parseRecipe(VALID, 'r.json').hint).toBeUndefined()
  })

  it('accepts a tier 1 hint on a site, which has no official build to link', () => {
    expect(parseRecipe({ ...SITE, hint: { tier: 1, name: 'Demo' } }, 'r.json').hint).toEqual({ tier: 1, name: 'Demo' })
  })

  it.each([
    ['hint.tier', undefined],
    ['hint.name', undefined],
    ['hint.officialUrl', undefined]
  ])('names the field when %s is missing from a port', (path) => {
    const value = path.split('.')[1] as string
    const hint = { ...HINT } as Record<string, unknown>
    delete hint[value]
    expect(() => parseRecipe(withField('hint', hint), 'r.json')).toThrow(path)
  })

  it('accepts only tier 1 and tier 2', () => {
    for (const bad of [0, 3, '2', null, 1.5]) {
      expect(() => parseRecipe(withField('hint', { ...HINT, tier: bad }), 'r.json')).toThrow(/hint\.tier/)
    }
  })

  it('wants an https official URL', () => {
    for (const bad of ['http://x.example/', 'javascript:alert(1)', 'freetubeapp.io', 'orivon:open?u=x']) {
      expect(() => parseRecipe(withField('hint', { ...HINT, officialUrl: bad }), 'r.json')).toThrow(/hint\.officialUrl/)
    }
  })

  it('refuses an official URL in a site recipe', () => {
    expect(() => parseRecipe({ ...SITE, hint: { tier: 1, name: 'Demo', officialUrl: 'https://demo.example/' } }, 'r.json')).toThrow(/hint\.officialUrl.*site/)
  })

  it('needs no official URL when upstream is a library the app is built on, and refuses one', () => {
    const library = withField('upstream.library', true) as Record<string, unknown>
    const parsed = parseRecipe({ ...library, hint: { tier: 2, name: 'Demo' } }, 'r.json')
    expect(parsed.hint).toEqual({ tier: 2, name: 'Demo' })
    expect(isSite(parsed) ? undefined : parsed.upstream.library).toBe(true)
    expect(() => parseRecipe({ ...library, hint: HINT }, 'r.json')).toThrow(/hint\.officialUrl.*upstream\.library/)
  })

  it('takes upstream.library only as true', () => {
    expect(() => parseRecipe(withField('upstream.library', false), 'r.json')).toThrow(/upstream\.library/)
    const port = parseRecipe(VALID, 'r.json')
    expect(isSite(port) ? undefined : port.upstream).not.toHaveProperty('library')
  })

  it('takes website only as true, and refuses a bridge beside it', () => {
    const site = parseRecipe({ ...VALID, website: true }, 'r.json')
    expect(site.website).toBe(true)
    expect(parseRecipe(VALID, 'r.json')).not.toHaveProperty('website')
    expect(() => parseRecipe({ ...VALID, website: false }, 'r.json')).toThrow(/website.*must be true/)
    expect(() => parseRecipe({ ...VALID, website: true, bridge: { file: 'b.js' } }, 'r.json')).toThrow(/bridge.*cannot sit beside "website"/)
  })

  it('refuses a line too long for a corner', () => {
    expect(() => parseRecipe(withField('hint', { ...HINT, text: 'x'.repeat(281) }), 'r.json')).toThrow(/hint\.text/)
    expect(() => parseRecipe(withField('hint', { ...HINT, notice: 'x'.repeat(281) }), 'r.json')).toThrow(/hint\.notice/)
  })

  it('names an unknown hint field instead of ignoring it', () => {
    expect(() => parseRecipe(withField('hint', { ...HINT, tire: 2 }), 'r.json')).toThrow(/hint\.tire.*not a recipe field/)
  })
})

describe('expandTokens', () => {
  const dirs = { recipe: '/repo/apps/ft', source: '/repo/out/ft/source', static: '/repo/out/ft/static' }

  it('substitutes every known token', () => {
    expect(expandTokens('npx webpack --config {recipe}/w.cjs', dirs))
      .toBe("npx webpack --config '/repo/apps/ft'/w.cjs")
    expect(expandTokens('cp {source}/a {static}/b', dirs))
      .toBe("cp '/repo/out/ft/source'/a '/repo/out/ft/static'/b")
  })

  it('quotes a directory, so a space or a quote in the checkout path stays one argument', () => {
    expect(expandTokens('node {recipe}/x.mjs', { ...dirs, recipe: String.raw`C:\Users\Jo O'Neil\apps\ft` }))
      .toBe(String.raw`node 'C:\Users\Jo O'\''Neil\apps\ft'/x.mjs`)
  })

  it('throws on an unknown token rather than leaving it in the command', () => {
    expect(() => expandTokens('rm -rf {oout}/x', dirs)).toThrow(/oout/)
  })
})
