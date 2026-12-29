// A one-way byte pipe held in memory that keeps at most one chunk: a write settles when the reader has taken it, so a slow
// reader stops the writer and nothing piles up.

export function failure (code, words = code) {
  return Object.assign(new Error(words), { code })
}

export function createPipe () {
  let held
  let wanted
  let ended = false
  let broken
  let writableControl
  let readableControl
  const done = Promise.withResolvers()

  const deliver = () => {
    if (wanted === undefined) return
    if (held !== undefined) {
      const { chunk, taken } = held
      held = undefined
      const controller = wanted
      wanted = undefined
      controller.enqueue(chunk)
      taken.resolve()
    } else if (ended) {
      const controller = wanted
      wanted = undefined
      controller.close()
      done.resolve()
    }
  }

  const fail = (error) => {
    if (broken !== undefined) return
    broken = error
    held?.taken.reject(error)
    held = undefined
    wanted = undefined
    try { readableControl.error(error) } catch {}
    try { writableControl.error(error) } catch {}
    done.resolve()
  }

  const readable = new ReadableStream({
    start (controller) { readableControl = controller },
    pull (controller) {
      wanted = controller
      deliver()
    },
    cancel () { fail(failure('reset', 'the other side stopped reading')) }
  }, { highWaterMark: 0 })

  const writable = new WritableStream({
    start (controller) { writableControl = controller },
    write (chunk) {
      if (broken !== undefined) return Promise.reject(broken)
      if (ended) return Promise.reject(failure('closed'))
      if (chunk.byteLength === 0) return
      return new Promise((resolve, reject) => {
        held = { chunk, taken: { resolve, reject } }
        deliver()
      })
    },
    close () {
      ended = true
      deliver()
    },
    abort () { fail(failure('reset', 'the writer gave up')) }
  })

  return {
    readable,
    writable,
    /** Settles once the pipe is over: its reader has seen the end, or it broke. */
    done: done.promise,
    /** Ends the pipe from outside, whoever holds the writer: what is held is still delivered. */
    end () {
      ended = true
      deliver()
    },
    fail
  }
}
