// The door the program listens on, in memory: the one `listen` the program may make is answered here and every other call
// (`connect`, `udpBind`, `lookup`) goes to the net underneath. A connection is two pipes (pipe.js), so back pressure works both ways.

import { createPipe, failure } from './pipe.js'

export const DOOR_PORT = 1

const MAX_WAITING = 256
const LOOPBACK = '127.0.0.1'

function socketOf (incoming, outgoing, remotePort) {
  return {
    readable: incoming.readable,
    writable: outgoing.writable,
    localAddress: LOOPBACK,
    localPort: DOOR_PORT,
    remoteAddress: LOOPBACK,
    remotePort,
    setNoDelay: async () => {},
    setKeepAlive: async () => {},
    close: async () => {
      incoming.fail(failure('reset', 'the connection was closed'))
      outgoing.end()
    }
  }
}

export function createDoor (upstream) {
  let server
  let closed = false
  let count = 0
  const listening = Promise.withResolvers()
  listening.promise.catch(() => {})
  const live = new Set()

  function createServer () {
    const waiting = []
    let wanted
    let controller
    const give = () => {
      if (wanted !== undefined && waiting.length > 0) {
        wanted = undefined
        controller.enqueue(waiting.shift())
      }
    }
    const connections = new ReadableStream({
      start (c) { controller = c },
      pull (c) {
        wanted = c
        give()
      },
      cancel () { server.dispose() }
    }, { highWaterMark: 0 })
    return {
      localAddress: LOOPBACK,
      localPort: DOOR_PORT,
      connections,
      offer (socket) {
        if (waiting.length >= MAX_WAITING) throw failure('limit', 'too many connections wait for the program')
        waiting.push(socket)
        give()
      },
      dispose () {
        for (const socket of waiting.splice(0)) void socket.close()
        try { controller.close() } catch {}
        server = undefined
      },
      close: async () => { server?.dispose() }
    }
  }

  return {
    /** The streams that are still open. */
    get size () { return live.size },

    net: {
      async listen ({ port, scope }) {
        if (port !== DOOR_PORT || scope === 'network') throw failure('denied', 'the program listens on the door only')
        if (closed) throw failure('closed', 'the door is closed')
        if (server !== undefined) throw Object.assign(failure('invalid', 'the door is already open'), { platformCode: 'EADDRINUSE' })
        server = createServer()
        listening.resolve()
        return server
      },
      connect: (opts) => upstream.connect(opts),
      udpBind: (opts) => upstream.udpBind(opts),
      lookup: (opts) => upstream.lookup(opts)
    },

    /** The page's end of a new connection, once the program listens. */
    async connect () {
      await listening.promise
      if (closed || server === undefined) throw failure('closed', 'the program is not listening')
      const toProgram = createPipe()
      const toPage = createPipe()
      count += 1
      server.offer(socketOf(toProgram, toPage, 40_000 + (count % 20_000)))
      const entry = { toProgram, toPage }
      live.add(entry)
      void Promise.all([toProgram.done, toPage.done]).then(() => { live.delete(entry) })
      return {
        readable: toPage.readable,
        writable: toProgram.writable,
        close () {
          live.delete(entry)
          toPage.fail(failure('reset', 'the connection was closed'))
          toProgram.end()
        }
      }
    },

    /** Ends every connection and the listener: a program that reads its control line sees it end. */
    close () {
      if (closed) return
      closed = true
      listening.reject(failure('closed', 'the door is closed'))
      server?.dispose()
      for (const { toProgram, toPage } of live) {
        toProgram.end()
        toPage.fail(failure('reset', 'the door closed'))
      }
      live.clear()
    }
  }
}
