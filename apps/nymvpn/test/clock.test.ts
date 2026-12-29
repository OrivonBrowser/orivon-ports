import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { systemClock } from '../page/src/clock.js'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('the program\'s wall clock', () => {
  it('is the computer\'s, read at each call, so it has moved after a sleep', () => {
    let at = 1_700_000_000_123
    const resolution = () => 7
    const imports = systemClock({ 'wasi:clocks/wall-clock': { now: () => 0, resolution }, other: { kept: true } }, () => at)
    const clock = imports['wasi:clocks/wall-clock']
    expect(clock.now()).toEqual({ seconds: 1_700_000_000n, nanoseconds: 123_000_000 })
    at += 8 * 3600_000 + 1
    expect(clock.now()).toEqual({ seconds: 1_700_028_800n, nanoseconds: 124_000_000 })
    expect(clock.resolution).toBe(resolution)
    expect(imports.other).toEqual({ kept: true })
  })

  it('reads Date.now by default', () => {
    const before = BigInt(Math.floor(Date.now() / 1000))
    const { seconds } = systemClock({})['wasi:clocks/wall-clock'].now()
    expect(seconds >= before && seconds <= before + 2n).toBe(true)
  })

  it('is what the hidden page and the Node launcher give the program', () => {
    for (const path of ['../page/src/host.js', './node-launch.mjs']) expect(read(path)).toMatch(/systemClock\((?:host\.)?componentImports\(/)
  })
})
