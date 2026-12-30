// The files an app vendors, as absolute paths, for the guards that keep our own source readable (size, leading comments).
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** A name with no directory part: a vendored file sits directly in `site/vendor/` beside the `SOURCES.json` that lists it. */
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Every name in `files` of an `apps/<app>/site/vendor/SOURCES.json`. The app's `tools/vendor.mjs --check` rebuilds each
 * one from pinned packages and fails on a byte of difference, so these files are the libraries' code, unminified so that a
 * reader can audit them, and the limits on how long our own files are and how they open do not apply to them. A
 * `SOURCES.json` that is missing or does not parse exempts nothing.
 */
export async function vendoredFiles (root: string): Promise<Set<string>> {
  const found = new Set<string>()
  for (const app of await readdir(join(root, 'apps')).catch(() => [])) {
    const directory = join(root, 'apps', app, 'site', 'vendor')
    try {
      const listed: unknown = (JSON.parse(await readFile(join(directory, 'SOURCES.json'), 'utf8')) as { files?: unknown }).files
      if (typeof listed !== 'object' || listed === null) continue
      for (const name of Object.keys(listed)) if (FILE_NAME.test(name)) found.add(join(directory, name))
    } catch {
      continue
    }
  }
  return found
}
