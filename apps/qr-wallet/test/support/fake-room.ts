// The room the signing panel is given, in a test: a visible size that can be changed, a pixel ratio, and a height for the words that the
// real layout would measure. A fake document has no layout, so the words' height is a model (a column of text takes more height the
// narrower it is) and is handed out only when the view has laid the words out under the box, as the real measure needs.
import { GAP_X, GAP_Y, PAD_X, PAD_Y, WORDS_MIN } from '../../site/room.js'
import type { FakeElement } from './fake-dom.ts'

export interface Viewport {
  width: number
  height: number
}

/** About what the words and buttons of a step take at a width: 210 px at 446, 255 at 296, 174 at 740. */
export const wordsAt = (width: number): number => Math.round(120 + 40_000 / Math.max(width, 1))

/** The panel sizes the tests run at: the sheet's panel at the least a window gives it, nearly square, and tall and narrow. */
export const WIDE_SHORT: Viewport = Object.freeze({ width: 764, height: 286 })
export const SQUARE: Viewport = Object.freeze({ width: 520, height: 520 })
export const TALL_NARROW: Viewport = Object.freeze({ width: 320, height: 700 })

export function fakeRoom (first: Viewport = WIDE_SHORT, pixelRatio = 1) {
  let viewport = { ...first }
  const listeners: Array<() => void> = []
  const measured: Array<{ layout: string | null, compact: string | null, width: number }> = []
  let crowd = 0
  const stage = (): FakeElement | null => (globalThis as unknown as { document: { getElementById: (id: string) => FakeElement | null } }).document.getElementById('work')
  const room = {
    viewport: () => ({ ...viewport }),
    pixelRatio: () => pixelRatio,
    heightOf: (node: FakeElement) => {
      measured.push({ layout: node.parent?.getAttribute('data-layout') ?? null, compact: node.parent?.getAttribute('data-compact') ?? null, width: viewport.width - 2 * PAD_X })
      return wordsAt(viewport.width - 2 * PAD_X)
    },
    /** The page scrolls until the words have been shortened `crowd` steps. */
    overflows: () => Number(stage()?.getAttribute('data-compact') ?? 0) < crowd,
    onResize: (work: () => void) => { listeners.push(work) }
  }
  return {
    room,
    measured,
    /** How many steps the words must be shortened before the page stops scrolling. */
    crowd (steps: number): void { crowd = steps },
    /** The panel is resized: the page hears it. */
    resize (next: Viewport): void {
      viewport = { ...next }
      for (const work of listeners) work()
    }
  }
}

/** A box's pixels from the style the view gave it. */
export const px = (value: string | undefined): number => Number.parseFloat(value ?? 'NaN')

/**
 * Where the stage's own rules put a box of `box` pixels and the words, in a panel of `viewport`: whether the box lies wholly inside the
 * panel and whether the words and buttons do too (the words' height being the model's).
 */
export function placed (viewport: Viewport, layout: string | null, box: { width: number, height: number }): { boxInside: boolean, wordsInside: boolean } {
  const roomW = viewport.width - 2 * PAD_X
  const roomH = viewport.height - 2 * PAD_Y
  if (layout === 'beside') {
    const column = roomW - GAP_X - box.width
    return { boxInside: box.height <= roomH && column >= WORDS_MIN, wordsInside: wordsAt(column) <= roomH }
  }
  return { boxInside: box.width <= roomW && box.height <= roomH, wordsInside: box.height + GAP_Y + wordsAt(roomW) <= roomH }
}
