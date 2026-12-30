import { describe, expect, it } from 'vitest'
import { bytesToHex } from '../site/vendor/bitcoin.js'
import { firstAddresses } from '../site/account/addresses.js'
import { PairingError, readPairing } from '../site/account/pairing.js'
import { accountStore } from '../site/account/store.js'
import { createDecoder } from '../site/account/ur-codec.js'
import { createSetupFlow } from '../site/setup-model.js'
import { OKX_PATHS, SoftKeystone } from './soft-keystone/index.ts'
import { okxKeys } from './soft-keystone/okx.ts'
import { memoryStorage } from './support/memory-storage.ts'
import { ABANDON_SEED, fingerprintBuffer, urText } from './support/software-device.ts'
import { Buffer, CryptoMultiAccounts } from '../site/vendor/ur.js'

// The code a Keystone 3 Pro shows for "OKX Wallet", written as the firmware writes it (`test/soft-keystone/okx.ts`): the only code that
// pairs Ethereum and Bitcoin in one scan, and one whose Ledger Live key sits under the account key it is derived from.

const device = new SoftKeystone(ABANDON_SEED)
const ACCOUNT = "m/44'/60'/0'"
const LEAF = "m/44'/60'/0'/0/0"
const BITCOIN = ["m/44'/0'/0'", "m/49'/0'/0'", "m/84'/0'/0'", "m/86'/0'/0'"]

function scan (text: string): { type: string, cbor: Uint8Array } {
  const decoder = createDecoder()
  decoder.receive(text)
  const state = decoder.state()
  if (!state.complete) throw new Error('the code did not finish')
  return { type: state.type as string, cbor: state.cbor as Uint8Array }
}

const read = (text: string): ReturnType<typeof readPairing> => readPairing(scan(text))

function refusal (text: string): PairingError {
  try {
    read(text)
  } catch (error) {
    if (error instanceof PairingError) return error
    throw error
  }
  throw new Error('the code was read')
}

