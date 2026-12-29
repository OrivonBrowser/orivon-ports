import { describe, expect, it } from 'vitest'
import { createHttps } from '../page/src/http1.js'

/** A socket that answers with `pieces`, and records what was sent. */
function socketOf (pieces: string[], sent: string[], asked: unknown[] = []) {
  return async (opts: unknown) => {
    asked.push(opts)
    return {
      readable: new ReadableStream<Uint8Array>({
        start (controller) {
          for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece))
          controller.close()
        }
      }),
      writable: new WritableStream<Uint8Array>({ write (chunk) { sent.push(new TextDecoder().decode(chunk)) } }),
      close: async () => {}
    }
  }
}

const ask = (connect: ReturnType<typeof socketOf>, extra: Record<string, unknown> = {}) =>
  createHttps(connect)({ method: 'GET', url: 'https://nymvpn.com/api/x?y=1', headers: {}, body: null, maxBytes: 1000, ...extra } as any)

describe('HTTPS over connectSecure', () => {
  it('sends one request and reads a length-framed answer', async () => {
    const sent: string[] = []
    const asked: unknown[] = []
    const answer = await ask(socketOf(['HTTP/1.1 201 Created\r\nDate: now\r\nContent-Le', 'ngth: 5\r\n\r\nhel', 'lo'], sent, asked), {
      method: 'POST',
      body: '{"a":1}',
      headers: { authorization: 'Bearer t', host: 'other', connection: 'keep-alive' }
    })
    expect(answer).toEqual({ status: 201, headers: { date: 'now', 'content-length': '5' }, body: 'hello' })
    expect(asked[0]).toMatchObject({ host: 'nymvpn.com', port: 443 })
    expect(sent.join('')).toBe('POST /api/x?y=1 HTTP/1.1\r\nHost: nymvpn.com\r\nConnection: close\r\nAccept-Encoding: identity\r\nauthorization: Bearer t\r\nContent-Length: 7\r\n\r\n{"a":1}')
  })

  it('reads chunks, and an answer that ends with the connection', async () => {
    const chunked = await ask(socketOf(['HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r', '\nde\r\n0\r\n\r\n'], []))
    expect(chunked.body).toBe('abcde')
    const open = await ask(socketOf(['HTTP/1.1 100 Continue\r\n\r\nHTTP/1.0 200 OK\r\n\r\nall of', ' it'], []))
    expect(open.body).toBe('all of it')
  })

  it('refuses an answer past the limit, cut short, or not HTTP', async () => {
    await expect(ask(socketOf(['HTTP/1.1 200 OK\r\nContent-Length: 5000\r\n\r\n'], []))).rejects.toMatchObject({ code: 'limit' })
    await expect(ask(socketOf(['HTTP/1.1 200 OK\r\n\r\n', 'x'.repeat(1001)], []))).rejects.toMatchObject({ code: 'limit' })
    await expect(ask(socketOf(['HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nabc'], []))).rejects.toMatchObject({ code: 'reset' })
    await expect(ask(socketOf(['SSH-2.0\r\n\r\n'], []))).rejects.toMatchObject({ code: 'reset' })
  })

  it('refuses a header or method that would break the request', async () => {
    await expect(ask(socketOf([], []), { headers: { a: 'b\r\nEvil: 1' } })).rejects.toMatchObject({ code: 'invalid' })
    await expect(ask(socketOf([], []), { method: 'GET / HTTP/1.1' })).rejects.toMatchObject({ code: 'invalid' })
  })
})
