import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ECDSA } from '../site/account/key-list.js'
import { browserAvailable, NEEDS_BROWSER } from './support/browser.ts'
import { browser, cryptoOn, ethRig, hex } from './support/eth-rig.ts'
import type { BrowserCrypto } from './support/eth-rig.ts'
import { signedByTheWallet } from './support/eth-wallet.ts'
import { approve, PATH, swap } from './support/eth-series.ts'
import { ABANDON_SEED, SoftwareDevice } from './support/software-device.ts'

// A swap's series as the browser's own Ethereum Crypto prepares it, signed by the Account in one call of several requests (straight into
// the Account, then through the browser's own proxy for an installed Account and its `signMany`, which is how a site's series reaches it),
// and finished by the Crypto, which recovers the signer of each from the signature the Account gave.

const ASSET = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
const device = new SoftwareDevice(ABANDON_SEED)
type Operation = { name: string, args: unknown[] }

const call = (nonce: number, data: Uint8Array): Operation => ({ name: 'signTransaction', args: [{ to: ASSET, nonce, gas: 120_000, value: '0x0', maxFeePerGas: '0x9', maxPriorityFeePerGas: '0x5', data }] })
const SERIES: Operation[] = [call(7, approve(0n)), call(8, approve(1_000_000n)), call(9, swap())]

/** What the wallet does for each step of a series: read the key, prepare the payload. */
async function prepare (rig: ReturnType<typeof ethRig>, crypto: BrowserCrypto, operations: Operation[]) {
  const provider = rig.provider as NonNullable<typeof rig.provider>
  const key = await provider.accountGetKey(rig.id, { scheme: ECDSA, path: PATH })
  const address = await crypto.addressFromKey(key.publicKey as Uint8Array, { path: PATH })
  const prepared = []
  for (const operation of operations) {
    const one = await crypto.prepare(operation, { accountId: rig.id, path: PATH, scheme: ECDSA, address: address as string })
    expect(one.ok, JSON.stringify(one)).toBe(true)
    prepared.push(one)
  }
  return prepared
}

/** The same three transactions as a site asks them in one series, where the wallet fills in each number and fee. */
const STEPS = [approve(0n), approve(1_000_000n), swap()].map((data) => ({ to: ASSET, data, value: '0x0', gas: 120_000 }))
const LOOSE = [approve(5n), approve(5n), swap()].map((data) => ({ to: ASSET, data, value: '0x0', gas: 120_000 }))

/** The transaction the wallet would send for each member if the key itself had signed it: the Crypto's finish over the key's own signature. */
async function signedByTheKey ({ client, members, keys }: Awaited<ReturnType<typeof signedByTheWallet>>): Promise<string[]> {
  const own: string[] = []
  for (const { operation, carry, request } of members) {
    const signature = browser?.signEthPayload('eth-transaction', request.payload, device.node(PATH).privateKey) as Uint8Array
    const finished = await client.finish(operation, carry, signature, keys)
    expect(finished.ok).toBe(true)
    own.push(hex(finished.result as Uint8Array))
  }
  expect(own).toHaveLength(3)
  return own
}

describe('a series the browser\'s Ethereum Crypto prepared', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  for (const chain of [1, 8453, 4_294_967_301]) {
    it(`is one code on chain ${String(chain)}, and each signature is the one the browser's own signer makes, which finish accepts`, async () => {
      const rig = ethRig()
      const crypto = cryptoOn(chain)
      const prepared = await prepare(rig, crypto, SERIES)
      const answer = await rig.call('accountOperateMany', rig.id, prepared.map((one) => one.request))
      expect(answer.ok).toBe(true)
      expect(answer.signatures).toHaveLength(3)
      expect(rig.keystone.asked).toBe(1)
      expect(rig.keystone.batches).toHaveLength(1)
      for (const [at, one] of prepared.entries()) {
        const own = browser?.signEthPayload('eth-transaction', one.request['payload'] as Uint8Array, device.node(PATH).privateKey)
        expect(hex(answer.signatures[at]), String(at)).toBe(hex(own as Uint8Array))
        const finished = await crypto.finish(SERIES[at] as Operation, one.carry, answer.signatures[at])
        expect(finished.ok, String(at)).toBe(true)
      }
      expect(rig.keystone.refusals).toEqual([])
    })
  }

  it('is asked one at a time, with the same signatures, when the browser\'s series does not fit the rule', async () => {
    const rig = ethRig()
    const crypto = cryptoOn(1)
    const loose = [call(1, approve(5n)), call(2, approve(5n)), call(3, swap())]
    const prepared = await prepare(rig, crypto, loose)
    const answer = await rig.call('accountOperateMany', rig.id, prepared.map((one) => one.request))
    expect(answer.ok).toBe(true)
    expect(rig.keystone.asked).toBe(3)
    expect(rig.keystone.batches).toEqual([])
    for (const [at, one] of prepared.entries()) expect((await crypto.finish(loose[at] as Operation, one.carry, answer.signatures[at])).ok, String(at)).toBe(true)
  })

})