describe('the code of a Keystone 3 Pro for OKX Wallet, as the firmware writes it', () => {
  const code = device.okxCode()

  it('holds the firmware\'s keys: the account key and a Ledger Live key under it, nine more Ledger Live keys, the Bitcoin kinds and four other coins', () => {
    const { cbor } = scan(code)
    const keys: Array<{ path: string, note: string | undefined, depth: number | undefined, chainCode: boolean }> = CryptoMultiAccounts.fromCBOR(Buffer.from(cbor)).getKeys().map((key: any) => ({
      path: `m/${key.getOrigin().getComponents().map((step: any) => `${String(step.getIndex())}${step.isHardened() ? "'" : ''}`).join('/')}`,
      note: key.getNote(),
      depth: key.getOrigin().getDepth(),
      chainCode: key.getChainCode() !== undefined
    }))
    expect(keys).toHaveLength(19)
    expect(keys.slice(0, 2)).toEqual([
      { path: ACCOUNT, note: 'account.standard', depth: 3, chainCode: true },
      { path: LEAF, note: 'account.ledger_live', depth: 3, chainCode: false }
    ])
    expect(keys.slice(2, 11).map((key) => [key.path, key.note, key.depth, key.chainCode])).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map((account) => [`m/44'/60'/${String(account)}'/0/0`, 'account.ledger_live', 3, false])
    )
    expect(keys.slice(11).map((key) => [key.path, key.note, key.depth, key.chainCode])).toEqual(
      ["m/84'/0'/0'", "m/49'/0'/0'", "m/44'/0'/0'", "m/44'/195'/0'", "m/49'/2'/0'", "m/44'/5'/0'", "m/44'/145'/0'", "m/86'/0'/0'"].map((path) => [path, undefined, 3, true])
    )
    expect(OKX_PATHS).toHaveLength(18)
  })

  it('pairs both chains: Ethereum\'s account key and the four Bitcoin kinds, each the device\'s own key, with the Ledger Live key left out as redundant', () => {
    const paired = read(code)
    expect(paired.fingerprint).toBe(device.fingerprint)
    expect(paired.device).toEqual({ name: 'Keystone 3 Pro', firmware: '1.1.0' })
    expect(paired.keys.map((key) => [key.path, key.kind])).toEqual([
      ["m/44'/0'/0'", 'pkh'], [ACCOUNT, 'ethereum'], ["m/49'/0'/0'", 'sh(wpkh)'], ["m/84'/0'/0'", 'wpkh'], ["m/86'/0'/0'", 'tr']
    ])
    for (const key of paired.keys) {
      expect(key.publicKey, key.path).toBe(bytesToHex(device.node(key.path).publicKey))
      expect(key.chainCode, key.path).toBe(bytesToHex(device.node(key.path).chainCode))
    }
    expect(paired.skipped).toContainEqual({ path: LEAF, reason: 'derived-from-another-key' })
    expect(paired.skipped.filter((skip) => skip.reason === 'path-not-served').map((skip) => skip.path)).toEqual([
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((account) => `m/44'/60'/${String(account)}'/0/0`),
      "m/44'/195'/0'", "m/49'/2'/0'", "m/44'/5'/0'", "m/44'/145'/0'"
    ])
    expect(paired.skipped).toHaveLength(14)
  })

  it('shows the first Ethereum and Bitcoin addresses the account key gives', () => {
    const rows = firstAddresses(read(code).keys)
    expect(rows.map((row) => row.chain).sort()).toEqual(['bitcoin', 'bitcoin', 'bitcoin', 'bitcoin', 'ethereum'])
    expect(rows.find((row) => row.chain === 'ethereum')?.address).toBe('0x9858EfFD232B4033E47d90003D41EC34EcaEda94')
  })

  it('reads the same keys from the code a device with fewer accounts shows, and from the order the keys are in', () => {
    const fewer = read(device.okxCode({}, [ACCOUNT, ...BITCOIN]))
    expect(fewer.keys.map((key) => key.path)).toEqual(read(code).keys.map((key) => key.path))
    expect(fewer.skipped).toEqual([{ path: LEAF, reason: 'derived-from-another-key' }])
    const reversed = read(device.okxCode({}, [...BITCOIN, ACCOUNT].reverse()))
    expect(reversed.keys.map((key) => key.path)).toEqual(read(code).keys.map((key) => key.path))
  })

  it('pairs the same device\'s Ethereum key from MetaMask first, then OKX: the one account gains the Bitcoin keys, never a second account', () => {
    const storage = memoryStorage()
    const store = accountStore(storage)
    const first = store.add(read(device.hdkeyCode(ACCOUNT, { name: 'Keystone' })))
    expect(first).toMatchObject({ created: true, added: [ACCOUNT] })
    const flow = createSetupFlow({ storage })
    flow.startAdding()
    flow.startScan()
    flow.cameraChanged('on')
    flow.scanned(code)
    expect(flow.state().preview).toMatchObject({ kind: 'joins', fingerprint: device.fingerprint, rows: expect.any(Array) })
    expect(flow.state().preview?.rows.map((row) => row.chain)).toEqual(['bitcoin', 'bitcoin', 'bitcoin', 'bitcoin'])
    expect(flow.add()).toBe(true)
    expect(flow.state().status).toBe(`Added 4 keys to ${first.account.label}.`)
    const accounts = store.accounts()
    expect(accounts).toHaveLength(1)
    expect(accounts[0]?.id).toBe(first.account.id)
    expect(accounts[0]?.keys.map((key) => key.path).sort()).toEqual([...BITCOIN, ACCOUNT].sort())
  })
})

