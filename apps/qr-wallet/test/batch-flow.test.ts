import { describe, expect, it, vi } from 'vitest'
import { createPanelLink } from '../site/bridge.js'
import { createHost } from '../site/host.js'
import { createSigningFlow } from '../site/panel-model.js'
import { accountStore } from '../site/account/store.js'
import { channelPair, settle } from './support/fake-channel.ts'
import { pair } from './support/eth-rig.ts'
import { expected, hex, message, swapSeries } from './support/eth-series.ts'
import { memoryStorage } from './support/memory-storage.ts'
import { ABANDON_SEED } from './support/software-device.ts'
import { SoftKeystone } from './soft-keystone/index.ts'

// A call of several requests as the person lives it, under Node: the host page's account (the real `createHost`), the bridge, the panel's
// flow, and a software Keystone that is shown what the panel shows. A swap's series is one code and one confirmation on the device; any
// other series is one code at a time, and the panel says "2 of 3" for each. What the real sheet and camera add is the end-to-end tests'.

const ETH = "m/44'/60'/0'"

async function world () {
  const [hostEnd, panelEnd] = channelPair()
  const keystone = new SoftKeystone(ABANDON_SEED)
  const storage = memoryStorage()
  const notes: string[] = []
  const host = createHost({ storage, channel: hostEnd, note: (reason: string, detail: string) => notes.push(`${reason}|${detail}`) })
  const accountId = accountStore(storage).add(pair(keystone.multiAccountsCode([ETH], { device: keystone.name, firmware: keystone.firmware }))).account.id
  let flow: ReturnType<typeof createSigningFlow>
  const link = createPanelLink({ channel: panelEnd, panel: 'panel-1', onRequest: (m: object) => { flow.request(m) }, onEnded: (m: object) => { flow.ended(m) } })
  flow = createSigningFlow({ link })
  link.hello()
  await settle()
  const controller = new AbortController()
  const many = async (requests: unknown): Promise<any> => await (host.protocol as unknown as Record<string, (...args: unknown[]) => unknown>)['accountOperateMany']?.({ depth: 0, signal: controller.signal }, accountId, requests)
  return { host, flow, keystone, notes, many }
}
type World = Awaited<ReturnType<typeof world>>

/** The person holds the device to the code on the panel: one whole cycle of the frames, as the QR code spells them. */
async function frames (w: World, id: string | null = null): Promise<string[]> {
  await vi.waitFor(() => {
    expect(w.flow.state().step).toBe('show')
    if (id !== null) expect(w.flow.state().id).not.toBe(id)
  })
  const { partCount } = w.flow.state()
  return Array.from({ length: partCount }, () => (w.flow.nextFrame() as { text: string }).text.toUpperCase())
}

/** The camera reads the device's answer the way a camera does: reversed, with repeats, in upper case. */
function readAnswer (w: World, parts: readonly string[]): void {
  w.flow.showSigned()
  w.flow.cameraChanged('on')
  const messy = [...parts].reverse()
  for (const part of [...messy, ...messy.slice(0, 2)]) w.flow.scanned(part.toUpperCase())
}

describe('a series asked as one code', () => {
  it('is shown as one code with no place in a series, answered by one code, and gives one signature for each transaction', async () => {
    const w = await world()
    w.keystone.switches.answerFragment = 60
    const series = swapSeries()
    const result = w.many(series)
    const shown = await frames(w)
    expect(w.flow.state()).toMatchObject({ step: 'show', urType: 'eth-batch-sign-request', accept: ['eth-batch-signature'], position: null })
    expect(shown.length).toBeGreaterThan(1)
    const exchanged = await w.keystone.exchange({ parts: shown })
    expect(exchanged.ok).toBe(true)
    expect(w.keystone.batches).toHaveLength(1)
    const parts = (exchanged as { parts: readonly string[] }).parts
    expect(parts.length).toBeGreaterThan(3)
    readAnswer(w, parts)
    const answered = await result
    expect(answered.ok).toBe(true)
    series.forEach((request, at) => { expect(hex(answered.signatures[at]), String(at)).toBe(hex(expected(request))) })
    expect(w.flow.state()).toMatchObject({ step: 'sent', camera: 'off' })
    await settle()
    expect(w.host.bridge.state().open).toBeNull()
    expect(w.notes).toEqual([])
  })

  it('ends as a refusal for the whole call when the person says no on the device', async () => {
    const w = await world()
    const result = w.many(swapSeries())
    await frames(w)
    w.flow.refuse()
    expect(await result).toEqual({ ok: false, reason: 'rejected' })
    expect(w.flow.state()).toMatchObject({ step: 'ended', ending: 'rejected' })
  })
})

