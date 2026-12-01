// What an app's esbuild config repeats from every other app that bundles
// code for the Orivon shim: loading the plugin of the `@orivon/shim` package,
// stamping an install tree, gating a bundle on the inputs it holds, and saying what went wrong.
// Which modules a port refuses, which inputs it requires and why, and how it
// rewrites upstream's text stay in the app.
//
// ES module, imported by relative path from `apps/<id>/esbuild.orivon.config.mjs`
// (and from the `bridge/` files its tests cover): the config runs inside the
// app's clone, where a bare specifier would resolve against upstream's
// node_modules. Like webpack-kit.cjs, each call throws when the shape it
// depends on is gone, so a bundle never quietly differs from the one meant.

import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const SHIM_PACKAGE = '@orivon/shim'

/**
 * The directory the installed `@orivon/shim` package sits in. It is looked up from this file, never from the
 * app's clone, so every build takes the shim this repository installed, whatever its working directory. A
 * checkout of orivon-shim installed into the dependency (`npm install <path>`) is found the same way.
 */
export function shimRoot (specifier = SHIM_PACKAGE) {
  try {
    return dirname(fileURLToPath(import.meta.resolve(`${specifier}/package.json`)))
  } catch {
    throw new Error(`${specifier} is not installed: run \`npm install\` in this repository (the shim is its devDependency)`)
  }
}

/**
 * The shim bundler plugin module of `@orivon/shim`. Throws when the package is not installed, and when its
 * main export no longer provides `orivonShimPlugin`.
 */
export async function loadShimPlugin (specifier = SHIM_PACKAGE) {
  shimRoot(specifier)
  const plugin = await import(specifier)
  if (typeof plugin.orivonShimPlugin !== 'function') {
    throw new Error(`${specifier} no longer exports orivonShimPlugin: its shim bundler changed shape`)
  }
  return plugin
}

const posix = (path) => path.split(sep).join('/')
const inside = (root, path) => { const to = relative(root, path); return to !== '' && !to.startsWith('..') && !isAbsolute(to) }
const realOf = (path) => { try { return realpathSync(path) } catch { return resolve(path) } }
/** `namespace:path`, with the namespace esbuild gives a path no file holds; a drive letter is not one. */
const NAMESPACED = /^([A-Za-z][\w-]+):(.*)$/s

/**
 * `text`, an unminified esbuild bundle, with the path of every input that sits outside `cwd` written from the
 * checkout it is in (`orivon-ports/node_modules/x/index.js`) instead of from where that checkout is. esbuild names
 * each module twice, in the comment above it and in the key of its wrapper, and a plugin may name a module of
 * its own namespace by absolute path; so the same sources made bytes that depended on the directories they were
 * built in.
 * `inputs` are the metafile's input paths, which are what esbuild prints; `roots` are `[name, directory]`
 * pairs. An input outside `cwd` and every root throws, and so does a root still named in the result: a
 * bundle with the place it was built in left in it is not one anybody else can reproduce.
 */
export function stablePaths (text, inputs, { cwd, roots }) {
  const bases = roots.map(([name, dir]) => [name, realOf(dir)]).sort((a, b) => b[1].length - a[1].length)
  const home = realOf(cwd)
  const stray = []
  let stable = text
  for (const input of new Set(inputs)) {
    const namespaced = NAMESPACED.exec(input)
    // A namespaced name that is not an absolute path names no place on this machine (the shim names its require()
    // wrappers by their place in the package), and resolving it against the working directory would invent one.
    if (namespaced !== null && !isAbsolute(namespaced[2])) continue
    const prefix = namespaced === null ? '' : `${namespaced[1]}:`
    const path = realOf(namespaced === null ? resolve(cwd, input) : namespaced[2])
    if (namespaced !== null || !inside(home, path)) {
      const root = namespaced !== null && inside(home, path) ? ['source', home] : bases.find(([, dir]) => inside(dir, path))
      if (root === undefined) { stray.push(input); continue }
      const named = `${prefix}${root[0]}/${posix(relative(root[1], path))}`
      stable = stable.replaceAll(`// ${input}\n`, `// ${named}\n`).replaceAll(`${JSON.stringify(input)}(`, `${JSON.stringify(named)}(`)
    }
  }
  if (stray.length > 0) {
    throw new Error(`the bundle holds ${stray.slice(0, 3).join(', ')}${stray.length > 3 ? ` and ${String(stray.length - 3)} more` : ''}, outside the clone and the checkouts ${roots.map(([name]) => name).join(' and ')}: its paths would depend on where that sits`)
  }
  for (const [name, dir] of [...bases, ['source', home]]) {
    const where = [dir, JSON.stringify(dir).slice(1, -1), posix(dir)].find((form) => stable.includes(form))
    if (where !== undefined) throw new Error(`the bundle still names ${where} (${name}): the place it was built in is left in its bytes`)
    const away = posix(relative(home, dir))
    if (/[^./]/.test(away) && stable.includes(`${away}/`)) throw new Error(`the bundle still names ${away}/ (${name}): the place it was built in is left in its bytes`)
  }
  return stable
}

