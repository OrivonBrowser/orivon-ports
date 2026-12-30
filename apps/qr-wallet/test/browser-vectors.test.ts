import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { createQrAccount } from '../site/account/account.js'
import { ECDSA, KEY_LISTS, kindOf, parsePath, pathText, SCHNORR } from '../site/account/key-list.js'
import { readPairing } from '../site/account/pairing.js'
import { accountStore } from '../site/account/store.js'
import { createDecoder } from '../site/account/ur-codec.js'
import { p2tr, p2wpkh, secp256k1 } from '../site/vendor/bitcoin.js'
import { browserAvailable, browserModule, mvpRoot, NEEDS_BROWSER } from './support/browser.ts'
import { memoryStorage } from './support/memory-storage.ts'
import { ABANDON_SEED, SoftwareDevice } from './support/software-device.ts'
import type { Script } from './support/software-device.ts'

// The keys the browser's own wallet derives from the seeds of its published vectors (BIP-32, BIP-84, BIP-86, NIP-06, the Hardhat and
// ethers.js phrases), against the keys this Account answers after a device is paired from each of the three codes it can show. The
// device here is a seed in software that gives only account-level keys, as a hardware device does; every other path is derived by the
// Account from them. A path no vector can reach is checked the other way: the answer is a refusal, never a key.

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

interface Row {
  readonly source: string
  readonly phrase: string
  readonly passphrase: string
  readonly path: string
  /** The compressed key the vector publishes, or the x-only key of a Taproot vector. */
  readonly publicKey?: string
  readonly xOnly?: string
  readonly address?: string
  readonly format?: string
}

interface BrowserKeys {
  seedFromPhrase: (phrase: string, passphrase?: string) => { seed: Uint8Array } | null
  derivePublicKey: (seed: Uint8Array, path: string) => Uint8Array | null
  keyListMatches: (list: readonly string[], path: string) => boolean
}

const load = (file: string): any => JSON.parse(readFileSync(join(mvpRoot, 'src', file), 'utf8'))

/** Every vector row that names a phrase and a path, once per (phrase, passphrase, path), with what the row publishes. */
function collect (): Row[] {
  const found = new Map<string, Row>()
  const take = (row: Record<string, any>): void => {
    if (typeof row['phrase'] !== 'string' || typeof row['path'] !== 'string') return
    const passphrase = typeof row['passphrase'] === 'string' ? row['passphrase'] : ''
    const key = `${row['phrase'] as string}|${passphrase}|${row['path'] as string}`
    const earlier = found.get(key)
    found.set(key, {
      source: earlier?.source ?? String(row['source']),
      phrase: row['phrase'],
      passphrase,
      path: row['path'],
      ...(earlier ?? {}),
      ...(typeof row['publicKey'] === 'string' ? { publicKey: row['publicKey'] } : {}),
      ...(typeof row['xOnlyPublicKey'] === 'string' ? { xOnly: row['xOnlyPublicKey'] } : {}),
      ...(typeof row['address'] === 'string' ? { address: row['address'] } : {}),
      ...(typeof row['format'] === 'string' ? { format: row['format'] } : {})
    })
  }
  for (const row of load('packages/coin-lib/keys/key-vectors.json').derivations) take(row)
  for (const row of load('standards/coins/eth-0-1.vectors.json').lists) take(row)
  for (const row of load('standards/coins/btc-0-1.vectors.json').addresses) take(row)
  return [...found.values()]
}

const browser = browserAvailable ? await browserModule<BrowserKeys>('packages/coin-lib/keys/mnemonic.ts').then(async (mnemonic) => ({
  ...mnemonic,
  ...(await browserModule<BrowserKeys>('packages/coin-lib/keys/hd.ts')),
  ...(await browserModule<BrowserKeys>('wallet/key-list.ts'))
})) : undefined
const rows = browserAvailable ? collect() : []
const { keccak_256 } = await import('../site/vendor/eth-digest.js') as unknown as { keccak_256: (bytes: Uint8Array) => Uint8Array }

