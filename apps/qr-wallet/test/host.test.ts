import { describe, expect, it } from 'vitest'
import { ECDSA } from '../site/account/key-list.js'
import { accountStore } from '../site/account/store.js'
import { createHost, noteTo, provideAccount } from '../site/host.js'
import { channelPair, settle } from './support/fake-channel.ts'
import { pair } from './support/eth-rig.ts'
import { memoryStorage } from './support/memory-storage.ts'
import { frame, messageRequest, text } from './support/qr-message.ts'
import { MAINNET } from './support/qr-bitcoin.ts'
import { approve, message, swap, swapSeries, transaction } from './support/eth-series.ts'
import { ABANDON_SEED, SoftwareDevice } from './support/software-device.ts'

// The host page's wiring: every handler that has a problem-report hook is given the host's, so a refusal of any kind of request is
// something a report can read. The hook is what the browser relays to its log (`[qr-wallet] reason: detail`).

const device = new SoftwareDevice(ABANDON_SEED)

function rig () {
  const [hostEnd, panelEnd] = channelPair()
  const storage = memoryStorage()
  const notes: string[] = []
  const host = createHost({ storage, channel: hostEnd, note: (reason: string, detail: string) => notes.push(`${reason}|${detail}`) })
  const { account } = accountStore(storage).add(pair(device.multiAccountsCode(["m/44'/60'/0'", "m/84'/0'/0'", "m/49'/0'/0'", "m/44'/0'/0'"], { device: 'Keystone 3 Pro' })))
  const operate = async (request: Record<string, unknown>, signal = new AbortController().signal): Promise<any> => await (host.protocol as unknown as Record<string, (...args: unknown[]) => unknown>)['accountOperate']?.({ depth: 0, signal }, account.id, request)
  const many = async (requests: unknown, signal = new AbortController().signal): Promise<any> => await (host.protocol as unknown as Record<string, (...args: unknown[]) => unknown>)['accountOperateMany']?.({ depth: 0, signal }, account.id, requests)
  return { host, notes, operate, many, panelEnd }
}

describe('the host\'s handlers', () => {
  it('give the problem report a word for a PSBT the host refuses before it asks the device', async () => {
    const { operate, notes } = rig()
    const answered = await operate({ scheme: ECDSA, path: "m/84'/0'/0'/0/0", payloadType: 'btc-psbt', payload: new Uint8Array(10), context: MAINNET })
    expect(answered.ok).toBe(false)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatch(/^[a-z-]+\|[a-z-]+/)
  })

  it('give it a word for a BIP-322 message the host refuses, and for a BIP-137 one', async () => {
    const { operate, notes } = rig()
    const bad = text('no address, no line feed')
    expect(await operate(messageRequest('btc-bip322', "m/84'/0'/0'/0/0", bad))).toEqual({ ok: false, reason: 'failed' })
    expect(notes).toEqual(['failed|unreadable'])
    expect(await operate(messageRequest('btc-bip137', "m/84'/0'/0'/0/0", bad))).toEqual({ ok: false, reason: 'failed' })
    expect(notes).toEqual(['failed|unreadable', 'failed|unreadable'])
  })

  it('give it the kind of address a BIP-322 or BIP-137 request names that the scheme does not sign for', async () => {
    const { operate, notes } = rig()
    const taproot = 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr'
    expect(await operate(messageRequest('btc-bip137', "m/86'/0'/0'/0/0", frame(taproot, 'Hello')))).toEqual({ ok: false, reason: 'unsupported' })
    expect(notes).toEqual(['unsupported|address-kind'])
  })

  it('give it a word for an Ethereum request the host refuses before it asks the device, and for a series refused whole', async () => {
    const { operate, many, notes, host } = rig()
    expect(await operate({ ...message('x'), payload: new Uint8Array() })).toEqual({ ok: false, reason: 'failed' })
    expect(await operate({ ...message('x'), path: "m/44'/60'/1'/0/0" })).toEqual({ ok: false, reason: 'path-not-served' })
    expect(notes).toEqual(['failed|payload', 'path-not-served|key'])
    expect(await many([message('a'), { ...message('b'), payload: new Uint8Array() }])).toEqual({ ok: false, reason: 'failed' })
    expect(notes.slice(2)).toEqual(['failed|payload'])
    expect(host.bridge.state()).toEqual({ panels: 0, open: null })
  })

  it('give it a word for a series a Keystone could not be shown as one code, which is then asked one at a time, and for a device with no panel to show it', async () => {
    const { many, notes, host } = rig()
    const series = [transaction(swap(), 0), transaction(approve(5n), 1)]
    // Nothing answers, which is what the problem report reads: the series is not a batch, so it is asked one request at a time.
    const waiting = many(series)
    await settle()
    expect(notes).toEqual(['one-by-one|eth-batch rule-first-not-approval', 'no-panel|no panel has said hello to the host'])
    host.bridge.close()
    expect(await waiting).toEqual({ ok: false, reason: 'failed' })
  })

  it('answer a payload type nobody handles as unsupported, with no device and no panel asked', async () => {
    const { operate, host } = rig()
    expect(await operate(messageRequest('constructor', "m/84'/0'/0'/0/0", text('x')))).toEqual({ ok: false, reason: 'unsupported' })
    expect(host.bridge.state()).toEqual({ panels: 0, open: null })
  })

  it('reach the panel for a request they accept, through the bridge, and hold the call open until the panel answers', async () => {
    const [hostEnd, panelEnd] = channelPair()
    const storage = memoryStorage()
    const host = createHost({ storage, channel: hostEnd, note: () => {} })
    const { account } = accountStore(storage).add(pair(device.multiAccountsCode(["m/84'/0'/0'"], { device: 'Keystone 3 Pro' })))
    const key = "m/84'/0'/0'/0/0"
    const address = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'
    const seen: Array<Record<string, unknown>> = []
    panelEnd.onmessage = (event) => { seen.push(event.data as Record<string, unknown>) }
    panelEnd.postMessage({ v: 1, type: 'hello', panel: 'panel-1' })
    await settle()
    let done = false
    const call = (host.protocol as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)['accountOperate']?.({ depth: 0, signal: new AbortController().signal }, account.id, messageRequest('btc-bip322', key, frame(address, 'Hello World'))).then(() => { done = true })
    await settle()
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ type: 'request', urType: 'crypto-psbt', accept: ['crypto-psbt'], message: { text: 'Hello World', encoding: 'utf8', bytes: 11 } })
    expect(done).toBe(false)
    host.bridge.close()
    await call
  })
})

