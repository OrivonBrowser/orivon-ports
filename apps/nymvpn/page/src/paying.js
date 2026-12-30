// The payment screen: Nym's own page, the account it makes taken over as it is made, and the wait for the plan.

import { createCheckout } from './checkout.js'
import { problemWords } from './gui-view.js'
import { daysLeft, endingTitle, PAY, payTitle, SIGN_IN_AND_PAY, withCode } from './pay.js'

export const POLL_MS = 30_000
export const NEAR_MS = 10_000
export const WAIT_LIMIT_MS = 60 * 60_000
export const AGAIN_MS = 5_000
const AGAIN_AT_MOST_MS = 60_000

/** Where nym.com goes once a payment is on its way. */
const PAID = /\/checkout-v2\/(?:payment-status|secure-passphrase)/

const NOT_YET = 'NymVPN could not sign in to the account of Nym\'s page yet. It tries again by itself.'
const KEEP = 'Your account was made on Nym\'s page. Keep the 24 words Nym shows you.'
const OTHER = 'Nym\'s page is signed in to another account than NymVPN. To use that one, sign out below: NymVPN then signs in to it.'

/** Refusals that may pass by themselves. */
const PASSING = ['offline', 'silent', 'unknown-account']
const FAILED = 'Nym\'s payment page did not open. Check your connection. If NymVPN is the tunnel of the whole browser, turn it off in the tunnel button first: without a plan it opens no page.'
const UNSUPPORTED = 'Nym\'s payment page cannot be shown here, because NymVPN may not show websites. You can allow it in Integrations, or pay in a tab.'

/** Stands for the page while NymVPN signs in to an account that waited, before Nym's page opens for it. */
const WAITING = Symbol('waiting')

/** Hosts a pressed link of this page may open a tab at (`https.connect` in orivon.json). */
const IN_A_TAB = ['nym.com', 'nymvpn.com']

/**
 * `login({ passphrase, made })` and `words()` ask the program, `refresh()` has it read the account again; `changed` draws the
 * page again.
 */