/** The account-level path a key at `path` is derived from: its first three steps when they name a purpose and a coin. */
function accountLevel (path: string): string | null {
  const steps = parsePath(path)
  if (steps === null || steps.length < 3) return null
  const head = pathText(steps.slice(0, 3))
  return kindOf(head) === null ? null : head
}

const SCRIPTS: Record<string, Script[]> = { ethereum: [], pkh: ['pkh'], 'sh(wpkh)': ['sh', 'wpkh'], wpkh: ['wpkh'], tr: ['tr'] }
type PairingType = 'crypto-hdkey' | 'crypto-account' | 'crypto-multi-accounts'

/** The codes a device shows for `paths`: one per key for a key, one for an account, one for multi-accounts. */
function codesOf (device: SoftwareDevice, paths: string[], type: PairingType): string[] {
  if (type === 'crypto-hdkey') return paths.map((path) => device.hdkeyCode(path))
  if (type === 'crypto-account') return [device.accountCode(paths.map((path) => [path, SCRIPTS[kindOf(path) as string] as Script[]] as const))]
  return [device.multiAccountsCode(paths)]
}

function pair (code: string): ReturnType<typeof readPairing> {
  const decoder = createDecoder()
  decoder.receive(code)
  const { type, cbor } = decoder.state() as { type: string, cbor: Uint8Array }
  return readPairing({ type, cbor })
}

/** The checksummed spelling (EIP-55) of the Ethereum address of a compressed key. */
function ethAddress (compressed: Uint8Array): string {
  const uncompressed: Uint8Array = secp256k1.ProjectivePoint.fromHex(compressed).toRawBytes(false)
  const lower = hex(keccak_256(uncompressed.subarray(1)).subarray(12))
  const digest = hex(keccak_256(new TextEncoder().encode(lower)))
  return `0x${[...lower].map((digit, at) => (parseInt(digest[at] as string, 16) >= 8 ? digit.toUpperCase() : digit)).join('')}`
}

