import { describe, expect, it, vi } from 'vitest'
import { ECDSA, SCHNORR } from '../site/account/key-list.js'
import { createExclusive, createOperate } from '../site/account/operate.js'
import { ethRig } from './support/eth-rig.ts'
import { seedOf } from './support/software-device.ts'
import { SoftKeystone } from './soft-keystone/index.ts'
import { eip1559Transaction, legacyTransaction } from './soft-keystone/rlp.ts'

// When the Account asks the device, and when it does not: what it refuses first, the limits of what the device reads, one request at a
// time, and a wait that nothing but the person, the page or the browser ends.

const PATH = "m/44'/60'/0'/0/0"
const text = (value: string): Uint8Array => new TextEncoder().encode(value)
const tagged = (tag: number, body: Uint8Array): Uint8Array => Uint8Array.from([tag, ...body])
const request = (payloadType: string, payload: unknown, path: unknown = PATH, scheme: unknown = ECDSA): Record<string, unknown> => ({ scheme, path, payloadType, payload, context: {} })
const message = (body = 'hello world'): Record<string, unknown> => request('eth-personal-message', tagged(2, text(body)))
const bigMessage = (length: number): Record<string, unknown> => request('eth-personal-message', tagged(2, new Uint8Array(length).fill(0x61)))

describe('what is answered without asking the device', () => {
  it('refuses a typed transaction the firmware does not take, and a chain id no request can carry', async () => {
    const { keystone, id, call } = ethRig()
    const typed = (type: number): Uint8Array => tagged(1, Uint8Array.from([type, ...eip1559Transaction({ chain: 1 }).subarray(1)]))
    for (const type of [0x01, 0x03, 0x04, 0x05, 0x7f]) expect(await call('accountOperate', id, request('eth-transaction', typed(type))), String(type)).toEqual({ ok: false, reason: 'unsupported' })
    expect(await call('accountOperate', id, request('eth-transaction', tagged(1, legacyTransaction({ chain: 2n ** 53n + 2n }))))).toEqual({ ok: false, reason: 'unsupported' })
    // The one the firmware takes, and a legacy one, are asked.
    expect(await call('accountOperate', id, request('eth-transaction', typed(0x02)))).toMatchObject({ ok: true })
    expect(keystone.asked).toBe(1)
  })

  it('refuses what is not an Ethereum request of this account, by the reason the browser reads', async () => {
    const { keystone, id, call } = ethRig({ paths: ["m/44'/60'/0'", "m/84'/0'/0'"] })
    const cases: Array<[string, string, Record<string, unknown>]> = [
      ['a Bitcoin PSBT at an Ethereum path', 'path-not-served', request('btc-psbt', new Uint8Array(40))],
      ['a Bitcoin message that is no frame of an address and a message', 'failed', request('btc-bip322', new Uint8Array(40))],
      ['a payload type of nobody', 'unsupported', request('constructor', new Uint8Array(40))],
      ['a signature of the other scheme', 'unsupported', request('eth-personal-message', tagged(2, text('x')), "m/86'/0'/0'/0/0", SCHNORR)],
      ['an Ethereum message under a Bitcoin key', 'path-not-served', request('eth-personal-message', tagged(2, text('x')), "m/84'/0'/0'/0/0")],
      ['a key the lists do not name', 'path-not-served', request('eth-personal-message', tagged(2, text('x')), "m/44'/60'/1'/0/0")],
      ['a path that is no path', 'path-not-served', request('eth-personal-message', tagged(2, text('x')), 'nonsense')],
      ['a path that is not text', 'path-not-served', request('eth-personal-message', tagged(2, text('x')), 7)],
      ['a payload with another tag than its type names', 'failed', request('eth-personal-message', tagged(1, text('x')))],
      ['a payload that is empty', 'failed', request('eth-personal-message', new Uint8Array())],
      ['a payload that is not bytes', 'unsupported', request('eth-personal-message', 'hello')],
      ['a payload of plain numbers', 'unsupported', request('eth-personal-message', [2, 1, 2])],
      ['no payload', 'unsupported', request('eth-personal-message', undefined)]
    ]
    for (const [name, reason, asked] of cases) expect(await call('accountOperate', id, asked), name).toEqual({ ok: false, reason })
    expect(await call('accountOperate', id, undefined)).toEqual({ ok: false, reason: 'unsupported' })
    expect(await call('accountOperate', 'nobody', message())).toEqual({ ok: false, reason: 'unknown-account' })
    expect(keystone.asked).toBe(0)
  })

  it('takes a payload that is a view of a larger buffer, as a message of the browser\'s channel arrives', async () => {
    const { id, call } = ethRig()
    const wide = Uint8Array.from([9, 9, 2, ...text('hello world'), 9])
    expect(await call('accountOperate', id, request('eth-personal-message', wide.subarray(2, 14)))).toMatchObject({ ok: true })
    expect(await call('accountOperate', id, request('eth-personal-message', new DataView(wide.buffer, 2, 12)))).toMatchObject({ ok: true })
  })
})

