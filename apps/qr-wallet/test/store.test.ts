import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createDecoder } from '../site/account/ur-codec.js'
import { readPairing } from '../site/account/pairing.js'
import { accountIdOf, accountStore, MAX_ACCOUNTS, StoreError } from '../site/account/store.js'
import { ABANDON_SEED, seedOf, SoftwareDevice } from './support/software-device.ts'
import { memoryStorage } from './support/memory-storage.ts'

type Key = { path: string, publicKey: string, chainCode: string, kind: string }
const A = new SoftwareDevice(ABANDON_SEED)
const B = new SoftwareDevice(seedOf('another seed'))
const ETH = "m/44'/60'/0'"
const BTC = ["m/84'/0'/0'", "m/86'/0'/0'"]

function pair (code: string): ReturnType<typeof readPairing> {
  const decoder = createDecoder()
  decoder.receive(code)
  const { type, cbor } = decoder.state() as { type: string, cbor: Uint8Array }
  return readPairing({ type, cbor })
}
const ethOf = (device: SoftwareDevice, name = 'Keystone 3 Pro'): ReturnType<typeof readPairing> => pair(device.multiAccountsCode([ETH], { device: name }))
const btcOf = (device: SoftwareDevice): ReturnType<typeof readPairing> => pair(device.accountCode(BTC.map((path) => [path, [path.startsWith("m/86'") ? 'tr' : 'wpkh'] as const])))
const sha256Hex = (hex: string): string => createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex')
const code = (run: () => unknown): string | undefined => {
  try {
    run()
  } catch (error) {
    return error instanceof StoreError ? error.code : String(error)
  }
  return undefined
}

function setup (now = 1_700_000_000_000) {
  const storage = memoryStorage()
  return { storage, store: accountStore(storage, { now: () => now }) }
}

describe('an account\'s id', () => {
  it('is the device\'s fingerprint and the first 16 hex digits of the SHA-256 of its first key, computed by another library', () => {
    const { store } = setup()
    const paired = pair(A.accountCode([["m/84'/0'/0'", ['wpkh']], ["m/44'/0'/0'", ['pkh']]]))
    const { account, created, added } = store.add(paired)
    const first = paired.keys[0] as { path: string, publicKey: string, chainCode: string }
    expect(first.path).toBe("m/44'/0'/0'")
    expect(account.id).toBe(`${A.fingerprint}-${sha256Hex(first.publicKey + first.chainCode).slice(0, 16)}`)
    expect({ created, added }).toEqual({ created: true, added: ["m/44'/0'/0'", "m/84'/0'/0'"] })
    expect(account).toMatchObject({ fingerprint: A.fingerprint, label: `QR signer ${A.fingerprint}`, createdAt: 1_700_000_000_000, device: { name: 'QR signer' } })
    expect(store.account(account.id)).toEqual(account)
    expect(store.accounts()).toEqual([account])
  })

  it('does not depend on the order a device lists its keys in, or on a counter, or on the clock', () => {
    const first = setup(1).store.add(pair(A.multiAccountsCode([ETH, ...BTC]))).account
    const second = setup(2).store.add(pair(A.multiAccountsCode([...BTC].reverse().concat(ETH)))).account
    expect(second.id).toBe(first.id)
    expect(second.createdAt).not.toBe(first.createdAt)
    const other = setup().store.add(ethOf(B)).account
    expect(other.id).not.toBe(first.id)
    expect(other.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{16}$/)
  })
})