describe('a series signed through the browser\'s own proxy and signMany', () => {
  beforeEach(({ skip }) => { skip(!browserAvailable, NEEDS_BROWSER) })

  it('is one accountOperateMany call, one batch code and three signed transactions, each the one the key itself makes, and nothing asked one at a time', async () => {
    const rig = ethRig()
    const signed = await signedByTheWallet(rig, STEPS)
    const { done } = signed
    expect(done.ok, JSON.stringify(done)).toBe(true)
    expect(rig.calls.filter((fn) => fn === 'accountOperateMany')).toHaveLength(1)
    expect(rig.calls).not.toContain('accountOperate')
    expect(rig.keystone.asked).toBe(1)
    expect(rig.keystone.batches).toHaveLength(1)
    expect(rig.keystone.batches[0]).toHaveLength(3)
    expect(rig.keystone.refusals).toEqual([])
    const kept = (done as { value: Uint8Array[] }).value
    expect(kept.map(hex)).toEqual(await signedByTheKey(signed))
    expect(signed.places).toEqual({ signed: 3, unsigned: 0 })
    expect(rig.strike).not.toHaveBeenCalled()
  })

  it('is the same one call when the person has the device shown the three codes one at a time instead, and the same three transactions', async () => {
    const offered: unknown[] = []
    const rig = ethRig({
      device: (keystone) => ({
        exchange: async (shown: never, call?: { canSplit?: boolean }) => {
          offered.push(call?.canSplit)
          return call?.canSplit === true ? { ok: false, reason: 'split' } : await keystone.exchange(shown)
        }
      })
    })
    const signed = await signedByTheWallet(rig, STEPS)
    const { done } = signed
    expect(done.ok, JSON.stringify(done)).toBe(true)
    expect(rig.calls.filter((fn) => fn === 'accountOperateMany')).toHaveLength(1)
    expect(rig.calls).not.toContain('accountOperate')
    // The batch code was offered the way out, and each of the three codes after it was not.
    expect(offered).toEqual([true, undefined, undefined, undefined])
    expect(rig.keystone.batches).toEqual([])
    expect(rig.keystone.seen).toHaveLength(3)
    expect((done as { value: Uint8Array[] }).value.map(hex)).toEqual(await signedByTheKey(signed))
  })

  it('is one call and one code at a time for a series the firmware\'s rule does not take, with the same transactions the key makes', async () => {
    const rig = ethRig()
    const signed = await signedByTheWallet(rig, LOOSE)
    const { done } = signed
    expect(done.ok, JSON.stringify(done)).toBe(true)
    expect(rig.calls.filter((fn) => fn === 'accountOperateMany')).toHaveLength(1)
    expect(rig.keystone.asked).toBe(3)
    expect((done as { value: Uint8Array[] }).value.map(hex)).toEqual(await signedByTheKey(signed))
  })

  it('keeps nothing when the device signs one transaction of the batch over something else: the Account fails the call, and the wallet signs none', async () => {
    const rig = ethRig()
    rig.keystone.switches.batch.wrongAt = 1
    const { done, places } = await signedByTheWallet(rig, STEPS)
    expect(done).toEqual({ ok: false, reason: 'failed' })
    expect(places).toEqual({ signed: 0, unsigned: 3 })
    expect(rig.calls.filter((fn) => fn === 'accountOperateMany')).toHaveLength(1)
  })

  it('keeps nothing, and lets the person\'s no through as it is, when the person says no on the device', async () => {
    const rig = ethRig()
    rig.keystone.switches.reject = true
    const { done, places } = await signedByTheWallet(rig, STEPS)
    expect(done).toEqual({ ok: false, reason: 'rejected' })
    expect(places).toEqual({ signed: 0, unsigned: 3 })
  })
})
