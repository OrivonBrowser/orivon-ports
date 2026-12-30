// The hidden page's side of the channel to the settings page. A question is `{ to: 'host', id, ask }`, its answer
// `{ to: 'gui', id, ok, ... }`, and what changes is sent as `{ to: 'gui', event: 'view', view }`.

export const CHANNEL = 'nymvpn'

const COUNTRY = /^[A-Z]{2}$/

const country = (value) => typeof value === 'string' && COUNTRY.test(value) ? value : null

const FIELDS = {
  login: (message) => ({ passphrase: typeof message.passphrase === 'string' ? message.passphrase : '', made: message.made === true }),
  redeem: (message) => ({ code: typeof message.code === 'string' ? message.code : '' }),
  words: () => ({}),
  logout: () => ({}),
  refresh: () => ({}),
  countries: () => ({}),
  connect: (message) => ({ entry: country(message.entry), exit: country(message.exit), fresh: message.fresh === true }),
  disconnect: () => ({})
}

export function createService ({ program, channel, vault }) {
  const view = () => ({ status: program.status, persistent: vault.persistent })

  const publish = () => { channel.postMessage({ to: 'gui', event: 'view', view: view() }) }

  async function handle (message) {
    if (message.ask === 'view') {
      await program.start()
      return { view: view() }
    }
    if (!Object.hasOwn(FIELDS, message.ask)) throw Object.assign(new Error('unknown question'), { code: 'failed' })
    return await program.ask(message.ask, FIELDS[message.ask](message))
  }

  channel.addEventListener('message', async ({ data }) => {
    if (data === null || typeof data !== 'object' || data.to !== 'host' || typeof data.ask !== 'string') return
    let reply
    try {
      reply = { ...await handle(data), ok: true }
    } catch (error) {
      reply = { ok: false, code: String(error?.code ?? 'failed'), words: String(error?.message ?? '') }
    }
    channel.postMessage({ ...reply, to: 'gui', id: data.id })
  })

  return { publish }
}
