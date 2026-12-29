// The two checkout addresses on nym.com, and what a plan's end says.

const SITE = 'https://nym.com'
export const WARN_DAYS = 7
const DAY_MS = 24 * 60 * 60_000

/** `plan` is an id of plans.json. `nym` pays with the NYM token. `code` is the referral code or null. */
export function payLink ({ plan, signedIn, nym, code, declined }) {
  const query = `planId=${encodeURIComponent(plan)}${nym ? '&pay=nym' : ''}`
  const ref = code === null || declined ? '' : `&ref=${encodeURIComponent(code)}`
  if (!signedIn) return `${SITE}/checkout-v2/create-account?${query}${ref}`
  return `${SITE}/account/login?redirect=${encodeURIComponent(`/checkout-v2/purchase?${query}`)}${ref}`
}

/** Whole days left of a running plan when there are 7 or fewer, otherwise undefined. */
export function daysLeft (subscription, now) {
  const left = Date.parse(subscription?.until) - now
  if (subscription?.active !== true || !(left > 0) || left > WARN_DAYS * DAY_MS) return undefined
  // Counted as "Time left on the plan" counts them, so the two never differ.
  return Math.max(1, Math.floor(left / DAY_MS))
}

export const endingTitle = (days) => `Your plan ends in ${days} ${days === 1 ? 'day' : 'days'}`

export const noPlanTitle = (subscription, now) => Date.parse(subscription?.until) <= now ? 'Your plan has ended' : 'No active plan'
