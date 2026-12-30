import { describe, expect, it, vi } from 'vitest'
import { ECDSA, SCHNORR } from '../site/account/key-list.js'
import { batchRule } from '../site/account/eth-batch.js'
import { MAX_BATCH_REQUESTS, SIGN_MANY_SCHEMES } from '../site/account/operate.js'
import { ethRig } from './support/eth-rig.ts'
import { approve, expected, hex, message, PATH, swap, swapSeries, transaction, transfer } from './support/eth-series.ts'
import { answerParts } from './support/signing-request.ts'
import { SoftKeystone } from './soft-keystone/index.ts'

// A call of several requests (`accountOperateMany`) over a software Keystone, straight into the Account: a swap's series as one code when
// the firmware's rule takes it, one code at a time ("2 of 5") when it does not or the device is another, and all or none in every case.
// The browser's own proxy asks this through `signMany`, and the Ethereum Crypto side is in eth-batch-browser; the person's way out of a batch code is in batch-split.

const ETH = "m/44'/60'/0'"
const many = async (rig: ReturnType<typeof ethRig>, requests: unknown): Promise<any> => await rig.call('accountOperateMany', rig.id, requests)
const typeOf = (shown: unknown): string => (shown as { type: string }).type
const shownTypes = (keystone: SoftKeystone): string[] => keystone.shown.map(typeOf)

/** A rig whose device writes down the place in a series it is shown each code at, and may be changed in between. */
function watched (options: { name?: string, onAsk?: (asked: number, keystone: SoftKeystone) => void } = {}) {
  const positions: unknown[] = []
  const notes: string[] = []
  const rig = ethRig({
    ...(options.name === undefined ? {} : { name: options.name }),
    note: (reason: string, detail: string) => notes.push(`${reason}|${detail}`),
    device: (keystone) => ({
      exchange: async (shown: never, call?: { position?: unknown }) => {
        positions.push(call?.position)
        options.onAsk?.(positions.length, keystone)
        return await keystone.exchange(shown)
      }
    })
  })
  return { rig, positions, notes }
}

describe('the firmware\'s rule for a batch', () => {
  const read = (...inputs: Uint8Array[]): Array<{ data: Uint8Array }> => inputs.map((data) => ({ data }))

  it('takes one to three transactions: one of any call, two when the first approves, three when the first approves nothing and the second approves', () => {
    expect(batchRule(read(swap()))).toBeNull()
    expect(batchRule(read(approve(5n), swap()))).toBeNull()
    expect(batchRule(read(approve(0n), approve(5n), swap()))).toBeNull()
    // The last of two or three is the swap, whatever it is.
    expect(batchRule(read(approve(5n), approve(0n)))).toBeNull()
    expect(batchRule(read(approve(0n), approve(5n), new Uint8Array()))).toBeNull()
  })

  it('refuses none, four, a first that is not an approval, a revoke of something, and a second that is not an approval', () => {
    expect(batchRule([])).toBe('count')
    expect(batchRule(read(approve(0n), approve(0n), approve(5n), swap()))).toBe('count')
    expect(batchRule(read(transfer(5n), swap()))).toBe('first-not-approval')
    expect(batchRule(read(swap(), swap()))).toBe('first-not-approval')
    expect(batchRule(read(approve(1n), approve(5n), swap()))).toBe('first-not-revoke')
    expect(batchRule(read(approve(0n), transfer(5n), swap()))).toBe('second-not-approval')
    expect(batchRule(read(approve(0n), swap(), swap()))).toBe('second-not-approval')
  })

  it('reads an approval as the firmware does, to the byte: 68 bytes and its selector', () => {
    expect(batchRule(read(Uint8Array.from([...approve(5n), 0]), swap()))).toBe('first-not-approval')
    expect(batchRule(read(approve(5n).subarray(0, 67), swap()))).toBe('first-not-approval')
    expect(batchRule(read(Uint8Array.from([0x09, 0x5e, 0xa7, 0xb4, ...approve(5n).subarray(4)]), swap()))).toBe('first-not-approval')
    expect(batchRule([{ data: undefined as never }, { data: swap() }])).toBe('first-not-approval')
  })
})

