import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DENSITIES } from '../site/panel-model.js'
import { TOO_SMALL } from '../site/panel-view.js'
import { QUIET, qrMatrix } from '../site/qr-canvas.js'
import { BESIDE_BIAS, CODE, GAP_X, GAP_Y, PAD_X, PAD_Y, PICTURE, WORDS_MIN, browserRoom, fitBox } from '../site/room.js'
import { FakeElement, installFakeDom, removeFakeDom } from './support/fake-dom.ts'
import { SQUARE, TALL_NARROW, WIDE_SHORT, placed, px, wordsAt } from './support/fake-room.ts'
import type { Viewport } from './support/fake-room.ts'
import { message } from './support/signing-request.ts'
import { settleAll, signingRig } from './support/signing-rig.ts'

// The code and the camera's picture fit the room the panel has: wide and short, nearly square, or tall and narrow. A fake document has no
// layout, so these read what the view asked for (which side the words go, how large the box is, what is shown) and place it by the stage's
// own rules with a model of how tall the words are (fake-room.ts); the real sheet and real pixels are the end-to-end `visual` piece's.

let body: FakeElement
beforeEach(() => { body = installFakeDom() })
afterEach(() => { removeFakeDom() })

const rig = (viewport: Viewport, pixelRatio = 1) => signingRig(body, { viewport, pixelRatio })

/** The three shapes a panel has, with where the words are expected and the code's expected side (the room, from fitBox's rules and the words model). */
const SHAPES = [
  { name: 'wide and short', viewport: WIDE_SHORT, layout: 'beside', side: 270 },
  { name: 'about square', viewport: SQUARE, layout: 'under', side: 291 },
  { name: 'tall and narrow', viewport: TALL_NARROW, layout: 'under', side: 296 }
] as const

describe('fitBox', () => {
  it('puts the words beside a code in a panel wider than tall, and gives the code the height', () => {
    const fit = fitBox(WIDE_SHORT, CODE, wordsAt(WIDE_SHORT.width - 2 * PAD_X))
    expect(fit).toMatchObject({ layout: 'beside', width: 270, height: 270, room: 270, limit: 'height', short: false })
  })

  it('puts them under a code in a panel that is nearly square or tall, where that gives a larger code', () => {
    expect(fitBox(SQUARE, CODE, wordsAt(SQUARE.width - 2 * PAD_X))).toMatchObject({ layout: 'under', width: 291, limit: 'height', short: false })
    expect(fitBox(TALL_NARROW, CODE, wordsAt(TALL_NARROW.width - 2 * PAD_X))).toMatchObject({ layout: 'under', width: 296, limit: 'width', short: false })
  })

  it('keeps the words beside the code unless under it the code would be clearly larger', () => {
    const words = 200
    const viewport = (height: number): Viewport => ({ width: 800, height })
    const roomW = 800 - 2 * PAD_X
    const beside = roomW - GAP_X - WORDS_MIN
    // Under, the code is the height that is left after the words.
    const heightFor = (under: number): number => under + words + GAP_Y + 2 * PAD_Y
    expect(fitBox(viewport(heightFor(Math.floor(beside * BESIDE_BIAS) - 1)), CODE, words).layout).toBe('beside')
    expect(fitBox(viewport(heightFor(Math.ceil(beside * BESIDE_BIAS) + 2)), CODE, words).layout).toBe('under')
  })

  it('says the room is short under the floor and not at it, and which side of the panel is short', () => {
    const at = (height: number) => fitBox({ width: 764, height }, CODE, wordsAt(740))
    expect(at(CODE.floor + 2 * PAD_Y)).toMatchObject({ room: CODE.floor, short: false, limit: 'height' })
    expect(at(CODE.floor + 2 * PAD_Y - 1)).toMatchObject({ room: CODE.floor - 1, short: true, limit: 'height' })
    const narrow = (width: number) => fitBox({ width, height: 900 }, CODE, wordsAt(width - 2 * PAD_X))
    expect(narrow(CODE.floor + 2 * PAD_X)).toMatchObject({ layout: 'under', room: CODE.floor, short: false })
    expect(narrow(CODE.floor + 2 * PAD_X - 1)).toMatchObject({ layout: 'under', room: CODE.floor - 1, short: true, limit: 'width' })
  })

  it('draws a code under the floor at the room it has, down to the least, and never past the most', () => {
    expect(fitBox({ width: 764, height: 140 }, CODE, 174)).toMatchObject({ layout: 'beside', room: 124, width: 124, height: 124, short: true })
    expect(fitBox({ width: 764, height: 60 }, CODE, 174)).toMatchObject({ width: CODE.min, height: CODE.min, short: true })
    expect(fitBox({ width: 1600, height: 1400 }, CODE, 174)).toMatchObject({ width: CODE.max, height: CODE.max, short: false })
  })

  it('fits the camera\'s picture 4 to 3, and says nothing is short of it', () => {
    for (const { viewport } of SHAPES) {
      const fit = fitBox(viewport, PICTURE, wordsAt(viewport.width - 2 * PAD_X))
      expect(fit.short).toBe(false)
      expect(Math.abs(fit.width / fit.height - 4 / 3)).toBeLessThan(0.01)
      expect(fit.width).toBeLessThanOrEqual(PICTURE.max)
      expect(fit.width).toBeGreaterThanOrEqual(PICTURE.min)
    }
    expect(fitBox(WIDE_SHORT, PICTURE, 174)).toMatchObject({ layout: 'beside', width: 360, height: 270 })
    expect(fitBox({ width: 764, height: 90 }, PICTURE, 174)).toMatchObject({ width: PICTURE.min, short: false })
  })
})

