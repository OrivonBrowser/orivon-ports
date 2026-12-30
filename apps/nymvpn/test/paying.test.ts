import { afterEach, describe, expect, it } from 'vitest'
import { accountIn, LOOK_MS } from '../page/src/checkout.js'
import { PAY, SIGN_IN_AND_PAY } from '../page/src/pay.js'
import { AGAIN_MS, NEAR_MS, WAIT_LIMIT_MS } from '../page/src/paying.js'
import { FAKE_ID, FAKE_PASSPHRASE, FAKE_WORDS } from './fake-program.mjs'
import { until } from './harness.js'
import { DOOR, signedInAs } from './nym-page.js'
import type { NymPage } from './nym-page.js'
import { at, HTML, page, stopPrograms } from './page.js'

afterEach(stopPrograms)

const signedIn = JSON.stringify({ signedIn: true })
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30))

/** The settings page with timers a test fires by their length, but for the looks at Nym's page, which follow each other at once. */
function stepped (options: Parameters<typeof page>[0] = {}, gui: Record<string, unknown> = {}) {
  const timers: Array<{ run: () => void, ms: number }> = []
  const after = (run: () => void, ms: number): void => { if (ms === LOOK_MS) setTimeout(run, 2); else timers.push({ run, ms }) }
  const made = page(options, { after, ...gui })
  const tick = (ms: number): void => {
    const due = timers.filter((timer) => timer.ms === ms)
    timers.splice(0, timers.length, ...timers.filter((timer) => timer.ms !== ms))
    for (const timer of due) timer.run()
  }
  const reads = (): number => made.launched[0]!.asks.filter((ask: string) => ask === 'refresh').length
  return { ...made, timers, tick, reads, nym: () => made.webviews.at(-1) as NymPage }
}

describe('the payment page', () => {
  it('is the whole screen for a person with no account, with Orivon\'s code in its address', async () => {
    const made = stepped()
    await made.view.start()
    await at(made, 'signed-out')
    expect(PAY).toBe('https://nym.com/checkout-v2/purchase?planId=kwxf39nnr9a9gue&ref=orivon')
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    expect(made.nym().loads).toEqual([PAY])
    expect(made.el('pay-frame').children).toEqual([made.nym()])
    expect([made.el('pay').hidden, made.el('signin-card').hidden, made.el('pay-failed').hidden, made.el('after-paying').hidden]).toEqual([false, true, true, true])
    expect(made.el('main').className).toBe('paying')
  })

  it('always carries the code and says so, with nothing to switch it off', () => {
    expect(SIGN_IN_AND_PAY).toBe('https://nym.com/account/login?redirect=%2Fcheckout-v2%2Fpurchase%3FplanId%3Dkwxf39nnr9a9gue&ref=orivon')
    for (const [, address] of HTML.matchAll(/href="(https:\/\/nym\.com[^"]*)"/g)) expect(address).toContain('ref=orivon')
    expect(HTML).toContain('This page carries Orivon\'s code: Orivon earns half of the price of your plan, and you pay the same.')
    expect(HTML).not.toMatch(/type="checkbox"|do not use/i)
    expect(HTML).not.toMatch(/have a code|redeem|free for/i)
  })

  it('opens signed in to the account that is in use here', async () => {
    const made = stepped({ state: signedIn, fake: { subscribed: false } })
    await made.view.start()
    await at(made, 'no-subscription')
    await until(() => made.nym()?.loads.length === 2 && made.el('pay-cover').hidden)
    expect(made.nym().loads).toEqual([DOOR, PAY])
    expect(signedInAs(made.nym())).toEqual({ mnemonic: FAKE_PASSPHRASE, address: FAKE_ID })
    expect(made.el('after-paying').hidden).toBe(false)
    await settle()
    expect(made.launched[0]!.logins).toBe(0)
  })

  it('asks for the words on nym.com when they are not known here, and keeps them from there', async () => {
    const made = stepped({ state: signedIn, fake: { subscribed: false, wordless: true } })
    await made.view.start()
    await at(made, 'no-subscription')
    await until(() => made.nym()?.loads.length === 1)
    expect(made.nym().loads).toEqual([SIGN_IN_AND_PAY])
    made.nym().signIn({ id: FAKE_ID, words: FAKE_PASSPHRASE })
    await until(() => made.launched[0]!.logins === 1)
    await settle()
    expect(made.webviews).toHaveLength(1)
  })
})