export function bindPaying ({ document, el, now, after, login, words, refresh, changed }) {
  // `undefined` while the page is closed, else the id of the account it stands for, null for none.
  let shownFor
  let account = null
  let subscription = null
  let wordsKnown = false
  let renewing
  let typing = false
  let adopting = false
  // Another account Nym's page was signed in to beside the one in use: taken over once that one is signed out.
  let other = null
  // The words of an account NymVPN was refused for good.
  let refused
  let pause = AGAIN_MS
  // Counts the accounts taken over: what comes of one after the page has closed is dropped.
  let attempt = 0
  let near = false
  let since = 0
  let checked = 0
  let polling = false
  let asking = false
  // Counts openings: words read for one that has gone by are dropped.
  let turn = 0

  const checkout = createCheckout({ document, frame: el('pay-frame'), after, state, seen, popup })

  function state (name) {
    el('pay-cover').hidden = name !== 'opening'
    el('pay-failed').hidden = name === 'opening' || name === 'shown'
    el('pay-failed-words').textContent = name === 'failed' ? FAILED : name === 'unsupported' ? UNSUPPORTED : ''
    el('pay-again').hidden = name !== 'failed'
    el('pay-frame').hidden = name === 'failed' || name === 'unsupported'
  }

  function popup (address) {
    let url
    try {
      url = new URL(address)
    } catch {}
    const page = url?.protocol === 'https:' && IN_A_TAB.includes(url.hostname) ? withCode(url.href) : undefined
    el('pay-window').hidden = false
    el('pay-window-words').textContent = page === undefined ? 'That opens a window of its own, which works only in a tab. Afterwards, sign in here with the 24 words Nym gives you.' : 'That page opens in a tab.'
    el('pay-window-link').textContent = page === undefined ? 'Pay in a tab' : `Open ${url.hostname}`
    el('pay-window-link').href = page ?? (account === null ? PAY : SIGN_IN_AND_PAY)
  }

  async function check () {
    if (asking || adopting || document.visibilityState === 'hidden') return
    asking = true
    checked = now()
    await refresh()
    asking = false
  }

  function poll () {
    if (polling || now() - since > WAIT_LIMIT_MS) return
    polling = true
    after(async () => {
      polling = false
      if (shownFor === undefined || account === null || now() - since > WAIT_LIMIT_MS) return
      if (near || now() - checked >= POLL_MS) await check()
      poll()
    }, NEAR_MS)
  }

  function seen (found, path) {
    const arrived = PAID.test(path)
    if (arrived && !near) {
      since = now()
      if (account !== null) void check()
    }
    near = arrived
    if (adopting || found === null) return
    other = account !== null && found.id !== account ? found : null
    el('pay-note').textContent = other === null ? '' : OTHER
    if (other !== null || (account !== null && wordsKnown) || renewing !== undefined || found.words === refused) return
    void adopt(found)
  }

  /** Signs NymVPN in to the account nym.com's page is signed in to, or was before the one in use here was signed out. */
  async function adopt (found) {
    const mine = ++attempt
    adopting = true
    const reply = await login({ passphrase: found.words, made: found.made })
    if (mine !== attempt) return changed()
    if (!reply.ok) {
      const passing = PASSING.includes(reply.code)
      if (!passing) refused = found.words
      el('pay-problem').textContent = !passing ? `NymVPN could not sign in to the account of Nym's page. ${problemWords(reply)}` : found.made ? `${NOT_YET} ${KEEP}` : NOT_YET
      return after(() => {
        if (mine !== attempt) return
        adopting = false
        pause = Math.min(pause * 2, AGAIN_AT_MOST_MS)
        // One that waited for a sign-out is kept nowhere else.
        if (shownFor === WAITING && passing) other = found
        changed()
      }, passing ? pause : 0)
    }
    pause = AGAIN_MS
    el('pay-problem').textContent = ''
    if (shownFor !== WAITING) {
      shownFor = found.id
      wordsKnown = true
    }
    since = now()
    adopting = false
    changed()
    if (shownFor !== undefined) void check()
  }

  async function open () {
    const mine = ++turn
    shownFor = account
    since = now()
    near = false
    el('pay-note').textContent = ''
    el('pay-window').hidden = true
    state('opening')
    let known = null
    if (account !== null) {
      known = { id: account, words: await words() }
      if (mine !== turn) return
    }
    wordsKnown = typeof known?.words === 'string'
    checkout.open(known)
    // A payment made before may have arrived since.
    if (account !== null) void check()
  }

  function close () {
    if (shownFor === undefined) return
    turn += 1
    attempt += 1
    adopting = false
    shownFor = undefined
    refused = undefined
    el('pay-problem').textContent = ''
    typing = false
    checkout.close()
  }

  el('pay-again').addEventListener('click', () => { if (!checkout.again()) void open() })
  el('renew').addEventListener('click', () => {
    renewing = subscription?.until ?? null
    changed()
  })
  el('renew-back').addEventListener('click', () => {
    renewing = undefined
    changed()
  })
  el('have-account').addEventListener('click', () => {
    typing = !typing
    changed()
    if (typing) el('passphrase').focus()
  })
  document.addEventListener('visibilitychange', () => {
    if (shownFor !== undefined && account !== null) void check()
  })

  return {
    /** Nym's page stands on the screen. */
    get open () { return shownFor !== undefined },

    /**
     * Whether Nym's page stays as it is for `next`, the screen `status` calls for: money may be on its way in it, and the program
     * reads, connects and fails beside it. It goes for a plan that is on, and for a sign-out.
     */
    holds (next, status) {
      if (shownFor === undefined || !['working', 'failed'].includes(next) || status.phase === 'signing-out') return false
      return status.phase === 'checking' || renewing !== undefined || status.subscription?.active !== true
    },

    /** Draws the payment screen, or the card that leads to it, for `screen` and its `status`. */
    show (screen, status) {
      account = screen !== 'signed-out' && typeof status?.account?.id === 'string' ? status.account.id : null
      subscription = status?.subscription ?? null
      const running = screen === 'ready' || screen === 'connected'
      if (renewing !== undefined && (!running || subscription?.until !== renewing)) renewing = undefined
      const days = running ? daysLeft(subscription, now()) : undefined
      const shown = screen === 'signed-out' || screen === 'no-subscription' || renewing !== undefined

      el('main').className = shown ? 'paying' : ''
      el('pay').hidden = !shown
      el('renew-card').hidden = days === undefined || renewing !== undefined
      el('title-renew').textContent = days === undefined ? '' : endingTitle(days)
      el('title-pay').textContent = days === undefined ? payTitle(subscription, now()) : endingTitle(days)
      el('pay-words').textContent = account === null
        ? 'Pay on Nym\'s page. NymVPN then signs in by itself.'
        : 'Pay on Nym\'s page. The plan goes on this account and turns on by itself.'
      el('renew-back').hidden = renewing === undefined
      el('have-account').hidden = account !== null
      el('have-account').textContent = typing ? 'Close' : 'I have an account'
      el('signin-card').hidden = !(shown && account === null && typing)
      el('after-paying').hidden = account === null
      el('pay-link').href = account === null ? PAY : SIGN_IN_AND_PAY

      if (!shown) {
        // Kept over a sign-out alone, which is what it waits for.
        if (status?.phase !== 'signing-out') other = null
        return close()
      }
      if (account !== null) poll()
      // While an account is taken over, what is read passes through states in between.
      if (adopting || shownFor === account) return
      if (account === null && other !== null) {
        const found = other
        other = null
        shownFor = WAITING
        checkout.close()
        state('opening')
        return void adopt(found)
      }
      void open()
    }
  }
}