describe('a series that is one code', () => {
  it('is an approval of nothing, an approval and the swap in one code, answered with one signature for each, each the key\'s own', async () => {
    const { rig, notes } = watched()
    const series = swapSeries()
    const answer = await many(rig, series)
    expect(answer.ok).toBe(true)
    expect(answer.signatures).toHaveLength(3)
    series.forEach((request, at) => { expect(hex(answer.signatures[at]), String(at)).toBe(hex(expected(request))) })
    expect(rig.keystone.asked).toBe(1)
    expect(shownTypes(rig.keystone)).toEqual(['eth-batch-sign-request'])
    expect(rig.keystone.refusals).toEqual([])
    expect(notes).toEqual([])
  })

  it('shows the device each transaction as a request of its own: its own request id, the one path under the device\'s fingerprint, the address, the chain and the site', async () => {
    const rig = ethRig()
    const answer = await many(rig, swapSeries({ chain: 137 }))
    expect(answer.ok).toBe(true)
    const [batch] = rig.keystone.batches
    expect(batch).toHaveLength(3)
    expect(new Set(batch?.map((request) => hex(request.requestId as Uint8Array))).size).toBe(3)
    for (const request of batch ?? []) {
      expect(request).toMatchObject({ dataType: 4, chainId: 137, path: PATH, fingerprint: rig.keystone.master.fingerprint, origin: 'Orivon' })
      expect((request.requestId?.[6] ?? 0) >> 4).toBe(4)
      expect(request.address).toHaveLength(20)
    }
  })

  it('may be two transactions, of the legacy kind or the typed one, and the person is shown no place in a series: it is one code', async () => {
    for (const legacy of [false, true]) {
      const { rig, positions } = watched()
      const series = [transaction(approve(1_000n), 0, { legacy }), transaction(swap(), 1, { legacy })]
      const answer = await many(rig, series)
      expect(answer.ok, String(legacy)).toBe(true)
      series.forEach((request, at) => { expect(hex(answer.signatures[at])).toBe(hex(expected(request))) })
      expect(shownTypes(rig.keystone)).toEqual(['eth-batch-sign-request'])
      expect(rig.keystone.batches[0]?.map((request) => request.dataType)).toEqual(legacy ? [1, 1] : [4, 4])
      expect(positions).toEqual([undefined])
    }
  })

  it('may mix the legacy kind and the typed one, and be at any address of the account', async () => {
    const rig = ethRig()
    const path = "m/44'/60'/0'/0/7"
    const series = [transaction(approve(0n), 0, { legacy: true, path }), transaction(approve(9n), 1, { path }), transaction(swap(), 2, { legacy: true, path })]
    const answer = await many(rig, series)
    expect(answer.ok).toBe(true)
    series.forEach((request, at) => { expect(hex(answer.signatures[at])).toBe(hex(expected(request))) })
    expect(rig.keystone.batches[0]?.every((request) => request.path === path)).toBe(true)
  })

  it('is shown as parts the device accepts, the same size and none over 1536 characters, at a size the person set', async () => {
    const rig = ethRig({ fragmentSize: 100 })
    expect((await many(rig, swapSeries())).ok).toBe(true)
    const [code] = rig.keystone.shown
    expect(code?.parts.length).toBeGreaterThan(3)
    expect(Math.max(...(code?.parts ?? []).map((part) => part.length))).toBeLessThanOrEqual(1536)
    expect(rig.keystone.refusals).toEqual([])
  })

  it('is answered by the device in any order of the signatures, and each is matched to its own request by the id it repeats', async () => {
    const rig = ethRig()
    rig.keystone.switches.batch.reverse = true
    const series = swapSeries()
    const answer = await many(rig, series)
    expect(answer.ok).toBe(true)
    series.forEach((request, at) => { expect(hex(answer.signatures[at]), String(at)).toBe(hex(expected(request))) })
    // The device did answer in the other order: its last signature is the first request's, so the order was not the one given back.
    expect(rig.keystone.answers).toHaveLength(3)
  })

  it('is read from a code whose parts the camera gave in any order, repeated, between frames that are not parts', async () => {
    const rig = ethRig({
      device: (keystone) => {
        keystone.switches.answerFragment = 40
        return { exchange: async (shown: never) => { const done = await keystone.exchange(shown); return done.ok ? { ok: true, parts: ['not a code', ...[...done.parts].reverse(), ...done.parts.slice(0, 2)] } : done } }
      }
    })
    const series = swapSeries()
    const answer = await many(rig, series)
    expect(answer.ok).toBe(true)
    expect(rig.keystone.lastParts.length).toBeGreaterThan(3)
    series.forEach((request, at) => { expect(hex(answer.signatures[at])).toBe(hex(expected(request))) })
  })
})

