// Lines of UTF-8 ended by "\n" off a byte stream, and what follows them as a stream of its own.

import { failure } from './pipe.js'

export function createLineReader (readable) {
  const reader = readable.getReader()
  const decoder = new TextDecoder()
  let pending = []
  let length = 0

  const join = () => {
    const out = new Uint8Array(length)
    let at = 0
    for (const chunk of pending) {
      out.set(chunk, at)
      at += chunk.length
    }
    return out
  }

  return {
    /** The next line without its "\n", or null at the end. Rejects 'limit' past `max` bytes. */
    async line (max) {
      let scanned = 0
      let before = 0
      for (;;) {
        for (; scanned < pending.length; scanned++) {
          const at = pending[scanned].indexOf(10)
          if (at < 0) {
            before += pending[scanned].length
            continue
          }
          const end = before + at
          if (end > max) throw failure('limit', 'a line is too long')
          const all = join()
          const rest = all.subarray(end + 1)
          pending = rest.length > 0 ? [rest] : []
          length = rest.length
          return decoder.decode(all.subarray(0, end))
        }
        if (length > max) throw failure('limit', 'a line is too long')
        const { done, value } = await reader.read()
        if (done) return null
        pending.push(value)
        length += value.length
      }
    },

    /** Everything after the lines read so far. */
    rest (onCancel = () => {}) {
      return new ReadableStream({
        async pull (controller) {
          if (pending.length > 0) {
            controller.enqueue(pending.shift())
            return
          }
          const { done, value } = await reader.read()
          if (done) controller.close()
          else controller.enqueue(value)
        },
        async cancel (reason) {
          await reader.cancel(reason).catch(() => {})
          onCancel()
        }
      }, { highWaterMark: 0 })
    },

    cancel: () => reader.cancel().catch(() => {})
  }
}

export function encodeLine (value) {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`)
}
