import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { daysLeft, endingTitle, noPlanTitle, payLink } from '../page/src/pay.js'
import { freeCodeOf } from '../page/src/referral.js'
import { differences, plansOf, usdCents } from './plans.live.mjs'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const plans = JSON.parse(read('../plans.json')).plans as Array<{ id: string, months: number, usdCents: number }>

describe('the checkout addresses', () => {
  const link = (more: object) => payLink({ plan: 'P1', signedIn: false, nym: false, code: 'orivon', declined: false, ...more })

  it('makes an account for a person with none', () => {
    expect(link({})).toBe('https://nym.com/checkout-v2/create-account?planId=P1&ref=orivon')
    expect(link({ nym: true })).toBe('https://nym.com/checkout-v2/create-account?planId=P1&pay=nym&ref=orivon')
  })

  it('goes through the sign-in of nym.com for an account that exists', () => {
    expect(link({ signedIn: true })).toBe('https://nym.com/account/login?redirect=%2Fcheckout-v2%2Fpurchase%3FplanId%3DP1&ref=orivon')
    expect(link({ signedIn: true, nym: true })).toBe('https://nym.com/account/login?redirect=%2Fcheckout-v2%2Fpurchase%3FplanId%3DP1%26pay%3Dnym&ref=orivon')
  })

  it('carries no referral code when there is none or the person refuses it', () => {
    for (const more of [{ code: null }, { declined: true }]) {
      expect(link(more)).not.toContain('ref=')
      expect(link({ ...more, signedIn: true })).not.toContain('ref=')
    }
  })
})

describe('the end of a plan', () => {
  const now = Date.parse('2027-01-10T00:00:00Z')

  it('is named when 7 days or fewer are left', () => {
    expect(daysLeft({ active: true, until: '2027-01-13T00:00:00Z' }, now)).toBe(3)
    expect(daysLeft({ active: true, until: '2027-01-13T23:00:00Z' }, now)).toBe(3)
    expect(daysLeft({ active: true, until: '2027-01-10T01:00:00Z' }, now)).toBe(1)
    expect(daysLeft({ active: true, until: '2027-01-17T00:00:00Z' }, now)).toBe(7)
    expect(daysLeft({ active: true, until: '2027-01-18T00:00:00Z' }, now)).toBeUndefined()
    expect(daysLeft(null, now)).toBeUndefined()
    expect([endingTitle(1), endingTitle(3)]).toEqual(['Your plan ends in 1 day', 'Your plan ends in 3 days'])
    expect(noPlanTitle({ until: '2027-01-09T00:00:00Z' }, now)).toBe('Your plan has ended')
    expect(noPlanTitle(null, now)).toBe('No active plan')
  })
})

describe('the plans and the free code', () => {
  it('are on the page as plans.json has them', () => {
    const html = read('../page/gui.html')
    for (const { months, usdCents: cents } of plans) {
      expect(html).toMatch(new RegExp(`id="plan-${months}" value="${months}"[^>]*>\\s*<span class="plan-name">[^<]+</span>\\s*<span class="plan-price">\\$${cents / 100}<`))
    }
  })

  it('takes only a free code that is one', () => {
    expect(freeCodeOf({ freeCode: 'ABC-1' })).toBe('ABC-1')
    for (const freeCode of [null, '', 'a b', 5]) expect(freeCodeOf({ freeCode })).toBeNull()
  })

  it('reads the plans from the page of nym.com and says what differs', () => {
    const theirs = plans.map((plan) => ({ id: plan.id, duration_months: plan.months, prices: [{ currency: 'eur', discounted_price: 1 }, { currency: 'usd', discounted_price: plan.usdCents }] }))
    const html = `<script>push("{\\"plans\\":${JSON.stringify(theirs).replaceAll('"', '\\"')}}")</script>`
    expect(differences(plans, plansOf(html))).toEqual([])
    expect(usdCents(theirs[0]!.prices)).toBe(800)
    theirs[0]!.prices[1]!.discounted_price = 900
    expect(differences(plans, theirs)).toEqual(['1 months: 900 US cents, plans.json says 800'])
    expect(() => plansOf('<html></html>')).toThrow(/no plans/)
  })
})