describe('a key that lies under another key of the same code', () => {
  it('is refused when it is not what the other key derives at its path, and the refusal names its path', () => {
    for (const leaf of ['of-another-index', 'of-another-seed'] as const) {
      const error = refusal(device.okxCode({ leaf }, [ACCOUNT, ...BITCOIN]))
      expect({ code: error.code, path: error.path }, leaf).toEqual({ code: 'conflict', path: LEAF })
      expect(error.message).not.toMatch(/[0-9a-f]{64}/)
    }
  })

  it('is dropped without its depth being read: the firmware declares the account\'s depth for it, and a depth that is its own is as good', () => {
    expect(read(device.okxCode({ leafDepth: 5 }, [ACCOUNT, ...BITCOIN])).skipped).toEqual([{ path: LEAF, reason: 'derived-from-another-key' }])
    expect(read(device.okxCode({ leafDepth: 9 }, [ACCOUNT, ...BITCOIN])).keys).toHaveLength(5)
  })

  it('is refused whole even when the code is otherwise the firmware\'s, so a code that disagrees with itself pairs nothing', () => {
    expect(refusal(device.okxCode({ leaf: 'of-another-index' })).code).toBe('conflict')
  })
})

/** A code that holds only the keys given: the firmware never writes one, but a device that is not the firmware may. */
const codeOf = (keys: unknown[]): string => urText(new CryptoMultiAccounts(fingerprintBuffer(device.master.fingerprint), keys, 'Keystone 3 Pro', undefined, '1.1.0'))

describe('a key with no other key above it in its code', () => {
  it('is held to its depth as it always was, and the refusal names its path', () => {
    const [, leaf] = okxKeys(device, ACCOUNT)
    const error = refusal(codeOf([leaf]))
    expect({ code: error.code, path: error.path }).toEqual({ code: 'depth-mismatch', path: LEAF })
    const own = refusal(device.hdkeyCode("m/84'/0'/0'", { depth: 4 }))
    expect({ code: own.code, path: own.path }).toEqual({ code: 'depth-mismatch', path: "m/84'/0'/0'" })
  })

  it('is refused for having no chain code when its depth is right, and the refusal names its path', () => {
    const [, leaf] = okxKeys(device, ACCOUNT, { leafDepth: 5 })
    const error = refusal(codeOf([leaf]))
    expect({ code: error.code, path: error.path }).toEqual({ code: 'no-chain-code', path: LEAF })
  })

  it('is not vouched for by keys that are not above it: a Bitcoin key beside it does not make it redundant', () => {
    const error = refusal(codeOf([...okxKeys(device, "m/44'/0'/0'"), ...okxKeys(device, ACCOUNT).slice(1)]))
    expect({ code: error.code, path: error.path }).toEqual({ code: 'depth-mismatch', path: LEAF })
  })
})

describe('what the problem report hears of a refused code', () => {
  function scanning (): { flow: ReturnType<typeof createSetupFlow>, notes: string[] } {
    const notes: string[] = []
    const flow = createSetupFlow({ storage: memoryStorage(), note: (reason: string, detail: string) => notes.push(`${reason}|${detail}`) })
    flow.startAdding()
    flow.startScan()
    flow.cameraChanged('on')
    return { flow, notes }
  }

  it('is the rule and the path of the key it was about, and no key', () => {
    const { flow, notes } = scanning()
    flow.scanned(device.okxCode({ leaf: 'of-another-seed' }))
    expect(flow.state()).toMatchObject({ step: 'scan', notice: { kind: 'refused' } })
    expect(notes).toEqual([`pairing-refused|conflict at ${LEAF}`])
    expect(notes.join()).not.toMatch(/[0-9a-f]{64}/)
    flow.scanned(codeOf(okxKeys(device, ACCOUNT).slice(1)))
    expect(notes[1]).toBe(`pairing-refused|depth-mismatch at ${LEAF}`)
  })

  it('is the rule alone when the refusal is not about a key', () => {
    const { flow, notes } = scanning()
    flow.scanned(device.hdkeyCode("m/84'/0'/0'", { privateKey: true }))
    expect(notes).toEqual(['pairing-refused|private-key'])
  })

  it('is nothing when the code pairs', () => {
    const { flow, notes } = scanning()
    flow.scanned(device.okxCode())
    expect(flow.state().step).toBe('check')
    expect(notes).toEqual([])
  })
})
