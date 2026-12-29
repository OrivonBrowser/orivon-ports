// The wall clock the program reads. The WASI host's own counts from when the page loaded, on a counter that stands still while
// the computer sleeps, so after a sleep it dates tickets in the past.

const WALL = 'wasi:clocks/wall-clock'

/** `imports` with the wall clock read from the computer at each call. */
export function systemClock (imports, now = Date.now) {
  const read = () => {
    const ms = now()
    return { seconds: BigInt(Math.floor(ms / 1000)), nanoseconds: Math.round((ms % 1000) * 1e6) }
  }
  return { ...imports, [WALL]: { ...imports[WALL], now: read } }
}