describe('an account made on Nym\'s page', () => {
  it('is signed in to as it is made, the page stays, and the plan turns NymVPN on', async () => {
    const made = stepped({ fake: { subscribed: false } })
    await made.view.start()
    await at(made, 'signed-out')
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    made.nym().signIn({ id: FAKE_ID, words: FAKE_WORDS }, true)
    await at(made, 'no-subscription')
    expect(made.launched[0]!.logins).toBe(1)
    await until(() => made.reads() === 1)
    await settle()
    expect(made.webviews).toHaveLength(1)
    expect(made.el('pay').hidden).toBe(false)
    // The words are kept, and are not put over the payment.
    expect(made.el('words-card').hidden).toBe(true)
    expect(made.el('show-words').hidden).toBe(false)

    made.launched[0]!.planOn()
    made.nym().goTo('https://nym.com/checkout-v2/payment-status?planId=x')
    await at(made, 'ready')
    expect([made.el('pay').hidden, made.el('main').className, made.el('pay-frame').children.length]).toEqual([true, '', 0])
    await until(() => made.el('words-list').children.length === 24)
    expect(made.el('words-list').children.map((item: any) => item.textContent).join(' ')).toBe(FAKE_WORDS)
  })

  it('goes straight to NymVPN when the person signs in there to an account with a plan', async () => {
    const made = stepped()
    await made.view.start()
    await at(made, 'signed-out')
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    made.nym().signIn({ id: FAKE_ID, words: FAKE_PASSPHRASE })
    await at(made, 'ready')
    await settle()
    expect(made.el('words-card').hidden).toBe(true)
    expect(made.el('pay-frame').children).toEqual([])
  })

  it('is tried again when NymVPN cannot sign in to it, and says to keep the words', async () => {
    let up = false
    const made = stepped({ fake: { subscribed: false }, request: async () => { if (!up) throw new Error('no answer'); return { status: 200, headers: {}, body: '{}' } } })
    await made.view.start()
    await at(made, 'signed-out')
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    made.nym().signIn({ id: FAKE_ID, words: FAKE_WORDS }, true)
    await until(() => made.el('pay-problem').textContent !== '')
    expect(made.el('pay-problem').textContent).toContain('Keep the 24 words Nym shows you.')
    up = true
    made.tick(AGAIN_MS)
    await at(made, 'no-subscription')
    expect(made.el('pay-problem').textContent).toBe('')
    expect(made.webviews).toHaveLength(1)
  })

  it('that NymVPN is refused for good is said once, and not asked for again', async () => {
    const made = stepped({ fake: { loginFails: 'device-limit' } })
    await made.view.start()
    await at(made, 'signed-out')
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    made.nym().signIn({ id: FAKE_ID, words: FAKE_PASSPHRASE })
    await until(() => made.el('pay-problem').textContent !== '')
    expect(made.el('pay-problem').textContent).toBe('NymVPN could not sign in to the account of Nym\'s page. This account already has its full number of devices. Remove one on nym.com, then try again.')
    made.tick(0)
    await settle()
    await settle()
    expect(made.launched[0]!.logins).toBe(1)
    expect(made.webviews).toHaveLength(1)
  })

  it('never takes the place of the account in use here, and is signed in to once that one is signed out', async () => {
    const made = stepped({ state: signedIn, fake: { subscribed: false } })
    await made.view.start()
    await at(made, 'no-subscription')
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    const id = `n1${'z'.repeat(38)}`
    made.nym().signIn({ id, words: FAKE_WORDS }, true)
    await until(() => made.el('pay-note').textContent !== '')
    expect(made.el('pay-note').textContent).toBe('Nym\'s page is signed in to another account than NymVPN. To use that one, sign out below: NymVPN then signs in to it.')
    expect(made.launched[0]!.logins).toBe(0)
    made.el('signout').fire('click')
    made.el('confirm-yes').fire('click')
    await until(() => made.launched[0]!.logins === 1 && made.webviews.length === 2)
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    // Its words were nowhere else: they are here now, still to be saved.
    expect(signedInAs(made.nym())?.mnemonic).toBe(FAKE_WORDS)
    expect(made.el('show-words').hidden).toBe(false)
  })

  it('is taken only in the shape of one, and only from nym.com', async () => {
    const id = FAKE_ID
    expect(accountIn({ words: FAKE_WORDS, id, made: true })).toEqual({ words: FAKE_WORDS, id, made: true })
    expect(accountIn({ words: FAKE_WORDS.split(' ').slice(0, 12).join(' '), id })?.made).toBe(false)
    for (const seen of [null, undefined, {}, { words: FAKE_WORDS }, { words: 'one two', id }, { words: `${FAKE_WORDS} more`, id }, { words: FAKE_WORDS, id: '<b>' }, { words: 5, id }]) expect(accountIn(seen)).toBeNull()

    const made = stepped()
    await made.view.start()
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    made.nym().goTo('https://pay.example/checkout')
    made.nym().signIn({ id, words: FAKE_WORDS }, true)
    await settle()
    expect(made.launched[0]!.logins).toBe(0)
  })
})

