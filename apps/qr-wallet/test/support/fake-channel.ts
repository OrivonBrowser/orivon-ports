// Two ends of a BroadcastChannel: what one posts the other hears, cloned as the real one clones it and a moment later, never at once.
// The sender does not hear itself.

export interface FakeChannel {
  postMessage: (data: unknown) => void
  onmessage: ((event: { data: unknown }) => void) | null
  close: () => void
  /** Every message this end posted, as posted. */
  readonly sent: unknown[]
}

export function channelPair (): [FakeChannel, FakeChannel] {
  const make = (): FakeChannel & { peer?: FakeChannel } => ({
    onmessage: null,
    sent: [],
    postMessage (data: unknown) {
      this.sent.push(data)
      const copy = structuredClone(data)
      queueMicrotask(() => { this.peer?.onmessage?.({ data: copy }) })
    },
    close () { this.onmessage = null }
  })
  const a = make()
  const b = make()
  a.peer = b
  b.peer = a
  return [a, b]
}

/** Lets every message in flight, and whatever it sets off, arrive. */
export const settle = async (): Promise<void> => { await new Promise<void>((resolve) => { setTimeout(resolve, 0) }) }
