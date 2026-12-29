// The plan card, and the wait for a plan that is on its way, paid in another tab or by a code Nym took: the account is read
// again when this page is seen and every 30 s while it is visible, for an hour at most.

import catalogue from '../../plans.json' with { type: 'json' }
import { shortAccount } from './gui-view.js'
import { daysLeft, endingTitle, noPlanTitle, payLink } from './pay.js'

export const POLL_MS = 30_000
export const WAIT_LIMIT_MS = 60 * 60_000

const WAITING = 'Waiting for your payment. This page checks by itself.'
const CODE_TAKEN = 'Nym is turning your plan on. This page checks by itself.'
const NO_PLAN = 'Redeem a code or choose a plan below. Either goes on this account.'

export function bindPlan ({ document, el, code, now, after, refresh, changed }) {
  let declined = false
  let account = null
  let subscription = null
  let waiting
  let polling = false
  let asking = false

  const chosen = () => catalogue.plans.find((plan) => el(`plan-${plan.months}`).checked) ?? catalogue.plans.find((plan) => plan.months === 12)

  function links () {
    for (const [id, nym] of [['pay-link', false], ['nym-link', true]]) {
      el(id).href = payLink({ plan: chosen().id, signedIn: account !== null, nym, code, declined })
    }
  }

  const expired = () => now() - waiting.since > WAIT_LIMIT_MS

  async function check () {
    if (asking || document.visibilityState === 'hidden') return
    asking = true
    await refresh()
    asking = false
  }

  function poll () {
    if (polling) return
    polling = true
    after(async () => {
      polling = false
      if (waiting === undefined) return
      if (expired()) {
        waiting = undefined
        return changed()
      }
      await check()
      poll()
    }, POLL_MS)
  }

  function wait (code) {
    if (account === null) return
    waiting = { since: now(), until: subscription?.until, code }
    changed()
    poll()
  }

  const paid = () => { wait(false) }

  for (const id of ['pay-link', 'nym-link']) {
    el(id).addEventListener('click', paid)
    el(id).addEventListener('auxclick', paid)
  }
  for (const plan of catalogue.plans) el(`plan-${plan.months}`).addEventListener('change', links)
  document.addEventListener('visibilitychange', () => {
    if (waiting !== undefined && !expired()) void check()
  })

  return {
    get waiting () { return waiting !== undefined },
    /** Nym took a code and the plan is not on yet. */
    get coded () { return waiting?.code === true },

    codeTaken () {
      wait(true)
      void check()
    },

    decline (next) {
      declined = next
      links()
    },

    /** Draws the card, the waiting line and what stands under them, for `screen` and its `status`. */
    show (screen, status) {
      const signedIn = screen !== 'signed-out' && typeof status?.account?.id === 'string'
      account = signedIn ? status.account.id : null
      subscription = status?.subscription ?? null
      const renewed = subscription?.active === true && subscription.until !== waiting?.until
      if (waiting !== undefined && (screen === 'signed-out' || (renewed && screen !== 'no-subscription'))) waiting = undefined

      const days = screen === 'ready' || screen === 'connected' ? daysLeft(subscription, now()) : undefined
      const offered = screen === 'signed-out' || screen === 'no-subscription' || days !== undefined
      const coded = waiting?.code === true
      el('plan-card').hidden = !offered || coded
      el('title-plan').textContent = days === undefined ? 'Choose a plan' : endingTitle(days)
      el('title-no-subscription').textContent = coded ? 'Your code was accepted' : noPlanTitle(subscription, now())
      el('no-plan-words').textContent = coded ? CODE_TAKEN : NO_PLAN
      el('pay-account').hidden = account === null
      el('pay-account').textContent = account === null ? '' : `Pay for account ${shortAccount(account)}`
      el('after-paying').hidden = screen !== 'signed-out'

      const noPlan = screen === 'no-subscription'
      el('after-plan').hidden = !(noPlan || waiting !== undefined)
      el('check-again').hidden = el('tunnel-note').hidden = !noPlan
      el('waiting').textContent = waiting === undefined || coded ? '' : WAITING
      links()
    }
  }
}
