import { describe, expect, it, vi } from 'vitest'
import { ethRig } from './support/eth-rig.ts'
import { expected, hex, message, swapSeries, transaction, transfer } from './support/eth-series.ts'
import type { SoftKeystone } from './soft-keystone/index.ts'

// A swap's series is one code, and while it is on show the person may ask for the same requests one code at a time: a device that cannot
// read a batch code. The device here is the person's answer: it says `split` to the code that offers it and is a Keystone for the rest. What
// ends with `split` is the batch code only; the call goes on in the same call of several requests, so the browser asks nothing again.

const many = async (rig: ReturnType<typeof ethRig>, requests: unknown): Promise<any> => await rig.call('accountOperateMany', rig.id, requests)
const typeOf = (shown: unknown): string => (shown as { type: string }).type

interface Asked { type: string, canSplit: boolean | undefined, position: unknown, signal: AbortSignal | undefined }

/** A Keystone behind a person who asks for the codes one at a time at the first code that offers it, unless `splits` is false. */
function behindAPerson (options: { splits?: boolean, onAsk?: (asked: number, keystone: SoftKeystone) => void } = {}) {
  const asked: Asked[] = []
  const notes: string[] = []
  const rig = ethRig({
    note: (reason: string, detail: string) => notes.push(`${reason}|${detail}`),
    device: (keystone) => ({
      exchange: async (shown: never, call?: { canSplit?: boolean, position?: unknown, signal?: AbortSignal }) => {
        asked.push({ type: typeOf(shown), canSplit: call?.canSplit, position: call?.position, signal: call?.signal })
        options.onAsk?.(asked.length, keystone)
        if (call?.canSplit === true && options.splits !== false) return { ok: false, reason: 'split' }
        return await keystone.exchange(shown)
      }
    })
  })
  return { rig, asked, notes }
}

