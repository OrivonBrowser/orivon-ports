import { describe, expect, it } from 'vitest'
import { createOpener } from '../page/src/open.js'
import { STOPPED_STATUS } from '../page/src/program.js'
import { FAKE_PASSPHRASE } from './fake-program.mjs'
import { harness, readAll, until } from './harness.js'

const signedIn = JSON.stringify({ version: 1, signedIn: true })
const where = { host: 'example.com', port: 443, isolation: 'i' }

describe('the control line', () => {
  it('gives the last state to init and passes status on', async () => {
    const { program, launched, statuses } = harness({ state: signedIn })
    await program.start()
    await until(() => statuses.length > 0)
    expect(launched[0]!.asks).toEqual(['init'])
    expect((launched[0] as any).state).toBe(signedIn)
    expect(program.status.phase).toBe('idle')
    program.stop()
  })

  it('answers http and save, and returns the program\'s codes', async () => {
    const { program, requests, saved, launched, logs } = harness()
    await expect(program.ask('login', { passphrase: 'wrong' })).rejects.toMatchObject({ code: 'bad-passphrase' })
    await program.ask('login', { passphrase: FAKE_PASSPHRASE })
    expect(requests[0]).toMatchObject({ method: 'GET', url: 'https://nymvpn.com/api/public/v1/health' })
    expect((launched[0] as any).health).toMatchObject({ ok: true, status: 200, headers: { date: 'now' } })
    expect((launched[0] as any).health.headers['set-cookie']).toBeUndefined()
    expect(JSON.parse(saved[0]!).signedIn).toBe(true)
    // A status and a method are logged, never the address: it names the account.
    expect(logs).toContain('Nym answered 200 to a GET')
    expect(logs.join(' ')).not.toContain('nymvpn.com')
    program.stop()
  })

  for (const [name, url] of [
    ['another host', 'https://example.com/'],
    ['plain http', 'http://nymvpn.com/'],
    ['another port', 'https://nymvpn.com:8443/'],
    ['a name that only ends as Nym\'s', 'https://evilnymvpn.com/']
  ]) {
    it(`refuses http to ${name} without sending it`, async () => {
      const { program, requests, launched } = harness({ fake: { healthUrl: url } })
      await expect(program.ask('login', { passphrase: FAKE_PASSPHRASE })).rejects.toMatchObject({ code: 'failed' })
      expect(requests).toEqual([])
      expect((launched[0] as any).health).toMatchObject({ ok: false })
      program.stop()
    })
  }

  it('says offline when no answer comes', async () => {
    const { program } = harness({ request: async () => { throw new Error('ECONNREFUSED') } })
    await expect(program.ask('login', { passphrase: FAKE_PASSPHRASE })).rejects.toMatchObject({ code: 'offline' })
    program.stop()
  })

  it('follows a redirect on the same host only', async () => {
    const same = harness({
      request: async ({ url }) => url.endsWith('health')
        ? { status: 308, headers: { location: '/api/moved' }, body: '' }
        : { status: 200, headers: {}, body: 'ok' }
    })
    await same.program.ask('login', { passphrase: FAKE_PASSPHRASE })
    expect(same.requests.map((r) => r.url)).toEqual(['https://nymvpn.com/api/public/v1/health', 'https://nymvpn.com/api/moved'])
    same.program.stop()

    const away = harness({ request: async () => ({ status: 302, headers: { location: 'https://validator.nymtech.net/' }, body: '' }) })
    await expect(away.program.ask('login', { passphrase: FAKE_PASSPHRASE })).rejects.toMatchObject({ code: 'failed' })
    expect(away.requests).toHaveLength(1)
    away.program.stop()
  })

  it('refuses an answer past 8 MB', async () => {
    const { program } = harness({ request: async () => ({ status: 200, headers: {}, body: 'x'.repeat(8 * 1024 * 1024 + 1) }) })
    await expect(program.ask('login', { passphrase: FAKE_PASSPHRASE })).rejects.toMatchObject({ code: 'failed' })
    program.stop()
  })
})

describe('the program ending', () => {
  it('starts it again with the last saved state', async () => {
    const { program, launched, loads } = harness()
    await program.ask('login', { passphrase: FAKE_PASSPHRASE })
    launched[0]!.crash()
    await until(() => launched.length === 2 && launched[1]!.asks.includes('init'))
    await until(() => (launched[1] as any).state !== undefined)
    expect(JSON.parse((launched[1] as any).state).signedIn).toBe(true)
    expect(loads()).toBe(1)
    program.stop()
  })

  it('gives up after three times in a minute, and a person may try again later', async () => {
    let time = 1000
    const { program, launched, statuses } = harness({ now: () => time })
    await program.start()
    for (let n = 1; n <= 3; n++) {
      launched[n - 1]!.crash()
      await until(() => launched.length === n + 1 && launched[n]!.asks.includes('init'))
    }
    launched[3]!.crash()
    await until(() => statuses.at(-1) === STOPPED_STATUS)
    await expect(program.ask('refresh')).rejects.toThrow(/keeps ending/)
    expect(launched).toHaveLength(4)
    time += 61_000
    await program.ask('refresh')
    expect(launched).toHaveLength(5)
    program.stop()
  })

  it('fails what was asked of the one that ended', async () => {
    const { program, launched } = harness({ request: async () => await new Promise(() => {}) })
    const login = program.ask('login', { passphrase: FAKE_PASSPHRASE })
    await until(() => launched[0]?.asks.includes('login') === true)
    launched[0]!.crash()
    await expect(login).rejects.toMatchObject({ code: 'failed' })
    program.stop()
  })
})

describe('the tunnel opener', () => {
  it('carries a stream both ways, half-close included', async () => {
    const { program, launched } = harness({ state: signedIn })
    const open = createOpener(program)
    const stream = await open(where)
    expect(launched[0]!.streams[0]).toEqual({ kind: 'stream', ...where })
    const writer = stream.writable.getWriter()
    void writer.write(new TextEncoder().encode('echo me'))
    void writer.close()
    expect(await readAll(stream.readable)).toBe('echo me')
    program.stop()
  })

  for (const [name, options, host, code] of [
    ['signed out', {}, 'example.com', 'unavailable'],
    ['no subscription', { state: signedIn, fake: { subscribed: false } }, 'example.com', 'unavailable'],
    ['a name that does not exist', { state: signedIn }, 'missing.invalid', 'notFound'],
    ['a refused destination', { state: signedIn }, 'refused.invalid', 'reset']
  ] as const) {
    it(`throws ${code} for ${name}`, async () => {
      const { program } = harness(options)
      await expect(createOpener(program)({ ...where, host })).rejects.toMatchObject({ code })
      program.stop()
    })
  }

  it('maps the program\'s other codes to unreachable, and keeps a timeout', async () => {
    const failing = (code: string) => createOpener({ openStream: async () => { throw Object.assign(new Error('w'), { code }) } } as any)
    await expect(failing('failed')(where)).rejects.toMatchObject({ code: 'unreachable' })
    await expect(failing('timeout')(where)).rejects.toMatchObject({ code: 'timeout' })
  })
})