describe('the limits of what the device reads', () => {
  it('answers payload-too-large for a request past 14 KiB of CBOR, to the byte, before the device is asked', async () => {
    const { keystone, id, call } = ethRig()
    expect(await call('accountOperate', id, bigMessage(14_000))).toMatchObject({ ok: true })
    const overhead = (keystone.shown[0] as unknown as { cbor: Uint8Array }).cbor.length - 14_000
    const most = 14_336 - overhead
    expect(await call('accountOperate', id, bigMessage(most))).toMatchObject({ ok: true })
    expect((keystone.shown.at(-1) as unknown as { cbor: Uint8Array }).cbor.length).toBe(14_336)
    expect(keystone.refusals).toEqual([])
    const asked = keystone.asked
    for (const length of [most + 1, 20_000, 65_000]) expect(await call('accountOperate', id, bigMessage(length)), String(length)).toEqual({ ok: false, reason: 'payload-too-large' })
    expect(keystone.asked).toBe(asked)
  })

  it('answers payload-too-large for a request that would need more than 256 parts at the fragment size shown, to the part', async () => {
    const rig = ethRig({ fragmentSize: 12 })
    expect(await rig.call('accountOperate', rig.id, bigMessage(2900))).toMatchObject({ ok: true })
    expect(rig.keystone.shown[0]?.parts.length).toBeLessThanOrEqual(256)
    const asked = rig.keystone.asked
    expect(await rig.call('accountOperate', rig.id, bigMessage(3100))).toEqual({ ok: false, reason: 'payload-too-large' })
    expect(rig.keystone.asked).toBe(asked)
  })
})

describe('a request the device does not answer', () => {
  it('is rejected when the person says no, with nothing signed and the request seen', async () => {
    const { keystone, id, call } = ethRig()
    keystone.switches.reject = true
    expect(await call('accountOperate', id, message())).toEqual({ ok: false, reason: 'rejected' })
    expect(keystone.seen).toHaveLength(1)
    expect(keystone.answers).toEqual([])
    keystone.switches.reject = false
    expect(await call('accountOperate', id, message())).toMatchObject({ ok: true })
  })

  it('is refused by the firmware when it is not its own device, and signs nothing', async () => {
    const stranger = new SoftKeystone(seedOf('another device'))
    const { id, call } = ethRig({ device: () => stranger })
    expect(await call('accountOperate', id, message())).toEqual({ ok: false, reason: 'rejected' })
    expect(stranger.refusals).toEqual(['MasterFingerprintMismatch'])
    expect(stranger.answers).toEqual([])
  })
})

