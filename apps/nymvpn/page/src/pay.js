// The addresses of Nym's payment page, each with Orivon's code, and what a plan's end says.

import catalogue from '../../plan.json' with { type: 'json' }
import referral from '../../referral.json' with { type: 'json' }

export const SITE = 'https://nym.com'
export const WARN_DAYS = 7
const DAY_MS = 24 * 60 * 60_000

const PURCHASE = `/checkout-v2/purchase?planId=${encodeURIComponent(catalogue.plan.id)}`
const REF = `ref=${encodeURIComponent(referral.code)}`

/** The payment page. It makes an account by itself when the person pays and is signed in to none. */
export const PAY = `${SITE}${PURCHASE}&${REF}`

/** The sign-in of nym.com, which goes on to the payment page: for an account whose words are not known here. */
export const SIGN_IN_AND_PAY = `${SITE}/account/login?redirect=${encodeURIComponent(PURCHASE)}&${REF}`

/** `address` with Orivon's code, when it is a page of nym.com. */
export function withCode (address) {
  const url = new URL(address)
  if (url.origin === SITE) url.searchParams.set('ref', referral.code)
  return url.href
}

/** Whole days left of a running plan when there are 7 or fewer, otherwise undefined. */
export function daysLeft (subscription, now) {
  const left = Date.parse(subscription?.until) - now
  if (subscription?.active !== true || !(left > 0) || left > WARN_DAYS * DAY_MS) return undefined
  // Counted as "Time left on the plan" counts them, so the two never differ.
  return Math.max(1, Math.floor(left / DAY_MS))
}

export const endingTitle = (days) => `Your plan ends in ${days} ${days === 1 ? 'day' : 'days'}`

export const payTitle = (subscription, now) => Date.parse(subscription?.until) <= now ? 'Your plan has ended' : 'Get NymVPN'