describe('the keys of the browser\'s published vectors', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  const keys = browser as BrowserKeys
  const groups = new Map<string, Row[]>()
  for (const row of rows) groups.set(`${row.phrase}|${row.passphrase}`, [...(groups.get(`${row.phrase}|${row.passphrase}`) ?? []), row])

  it('come from phrases this Account\'s own test seed matches, and there are enough of them to mean something', () => {
    expect(hex(keys.seedFromPhrase(ABANDON)?.seed as Uint8Array)).toBe(hex(ABANDON_SEED))
    expect(groups.size).toBeGreaterThanOrEqual(4)
    expect(rows.length).toBeGreaterThanOrEqual(20)
    const served = rows.filter((row) => keys.keyListMatches(KEY_LISTS[ECDSA] as string[], row.path))
    expect(served.length).toBeGreaterThan(10)
    expect(rows.length - served.length).toBeGreaterThan(3)
  })

  for (const type of ['crypto-hdkey', 'crypto-account', 'crypto-multi-accounts'] as PairingType[]) {
    describe(`after a device is paired from ${type} codes`, () => {
      it('answers, for every path of every vector, the key the browser derives from the same seed, or a refusal where the lists do not reach', () => {
        let served = 0
        let refused = 0
        let schnorr = 0
        for (const [group, members] of groups) {
          const [phrase, passphrase] = group.split('|') as [string, string]
          const seed = (keys.seedFromPhrase(phrase, passphrase) as { seed: Uint8Array }).seed
          const device = new SoftwareDevice(seed)
          const wanted = [...new Set(members.flatMap((row) => keys.keyListMatches(KEY_LISTS[ECDSA] as string[], row.path) ? [accountLevel(row.path)] : []))].filter((path): path is string => path !== null)
          // A device with nothing to serve here still pairs: it gives its Bitcoin key, and the rows below are refused.
          const given = wanted.length > 0 ? wanted : ["m/84'/0'/0'"]
          const store = accountStore(memoryStorage())
          for (const code of codesOf(device, given, type)) store.add(pair(code))
          // A code joins an account only through a key it shares with it: a device that shows one key per code is one account per code.
          const accounts = store.accounts() as Array<{ id: string }>
          expect(accounts, group).toHaveLength(type === 'crypto-hdkey' ? given.length : 1)
          const { protocol } = createQrAccount({ store })
          const ask = (scheme: string, path: string): { ok: boolean, publicKey?: Uint8Array, reason?: string } => {
            const answers = accounts.map((account) => protocol.accountGetKey({}, account.id, { scheme, path }) as { ok: boolean, publicKey?: Uint8Array, reason?: string })
            expect(answers.filter((answer) => answer.ok).length, `${scheme} ${path}`).toBeLessThanOrEqual(1)
            for (const answer of answers) expect(answer.ok || answer.reason === 'path-not-served', `${scheme} ${path}`).toBe(true)
            return answers.find((answer) => answer.ok) ?? { ok: false, reason: 'path-not-served' }
          }

          for (const row of members) {
            for (const scheme of [ECDSA, SCHNORR] as const) {
              const reached = keys.keyListMatches(KEY_LISTS[scheme] as string[], row.path)
              const answer = ask(scheme, row.path)
              if (!reached) {
                expect(answer, `${scheme} ${row.path} (${row.source})`).toEqual({ ok: false, reason: 'path-not-served' })
                refused += 1
                continue
              }
              const expected = keys.derivePublicKey(seed, row.path) as Uint8Array
              expect(answer.ok, `${scheme} ${row.path} (${row.source})`).toBe(true)
              if (scheme === ECDSA) {
                expect(hex(answer.publicKey as Uint8Array), `${row.path} (${row.source})`).toBe(hex(expected))
                if (row.publicKey !== undefined) expect(hex(answer.publicKey as Uint8Array), `${row.path} published`).toBe(row.publicKey)
                if (row.address?.startsWith('0x') === true) expect(ethAddress(answer.publicKey as Uint8Array), `${row.path} address`).toBe(row.address)
                if (row.format === 'p2wpkh') expect(p2wpkh(answer.publicKey).address, `${row.path} address`).toBe(row.address)
                served += 1
              } else {
                expect(hex(answer.publicKey as Uint8Array), `${row.path} (${row.source})`).toBe(hex(expected.subarray(1)))
                expect(answer.publicKey).toHaveLength(32)
                if (row.xOnly !== undefined) expect(hex(answer.publicKey as Uint8Array), `${row.path} published`).toBe(row.xOnly)
                if (row.format === 'p2tr') expect(p2tr(answer.publicKey).address, `${row.path} address`).toBe(row.address)
                schnorr += 1
              }
            }
          }
        }
        expect(served).toBeGreaterThanOrEqual(13)
        expect(schnorr).toBeGreaterThanOrEqual(3)
        expect(refused).toBeGreaterThanOrEqual(24)
      })
    })
  }

  it('refuse a Ledger Live account even when the device gives its key, and answer the first account and a legacy path of the same seed', () => {
    const seed = (keys.seedFromPhrase('test test test test test test test test test test test junk') as { seed: Uint8Array }).seed
    const device = new SoftwareDevice(seed)
    const code = device.multiAccountsCode(["m/44'/60'/0'", "m/44'/60'/1'", "m/44'/60'/2'"])
    const paired = pair(code)
    expect(paired.keys.map((key: { path: string }) => key.path)).toEqual(["m/44'/60'/0'"])
    expect(paired.skipped.map((skip: { path: string | null, reason: string }) => skip.path)).toEqual(["m/44'/60'/1'", "m/44'/60'/2'"])
    const store = accountStore(memoryStorage())
    const { id } = store.add(paired).account
    const { protocol } = createQrAccount({ store })
    for (const path of ["m/44'/60'/1'/0/0", "m/44'/60'/2'/0/0", "m/44'/60'/1'"]) expect(protocol.accountGetKey({}, id, { scheme: ECDSA, path }), path).toEqual({ ok: false, reason: 'path-not-served' })
    for (const path of ["m/44'/60'/0'/0/0", "m/44'/60'/0'/0/2", "m/44'/60'/0'/1", "m/44'/60'/0'/2"]) {
      const answer = protocol.accountGetKey({}, id, { scheme: ECDSA, path }) as { ok: boolean, publicKey: Uint8Array }
      expect(hex(answer.publicKey), path).toBe(hex(keys.derivePublicKey(seed, path) as Uint8Array))
    }
  })
})
