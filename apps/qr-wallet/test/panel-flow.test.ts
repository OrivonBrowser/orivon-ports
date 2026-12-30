import { describe, expect, it, vi } from 'vitest'
import { ECDSA } from '../site/account/key-list.js'
import { readPsbt } from '../site/account/psbt.js'
import { createPanelLink } from '../site/bridge.js'
import { createHost } from '../site/host.js'
import { createSigningFlow } from '../site/panel-model.js'
import { accountStore } from '../site/account/store.js'
import { channelPair, settle } from './support/fake-channel.ts'
import { memoryStorage } from './support/memory-storage.ts'
import { pair } from './support/eth-rig.ts'
import { buildPsbt, keyOf } from './support/psbt-builder.ts'
import { MAINNET } from './support/qr-bitcoin.ts'
import { frame, messageRequest } from './support/qr-message.ts'
import { ABANDON_SEED, SoftwareDevice } from './support/software-device.ts'
import { SoftKeystone } from './soft-keystone/index.ts'

// The whole of a signature as the person lives it, under Node: the host page's account (the real `createHost`), the bridge over a pair of
// channels, the panel's flow, and a software Keystone that is shown what the panel shows and whose answer the "camera" reads back in the
// ways a camera does (any order, repeats, upper case). What the real sheet and the real camera add is the end-to-end tests' to check.

const ETH = "m/44'/60'/0'"
const ETH_ADDRESS = "m/44'/60'/0'/0/0"
const text = (value: string): Uint8Array => new TextEncoder().encode(value)
const personal = (body: string): Record<string, unknown> => ({ scheme: ECDSA, path: ETH_ADDRESS, payloadType: 'eth-personal-message', payload: Uint8Array.from([2, ...text(body)]), context: {} })

async function world (options: { late?: boolean } = {}) {
  const [hostEnd, panelEnd] = channelPair()
  const keystone = new SoftKeystone(ABANDON_SEED)
  const device = new SoftwareDevice(ABANDON_SEED)
  const storage = memoryStorage()
  const notes: string[] = []
  const host = createHost({ storage, channel: hostEnd, note: (reason: string, detail: string) => notes.push(`${reason}|${detail}`) })
  const accountId = accountStore(storage).add(pair(keystone.multiAccountsCode([ETH, "m/84'/0'/0'"], { device: keystone.name, firmware: keystone.firmware }))).account.id
  let flow: ReturnType<typeof createSigningFlow>
  let link: ReturnType<typeof createPanelLink>
  /** The sheet shows the panel: its page loads, listens on the channel and says hello. */
  const openPanel = (): void => {
    link = createPanelLink({ channel: panelEnd, panel: 'panel-1', onRequest: (message: object) => { flow.request(message) }, onEnded: (message: object) => { flow.ended(message) } })
    flow = createSigningFlow({ link })
    link.hello()
  }
  if (options.late !== true) {
    openPanel()
    await settle()
  }
  const controller = new AbortController()
  const call = async (fn: string, ...args: unknown[]): Promise<any> => await (host.protocol as unknown as Record<string, (...rest: unknown[]) => unknown>)[fn]?.({ depth: 0, signal: controller.signal }, ...args)
  const operate = async (request: Record<string, unknown>): Promise<any> => await call('accountOperate', accountId, request)
  return { host, get flow () { return flow }, openPanel, keystone, device, notes, call, operate, controller, accountId }
}
type World = Awaited<ReturnType<typeof world>>

/** The person looks at the code on the panel and holds the device to it: one whole cycle of the frames, as the QR code spells them. */
async function frames (w: World): Promise<string[]> {
  await vi.waitFor(() => { expect(w.flow.state().step).toBe('show') })
  const { partCount } = w.flow.state()
  return Array.from({ length: partCount }, () => (w.flow.nextFrame() as { text: string }).text.toUpperCase())
}

/** The camera reads the parts of the answer the way a camera does: reversed, with repeats, in upper case. */
function readAnswer (w: World, parts: readonly string[]): void {
  w.flow.showSigned()
  w.flow.cameraChanged('on')
  const messy = [...parts].reverse()
  for (const part of [...messy, ...messy.slice(0, 2)]) w.flow.scanned(part.toUpperCase())
}

