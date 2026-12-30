// A stand-in for `nymvpnd` that speaks PROTOCOL.md over any `orivon.net`-shaped `listen`: the page's door in the tests, and
// real TCP when run as a command (it prints `listening <address>`, as the native program does).

import { createLineReader, encodeLine } from '../page/src/lines.js'

const list = (letter) => Array.from({ length: 24 }, (_, at) => `${letter}${String.fromCharCode(97 + at)}`).join(' ')
/** The words of an account the person has. */
export const FAKE_PASSPHRASE = list('mine')
export const FAKE_ID = 'n1fakeaccountfakeaccountfakeaccountfake'
export const FAKE_CODE = 'FAKE-CODE'
/** The words of an account that was made for them. */
export const FAKE_WORDS = list('new')
const HEALTH = 'https://nymvpn.com/api/public/v1/health'

const COUNTRIES = [
  { code: 'CH', entry: 12, exit: 9 },
  { code: 'DE', entry: 3, exit: 0 },
  { code: 'NL', entry: 0, exit: 5 }
]

/**
 * `options.dial(host, port)` carries a stream to somewhere; without it a stream echoes.
 *
 * @param {any} net
 * @param {any} [options]
 * @returns {any}
 */
export function fakeProgram (net, options = {}) {
  const { passphrases = [FAKE_PASSPHRASE, FAKE_WORDS], port = 1, healthUrl = HEALTH, removed = true, dial, redeemFails, planLate = false, wordless = false, loginFails } = options
  let { subscribed = true, made = false } = options
  const fake = { asks: [], streams: [], logins: 0, codes: [] }
  let finish
  fake.exited = new Promise((resolve) => { finish = resolve })
  fake.crash = () => { finish(1) }

  let signedIn = false
  let words = wordless ? null : made ? FAKE_WORDS : FAKE_PASSPHRASE
  let connected = null
  let control
  let nextId = 1
  const answers = new Map()

  const send = (message) => control?.writer.write(encodeLine(message)).catch(() => {})

  const question = (ask, fields) => new Promise((resolve) => {
    const id = nextId++
    answers.set(id, resolve)
    void send({ ...fields, ask, id })
  })

  fake.planOn = () => { subscribed = true }

  const phase = () => !signedIn ? 'signed-out' : !subscribed ? 'no-subscription' : connected === null ? 'idle' : 'connected'

  const status = () => send({
    event: 'status',
    phase: phase(),
    account: signedIn ? { id: FAKE_ID, made } : null,
    subscription: signedIn && subscribed ? { active: true, until: '2027-01-22T00:00:00Z', kind: 'freepass' } : null,
    usage: signedIn ? { usedGB: 1, limitGB: 2000, resetsOn: null } : null,
    tickets: null,
    entry: connected === null ? null : { country: connected.entry ?? 'CH', id: 'e', address: '192.0.2.1' },
    exit: connected === null ? null : { country: connected.exit ?? 'NL', id: 'x', address: '192.0.2.2' },
    traffic: connected === null ? null : { down: 1_500_000, up: 20_000 },
    problem: null
  })

  const keep = () => question('save', { state: signedIn ? JSON.stringify({ version: 1, signedIn }) : '' })

  const HANDLERS = {
    async init ({ state }) {
      fake.state = state
      try {
        signedIn = JSON.parse(state).signedIn === true
      } catch {
        signedIn = false
      }
      return { signedIn }
    },
    async login (message) {
      fake.logins += 1
      if (loginFails !== undefined) throw { code: loginFails, words: `fake ${loginFails}` }
      if (!passphrases.includes(message.passphrase)) throw { code: 'bad-passphrase', words: 'not a passphrase' }
      const health = await question('http', { method: 'GET', url: healthUrl, headers: { accept: 'application/json' }, body: null, timeoutMs: 5000 })
      fake.health = health
      if (!health.ok) throw { code: health.code, words: health.words }
      signedIn = true
      words = message.passphrase
      made = message.made === true
      await keep()
      return {}
    },
    async redeem ({ code }) {
      fake.codes.push(code)
      if (redeemFails !== undefined) throw { code: redeemFails, words: `fake ${redeemFails}` }
      if (code !== FAKE_CODE) throw { code: 'bad-code', words: 'not a code' }
      const fresh = !signedIn
      if (fresh) {
        made = true
        words = FAKE_WORDS
      }
      signedIn = true
      // The plan of a code may come on only at a later reading.
      subscribed = !planLate
      await keep()
      return fresh ? { made: true } : {}
    },
    async words () { return { words: signedIn ? words : null } },
    async logout () {
      signedIn = false
      connected = null
      await keep()
      return { removed }
    },
    async refresh () { return {} },
    async countries () { return { countries: COUNTRIES } },
    async connect ({ entry, exit }) {
      if (!signedIn) throw { code: 'signed-out', words: 'signed out' }
      connected = { entry, exit }
      return {}
    },
    async disconnect () {
      connected = null
      return {}
    }
  }

  async function serveControl (connection, lines) {
    control?.close()
    control = { writer: connection.writable.getWriter(), close: () => { void connection.close() } }
    const mine = control
    await send({ event: 'log', level: 'info', text: 'fake program ready' })
    for (;;) {
      const line = await lines.line(1 << 25).catch(() => null)
      if (line === null) break
      const message = JSON.parse(line)
      if (message.ask === undefined) {
        answers.get(message.id)?.(message)
        answers.delete(message.id)
        continue
      }
      fake.asks.push(message.ask)
      void (async () => {
        try {
          const fields = await HANDLERS[message.ask](message)
          await send({ ...fields, ok: true, id: message.id })
        } catch (error) {
          await send({ ok: false, code: error.code ?? 'failed', words: error.words ?? String(error), id: message.id })
        }
        await status()
      })()
    }
    if (control === mine) finish(0)
  }

  async function serveStream (connection, lines, first) {
    fake.streams.push(first)
    const writer = connection.writable.getWriter()
    const refuse = async (code) => {
      await writer.write(encodeLine({ ok: false, code, words: `fake ${code}` }))
      await writer.close()
    }
    if (!signedIn) return await refuse('signed-out')
    if (!subscribed) return await refuse('no-subscription')
    if (first.host === 'missing.invalid') return await refuse('notFound')
    if (first.host === 'refused.invalid') return await refuse('reset')
    let target
    if (dial !== undefined) {
      try {
        target = await dial(first.host, first.port)
      } catch {
        return await refuse('reset')
      }
    }
    await writer.write(encodeLine({ ok: true }))
    writer.releaseLock()
    if (target === undefined) return void lines.rest().pipeTo(connection.writable).catch(() => {})
    void lines.rest().pipeTo(target.writable).catch(() => {})
    void target.readable.pipeTo(connection.writable).catch(() => {})
  }

  async function serve (connection) {
    const lines = createLineReader(connection.readable)
    const first = JSON.parse(await lines.line(4096))
    if (first.kind === 'control') await serveControl(connection, lines)
    else await serveStream(connection, lines, first)
  }

  void (async () => {
    const server = await net.listen({ port, scope: 'local' })
    fake.address = `${server.localAddress}:${server.localPort}`
    options.onListening?.(fake.address)
    const connections = server.connections.getReader()
    for (;;) {
      const { done, value } = await connections.read()
      if (done) break
      serve(value).catch(() => {})
    }
    finish(0)
  })()

  return fake
}

if (import.meta.main) {
  const { nodeNet } = await import('./node-net.mjs')
  const [, port = '0'] = (process.env.NYMVPND_LISTEN ?? '127.0.0.1:0').split(':')
  const fake = fakeProgram(nodeNet, {
    port: Number(port),
    dial: (host, port) => nodeNet.connect({ host, port }),
    onListening: (address) => { console.log(`listening ${address}`) }
  })
  process.exit(await fake.exited)
}
