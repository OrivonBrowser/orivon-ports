// Runs the program and speaks PROTOCOL.md to it: the control line, its questions (`http`, `save`), the streams through the
// tunnel, and starting it again when it ends. It takes everything from outside, so it has no `window` in it.

import { createLineReader, encodeLine } from './lines.js'
import { failure } from './pipe.js'

const ALLOWED_HOSTS = new Set([
  'nymvpn.com',
  'edge1.streaming-gateway.com',
  'nymvpn-frontdoor.global.ssl.fastly.net',
  'validator.nymtech.net',
  'mainnet-node-status-api.nymtech.cc'
])
const BODY_LIMIT = 8 * 1024 * 1024
const CONTROL_LINE_LIMIT = 32 * 1024 * 1024
const ANSWER_LINE_LIMIT = 4096
const RESTARTS = 3
const RESTART_WINDOW_MS = 60_000
const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 120_000
const STREAM_WAIT_MS = 65_000
const REDIRECTS = 3
const KEPT_HEADERS = ['date', 'retry-after', 'content-type']

const LOG_LEVELS = new Set(['error', 'warn', 'info', 'debug'])

export const STOPPED_STATUS = {
  phase: 'failed',
  problem: { code: 'stopped', words: 'The NymVPN program keeps ending.' }
}

function allowedUrl (text) {
  let url
  try {
    url = new URL(text)
  } catch {
    return undefined
  }
  const plain = url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === ''
  return plain && ALLOWED_HOSTS.has(url.hostname) ? url : undefined
}