describe('an Ethereum message, from the host\'s call to the signature', () => {
  it('shows the device the request, takes its answer from the camera in any order, and gives the host a signature it has checked', async () => {
    const w = await world()
    w.keystone.switches.answerFragment = 20
    const result = w.operate(personal('hello world'))
    const shown = await frames(w)
    expect(w.flow.state()).toMatchObject({ step: 'show', urType: 'eth-sign-request', accept: ['eth-signature'], camera: 'off' })
    expect(w.host.bridge.state()).toMatchObject({ panels: 1, open: expect.any(String) })
    const exchanged = await w.keystone.exchange({ parts: shown })
    expect(exchanged.ok).toBe(true)
    expect(w.keystone.seen).toHaveLength(1)
    const parts = (exchanged as { parts: readonly string[] }).parts
    expect(parts.length).toBeGreaterThan(2)
    readAnswer(w, parts)
    const answered = await result
    expect(answered).toMatchObject({ ok: true })
    expect((answered.signature as Uint8Array).length).toBe(65)
    expect(w.flow.state()).toMatchObject({ step: 'sent', camera: 'off' })
    await settle()
    expect(w.host.bridge.state().open).toBeNull()
    expect(w.notes).toEqual([])
  })

  it('does the same at every size the person may pick, down to the smallest codes', async () => {
    for (const size of [100, 400, 700]) {
      const w = await world()
      const result = w.operate(personal('x'.repeat(300)))
      await vi.waitFor(() => { expect(w.flow.state().step).toBe('show') })
      expect(w.flow.setDensity(size)).toBe(true)
      const shown = await frames(w)
      expect(Math.max(...shown.map((part) => part.length)), String(size)).toBeLessThanOrEqual(1536)
      const exchanged = await w.keystone.exchange({ parts: shown })
      expect(exchanged.ok, String(size)).toBe(true)
      readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
      expect(await result, String(size)).toMatchObject({ ok: true })
    }
  })

  it('asks the person again for a second signature once the first is done, from the start of the steps', async () => {
    const w = await world()
    for (const body of ['first', 'second']) {
      const result = w.operate(personal(body))
      const exchanged = await w.keystone.exchange({ parts: await frames(w) })
      readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
      expect(await result, body).toMatchObject({ ok: true })
      await settle()
    }
    expect(w.keystone.seen).toHaveLength(2)
    expect(w.flow.state().step).toBe('sent')
  })

  it('shows the code to a panel that opens after the host asked, which is the sheet appearing once the person confirms', async () => {
    const w = await world({ late: true })
    const result = w.operate(personal('late'))
    await settle()
    expect(w.notes).toEqual(['no-panel|no panel has said hello to the host'])
    w.openPanel()
    const exchanged = await w.keystone.exchange({ parts: await frames(w) })
    readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
    expect(await result).toMatchObject({ ok: true })
  })
})

describe('a Bitcoin payment', () => {
  it('shows the device the PSBT in several parts and takes the signed one back', async () => {
    const w = await world()
    w.keystone.switches.answerFragment = 100
    const key = keyOf(w.device, 'wpkh', 0)
    const built = buildPsbt([{ key, amount: 100_000n }], [{ script: keyOf(w.device, 'wpkh', 3).script, amount: 90_000n }])
    const result = w.operate({ scheme: ECDSA, path: key.path, payloadType: 'btc-psbt', payload: built.bytes, context: MAINNET })
    const shown = await frames(w)
    expect(w.flow.state()).toMatchObject({ urType: 'crypto-psbt', accept: ['crypto-psbt'] })
    expect(shown.length).toBeGreaterThan(1)
    const exchanged = await w.keystone.exchange({ parts: shown })
    expect(exchanged.ok).toBe(true)
    readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
    const answered = await result
    expect(answered).toMatchObject({ ok: true })
    expect(readPsbt(answered.signature as Uint8Array)?.extract().length).toBeGreaterThan(100)
    expect(w.flow.state().step).toBe('sent')
  })
})

describe('a Bitcoin message', () => {
  const PATH = "m/84'/0'/0'/0/0"
  const ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'

  it('(BIP-322) shows the message beside the code, because the device shows only a transaction of no value, and gives the host a signature', async () => {
    const w = await world()
    w.keystone.switches.answerFragment = 100
    const result = w.operate(messageRequest('btc-bip322', PATH, frame(ADDRESS, 'Hello World')))
    const shown = await frames(w)
    expect(w.flow.state()).toMatchObject({ step: 'show', urType: 'crypto-psbt', accept: ['crypto-psbt'], message: { text: 'Hello World', encoding: 'utf8', bytes: 11 } })
    const exchanged = await w.keystone.exchange({ parts: shown })
    expect(exchanged.ok).toBe(true)
    expect(w.keystone.psbts).toHaveLength(1)
    readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
    const answered = await result
    expect(answered).toMatchObject({ ok: true })
    expect((answered.signature as Uint8Array).length).toBeGreaterThan(60)
    expect(w.flow.state().step).toBe('sent')
    expect(w.notes).toEqual([])
  })

  it('(BIP-137) shows the code only, because the device shows the message on its own screen, and gives the host a 65-byte signature', async () => {
    const w = await world()
    const result = w.operate(messageRequest('btc-bip137', PATH, frame(ADDRESS, 'Hello World')))
    const shown = await frames(w)
    expect(w.flow.state()).toMatchObject({ step: 'show', urType: 'btc-sign-request', accept: ['btc-signature'], message: null })
    const exchanged = await w.keystone.exchange({ parts: shown })
    expect(exchanged.ok).toBe(true)
    readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
    const answered = await result
    expect(answered).toMatchObject({ ok: true })
    expect((answered.signature as Uint8Array).length).toBe(65)
    expect(w.notes).toEqual([])
  })

  it('(BIP-322) reads a message that is not text as hex, and a long one whole', async () => {
    const w = await world()
    const result = w.operate(messageRequest('btc-bip322', PATH, Uint8Array.from([...text(ADDRESS), 0x0a, 0xff, 0xfe, 0x00])))
    await vi.waitFor(() => { expect(w.flow.state().step).toBe('show') })
    expect(w.flow.state().message).toEqual({ text: 'fffe00', encoding: 'hex', bytes: 3 })
    w.flow.refuse()
    expect(await result).toEqual({ ok: false, reason: 'rejected' })
    const long = 'a line of the message\n'.repeat(500)
    const second = w.operate(messageRequest('btc-bip322', PATH, frame(ADDRESS, long)))
    await vi.waitFor(() => { expect(w.flow.state().message?.bytes).toBe(long.length) })
    expect(w.flow.state().message?.text).toBe(long)
    w.flow.refuse()
    expect(await second).toEqual({ ok: false, reason: 'rejected' })
  })
})