describe('one request at a time, and no clock', () => {
  it('answers failed to a second request while one is open, and takes the next once the first has ended, however it ended', async () => {
    const { keystone, id, call } = ethRig()
    let release = (): void => {}
    keystone.switches.wait = new Promise<void>((resolve) => { release = resolve })
    const first = call('accountOperate', id, message('first'))
    await vi.waitFor(() => { expect(keystone.seen).toHaveLength(1) })
    expect(await call('accountOperate', id, message('second'))).toEqual({ ok: false, reason: 'failed' })
    expect(await call('accountOperate', id, request('btc-psbt', new Uint8Array(40)))).toEqual({ ok: false, reason: 'failed' })
    expect(keystone.asked).toBe(1)
    release()
    expect(await first).toMatchObject({ ok: true })
    keystone.switches.wait = undefined
    expect(await call('accountOperate', id, message('third'))).toMatchObject({ ok: true })
    keystone.switches.reject = true
    expect(await call('accountOperate', id, message('fourth'))).toEqual({ ok: false, reason: 'rejected' })
    expect(await call('accountOperate', id, message('fifth'))).toEqual({ ok: false, reason: 'rejected' })
  })

  it('shares its one slot with whatever else uses the device, so that a call of several requests is refused while one is open and refuses the next', async () => {
    const exclusive = createExclusive()
    const { keystone, store, id } = ethRig()
    const operate = createOperate({ device: keystone as never, exclusive })
    expect(operate.exclusive).toBe(exclusive)
    let release = (): void => {}
    const held = exclusive(async () => await new Promise<{ ok: true }>((resolve) => { release = () => { resolve({ ok: true }) } }))
    expect(await operate({}, store.account(id) as never, message() as never)).toEqual({ ok: false, reason: 'failed' })
    expect(await exclusive(async () => ({ ok: true }))).toEqual({ ok: false, reason: 'failed' })
    release()
    expect(await held).toEqual({ ok: true })
    expect(await operate({}, store.account(id) as never, message() as never)).toMatchObject({ ok: true })
    expect(await exclusive(async () => { throw new Error('the work broke') })).toEqual({ ok: false, reason: 'failed' })
    expect(await exclusive(async () => ({ ok: true }))).toEqual({ ok: true })
  })

  it('takes the next request after a device that threw', async () => {
    let calls = 0
    const { id, call, keystone } = ethRig({ device: (device) => ({ exchange: async (shown: never) => { calls += 1; if (calls === 1) throw new Error('the camera is gone'); return await device.exchange(shown) } }) })
    expect(await call('accountOperate', id, message())).toEqual({ ok: false, reason: 'failed' })
    expect(await call('accountOperate', id, message())).toMatchObject({ ok: true })
    expect(keystone.asked).toBe(1)
  })

  it('waits as long as the person takes: nothing in the host ends a request by time', async () => {
    vi.useFakeTimers()
    try {
      const { keystone, id, call } = ethRig()
      let release = (): void => {}
      keystone.switches.wait = new Promise<void>((resolve) => { release = resolve })
      let settled = false
      const pending = call('accountOperate', id, message()).then((answer) => { settled = true; return answer })
      await vi.waitFor(() => { expect(keystone.seen).toHaveLength(1) })
      // A day, a month, a year.
      for (const step of [86_400_000, 30 * 86_400_000, 365 * 86_400_000]) {
        await vi.advanceTimersByTimeAsync(step)
        expect(settled).toBe(false)
      }
      release()
      await vi.advanceTimersByTimeAsync(1)
      expect(await pending).toMatchObject({ ok: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('hands the device the browser\'s signal, so that the page that ends the call ends the wait, and does not ask a call that is already over', async () => {
    const seen: unknown[] = []
    const { account, id, keystone } = ethRig({ device: (device) => ({ exchange: async (shown: never, options?: { signal?: unknown }) => { seen.push(options?.signal); return await device.exchange(shown) } }) })
    const live = new AbortController()
    const operate = account.protocol.accountOperate as (context: unknown, id: string, request: unknown) => Promise<unknown>
    expect(await operate({ depth: 0, signal: live.signal }, id, message())).toMatchObject({ ok: true })
    expect(seen).toEqual([live.signal])
    const over = new AbortController()
    over.abort()
    expect(await operate({ depth: 0, signal: over.signal }, id, message())).toEqual({ ok: false, reason: 'failed' })
    expect(keystone.asked).toBe(1)
    expect(await operate(undefined, id, message())).toMatchObject({ ok: true })
  })
})