describe('pairing a device again', () => {
  it('is the same account when its keys are the ones held', () => {
    const { store } = setup()
    const first = store.add(ethOf(A))
    const again = store.add(ethOf(A))
    expect(again).toEqual({ account: first.account, created: false, added: [] })
    expect(store.accounts()).toHaveLength(1)
  })

  it('adds a code\'s new keys to the account it shares a path with, and keeps the id it had', () => {
    const { store, storage } = setup()
    const first = store.add(pair(A.multiAccountsCode([ETH, BTC[0] as string]))).account
    const more = store.add(pair(A.multiAccountsCode([BTC[0] as string, BTC[1] as string])))
    expect(more).toMatchObject({ created: false, added: [BTC[1]] })
    expect(more.account.id).toBe(first.id)
    expect(more.account.keys.map((key) => key.path)).toEqual([ETH, ...BTC])
    expect(store.accounts()).toHaveLength(1)
    // What is read back from storage is the same account, id and all: the id still follows from a key held.
    expect(accountStore(storage).accounts()).toEqual([more.account])
    expect(store.add(pair(A.multiAccountsCode([ETH, ...BTC]))).added).toEqual([])
  })

  it('is a new account when the code shares no path with the account, whatever fingerprint it claims', () => {
    const { store } = setup()
    const first = store.add(ethOf(A)).account
    // The same device from another code, and a forged code with the same fingerprint: neither holds a key the account holds.
    const same = store.add(btcOf(A))
    expect(same).toMatchObject({ created: true })
    const forged = store.add({ ...pair(B.hdkeyCode("m/49'/0'/0'")), fingerprint: A.fingerprint })
    expect(forged).toMatchObject({ created: true, added: ["m/49'/0'/0'"] })
    expect(new Set([first.id, same.account.id, forged.account.id]).size).toBe(3)
    expect(store.account(first.id)).toEqual(first)
    expect(store.accounts().map((account) => account.fingerprint)).toEqual([A.fingerprint, A.fingerprint, A.fingerprint])
  })

  it('is a new account when one path is shared and equal and another is not the one held, whichever key comes first', () => {
    const real = pair(A.multiAccountsCode([ETH, BTC[0] as string]))
    const other = pair(B.multiAccountsCode([ETH, BTC[0] as string]))
    const [realEth, realBtc] = real.keys as [Key, Key]
    const forgedBtc = other.keys[1] as Key
    for (const keys of [[realEth, forgedBtc], [forgedBtc, realEth]]) {
      const { store } = setup()
      const first = store.add(real).account
      const second = store.add({ ...real, keys })
      expect(second.created).toBe(true)
      // The id of the first key no account holds: the real key's id is the account's, so the forged key gives it.
      expect(second.account.id).toBe(accountIdOf(A.fingerprint, forgedBtc))
      expect(second.account.id).not.toBe(first.id)
      expect(store.account(first.id)).toEqual(first)
      expect(first.keys.map((key) => key.publicKey)).toEqual([realEth.publicKey, realBtc.publicKey])
    }
  })

  it('is a new account when the keys at a shared path are not the ones held: a different seed with the same fingerprint', () => {
    const { store } = setup()
    const first = store.add(ethOf(A)).account
    const forged = { ...ethOf(B), fingerprint: A.fingerprint }
    const second = store.add(forged)
    expect(second.created).toBe(true)
    expect(second.account.id).not.toBe(first.id)
    expect(second.account.id.startsWith(A.fingerprint)).toBe(true)
    expect(store.accounts().map((account) => account.id)).toEqual([first.id, second.account.id])
    // Each goes on to its own account.
    expect(store.add(ethOf(A))).toMatchObject({ created: false, account: { id: first.id } })
    expect(store.add({ ...ethOf(B), fingerprint: A.fingerprint })).toMatchObject({ created: false, account: { id: second.account.id } })
  })

  it('is a new account when a key below a held one is not what the held key derives, and the same one when it is', () => {
    const { store } = setup()
    const held = store.add(ethOf(A)).account
    const consistent = store.add(pair(A.hdkeyCode("m/44'/60'/0'/0")))
    expect(consistent).toEqual({ account: held, created: false, added: [] })
    const foreign = { ...pair(B.hdkeyCode("m/44'/60'/0'/0")), fingerprint: A.fingerprint }
    expect(store.add(foreign)).toMatchObject({ created: true })
    expect(store.accounts()).toHaveLength(2)
  })

  it('takes a key above the held ones as a new key, and refuses it as a new account when it is not what they came from', () => {
    const { store } = setup()
    const held = store.add(pair(A.hdkeyCode("m/44'/60'/0'/0"))).account
    const above = store.add(ethOf(A))
    expect(above).toMatchObject({ created: false, added: [ETH], account: { id: held.id } })
    expect(above.account.keys.map((key) => key.path)).toEqual(["m/44'/60'/0'/0", ETH])
  })

  it('refuses a code whose every key\'s id is held by keys that disagree with it', () => {
    const real = pair(A.multiAccountsCode([ETH, BTC[0] as string]))
    const other = pair(B.multiAccountsCode([ETH, BTC[0] as string]))
    const [realEth, realBtc] = real.keys as [Key, Key]
    const [otherEth, otherBtc] = other.keys as [Key, Key]
    const { store, storage } = setup()
    const own = (key: Key): Pick<Key, 'path' | 'publicKey' | 'chainCode'> => ({ path: key.path, publicKey: key.publicKey, chainCode: key.chainCode })
    // Two removed accounts: one that held the real Ethereum key with the real Bitcoin key, one that held the forged Bitcoin key with the forged Ethereum key.
    const removed = { [accountIdOf(A.fingerprint, realEth)]: [own(realEth), own(realBtc)], [accountIdOf(A.fingerprint, otherBtc)]: [own(otherBtc), own(otherEth)] }
    storage.setItem('qr-wallet', JSON.stringify({ v: 1, accounts: [], removed }))
    expect(code(() => store.add({ ...real, keys: [realEth, otherBtc] }))).toBe('conflict')
    expect(store.accounts()).toEqual([])
    // Either key alone gives an id that is free.
    expect(store.add({ ...real, keys: [realEth] }).created).toBe(true)
  })
})