describe('a request that does not end in a signature', () => {
  it('is rejected when the person says no on the panel, before the device is asked', async () => {
    const w = await world()
    const result = w.operate(personal('no'))
    await frames(w)
    expect(w.flow.refuse()).toBe(true)
    expect(await result).toEqual({ ok: false, reason: 'rejected' })
    expect(w.keystone.asked).toBe(0)
    expect(w.flow.state()).toMatchObject({ step: 'ended', ending: 'rejected' })
  })

  it('is rejected when the person says no with the camera on', async () => {
    const w = await world()
    const result = w.operate(personal('no'))
    await w.keystone.exchange({ parts: await frames(w) })
    w.flow.showSigned()
    w.flow.cameraChanged('on')
    expect(w.flow.refuse()).toBe(true)
    expect(await result).toEqual({ ok: false, reason: 'rejected' })
  })

  it('is cancelled when the browser ends the call, whatever the camera has read of the answer', async () => {
    const w = await world()
    w.keystone.switches.answerFragment = 20
    const result = w.operate(personal('cancel'))
    const exchanged = await w.keystone.exchange({ parts: await frames(w) })
    const parts = (exchanged as { parts: readonly string[] }).parts
    w.flow.showSigned()
    w.flow.cameraChanged('on')
    w.flow.scanned((parts[0] as string).toUpperCase())
    w.controller.abort()
    expect(await result).toEqual({ ok: false, reason: 'failed' })
    await settle()
    expect(w.flow.state()).toMatchObject({ step: 'ended', ending: 'cancelled', camera: 'off' })
    for (const part of parts) w.flow.scanned(part.toUpperCase())
    expect(w.host.bridge.state().open).toBeNull()
  })

  it('is cancelled when the host page is leaving', async () => {
    const w = await world()
    const result = w.operate(personal('leaving'))
    await frames(w)
    w.host.bridge.close()
    expect(await result).toMatchObject({ ok: false })
  })

  it('is refused by the Account when the answer is not the device\'s: the panel handed the parts over and the host judged them', async () => {
    const w = await world()
    w.keystone.switches.signWith = () => new SoftwareDevice(Uint8Array.from({ length: 64 }, (_, at) => at + 1)).node("m/44'/60'/0'/0/0").privateKey as Uint8Array
    const result = w.operate(personal('forged'))
    const exchanged = await w.keystone.exchange({ parts: await frames(w) })
    readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
    const answered = await result
    expect(answered.ok).toBe(false)
    expect(answered.signature).toBeUndefined()
    expect(w.flow.state().step).toBe('sent')
    await settle()
    expect(w.host.bridge.state().open).toBeNull()
  })

  it('is told the host is busy, not shown over the first, when a second code is asked at once', async () => {
    const w = await world()
    const first = w.operate(personal('first'))
    await frames(w)
    expect(await w.operate(personal('second'))).toEqual({ ok: false, reason: 'failed' })
    expect(w.flow.state().step).toBe('show')
    w.flow.refuse()
    expect(await first).toEqual({ ok: false, reason: 'rejected' })
  })
})

describe('the answer of another kind or another request', () => {
  it('is refused by the panel when it is not a signature: a pairing code is never taken as one', async () => {
    const w = await world()
    const result = w.operate(personal('wrong code'))
    await frames(w)
    w.flow.showSigned()
    w.flow.cameraChanged('on')
    w.flow.scanned(w.device.multiAccountsCode([ETH]).toUpperCase())
    expect(w.flow.state()).toMatchObject({ step: 'scan', notice: { kind: 'wrong-type' } })
    w.flow.refuse()
    expect(await result).toEqual({ ok: false, reason: 'rejected' })
  })

  it('is refused by the host when the device signs another request\'s id, and the Account is free for the next', async () => {
    const w = await world()
    w.keystone.switches.otherRequestId = true
    const result = w.operate(personal('mixed up'))
    const exchanged = await w.keystone.exchange({ parts: await frames(w) })
    readAnswer(w, (exchanged as { parts: readonly string[] }).parts)
    expect((await result).ok).toBe(false)
    w.keystone.switches.otherRequestId = false
    const next = w.operate(personal('after'))
    const again = await w.keystone.exchange({ parts: await frames(w) })
    readAnswer(w, (again as { parts: readonly string[] }).parts)
    expect(await next).toMatchObject({ ok: true })
  })
})
