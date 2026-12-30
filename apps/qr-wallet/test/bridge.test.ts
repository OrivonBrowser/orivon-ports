import { describe, expect, it } from 'vitest'
import { acceptFor, createHostBridge, createPanelLink, messageText, readFromHost, readFromPanel, requestMessage } from '../site/bridge.js'
import { channelPair, settle } from './support/fake-channel.ts'

// The bridge between the host and the panel: the messages, what is read from the channel and what is dropped, the host's device that
// shows a code through it, and the panel's end. Both ends are over a pair of fake channels that deliver a moment after they are posted.

const CBOR = Uint8Array.from({ length: 300 }, (_, at) => at % 251)
const shown = (type = 'eth-sign-request'): never => ({ type, cbor: CBOR, fragmentSize: 200, partCount: 2, parts: [], nextPart: () => '' }) as never

function rig (options: { ids?: string[] } = {}) {
  const [hostEnd, panelEnd] = channelPair()
  const notes: string[] = []
  const ids = options.ids ?? ['request-1', 'request-2', 'request-3']
  const host = createHostBridge({ channel: hostEnd, note: (reason: string, detail: string) => notes.push(`${reason}|${detail}`), newId: () => ids.shift() ?? 'request-x' })
  const requests: Array<Record<string, unknown>> = []
  const ends: Array<Record<string, unknown>> = []
  const panel = createPanelLink({ channel: panelEnd, panel: 'panel-1', onRequest: (message: object) => { requests.push(message as Record<string, unknown>) }, onEnded: (message: object) => { ends.push(message as Record<string, unknown>) } })
  return { host, panel, hostEnd, panelEnd, notes, requests, ends }
}

describe('what a code is answered with', () => {
  it('is the signature of the same kind: a request of one type is answered with a message of another', () => {
    expect(acceptFor('eth-sign-request')).toEqual(['eth-signature'])
    expect(acceptFor('eth-batch-sign-request')).toEqual(['eth-batch-signature'])
    expect(acceptFor('crypto-psbt')).toEqual(['crypto-psbt'])
    expect(acceptFor('btc-sign-request')).toEqual(['btc-signature'])
  })

  it('is any answer the Account reads when the request is of a type it has no rule for, and never a pairing code', () => {
    const any = acceptFor('something-new')
    expect(any).toEqual(expect.arrayContaining(['eth-signature', 'eth-batch-signature', 'crypto-psbt', 'btc-signature']))
    expect(any).not.toContain('crypto-hdkey')
    expect(any).not.toContain('crypto-account')
  })
})

