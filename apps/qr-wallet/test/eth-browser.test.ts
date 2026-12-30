import { beforeEach, describe, expect, it } from 'vitest'
import { ECDSA } from '../site/account/key-list.js'
import { browserAvailable, NEEDS_BROWSER } from './support/browser.ts'
import { browser, cryptoOn, ethRig, hex } from './support/eth-rig.ts'
import type { BrowserCrypto } from './support/eth-rig.ts'
import { ABANDON_SEED, seedOf, SoftwareDevice } from './support/software-device.ts'
import { secp256k1 } from './support/vendored.ts'

// The Account behind the browser's own proxy for an installed Account, asked by the browser's own Ethereum Crypto: the request the Crypto
// prepares, the signature the proxy verifies (low s, by the key it first read, over the digest it computes itself), and the Crypto's
// `finish`, which recovers the signer and builds what the site asked for. Nothing here launches Electron.

const PATH = "m/44'/60'/0'/0/0"
const TO = '0x3535353535353535353535353535353535353535'
const text = (value: string): Uint8Array => new TextEncoder().encode(value)
const device = new SoftwareDevice(ABANDON_SEED)
const privateKey = (path: string): Uint8Array => device.node(path).privateKey
const TYPE_OF: Record<string, string> = { signTransaction: 'eth-transaction', signMessage: 'eth-personal-message', signTypedData: 'eth-typed-data' }

