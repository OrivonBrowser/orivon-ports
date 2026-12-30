import { describe, expect, it } from 'vitest'
import { shownCbor } from '../site/account/device.js'
import { createSigningFlow, DEFAULT_FRAGMENT, DENSITIES, nearestFragment, readableMessage, readWords, seriesWords } from '../site/panel-model.js'
import { answerParts, ID, message, psbtParts, request } from './support/signing-request.ts'

// The steps of the signing panel, each transition: nothing until the host asks, the code for the device, the camera for the answer, and
// the ways it ends (read whole, rejected on the device, cancelled mid-scan, a code of the wrong kind). No page and no camera: the camera's
// reads are handed in as texts, as the scan loop hands them.

function rig (options: { makeShown?: typeof shownCbor } = {}) {
  const sent = { scanned: [] as Array<[string, string[]]>, rejected: [] as string[], splits: [] as string[], notes: [] as string[], byes: 0 }
  const link = {
    scanned: (id: string, parts: string[]) => sent.scanned.push([id, parts]),
    rejected: (id: string) => sent.rejected.push(id),
    split: (id: string) => sent.splits.push(id),
    note: (reason: string, detail: string) => sent.notes.push(`${reason}|${detail}`),
    bye: () => { sent.byes += 1 }
  }
  const flow = createSigningFlow({ link, ...(options.makeShown === undefined ? {} : { makeShown: options.makeShown }) })
  const events: string[] = []
  flow.subscribe((state: { step: string }, kind: string) => events.push(`${state.step}:${kind}`))
  return { flow, sent, events }
}

/** A flow whose code is on show. */
function showing (overrides: Record<string, unknown> = {}) {
  const made = rig()
  made.flow.request(message(overrides))
  return made
}

/** A flow reading the signed code with the camera on. */
function scanning (overrides: Record<string, unknown> = {}) {
  const made = showing(overrides)
  made.flow.showSigned()
  made.flow.cameraChanged('on')
  return made
}

describe('before the host asks', () => {
  it('waits: nothing to show, nothing to read, nothing to end', () => {
    const { flow, sent } = rig()
    expect(flow.state()).toMatchObject({ step: 'waiting', id: null, frame: null, camera: 'off', progress: 0, notice: null })
    expect(flow.nextFrame()).toBeNull()
    expect(flow.showSigned()).toBe(false)
    expect(flow.back()).toBe(false)
    expect(flow.refuse()).toBe(false)
    expect(flow.split()).toBe(false)
    expect(flow.setDensity(400)).toBe(false)
    flow.scanned(answerParts()[0] as string)
    flow.cameraChanged('on')
    expect(flow.state().step).toBe('waiting')
    expect(sent).toEqual({ scanned: [], rejected: [], splits: [], notes: [], byes: 0 })
  })
})