describe('the end of a request the person or the browser chose', () => {
  const address = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'
  const kinds: Array<[string, () => Record<string, unknown>]> = [
    ['an Ethereum message', () => message('stop')],
    ['a BIP-322 message', () => messageRequest('btc-bip322', "m/84'/0'/0'/0/0", frame(address, 'Hello World'))],
    ['a BIP-137 message', () => messageRequest('btc-bip137', "m/84'/0'/0'/0/0", frame(address, 'Hello World'))]
  ]

  /** A rig whose panel has said hello and keeps the requests it is sent. */
  async function watched () {
    const made = rig()
    const requests: Array<Record<string, unknown>> = []
    made.panelEnd.onmessage = (event) => { const data = event.data as Record<string, unknown>; if (data['type'] === 'request') requests.push(data) }
    made.panelEnd.postMessage({ v: 1, type: 'hello', panel: 'panel-1' })
    await settle()
    return { ...made, requests }
  }

  for (const [name, make] of kinds) {
    it(`logs ${name} the browser ended as cancelled, once, with no failure, and gives the browser the same refusal as ever`, async () => {
      const { operate, notes, requests, host } = await watched()
      const controller = new AbortController()
      const answered = operate(make(), controller.signal)
      await settle()
      expect(requests).toHaveLength(1)
      controller.abort()
      expect(await answered).toEqual({ ok: false, reason: 'failed' })
      expect(notes).toEqual(['cancelled|call-ended'])
      expect(host.bridge.state().open).toBeNull()
    })

    it(`logs ${name} as cancelled when the page leaves while the code is on show`, async () => {
      const { operate, notes, requests, host } = await watched()
      const answered = operate(make())
      await settle()
      expect(requests).toHaveLength(1)
      host.bridge.close()
      expect(await answered).toEqual({ ok: false, reason: 'failed' })
      expect(notes).toEqual(['cancelled|page-left'])
    })
  }

  it('logs a series asked as one code and ended by the browser as cancelled, once', async () => {
    const { many, notes, requests } = await watched()
    const controller = new AbortController()
    const answered = many(swapSeries(), controller.signal)
    await settle()
    expect(requests).toHaveLength(1)
    controller.abort()
    expect(await answered).toEqual({ ok: false, reason: 'failed' })
    expect(notes.filter((note) => note.startsWith('failed') || note.startsWith('rejected'))).toEqual([])
    expect(notes.filter((note) => note.startsWith('cancelled'))).toHaveLength(1)
  })

  it('logs a series asked one code at a time and ended by the browser in the middle of it as cancelled, once', async () => {
    const { many, notes, requests } = await watched()
    const controller = new AbortController()
    const answered = many([message('a'), message('b'), message('c')], controller.signal)
    await settle()
    expect(requests).toHaveLength(1)
    controller.abort()
    expect(await answered).toEqual({ ok: false, reason: 'failed' })
    expect(notes).toEqual(['cancelled|call-ended'])
  })

  it('logs the person\'s no and a bad answer as before: rejected and failed', async () => {
    const { operate, notes, requests, panelEnd } = await watched()
    const no = operate(message('a'))
    await settle()
    panelEnd.postMessage({ v: 1, type: 'rejected', id: requests[0]?.['id'] })
    expect(await no).toEqual({ ok: false, reason: 'rejected' })
    const bad = operate(message('b'))
    await settle()
    panelEnd.postMessage({ v: 1, type: 'scanned', id: requests[1]?.['id'], parts: ['not-a-part'] })
    expect(await bad).toEqual({ ok: false, reason: 'failed' })
    expect(notes).toEqual(['rejected|device-refused', 'failed|answer-code'])
  })

  it('leaves the call open for the next request: a cancel is no strike on the host and the slot is free again', async () => {
    const { operate, notes, requests, panelEnd } = await watched()
    const controller = new AbortController()
    const first = operate(message('a'), controller.signal)
    await settle()
    controller.abort()
    await first
    const second = operate(message('b'))
    await settle()
    expect(requests).toHaveLength(2)
    panelEnd.postMessage({ v: 1, type: 'rejected', id: requests[1]?.['id'] })
    expect(await second).toEqual({ ok: false, reason: 'rejected' })
    expect(notes).toEqual(['cancelled|call-ended', 'rejected|device-refused'])
  })
})

