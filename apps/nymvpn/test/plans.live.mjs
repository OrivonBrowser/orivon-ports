// Says how Nym's plans differ from plans.json. It reads https://nym.com/pricing once, or a copy of that page saved in the
// file it is given. The suite never runs it: `node test/plans.live.mjs [page.html]`.

import { readFileSync } from 'node:fs'

const PAGE = 'https://nym.com/pricing'

/** The plans in the page: an array written as escaped JSON after `"plans":`. */
export function plansOf (html) {
  const text = html.replaceAll('\\"', '"')
  for (let at = text.indexOf('"plans":['); at !== -1; at = text.indexOf('"plans":[', at + 1)) {
    const start = text.indexOf('[', at)
    let depth = 0
    for (let end = start; end < text.length; end++) {
      if (text[end] === '[') depth += 1
      if (text[end] !== ']' || --depth > 0) continue
      try {
        const plans = JSON.parse(text.slice(start, end + 1))
        if (plans.some((plan) => typeof plan?.id === 'string' && plan.duration_months > 0)) return plans
      } catch {}
      break
    }
  }
  throw new Error('no plans found in the page: its shape has changed')
}

/** What a person pays in US cents: the page gives each currency's price in cents, before and after Nym's own discount. */
export function usdCents (prices) {
  const found = Array.isArray(prices) ? prices.find((price) => price?.currency === 'usd') : undefined
  return Number.isInteger(found?.discounted_price) ? found.discounted_price : undefined
}

export function differences (ours, theirs) {
  const lines = []
  for (const plan of theirs) {
    const mine = ours.find((p) => p.months === plan.duration_months)
    if (mine === undefined) {
      lines.push(`Nym has a plan of ${plan.duration_months} months that plans.json lacks: ${plan.id}`)
      continue
    }
    if (mine.id !== plan.id) lines.push(`${mine.months} months: id is ${plan.id}, plans.json says ${mine.id}`)
    const cents = usdCents(plan.prices)
    if (cents === undefined) lines.push(`${mine.months} months: no USD price read from ${JSON.stringify(plan.prices)}`)
    else if (cents !== mine.usdCents) lines.push(`${mine.months} months: ${cents} US cents, plans.json says ${mine.usdCents}`)
  }
  for (const mine of ours) {
    if (!theirs.some((plan) => plan.duration_months === mine.months)) lines.push(`plans.json has ${mine.months} months, Nym does not`)
  }
  return lines
}

if (import.meta.main) {
  const ours = JSON.parse(readFileSync(new URL('../plans.json', import.meta.url), 'utf8')).plans
  let html
  if (process.argv[2] === undefined) {
    const response = await fetch(PAGE)
    if (!response.ok) throw new Error(`${PAGE} answered ${response.status}`)
    html = await response.text()
  } else {
    html = readFileSync(process.argv[2], 'utf8')
  }
  const lines = differences(ours, plansOf(html))
  console.log(lines.length === 0 ? 'plans.json matches nym.com' : lines.join('\n'))
  process.exitCode = lines.length === 0 ? 0 : 1
}