describe('step 1: the code for the device', () => {
  it('comes with the request, at the default size, as the same parts the host would show', () => {
    const { flow } = showing()
    const expected = shownCbor('eth-sign-request', message().cbor, { fragmentSize: DEFAULT_FRAGMENT })
    expect(flow.state()).toMatchObject({ step: 'show', id: ID, urType: 'eth-sign-request', fragment: DEFAULT_FRAGMENT, partCount: expected.partCount, accept: ['eth-signature'], camera: 'off' })
    expect(expected.partCount).toBeGreaterThan(3)
  })

  it('animates the parts in order, then the mixed parts after them, numbering each frame', () => {
    const { flow } = showing()
    const expected = shownCbor('eth-sign-request', message().cbor, { fragmentSize: DEFAULT_FRAGMENT })
    const frames = Array.from({ length: expected.partCount + 3 }, () => flow.nextFrame() as { text: string, n: number, index: number, partCount: number })
    expect(frames.slice(0, expected.partCount).map((frame) => frame.text)).toEqual(expected.parts)
    expect(frames.map((frame) => frame.n)).toEqual(frames.map((_, at) => at + 1))
    expect(frames.map((frame) => frame.index).slice(expected.partCount)).toEqual([1, 2, 3])
    expect(frames.slice(expected.partCount).map((frame) => frame.text)).not.toContain(expected.parts[0])
    expect(frames.every((frame) => frame.partCount === expected.partCount)).toBe(true)
  })

  it('shows a request that fits one part as that part, still', () => {
    const { flow } = showing({ cbor: Uint8Array.from(request(10).toCBOR()) })
    expect(flow.state().partCount).toBe(1)
    const first = flow.nextFrame() as { text: string }
    expect(first.text).toMatch(/^ur:eth-sign-request\/[a-z]+$/)
    expect((flow.nextFrame() as { text: string }).text).toBe(first.text)
  })

  it('takes the size the host started with when it is one of the offered', () => {
    const { flow } = showing({ fragmentSize: 400 })
    expect(flow.state()).toMatchObject({ fragment: 400 })
    expect(showing({ fragmentSize: 180 }).flow.state().fragment).toBe(200)
  })

  it('offers sizes that keep every part within the 1536 characters a device reads, whatever the request', () => {
    expect(DENSITIES.map((size) => size.fragment)).toEqual([100, 200, 400, 700])
    for (const size of DENSITIES) {
      const shown = shownCbor('eth-sign-request', Uint8Array.from(request(3000).toCBOR()), { fragmentSize: size.fragment })
      expect(Math.max(...shown.parts.map((part: string) => part.length)), String(size.fragment)).toBeLessThanOrEqual(1536)
    }
    expect(nearestFragment(1)).toBe(100)
    expect(nearestFragment(5000)).toBe(700)
  })

  it('changes size on the person\'s pick: another number of frames, the animation from its start, and the pick kept for the next request', () => {
    const { flow } = showing()
    flow.nextFrame()
    flow.nextFrame()
    expect(flow.setDensity(100)).toBe(true)
    const smaller = shownCbor('eth-sign-request', message().cbor, { fragmentSize: 100 })
    expect(flow.state()).toMatchObject({ fragment: 100, partCount: smaller.partCount, frame: null })
    expect((flow.nextFrame() as { text: string, n: number })).toMatchObject({ text: smaller.parts[0], n: 1 })
    flow.request(message({ id: 'request-2', position: { index: 2, count: 3 } }))
    expect(flow.state()).toMatchObject({ id: 'request-2', fragment: 100, position: { index: 2, count: 3 } })
  })

  it('refuses a size that is not offered, and one the request does not fit at, leaving the code as it was', () => {
    const { flow } = rig({ makeShown: ((type: string, cbor: Uint8Array, options: { fragmentSize: number }) => {
      if (options.fragmentSize === 700) throw new RangeError('too big a part')
      return shownCbor(type, cbor, options)
    }) as typeof shownCbor })
    flow.request(message())
    expect(flow.setDensity(250)).toBe(false)
    expect(flow.setDensity(700)).toBe(false)
    expect(flow.state()).toMatchObject({ fragment: 200, notice: { kind: 'density' } })
    expect(flow.setDensity(400)).toBe(true)
    expect(flow.state().notice).toBeNull()
  })

  it('is no code at all when the request fits at no size: the host is told, and the panel says so', () => {
    const { flow, sent } = rig({ makeShown: (() => { throw new RangeError('no size fits') }) as typeof shownCbor })
    flow.request(message())
    expect(flow.state()).toMatchObject({ step: 'ended', notice: { kind: 'too-large' } })
    expect(sent.notes).toEqual(['request-code|eth-sign-request'])
    expect(flow.nextFrame()).toBeNull()
  })

  it('does not change when the host asks the same request again, as it does for a panel that said hello twice', () => {
    const { flow, events } = showing()
    flow.nextFrame()
    const before = flow.state()
    flow.request(message())
    expect(flow.state()).toEqual(before)
    expect(events).toEqual(['show:structure'])
  })

  it('carries the place in a series', () => {
    const { flow } = showing({ position: { index: 2, count: 5 } })
    expect(flow.state().position).toEqual({ index: 2, count: 5 })
    expect(seriesWords(flow.state().position)).toBe('2 of 5')
    expect(seriesWords(null)).toBeNull()
  })
})