/** `request` is the one HTTPS call underneath; this holds it to the five hosts, redirects included. */
async function answerHttp (request, question) {
  let url = allowedUrl(question.url)
  if (url === undefined) throw failure('failed', 'this address is not one of Nym\'s')
  const asked = Number(question.timeoutMs)
  const timeoutMs = asked > 0 ? Math.min(asked, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS
  const signal = AbortSignal.timeout(timeoutMs)
  let method = String(question.method ?? 'GET')
  let body = question.body ?? null
  for (let hop = 0; ; hop++) {
    let response
    try {
      response = await request({ method, url: url.href, headers: question.headers ?? {}, body, signal, maxBytes: BODY_LIMIT })
    } catch (error) {
      if (error?.code === 'limit') throw failure('failed', 'the answer is too large')
      throw failure('offline', 'no answer came')
    }
    const location = response.headers.location
    if (hop < REDIRECTS && location !== undefined && [301, 302, 303, 307, 308].includes(response.status)) {
      const next = allowedUrl(new URL(location, url).href)
      if (next === undefined) throw failure('failed', 'redirected away from Nym')
      // A request that carries a token goes to the host it was made for, and no other.
      if (next.hostname !== url.hostname) throw failure('failed', 'redirected to another host')
      url = next
      if (response.status === 303) {
        method = 'GET'
        body = null
      }
      continue
    }
    if (new TextEncoder().encode(response.body).length > BODY_LIMIT) throw failure('failed', 'the answer is too large')
    const headers = {}
    for (const name of KEPT_HEADERS) {
      if (response.headers[name] !== undefined) headers[name] = response.headers[name]
    }
    return { status: response.status, headers, body: response.body }
  }
}

/**
 * @param {{
 *   launch: () => Promise<{ connect: () => Promise<any>, exited: Promise<unknown>, kill: () => void }>,
 *   request: (request: any) => Promise<any>,
 *   load: () => Promise<string | null>,
 *   save: (text: string) => Promise<unknown>,
 *   onStatus?: (status: any) => void,
 *   onLog?: (level: string, text: string) => void,
 *   now?: () => number
 * }} options
 */
export function createProgram ({ launch, request, load, save, onStatus = () => {}, onLog = () => {}, now = Date.now }) {
  let session
  let status = null
  let state
  let stopped = false
  let saving = Promise.resolve()
  const restarts = []

  const setStatus = (next) => {
    status = next
    onStatus(next)
  }

  function recentRestarts () {
    while (restarts.length > 0 && now() - restarts[0] >= RESTART_WINDOW_MS) restarts.shift()
    return restarts.length
  }

  function ended (which, why) {
    if (session !== which) return
    session = undefined
    which.over = true
    for (const { reject } of which.pending.values()) reject(failure('failed', 'the NymVPN program ended'))
    which.pending.clear()
    which.program?.kill()
    if (stopped) return
    onLog('warn', `the program ended${why === undefined ? '' : `: ${why}`}`)
    if (recentRestarts() >= RESTARTS) {
      setStatus(STOPPED_STATUS)
      return
    }
    restarts.push(now())
    start().ready.catch(() => {})
  }

  function start () {
    if (session !== undefined) return session
    if (stopped) throw failure('failed', 'NymVPN is stopped')
    const which = { pending: new Map(), nextId: 1, over: false }
    session = which
    which.ready = open(which).catch((error) => {
      ended(which, error?.message)
      throw error
    })
    which.ready.catch(() => {})
    return which
  }

  async function open (which) {
    if (state === undefined) state = await load()
    which.program = await launch()
    if (which.over) {
      which.program.kill()
      throw failure('failed', 'the NymVPN program ended')
    }
    void Promise.resolve(which.program.exited).then(
      (code) => { ended(which, `exit ${String(code)}`) },
      (error) => { ended(which, String(error?.message ?? error)) }
    )
    const connection = await which.program.connect()
    which.writer = connection.writable.getWriter()
    which.writer.closed.catch(() => {})
    void readControl(which, createLineReader(connection.readable))
    await send(which, { kind: 'control' })
    return await question(which, 'init', { state })
  }

  async function send (which, message) {
    await which.writer.write(encodeLine(message))
  }

  function question (which, ask, fields) {
    if (which.over) return Promise.reject(failure('failed', 'the NymVPN program ended'))
    const id = which.nextId++
    return new Promise((resolve, reject) => {
      which.pending.set(id, { resolve, reject })
      send(which, { ...fields, ask, id }).catch(reject)
    })
  }

  async function readControl (which, lines) {
    try {
      for (;;) {
        const line = await lines.line(CONTROL_LINE_LIMIT)
        if (line === null) break
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        receive(which, message)
      }
      ended(which, 'the control line closed')
    } catch (error) {
      ended(which, String(error?.message ?? error))
    }
  }

  function receive (which, message) {
    if (message === null || typeof message !== 'object') return
    if (message.event === 'status') {
      const { event, ...rest } = message
      setStatus(rest)
    } else if (message.event === 'log') {
      onLog(LOG_LEVELS.has(message.level) ? message.level : 'info', String(message.text))
    } else if (typeof message.ask === 'string') {
      void answer(which, message)
    } else if (typeof message.ok === 'boolean') {
      const waiting = which.pending.get(message.id)
      if (waiting === undefined) return
      which.pending.delete(message.id)
      const { id, ok, ...rest } = message
      if (ok) waiting.resolve(rest)
      else waiting.reject(failure(String(rest.code ?? 'failed'), String(rest.words ?? '')))
    }
  }

  async function answer (which, message) {
    const { ask, id } = message
    let reply
    try {
      if (ask === 'http') {
        reply = { ok: true, ...await answerHttp(request, message) }
        // The status and the method, never the address: it names the account.
        const method = /^[A-Z]{3,7}$/.test(message.method) ? message.method : 'request'
        onLog('info', `Nym answered ${reply.status} to a ${method}`)
      } else if (ask === 'save') {
        if (typeof message.state !== 'string') throw failure('failed', 'save takes text')
        state = message.state
        // One write at a time, in the order asked.
        const write = saving.then(() => save(message.state))
        saving = write.catch(() => {})
        await write
        reply = { ok: true }
      } else {
        throw failure('failed', 'unknown question')
      }
    } catch (error) {
      reply = { ok: false, code: error?.code ?? 'failed', words: String(error?.message ?? error) }
    }
    if (!which.over) await send(which, { ...reply, id }).catch(() => {})
  }

  /** A person's question: a program that gave up may be started again once the window has passed. */
  async function running () {
    if (status === STOPPED_STATUS && recentRestarts() >= RESTARTS) throw failure('failed', STOPPED_STATUS.problem.words)
    const which = start()
    await which.ready
    return which
  }

  return {
    get status () { return status },

    async start () {
      await running()
    },

    async ask (name, fields = {}) {
      return await question(await running(), name, fields)
    },

    /** A connection through the tunnel, as `{ readable, writable, close }`. */
    async openStream ({ host, port, isolation }) {
      const which = await running()
      const connection = await which.program.connect()
      const lines = createLineReader(connection.readable)
      const writer = connection.writable.getWriter()
      let timer
      try {
        await writer.write(encodeLine({ kind: 'stream', host, port, isolation }))
        const slow = new Promise((resolve, reject) => {
          timer = setTimeout(() => { reject(failure('timeout', 'NymVPN did not answer in time')) }, STREAM_WAIT_MS)
        })
        const line = await Promise.race([lines.line(ANSWER_LINE_LIMIT), slow])
        if (line === null) throw failure('failed', 'the NymVPN program ended')
        const reply = JSON.parse(line)
        if (reply.ok !== true) throw failure(String(reply.code ?? 'failed'), String(reply.words ?? ''))
      } catch (error) {
        connection.close()
        throw error
      } finally {
        clearTimeout(timer)
      }
      writer.releaseLock()
      return {
        readable: lines.rest(() => connection.close()),
        writable: connection.writable,
        close: () => connection.close()
      }
    },

    stop () {
      stopped = true
      const which = session
      if (which !== undefined) {
        ended(which)
        which.writer?.close().catch(() => {})
      }
    }
  }
}