describe('a request message', () => {
  it('carries the UR type, the CBOR, the size, what the answer may be and the place in a series, and reads back as it was written', () => {
    const message = requestMessage({ id: 'a', shown: shown('crypto-psbt'), position: { index: 2, count: 5 } })
    expect(message).toMatchObject({ v: 1, type: 'request', id: 'a', urType: 'crypto-psbt', fragmentSize: 200, accept: ['crypto-psbt'], position: { index: 2, count: 5 } })
    expect(readFromHost(structuredClone(message))).toEqual({ type: 'request', id: 'a', urType: 'crypto-psbt', cbor: CBOR, fragmentSize: 200, accept: ['crypto-psbt'], position: { index: 2, count: 5 } })
  })

  it('carries a message to read as its text, or as hex when it is not text, and as nothing when there is none', () => {
    expect(messageText(new TextEncoder().encode('héllo\nworld'))).toEqual({ text: 'héllo\nworld', encoding: 'utf8', bytes: 12 })
    expect(messageText(Uint8Array.from([0xff, 0x00, 0x7a]))).toEqual({ text: 'ff007a', encoding: 'hex', bytes: 3 })
    expect(messageText(new Uint8Array(0))).toEqual({ text: '', encoding: 'utf8', bytes: 0 })
    const written = requestMessage({ id: 'a', shown: shown('crypto-psbt'), message: new TextEncoder().encode('Hello World') })
    expect(written.message).toEqual({ text: 'Hello World', encoding: 'utf8', bytes: 11 })
    expect(readFromHost(structuredClone(written))).toMatchObject({ type: 'request', message: { text: 'Hello World', encoding: 'utf8', bytes: 11 } })
    expect(requestMessage({ id: 'a', shown: shown() })).not.toHaveProperty('message')
    expect(requestMessage({ id: 'a', shown: shown(), message: new Uint8Array(65_537) })).not.toHaveProperty('message')
    expect(requestMessage({ id: 'a', shown: shown(), message: 'text' as never })).not.toHaveProperty('message')
  })

  it.each([
    ['a message that is not an object', 'Hello'],
    ['a message with no text', { encoding: 'utf8', bytes: 3 }],
    ['a message of another encoding', { text: 'a', encoding: 'base64', bytes: 1 }],
    ['a message with a byte count past the limit', { text: 'a', encoding: 'utf8', bytes: 65_537 }],
    ['a message with a fractional byte count', { text: 'a', encoding: 'utf8', bytes: 1.5 }],
    ['a message with text past twice the limit', { text: 'a'.repeat(131_073), encoding: 'hex', bytes: 65_536 }]
  ])('is dropped when it has %s', (_name, message) => {
    expect(readFromHost({ ...requestMessage({ id: 'a', shown: shown('crypto-psbt') }), message })).toBeNull()
  })

  it('has no position when it is not one of a series', () => {
    const read = readFromHost(requestMessage({ id: 'a', shown: shown() }))
    expect(read).toMatchObject({ type: 'request', position: undefined })
  })

  it('is copied: the panel\'s bytes are not the host\'s', () => {
    const written = requestMessage({ id: 'a', shown: shown() })
    expect(written.cbor).not.toBe(CBOR)
    const read = readFromHost(written) as { cbor: Uint8Array }
    expect(read.cbor).not.toBe(written.cbor)
  })

  it.each([
    ['another version', { v: 2 }],
    ['no id', { id: '' }],
    ['an id too long', { id: 'x'.repeat(65) }],
    ['a type that is not a UR name', { urType: 'Eth Sign' }],
    ['CBOR that is not bytes', { cbor: [1, 2, 3] }],
    ['no CBOR', { cbor: new Uint8Array(0) }],
    ['more CBOR than the device takes', { cbor: new Uint8Array(14337) }],
    ['an answer type that is not read', { accept: ['crypto-hdkey-x'] }],
    ['no answer type', { accept: [] }],
    ['a fragment size too small', { fragmentSize: 5 }],
    ['a fragment size of 1.5', { fragmentSize: 1.5 }],
    ['a position past its count', { position: { index: 6, count: 5 } }],
    ['a position of 0', { position: { index: 0, count: 5 } }],
    ['a series of a thousand', { position: { index: 1, count: 1000 } }]
  ])('is dropped when it has %s', (_name, change) => {
    expect(readFromHost({ ...requestMessage({ id: 'a', shown: shown() }), ...change })).toBeNull()
  })

  it('is dropped when it is no object, or is of a kind a host never sends', () => {
    for (const data of [null, undefined, 'request', 7, [], { v: 1, type: 'hello', id: 'a' }, { v: 1, type: 'scanned', id: 'a', parts: ['x'] }]) expect(readFromHost(data)).toBeNull()
  })

  it('ends with one of four words and no other', () => {
    for (const reason of ['answered', 'cancelled', 'rejected', 'split']) expect(readFromHost({ v: 1, type: 'ended', id: 'a', reason })).toEqual({ type: 'ended', id: 'a', reason })
    expect(readFromHost({ v: 1, type: 'ended', id: 'a', reason: 'timed-out' })).toBeNull()
  })

  it('says it can be shown one at a time only when it can, and is dropped when that is not a yes or a no', () => {
    expect(requestMessage({ id: 'a', shown: shown('eth-batch-sign-request') })).not.toHaveProperty('canSplit')
    expect(requestMessage({ id: 'a', shown: shown('eth-batch-sign-request'), canSplit: false })).not.toHaveProperty('canSplit')
    const written = requestMessage({ id: 'a', shown: shown('eth-batch-sign-request'), canSplit: true })
    expect(written).toMatchObject({ canSplit: true })
    expect(readFromHost(structuredClone(written))).toMatchObject({ type: 'request', canSplit: true })
    expect(readFromHost(requestMessage({ id: 'a', shown: shown() }))).not.toHaveProperty('canSplit')
    for (const canSplit of ['yes', 1, null, {}]) expect(readFromHost({ ...written, canSplit })).toBeNull()
    expect(readFromHost({ ...written, canSplit: false })).toMatchObject({ type: 'request' })
  })
})

