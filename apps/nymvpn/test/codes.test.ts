import { afterEach, describe, expect, it } from 'vitest'
import { FREE_TAKEN_KEY } from '../page/src/codes.js'
import { POLL_MS, WAIT_LIMIT_MS } from '../page/src/plan.js'
import { savedKey } from '../page/src/words.js'
import { FAKE_CODE, FAKE_PASSPHRASE, FAKE_WORDS } from './fake-program.mjs'
import { at, page, stopPrograms } from './page.js'
import { until } from './harness.js'

afterEach(stopPrograms)

function store () {
  const kept = new Map<string, string>()
  return { kept, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } }
}

async function signedOut (...args: Parameters<typeof page>) {
  const made = page(...args)
  await made.view.start()
  await at(made, 'signed-out')
  return made
}

const signedIn = JSON.stringify({ signedIn: true })

function redeem (made: ReturnType<typeof page>, code: string): void {
  made.el('code').value = code
  made.el('code-form').fire('submit')
}

describe('a code', () => {
  it('makes an account, whose words are shown until the person has saved them, and never stored', async () => {
    const storage = store()
    const made = await signedOut({}, { storage })
    redeem(made, `  ${FAKE_CODE}\n`)
    await at(made, 'ready')
    await until(() => made.el('words-list').children.length === 24)
    expect(made.launched[0]!.codes).toEqual([FAKE_CODE])
    expect(made.el('code').value).toBe('')
    expect(made.el('words-card').hidden).toBe(false)
    expect(made.el('words-list').children.map((item: any) => item.textContent).join(' ')).toBe(FAKE_WORDS)
    made.el('words-copy').fire('click')
    await until(() => made.copied.length === 1)
    expect(made.copied).toEqual([FAKE_WORDS])

    made.el('words-saved').fire('click')
    expect(made.el('words-card').hidden).toBe(true)
    expect(made.el('words-list').children).toEqual([])
    expect([...storage.kept]).toEqual([[savedKey('n1fakeaccount'), 'yes']])

    expect(made.el('show-words').hidden).toBe(false)
    made.el('show-words').fire('click')
    await until(() => made.el('words-list').children.length === 24)
    expect(made.el('words-saved').textContent).toBe('Hide the words')
    made.el('words-saved').fire('click')
    expect(made.el('words-list').children).toEqual([])

    made.el('signout').fire('click')
    expect(made.el('confirm-words').hidden).toBe(false)
  })

  it('shows the words again on the next opening until they are saved', async () => {
    const made = page({ state: signedIn, fake: { made: true } })
    await made.view.start()
    await until(() => made.el('words-list').children.length === 24)
  })

  it('has no words to show for an account that was bought', async () => {
    const made = page({ state: signedIn })
    await made.view.start()
    await at(made, 'ready')
    for (const id of ['words-card', 'show-words', 'confirm-words']) expect(made.el(id).hidden, id).toBe(true)
    expect(made.launched[0]!.asks).not.toContain('words')
  })

  it('says it was accepted while Nym turns the plan on, and asks for no other code or payment', async () => {
    const timers: Array<{ run: () => void, ms: number }> = []
    const made = await signedOut({ fake: { planLate: true, subscribed: false } }, { after: (run: () => void, ms: number) => { timers.push({ run, ms }) } })
    redeem(made, FAKE_CODE)
    await until(() => made.el('title-no-subscription').textContent === 'Your code was accepted')
    expect(made.el('no-plan-words').textContent).toBe('Nym is turning your plan on. This page checks by itself.')
    expect([made.el('code-card').hidden, made.el('plan-card').hidden, made.el('waiting').textContent]).toEqual([true, true, ''])
    made.launched[0]!.planOn()
    await until(() => timers.some((timer) => timer.ms === POLL_MS))
    for (const timer of timers.splice(0)) if (timer.ms === POLL_MS) timer.run()
    await at(made, 'ready')
    expect(made.el('words-card').hidden).toBe(false)
  })

  it('is kept in its box when Nym refuses it or does not answer', async () => {
    for (const [fails, words] of [['bad-code', 'Nym did not accept this code. Check it for typing mistakes; it may also be used up.'], ['offline', 'Nym did not answer. Try again: your code is not lost.']]) {
      const made = await signedOut({ fake: { redeemFails: fails } })
      redeem(made, 'ABCD')
      await until(() => made.el('code-problem').textContent !== '')
      expect(made.el('code-problem').textContent).toBe(words)
      expect(made.el('code').value).toBe('ABCD')
    }
  })

  it('goes on the account that is signed in', async () => {
    const made = page({ state: signedIn, fake: { subscribed: false } })
    await made.view.start()
    await at(made, 'no-subscription')
    expect(made.el('code-card').hidden).toBe(false)
    redeem(made, FAKE_CODE)
    await at(made, 'ready')
    expect(made.el('words-card').hidden).toBe(true)
  })
})

