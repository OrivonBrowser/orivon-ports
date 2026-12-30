import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CAMERA_REQUEST, CAMERA_WORDS, cameraProblem, createScanLoop, SCAN_MS, stopStream } from '../site/camera.js'
import { createScanner } from '../site/scanner.js'
import { installFakeDom, removeFakeDom } from './support/fake-dom.ts'

// The camera without a page: the words for each way it fails, the request it makes, the scan loop's rate and its stops, and the scanner
// over a fake `mediaDevices`. The real camera, and a real frame read by the QR reader, are the browser's end-to-end tests'.

const problem = (name: string): ReturnType<typeof cameraProblem> => cameraProblem({ name })

describe('why a camera did not start', () => {
  it('says each kind in words for the person, and keeps the browser\'s name of the error for the problem report', () => {
    expect(problem('NotAllowedError')).toEqual({ kind: 'denied', text: CAMERA_WORDS.denied, detail: 'NotAllowedError' })
    expect(problem('PermissionDeniedError').kind).toBe('denied')
    expect(problem('SecurityError').kind).toBe('denied')
    expect(problem('NotFoundError').kind).toBe('missing')
    expect(problem('OverconstrainedError').kind).toBe('missing')
    expect(problem('NotReadableError').kind).toBe('busy')
    expect(problem('AbortError').kind).toBe('busy')
    expect(problem('TypeError')).toMatchObject({ kind: 'failed', text: 'The camera could not start.' })
    expect(cameraProblem(undefined)).toMatchObject({ kind: 'failed', detail: 'Error' })
    expect(cameraProblem({ name: 'x'.repeat(500) }).detail).toHaveLength(60)
    expect(cameraProblem({ name: 'toString' }).kind).toBe('failed')
  })

  it('tells a person whose camera switch is off where to turn it on', () => {
    expect(CAMERA_WORDS.denied).toBe('Orivon did not let this Account use the camera: allow it in Integrations, QR Wallet, What it may do.')
  })

  it('asks for video only, with no audio and no screen', () => {
    expect(Object.keys(CAMERA_REQUEST)).toEqual(['video'])
    expect(CAMERA_REQUEST.video).toMatchObject({ width: { ideal: 1920 }, height: { ideal: 1080 } })
  })

  it('stops every track of a stream, and takes a missing stream as nothing', () => {
    const stopped: string[] = []
    const track = (id: string) => ({ stop: () => stopped.push(id) })
    stopStream({ getTracks: () => [track('a'), track('b')] })
    stopStream(null)
    stopStream({})
    expect(stopped).toEqual(['a', 'b'])
  })
})

/** A loop over a clock and timers the test turns by hand: `flush` lets the read in progress finish and says how long the loop waits, `fire` ends that wait. */
function loopRig (options: { read?: (frame: unknown) => Promise<string[]>, grab?: () => unknown, texts?: string[] } = {}) {
  let clock = 1000
  const timers = new Map<number, { work: () => void, ms: number }>()
  let next = 1
  const texts: string[] = []
  const failures: unknown[] = []
  const reads: unknown[] = []
  const rig = {
    cost: 0,
    loop: createScanLoop({
      grab: options.grab ?? (() => ({ frame: reads.length })),
      read: options.read ?? (async (frame) => { reads.push(frame); clock += rig.cost; return options.texts ?? [] }),
      onText: (text) => texts.push(text),
      onFailure: (error) => failures.push(error),
      now: () => clock,
      setTimer: (work, ms) => { const id = next++; timers.set(id, { work, ms }); return id },
      clearTimer: (id) => { timers.delete(id as number) }
    }),
    timers,
    texts,
    failures,
    reads,
    async flush (): Promise<number | undefined> {
      for (let at = 0; at < 8; at += 1) await Promise.resolve()
      return [...timers.values()][0]?.ms
    },
    fire (): void {
      const [id, timer] = [...timers.entries()][0] ?? []
      if (id === undefined || timer === undefined) throw new Error('no timer is waiting')
      timers.delete(id)
      timer.work()
    }
  }
  return rig
}