describe('a series asked one code at a time', () => {
  it('is "1 of 3", "2 of 3", "3 of 3": each is the code of a request of its own, the steps start again for the next, and the signatures come together at the end', async () => {
    const w = await world()
    const series = [message('first'), message('second'), message('third')]
    const result = w.many(series)
    let previous: string | null = null
    for (const index of [1, 2, 3]) {
      const shown = await frames(w, previous)
      expect(w.flow.state(), String(index)).toMatchObject({ step: 'show', urType: 'eth-sign-request', accept: ['eth-signature'], position: { index, count: 3 }, camera: 'off', progress: 0, notice: null })
      previous = w.flow.state().id
      const exchanged = await w.keystone.exchange({ parts: shown })
      expect(exchanged.ok, String(index)).toBe(true)
      readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
      // Nothing is given to the browser until the last code is read.
      if (index < 3) { await settle(); expect(await Promise.race([result, Promise.resolve('open')])).toBe('open') }
    }
    const answered = await result
    expect(answered.ok).toBe(true)
    series.forEach((request, at) => { expect(hex(answered.signatures[at]), String(at)).toBe(hex(expected(request))) })
    expect(w.keystone.seen).toHaveLength(3)
    expect(w.keystone.batches).toEqual([])
  })

  it('ends the series, and gives nothing, when the person says no to the second code', async () => {
    const w = await world()
    const result = w.many([message('first'), message('second'), message('third')])
    readAnswer(w, ((await w.keystone.exchange({ parts: await frames(w) })) as { parts: readonly string[] }).parts)
    const first = w.flow.state().id
    await frames(w, first)
    expect(w.flow.state().position).toEqual({ index: 2, count: 3 })
    w.flow.refuse()
    expect(await result).toEqual({ ok: false, reason: 'rejected' })
    expect(w.keystone.seen).toHaveLength(1)
  })
})

