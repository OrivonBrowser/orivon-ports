import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDoor } from '../page/src/door.js'
import { loadShimHost } from './shim-host.mjs'
import { noNet } from './harness.js'

const bytes = (text: string) => new TextEncoder().encode(text)
const text = (chunk: Uint8Array | undefined) => new TextDecoder().decode(chunk)
const tick = () => new Promise((resolve) => setTimeout(resolve, 10))

async function open () {
  const door = createDoor(noNet)
  const server = await door.net.listen({ port: 1, scope: 'local' })
  const accept = server.connections.getReader()
  const page = await door.connect()
  const program = (await accept.read()).value!
  return { door, server, page, program }
}

describe('the door', () => {
  it('refuses every other listen', async () => {
    const door = createDoor(noNet)
    await expect(door.net.listen({ port: 2, scope: 'local' })).rejects.toMatchObject({ code: 'denied' })
    await expect(door.net.listen({ port: 1, scope: 'network' })).rejects.toMatchObject({ code: 'denied' })
    await door.net.listen({ port: 1, scope: 'local' })
    await expect(door.net.listen({ port: 1, scope: 'local' })).rejects.toMatchObject({ platformCode: 'EADDRINUSE' })
  })

  it('passes connect, udpBind and lookup to the net underneath', async () => {
    const seen: string[] = []
    const door = createDoor({
      connect: async () => { seen.push('connect') },
      udpBind: async () => { seen.push('udpBind') },
      lookup: async () => { seen.push('lookup') }
    } as any)
    await door.net.connect({ host: 'a', port: 1 })
    await door.net.udpBind({ port: 0, scope: 'network' })
    await door.net.lookup({ hostname: 'a' })
    expect(seen).toEqual(['connect', 'udpBind', 'lookup'])
  })

  it('carries bytes both ways and each side ends alone', async () => {
    const { page, program } = await open()
    const toProgram = page.writable.getWriter()
    const fromPage = program.readable.getReader()
    void toProgram.write(bytes('hello'))
    void toProgram.close()
    expect(text((await fromPage.read()).value)).toBe('hello')
    expect((await fromPage.read()).done).toBe(true)

    const toPage = program.writable.getWriter()
    void toPage.write(bytes('still open'))
    expect(text((await page.readable.getReader().read()).value)).toBe('still open')
  })

  it('stops a writer whose reader is slow, and holds one chunk', async () => {
    const { page, program } = await open()
    const writer = page.writable.getWriter()
    let done = 0
    const writes = [1, 2, 3].map(async (n) => {
      await writer.write(new Uint8Array([n]))
      done += 1
    })
    await tick()
    expect(done).toBe(0)
    const reader = program.readable.getReader()
    expect((await reader.read()).value).toEqual(new Uint8Array([1]))
    await tick()
    expect(done).toBe(1)
    await reader.read()
    await reader.read()
    await Promise.all(writes)
    expect(done).toBe(3)
  })

  it('delivers what was written when the writer closes its handle', async () => {
    const { page, program } = await open()
    const writer = program.writable.getWriter()
    const write = writer.write(bytes('last words'))
    void program.close()
    const reader = page.readable.getReader()
    expect(text((await reader.read()).value)).toBe('last words')
    await write
    expect((await reader.read()).done).toBe(true)
  })

  it('fails a writer whose reader gave up', async () => {
    const { page, program } = await open()
    const writer = program.writable.getWriter()
    const write = writer.write(bytes('unread'))
    await page.readable.cancel()
    await expect(write).rejects.toMatchObject({ code: 'reset' })
  })

  it('drops a stream that ends in the ordinary way, and one that breaks', async () => {
    const { door, page, program } = await open()
    expect(door.size).toBe(1)
    const up = page.writable.getWriter()
    const down = program.writable.getWriter()
    void up.close()
    expect((await program.readable.getReader().read()).done).toBe(true)
    await tick()
    expect(door.size).toBe(1)
    void down.close()
    expect((await page.readable.getReader().read()).done).toBe(true)
    await tick()
    expect(door.size).toBe(0)

    const other = await door.connect()
    expect(door.size).toBe(1)
    await other.readable.cancel()
    await other.writable.abort()
    await tick()
    expect(door.size).toBe(0)
  })

  it('ends the control line and the listener when it closes', async () => {
    const { door, server, program } = await open()
    const reader = program.readable.getReader()
    door.close()
    expect((await reader.read()).done).toBe(true)
    await expect(door.connect()).rejects.toMatchObject({ code: 'closed' })
    await server.close()
  })
})

describe('the door under the shim\'s sockets', () => {
  let host: any
  beforeAll(async () => { host = await loadShimHost() }, 60_000)
  afterAll(() => {})

  it('is listened on, accepted from, read, written and half closed as a component does', async () => {
    const door = createDoor(noNet)
    const sockets = host.socketInterfaces(door.net)
    const socket = sockets['wasi:sockets/tcp-create-socket'].createTcpSocket('ipv4')
    const address = { tag: 'ipv4', val: { port: 1, address: [127, 0, 0, 1] } }
    socket.startBind(undefined, address)
    socket.finishBind()
    socket.startListen()
    await socket.finishListen()

    const page = await door.connect()
    await socket.subscribe().block()
    const [accepted, input, output] = socket.accept()

    const writer = page.writable.getWriter()
    void writer.write(bytes('ping'))
    void writer.close()
    expect(text(await input.blockingRead(100n))).toBe('ping')
    await expect(input.blockingRead(100n)).rejects.toEqual({ tag: 'closed' })

    const reader = page.readable.getReader()
    const got = reader.read()
    await output.blockingWriteAndFlush(bytes('pong'))
    expect(text((await got).value)).toBe('pong')
    accepted.shutdown('send')
    expect((await reader.read()).done).toBe(true)
  })
})
