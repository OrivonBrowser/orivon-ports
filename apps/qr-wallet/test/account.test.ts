import { describe, expect, it, vi } from 'vitest'
import { createQrAccount, TYPE } from '../site/account/account.js'
import { ECDSA, SCHNORR } from '../site/account/key-list.js'
import { readPairing } from '../site/account/pairing.js'
import { accountStore } from '../site/account/store.js'
import { createDecoder } from '../site/account/ur-codec.js'
import { memoryStorage } from './support/memory-storage.ts'
import { ABANDON_SEED, SoftwareDevice } from './support/software-device.ts'

const device = new SoftwareDevice(ABANDON_SEED)
const ETH = "m/44'/60'/0'"

function pair (code: string): ReturnType<typeof readPairing> {
  const decoder = createDecoder()
  decoder.receive(code)
  const { type, cbor } = decoder.state() as { type: string, cbor: Uint8Array }
  return readPairing({ type, cbor })
}

function setup (operate?: (context: object, account: object, request: object) => object | Promise<object>) {
  const storage = memoryStorage()
  const store = accountStore(storage, { now: () => 1_700_000_000_000 })
  const { protocol } = createQrAccount(operate === undefined ? { store } : { store, operate })
  const call = (fn: keyof typeof protocol, ...args: unknown[]): any => (protocol[fn] as (...rest: unknown[]) => unknown)({ depth: 0 }, ...args)
  return { storage, store, call }
}

describe('ACCOUNT_0_1 over the paired devices', () => {
  it('names its one account type and lists the devices from storage at once, with no device in reach', () => {
    const { storage, store, call } = setup()
    expect(call('accountTypes')).toEqual([TYPE])
    expect(TYPE).toBe('qr-signer')
    expect(call('accountList')).toEqual([])
    const { account } = store.add(pair(device.multiAccountsCode([ETH], { device: 'Keystone 3 Pro' })))
    expect(call('accountList')).toEqual([{ id: account.id, type: TYPE, label: `Keystone 3 Pro ${device.fingerprint}`, createdAt: 1_700_000_000_000, backedUp: true, state: 'ready' }])
    // The page of the panel and the hidden host share one storage: a device paired by the one is listed by the other with no message.
    expect(call('accountList')).toHaveLength(1)
    accountStore(storage).remove(account.id)
    expect(call('accountList')).toEqual([])
  })

  it('answers a key of a paired device, and says why for each thing it cannot answer', () => {
    const { store, call } = setup()
    const { account } = store.add(pair(device.multiAccountsCode([ETH, "m/86'/0'/0'"])))
    expect(call('accountGetKey', account.id, { scheme: ECDSA, path: "m/44'/60'/0'/0/0" })).toMatchObject({ ok: true })
    expect(call('accountGetKey', account.id, { scheme: SCHNORR, path: "m/86'/0'/0'/0/0" }).publicKey).toHaveLength(32)
    expect(call('accountGetKey', 'nobody', { scheme: ECDSA, path: "m/44'/60'/0'/0/0" })).toEqual({ ok: false, reason: 'unknown-account' })
    for (const id of [undefined, 7, null, {}]) expect(call('accountGetKey', id, { scheme: ECDSA, path: ETH })).toEqual({ ok: false, reason: 'unknown-account' })
    for (const request of [undefined, null, {}, { scheme: 'ed25519', path: ETH }, { scheme: 7, path: ETH }]) expect(call('accountGetKey', account.id, request), JSON.stringify(request)).toEqual({ ok: false, reason: 'unsupported' })
    for (const path of [undefined, 7, 'nonsense', "m/44'/60'/0'/0/{0-*}", "m/84'/0'/0'/0/0"]) expect(call('accountGetKey', account.id, { scheme: ECDSA, path }), String(path)).toEqual({ ok: false, reason: 'path-not-served' })
    // A schnorr key is asked for under Taproot's paths only, which the device gave here.
    expect(call('accountGetKey', account.id, { scheme: SCHNORR, path: "m/44'/60'/0'/0/0" })).toEqual({ ok: false, reason: 'path-not-served' })
  })

  it('refuses signing and ciphers until a signing module is given, and hands an account that exists to the one that is', async () => {
    const plain = setup()
    const { account } = plain.store.add(pair(device.multiAccountsCode([ETH])))
    const request = { scheme: ECDSA, path: "m/44'/60'/0'/0/0", payloadType: 'eth-personal-message', payload: new Uint8Array(3), context: {} }
    expect(await plain.call('accountOperate', account.id, request)).toEqual({ ok: false, reason: 'unsupported' })
    expect(await plain.call('accountOperate', 'nobody', request)).toEqual({ ok: false, reason: 'unknown-account' })
    expect(plain.call('accountCipher', account.id, {})).toEqual({ ok: false, reason: 'unsupported' })

    const operate = vi.fn(() => ({ ok: false, reason: 'rejected' }))
    const wired = setup(operate)
    const paired = wired.store.add(pair(device.multiAccountsCode([ETH]))).account
    expect(await wired.call('accountOperate', paired.id, request)).toEqual({ ok: false, reason: 'rejected' })
    expect(operate).toHaveBeenCalledWith({ depth: 0 }, paired, request)
    expect(await wired.call('accountOperate', 'nobody', request)).toEqual({ ok: false, reason: 'unknown-account' })
    expect(operate).toHaveBeenCalledTimes(1)
    expect(wired.call('accountCipher', paired.id, {})).toEqual({ ok: false, reason: 'unsupported' })
  })
})
