// HTTPS as one request per connection, over `connectSecure`. An integration's page has no `fetch` that leaves its own origin,
// so what the program asks goes out over the integration's sockets, where the grant names the hosts and TLS is checked.

import { failure } from './pipe.js'

const HEAD_LIMIT = 64 * 1024
const CRLF2 = [13, 10, 13, 10]
const DROPPED = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding'])

function requestBytes ({ method, url, headers, body }) {
  if (!/^[A-Z]{1,16}$/.test(method)) throw failure('invalid', 'not a method')
  const payload = body === null || body === undefined ? undefined : new TextEncoder().encode(body)
  const lines = [`${method} ${url.pathname}${url.search} HTTP/1.1`, `Host: ${url.host}`, 'Connection: close', 'Accept-Encoding: identity']
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (DROPPED.has(name.toLowerCase())) continue
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name) || /[\r\n\0]/.test(String(value))) throw failure('invalid', 'not a header')
    lines.push(`${name}: ${value}`)
  }
  if (payload !== undefined) lines.push(`Content-Length: ${payload.length}`)
  else if (method === 'POST' || method === 'PUT' || method === 'PATCH') lines.push('Content-Length: 0')
  const head = new TextEncoder().encode(`${lines.join('\r\n')}\r\n\r\n`)
  if (payload === undefined) return head
  const out = new Uint8Array(head.length + payload.length)
  out.set(head)
  out.set(payload, head.length)
  return out
}

/** Bytes off the socket, taken as much or as little as the answer's framing needs. */
function createSource (reader) {
  let buffer = new Uint8Array(0)

  const more = async () => {
    const { done, value } = await reader.read()
    if (done) return false
    const next = new Uint8Array(buffer.length + value.length)
    next.set(buffer)
    next.set(value, buffer.length)
    buffer = next
    return true
  }

  const take = (count) => {
    const out = buffer.slice(0, count)
    buffer = buffer.subarray(count)
    return out
  }

  return {
    async until (marker, limit) {
      let from = 0
      for (;;) {
        for (; from + marker.length <= buffer.length; from++) {
          if (marker.every((byte, i) => buffer[from + i] === byte)) return take(from + marker.length)
        }
        if (buffer.length > limit) throw failure('limit', 'the answer is too large')
        if (!await more()) throw failure('reset', 'the server closed the connection early')
      }
    },

    /** Appends exactly `count` bytes to `into`, piece by piece. */
    async exactly (count, into) {
      let left = count
      while (left > 0) {
        if (buffer.length === 0 && !await more()) throw failure('reset', 'the server closed the connection early')
        const piece = take(Math.min(left, buffer.length))
        left -= piece.length
        into.add(piece)
      }
    },

    async toEnd (into) {
      for (;;) {
        if (buffer.length > 0) into.add(take(buffer.length))
        if (!await more()) return
      }
    }
  }
}

function createBody (limit) {
  const pieces = []
  let length = 0
  return {
    add (piece) {
      length += piece.length
      if (length > limit) throw failure('limit', 'the answer is too large')
      pieces.push(piece)
    },
    text () {
      const out = new Uint8Array(length)
      let at = 0
      for (const piece of pieces) {
        out.set(piece, at)
        at += piece.length
      }
      return new TextDecoder().decode(out)
    }
  }
}

function parseHead (text) {
  const [first, ...rest] = text.split('\r\n')
  const status = /^HTTP\/1\.[01] (\d{3})/.exec(first)
  if (status === null) throw failure('reset', 'not an HTTP answer')
  const headers = {}
  for (const line of rest) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const name = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()
    headers[name] = name in headers ? `${headers[name]}, ${value}` : value
  }
  return { status: Number(status[1]), headers }
}

async function readAnswer (source, method, maxBytes) {
  let head
  do {
    head = parseHead(new TextDecoder().decode(await source.until(CRLF2, HEAD_LIMIT)))
  } while (head.status >= 100 && head.status < 200)
  const body = createBody(maxBytes)
  const { status, headers } = head
  if (method === 'HEAD' || status === 204 || status === 304) return { status, headers, body: '' }
  if (/\bchunked\b/i.test(headers['transfer-encoding'] ?? '')) {
    for (;;) {
      const size = Number.parseInt(new TextDecoder().decode(await source.until([13, 10], HEAD_LIMIT)), 16)
      if (!Number.isInteger(size) || size < 0) throw failure('reset', 'a broken chunk')
      if (size === 0) break
      await source.exactly(size, body)
      await source.until([13, 10], 2)
    }
  } else if (headers['content-length'] !== undefined) {
    const length = Number(headers['content-length'])
    if (!Number.isInteger(length) || length < 0) throw failure('reset', 'a broken length')
    if (length > maxBytes) throw failure('limit', 'the answer is too large')
    await source.exactly(length, body)
  } else {
    await source.toEnd(body)
  }
  return { status, headers, body: body.text() }
}

/** `connectSecure({ host, port, signal })` is `orivon.net`'s. */
export function createHttps (connectSecure) {
  return async ({ method, url, headers, body, signal, maxBytes }) => {
    const target = new URL(url)
    const bytes = requestBytes({ method, url: target, headers, body })
    const socket = await connectSecure({ host: target.hostname, port: Number(target.port || 443), signal })
    const reader = socket.readable.getReader()
    const abandon = () => {
      void reader.cancel().catch(() => {})
      void socket.close().catch(() => {})
    }
    signal?.addEventListener('abort', abandon, { once: true })
    try {
      signal?.throwIfAborted()
      const writer = socket.writable.getWriter()
      await writer.write(bytes)
      writer.releaseLock()
      const answer = await readAnswer(createSource(reader), method, maxBytes)
      signal?.throwIfAborted()
      return answer
    } finally {
      signal?.removeEventListener('abort', abandon)
      abandon()
    }
  }
}