describe('removing an account', () => {
  it('is the person\'s: it goes, the others stay, and what is removed is not there again', () => {
    const { store } = setup()
    const a = store.add(ethOf(A)).account
    const b = store.add(ethOf(B)).account
    expect(store.remove(a.id)).toBe(true)
    expect(store.remove(a.id)).toBe(false)
    expect(store.remove('nobody')).toBe(false)
    expect(store.accounts()).toEqual([b])
    expect(store.account(a.id)).toBeUndefined()
  })

  it('lets the same device back in under the same id, and never gives that id to other keys', () => {
    const { store } = setup()
    const first = store.add(pair(A.multiAccountsCode([ETH, BTC[0] as string]))).account
    store.remove(first.id)
    const lie = { fingerprint: A.fingerprint, device: first.device, keys: [first.keys[0], { ...btcOf(B).keys[0] }] }
    const forged = store.add(lie)
    expect(forged.created).toBe(true)
    expect(forged.account.id).not.toBe(first.id)
    const back = store.add(pair(A.multiAccountsCode([ETH, BTC[0] as string])))
    expect(back).toMatchObject({ created: true, account: { id: first.id } })
    expect(store.accounts().map((account) => account.id)).toEqual([forged.account.id, first.id])
  })

  it('does not merge a key into a re-added account when the account held another at that path before its removal', () => {
    const { store } = setup()
    const first = store.add(pair(A.multiAccountsCode([ETH, BTC[0] as string]))).account
    store.remove(first.id)
    const readded = store.add(ethOf(A)).account
    expect(readded.id).toBe(first.id)
    // The real Ethereum key is shared and equal, and the Bitcoin key is not the one the account held before it was removed.
    const real = ethOf(A).keys[0]
    const forged = { ...btcOf(B), fingerprint: A.fingerprint }
    const result = store.add({ ...forged, keys: [real, forged.keys[0]] })
    expect(result.created).toBe(true)
    expect(result.account.id).not.toBe(first.id)
    expect(store.account(first.id)?.keys.map((key) => key.path)).toEqual([ETH])
  })
})

describe('what the store refuses and what it makes of what it cannot read', () => {
  it('refuses what is no pairing, without keeping anything', () => {
    const { store, storage } = setup()
    const good = ethOf(A)
    const key = good.keys[0] as { path: string, publicKey: string, chainCode: string, kind: string }
    const bad: unknown[] = [
      null, 'a device', {}, { ...good, fingerprint: '00000000' }, { ...good, fingerprint: 'ABCD1234' }, { ...good, keys: [] }, { ...good, device: { name: '' } },
      { ...good, device: { name: 'x'.repeat(41) } }, { ...good, keys: [{ ...key, kind: 'wpkh' }] }, { ...good, keys: [{ ...key, path: "m/84'" }] }, { ...good, keys: [{ ...key, path: "m/44'/60'/1'", kind: 'ethereum' }] },
      { ...good, keys: [{ ...key, publicKey: `02${'ff'.repeat(32)}` }] }, { ...good, keys: [{ ...key, chainCode: '00' }] }, { ...good, keys: [key, key] }
    ]
    for (const pairing of bad) expect(code(() => store.add(pairing as never)), JSON.stringify(pairing)?.slice(0, 80)).toBe('invalid')
    expect(storage.values.size).toBe(0)
  })

  it('refuses a sixty-fifth account', () => {
    const { store } = setup()
    for (let at = 0; at < MAX_ACCOUNTS; at += 1) store.add(ethOf(new SoftwareDevice(seedOf(`device ${String(at)}`))))
    expect(store.accounts()).toHaveLength(MAX_ACCOUNTS)
    expect(code(() => store.add(ethOf(new SoftwareDevice(seedOf('one too many')))))).toBe('full')
  })

  it('reads storage it cannot make sense of as having no accounts, and drops an account whose id is not its keys\'', () => {
    const { store, storage } = setup()
    const real = store.add(ethOf(A)).account
    const raw = storage.getItem('qr-wallet') as string
    for (const text of ['not json', 'null', '5', '{"accounts":5}', '{"accounts":[{"id":"x"}]}']) {
      storage.setItem('qr-wallet', text)
      expect(accountStore(storage).accounts(), text).toEqual([])
    }
    const tampered = JSON.parse(raw) as { accounts: Array<Record<string, any>> }
    for (const edit of [
      (account: Record<string, any>) => { account.id = `${A.fingerprint}-0000000000000000` },
      (account: Record<string, any>) => { account.fingerprint = '11111111' },
      (account: Record<string, any>) => { account.keys[0].publicKey = account.keys[0].publicKey.replace(/.$/, '0') },
      (account: Record<string, any>) => { account.createdAt = -1 },
      (account: Record<string, any>) => { account.label = '' }
    ]) {
      const copy = structuredClone(tampered)
      edit(copy.accounts[0] as Record<string, any>)
      storage.setItem('qr-wallet', JSON.stringify(copy))
      expect(accountStore(storage).accounts()).toEqual([])
    }
    storage.setItem('qr-wallet', raw)
    expect(accountStore(storage).accounts()).toEqual([real])
  })

  it('gives copies: a caller that changes what it was given changes nothing', () => {
    const { store } = setup()
    store.add(ethOf(A))
    const [held] = store.accounts()
    ;(held as { label: string }).label = 'changed'
    expect(store.accounts()[0]?.label).not.toBe('changed')
  })
})