describe('a series that is one code at a time', () => {
  const MISSES: Array<[string, () => Array<Record<string, unknown>>, string]> = [
    ['two transactions whose first is not an approval', () => [transaction(transfer(5n), 0), transaction(swap(), 1)], 'rule-first-not-approval'],
    ['four transactions', () => [transaction(approve(0n), 0), transaction(approve(0n), 1), transaction(approve(5n), 2), transaction(swap(), 3)], 'rule-count'],
    ['three whose first approves something', () => [transaction(approve(1n), 0), transaction(approve(5n), 1), transaction(swap(), 2)], 'rule-first-not-revoke'],
    ['three whose second is not an approval', () => [transaction(approve(0n), 0), transaction(transfer(5n), 1), transaction(swap(), 2)], 'rule-second-not-approval'],
    ['two transactions at two addresses', () => [transaction(approve(5n), 0), transaction(swap(), 1, { path: "m/44'/60'/0'/0/1" })], 'path']
  ]

  it.each(MISSES)('is %s: each is asked as a request of its own, with its place in the series, and the signatures come back in order', async (_name, make, why) => {
    const { rig, positions, notes } = watched()
    const series = make()
    const answer = await many(rig, series)
    expect(answer.ok).toBe(true)
    expect(answer.signatures).toHaveLength(series.length)
    series.forEach((request, at) => { expect(hex(answer.signatures[at]), String(at)).toBe(hex(expected(request))) })
    expect(rig.keystone.asked).toBe(series.length)
    expect(new Set(shownTypes(rig.keystone))).toEqual(new Set(['eth-sign-request']))
    expect(rig.keystone.batches).toEqual([])
    expect(positions).toEqual(series.map((_, at) => ({ index: at + 1, count: series.length })))
    // A report can say why the person was asked so often.
    expect(notes).toEqual([`one-by-one|eth-batch ${why}`])
  })

  it('is what a series of messages, or of a message and a transaction, is, for the Ethereum requests that are no transactions', async () => {
    const { rig, positions } = watched()
    const series = [message('first'), transaction(approve(5n), 0), message('third')]
    const answer = await many(rig, series)
    expect(answer.ok).toBe(true)
    series.forEach((request, at) => { expect(hex(answer.signatures[at])).toBe(hex(expected(request))) })
    expect(shownTypes(rig.keystone)).toEqual(['eth-sign-request', 'eth-sign-request', 'eth-sign-request'])
    expect(positions).toEqual([{ index: 1, count: 3 }, { index: 2, count: 3 }, { index: 3, count: 3 }])
  })

  it('is what one request is: no place in a series, and the code of a request of its own, whatever its call', async () => {
    const { rig, positions } = watched()
    const answer = await many(rig, [transaction(swap(), 0)])
    expect(answer.ok).toBe(true)
    expect(answer.signatures).toHaveLength(1)
    expect(shownTypes(rig.keystone)).toEqual(['eth-sign-request'])
    expect(positions).toEqual([undefined])
  })

  it('is what every device but a Keystone is shown, even a swap\'s series: the code of a batch is Keystone\'s alone', async () => {
    for (const name of ['Passport', 'Jade', 'SeedSigner', 'Krux', 'QR signer']) {
      const { rig, positions, notes } = watched({ name })
      const series = swapSeries()
      const answer = await many(rig, series)
      expect(answer.ok, name).toBe(true)
      series.forEach((request, at) => { expect(hex(answer.signatures[at]), name).toBe(hex(expected(request))) })
      expect(new Set(shownTypes(rig.keystone)), name).toEqual(new Set(['eth-sign-request']))
      expect(positions, name).toEqual([{ index: 1, count: 3 }, { index: 2, count: 3 }, { index: 3, count: 3 }])
      // A device that is not a Keystone is never offered one, so there is nothing to explain.
      expect(notes, name).toEqual([])
    }
  })

  it('is what a series is when its code would be more than the device reads, though each request fits: one code at a time', async () => {
    const { rig, positions, notes } = watched()
    const series = [transaction(approve(0n), 0), transaction(approve(5n), 1), transaction(Uint8Array.from({ length: 13_900 }, (_, at) => at % 251), 2)]
    const answer = await many(rig, series)
    expect(answer.ok).toBe(true)
    series.forEach((request, at) => { expect(hex(answer.signatures[at])).toBe(hex(expected(request))) })
    expect(shownTypes(rig.keystone)).toEqual(['eth-sign-request', 'eth-sign-request', 'eth-sign-request'])
    expect(positions).toHaveLength(3)
    expect(notes).toEqual(['one-by-one|eth-batch size'])
    // And the same series without the weight is one code.
    const light = watched()
    expect((await many(light.rig, [series[0], series[1], transaction(swap(), 2)])).ok).toBe(true)
    expect(shownTypes(light.rig.keystone)).toEqual(['eth-batch-sign-request'])
  })

  it('is at most eight requests, as a call is: the eighth is asked and a ninth call is refused before any code is shown', async () => {
    expect(MAX_BATCH_REQUESTS).toBe(8)
    const rig = ethRig()
    const eight = Array.from({ length: 8 }, (_, at) => message(`m${String(at)}`))
    const answer = await many(rig, eight)
    expect(answer.ok).toBe(true)
    expect(answer.signatures).toHaveLength(8)
    const asked = rig.keystone.asked
    expect(await many(rig, [...eight, message('ninth')])).toEqual({ ok: false, reason: 'failed' })
    expect(rig.keystone.asked).toBe(asked)
  })
})