describe('the signing panel in the room it has, step 1', () => {
  for (const { name, viewport, layout, side } of SHAPES) {
    it(`fits the code and the words in a ${name} panel (${String(viewport.width)} by ${String(viewport.height)})`, () => {
      const { root, flow, shown, panel } = rig(viewport)
      flow.request(message())
      const stage = root.one('#work')
      expect(stage.getAttribute('data-layout')).toBe(layout)
      const box = root.one('#qr-box')
      const drawn = { width: px(box.style['width']), height: px(box.style['height']) }
      expect(drawn).toEqual({ width: side, height: side })
      expect(placed(viewport, layout, drawn)).toEqual({ boxInside: true, wordsInside: true })
      const canvas = root.one('#qr')
      expect(canvas.width).toBeGreaterThan(0)
      expect(canvas.width).toBeLessThanOrEqual(side)
      expect(canvas.width).toBeGreaterThanOrEqual(0.92 * side - 1)
      expect(canvas.getAttribute('data-side')).toBe(String(canvas.width))
      expect(shown('#qr')).toBe(true)
      for (const control of ['#signed', '#refused', '[data-density=200]', '#frames']) expect(shown(control)).toBe(true)
      expect(shown('#fit-note')).toBe(false)
      // The words were measured laid out under the box, never beside it.
      expect(panel.measured.length).toBeGreaterThan(0)
      expect(panel.measured.every((measure) => measure.layout === 'under')).toBe(true)
    })
  }

  it('says nothing of the room while the code is as large as a device needs, and says it under that, in the words of the side that is short', () => {
    for (const height of [CODE.floor + 2 * PAD_Y, 300, 400]) {
      const { flow, shown } = rig({ width: 764, height })
      flow.request(message())
      expect(shown('#fit-note'), `height ${String(height)}`).toBe(false)
    }
    const short = rig({ width: 764, height: CODE.floor + 2 * PAD_Y - 1 })
    short.flow.request(message())
    expect(short.shown('#fit-note')).toBe(true)
    expect(short.root.one('#fit-note').textContent).toBe(TOO_SMALL.height)
    expect(short.root.one('#fit-note').textContent).toBe('Make the window taller to show the whole code')
    expect(short.root.one('#fit-note').getAttribute('data-limit')).toBe('height')
    const narrow = rig({ width: CODE.floor + 2 * PAD_X - 1, height: 900 })
    narrow.flow.request(message())
    expect(narrow.root.one('#fit-note').textContent).toBe(TOO_SMALL.width)
    expect(narrow.root.one('#fit-note').getAttribute('data-limit')).toBe('width')
  })

  it('still draws the code in a panel as short as the sheet may make it, at the room it has', () => {
    const { root, flow, shown } = rig({ width: 764, height: 140 })
    flow.request(message())
    expect(shown('#fit-note')).toBe(true)
    expect(shown('#qr')).toBe(true)
    const canvas = root.one('#qr')
    expect(canvas.width).toBeGreaterThan(0)
    expect(canvas.width).toBeLessThanOrEqual(124)
    expect(canvas.width).toBeGreaterThanOrEqual(0.92 * 124 - 1)
    expect(root.one('#qr-box').style['height']).toBe('124px')
  })

  it('keeps the density control working at every size: each size redraws the code inside the same room', () => {
    for (const { viewport } of [...SHAPES, { viewport: { width: 764, height: 140 } }]) {
      const { root, flow, press, intervals } = rig(viewport)
      flow.request(message())
      const room = px(root.one('#qr-box').style['width'])
      const texts = new Set<string>()
      for (const { fragment } of DENSITIES) {
        press(`[data-density=${String(fragment)}]`)
        intervals[0]?.work()
        expect(flow.state().fragment).toBe(fragment)
        expect(root.one(`[data-density=${String(fragment)}]`).getAttribute('aria-pressed')).toBe('true')
        const canvas = root.one('#qr')
        const text = canvas.getAttribute('data-text') ?? ''
        texts.add(text)
        // A code is never under a pixel a module: in a room smaller than that it is drawn larger than the room, and the note says the room is short.
        const modules = qrMatrix(text).size + 2 * QUIET
        expect(canvas.width, `${String(viewport.height)} px high, size ${String(fragment)}`).toBeLessThanOrEqual(Math.max(room, modules))
        expect(canvas.width).toBeGreaterThanOrEqual(0.92 * room - 1)
        expect(px(root.one('#qr-box').style['width'])).toBe(room)
      }
      expect(texts.size).toBe(DENSITIES.length)
    }
  })

  it('draws at the pixel ratio the page has, so the code fills the room in device pixels', () => {
    for (const ratio of [1, 1.25, 2]) {
      const { root, flow } = rig(WIDE_SHORT, ratio)
      flow.request(message())
      const canvas = root.one('#qr')
      expect(canvas.width / ratio).toBeLessThanOrEqual(270)
      expect(canvas.width / ratio).toBeGreaterThanOrEqual(0.92 * 270 - 1)
    }
  })

  it('does nothing about the room before the host asks, and keeps the last size when the panel reports none', () => {
    const { root, flow, panel } = rig(WIDE_SHORT)
    expect(panel.measured).toEqual([])
    expect(root.one('#qr-box').style['width']).toBeUndefined()
    flow.request(message())
    const first = root.one('#qr-box').style['width']
    panel.resize({ width: 0, height: 0 })
    expect(root.one('#qr-box').style['width']).toBe(first)
    expect(root.one('#work').getAttribute('data-layout')).toBe('beside')
  })
})

