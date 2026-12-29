// The settings page. It holds nothing secret: the passphrase is read from its box, sent once, and the box is emptied.

import config from '../../referral.json' with { type: 'json' }
import { bindCodes } from './codes.js'
import { countryName, countryOptions, screenOf, shortAccount, tidyPassphrase, timeLeftWords, trafficWords, usageWords, workingTitle, workingWords } from './gui-view.js'
import { createKept } from './kept.js'
import { bindPlan } from './plan.js'
import { bindReferral, freeCodeOf, referralCode } from './referral.js'
import { CHANNEL } from './service.js'
import { bindWords } from './words.js'

const VIEW_WAIT_MS = 8_000
const SLOW_WAIT_MS = 130_000
const RETELL_MS = 10_000

const SECTIONS = ['loading', 'silent', 'signed-out', 'no-subscription', 'working', 'ready', 'connected', 'failed']

const PROBLEMS = {
  'bad-passphrase': 'Those words are not a NymVPN passphrase. Check them and try again.',
  'unknown-account': 'Nym has no account for this passphrase.',
  'inactive-account': 'This account is not active.',
  'device-limit': 'This account already has its full number of devices. Remove one on nym.com, then try again.',
  offline: 'Nym could not be reached. Check your connection and try again.'
}

const STILL_LISTED = 'This device may still be listed on your NymVPN account; you can remove it on nym.com.'

const sentence = (words) => words === '' ? words : words[0].toUpperCase() + words.slice(1)