describe('all or none', () => {
  const failed = { ok: false, reason: 'failed' }

  it('fails the whole call when one signature of a batch is not the key\'s of its request: a wrong digest, another request\'s id, a signature left out or repeated, one that was not asked', async () => {
    const SWITCHES: Array<[string, Partial<SoftKeystone['switches']['batch']>, string]> = [
      ['over another digest', { wrongAt: 1 }, 'answer-signature-2'],
      ['over another digest, the last', { wrongAt: 2 }, 'answer-signature-3'],
      ['of another id', { otherIdAt: 0 }, 'answer-request-id-1'],
      ['left out', { dropLast: true }, 'answer-count'],
      ['the first in place of the last', { repeatFirst: true }, 'answer-request-id-1'],
      ['one more than asked', { extra: true }, 'answer-count']
    ]
    for (const [name, switches, detail] of SWITCHES) {
      const { rig, notes } = watched()
      Object.assign(rig.keystone.switches.batch, switches)
      expect(await many(rig, swapSeries()), name).toEqual(failed)
      expect(rig.keystone.asked, name).toBe(1)
      expect(notes, name).toEqual([`failed|eth-batch ${detail}`])
    }
  })

  it('fails the whole call when every answer is the signature of another key, or of nothing, or has no request id', async () => {
    const CASES: Array<[string, Partial<SoftKeystone['switches']>]> = [
      ['another key', { signWith: (path: string) => new SoftKeystone(Uint8Array.from({ length: 32 }, (_, at) => at + 1)).node(path).privateKey }],
      ['no signature', { rs: new Uint8Array(64) }],
      ['no request id', { noRequestId: true }],
      ['another request\'s id', { otherRequestId: true }]
    ]
    for (const [name, switches] of CASES) {
      const rig = ethRig()
      Object.assign(rig.keystone.switches, switches)
      expect(await many(rig, swapSeries()), name).toEqual(failed)
    }
  })

  it('fails a batch the device answers with something that is not an eth-batch-signature, an eth-signature, or no code at all', async () => {
    const wrong = (parts: unknown): ReturnType<typeof ethRig> => ethRig({ device: () => ({ exchange: async () => ({ ok: true, parts }) }) })
    for (const parts of [[], ['hello'], [7], 'ur:eth-batch-signature/']) {
      const rig = wrong(parts)
      expect(await many(rig, swapSeries()), JSON.stringify(parts)).toEqual(failed)
    }
    // An eth-signature of one request, which is what a device that did not read the batch might answer.
    const single = ethRig({ device: () => ({ exchange: async () => ({ ok: true, parts: answerParts() }) }) })
    expect(await many(single, swapSeries())).toEqual(failed)
  })

  it('refuses a batch the firmware refuses: the person is shown the device\'s refusal, nothing is signed, and the call is rejected', async () => {
    const stranger = new SoftKeystone(Uint8Array.from({ length: 32 }, (_, at) => 9 * at + 1))
    const rig = ethRig({ device: () => stranger })
    expect(await many(rig, swapSeries())).toEqual({ ok: false, reason: 'rejected' })
    expect(stranger.refusals).toEqual(['MasterFingerprintMismatch'])
    expect(stranger.answers).toEqual([])
  })

  it('is rejected when the person says no to a batch, and when the person says no to the third code of a series', async () => {
    const batch = ethRig()
    batch.keystone.switches.reject = true
    expect(await many(batch, swapSeries())).toEqual({ ok: false, reason: 'rejected' })
    expect(batch.keystone.answers).toEqual([])
    const { rig } = watched({ onAsk: (asked, keystone) => { keystone.switches.reject = asked === 3 } })
    expect(await many(rig, [message('a'), message('b'), message('c'), message('d')])).toEqual({ ok: false, reason: 'rejected' })
    expect(rig.keystone.asked).toBe(3)
    // The signatures of the first two were made on the device but are not given: the call gave nothing.
    expect(rig.keystone.answers).toHaveLength(2)
  })

  it('fails a series one code at a time when one answer is wrong, and gives no signature of the others', async () => {
    const { rig, notes } = watched({ onAsk: (asked, keystone) => { keystone.switches.digest = asked === 3 ? new Uint8Array(32).fill(7) : undefined } })
    const answer = await many(rig, [message('a'), message('b'), message('c'), message('d')])
    expect(answer).toEqual(failed)
    expect(rig.keystone.asked).toBe(3)
    expect(notes).toEqual(['failed|answer-signature'])
  })

  it('refuses before the first code is shown a series with a request the Account would refuse, whichever place it has', async () => {
    const rig = ethRig({ paths: [ETH, "m/84'/0'/0'"] })
    const good = [message('a'), message('b')]
    const CASES: Array<[string, unknown, string]> = [
      ['a payload type of nobody', { ...message('x'), payloadType: 'constructor' }, 'unsupported'],
      ['a payload that is not bytes', { ...message('x'), payload: 'hello' }, 'unsupported'],
      ['a request that is not a request', undefined, 'unsupported'],
      ['the other scheme, which does not list sign-many', { ...message('x'), scheme: SCHNORR }, 'unsupported'],
      ['a path the lists do not name', message('x', "m/44'/60'/1'/0/0"), 'path-not-served'],
      ['an Ethereum message under a Bitcoin key', message('x', "m/84'/0'/0'/0/0"), 'path-not-served'],
      ['a typed transaction the firmware does not take', { ...transaction(swap(), 0), payload: Uint8Array.from([1, 0x01, ...(transaction(swap(), 0)['payload'] as Uint8Array).subarray(2)]) }, 'unsupported'],
      ['a payload that does not read', { ...message('x'), payload: Uint8Array.of(7, 1, 2) }, 'failed'],
      ['a Bitcoin PSBT that does not read', { scheme: ECDSA, path: "m/84'/0'/0'/0/0", payloadType: 'btc-psbt', payload: new Uint8Array(10), context: {} }, 'failed']
    ]
    for (const [name, bad, reason] of CASES) {
      for (const series of [[bad, ...good], [...good, bad], [good[0], bad, good[1]]]) {
        expect(await many(rig, series), name).toEqual({ ok: false, reason })
      }
    }
    expect(rig.keystone.asked).toBe(0)
  })

  it('refuses a call that is not a list of one to eight requests, and an account that is nobody\'s', async () => {
    const rig = ethRig()
    for (const requests of [undefined, null, 'hello', {}, [], Array.from({ length: 9 }, () => message())]) {
      expect(await many(rig, requests), JSON.stringify(requests)?.slice(0, 20)).toEqual(failed)
    }
    expect(await rig.call('accountOperateMany', 'nobody', [message()])).toEqual({ ok: false, reason: 'unknown-account' })
    expect(rig.keystone.asked).toBe(0)
  })

  it('never lists the schemes that do not list sign-many: the Account lists only the ECDSA scheme\'s, as the manifest does', async () => {
    const { readFile } = await import('node:fs/promises')
    const manifest = JSON.parse(await readFile(new URL('../orivon.json', import.meta.url), 'utf8')) as { integrations: Array<{ descriptors: Array<{ algorithm: { scheme: string, capabilities: string[] } }> }> }
    const named = manifest.integrations[0]?.descriptors.filter(({ algorithm }) => algorithm.capabilities.includes('sign-many')).map(({ algorithm }) => algorithm.scheme)
    expect(named).toEqual([...SIGN_MANY_SCHEMES])
    expect(SIGN_MANY_SCHEMES).toEqual([ECDSA])
  })
})