describe('the codes of a series asked one at a time by the person', () => {
  it('are "1 of 3", "2 of 3" and "3 of 3" after the batch code, in the same call, with the signatures the key makes and no second batch', async () => {
    const { rig, asked, notes } = behindAPerson()
    const series = swapSeries()
    const answer = await many(rig, series)
    expect(answer.ok).toBe(true)
    expect(answer.signatures).toHaveLength(3)
    series.forEach((request, at) => { expect(hex(answer.signatures[at]), String(at)).toBe(hex(expected(request))) })
    expect(asked.map((one) => one.type)).toEqual(['eth-batch-sign-request', 'eth-sign-request', 'eth-sign-request', 'eth-sign-request'])
    expect(asked.map((one) => one.position)).toEqual([undefined, { index: 1, count: 3 }, { index: 2, count: 3 }, { index: 3, count: 3 }])
    // Only the batch code offers the way out.
    expect(asked.map((one) => one.canSplit)).toEqual([true, undefined, undefined, undefined])
    expect(rig.keystone.asked).toBe(3)
    expect(rig.keystone.batches).toEqual([])
    expect(rig.keystone.seen).toHaveLength(3)
    expect(rig.keystone.refusals).toEqual([])
    // Rule 19: a report says the device did not read the batch.
    expect(notes).toEqual(['one-by-one|eth-batch device-did-not-read-it'])
  })

  it('hold the one slot of the call all through, and give it up when the call ends', async () => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const { rig } = behindAPerson({ onAsk: (asked, keystone) => { if (asked === 3) keystone.switches.wait = gate } })
    const series = many(rig, swapSeries())
    await vi.waitFor(() => { expect(rig.keystone.asked).toBe(2) })
    expect(await many(rig, [message('x')])).toEqual({ ok: false, reason: 'failed' })
    expect(await rig.call('accountOperate', rig.id, message('y'))).toEqual({ ok: false, reason: 'failed' })
    release()
    expect((await series).ok).toBe(true)
    rig.keystone.switches.wait = undefined
    expect((await many(rig, [message('z')])).ok).toBe(true)
  })

  it('are each held to what a code of its own is held to: a wrong signature in the second fails the call, and nothing is given', async () => {
    const { rig, asked, notes } = behindAPerson({ onAsk: (count, keystone) => { keystone.switches.digest = count === 3 ? new Uint8Array(32).fill(7) : undefined } })
    expect(await many(rig, swapSeries())).toEqual({ ok: false, reason: 'failed' })
    expect(asked).toHaveLength(3)
    expect(notes).toEqual(['one-by-one|eth-batch device-did-not-read-it', 'failed|answer-signature'])
    expect(rig.keystone.answers).toHaveLength(2)
  })

  it('end the call as the person\'s no when the person says no to the third code, and the first two are not given', async () => {
    const { rig, asked } = behindAPerson({ onAsk: (count, keystone) => { keystone.switches.reject = count === 4 } })
    expect(await many(rig, swapSeries())).toEqual({ ok: false, reason: 'rejected' })
    expect(asked).toHaveLength(4)
    expect(rig.keystone.answers).toHaveLength(2)
  })

  it('give the browser\'s signal to each code, and end the call when it ends in the middle of the series', async () => {
    const live = new AbortController()
    const asked: Array<{ canSplit: boolean | undefined, signal: AbortSignal | undefined }> = []
    const rig = ethRig({
      device: (keystone) => ({
        exchange: async (shown: never, call?: { canSplit?: boolean, signal?: AbortSignal }) => {
          asked.push({ canSplit: call?.canSplit, signal: call?.signal })
          if (call?.canSplit === true) return { ok: false, reason: 'split' }
          if (asked.length === 3) { live.abort(); throw new DOMException('The request was cancelled', 'AbortError') }
          return await keystone.exchange(shown)
        }
      })
    })
    const operate = rig.account.protocol.accountOperateMany as (context: unknown, id: string, requests: unknown) => Promise<unknown>
    expect(await operate({ depth: 0, signal: live.signal }, rig.id, swapSeries())).toEqual({ ok: false, reason: 'failed' })
    expect(asked.map((one) => one.signal)).toEqual([live.signal, live.signal, live.signal])
    expect(rig.keystone.asked).toBe(1)
  })

  it('are never a refusal the browser is given: a series that was split ends signed, or with one of the reasons a call has', async () => {
    const { rig } = behindAPerson({ onAsk: (count, keystone) => { keystone.switches.reject = count === 2 } })
    const answered = await many(rig, swapSeries())
    expect(answered).toEqual({ ok: false, reason: 'rejected' })
    expect(JSON.stringify(answered)).not.toContain('split')
  })
})

describe('the way out of a batch code', () => {
  it('is offered to the batch code of a swap and to no other code: not a request of its own, and not a code of a series asked one at a time', async () => {
    const { rig, asked, notes } = behindAPerson({ splits: false })
    expect((await many(rig, swapSeries())).ok).toBe(true)
    expect(asked.map((one) => [one.type, one.canSplit])).toEqual([['eth-batch-sign-request', true]])
    expect(notes).toEqual([])
    const one = behindAPerson()
    expect((await many(one.rig, [message('a')])).ok).toBe(true)
    expect((await one.rig.call('accountOperate', one.rig.id, message('b'))).ok).toBe(true)
    const loose = behindAPerson()
    expect((await many(loose.rig, [transaction(transfer(5n), 0), message('c'), message('d')])).ok).toBe(true)
    for (const { asked: seen } of [one, loose]) expect(seen.map((each) => each.canSplit)).toEqual(seen.map(() => undefined))
    expect(loose.notes).toEqual([])
  })

  it('is no way for a device to skip a code: a request of its own that is answered split is failed, and nothing is given', async () => {
    const rig = ethRig({ device: () => ({ exchange: async () => ({ ok: false, reason: 'split' }) }) })
    expect(await rig.call('accountOperate', rig.id, message('a'))).toEqual({ ok: false, reason: 'failed' })
    expect(await many(rig, [message('a'), message('b')])).toEqual({ ok: false, reason: 'failed' })
  })
})