describe('waiting for the plan', () => {
  it('reads the account every 30 s, every 10 s once Nym says a payment is on its way, and when it is seen, for an hour', async () => {
    let clock = Date.parse('2026-12-29T12:00:00Z')
    const made = stepped({ state: signedIn, fake: { subscribed: false } }, { now: () => clock })
    await made.view.start()
    await at(made, 'no-subscription')
    // Once as it opens: a payment made before may have arrived.
    await until(() => made.reads() === 1)
    const step = async (ms: number): Promise<void> => {
      clock += ms
      made.tick(NEAR_MS)
      await settle()
    }
    await step(NEAR_MS)
    await step(NEAR_MS)
    expect(made.reads()).toBe(1)
    await step(NEAR_MS)
    expect(made.reads()).toBe(2)
    expect(made.screen()).toBe('no-subscription')

    made.nym().goTo('https://nym.com/checkout-v2/payment-status')
    await until(() => made.reads() === 3)
    await settle()
    await step(NEAR_MS)
    expect(made.reads()).toBe(4)

    made.document.visibilityState = 'hidden'
    await step(NEAR_MS)
    expect(made.reads()).toBe(4)
    made.document.visibilityState = 'visible'
    for (const seen of made.document.seen) seen()
    await until(() => made.reads() === 5)
    await settle()

    await step(WAIT_LIMIT_MS + 1)
    expect(made.reads()).toBe(5)
    expect(made.timers.filter((timer) => timer.ms === NEAR_MS)).toEqual([])
    made.el('check-again').fire('click')
    await until(() => made.reads() === 6)
  })

  it('leaves the page standing while the account is read', async () => {
    const made = stepped({ state: signedIn, fake: { subscribed: false } })
    await made.view.start()
    await at(made, 'no-subscription')
    made.publishStatus({ phase: 'checking', account: { id: FAKE_ID } })
    await settle()
    expect([made.screen(), made.el('screen-working').hidden, made.el('pay').hidden]).toEqual(['no-subscription', true, false])
  })
})

