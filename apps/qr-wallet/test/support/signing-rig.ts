// The signing panel mounted in the fake document over a fake camera, a fake room and an interval the test turns by hand: what the panel's
// tests drive. `body` is the fake document's body (installFakeDom).
import { createSigningFlow } from '../../site/panel-model.js'
import { mountSigning } from '../../site/panel-view.js'
import { createScanner } from '../../site/scanner.js'
import { FakeElement } from './fake-dom.ts'
import { fakeRoom, SQUARE } from './fake-room.ts'
import type { Viewport } from './fake-room.ts'

/** A camera's stream with one track that counts its stops. */
export function stream () {
  const tracks = [{ stopped: 0, stop () { this.stopped += 1 } }]
  return { tracks, getTracks: () => tracks }
}

/** A camera that opens when told to, so a test sees the step before the answer. */
export function camera () {
  const requests: unknown[] = []
  const opened: Array<ReturnType<typeof stream>> = []
  const gates: Array<(value: unknown) => void> = []
  let hold = false
  const mediaDevices = {
    getUserMedia: async (request: unknown) => {
      requests.push(request)
      if (hold) await new Promise((resolve) => gates.push(resolve))
      const next = stream()
      opened.push(next)
      return next
    }
  }
  return { requests, opened, mediaDevices, holdOpen: () => { hold = true }, release: () => { gates.splice(0).forEach((open) => open(undefined)) } }
}

export const settleAll = async (): Promise<void> => { for (let at = 0; at < 12; at += 1) await Promise.resolve() }

export function signingRig (body: FakeElement, options: { pixelRatio?: number, devices?: unknown, viewport?: Viewport } = {}) {
  const root = new FakeElement('main')
  body.append(root)
  const sent = { scanned: [] as Array<[string, string[]]>, rejected: [] as string[], splits: [] as string[], notes: [] as string[] }
  const link = {
    scanned: (id: string, parts: string[]) => sent.scanned.push([id, parts]),
    rejected: (id: string) => sent.rejected.push(id),
    split: (id: string) => sent.splits.push(id),
    note: (reason: string, detail: string) => sent.notes.push(`${reason}|${detail}`),
    bye: () => {}
  }
  const flow = createSigningFlow({ link })
  const cam = camera()
  const scanner = createScanner({
    onText: (text: string) => { flow.scanned(text) },
    onStatus: (status: 'starting' | 'on' | 'problem', problem?: { kind: string, text: string, detail: string }) => { flow.cameraChanged(status, problem) },
    mediaDevices: (options.devices ?? cam.mediaDevices) as never,
    read: (async () => []) as never,
    scan: { setTimer: () => 0, clearTimer: () => {} }
  })
  const intervals: Array<{ work: () => void, ms: number }> = []
  const stopped: unknown[] = []
  const panel = fakeRoom(options.viewport ?? SQUARE, options.pixelRatio ?? 1)
  mountSigning({ root: root as never, flow, scanner, room: panel.room as never, every: (work: () => void, ms: number) => { intervals.push({ work, ms }); return intervals.length }, stopEvery: (timer: unknown) => { stopped.push(timer) } })
  const shown = (selector: string): boolean => root.one(selector).visible
  const press = (selector: string): void => { root.one(selector).click() }
  const step = (): string | null => root.getAttribute('data-step')
  return { root, flow, scanner, cam, sent, intervals, stopped, shown, press, step, panel }
}

