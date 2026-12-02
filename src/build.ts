import { execFile } from 'node:child_process'
import { access, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { PortRecipe, RecipeDirs, SiteRecipe } from './recipe.ts'
import { expandTokens } from './recipe.ts'
import { run } from './exec.ts'
import { markBuilt } from './build-dir.ts'
import { recipeDigest, writeState } from './state.ts'

const execFileAsync = promisify(execFile)

/**
 * Where the build writes, which `buildApp` deletes before every build. Only a
 * directory strictly inside the root qualifies (the source tree of a port, the
 * app directory of a site): an empty, `.`, `..`, absolute or climbing
 * `build.output` would otherwise delete the root, its parent, or anything the
 * process can reach.
 */
export function outputDirectory (source: string, output: string, id: string, root = 'source tree'): string {
  const base = resolve(source)
  const target = resolve(base, output)
  const inside = relative(base, target)
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error(`[${id}] build.output "${output}" must be a directory inside the ${root}, not the ${root} itself or anything outside it`)
  }
  return target
}

/** A build that reported success without writing the page the recipe serves is a failure here, not a blank page later. */
async function requireEntry (id: string, output: string, entry: string, relativeTo: string): Promise<void> {
  try {
    await access(join(output, entry))
  } catch {
    throw new Error(
      `[${id}] the build reported success but produced no ${entry}\n` +
      `  expected: ${join(output, entry)}\n` +
      `  build.output in the recipe is relative to ${relativeTo} -- check it against what the build actually wrote`
    )
  }
}

/**
 * Runs the app's OWN install and build, in its own tree, through its own
 * toolchain. Nothing here forks or patches the app: a recipe that needs the
 * build to behave differently does it with a wrapper config of its own that
 * requires upstream's, which is why `build.command` can name `{recipe}`.
 * The tree is the clone in `dirs.source`, which sits in the build folder
 * (paths.ts `buildRoot`), not in the checkout; what the build records goes
 * beside `dirs.static`, in the checkout.
 */
export async function buildApp (recipe: PortRecipe, dirs: RecipeDirs): Promise<void> {
  const source = dirs.source
  const output = outputDirectory(source, recipe.build.output, recipe.id)

  // The output directory is what gets published, so a file an earlier build
  // left there would be published too. Every build starts it empty.
  await rm(output, { recursive: true, force: true })

  if (recipe.install !== undefined) await run(expandTokens(recipe.install, dirs), source, recipe.id)
  await run(expandTokens(recipe.build.command, dirs), source, recipe.id)
  for (const extra of recipe.build.also ?? []) await run(expandTokens(extra, dirs), source, recipe.id)

  await requireEntry(recipe.id, output, recipe.entry, 'the source root')

  const builtAt = new Date().toISOString()
  await markBuilt(dirname(source), builtAt)
  await writeState(dirname(dirs.static), {
    builtFromRef: recipe.upstream.ref,
    builtAt,
    ...(recipe.upstream.library === true ? { builtFromRecipe: await recipeDigest(dirs.recipe) } : {})
  })
}

/** The first file git tracks under `dir`, or undefined: none, or `appDir` is in no git checkout. */
async function trackedFileUnder (appDir: string, dir: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', appDir, 'ls-files', '-z', '--', relative(appDir, dir)])
    return stdout.split('\0').find((file) => file !== '')
  } catch {
    return undefined
  }
}

/**
 * A site's own build, for one written as many modules: its command runs in the
 * app directory and writes `build.output`, which is emptied first like a port's.
 * Unlike a port's, that directory sits in this repository, so one holding a
 * tracked file (the build's own script in `build/`, a test) is refused rather
 * than emptied. There is no clone and no build state to record: a site is
 * prepared on every run, so nothing here is compared with a later one.
 */
export async function buildSite (recipe: SiteRecipe, dirs: RecipeDirs): Promise<void> {
  if (recipe.build === undefined) return
  const output = outputDirectory(dirs.recipe, recipe.build.output, recipe.id, 'app directory')
  const tracked = await trackedFileUnder(dirs.recipe, output)
  if (tracked !== undefined) {
    throw new Error(`[${recipe.id}] build.output "${recipe.build.output}" holds ${tracked}, a file this repository tracks -- it is emptied before every build, so name a folder only the build writes, such as dist`)
  }
  await rm(output, { recursive: true, force: true })
  await run(expandTokens(recipe.build.command, dirs), dirs.recipe, recipe.id)
  await requireEntry(recipe.id, output, recipe.entry, 'the app directory')
}