describe('the scan loop', () => {
  it('reads a frame at once and then one every interval, counting a slow read against the wait', async () => {
    const rig = loopRig()
    rig.loop.start()
    expect(rig.loop.running).toBe(true)
    expect(await rig.flush()).toBe(SCAN_MS)
    rig.cost = 30
    rig.fire()
    expect(await rig.flush()).toBe(SCAN_MS - 30)
    rig.cost = 250
    rig.fire()
    expect(await rig.flush()).toBe(0)
    expect(rig.reads).toHaveLength(3)
    rig.loop.stop()
  })

  it('hands every text read to the page, in the order read', async () => {
    const rig = loopRig({ texts: ['ONE', 'TWO'] })
    rig.loop.start()
    await rig.flush()
    expect(rig.texts).toEqual(['ONE', 'TWO'])
    rig.loop.stop()
  })

  it('never reads two frames at once: the next waits for the read in progress', async () => {
    let release: (() => void) | undefined
    let concurrent = 0
    let most = 0
    const rig = loopRig({
      read: () => new Promise<string[]>((resolve) => {
        concurrent += 1
        most = Math.max(most, concurrent)
        release = () => { concurrent -= 1; resolve([]) }
      })
    })
    rig.loop.start()
    expect(await rig.flush()).toBeUndefined()
    release?.()
    expect(await rig.flush()).toBe(SCAN_MS)
    rig.fire()
    await rig.flush()
    expect(most).toBe(1)
    rig.loop.stop()
  })

  it('reads nothing while the camera has no frame yet', async () => {
    const rig = loopRig({ grab: () => null })
    rig.loop.start()
    expect(await rig.flush()).toBe(SCAN_MS)
    expect(rig.reads).toEqual([])
    rig.loop.stop()
  })

  it('stops at once: a read that finishes after stop() hands nothing over and sets no timer', async () => {
    let finish: ((texts: string[]) => void) | undefined
    const rig = loopRig({ read: () => new Promise<string[]>((resolve) => { finish = resolve }) })
    rig.loop.start()
    await rig.flush()
    rig.loop.stop()
    expect(rig.loop.running).toBe(false)
    finish?.(['LATE'])
    expect(await rig.flush()).toBeUndefined()
    expect(rig.texts).toEqual([])
  })

  it('stops between reads by clearing the timer', async () => {
    const rig = loopRig()
    rig.loop.start()
    await rig.flush()
    expect(rig.timers.size).toBe(1)
    rig.loop.stop()
    expect(rig.timers.size).toBe(0)
  })

  it('starts again after a stop with one loop only: the old read finishing does not make a second one', async () => {
    const finishes: Array<(texts: string[]) => void> = []
    const rig = loopRig({ read: () => new Promise<string[]>((resolve) => { finishes.push(resolve) }) })
    rig.loop.start()
    await rig.flush()
    rig.loop.stop()
    rig.loop.start()
    await rig.flush()
    expect(finishes).toHaveLength(2)
    finishes[0]?.(['OLD'])
    finishes[1]?.(['NEW'])
    expect(await rig.flush()).toBe(SCAN_MS)
    expect(rig.texts).toEqual(['NEW'])
    expect(rig.timers.size).toBe(1)
    rig.loop.stop()
  })

  it('ignores a second start while it runs', async () => {
    const rig = loopRig()
    rig.loop.start()
    rig.loop.start()
    await rig.flush()
    expect(rig.reads).toHaveLength(1)
    rig.loop.stop()
  })

  it('keeps going through a read that fails, and calls the reader broken only after three in a row', async () => {
    let calls = 0
    const rig = loopRig({ read: async () => { calls += 1; if (calls === 2 || calls > 3) throw new Error('reader down'); return [] } })
    rig.loop.start()
    for (let at = 0; at < 3; at += 1) {
      await rig.flush()
      rig.fire()
    }
    expect(rig.failures).toEqual([])
    await rig.flush()
    rig.fire()
    await rig.flush()
    rig.fire()
    await rig.flush()
    expect(rig.failures).toHaveLength(1)
    expect(rig.loop.running).toBe(false)
    expect(rig.timers.size).toBe(0)
  })
})

