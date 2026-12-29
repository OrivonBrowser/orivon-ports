// The referral code of the links to nym.com, the words that say what it does, the switch that takes it off, and the free
// code of the free offer.

export const PRICING = 'https://nym.com/pricing'
export const DISCLOSURE = 'Payment links carry Orivon\'s referral code. Orivon earns half of the price of a 1-month, 1-year or 2-year plan, and you pay the same. ' +
  'nym.com keeps the code for 30 days, and it replaces a friend\'s code there. To leave it out, switch it off before you open the link; later does not undo it.'
export const DECLINED_KEY = 'nymvpn-no-referral'

const CODE = /^[A-Za-z0-9_-]{1,64}$/

/** `config` is referral.json. */
export function referralCode (config) {
  return typeof config?.code === 'string' && CODE.test(config.code) ? config.code : null
}

/** A free code of referral.json, or null when none is offered. Anyone can read it: it is one code for everybody. */
export function freeCodeOf (config) {
  return typeof config?.freeCode === 'string' && CODE.test(config.freeCode) ? config.freeCode : null
}

export function pricingLink (code, declined) {
  return code === null || declined ? PRICING : `${PRICING}?ref=${encodeURIComponent(code)}`
}

/** Keeps the address in step with the switch. It only writes the address down: nothing is fetched or opened. */
export function bindReferral ({ code, disclosure, words, declined, storage, show }) {
  const kept = () => {
    try {
      return storage?.getItem(DECLINED_KEY) === 'yes'
    } catch {
      return false
    }
  }
  disclosure.hidden = code === null
  words.textContent = DISCLOSURE
  declined.checked = kept()
  const update = () => { show(pricingLink(code, declined.checked), declined.checked) }
  declined.addEventListener('change', () => {
    try {
      storage?.setItem(DECLINED_KEY, declined.checked ? 'yes' : 'no')
    } catch {}
    update()
  })
  update()
}