const typedData = (chainId: number): string => JSON.stringify({
  types: { Person: [{ name: 'name', type: 'string' }, { name: 'wallet', type: 'address' }], Mail: [{ name: 'from', type: 'Person' }, { name: 'contents', type: 'string' }] },
  primaryType: 'Mail',
  domain: { name: 'Ether Mail', version: '1', chainId },
  message: { from: { name: 'Cow', wallet: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826' }, contents: 'Hello, Bob!' }
})

type Operation = { name: string, args: unknown[] }
const operations = (chain: number): Array<[string, Operation]> => [
  ['a legacy transaction', { name: 'signTransaction', args: [{ to: TO, nonce: 3, gas: 21_000, value: '0x7', gasPrice: '0x9' }] }],
  ['an EIP-1559 transaction', { name: 'signTransaction', args: [{ to: TO, nonce: 4, gas: 50_000, value: '0x0', maxFeePerGas: '0x9', maxPriorityFeePerGas: '0x5', data: Uint8Array.of(1, 2, 3) }] }],
  ['a personal message', { name: 'signMessage', args: [text('hello world')] }],
  ['typed data', { name: 'signTypedData', args: [typedData(chain)] }]
]

/** The wallet's way: read the key, prepare the payload, have the Account sign through the proxy, finish what the site asked for. */
async function ask (rig: ReturnType<typeof ethRig>, crypto: BrowserCrypto, operation: Operation, path = PATH) {
  const provider = rig.provider as NonNullable<typeof rig.provider>
  const key = await provider.accountGetKey(rig.id, { scheme: ECDSA, path })
  const address = await crypto.addressFromKey(key.publicKey as Uint8Array, { path })
  const prepared = await crypto.prepare(operation, { accountId: rig.id, path, scheme: ECDSA, address: address as string })
  expect(prepared.ok, JSON.stringify(prepared)).toBe(true)
  const signed = await provider.accountOperate(rig.id, prepared.request)
  const finished = signed.ok ? await crypto.finish(operation, prepared.carry, signed.signature as Uint8Array) : undefined
  return { prepared, signed, finished, address: address as string }
}

describe('Ethereum through the browser\'s proxy and Crypto', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  for (const chain of [1, 137, 4_294_967_301]) {
    it.each(operations(chain))(`signs %s on chain ${String(chain)}: the proxy verifies it, finish accepts it, and it is the signature the browser's own signer makes`, async (_name, operation) => {
      const rig = ethRig()
      const crypto = cryptoOn(chain)
      const { prepared, signed, finished } = await ask(rig, crypto, operation)
      expect(signed).toMatchObject({ ok: true })
      expect(finished).toMatchObject({ ok: true })
      // The same bytes the browser's own signer gives for the same key and payload: r, a low s, the recovery bit.
      const own = browser?.signEthPayload(TYPE_OF[operation.name] as string, prepared.request['payload'] as Uint8Array, privateKey(PATH))
      expect(hex(signed.signature as Uint8Array)).toBe(hex(own as Uint8Array))
      expect(rig.strike).not.toHaveBeenCalled()
      expect(rig.keystone.refusals).toEqual([])
      expect(rig.keystone.seen).toHaveLength(1)
    })
  }

  it('signs every kind at the other address list, the account\'s legacy one, and at later addresses', async () => {
    const rig = ethRig()
    const crypto = cryptoOn(1)
    for (const path of ["m/44'/60'/0'/1", "m/44'/60'/0'/0/7", "m/44'/60'/0'/0/2147483647"]) {
      for (const [name, operation] of operations(1)) {
        const { signed, finished } = await ask(rig, crypto, operation, path)
        expect(signed.ok, `${name} at ${path}`).toBe(true)
        expect(finished?.ok, `${name} at ${path}`).toBe(true)
      }
    }
    expect(rig.strike).not.toHaveBeenCalled()
  })

  it('gives finish the low-s signature when the device gave the high-s twin, which finish and the proxy both refuse', async () => {
    const rig = ethRig()
    rig.keystone.switches.highS = true
    const crypto = cryptoOn(1)
    for (const [name, operation] of operations(1)) {
      const { signed, finished } = await ask(rig, crypto, operation)
      expect(signed.ok, name).toBe(true)
      expect(finished?.ok, name).toBe(true)
    }
    const given = rig.keystone.answers[0] as Uint8Array
    expect(BigInt(`0x${hex(given.subarray(32, 64))}`)).toBeGreaterThan(secp256k1.CURVE.n / 2n)
  })

  it('never gives the browser what is not the key\'s signature of this request: the proxy is not asked to strike, because the Account refused it first', async () => {
    for (const switches of [{ otherRequestId: true }, { noRequestId: true }, { digest: new Uint8Array(32).fill(7) }, { signWith: () => privateKey("m/44'/60'/0'/0/1") }, { signWith: () => new SoftwareDevice(seedOf('another device')).node(PATH).privateKey }]) {
      const rig = ethRig()
      Object.assign(rig.keystone.switches, switches)
      for (const [name, operation] of operations(1)) {
        const { signed, finished } = await ask(rig, cryptoOn(1), operation)
        expect(signed, `${name} ${Object.keys(switches).join()}`).toEqual({ ok: false, reason: 'failed' })
        expect(finished).toBeUndefined()
      }
      expect(rig.strike).not.toHaveBeenCalled()
    }
  })

  it('answers rejected when the person says no, and refuses a request the proxy sees as too large before the device is asked', async () => {
    const rig = ethRig()
    rig.keystone.switches.reject = true
    const { signed, finished } = await ask(rig, cryptoOn(1), operations(1)[2]?.[1] as Operation)
    expect(signed).toEqual({ ok: false, reason: 'rejected' })
    expect(finished).toBeUndefined()
    const asked = rig.keystone.asked
    const big = await rig.provider?.accountOperate(rig.id, { scheme: ECDSA, path: PATH, payloadType: 'eth-personal-message', payload: Uint8Array.from([2, ...new Uint8Array(13_000).fill(0x61)]), context: {} })
    expect(big).toEqual({ ok: false, reason: 'payload-too-large' })
    expect(rig.keystone.asked).toBe(asked)
  })

  it('is refused a typed transaction of type 1 before the device is asked, by the reason the wallet reads', async () => {
    const rig = ethRig()
    const key = await rig.provider?.accountGetKey(rig.id, { scheme: ECDSA, path: PATH })
    expect(key?.ok).toBe(true)
    // The payload tag, then a body that opens with the type byte 0x01 (EIP-2930).
    const body = Uint8Array.from([1, 0xc9, 0x01, 0x80, 0x80, 0x80, 0x80, 0x80, 0xc0, 0x80])
    expect(await rig.provider?.accountOperate(rig.id, { scheme: ECDSA, path: PATH, payloadType: 'eth-transaction', payload: Uint8Array.from([1, ...body]), context: {} })).toEqual({ ok: false, reason: 'unsupported' })
    expect(rig.keystone.asked).toBe(0)
  })
})
