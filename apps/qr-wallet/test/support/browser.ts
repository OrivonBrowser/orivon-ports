// The browser's own code, loaded from the Orivon checkout named by `ORIVON_MVP_ROOT`: no default, because a path to a checkout on one
// machine is no path on another. A test that needs it skips with `NEEDS_BROWSER` as its reason when the variable is unset or names no checkout.
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const named = process.env['ORIVON_MVP_ROOT']

export const mvpRoot = named === undefined || named === '' ? '' : resolve(named)

/**
 * Whether `ORIVON_MVP_ROOT` names an Orivon checkout laid out as these tests read it: the wallet's triage, and the coin library and the wallet
 * package under `src/packages/`. A checkout that keeps the coins' code elsewhere is one these tests cannot load, so it counts as no browser.
 */
export const browserAvailable = mvpRoot !== '' && [['wallet', 'triage.ts'], ['packages', 'coin-lib', 'keys', 'hd.ts'], ['packages', 'wallet', 'eth', 'crypto.ts']].every((parts) => existsSync(join(mvpRoot, 'src', ...parts)))

/** Why a test that needs the browser was skipped. */
export const NEEDS_BROWSER = 'needs the Orivon browser: set ORIVON_MVP_ROOT to a checkout of it (this run has none, so the tests that load its code are skipped)'

if (!browserAvailable) console.warn(`ORIVON_MVP_ROOT is ${mvpRoot === '' ? 'not set' : `set to ${mvpRoot}, which holds no Orivon checkout of the layout these tests read`}: ${NEEDS_BROWSER}`)

/** A module of the browser, by its path below `src/` (`wallet/triage.ts`, `packages/coin-lib/keys/hd.ts`). */
export async function browserModule<T = Record<string, unknown>> (path: string): Promise<T> {
  return await import(pathToFileURL(join(mvpRoot, 'src', path)).href) as T
}
