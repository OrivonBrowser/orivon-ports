import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shownCbor } from '../site/account/device.js'
import { CAMERA_REQUEST } from '../site/camera.js'
import { DENSITIES, FRAME_MS } from '../site/panel-model.js'
import { SPLIT_BUTTON, SPLIT_NOTE, WAITING } from '../site/panel-view.js'
import { QUIET, SNAP, drawQr, moduleScale, qrMatrix } from '../site/qr-canvas.js'
import { createScanner, readQr } from '../site/scanner.js'
import { createSetupFlow } from '../site/setup-model.js'
import { mountSetup } from '../site/setup-view.js'
import { FakeElement, installFakeDom, removeFakeDom } from './support/fake-dom.ts'
import type { Viewport } from './support/fake-room.ts'
import { memoryStorage } from './support/memory-storage.ts'
import { camera, settleAll, signingRig as rig, stream } from './support/signing-rig.ts'
import { answerParts, ID, message, psbtParts } from './support/signing-request.ts'
import { ABANDON_SEED, SoftwareDevice } from './support/software-device.ts'
import { KEYSTONE_3_PRO_MULTI_ACCOUNTS } from './support/ur-vectors.ts'

// What a person and a spec find on the two pages: the hooks, what is shown at each step, that the camera is asked for at step 2 and
// never earlier, and that the `<video>` is never taken out of the page. The pages are drawn in a fake document (no DOM library is in this
// repository): the real drawing, the real camera and the sheet around the panel are what the browser's end-to-end tests open.

const VENDOR = join(new URL('../site/vendor', import.meta.url).pathname)

let body: FakeElement
beforeEach(() => { body = installFakeDom() })
afterEach(() => { removeFakeDom() })

const signingRig = (options: { pixelRatio?: number, devices?: unknown, viewport?: Viewport } = {}) => rig(body, options)