describe('the signing panel when the words do not fit the room', () => {
  it('leaves the words whole while the page does not scroll, and measures them whole', () => {
    const { root, flow, panel } = rig(WIDE_SHORT)
    flow.request(message())
    expect(root.one('#work').hasAttribute('data-compact')).toBe(false)
    expect(panel.measured.every((measure) => measure.compact === null)).toBe(true)
  })

  it('shortens them a step at a time while the page scrolls: the hint about the device, then the steps that are not the one to do', () => {
    for (const [steps, expected] of [[1, '1'], [2, '2'], [5, '2']] as const) {
      const { root, flow, panel } = rig(WIDE_SHORT)
      panel.crowd(steps)
      flow.request(message())
      expect(root.one('#work').getAttribute('data-compact'), `${String(steps)} steps`).toBe(expected)
      expect(panel.measured.every((measure) => measure.compact === null), 'measured whole').toBe(true)
    }
  })

  it('works the words out again from the whole at every resize, and drops them again when the room is enough', async () => {
    const { root, flow, panel, press } = rig(WIDE_SHORT)
    panel.crowd(1)
    flow.request(message())
    press('#signed')
    await settleAll()
    expect(root.one('#work').getAttribute('data-compact')).toBe('1')
    panel.crowd(0)
    panel.resize(TALL_NARROW)
    expect(root.one('#work').hasAttribute('data-compact')).toBe(false)
    panel.crowd(2)
    panel.resize(WIDE_SHORT)
    expect(root.one('#work').getAttribute('data-compact')).toBe('2')
    expect(panel.measured.every((measure) => measure.compact === null)).toBe(true)
  })

  it('names the hint the first step drops and the steps the second drops, so the page\'s styles can hide them', () => {
    const { root, flow } = rig(WIDE_SHORT)
    flow.request(message())
    expect(root.select('.hint')).toHaveLength(1)
    expect(root.one('.hint').textContent).toContain('My device refused this')
    expect(root.one('#steps').tag).toBe('ol')
  })
})

