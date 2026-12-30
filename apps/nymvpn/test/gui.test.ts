import { afterEach, describe, expect, it } from 'vitest'
import { countryOptions, screenOf, shortAccount, sizeWords, tidyPassphrase, timeLeftWords } from '../page/src/gui-view.js'
import { FAKE_ID, FAKE_PASSPHRASE } from './fake-program.mjs'
import { until } from './harness.js'
import { at, HTML, page, stopPrograms } from './page.js'

afterEach(stopPrograms)


describe('the settings page', () => {
  it('signs in, empties the box, connects, disconnects and signs out after asking once', async () => {
    const made = page()
    await made.view.start()
    await at(made, 'signed-out')
    expect(made.el('signin-card').hidden).toBe(true)
    made.el('have-account').fire('click')
    expect([made.el('signin-card').hidden, made.el('passphrase').focused]).toEqual([false, 1])
    expect(made.el('choose').hidden).toBe(true)

    made.el('passphrase').value = ` ${FAKE_PASSPHRASE.replaceAll(' ', '\n')} `
    made.el('signin').fire('submit')
    expect(made.el('passphrase').value).toBe('')
    await at(made, 'ready')
    await until(() => made.el('exit').children.length > 1)
    expect(made.el('entry').children.map((option: any) => option.textContent)).toEqual(['Any', 'Germany', 'Switzerland'])
    expect(made.el('exit').children.map((option: any) => option.textContent)).toEqual(['Any', 'Netherlands', 'Switzerland'])

    made.el('exit').value = 'NL'
    made.el('connect').fire('click')
    await at(made, 'connected')
    expect(made.el('entry-country').textContent).toBe('Switzerland')
    expect(made.el('exit-country').textContent).toBe('Netherlands')
    expect(made.el('exit-address').textContent).toBe('192.0.2.2')
    expect(made.el('data-used').textContent).toBe('1.5\u00a0MB\u00a0down, 0.0\u00a0MB\u00a0up')
    expect(made.el('plan-used').textContent).toBe('1 of 2000 GB')
    expect(made.el('account-id').textContent).toBe(shortAccount(FAKE_ID))

    made.el('disconnect').fire('click')
    await at(made, 'ready')

    made.el('signout').fire('click')
    expect(made.el('confirm').hidden).toBe(false)
    expect(made.launched[0]!.asks).not.toContain('logout')
    made.el('confirm-no').fire('click')
    expect(made.el('confirm').hidden).toBe(true)
    made.el('signout').fire('click')
    made.el('confirm-yes').fire('click')
    await at(made, 'signed-out')
    expect(made.launched[0]!.asks).toContain('logout')
  })

  it('asks before signing out with what is lost, and says when the device may still be listed', async () => {
    expect(HTML).toContain('The tickets made for this device are lost, up to 50 GB of the plan\'s data.')
    for (const removed of [false, true]) {
      const made = page({ state: JSON.stringify({ signedIn: true }), fake: { removed } })
      await made.view.start()
      await at(made, 'ready')
      made.el('signout').fire('click')
      made.el('confirm-yes').fire('click')
      await at(made, 'signed-out')
      await until(() => made.el('confirm').hidden && made.el('notice').textContent !== (removed ? 'x' : ''))
      expect(made.el('notice').textContent).toBe(removed ? '' : 'This device may still be listed on your NymVPN account; you can remove it on nym.com.')
    }
  })

  it('says Signing out while it signs out, with nothing to press', async () => {
    const made = page({ state: JSON.stringify({ signedIn: true }) })
    await made.view.start()
    await at(made, 'ready')
    made.publishStatus({ phase: 'signing-out', account: { id: FAKE_ID } })
    await at(made, 'working')
    expect(made.el('title-working').textContent).toBe('Signing out')
    expect(made.el('message').textContent).toBe('Signing out')
    for (const id of ['cancel-working', 'signout', 'confirm']) expect(made.el(id).hidden, id).toBe(true)
    made.publishStatus({ phase: 'connecting' })
    await until(() => made.el('title-working').textContent === 'Working')
    expect(made.el('cancel-working').hidden).toBe(false)
  })

  it('says that Nym is slow once it is, how long it has been, and that it connects by itself', async () => {
    let clock = Date.parse('2026-12-23T15:00:00Z')
    const made = page({ state: JSON.stringify({ signedIn: true }) }, { now: () => clock })
    await made.view.start()
    await at(made, 'ready')
    const waitingSince = clock / 1000 - 10
    made.publishStatus({ phase: 'getting-tickets', waitingSince })
    await at(made, 'working')
    expect(made.el('working-words').textContent).toBe('Getting tickets')
    clock += 12 * 60_000
    made.publishStatus({ phase: 'getting-tickets', waitingSince })
    await until(() => made.el('title-working').textContent === 'Waiting for Nym')
    expect(made.el('working-words').textContent).toContain('took the request for your tickets 12 min ago')
    expect(made.el('working-words').textContent).toContain('connects by itself as soon as they arrive')
    expect(made.el('cancel-working').hidden).toBe(false)
    made.publishStatus({ phase: 'registering' })
    await until(() => made.el('title-working').textContent === 'Working')
  })

  it('writes the waiting time again while nothing else changes', async () => {
    let clock = Date.parse('2026-12-23T15:00:00Z')
    const timers: Array<{ run: () => void, ms: number }> = []
    const made = page({ state: JSON.stringify({ signedIn: true }) }, { now: () => clock, after: (run: () => void, ms: number) => { timers.push({ run, ms }) } })
    await made.view.start()
    await at(made, 'ready')
    made.publishStatus({ phase: 'getting-tickets', waitingSince: clock / 1000 - 60 })
    await until(() => made.el('working-words').textContent.includes(' 1 min ago'))
    clock += 5 * 60_000
    for (const timer of timers.splice(0)) if (timer.ms === 10_000) timer.run()
    expect(made.el('working-words').textContent).toContain(' 6 min ago')
  })

  it('waits for a connection as long as it takes', async () => {
    const waits: number[] = []
    const made = page({}, { after: (run: () => void, ms: number) => { waits.push(ms); return setTimeout(run, ms) } })
    await made.view.start()
    made.publishStatus({ phase: 'idle' })
    await at(made, 'ready')
    const before = waits.length
    made.el('connect').fire('click')
    await until(() => made.launched[0]!.asks.includes('connect'))
    expect(waits.slice(before).filter((ms) => ms > 10_000)).toEqual([])
  })

  it('says on the sign-in screen why Nym signed it out', async () => {
    const made = page({ state: JSON.stringify({ signedIn: true }) })
    await made.view.start()
    await at(made, 'ready')
    made.publishStatus({ phase: 'signed-out', problem: { code: 'inactive-account', words: 'closed' } })
    await at(made, 'signed-out')
    expect(made.el('problem').textContent).toBe('This account is not active.')
  })

  it('gives a blocked network its own heading', async () => {
    const made = page({ state: JSON.stringify({ signedIn: true }) })
    await made.view.start()
    await at(made, 'ready')
    made.publishStatus({ phase: 'failed', problem: { code: 'blocked', words: 'this network seems to stop WireGuard' } })
    await at(made, 'failed')
    expect(made.el('title-failed').textContent).toBe('This network blocks NymVPN')
    made.publishStatus({ phase: 'failed', problem: { code: 'failed', words: 'other' } })
    await until(() => made.el('title-failed').textContent === 'NymVPN failed')
  })

  it('shows an account id short, the whole in its title, and names the plan data as set aside', async () => {
    const made = page({ state: JSON.stringify({ signedIn: true }) })
    await made.view.start()
    await at(made, 'ready')
    const id = `n1${'abcdefgh'}${'x'.repeat(30)}wxyz`
    made.publishStatus({ phase: 'idle', account: { id } })
    await until(() => made.el('account-id').title === id)
    expect(made.el('account-id').textContent).toBe('n1abcdefgh...wxyz')
    expect(shortAccount('n1short')).toBe('n1short')
    expect(HTML).toMatch(/<dt title="Tickets count against the plan when they are made[^"]*">Plan data set aside<\/dt>/)
  })

  it('says why a sign-in failed and offers it again', async () => {
    const made = page()
    await made.view.start()
    await at(made, 'signed-out')
    made.el('passphrase').value = 'wrong words'
    made.el('signin').fire('submit')
    await until(() => made.el('problem').textContent !== '')
    expect(made.el('problem').textContent).toMatch(/not a NymVPN passphrase/)
    expect(made.screen()).toBe('signed-out')
  })

  it('shows the countries of a tunnel that is already up, until the person picks others', async () => {
    const made = page()
    await made.view.start()
    await at(made, 'signed-out')
    made.el('passphrase').value = FAKE_PASSPHRASE
    made.el('signin').fire('submit')
    await at(made, 'ready')
    await until(() => made.el('exit').children.length > 1)
    const up = { phase: 'connected', entry: { country: 'CH' }, exit: { country: 'NL' } }
    made.publishStatus(up)
    await at(made, 'connected')
    expect([made.el('entry').value, made.el('exit').value]).toEqual(['CH', 'NL'])
    made.el('exit').value = 'CH'
    made.el('exit').fire('change')
    made.publishStatus({ ...up, traffic: { down: 1, up: 1 } })
    await until(() => made.el('data-used').textContent.startsWith('0.0\u00a0MB'))
    expect(made.el('exit').value).toBe('CH')
  })

  it('offers a failed connection again, with the countries, and says the reason once', async () => {
    const made = page()
    await made.view.start()
    await at(made, 'signed-out')
    made.el('passphrase').value = FAKE_PASSPHRASE
    made.el('signin').fire('submit')
    await at(made, 'ready')
    made.el('problem').textContent = 'the exit gateway did not answer'
    made.publishStatus({ phase: 'failed', problem: { code: 'failed', words: 'the exit gateway did not answer' } })
    await at(made, 'failed')
    expect(made.el('failed-words').textContent).toBe('The exit gateway did not answer')
    expect(made.el('problem').textContent).toBe('')
    expect(made.el('choose').hidden).toBe(false)
    expect(made.el('connect').textContent).toBe('Try again')
    made.el('connect').fire('click')
    await until(() => made.launched[0]!.asks.includes('connect'))
  })

  it('shows an account with no plan, and that the sign-in cannot be kept', async () => {
    const made = page({ state: JSON.stringify({ signedIn: true }), fake: { subscribed: false } })
    made.vault.persistent = false
    await made.view.start()
    await at(made, 'no-subscription')
    expect(made.el('unkept').hidden).toBe(false)
  })

  it('pastes through the clipboard and through a paste event without joining words', async () => {
    const made = page()
    made.el('paste').fire('click')
    await until(() => made.el('passphrase').value === 'from the clipboard')
    made.el('passphrase').fire('paste', { clipboardData: { getData: () => 'one\ntwo\r\nthree' } })
    expect(made.el('passphrase').value).toBe('one two three')
  })

  it('says NymVPN is not running when nothing answers', async () => {
    const made = page({}, { channel: { addEventListener () {}, postMessage () {} }, after: (run: () => void) => { setTimeout(run, 1) } })
    await made.view.start()
    expect([made.screen(), made.el('screen-silent').hidden]).toEqual(['silent', false])
  })
})