describe('the signing panel, step by step', () => {
  it('shows only its waiting words before the host asks, and does not touch the camera', () => {
    const { root, shown, step, cam, intervals } = signingRig()
    expect(step()).toBe('waiting')
    expect(root.one('#waiting').textContent).toBe(WAITING)
    expect(shown('#waiting')).toBe(true)
    expect(shown('#work')).toBe(false)
    expect(cam.requests).toEqual([])
    expect(intervals).toEqual([])
  })

  it('shows the code for the device at step 1: the frame, its text, the sizes and the way on, with no camera yet', async () => {
    const { root, flow, shown, step, cam, intervals } = signingRig()
    flow.request(message())
    expect(step()).toBe('show')
    expect(root.getAttribute('data-camera')).toBe('off')
    expect(shown('#qr')).toBe(true)
    expect(shown('#camera-box')).toBe(false)
    expect(shown('#signed')).toBe(true)
    expect(shown('#refused')).toBe(true)
    expect(shown('#progress')).toBe(false)
    expect(shown('#series')).toBe(false)
    const expected = shownCbor('eth-sign-request', message().cbor, { fragmentSize: 200 })
    const qr = root.one('#qr')
    expect(qr.getAttribute('data-frame')).toBe('1')
    expect(qr.getAttribute('data-text')).toBe(expected.parts[0])
    expect(root.one('#frames').textContent).toBe(`Frame 1 of ${String(expected.partCount)}`)
    expect(root.one('#steps').select('li').map((item) => item.getAttribute('class'))).toEqual(['active', 'todo'])
    await settleAll()
    expect(cam.requests).toEqual([])
    expect(intervals).toHaveLength(1)
    expect(intervals[0]?.ms).toBe(FRAME_MS)
  })

  it('animates the frames on the interval, one a tick, then the mixed parts', () => {
    const { root, flow, intervals } = signingRig()
    flow.request(message())
    const { partCount, parts } = shownCbor('eth-sign-request', message().cbor, { fragmentSize: 200 })
    const seen: string[] = [root.one('#qr').getAttribute('data-text') as string]
    for (let at = 1; at < partCount + 2; at += 1) {
      intervals[0]?.work()
      seen.push(root.one('#qr').getAttribute('data-text') as string)
      expect(root.one('#qr').getAttribute('data-frame')).toBe(String(at + 1))
    }
    expect(seen.slice(0, partCount)).toEqual(parts)
    expect(seen[partCount]).not.toBe(parts[0])
    expect(root.one('#frames').textContent).toMatch(/^Frame \d+ of \d+$/)
  })

  it('draws every frame as the same code side, at any pixel ratio, never over the room the panel gives it, in whole device pixels', () => {
    for (const pixelRatio of [1, 1.25, 2, 3]) {
      const { root, flow, intervals, panel } = signingRig({ pixelRatio })
      flow.request(message())
      const canvas = root.one('#qr')
      const box = Number.parseFloat(root.one('#qr-box').style['width'] ?? '')
      expect(box).toBeGreaterThan(0)
      const { partCount } = flow.state()
      for (let at = 0; at < partCount; at += 1) {
        expect(Number.isInteger(canvas.width), `ratio ${String(pixelRatio)} frame ${String(at)}`).toBe(true)
        expect(canvas.width / pixelRatio, `ratio ${String(pixelRatio)} frame ${String(at)}`).toBeLessThanOrEqual(box)
        expect(canvas.width / pixelRatio).toBeGreaterThanOrEqual(SNAP * box - 1)
        expect(canvas.style['width']).toBe(`${String(canvas.width / pixelRatio)}px`)
        intervals[0]?.work()
      }
      expect(panel.measured.length).toBeGreaterThan(0)
      root.replaceChildren()
    }
  })

  it('shows the message the device cannot show beside the code, with the line that says why, and only at step 1', async () => {
    const { root, flow, shown, press } = signingRig()
    flow.request(message({ message: { text: 'Hello World', encoding: 'utf8', bytes: 11 } }))
    expect(shown('#message')).toBe(true)
    expect(root.one('#message').getAttribute('data-encoding')).toBe('utf8')
    expect(root.one('#message-title').textContent).toBe('Message to sign (11 bytes)')
    expect(root.one('#message-text').textContent).toBe('Hello World')
    expect(root.one('#message-note').textContent).toContain('transaction of no value')
    press('#signed')
    await settleAll()
    expect(shown('#message')).toBe(false)
    press('#back')
    expect(shown('#message')).toBe(true)
  })

  it('shows a message that is not text as hex, says so, and spells out what draws nothing', () => {
    const { root, flow } = signingRig()
    flow.request(message({ message: { text: 'ff007a', encoding: 'hex', bytes: 3 } }))
    expect(root.one('#message').getAttribute('data-encoding')).toBe('hex')
    expect(root.one('#message-title').textContent).toBe('Message to sign, as hex (3 bytes)')
    flow.request(message({ id: 'request-2', message: { text: 'Pay\u202Eevil', encoding: 'utf8', bytes: 1 } }))
    expect(root.one('#message-title').textContent).toBe('Message to sign (1 byte)')
    expect(root.one('#message-text').textContent).toBe('Pay<U+202E>evil')
  })

  it('shows no message when the request has none', () => {
    const { shown, flow } = signingRig()
    flow.request(message())
    expect(shown('#message')).toBe(false)
  })

  it('says the place in a series, and nothing when it is not one', () => {
    const { root, flow, shown } = signingRig()
    flow.request(message({ position: { index: 2, count: 5 } }))
    expect(shown('#series')).toBe(true)
    expect(root.one('#series').textContent).toBe('2 of 5')
    expect(root.one('#series').getAttribute('data-index')).toBe('2')
    expect(root.one('#series').getAttribute('data-count')).toBe('5')
    flow.request(message({ id: 'request-2', position: undefined }))
    expect(shown('#series')).toBe(false)
  })

  it('offers each size, marks the one chosen, and redraws the code at it', () => {
    const { root, flow, press } = signingRig()
    flow.request(message())
    const sizes = root.select('[data-density]')
    expect(sizes.map((size) => size.getAttribute('data-density'))).toEqual(DENSITIES.map((size) => String(size.fragment)))
    expect(sizes.map((size) => size.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false'])
    const before = flow.state().partCount
    press('[data-density=100]')
    expect(flow.state().fragment).toBe(100)
    expect(flow.state().partCount).toBeGreaterThan(before)
    expect(root.select('[data-density]').map((size) => size.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false'])
  })

  it('asks for the camera when "Read the signed code" is pressed, and not before, and shows the camera in the box the code was in', async () => {
    const { root, flow, shown, step, cam, press, intervals, stopped, scanner } = signingRig()
    flow.request(message())
    const video = scanner.video as unknown as FakeElement
    expect(video.parent?.id).toBe('camera-box')
    press('#signed')
    expect(step()).toBe('scan')
    expect(root.getAttribute('data-camera')).toBe('starting')
    await settleAll()
    expect(cam.requests).toEqual([CAMERA_REQUEST])
    expect(root.getAttribute('data-camera')).toBe('on')
    expect(shown('#camera-box')).toBe(true)
    expect(shown('#qr')).toBe(false)
    expect(shown('#progress')).toBe(true)
    expect(shown('#signed')).toBe(false)
    expect(shown('#refused')).toBe(true)
    expect(shown('#back')).toBe(true)
    expect(shown('#retry-camera')).toBe(false)
    expect(root.one('#steps').select('li').map((item) => item.getAttribute('class'))).toEqual(['done', 'active'])
    expect(stopped).toHaveLength(1)
    expect(intervals).toHaveLength(1)
    expect(video.parent?.id).toBe('camera-box')
  })

  it('never takes the video out of its place, through every step and back', async () => {
    const { root, flow, scanner, press } = signingRig()
    const video = scanner.video as unknown as FakeElement
    const box = root.one('#camera-box')
    const moves: unknown[] = []
    const append = box.append.bind(box)
    box.append = (...nodes: Array<FakeElement | string>) => { moves.push(nodes); append(...nodes) }
    flow.request(message())
    press('#signed')
    await settleAll()
    press('#back')
    press('#signed')
    await settleAll()
    for (const part of answerParts()) flow.scanned(part)
    flow.request(message({ id: 'request-2' }))
    expect(video.parent).toBe(box)
    expect(moves).toEqual([])
    expect(root.select('video')).toHaveLength(1)
  })

  it('returns to the code on Back, with the camera stopped', async () => {
    const { flow, step, cam, press, scanner } = signingRig()
    flow.request(message())
    press('#signed')
    await settleAll()
    press('#back')
    expect(step()).toBe('show')
    expect(cam.opened[0]?.tracks[0]?.stopped).toBe(1)
    expect(scanner.active).toBe(false)
  })

  it('asks again for the camera after Back and Read the signed code, as a new request of its own', async () => {
    const { flow, cam, press } = signingRig()
    flow.request(message())
    press('#signed')
    await settleAll()
    press('#back')
    press('#signed')
    await settleAll()
    expect(cam.requests).toHaveLength(2)
  })

  it('fills the ring as the signed code is read, and says it in words and in a number a spec can wait on', async () => {
    const { root, flow, press } = signingRig()
    flow.request(message())
    press('#signed')
    await settleAll()
    expect(root.one('#progress').getAttribute('data-progress')).toBe('0')
    expect(root.one('#progress-words').textContent).toBe('0% read')
    const parts = answerParts()
    flow.scanned(parts[0] as string)
    flow.scanned(parts[1] as string)
    const share = Number(root.one('#progress').getAttribute('data-progress'))
    expect(share).toBeGreaterThan(0)
    expect(share).toBeLessThan(1)
    expect(root.one('#progress-words').textContent).toBe(`${String(Math.floor(share * 100))}% read`)
    expect(root.one('#progress').getAttribute('aria-valuenow')).toBe(String(Math.floor(share * 100)))
  })

  it('says why a code was not taken, with the kind a spec can wait on', async () => {
    const { root, flow, shown, press } = signingRig()
    flow.request(message())
    press('#signed')
    await settleAll()
    expect(shown('#notice')).toBe(false)
    for (const part of psbtParts().slice(0, 1)) flow.scanned(part)
    expect(shown('#notice')).toBe(true)
    expect(root.one('#notice').getAttribute('data-kind')).toBe('wrong-type')
    expect(root.one('#notice').textContent).toBe('This code is not the one this step needs')
    flow.scanned(answerParts()[0] as string)
    expect(shown('#notice')).toBe(false)
  })

  it('says the camera is refused in the words that name the switch, offers to try again, and asks the browser again when pressed', async () => {
    let calls = 0
    const devices = { getUserMedia: async () => { calls += 1; if (calls === 1) throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); return stream() } }
    const { root, flow, shown, press, sent } = signingRig({ devices })
    flow.request(message())
    press('#signed')
    await settleAll()
    expect(root.getAttribute('data-camera')).toBe('problem')
    expect(root.one('#notice').getAttribute('data-kind')).toBe('denied')
    expect(root.one('#notice').textContent).toBe('Orivon did not let this Account use the camera: allow it in Integrations, QR Wallet, What it may do.')
    expect(shown('#retry-camera')).toBe(true)
    expect(shown('#camera-box')).toBe(true)
    expect(shown('#progress')).toBe(false)
    expect(sent.notes).toEqual(['camera-denied|NotAllowedError'])
    press('#retry-camera')
    await settleAll()
    expect(root.getAttribute('data-camera')).toBe('on')
    expect(shown('#retry-camera')).toBe(false)
    expect(calls).toBe(2)
  })

  it('says it has the answer when the code is whole, and lets go of the camera', async () => {
    const { root, flow, shown, step, cam, sent } = signingRig()
    flow.request(message())
    root.one('#signed').click()
    await settleAll()
    for (const part of answerParts()) flow.scanned(part)
    expect(step()).toBe('sent')
    expect(shown('#sent')).toBe(true)
    expect(root.one('#sent').textContent).toBe('Got it. Checking the signature.')
    expect(shown('#refused')).toBe(false)
    expect(cam.opened[0]?.tracks[0]?.stopped).toBe(1)
    expect(sent.scanned).toHaveLength(1)
    expect(root.one('#progress').getAttribute('data-progress')).toBe('1')
  })

  it('ends with the person\'s refusal on the device, and with the host\'s cancel, each in its own words', async () => {
    const refused = signingRig()
    refused.flow.request(message())
    refused.press('#refused')
    expect(refused.step()).toBe('ended')
    expect(refused.shown('#ended')).toBe(true)
    expect(refused.root.one('#ended').textContent).toBe('You said no on your device. Nothing was signed.')
    expect(refused.sent.rejected).toEqual([ID])
    removeFakeDom()
    body = installFakeDom()
    const cancelled = signingRig()
    cancelled.flow.request(message())
    cancelled.press('#signed')
    await settleAll()
    cancelled.flow.ended({ type: 'ended', id: ID, reason: 'cancelled' })
    expect(cancelled.step()).toBe('ended')
    expect(cancelled.root.one('#ended').textContent).toBe('This request was cancelled.')
    expect(cancelled.cam.opened[0]?.tracks[0]?.stopped).toBe(1)
    expect(cancelled.shown('#qr')).toBe(false)
    expect(cancelled.shown('#camera-box')).toBe(false)
  })

  it('offers "Show them one at a time" beside "My device refused this" while a series\' one code is on show, with its note, and nowhere else', async () => {
    const batch = { urType: 'eth-batch-sign-request', accept: ['eth-batch-signature'], canSplit: true }
    const { root, flow, shown, press, step } = signingRig()
    expect(shown('#split')).toBe(false)
    flow.request(message(batch))
    expect(step()).toBe('show')
    expect(SPLIT_BUTTON).toBe('Show them one at a time')
    expect(root.one('#split').textContent).toBe(SPLIT_BUTTON)
    expect(root.one('#split-note').textContent).toBe(SPLIT_NOTE)
    expect(SPLIT_NOTE).toBe('This code holds several transactions. If your device cannot read it, show them one at a time, each in a code of its own.')
    for (const id of ['#split', '#split-note', '#refused', '#ways-out']) expect(shown(id), id).toBe(true)
    // The same kind of control as the one beside it, and read out with its note.
    const [split, refused] = [root.one('#split'), root.one('#refused')]
    expect([split.tag, split.getAttribute('type'), split.getAttribute('class')]).toEqual([refused.tag, refused.getAttribute('type'), refused.getAttribute('class')])
    expect(split.parent).toBe(refused.parent)
    expect(split.getAttribute('aria-describedby')).toBe('split-note')
    // Step 2 is the device's answer: the way out of the batch is not there, the way out of the request is.
    press('#signed')
    await settleAll()
    expect(step()).toBe('scan')
    expect(shown('#split')).toBe(false)
    expect(shown('#split-note')).toBe(false)
    expect(shown('#refused')).toBe(true)
    press('#back')
    expect(step()).toBe('show')
    expect(shown('#split')).toBe(true)
  })

  it('offers it for no other code: not a request of its own, and not one of a series shown one at a time', () => {
    const { flow, shown } = signingRig()
    flow.request(message())
    expect(shown('#split')).toBe(false)
    expect(shown('#split-note')).toBe(false)
    expect(shown('#refused')).toBe(true)
    flow.request(message({ id: 'request-2', position: { index: 1, count: 3 } }))
    expect(shown('#split')).toBe(false)
    expect(shown('#ways-out')).toBe(true)
  })

  it('ends the batch code on "Show them one at a time", tells the host, and says what comes next in its own words', () => {
    const { root, flow, shown, press, step, sent, stopped } = signingRig()
    flow.request(message({ urType: 'eth-batch-sign-request', accept: ['eth-batch-signature'], canSplit: true }))
    press('#split')
    expect(sent.splits).toEqual([ID])
    expect(sent.rejected).toEqual([])
    expect(step()).toBe('ended')
    expect(root.one('#ended').textContent).toBe('Showing the codes one at a time.')
    for (const id of ['#ended']) expect(shown(id)).toBe(true)
    for (const id of ['#split', '#split-note', '#refused', '#ways-out', '#qr', '#signed']) expect(shown(id), id).toBe(false)
    expect(stopped).toHaveLength(1)
    // The host shows the first of the codes: step 1 again, "1 of 3", with nothing left of the batch.
    flow.request(message({ id: 'request-2', position: { index: 1, count: 3 } }))
    expect(step()).toBe('show')
    expect(root.one('#series').textContent).toBe('1 of 3')
    expect(shown('#ended')).toBe(false)
    expect(shown('#split')).toBe(false)
    expect(shown('#refused')).toBe(true)
  })

  it('stops the animation when the step is no longer the code', async () => {
    const { flow, press, stopped } = signingRig()
    flow.request(message())
    expect(stopped).toEqual([])
    press('#signed')
    await settleAll()
    expect(stopped).toHaveLength(1)
  })
})

describe('the QR code drawn for a device', () => {
  it('draws upper-case UR in the alphanumeric mode, and any other text as bytes', () => {
    expect(qrMatrix('ur:eth-sign-request/oeadtp').mode).toBe('Alphanumeric')
    expect(qrMatrix('hello, wörld').mode).toBe('Byte')
  })

  it('takes whole device pixels a module while that keeps the room, and the exact share when it would not', () => {
    for (const modules of [29, 65, 109, 185]) {
      for (const room of [124, 200, 270, 400, 520, 1040]) {
        const scale = moduleScale(modules, room)
        const whole = Math.floor(room / modules)
        if (whole >= 1 && whole * modules >= SNAP * room) expect(scale, `${String(modules)} modules in ${String(room)}`).toBe(whole)
        else expect(scale, `${String(modules)} modules in ${String(room)}`).toBe(Math.max(1, room / modules))
        expect(Math.round(modules * scale), `${String(modules)} modules in ${String(room)}`).toBeLessThanOrEqual(Math.max(room, modules))
      }
    }
  })

  it('draws a code as large as its room, with the quiet zone round it and every module edge on a whole pixel', () => {
    const matrix = qrMatrix(shownCbor('eth-sign-request', message().cbor, { fragmentSize: 200 }).parts[0] as string)
    const modules = matrix.size + 2 * QUIET
    for (const [side, ratio] of [[124, 1], [200, 1], [270, 1], [270, 1.25], [286, 2], [520, 1]] as const) {
      const rects: number[][] = []
      const canvas = new FakeElement('canvas')
      const drawn = canvas.getContext() as unknown as { rect: (...args: number[]) => void }
      drawn.rect = (...args: number[]) => { rects.push(args) }
      const css = drawQr(canvas as never, matrix, ratio, side)
      const label = `${String(side)} px at ${String(ratio)}`
      expect(css, label).toBeLessThanOrEqual(side)
      expect(css, label).toBeGreaterThanOrEqual(Math.min(SNAP * side - 1, side))
      expect(canvas.width, label).toBe(canvas.height)
      expect(canvas.width / ratio, label).toBe(css)
      expect(canvas.style['width'], label).toBe(`${String(css)}px`)
      const scale = canvas.width / modules
      for (const [x, y, width, height] of rects) {
        expect(Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(width) && Number.isInteger(height), label).toBe(true)
        expect(x, label).toBeGreaterThanOrEqual(Math.floor(QUIET * scale))
        expect(y, label).toBeGreaterThanOrEqual(Math.floor(QUIET * scale))
        expect((x as number) + (width as number), label).toBeLessThanOrEqual(canvas.width - Math.floor(QUIET * scale))
        expect((y as number) + (height as number), label).toBeLessThanOrEqual(canvas.height - Math.floor(QUIET * scale))
        expect(width, label).toBeGreaterThanOrEqual(Math.floor(scale))
        expect(width, label).toBeLessThanOrEqual(Math.ceil(scale))
      }
      expect(rects.length, label).toBeGreaterThan(100)
    }
  })

  it('draws the parts of a request at every size the person may choose, black on white, one fill each', () => {
    for (const { fragment } of DENSITIES) {
      const shown = shownCbor('eth-sign-request', message().cbor, { fragmentSize: fragment })
      for (const part of shown.parts.slice(0, 3)) {
        const canvas = new FakeElement('canvas')
        drawQr(canvas as never, qrMatrix(part), 1, 270)
        const context = canvas.getContext()
        expect(context.fills).toBe(2)
        expect(context.rects).toBeGreaterThan(100)
        expect(canvas.width).toBe(canvas.height)
      }
    }
  })

  it('reads back through the QR reader the page uses, for the largest part a device accepts, fetching only its own file', async () => {
    const wasm = join(VENDOR, 'zxing_reader.wasm')
    const requested: string[] = []
    vi.stubGlobal('fetch', async (input: unknown) => {
      requested.push(String(input))
      if (!String(input).startsWith(pathToFileURL(VENDOR).href)) throw new Error(`no network in this test: ${String(input)}`)
      return new Response(readFileSync(wasm), { headers: { 'content-type': 'application/wasm' } })
    })
    try {
      const largest = DENSITIES[DENSITIES.length - 1]?.fragment as number
      const shown = shownCbor('eth-sign-request', Uint8Array.from({ length: 2500 }, (_, at) => at % 251), { fragmentSize: largest })
      const text = shown.parts[0] as string
      const matrix = qrMatrix(text)
      const scale = 4
      const side = (matrix.size + 2 * QUIET) * scale
      const data = new Uint8ClampedArray(side * side * 4).fill(255)
      for (let y = 0; y < side; y += 1) {
        for (let x = 0; x < side; x += 1) {
          const row = Math.floor(y / scale) - QUIET
          const column = Math.floor(x / scale) - QUIET
          if (row >= 0 && column >= 0 && row < matrix.size && column < matrix.size && matrix.isDark(row, column)) data.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3)
        }
      }
      const read = await readQr({ data, width: side, height: side })
      expect(read).toEqual([text.toUpperCase()])
      expect(requested).toEqual([pathToFileURL(wasm).href])
    } finally {
      vi.unstubAllGlobals()
    }
  }, 60_000)

  it('reads back through the same reader at every room from the least a device reads up, drawn by drawQr in whole and in fractional pixels', async () => {
    const wasm = join(VENDOR, 'zxing_reader.wasm')
    vi.stubGlobal('fetch', async () => new Response(readFileSync(wasm), { headers: { 'content-type': 'application/wasm' } }))
    try {
      const text = shownCbor('eth-sign-request', message().cbor, { fragmentSize: 200 }).parts[0] as string
      const matrix = qrMatrix(text)
      for (const [side, ratio] of [[200, 1], [211, 1], [237, 1], [270, 1], [270, 1.25], [286, 2], [414, 1], [520, 1]] as const) {
        const canvas = new FakeElement('canvas')
        const rects: number[][] = []
        ;(canvas.getContext() as unknown as { rect: (...args: number[]) => void }).rect = (...args: number[]) => { rects.push(args) }
        drawQr(canvas as never, matrix, ratio, side)
        const { width } = canvas
        const data = new Uint8ClampedArray(width * width * 4).fill(255)
        for (const [x, y, across, down] of rects as Array<[number, number, number, number]>) {
          for (let row = y; row < y + down; row += 1) data.fill(0, (row * width + x) * 4, (row * width + x + across) * 4)
        }
        for (let at = 3; at < data.length; at += 4) data[at] = 255
        expect(await readQr({ data, width, height: width }), `${String(side)} px at ${String(ratio)}`).toEqual([text.toUpperCase()])
      }
    } finally {
      vi.unstubAllGlobals()
    }
  }, 60_000)
})

function setupRig (options: { storage?: ReturnType<typeof memoryStorage>, devices?: unknown } = {}) {
  const root = new FakeElement('main')
  body.append(root)
  const storage = options.storage ?? memoryStorage()
  const notes: string[] = []
  const flow = createSetupFlow({ storage, note: (reason: string, detail: string) => notes.push(`${reason}|${detail}`) })
  const cam = camera()
  const scanner = createScanner({
    onText: (text: string) => { flow.scanned(text) },
    onStatus: (status: 'starting' | 'on' | 'problem', problem?: { kind: string, text: string, detail: string }) => { flow.cameraChanged(status, problem) },
    mediaDevices: (options.devices ?? cam.mediaDevices) as never,
    read: (async () => []) as never,
    scan: { setTimer: () => 0, clearTimer: () => {} }
  })
  mountSetup({ root: root as never, flow, scanner })
  return { root, flow, scanner, cam, storage, notes, shown: (selector: string) => root.one(selector).visible, press: (selector: string) => { root.one(selector).click() } }
}

describe('the setup page', () => {
  it('lists no device at first, with the way to add one', () => {
    const { root, shown } = setupRig()
    expect(root.getAttribute('data-view')).toBe('list')
    expect(shown('#none')).toBe(true)
    expect(shown('#add-device')).toBe(true)
    expect(shown('#add-view')).toBe(false)
  })

  it('goes from the list to the choice of device, with what to do on each', () => {
    const { root, shown, press } = setupRig()
    press('#add-device')
    expect(root.getAttribute('data-view')).toBe('add')
    expect(root.getAttribute('data-step')).toBe('choose')
    expect(shown('#choose')).toBe(true)
    expect(root.select('[name=device]').map((input) => input.getAttribute('value'))).toEqual(['keystone', 'passport', 'jade', 'seedsigner', 'krux', 'specter'])
    expect(root.one('#device-steps').select('li').length).toBeGreaterThanOrEqual(2)
    expect(shown('#untested')).toBe(false)
    const passport = root.select('[name=device]')[1] as FakeElement
    passport.fire('change')
    expect(shown('#untested')).toBe(true)
    expect(root.one('#choose').textContent).toContain('not tested by Orivon')
  })

  it('asks for the camera on "Scan its code", reads the connection code and shows what to check', async () => {
    const { root, flow, shown, press, cam } = setupRig()
    press('#add-device')
    await settleAll()
    expect(cam.requests).toEqual([])
    press('#scan-start')
    await settleAll()
    expect(cam.requests).toEqual([CAMERA_REQUEST])
    expect(root.getAttribute('data-step')).toBe('scan')
    expect(root.getAttribute('data-camera')).toBe('on')
    expect(shown('#scan')).toBe(true)
    flow.scanned(KEYSTONE_3_PRO_MULTI_ACCOUNTS)
    expect(root.getAttribute('data-step')).toBe('check')
    expect(shown('#check')).toBe(true)
    expect(shown('#scan')).toBe(false)
    expect(root.one('#check').textContent).toContain('Check these addresses on your device')
    expect(root.one('#check-who').textContent).toBe('Keystone 3 Pro, fingerprint eb16731f')
    const rows = root.one('#check-rows').select('.address')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.textContent).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(root.one('#check-skipped').textContent).toBe('1 other key in the code is not used.')
    expect(cam.opened[0]?.tracks[0]?.stopped).toBe(1)
  })

  it('keeps the device when Add is pressed, and lists it with its fingerprint and address', async () => {
    const { root, flow, storage, shown, press } = setupRig()
    press('#add-device')
    press('#scan-start')
    await settleAll()
    flow.scanned(KEYSTONE_3_PRO_MULTI_ACCOUNTS)
    expect(storage.values.size).toBe(0)
    press('#add')
    expect(root.getAttribute('data-view')).toBe('list')
    expect(storage.values.size).toBe(1)
    expect(shown('#status')).toBe(true)
    expect(root.one('#status').textContent).toMatch(/^Added Keystone 3 Pro eb16731f\.$/)
    const [card] = root.one('#paired').select('li').filter((item) => item.getAttribute('data-account') !== null)
    expect(card?.one('.name').textContent).toBe('Keystone 3 Pro')
    expect(card?.one('.fingerprint').textContent).toBe('eb16731f')
    expect(card?.select('.tag')).toEqual([])
    expect(shown('#none')).toBe(false)
  })

  it('removes a device on the second press, naming the first as "Remove" and the second as "Remove it"', async () => {
    const storage = memoryStorage()
    const { root, flow, press } = setupRig({ storage })
    press('#add-device')
    press('#scan-start')
    await settleAll()
    flow.scanned(new SoftwareDevice(ABANDON_SEED).multiAccountsCode(["m/44'/60'/0'"]))
    press('#add')
    const [removeButton] = root.select('.remove')
    expect(removeButton?.textContent).toBe('Remove')
    removeButton?.click()
    const [sure] = root.select('.remove')
    expect(sure?.textContent).toBe('Remove it')
    sure?.click()
    expect(root.select('[data-account]')).toHaveLength(0)
    expect(root.one('#status').textContent).toMatch(/^Removed /)
    expect(root.select('.tag')).toEqual([])
  })

  it('says the camera is missing in words, with the kind a spec can wait on, and goes back to the choice', async () => {
    const devices = { getUserMedia: async () => { throw Object.assign(new Error('no'), { name: 'NotFoundError' }) } }
    const { root, shown, press, notes } = setupRig({ devices })
    press('#add-device')
    press('#scan-start')
    await settleAll()
    expect(root.getAttribute('data-camera')).toBe('problem')
    expect(root.one('#notice').getAttribute('data-kind')).toBe('missing')
    expect(root.one('#notice').textContent).toBe('No camera was found on this computer.')
    expect(shown('#retry-camera')).toBe(true)
    expect(notes).toEqual(['camera-missing|NotFoundError'])
    press('#back')
    expect(root.getAttribute('data-step')).toBe('choose')
  })

  it('shows the camera\'s video in the page once, whatever the steps', async () => {
    const { root, scanner, flow, press } = setupRig()
    const video = scanner.video as unknown as FakeElement
    const box = root.one('#camera-box')
    press('#add-device')
    press('#scan-start')
    await settleAll()
    flow.scanned(KEYSTONE_3_PRO_MULTI_ACCOUNTS)
    press('#scan-again')
    await settleAll()
    press('#back')
    press('#cancel-add')
    expect(video.parent).toBe(box)
    expect(root.select('video')).toHaveLength(1)
  })
})