describe('the free offer', () => {
  it('redeems the free code of the build in one press', async () => {
    const made = await signedOut({}, { freeCode: FAKE_CODE })
    expect(made.el('free-card').hidden).toBe(false)
    made.el('free-button').fire('click')
    await at(made, 'ready')
    expect(made.launched[0]!.codes).toEqual([FAKE_CODE])
  })

  it('goes away for good once the places are taken, and keeps no code', async () => {
    const storage = store()
    const made = await signedOut({}, { freeCode: 'GONE', storage })
    made.el('free-button').fire('click')
    await until(() => made.el('notice').textContent !== '' && made.el('free-card').hidden)
    expect(made.el('notice').textContent).toBe('All the free places are taken.')
    expect([...storage.kept]).toEqual([[FREE_TAKEN_KEY, 'yes']])
    const again = await signedOut({}, { freeCode: 'GONE', storage })
    expect(again.el('free-card').hidden).toBe(true)
  })

  it('stays when Nym does not answer', async () => {
    const made = await signedOut({ fake: { redeemFails: 'offline' } }, { freeCode: 'ABC' })
    made.el('free-button').fire('click')
    await until(() => made.el('free-problem').textContent !== '')
    expect(made.el('free-card').hidden).toBe(false)
  })
})

describe('paying', () => {
  it('links the chosen plan, for a new account or the one signed in, with or without the code', async () => {
    const made = await signedOut({}, { code: 'orivon' })
    expect(made.el('pay-link').href).toBe('https://nym.com/checkout-v2/create-account?planId=kwxf39nnr9a9gue&ref=orivon')
    made.el('plan-24').checked = true
    made.el('plan-24').fire('change')
    expect(made.el('nym-link').href).toBe('https://nym.com/checkout-v2/create-account?planId=on2mqjswoj914qw&pay=nym&ref=orivon')
    made.el('no-referral').checked = true
    made.el('no-referral').fire('change')
    expect(made.el('pay-link').href).toBe('https://nym.com/checkout-v2/create-account?planId=on2mqjswoj914qw')
    made.el('passphrase').value = FAKE_PASSPHRASE
    made.el('signin').fire('submit')
    await at(made, 'ready')
    expect(made.el('plan-card').hidden).toBe(true)
  })

  it('waits for the payment: reads the account when seen and every 30 s, without leaving the screen, for an hour', async () => {
    let clock = Date.parse('2026-12-29T12:00:00Z')
    const timers: Array<{ run: () => void, ms: number }> = []
    const made = page({ state: signedIn, fake: { subscribed: false } }, { now: () => clock, after: (run: () => void, ms: number) => { timers.push({ run, ms }) } })
    const document = made.document
    await made.view.start()
    await at(made, 'no-subscription')
    expect(made.el('pay-account').textContent).toBe('Pay for account n1fakeaccount')
    expect(made.el('pay-link').href).toContain('https://nym.com/account/login?redirect=')
    expect(made.el('waiting').textContent).toBe('')

    made.el('pay-link').fire('click')
    expect(made.el('waiting').textContent).toBe('Waiting for your payment. This page checks by itself.')
    made.publishStatus({ phase: 'checking', account: { id: 'n1fakeaccount' } })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(made.shown()).toEqual(['no-subscription'])
    made.publishStatus(undefined)

    const reads = () => made.launched[0]!.asks.filter((ask: string) => ask === 'refresh').length
    const tick = () => { for (const timer of timers.splice(0)) if (timer.ms === POLL_MS) timer.run() }
    document.visibilityState = 'hidden'
    tick()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(reads()).toBe(0)
    document.visibilityState = 'visible'
    tick()
    await until(() => reads() === 1)
    await new Promise((resolve) => setTimeout(resolve, 30))
    for (const seen of document.seen) seen()
    await until(() => reads() === 2)

    clock += WAIT_LIMIT_MS + 1
    tick()
    expect(made.el('waiting').textContent).toBe('')
    expect(timers.filter((timer) => timer.ms === POLL_MS)).toEqual([])
  })

  it('offers to pay again when 7 days or fewer are left', async () => {
    const made = page({ state: signedIn })
    await made.view.start()
    await at(made, 'ready')
    expect(made.el('plan-card').hidden).toBe(true)
    made.publishStatus({ phase: 'connected', account: { id: 'n1fakeaccount' }, subscription: { active: true, until: new Date(Date.now() + 3.5 * 86_400_000).toISOString() } })
    await at(made, 'connected')
    expect(made.el('plan-card').hidden).toBe(false)
    expect(made.el('title-plan').textContent).toBe('Your plan ends in 3 days')
  })

  it('says a plan has ended when its time is past', async () => {
    const made = page({ state: signedIn })
    await made.view.start()
    await at(made, 'ready')
    made.publishStatus({ phase: 'no-subscription', account: { id: 'n1fakeaccount' }, subscription: { active: false, until: '2020-01-01T00:00:00Z' } })
    await at(made, 'no-subscription')
    expect(made.el('title-no-subscription').textContent).toBe('Your plan has ended')
  })
})