describe('the scanner over a fake camera', () => {
  beforeEach(() => { installFakeDom() })
  afterEach(() => { removeFakeDom() })

  function stream () {
    const tracks = [{ stopped: 0, stop () { this.stopped += 1 } }]
    return { tracks, getTracks: () => tracks }
  }
  function scannerRig (getUserMedia?: (request: unknown) => Promise<unknown>, read: (image: unknown) => Promise<string[]> = async () => []) {
    const statuses: string[] = []
    const texts: string[] = []
    const requests: unknown[] = []
    const timers: Array<() => void> = []
    const scanner = createScanner({
      onText: (text: string) => texts.push(text),
      onStatus: (status: string, details?: { kind: string }) => statuses.push(details === undefined ? status : `${status}:${details.kind}`),
      ...(getUserMedia === undefined ? {} : { mediaDevices: { getUserMedia: (request: unknown) => { requests.push(request); return getUserMedia(request) } } as never }),
      read: read as never,
      scan: { setTimer: (work: () => void) => { timers.push(work); return timers.length }, clearTimer: () => {} }
    })
    const camera = scanner.video as unknown as { videoWidth: number, videoHeight: number, readyState: number }
    camera.videoWidth = 1920
    camera.videoHeight = 1080
    camera.readyState = 4
    return { scanner, statuses, texts, requests, timers }
  }

  it('asks for the camera on start, never before, and says starting then on', async () => {
    const opened = stream()
    const { scanner, statuses, requests } = scannerRig(async () => opened)
    expect(requests).toEqual([])
    expect(scanner.active).toBe(false)
    const started = scanner.start()
    expect(scanner.active).toBe(true)
    await started
    expect(requests).toEqual([CAMERA_REQUEST])
    expect(statuses).toEqual(['starting', 'on'])
    expect((scanner.video as unknown as { srcObject: unknown }).srcObject).toBe(opened)
    expect((scanner.video as unknown as { played: number }).played).toBe(1)
    expect(scanner.video.getAttribute('aria-label')).toBe('Your camera')
  })

  it('stops the tracks and empties the video on stop', async () => {
    const opened = stream()
    const { scanner } = scannerRig(async () => opened)
    await scanner.start()
    scanner.stop()
    expect(opened.tracks[0]?.stopped).toBe(1)
    expect((scanner.video as unknown as { srcObject: unknown }).srcObject).toBeNull()
    expect(scanner.active).toBe(false)
  })

  it('does not ask twice while it is starting or on', async () => {
    const opened = stream()
    const { scanner, requests } = scannerRig(async () => opened)
    await Promise.all([scanner.start(), scanner.start()])
    await scanner.start()
    expect(requests).toHaveLength(1)
  })

  it('stops a camera that opens after the step ended, and says nothing of it', async () => {
    const opened = stream()
    let open: ((value: unknown) => void) | undefined
    const { scanner, statuses } = scannerRig(() => new Promise((resolve) => { open = resolve }))
    const started = scanner.start()
    scanner.stop()
    open?.(opened)
    await started
    expect(opened.tracks[0]?.stopped).toBe(1)
    expect(statuses).toEqual(['starting'])
    expect(scanner.active).toBe(false)
  })

  it('starts again after a stop, with its own request', async () => {
    const first = stream()
    const second = stream()
    const queue = [first, second]
    const { scanner, requests, statuses } = scannerRig(async () => queue.shift())
    await scanner.start()
    scanner.stop()
    await scanner.start()
    expect(requests).toHaveLength(2)
    expect(statuses).toEqual(['starting', 'on', 'starting', 'on'])
    expect((scanner.video as unknown as { srcObject: unknown }).srcObject).toBe(second)
  })

  it('says a problem with its kind when the browser refuses the camera, and may be asked again', async () => {
    let calls = 0
    const { scanner, statuses } = scannerRig(async () => {
      calls += 1
      if (calls === 1) throw Object.assign(new Error('refused'), { name: 'NotAllowedError' })
      return stream()
    })
    await scanner.start()
    expect(statuses).toEqual(['starting', 'problem:denied'])
    expect(scanner.active).toBe(false)
    await scanner.start()
    expect(statuses.slice(2)).toEqual(['starting', 'on'])
  })

  it('says no camera when the page has no camera API at all', async () => {
    const { scanner, statuses } = scannerRig()
    await scanner.start()
    expect(statuses).toEqual(['starting', 'problem:missing'])
  })

  it('says the reader could not start, and lets go of the camera, when frames cannot be read', async () => {
    const opened = stream()
    const { scanner, statuses, timers } = scannerRig(async () => opened, async () => { throw new Error('wasm') })
    await scanner.start()
    for (let at = 0; at < 3; at += 1) {
      for (let wait = 0; wait < 10; wait += 1) await Promise.resolve()
      timers.shift()?.()
    }
    for (let wait = 0; wait < 10; wait += 1) await Promise.resolve()
    expect(statuses).toContain('problem:reader')
    expect(opened.tracks[0]?.stopped).toBe(1)
    expect(scanner.active).toBe(false)
  })

  it('hands the codes it reads in a frame to the page, from a frame of the camera\'s own size', async () => {
    const opened = stream()
    const frames: Array<{ width: number, height: number }> = []
    const { scanner, texts } = scannerRig(async () => opened, async (image) => { frames.push(image as { width: number, height: number }); return ['UR:ETH-SIGNATURE/1-3/LPADAA'] })
    await scanner.start()
    for (let wait = 0; wait < 10; wait += 1) await Promise.resolve()
    expect(texts).toEqual(['UR:ETH-SIGNATURE/1-3/LPADAA'])
    // A 1920 by 1080 camera is read at 1280 wide, as the loop bounds the work of one frame.
    expect(frames[0]).toMatchObject({ width: 1280, height: 720 })
    scanner.stop()
  })
})