describe('a message of the panel', () => {
  it('is read when it is a hello, a bye, an answer, a no, a call for one code at a time or a note', () => {
    expect(readFromPanel({ v: 1, type: 'split', id: 'a' })).toEqual({ type: 'split', id: 'a' })
    expect(readFromPanel({ v: 1, type: 'hello', panel: 'p' })).toEqual({ type: 'hello', panel: 'p' })
    expect(readFromPanel({ v: 1, type: 'bye', panel: 'p' })).toEqual({ type: 'bye', panel: 'p' })
    expect(readFromPanel({ v: 1, type: 'rejected', id: 'a' })).toEqual({ type: 'rejected', id: 'a' })
    expect(readFromPanel({ v: 1, type: 'scanned', id: 'a', parts: ['ur:x/1', 'ur:x/2'] })).toEqual({ type: 'scanned', id: 'a', parts: ['ur:x/1', 'ur:x/2'] })
    expect(readFromPanel({ v: 1, type: 'note', reason: 'camera-denied', detail: 'NotAllowedError' })).toEqual({ type: 'note', reason: 'camera-denied', detail: 'NotAllowedError' })
  })

  it.each([
    ['another version', { v: 3, type: 'hello', panel: 'p' }],
    ['a hello with no panel', { v: 1, type: 'hello' }],
    ['a call for one code at a time with no request', { v: 1, type: 'split' }],
    ['answer parts that are not a list', { v: 1, type: 'scanned', id: 'a', parts: 'ur:x/1' }],
    ['an empty answer', { v: 1, type: 'scanned', id: 'a', parts: [] }],
    ['a part that is not text', { v: 1, type: 'scanned', id: 'a', parts: ['ur:x/1', 7] }],
    ['an empty part', { v: 1, type: 'scanned', id: 'a', parts: [''] }],
    ['a part of a megabyte', { v: 1, type: 'scanned', id: 'a', parts: ['x'.repeat(1_000_000)] }],
    ['more parts than the host reads', { v: 1, type: 'scanned', id: 'a', parts: Array.from({ length: 8193 }, () => 'ur:x/1') }],
    ['a note with a reason that is not a word', { v: 1, type: 'note', reason: 'Camera denied!', detail: '' }],
    ['a message of a host', { v: 1, type: 'request', id: 'a' }]
  ])('is dropped when it is %s', (_name, data) => {
    expect(readFromPanel(data)).toBeNull()
  })

  it('keeps a note\'s detail short', () => {
    expect(readFromPanel({ v: 1, type: 'note', reason: 'camera-failed', detail: 'x'.repeat(500) })).toMatchObject({ detail: 'x'.repeat(200) })
  })
})

