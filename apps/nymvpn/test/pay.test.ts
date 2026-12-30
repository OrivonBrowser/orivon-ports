import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { daysLeft, endingTitle, PAY, payTitle } from '../page/src/pay.js'
import { planIn } from './plan.live.mjs'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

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
    expect(payTitle({ until: '2027-01-09T00:00:00Z' }, now)).toBe('Your plan has ended')
    expect(payTitle(null, now)).toBe('Get NymVPN')
  })
})

describe('Orivon\'s code', () => {
  it('is one a link can carry, and is in every link of both pages', () => {
    const { code } = JSON.parse(read('../referral.json'))
    expect(code).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
    expect(PAY.endsWith(`&ref=${code}`)).toBe(true)
    for (const path of ['../page/index.html', '../page/gui.html']) {
      const links = [...read(path).matchAll(/href="(https:\/\/nym\.com[^"]*)"/g)].map((match) => match[1]!)
      expect(links.length, path).toBeGreaterThan(0)
      for (const link of links) expect(new URL(link).searchParams.get('ref'), `${path}: ${link}`).toBe(code)
      expect(read(path)).toMatch(/Orivon earns half of the price of your plan, and you pay the same/)
    }
  })
})

describe('the plan the page opens on', () => {
  const ours = JSON.parse(read('../plan.json')).plan

  it('is found in the page of nym.com by its id, with its length', () => {
    const theirs = [{ id: 'other', duration_months: 1, prices: [{ x: 1 }] }, { id: ours.id, duration_months: ours.months, prices: [] }]
    const html = `<script>push("{\\"plans\\":${JSON.stringify(theirs).replaceAll('"', '\\"')}}")</script>`
    expect(planIn(html, ours.id)).toMatchObject({ duration_months: ours.months })
    expect(planIn(html, 'gone')).toBeUndefined()
    expect(() => planIn('<html></html>', ours.id)).toThrow(/no plans/)
  })
})