describe('the signing panel when the panel is resized', () => {
  it('moves the words and redraws the code at the new room, step 1', () => {
    const { root, flow, shown, panel } = rig(WIDE_SHORT)
    flow.request(message())
    const wide = root.one('#qr').width
    expect(root.one('#work').getAttribute('data-layout')).toBe('beside')
    const text = root.one('#qr').getAttribute('data-text')
    panel.resize(TALL_NARROW)
    expect(root.one('#work').getAttribute('data-layout')).toBe('under')
    expect(root.one('#qr-box').style['width']).toBe('296px')
    expect(root.one('#qr').width).not.toBe(wide)
    expect(root.one('#qr').width).toBeLessThanOrEqual(296)
    expect(root.one('#qr').getAttribute('data-text')).toBe(text)
    expect(shown('#fit-note')).toBe(false)
    panel.resize({ width: 764, height: 150 })
    expect(shown('#fit-note')).toBe(true)
    expect(root.one('#qr-box').style['height']).toBe('134px')
    panel.resize(WIDE_SHORT)
    expect(shown('#fit-note')).toBe(false)
    expect(root.one('#qr').width).toBe(wide)
  })

  it('keeps drawing the next frames at the new room, and stops redrawing when the room is the same', () => {
    const { root, flow, intervals, panel } = rig(SQUARE)
    flow.request(message())
    panel.resize({ width: 764, height: 400 })
    for (let at = 0; at < 3; at += 1) {
      intervals[0]?.work()
      expect(root.one('#qr').width).toBeLessThanOrEqual(764 - 2 * PAD_X)
      expect(root.one('#qr').width).toBeLessThanOrEqual(px(root.one('#qr-box').style['width']))
      expect(root.one('#qr').width).toBeGreaterThanOrEqual(0.92 * px(root.one('#qr-box').style['width']) - 1)
    }
    const context = root.one('#qr').getContext()
    const fills = context.fills
    panel.resize({ width: 764, height: 400 })
    expect(context.fills).toBe(fills)
  })

  it('fits the camera\'s picture in every shape, at step 2, with the ring and the buttons in view', async () => {
    for (const { viewport, layout } of SHAPES) {
      const { root, flow, shown, press } = rig(viewport)
      flow.request(message())
      press('#signed')
      await settleAll()
      expect(root.getAttribute('data-step')).toBe('scan')
      const stage = root.one('#work')
      expect(stage.getAttribute('data-layout')).toBe(layout)
      const box = root.one('#camera-box')
      const drawn = { width: px(box.style['width']), height: px(box.style['height']) }
      expect(Math.abs(drawn.width / drawn.height - 4 / 3)).toBeLessThan(0.01)
      expect(placed(viewport, layout, drawn)).toEqual({ boxInside: true, wordsInside: true })
      for (const part of ['#camera-box', '#progress', '#back', '#refused']) expect(shown(part), part).toBe(true)
      expect(shown('#fit-note')).toBe(false)
    }
  })

  it('refits the picture when the panel is resized at step 2, and the code when the person goes back', async () => {
    const { root, flow, press, panel } = rig(WIDE_SHORT)
    flow.request(message())
    press('#signed')
    await settleAll()
    expect(root.one('#camera-box').style['width']).toBe('360px')
    panel.resize(TALL_NARROW)
    expect(root.one('#work').getAttribute('data-layout')).toBe('under')
    expect(px(root.one('#camera-box').style['width'])).toBe(296)
    press('#back')
    expect(root.one('#qr-box').style['width']).toBe('296px')
    expect(root.one('#qr').width).toBeLessThanOrEqual(296)
    expect(root.one('#qr').width).toBeGreaterThanOrEqual(0.92 * 296 - 1)
  })
})

describe('browserRoom', () => {
  function windowOf () {
    const heard: Array<() => void> = []
    const frames: Array<() => void> = []
    const win = {
      document: { documentElement: { clientWidth: 764, clientHeight: 286 }, body: { clientWidth: 749 } },
      devicePixelRatio: 0,
      addEventListener: (type: string, listener: () => void) => { if (type === 'resize') heard.push(listener) },
      requestAnimationFrame: (work: () => void) => frames.push(work)
    }
    return { win, heard, frames }
  }

  it('reads the visible size of the page, its width from the body, which has the scrollbar\'s room taken off, and its pixel ratio, with 1 when the page has none', () => {
    const { win } = windowOf()
    const room = browserRoom(win as never)
    expect(room.viewport()).toEqual({ width: 749, height: 286 })
    expect(room.pixelRatio()).toBe(1)
    win.devicePixelRatio = 1.5
    expect(room.pixelRatio()).toBe(1.5)
    expect(room.heightOf({ getBoundingClientRect: () => ({ height: 123.4 }) } as never)).toBe(123.4)
  })

  it('tells the view once a frame however many resizes came', () => {
    const { win, heard, frames } = windowOf()
    const room = browserRoom(win as never)
    let calls = 0
    room.onResize(() => { calls += 1 })
    expect(heard).toHaveLength(1)
    for (let at = 0; at < 5; at += 1) heard[0]?.()
    expect(frames).toHaveLength(1)
    frames[0]?.()
    expect(calls).toBe(1)
    heard[0]?.()
    expect(frames).toHaveLength(2)
  })
})