describe('the host\'s device', () => {
  it('shows the panel the code under a fresh id, and resolves with the parts the panel read, telling it the request is answered', async () => {
    const { host, panel, requests, ends } = rig()
    panel.hello()
    await settle()
    const exchange = host.device.exchange(shown(), {})
    await settle()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ type: 'request', id: 'request-1', urType: 'eth-sign-request', accept: ['eth-signature'] })
    expect(host.state()).toEqual({ panels: 1, open: 'request-1' })
    panel.scanned('request-1', ['ur:eth-signature/2-3/aa', 'ur:eth-signature/1-3/bb'])
    await expect(exchange).resolves.toEqual({ ok: true, parts: ['ur:eth-signature/2-3/aa', 'ur:eth-signature/1-3/bb'] })
    await settle()
    expect(ends).toEqual([{ type: 'ended', id: 'request-1', reason: 'answered' }])
    expect(host.state()).toEqual({ panels: 1, open: null })
  })

  it('hands the place in a series to the panel', async () => {
    const { host, panel, requests } = rig()
    panel.hello()
    await settle()
    void host.device.exchange(shown(), { position: { index: 2, count: 5 } })
    await settle()
    expect(requests[0]).toMatchObject({ position: { index: 2, count: 5 } })
  })

  it('hands the panel the message to read when the device cannot show it, as the text it is', async () => {
    const { host, panel, requests } = rig()
    panel.hello()
    await settle()
    void host.device.exchange(shown('crypto-psbt'), { message: new TextEncoder().encode('Hello World') })
    await settle()
    expect(requests[0]).toMatchObject({ urType: 'crypto-psbt', accept: ['crypto-psbt'], message: { text: 'Hello World', encoding: 'utf8', bytes: 11 } })
  })

  it('resolves as rejected when the person says no on the device, and tells the panel', async () => {
    const { host, panel, ends } = rig()
    panel.hello()
    await settle()
    const exchange = host.device.exchange(shown(), {})
    await settle()
    panel.rejected('request-1')
    await expect(exchange).resolves.toEqual({ ok: false, reason: 'rejected' })
    await settle()
    expect(ends).toEqual([{ type: 'ended', id: 'request-1', reason: 'rejected' }])
  })

  it('resolves as split when the person asks for the codes of a request that offered it one at a time, and tells the panel', async () => {
    const { host, panel, requests, ends, notes } = rig()
    panel.hello()
    await settle()
    const exchange = host.device.exchange(shown('eth-batch-sign-request'), { canSplit: true })
    await settle()
    expect(requests[0]).toMatchObject({ id: 'request-1', urType: 'eth-batch-sign-request', canSplit: true })
    panel.split('request-1')
    await expect(exchange).resolves.toEqual({ ok: false, reason: 'split' })
    await settle()
    expect(ends).toEqual([{ type: 'ended', id: 'request-1', reason: 'split' }])
    expect(host.state().open).toBeNull()
    expect(notes).toEqual([])
  })

  it('does not take a call for one code at a time for a request that did not offer it, or for another request, and says so for the first', async () => {
    const { host, panel, ends, notes } = rig()
    panel.hello()
    await settle()
    let result: unknown
    void host.device.exchange(shown(), {}).then((value: unknown) => { result = value })
    await settle()
    panel.split('request-1')
    panel.split('request-0')
    await settle()
    expect(result).toBeUndefined()
    expect(host.state().open).toBe('request-1')
    expect(ends).toEqual([])
    expect(notes).toEqual(['split-not-offered|the panel asked for one code at a time for a request that does not offer it'])
  })

  it('does not take the same call twice: the next request is its own', async () => {
    const { host, panel } = rig()
    panel.hello()
    await settle()
    const first = host.device.exchange(shown('eth-batch-sign-request'), { canSplit: true })
    await settle()
    panel.split('request-1')
    await first
    void host.device.exchange(shown(), {})
    await settle()
    panel.split('request-1')
    await settle()
    expect(host.state().open).toBe('request-2')
  })

  it('has no clock: nothing ends the wait but the panel, the signal and the page', async () => {
    const { host, panel, hostEnd } = rig()
    panel.hello()
    await settle()
    let settled = false
    void host.device.exchange(shown(), {}).then(() => { settled = true }, () => { settled = true })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(settled).toBe(false)
    expect(hostEnd.sent).toHaveLength(1)
  })

  it('drops the request and tells the panel when the signal aborts: the person\'s Cancel', async () => {
    const { host, panel, ends } = rig()
    panel.hello()
    await settle()
    const controller = new AbortController()
    const exchange = host.device.exchange(shown(), { signal: controller.signal })
    await settle()
    controller.abort()
    await expect(exchange).rejects.toMatchObject({ name: 'AbortError' })
    await settle()
    expect(ends).toEqual([{ type: 'ended', id: 'request-1', reason: 'cancelled' }])
    expect(host.state().open).toBeNull()
  })

  it('does not show a code at all when the signal is aborted already', async () => {
    const { host, hostEnd } = rig()
    const controller = new AbortController()
    controller.abort()
    await expect(host.device.exchange(shown(), { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(hostEnd.sent).toEqual([])
  })

  it('does not take an answer after the abort', async () => {
    const { host, panel } = rig()
    panel.hello()
    await settle()
    const controller = new AbortController()
    const first = host.device.exchange(shown(), { signal: controller.signal })
    await settle()
    controller.abort()
    await expect(first).rejects.toBeDefined()
    panel.scanned('request-1', ['ur:eth-signature/1-1/aa'])
    const second = host.device.exchange(shown(), {})
    await settle()
    expect(host.state().open).toBe('request-2')
    void second
  })

  it('answers a second code asked while one is open as a failure and says so, leaving the first alone', async () => {
    const { host, panel, notes } = rig()
    panel.hello()
    await settle()
    void host.device.exchange(shown(), {})
    await expect(host.device.exchange(shown(), {})).resolves.toEqual({ ok: false, reason: 'busy' })
    expect(host.state().open).toBe('request-1')
    expect(notes).toContain('busy|a second code was asked while one is open')
  })

  it('sends the open request again to a panel that says hello late, and not to one that said bye', async () => {
    const [hostEnd, panelEnd] = channelPair()
    const host = createHostBridge({ channel: hostEnd, newId: () => 'r1' })
    void host.device.exchange(shown(), {})
    await settle()
    const heard: unknown[] = []
    const late = createPanelLink({ channel: panelEnd, panel: 'late', onRequest: (message: unknown) => heard.push(message), onEnded: () => {} })
    late.hello()
    await settle()
    expect(heard).toHaveLength(1)
    expect(heard[0]).toMatchObject({ id: 'r1' })
    late.bye()
    await settle()
    expect(host.state().panels).toBe(0)
  })

  it('says to the problem report that no panel was there when a code was shown to nobody', async () => {
    const { host, notes } = rig()
    void host.device.exchange(shown(), {})
    await settle()
    expect(notes).toEqual(['no-panel|no panel has said hello to the host'])
  })

  it('ignores an answer for another request, a message that is no message, and a note it prefixes with the panel\'s name', async () => {
    const { host, panel, hostEnd, panelEnd, notes } = rig()
    panel.hello()
    await settle()
    let result: unknown
    void host.device.exchange(shown(), {}).then((value: unknown) => { result = value })
    await settle()
    panel.scanned('request-0', ['ur:eth-signature/1-1/aa'])
    panel.rejected('request-0')
    panelEnd.postMessage({ nothing: true })
    panelEnd.postMessage('hello')
    panel.note('camera-denied', 'NotAllowedError')
    await settle()
    expect(result).toBeUndefined()
    expect(host.state().open).toBe('request-1')
    expect(notes).toEqual(['panel-camera-denied|NotAllowedError'])
    expect(hostEnd.sent).toHaveLength(1)
  })

  it('drops the request and tells the panel when the page leaves', async () => {
    const { host, panel, ends } = rig()
    panel.hello()
    await settle()
    const exchange = host.device.exchange(shown(), {})
    await settle()
    host.close()
    await expect(exchange).resolves.toMatchObject({ ok: false })
    await settle()
    expect(ends).toEqual([{ type: 'ended', id: 'request-1', reason: 'cancelled' }])
  })
})

describe('the panel\'s end', () => {
  it('drops what the host never sends and what is not a message, and hears a request and its end', async () => {
    const { host, panel, panelEnd, hostEnd, requests, ends } = rig()
    panel.hello()
    await settle()
    hostEnd.postMessage({ v: 1, type: 'hello', panel: 'other' })
    hostEnd.postMessage({ v: 1, type: 'scanned', id: 'r', parts: ['ur:x/1'] })
    hostEnd.postMessage({ rubbish: 1 })
    const exchange = host.device.exchange(shown(), {})
    await settle()
    expect(requests).toHaveLength(1)
    panel.scanned('request-1', ['ur:eth-signature/1-1/aa'])
    await exchange
    await settle()
    expect(ends).toHaveLength(1)
    expect(panelEnd.sent.map((message) => (message as { type: string }).type)).toEqual(['hello', 'scanned'])
  })

  it('says it wants the codes one at a time, naming the request', () => {
    const [, panelEnd] = channelPair()
    const link = createPanelLink({ channel: panelEnd, panel: 'p', onRequest: () => {}, onEnded: () => {} })
    link.split('request-9')
    expect(panelEnd.sent).toEqual([{ v: 1, type: 'split', id: 'request-9' }])
  })

  it('keeps a note\'s detail short and its panel id its own', () => {
    const [, panelEnd] = channelPair()
    const link = createPanelLink({ channel: panelEnd, onRequest: () => {}, onEnded: () => {} })
    link.note('camera-failed', 'x'.repeat(500))
    expect((panelEnd.sent[0] as { detail: string }).detail).toHaveLength(200)
    expect(link.panel).toMatch(/^[0-9a-f-]{36}$/)
  })
})