describe('what stands in the way', () => {
  it('sends a load that failed after the payment back to where it was going, never to pay again', async () => {
    const made = stepped({ state: signedIn, fake: { subscribed: false } })
    await made.view.start()
    await at(made, 'no-subscription')
    await until(() => made.el('pay-cover').hidden && made.reads() === 1)
    await settle()
    const back = 'https://nym.com/checkout-v2/payment-status?paymentId=1'
    made.nym().failing = 5
    void (made.nym() as any).loadURL(back).catch(() => {})
    await until(() => made.reads() === 2)
    for (let turn = 0; turn < 3; turn += 1) {
      await until(() => made.timers.some((timer) => timer.ms === 1_000))
      made.tick(1_000)
    }
    await until(() => !made.el('pay-failed').hidden)
    made.nym().failing = 0
    made.el('pay-again').fire('click')
    await until(() => made.el('pay-failed').hidden && made.el('pay-cover').hidden)
    expect(made.webviews).toHaveLength(1)
    expect(new Set(made.nym().loads.slice(2))).toEqual(new Set([back]))
  })

  it('opens a new page when the one shown is gone', async () => {
    const made = stepped()
    await made.view.start()
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    made.nym().fire('destroyed')
    expect(made.el('pay-failed').hidden).toBe(false)
    made.el('pay-again').fire('click')
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    expect(made.webviews).toHaveLength(2)
  })

  it('is tried again by itself, then said, with a way to pay in a tab', async () => {
    const made = stepped({}, { failing: 9 })
    await made.view.start()
    await at(made, 'signed-out')
    for (let turn = 0; turn < 3; turn += 1) {
      await until(() => made.timers.some((timer) => timer.ms === 1_000))
      expect(made.el('pay-failed').hidden).toBe(true)
      made.tick(1_000)
    }
    await until(() => !made.el('pay-failed').hidden)
    expect(made.nym().loads).toHaveLength(4)
    expect(made.el('pay-failed-words').textContent).toMatch(/^Nym's payment page did not open\./)
    expect(made.el('pay-link').href).toBe(PAY)
    made.nym().failing = 0
    made.el('pay-again').fire('click')
    await until(() => made.el('pay-failed').hidden && made.el('pay-cover').hidden)
    expect(made.nym().loads).toEqual([PAY, PAY, PAY, PAY, PAY])
  })

  it('is said when this page may show no website', async () => {
    const made = stepped({}, { webviews: false })
    await made.view.start()
    await at(made, 'signed-out')
    expect(made.el('pay-failed').hidden).toBe(false)
    expect(made.el('pay-failed-words').textContent).toContain('may not show websites')
    expect(made.el('pay-again').hidden).toBe(true)
  })

  it('is named when Nym\'s page asks for a window of its own', async () => {
    const made = stepped()
    await made.view.start()
    await until(() => made.webviews.length > 0 && made.el('pay-cover').hidden)
    expect(made.el('pay-window').hidden).toBe(true)
    made.nym().fire('orivon-popup', { detail: { url: 'https://nym.com/terms' } })
    expect([made.el('pay-window').hidden, made.el('pay-window-link').href, made.el('pay-window-link').textContent]).toEqual([false, 'https://nym.com/terms?ref=orivon', 'Open nym.com'])
    for (const url of ['https://pay.google.example/', 'http://nym.com/', 'about:blank', '']) {
      made.nym().fire('orivon-popup', { detail: { url } })
      expect(made.el('pay-window-link').href, url).toBe(PAY)
    }
  })
})

describe('a plan that runs out', () => {
  const ending = () => ({ phase: 'connected', account: { id: FAKE_ID }, subscription: { active: true, until: new Date(Date.now() + 3.5 * 86_400_000).toISOString() } })

  it('is offered again when 7 days or fewer are left, and paid here beside the tunnel', async () => {
    const made = stepped({ state: signedIn })
    await made.view.start()
    await at(made, 'ready')
    expect(made.el('renew-card').hidden).toBe(true)
    const status = ending()
    made.publishStatus(status)
    await at(made, 'connected')
    expect([made.el('renew-card').hidden, made.el('title-renew').textContent, made.el('pay').hidden]).toEqual([false, 'Your plan ends in 3 days', true])
    made.el('renew').fire('click')
    await until(() => made.el('pay-cover').hidden && made.webviews.length === 1)
    expect(signedInAs(made.nym())?.address).toBe(FAKE_ID)
    expect([made.el('screen-connected').hidden, made.el('choose').hidden], 'the payment is the screen').toEqual([true, true])

    // The tunnel drops, connects again and fails beside it: the page a person is paying in stays.
    for (const phase of ['connecting', 'getting-tickets', 'failed']) {
      made.publishStatus({ ...status, phase, problem: { code: 'failed', words: 'x' } })
      await settle()
      expect([made.el('pay').hidden, made.webviews.length, made.el('pay-frame').children.length], phase).toEqual([false, 1, 1])
    }
    made.publishStatus({ ...status, subscription: { active: true, until: '2029-01-01T00:00:00Z' } })
    await until(() => made.el('pay').hidden)
    expect(made.el('renew-card').hidden).toBe(true)
  })

  it('is named as ended when its time is past', async () => {
    const made = stepped({ state: signedIn })
    await made.view.start()
    await at(made, 'ready')
    made.publishStatus({ phase: 'no-subscription', account: { id: FAKE_ID }, subscription: { active: false, until: '2020-01-01T00:00:00Z' } })
    await at(made, 'no-subscription')
    expect(made.el('title-pay').textContent).toBe('Your plan has ended')
  })
})