/**
 * An esbuild plugin that rewrites each output file with `stablePaths`, after esbuild has written it. Last in
 * `plugins`; it turns `metafile` on and needs `write` left on. By default the roots are the installed shim
 * package (`shimRoot`, named `orivon-shim`) and this repository, where npm puts the shim's own dependencies, so
 * a node-launch bundle is the same bytes on a runner, a server and a laptop, and `orivon-port verify` can say
 * MATCH anywhere.
 */
export function stableBundlePaths ({ shimDir = shimRoot(), repoRoot = REPO_ROOT } = {}) {
  return {
    name: 'orivon-stable-bundle-paths',
    setup (build) {
      if (build.initialOptions.write === false) throw new Error('stableBundlePaths rewrites the files esbuild wrote: leave `write` on')
      build.initialOptions.metafile = true
      const cwd = build.initialOptions.absWorkingDir ?? process.cwd()
      build.onEnd(async (result) => {
        if (result.errors.length > 0 || result.metafile === undefined) return
        const roots = [['orivon-shim', shimDir], ['orivon-ports', repoRoot]]
        for (const output of Object.keys(result.metafile.outputs)) {
          const file = resolve(cwd, output)
          if (file.endsWith('.map')) continue
          const text = await readFile(file, 'utf8')
          const stable = stablePaths(text, Object.keys(result.metafile.inputs), { cwd, roots })
          if (stable !== text) await writeFile(file, stable)
        }
      })
    }
  }
}

/**
 * A hex digest over each file's name and bytes, in name order, `length`
 * characters long. A name and a body cannot trade bytes, because each is
 * length-prefixed. `entries` is `[name, bytes][]`; the length is the app's,
 * since it is part of the paths the app's own bundle names.
 */
export function stampOf (entries, length) {
  if (!Number.isInteger(length) || length < 1 || length > 64) throw new Error(`stampOf needs a length from 1 to 64, got ${String(length)}`)
  const hash = createHash('sha256')
  for (const [name, bytes] of [...entries].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    hash.update(`${name}\0${String(bytes.length)}\0`)
    hash.update(bytes)
  }
  return hash.digest('hex').slice(0, length)
}

/** Each `[name, path]` read once, as `[name, bytes]` in name order: the files an install tree is stamped from. */
export async function readFiles (sources) {
  const files = []
  for (const [name, path] of sources) files.push([name, await readFile(path)])
  return files.sort((a, b) => (a[0] < b[0] ? -1 : 1))
}

/**
 * What is wrong with a bundle, from its metafile's input paths (relative to
 * the clone, posix). Each `required` is `{path, why}` and each `forbidden`
 * `{prefix, why}`; the `why` is what a person reads when the gate fails, so it
 * names what the input proves or what refused it. Empty when the bundle can run.
 */
export function checkMetafile (inputs, { required, forbidden }) {
  const problems = []
  const present = new Set(inputs)
  for (const { path, why } of required) {
    if (!present.has(path)) problems.push(`the bundle is missing ${path}: ${why}`)
  }
  for (const { prefix, why } of forbidden) {
    const found = inputs.find((path) => path.startsWith(prefix))
    if (found !== undefined) problems.push(`the bundle holds ${found}: ${why}`)
  }
  return problems
}

const UNMAPPED = /^'([^']+)' is a Node builtin the Orivon shim has no module for \(imported from ([^)]+)\)/

/**
 * The builtins the shim has no module for, and who imports each, from the
 * texts of esbuild's errors. The plugin fails the build on each one; this is
 * the list a person reads to see what is left to build in the shim.
 */
export function unmappedBuiltins (errorTexts) {
  const found = new Map()
  for (const text of errorTexts) {
    const match = UNMAPPED.exec(text)
    if (match === null) continue
    found.set(match[1], [...(found.get(match[1]) ?? []), match[2]])
  }
  return found
}

/** esbuild's warnings, one line each. */
export function printWarnings (result) {
  for (const warning of result.warnings) {
    const at = warning.location === null || warning.location === undefined ? '' : ` (${warning.location.file}:${String(warning.location.line)})`
    console.warn(`warning: ${warning.text}${at}`)
  }
}

/**
 * What a failed build prints: the shim's missing builtins as a list of who
 * imports them (`relativeTo` shortens the importers), then every other error
 * esbuild collected, or the thrown message when it collected none. The caller
 * exits.
 */
export function printBuildFailure (error, relativeTo = (path) => path) {
  const texts = (error.errors ?? []).map((entry) => entry.text)
  const builtins = unmappedBuiltins(texts)
  if (builtins.size > 0) {
    console.error('The Orivon shim has no module for these Node builtins (@orivon/shim: src/shim/module-map.ts):')
    for (const [specifier, importers] of builtins) {
      console.error(`  ${specifier}, imported by ${[...new Set(importers.map(relativeTo))].join(', ')}`)
    }
  }
  for (const text of texts) if (unmappedBuiltins([text]).size === 0) console.error(text)
  if (texts.length === 0) console.error(error instanceof Error ? error.message : error)
}
