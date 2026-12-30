import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ECDSA, kindOf, KEY_LISTS, parsePath, pathText, SCHNORR, servedPath, servedUnder } from '../site/account/key-list.js'
import { browserAvailable, browserModule, NEEDS_BROWSER } from './support/browser.ts'

const manifest = JSON.parse(readFileSync(new URL('../orivon.json', import.meta.url), 'utf8'))
const descriptors: Array<{ algorithm: { scheme: string }, key: { keyList: string[] } }> = manifest.integrations[0].descriptors

/** Every path, and every leading part of one, that can be told apart by what the key lists are made of: each position's tokens from a few that fit and a few that do not. */
function paths (): string[] {
  const tokens = [["44'", "49'", "84'", "86'", "45'", '44', '84'], ["60'", "0'", "1'", "2'", '0', '1'], ["0'", "1'", '0', '1'], ['0', '1', '2', "0'"], ['0', '5', '2147483647', '2147483648', "5'"], ['0', '3']]
  const found = new Set<string>(['m', 'm/', 'm/44', 'm/44h/0', 'x/44\'', 'm/00', "m/44'/60'/0'/0/00", "m/84'/0'/0'/0/5/0/0"])
  let level = ['m']
  for (const options of tokens) {
    level = level.flatMap((path) => options.map((token) => `${path}/${token}`))
    for (const path of level) found.add(path)
  }
  return [...found]
}

describe('the key lists this host serves', () => {
  it('are the manifest\'s own, scheme by scheme, in the same order', () => {
    const declared: Record<string, string[]> = Object.fromEntries(descriptors.map((descriptor) => [descriptor.algorithm.scheme, descriptor.key.keyList]))
    expect(KEY_LISTS).toEqual(declared)
  })

  it('answer as the browser\'s reading of the same lists does, for every path the lists are made of', async ({ skip }) => {
    skip(!browserAvailable, NEEDS_BROWSER)
    const { keyListMatches } = await browserModule<{ keyListMatches: (list: readonly string[], path: string) => boolean }>('wallet/key-list.ts')
    const all = paths()
    expect(all.length).toBeGreaterThan(5000)
    let served = 0
    for (const path of all) {
      for (const scheme of [ECDSA, SCHNORR] as const) {
        const expected = keyListMatches(KEY_LISTS[scheme] as string[], path)
        expect(servedPath(scheme, path), `${scheme} ${path}`).toBe(expected)
        if (expected) served += 1
      }
    }
    expect(served).toBeGreaterThan(50)
  })

  it('parse a path as the browser does, and write it back as it was', async ({ skip }) => {
    skip(!browserAvailable, NEEDS_BROWSER)
    const { parsePath: browserParse } = await browserModule<{ parsePath: (path: string) => Array<{ index: number, hardened: boolean }> | null }>('wallet/key-list.ts')
    for (const path of paths()) {
      const ours = parsePath(path)
      const theirs = browserParse(path)
      expect(ours, path).toEqual(theirs)
      if (ours !== null) expect(pathText(ours)).toBe(path)
    }
    expect(parsePath('m/' + '0/'.repeat(254) + '0')).not.toBeNull()
    expect(parsePath('m/' + '0/'.repeat(255) + '0')).toBeNull()
  })
})

describe('what a key can serve under the lists', () => {
  it('is a path the lists reach by unhardened steps and no others, as a search of every such step finds', () => {
    const tails = ['', '/0', '/1', '/5', '/0/0', '/0/5', '/1/0', '/5/5', '/1/1', '/5/0']
    let under = 0
    for (const path of paths()) {
      if (parsePath(path) === null) continue
      const reaches = tails.some((tail) => servedPath(ECDSA, path + tail))
      expect(servedUnder(ECDSA, path), path).toBe(reaches)
      if (reaches) under += 1
    }
    expect(under).toBeGreaterThan(50)
  })

  it('takes the account-level keys a device gives, and the keys below them, and not what is not derivable from a public key', () => {
    for (const path of ["m/44'/60'/0'", "m/44'/60'/0'/0", "m/44'/60'/0'/0/7", "m/84'/0'/0'", "m/84'/1'/0'/1", "m/49'/0'/0'", "m/44'/0'/0'", "m/86'/1'/0'/0/3"]) expect(servedUnder(ECDSA, path), path).toBe(true)
    for (const path of ['m', "m/44'", "m/44'/60'", "m/44'/60'/1'", "m/84'/2'/0'", "m/84'/0'/1'", "m/45'", "m/48'/0'/0'/1'", "m/84'/0'/0'/2", "m/44'/501'/0'", "m/44'/60'/0'/0'"]) expect(servedUnder(ECDSA, path), path).toBe(false)
    expect(servedUnder(SCHNORR, "m/86'/0'/0'")).toBe(true)
    expect(servedUnder(SCHNORR, "m/84'/0'/0'")).toBe(false)
    expect(servedUnder('secp256k1-other', "m/84'/0'/0'")).toBe(false)
  })

  it('names what a key at a path serves by its purpose and coin type', () => {
    expect(kindOf("m/44'/60'/0'")).toBe('ethereum')
    expect([44, 49, 84, 86].map((purpose) => kindOf(`m/${String(purpose)}'/0'/0'`))).toEqual(['pkh', 'sh(wpkh)', 'wpkh', 'tr'])
    expect(kindOf("m/84'/1'/0'")).toBe('wpkh')
    for (const path of ['m', "m/44'", "m/84'/2'/0'", "m/45'/0'/0'", "m/44/60'/0'", "m/84'/0/0'", "m/49'/60'/0'", 'nonsense']) expect(kindOf(path), path).toBeNull()
  })
})