export function createGui ({ document, channel, clipboard, storage, names, code = referralCode(config), freeCode = freeCodeOf(config), now = Date.now, after = setTimeout }) {
  const el = (id) => document.getElementById(id)
  const waiting = new Map()
  let asked = 0
  let view
  let screen
  let heading
  let countries
  let asking = false
  let confirming = false
  // True once the person picks a country here: until then the boxes follow the tunnel that is up.
  let picked = false
  let retelling = false

  function ask (name, fields = {}, waitMs = SLOW_WAIT_MS) {
    const id = `${now()}-${asked += 1}`
    return new Promise((resolve) => {
      waiting.set(id, resolve)
      if (waitMs !== Infinity) {
        after(() => {
          if (waiting.delete(id)) resolve({ ok: false, code: 'silent', words: 'NymVPN did not answer.' })
        }, waitMs)
      }
      channel.postMessage({ ...fields, to: 'host', id, ask: name })
    })
  }

  const say = (text) => { el('message').textContent = text }
  const problem = (reply) => { el('problem').textContent = reply.ok ? '' : PROBLEMS[reply.code] ?? (reply.words || 'Something went wrong.') }

  const kept = createKept(storage)
  const codes = bindCodes({
    el,
    kept,
    freeCode,
    redeem: (value) => ask('redeem', { code: value }),
    after: async (taken) => {
      await refreshView()
      if (taken && screen === 'no-subscription') plan.codeTaken()
    }
  })
  const plan = bindPlan({
    document,
    el,
    code,
    now,
    after,
    changed: () => { show() },
    refresh: async () => {
      await ask('refresh')
      await refreshView()
    }
  })
  const words = bindWords({ document, el, kept, clipboard, say, read: () => ask('words'), changed: () => { show() } })

  function fill (select, options) {
    const chosen = select.value
    select.replaceChildren(...options.map(({ value, label }) => {
      const option = document.createElement('option')
      option.value = value
      option.textContent = label
      return option
    }))
    select.value = options.some((option) => option.value === chosen) ? chosen : ''
  }

  function followLive () {
    if (picked || screen !== 'connected') return
    for (const id of ['entry', 'exit']) {
      const country = view.status[id]?.country
      if (typeof country === 'string') el(id).value = country
    }
  }

  async function loadCountries () {
    if (asking || countries !== undefined) return
    asking = true
    const reply = await ask('countries')
    asking = false
    if (!reply.ok) return problem(reply)
    countries = reply.countries
    fill(el('entry'), countryOptions(countries, 'entry', names))
    fill(el('exit'), countryOptions(countries, 'exit', names))
    followLive()
  }

  /** The words that name a time are written again while they stand. */
  function retell () {
    if (retelling) return
    retelling = true
    after(() => {
      retelling = false
      if (screen === 'working') show()
    }, RETELL_MS)
  }

  function show () {
    const next = screenOf(view)
    // The reads made while a payment is awaited leave the screen as it is.
    if (plan.waiting && view?.status?.phase === 'checking' && ['no-subscription', 'ready', 'connected'].includes(screen)) return
    screen = next
    for (const name of SECTIONS) el(`screen-${name}`).hidden = name !== next
    const status = view?.status
    const signedIn = ['no-subscription', 'working', 'ready', 'connected', 'failed'].includes(next)
    el('account').hidden = !signedIn
    el('choose').hidden = !(next === 'ready' || next === 'connected' || next === 'failed')
    const leaving = status?.phase === 'signing-out'
    el('signout').hidden = !signedIn || confirming || leaving
    el('confirm').hidden = !signedIn || !confirming || leaving
    el('unkept').hidden = !(view?.persistent === false && signedIn)
    const id = status?.account?.id ?? ''
    el('account-id').textContent = shortAccount(id)
    el('account-id').title = id
    plan.show(next, status)
    codes.show(next, plan.coded)
    words.show(signedIn ? status.account : null)

    if (next === 'working') {
      el('title-working').textContent = workingTitle(status, now())
      el('working-words').textContent = workingWords(status, now())
      el('cancel-working').hidden = leaving
      retell()
    }
    // Nym can end a sign-in by itself, and says why with the status.
    if (next === 'signed-out' && status.problem) el('problem').textContent = PROBLEMS[status.problem.code] ?? sentence(status.problem.words ?? '')
    if (next === 'failed') el('title-failed').textContent = status.problem?.code === 'blocked' ? 'This network blocks NymVPN' : 'NymVPN failed'
    if (next === 'connected') {
      el('entry-country').textContent = countryName(status.entry?.country, names)
      el('exit-country').textContent = countryName(status.exit?.country, names)
      el('exit-address').textContent = status.exit?.address ?? 'Unknown'
      el('data-used').textContent = trafficWords(status.traffic)
      el('plan-used').textContent = usageWords(status.usage)
      el('time-left').textContent = timeLeftWords(status.subscription?.until, now())
    }
    if (next === 'failed') {
      el('failed-words').textContent = sentence(status.problem?.words ?? 'Something went wrong.')
      // The same words, as the answer to the command that failed, are already below.
      el('problem').textContent = ''
    }
    el('connect').textContent = next === 'connected' ? 'Change countries' : next === 'failed' ? 'Try again' : 'Connect'

    followLive()
    if (next === 'ready' || next === 'connected' || next === 'failed') void loadCountries()
    if (next === 'signed-out') countries = undefined
    const title = next === 'loading' ? '' : next === 'signed-out' ? 'Sign in, or get a plan' : el(`title-${next}`).textContent
    if (title !== heading) say(title)
    heading = title
  }

  function receive (next) {
    view = next
    show()
  }

  async function refreshView () {
    const reply = await ask('view', {}, VIEW_WAIT_MS)
    if (reply.ok) receive(reply.view)
    else receive(null)
  }

  async function command (name, fields, button, waitMs) {
    if (button !== undefined) button.disabled = true
    el('problem').textContent = ''
    el('notice').textContent = ''
    const reply = await ask(name, fields, waitMs)
    if (button !== undefined) button.disabled = false
    problem(reply)
    return reply
  }

  channel.addEventListener('message', ({ data }) => {
    if (data === null || typeof data !== 'object' || data.to !== 'gui') return
    if (data.event === 'view') return receive(data.view)
    const resolve = waiting.get(data.id)
    if (resolve === undefined) return
    waiting.delete(data.id)
    resolve(data)
  })

  const passphrase = el('passphrase')
  el('signin').addEventListener('submit', async (event) => {
    event.preventDefault()
    const words = tidyPassphrase(passphrase.value)
    passphrase.value = ''
    if (words === '') return
    await command('login', { passphrase: words }, el('signin-button'))
    await refreshView()
  })
  passphrase.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text')
    if (text === undefined) return
    // A password box drops line breaks, which would join two words into one.
    event.preventDefault()
    passphrase.value = tidyPassphrase(text)
  })
  el('paste').addEventListener('click', async () => {
    try {
      passphrase.value = tidyPassphrase(await clipboard.readText())
    } catch {
      say('Press Ctrl+V (Command+V on a Mac) to paste.')
    }
    passphrase.focus()
  })

  for (const id of ['entry', 'exit']) el(id).addEventListener('change', () => { picked = true })
  el('connect').addEventListener('click', async () => {
    // It ends when it is connected, has failed or is cancelled: Nym can take hours to give out tickets.
    await command('connect', { entry: el('entry').value || null, exit: el('exit').value || null }, el('connect'), Infinity)
    await refreshView()
  })
  el('other-gateways').addEventListener('click', async () => {
    await command('connect', { entry: el('entry').value || null, exit: el('exit').value || null, fresh: true }, el('other-gateways'), Infinity)
    await refreshView()
  })
  for (const id of ['disconnect', 'cancel-working']) {
    el(id).addEventListener('click', async () => {
      await command('disconnect', {}, el(id))
      await refreshView()
    })
  }
  el('check-again').addEventListener('click', async () => {
    await command('refresh', {}, el('check-again'))
    await refreshView()
  })
  el('try-again').addEventListener('click', async () => {
    receive(undefined)
    await refreshView()
  })

  el('signout').addEventListener('click', () => {
    confirming = true
    show()
    el('confirm-no').focus()
  })
  el('confirm-no').addEventListener('click', () => {
    confirming = false
    show()
    el('signout').focus()
  })
  el('confirm-yes').addEventListener('click', async () => {
    const reply = await command('logout', {}, el('confirm-yes'))
    if (reply.ok && reply.removed === false) el('notice').textContent = STILL_LISTED
    confirming = false
    await refreshView()
  })

  bindReferral({
    code,
    disclosure: el('disclosure'),
    words: el('disclosure-words'),
    declined: el('no-referral'),
    storage,
    show: (_url, declined) => { plan.decline(declined) }
  })

  show()
  return { start: refreshView }
}

if (typeof document !== 'undefined') {
  let storage
  try {
    storage = localStorage
  } catch {}
  void createGui({
    document,
    channel: new BroadcastChannel(CHANNEL),
    clipboard: navigator.clipboard,
    storage,
    names: new Intl.DisplayNames(['en'], { type: 'region' })
  }).start()
}