describe('one call at a time, and a call that ends', () => {
  it('shares the one slot: a second call, of one or of several, is failed while a series is open, and the series is not hurt', async () => {
    const rig = ethRig()
    let release = (): void => {}
    rig.keystone.switches.wait = new Promise<void>((resolve) => { release = resolve })
    const first = many(rig, swapSeries())
    await vi.waitFor(() => { expect(rig.keystone.batches).toHaveLength(1) })
    expect(await many(rig, [message('x')])).toEqual({ ok: false, reason: 'failed' })
    expect(await rig.call('accountOperate', rig.id, message('y'))).toEqual({ ok: false, reason: 'failed' })
    expect(rig.keystone.asked).toBe(1)
    release()
    expect((await first).ok).toBe(true)
    rig.keystone.switches.wait = undefined
    expect((await many(rig, [message('z')])).ok).toBe(true)
  })

  it('waits as long as the person takes between its codes: no clock of its own', async () => {
    vi.useFakeTimers()
    try {
      const rig = ethRig()
      let release = (): void => {}
      rig.keystone.switches.wait = new Promise<void>((resolve) => { release = resolve })
      let settled = false
      const pending = many(rig, [message('a'), message('b')]).then((answer) => { settled = true; return answer })
      await vi.waitFor(() => { expect(rig.keystone.seen).toHaveLength(1) })
      for (const step of [86_400_000, 30 * 86_400_000, 365 * 86_400_000]) {
        await vi.advanceTimersByTimeAsync(step)
        expect(settled).toBe(false)
      }
      release()
      await vi.advanceTimersByTimeAsync(1)
      expect((await pending).ok).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('hands the browser\'s signal to every code, does not ask when the call is over already, and ends the series when the call ends in the middle of it', async () => {
    const signals: unknown[] = []
    const live = new AbortController()
    const rig = ethRig({
      device: (keystone) => ({
        exchange: async (shown: never, call?: { signal?: AbortSignal }) => {
          signals.push(call?.signal)
          if (signals.length === 2) { live.abort(); throw new DOMException('The request was cancelled', 'AbortError') }
          return await keystone.exchange(shown)
        }
      })
    })
    const operate = rig.account.protocol.accountOperateMany as (context: unknown, id: string, requests: unknown) => Promise<unknown>
    expect(await operate({ depth: 0, signal: live.signal }, rig.id, [message('a'), message('b'), message('c')])).toEqual({ ok: false, reason: 'failed' })
    expect(signals).toEqual([live.signal, live.signal])
    expect(rig.keystone.asked).toBe(1)
    expect(await operate({ depth: 0, signal: live.signal }, rig.id, [message('a'), message('b')])).toEqual({ ok: false, reason: 'failed' })
    expect(signals).toHaveLength(2)
    expect(await operate(undefined, rig.id, [message('a'), message('b')])).toMatchObject({ ok: true })
  })

  it('is refused by an Account whose host did not give it the call: unsupported, which is what makes the browser ask one by one', async () => {
    const { createQrAccount } = await import('../site/account/account.js')
    const { accountStore } = await import('../site/account/store.js')
    const { memoryStorage } = await import('./support/memory-storage.ts')
    const { pair } = await import('./support/eth-rig.ts')
    const keystone = new SoftKeystone(Uint8Array.from({ length: 32 }, (_, at) => at + 3))
    const store = accountStore(memoryStorage())
    const { id } = store.add(pair(keystone.multiAccountsCode([ETH], { device: keystone.name }))).account
    const bare = createQrAccount({ store, operate: async () => ({ ok: true, signature: new Uint8Array(65) }) })
    expect(await (bare.protocol.accountOperateMany as (...args: unknown[]) => Promise<unknown>)({}, id, [message()])).toEqual({ ok: false, reason: 'unsupported' })
  })
})

