// `orivon.net`'s shape over Node's sockets, for running the program outside Orivon.

import dgram from 'node:dgram'
import dns from 'node:dns/promises'
import net from 'node:net'
import tls from 'node:tls'

/** A Node socket as `{ readable, writable, ... }`, half-close kept. */
export function handleOf (socket) {
  socket.on('error', () => {})
  return {
    localAddress: socket.localAddress,
    localPort: socket.localPort,
    remoteAddress: socket.remoteAddress,
    remotePort: socket.remotePort,
    readable: new ReadableStream({
      start (controller) {
        socket.on('data', (chunk) => {
          controller.enqueue(new Uint8Array(chunk))
          if (controller.desiredSize <= 0) socket.pause()
        })
        socket.on('end', () => { controller.close() })
        socket.on('error', (error) => { controller.error(Object.assign(error, { code: 'reset' })) })
      },
      pull () { socket.resume() },
      cancel () { socket.destroy() }
    }, { highWaterMark: 4 }),
    writable: new WritableStream({
      write: (chunk) => new Promise((resolve, reject) => {
        socket.write(chunk, (error) => { error ? reject(Object.assign(error, { code: 'reset' })) : resolve() })
      }),
      close: () => new Promise((resolve) => { socket.end(() => resolve()) }),
      abort: () => { socket.destroy() }
    }),
    setNoDelay: async (on) => { socket.setNoDelay(on) },
    setKeepAlive: async (on) => { socket.setKeepAlive(on) },
    close: async () => { socket.destroy() }
  }
}

function dial (create, event, signal) {
  return new Promise((resolve, reject) => {
    const socket = create()
    const abort = () => { socket.destroy(new Error('aborted')) }
    signal?.addEventListener('abort', abort, { once: true })
    socket.once('error', (error) => { reject(Object.assign(error, { code: 'unreachable', platformCode: error.code })) })
    socket.once(event, () => {
      signal?.removeEventListener('abort', abort)
      resolve(handleOf(socket))
    })
  })
}

export const nodeNet = {
  connect: ({ host, port, signal }) => dial(() => net.connect({ host, port, allowHalfOpen: true }), 'connect', signal),
  connectSecure: ({ host, port, signal }) => dial(() => tls.connect({ host, port, servername: host }), 'secureConnect', signal),
  async listen ({ port }) {
    let controller
    const connections = new ReadableStream({ start (c) { controller = c } })
    const server = net.createServer({ allowHalfOpen: true }, (socket) => { controller.enqueue(handleOf(socket)) })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
    return {
      localAddress: '127.0.0.1',
      localPort: server.address().port,
      connections,
      close: async () => { server.close() }
    }
  },
  async udpBind ({ port }) {
    const socket = dgram.createSocket({ type: 'udp4', recvBufferSize: 4 * 1024 * 1024 })
    await new Promise((resolve) => { socket.bind(port, '0.0.0.0', resolve) })
    return {
      localAddress: '0.0.0.0',
      localPort: socket.address().port,
      readable: new ReadableStream({
        start (c) { socket.on('message', (data, from) => { c.enqueue({ data: new Uint8Array(data), address: from.address, port: from.port, family: 'IPv4' }) }) }
      }),
      writable: new WritableStream({
        write: (datagram) => new Promise((resolve) => { socket.send(datagram.data, datagram.port, datagram.address, () => resolve()) })
      }),
      close: async () => { socket.close() }
    }
  },
  lookup: async ({ hostname }) => (await dns.lookup(hostname, { all: true, family: 4 })).map(({ address }) => ({ address, family: 'IPv4' }))
}