describe('step 2: the camera and the signed code', () => {
  it('starts the camera when the person says the device has signed, and goes back to the code when they say so', () => {
    const { flow } = showing()
    expect(flow.showSigned()).toBe(true)
    expect(flow.state()).toMatchObject({ step: 'scan', camera: 'starting', progress: 0 })
    expect(flow.nextFrame()).toBeNull()
    expect(flow.showSigned()).toBe(false)
    expect(flow.back()).toBe(true)
    expect(flow.state()).toMatchObject({ step: 'show', camera: 'off' })
    expect(flow.nextFrame()).not.toBeNull()
  })

  it('follows what the camera does, and says it to the problem report when the camera does not start', () => {
    const { flow, sent, events } = showing()
    flow.showSigned()
    flow.cameraChanged('starting')
    expect(events.filter((event) => event.startsWith('scan'))).toEqual(['scan:structure'])
    flow.cameraChanged('on')
    expect(flow.state()).toMatchObject({ camera: 'on', problem: null })
    flow.cameraChanged('problem', { kind: 'denied', text: 'Orivon did not let this Account use the camera', detail: 'NotAllowedError' })
    expect(flow.state()).toMatchObject({ camera: 'problem', problem: { kind: 'denied' } })
    expect(sent.notes).toEqual(['camera-denied|NotAllowedError'])
    expect(flow.retryCamera()).toBe(true)
    expect(flow.state()).toMatchObject({ camera: 'starting', problem: null })
    expect(flow.retryCamera()).toBe(false)
  })

  it('has no camera outside step 2', () => {
    const { flow, sent } = showing()
    flow.cameraChanged('problem', { kind: 'failed', text: 'x', detail: 'y' })
    expect(flow.state()).toMatchObject({ camera: 'off', problem: null })
    expect(sent.notes).toEqual([])
  })

  it('reads the signed code from its parts in any order, repeats and all, and tells the share read as it grows', () => {
    const { flow, sent, events } = scanning()
    const whole = answerParts()
    expect(whole.length).toBeGreaterThan(4)
    const shuffled = [...whole].reverse()
    const progress: number[] = []
    flow.subscribe((state: { progress: number }, kind: string) => { if (kind === 'progress') progress.push(state.progress) })
    flow.scanned(shuffled[0] as string)
    flow.scanned(shuffled[0] as string)
    flow.scanned(shuffled[1] as string)
    expect(flow.state().step).toBe('scan')
    expect(progress.length).toBe(2)
    expect(progress[0]).toBeGreaterThan(0)
    expect(progress[1]).toBeGreaterThan(progress[0] as number)
    for (const part of shuffled.slice(2)) flow.scanned(part.toUpperCase())
    expect(flow.state()).toMatchObject({ step: 'sent', camera: 'off', progress: 1 })
    expect(sent.scanned).toHaveLength(1)
    const [id, parts] = sent.scanned[0] as [string, string[]]
    expect(id).toBe(ID)
    expect(new Set(parts).size).toBe(parts.length)
    expect(parts).toHaveLength(whole.length)
    expect(events.at(-1)).toBe('sent:structure')
  })

  it('reads a code that is one part', () => {
    const { flow, sent } = scanning()
    flow.scanned(answerParts(500)[0] as string)
    expect(flow.state().step).toBe('sent')
    expect(sent.scanned).toHaveLength(1)
  })

  it('never says 100% before the code is whole', () => {
    expect(readWords(0)).toBe('0% read')
    expect(readWords(0.37)).toBe('37% read')
    expect(readWords(0.999)).toBe('99% read')
    expect(readWords(1)).toBe('100% read')
    expect(readWords(7)).toBe('100% read')
    expect(readWords(-1)).toBe('0% read')
  })

  it('says a code of the wrong kind is not the one this step needs, takes none of its parts, and goes on when the right code comes', () => {
    const { flow, sent } = scanning()
    const whole = answerParts()
    flow.scanned(whole[0] as string)
    for (const part of psbtParts()) flow.scanned(part)
    expect(flow.state().notice).toMatchObject({ kind: 'wrong-type', text: 'This code is not the one this step needs' })
    expect(flow.state().step).toBe('scan')
    for (const part of whole.slice(1)) flow.scanned(part)
    expect(flow.state()).toMatchObject({ step: 'sent', notice: null })
    const [, parts] = sent.scanned[0] as [string, string[]]
    expect(parts).toEqual(whole)
  })

  it('says a text that is no UR code is not one the QR Wallet reads, and a part with a wrong checksum cannot be read', () => {
    const { flow } = scanning()
    flow.scanned('https://example.com')
    expect(flow.state().notice).toMatchObject({ kind: 'not-read' })
    flow.scanned(answerParts()[0] as string)
    expect(flow.state().notice).toBeNull()
    const part = answerParts()[1] as string
    flow.scanned(`${part.slice(0, -4)}${part.endsWith('aaaa') ? 'bbbb' : 'aaaa'}`)
    expect(flow.state().notice).toMatchObject({ kind: 'unreadable' })
  })

  it('does not take a part of another code while one is being read', () => {
    const { flow } = scanning({ accept: ['eth-signature', 'crypto-psbt'] })
    flow.scanned(answerParts()[0] as string)
    flow.scanned(psbtParts()[0] as string)
    expect(flow.state().notice).toMatchObject({ kind: 'other-code' })
    expect(flow.state().progress).toBeGreaterThan(0)
  })

  it('reads a Bitcoin answer as a crypto-psbt, and the version 2 name of one as well', () => {
    const { flow, sent } = scanning({ urType: 'crypto-psbt', accept: ['crypto-psbt'] })
    for (const part of psbtParts()) flow.scanned(part)
    expect(flow.state().step).toBe('sent')
    expect((sent.scanned[0] as [string, string[]])[1][0]).toMatch(/^ur:crypto-psbt\//)
    const v2 = scanning({ urType: 'crypto-psbt', accept: ['crypto-psbt'] })
    for (const part of psbtParts()) v2.flow.scanned(part.replace('crypto-psbt', 'psbt'))
    expect(v2.flow.state().step).toBe('sent')
  })

  it('starts the reading over when the person goes back and shows the signed code again', () => {
    const { flow, sent } = scanning()
    const whole = answerParts()
    for (const part of whole.slice(0, 3)) flow.scanned(part)
    expect(flow.state().progress).toBeGreaterThan(0)
    flow.back()
    flow.showSigned()
    expect(flow.state().progress).toBe(0)
    for (const part of whole) flow.scanned(part)
    expect(sent.scanned).toHaveLength(1)
    expect((sent.scanned[0] as [string, string[]])[1]).toEqual(whole)
  })

  it('takes no more once the code is whole: the answer is given to the host once', () => {
    const { flow, sent } = scanning()
    const whole = answerParts()
    for (const part of whole) flow.scanned(part)
    for (const part of whole) flow.scanned(part)
    expect(sent.scanned).toHaveLength(1)
  })

  it('takes nothing that is no text', () => {
    const { flow } = scanning()
    flow.scanned(undefined as never)
    flow.scanned(7 as never)
    expect(flow.state()).toMatchObject({ step: 'scan', progress: 0, notice: null })
  })
})

describe('a series\' one code, which the person may ask to have one at a time', () => {
  const batch = { urType: 'eth-batch-sign-request', accept: ['eth-batch-signature'], canSplit: true }

  it('is offered only when the host says the code on show holds several requests, and not for any other request', () => {
    expect(showing(batch).flow.state()).toMatchObject({ step: 'show', canSplit: true })
    expect(showing().flow.state()).toMatchObject({ step: 'show', canSplit: false })
    const single = showing({ position: { index: 1, count: 3 } })
    expect(single.flow.state().canSplit).toBe(false)
    expect(single.flow.split()).toBe(false)
    expect(single.sent.splits).toEqual([])
    expect(single.flow.state().step).toBe('show')
  })

  it('tells the host once, which ends this code: the panel waits for the first of the codes the host shows next', () => {
    const { flow, sent } = showing(batch)
    expect(flow.split()).toBe(true)
    expect(sent.splits).toEqual([ID])
    expect(flow.state()).toMatchObject({ step: 'ended', ending: 'split', camera: 'off', canSplit: false, notice: null })
    expect(flow.nextFrame()).toBeNull()
    expect(flow.split()).toBe(false)
    expect(sent.splits).toEqual([ID])
    expect(sent.rejected).toEqual([])
  })

  it('is followed by "1 of 3": the first request alone, which cannot be split again, at the size the person had picked', () => {
    const { flow } = showing(batch)
    flow.setDensity(400)
    flow.split()
    flow.ended({ type: 'ended', id: ID, reason: 'split' })
    expect(flow.state()).toMatchObject({ step: 'ended', ending: 'split' })
    flow.request(message({ id: 'request-2', position: { index: 1, count: 3 } }))
    expect(flow.state()).toMatchObject({ step: 'show', id: 'request-2', position: { index: 1, count: 3 }, canSplit: false, fragment: 400, ending: null, camera: 'off', progress: 0 })
    expect(flow.split()).toBe(false)
  })

  it('is not offered once the device shows its answer, and is offered again when the person goes back to the code', () => {
    const { flow, sent } = showing(batch)
    flow.showSigned()
    expect(flow.state()).toMatchObject({ step: 'scan', canSplit: true })
    expect(flow.split()).toBe(false)
    expect(sent.splits).toEqual([])
    flow.back()
    expect(flow.split()).toBe(true)
    expect(sent.splits).toEqual([ID])
  })

  it('is the host\'s to end as well: the host saying split ends the code the same way, and a split of another request is nothing', () => {
    const { flow } = showing(batch)
    flow.ended({ type: 'ended', id: 'request-0', reason: 'split' })
    expect(flow.state().step).toBe('show')
    flow.ended({ type: 'ended', id: ID, reason: 'split' })
    expect(flow.state()).toMatchObject({ step: 'ended', ending: 'split' })
  })

  it('is no way to say no: a split writes no rejection, and a refusal after it is nothing', () => {
    const { flow, sent } = showing(batch)
    flow.split()
    expect(flow.refuse()).toBe(false)
    expect(sent.rejected).toEqual([])
  })
})

describe('how a request ends', () => {
  it('is rejected when the person says no on the device: the host is told once, in either step', () => {
    const first = showing()
    expect(first.flow.refuse()).toBe(true)
    expect(first.flow.state()).toMatchObject({ step: 'ended', ending: 'rejected' })
    expect(first.sent.rejected).toEqual([ID])
    const second = scanning()
    expect(second.flow.refuse()).toBe(true)
    second.flow.scanned(answerParts(500)[0] as string)
    expect(second.sent.scanned).toEqual([])
    expect(second.flow.refuse()).toBe(false)
    expect(second.sent.rejected).toEqual([ID])
  })

  it('is cancelled mid-scan when the host says so: the camera is off, what the camera reads after is nothing', () => {
    const { flow, sent } = scanning()
    const whole = answerParts()
    flow.scanned(whole[0] as string)
    flow.ended({ type: 'ended', id: ID, reason: 'cancelled' })
    expect(flow.state()).toMatchObject({ step: 'ended', camera: 'off', ending: 'cancelled' })
    for (const part of whole) flow.scanned(part)
    expect(sent.scanned).toEqual([])
    expect(flow.nextFrame()).toBeNull()
  })

  it('is cancelled while the code is on show', () => {
    const { flow } = showing()
    flow.ended({ type: 'ended', id: ID, reason: 'cancelled' })
    expect(flow.state()).toMatchObject({ step: 'ended', ending: 'cancelled' })
    expect(flow.nextFrame()).toBeNull()
  })

  it('hears of another request\'s end as nothing', () => {
    const { flow } = scanning()
    flow.ended({ type: 'ended', id: 'request-0', reason: 'cancelled' })
    expect(flow.state().step).toBe('scan')
  })

  it('is answered when the host says so, whatever step the panel was in', () => {
    const { flow } = showing()
    flow.ended({ type: 'ended', id: ID, reason: 'answered' })
    expect(flow.state()).toMatchObject({ step: 'sent', camera: 'off' })
  })

  it('is followed by the next request of a series: the code again, for the next place', () => {
    const { flow } = rig()
    flow.request(message({ position: { index: 1, count: 3 } }))
    flow.showSigned()
    for (const part of answerParts()) flow.scanned(part)
    flow.ended({ type: 'ended', id: ID, reason: 'answered' })
    flow.request(message({ id: 'request-2', position: { index: 2, count: 3 } }))
    expect(flow.state()).toMatchObject({ step: 'show', id: 'request-2', position: { index: 2, count: 3 }, progress: 0, camera: 'off', notice: null, ending: null })
  })

  it('says goodbye to the host when the panel closes, once the request is nobody\'s', () => {
    const { flow, sent } = scanning()
    flow.close()
    expect(sent.byes).toBe(1)
    expect(flow.state().step).toBe('ended')
  })

  it('stops telling a listener that left', () => {
    const { flow } = rig()
    const heard: string[] = []
    const stop = flow.subscribe((state: { step: string }) => heard.push(state.step))
    flow.request(message())
    stop()
    flow.showSigned()
    expect(heard).toEqual(['show'])
  })
})

describe('a message the device cannot show', () => {
  const hello = { text: 'Hello World', encoding: 'utf8', bytes: 11 }

  it('is part of the request the person confirms on the device, kept with it until the next request', () => {
    const { flow } = rig()
    expect(flow.state().message).toBeNull()
    flow.request(message({ message: hello }))
    expect(flow.state()).toMatchObject({ step: 'show', message: hello })
    flow.showSigned()
    expect(flow.state().message).toEqual(hello)
    flow.request(message({ id: 'request-2' }))
    expect(flow.state().message).toBeNull()
  })

  it('is no part of an ordinary request', () => {
    expect(showing().flow.state().message).toBeNull()
  })

  it('is read as it is written, with whatever draws nothing or turns the text spelled out', () => {
    expect(readableMessage('Hello World')).toBe('Hello World')
    expect(readableMessage('two\nlines\tand a tab')).toBe('two\nlines\tand a tab')
    expect(readableMessage('Pay\u202Eevil\u202C me')).toBe('Pay<U+202E>evil<U+202C> me')
    expect(readableMessage('a\u200Bb\u2060c\ufeffd')).toBe('a<U+200B>b<U+2060>c<U+FEFF>d')
    expect(readableMessage('a\rb\u0000c\u007fd\u0085e')).toBe('a<U+000D>b<U+0000>c<U+007F>d<U+0085>e')
    expect(readableMessage('日本語 \u{1F600}')).toBe('日本語 \u{1F600}')
  })
})