describe('a series\' one code the person asks to have one at a time', () => {
  it('is offered with the batch code, and pressing it shows "1 of 3", "2 of 3" and "3 of 3" in the same panel, ending in three signatures that pass the same checks', async () => {
    const w = await world()
    const series = swapSeries()
    const result = w.many(series)
    const batch = await frames(w)
    expect(w.flow.state()).toMatchObject({ step: 'show', urType: 'eth-batch-sign-request', canSplit: true, position: null })
    const batchId = w.flow.state().id
    expect(w.flow.split()).toBe(true)
    expect(w.flow.state()).toMatchObject({ step: 'ended', ending: 'split' })
    expect(batch.length).toBeGreaterThan(1)
    let previous = batchId
    for (const index of [1, 2, 3]) {
      const shown = await frames(w, previous)
      expect(w.flow.state(), String(index)).toMatchObject({ step: 'show', urType: 'eth-sign-request', accept: ['eth-signature'], position: { index, count: 3 }, camera: 'off', progress: 0, notice: null, ending: null, canSplit: false })
      expect(w.flow.split(), String(index)).toBe(false)
      previous = w.flow.state().id
      const exchanged = await w.keystone.exchange({ parts: shown })
      expect(exchanged.ok, String(index)).toBe(true)
      readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
      // The browser is given nothing until the third code is read, and is never asked again.
      if (index < 3) { await settle(); expect(await Promise.race([result, Promise.resolve('open')])).toBe('open') }
    }
    const answered = await result
    expect(answered.ok).toBe(true)
    series.forEach((request, at) => { expect(hex(answered.signatures[at]), String(at)).toBe(hex(expected(request))) })
    expect(w.keystone.batches).toEqual([])
    expect(w.keystone.seen).toHaveLength(3)
    expect(w.keystone.refusals).toEqual([])
    // Rule 19: the report says the device did not read the batch, and nothing else went wrong.
    expect(w.notes).toEqual(['one-by-one|eth-batch device-did-not-read-it'])
    await settle()
    expect(w.host.bridge.state().open).toBeNull()
  })

  it('goes through the bridge as the panel\'s own message: the host ends the batch code and has the first request open at once, and no batch is asked again', async () => {
    const w = await world()
    const result = w.many(swapSeries())
    await frames(w)
    const batchId = w.flow.state().id
    expect(w.host.bridge.state().open).toBe(batchId)
    w.flow.split()
    await frames(w, batchId)
    const open = w.host.bridge.state().open
    expect(open).not.toBeNull()
    expect(open).not.toBe(batchId)
    expect(w.flow.state()).toMatchObject({ id: open, urType: 'eth-sign-request', position: { index: 1, count: 3 } })
    expect(w.host.bridge.state().panels).toBe(1)
    w.flow.refuse()
    expect(await result).toEqual({ ok: false, reason: 'rejected' })
    expect(w.keystone.batches).toEqual([])
    expect(w.keystone.asked).toBe(0)
  })

  it('ends the call, and gives nothing, when the person says no to the second of the codes', async () => {
    const w = await world()
    const result = w.many(swapSeries())
    await frames(w)
    w.flow.split()
    const first = await frames(w, w.flow.state().id)
    readAnswer(w, ((await w.keystone.exchange({ parts: first })) as { parts: readonly string[] }).parts)
    const firstId = w.flow.state().id
    await frames(w, firstId)
    expect(w.flow.state().position).toEqual({ index: 2, count: 3 })
    w.flow.refuse()
    expect(await result).toEqual({ ok: false, reason: 'rejected' })
    expect(w.keystone.seen).toHaveLength(1)
  })

  it('ends the call as failed, and gives nothing, when one of the codes is answered by another key', async () => {
    const w = await world()
    const result = w.many(swapSeries())
    await frames(w)
    w.flow.split()
    const first = await frames(w, w.flow.state().id)
    w.keystone.switches.signWith = () => Uint8Array.from({ length: 32 }, (_, at) => at + 1)
    readAnswer(w, ((await w.keystone.exchange({ parts: first })) as { parts: readonly string[] }).parts)
    expect(await result).toEqual({ ok: false, reason: 'failed' })
    expect(w.notes).toEqual(['one-by-one|eth-batch device-did-not-read-it', 'failed|answer-signature'])
  })

  it('is offered for no code of a series that is not a batch, nor for a request of its own', async () => {
    const w = await world()
    const result = w.many([message('first'), message('second')])
    const first = await frames(w)
    expect(w.flow.state()).toMatchObject({ urType: 'eth-sign-request', position: { index: 1, count: 2 }, canSplit: false })
    expect(w.flow.split()).toBe(false)
    readAnswer(w, ((await w.keystone.exchange({ parts: first })) as { parts: readonly string[] }).parts)
    const firstId = w.flow.state().id
    await frames(w, firstId)
    expect(w.flow.state()).toMatchObject({ position: { index: 2, count: 2 }, canSplit: false })
    expect(w.flow.split()).toBe(false)
    w.flow.refuse()
    expect(await result).toEqual({ ok: false, reason: 'rejected' })
    // The person's no is the only word the report has: no batch was offered, so none was given up.
    expect(w.notes).toEqual(['rejected|device-refused'])
  })
})