describe('what the page shows', () => {
  it('says how Orivon comes to offer the tunnel, before and after connecting', () => {
    for (const screen of ['ready', 'connected']) {
      expect(HTML.slice(HTML.indexOf(`id="screen-${screen}"`), HTML.indexOf('</section>', HTML.indexOf(`id="screen-${screen}"`)))).toMatch(/tunnel button beside the address/)
    }
  })

  it('names a screen for every phase', () => {
    const phases = ['signed-out', 'checking', 'no-subscription', 'getting-tickets', 'registering', 'connecting', 'measuring', 'connected', 'idle', 'failed']
    expect(phases.map((phase) => screenOf({ status: { phase } } as any))).toEqual(['signed-out', 'working', 'no-subscription', 'working', 'working', 'working', 'working', 'connected', 'ready', 'failed'])
    expect(screenOf(null)).toBe('silent')
    expect(screenOf({ status: null } as any)).toBe('loading')
  })

  it('words sizes, time left, countries and the passphrase', () => {
    expect(sizeWords(2_500_000_000)).toBe('2.5 GB')
    expect(timeLeftWords('2027-01-22T00:00:00Z', Date.parse('2027-01-20T00:00:00Z'))).toBe('2 days')
    expect(timeLeftWords('2027-01-22T00:00:00Z', Date.parse('2027-01-23T00:00:00Z'))).toBe('Ended')
    expect(countryOptions(undefined, 'exit', undefined)).toEqual([{ value: '', label: 'Any' }])
    expect(tidyPassphrase(' a\t b\n\nc ')).toBe('a b c')
  })
})