describe('the Account offered to the browser', () => {
  const protocol = { accountTypes: () => [], accountOperate: () => ({}), accountOperateMany: () => ({}) }

  it('has every function of ACCOUNT_0_1, the call of several requests among them, whatever the browser is', () => {
    const { host } = rig()
    expect(Object.keys(host.protocol).sort()).toEqual(['accountCipher', 'accountGetKey', 'accountList', 'accountOperate', 'accountOperateMany', 'accountTypes'])
  })

  it('is offered whole once to a browser that knows the call of several requests', () => {
    const offered: unknown[] = []
    const notes: string[] = []
    provideAccount({ provide: (code: string, given: object) => { offered.push([code, Object.keys(given)]) } }, protocol, (reason: string) => notes.push(reason))
    expect(offered).toEqual([['ACCOUNT_0_1', ['accountTypes', 'accountOperate', 'accountOperateMany']]])
    expect(notes).toEqual([])
  })

  it('is an error when the browser refuses it, with the browser\'s words in the problem report and no second offer', () => {
    const offered: unknown[] = []
    const notes: string[] = []
    const refusing = { provide: (_code: string, given: object) => { offered.push(Object.keys(given)); throw new Error('accountOperateMany is not a function this integration provides for ACCOUNT_0_1') } }
    expect(() => { provideAccount(refusing, protocol, (reason: string, detail: string) => notes.push(`${reason}|${detail}`)) }).toThrow('accountOperateMany is not a function this integration provides for ACCOUNT_0_1')
    // The one offer had the call of several requests, and nothing offers the Account again without it.
    expect(offered).toEqual([['accountTypes', 'accountOperate', 'accountOperateMany']])
    expect(notes).toEqual(['provide-refused|accountOperateMany is not a function this integration provides for ACCOUNT_0_1'])
    expect(Object.keys(protocol)).toContain('accountOperateMany')
  })

  it('is an error whatever the refusal is, and the words the browser gave are kept short', () => {
    const notes: string[] = []
    expect(() => { provideAccount({ provide: () => { throw new Error('x'.repeat(500)) } }, protocol, (_reason: string, detail: string) => notes.push(detail)) }).toThrow()
    expect(notes).toEqual(['x'.repeat(120)])
    expect(() => { provideAccount({ provide: () => { throw 'refused' } }, protocol, (_reason: string, detail: string) => notes.push(detail)) }).toThrow()
    expect(notes[1]).toBe('refused')
  })
})

describe('the words the host writes for the browser\'s log', () => {
  it('start with the page\'s name, name the reason, and carry the detail when there is one', () => {
    const lines: string[] = []
    const note = noteTo((line: string) => lines.push(line))
    note('panel-camera-denied', 'NotAllowedError')
    note('no-panel', '')
    expect(lines).toEqual(['[qr-wallet] panel-camera-denied: NotAllowedError', '[qr-wallet] no-panel'])
  })
})
