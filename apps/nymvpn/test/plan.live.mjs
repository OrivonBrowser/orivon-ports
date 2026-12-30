// Says whether Nym still has the plan of plan.json. It reads https://nym.com/pricing once, or a copy of that page saved in the
// file it is given. The suite never runs it: `node test/plan.live.mjs [page.html]`.

import { readFileSync } from 'node:fs'

const PAGE = 'https://nym.com/pricing'

/** The plans in the page: an array written as escaped JSON after `"plans":`. */
function plansOf (html) {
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

/** The plan `id` as the page has it, or undefined. */
export const planIn = (html, id) => plansOf(html).find((plan) => plan.id === id)

if (import.meta.main) {
  const ours = JSON.parse(readFileSync(new URL('../plan.json', import.meta.url), 'utf8')).plan
  const html = process.argv[2] === undefined ? await (await fetch(PAGE)).text() : readFileSync(process.argv[2], 'utf8')
  const theirs = planIn(html, ours.id)
  const same = theirs?.duration_months === ours.months
  console.log(same ? 'plan.json matches nym.com' : theirs === undefined ? `Nym has no plan ${ours.id}` : `${ours.id} is of ${theirs.duration_months} months, plan.json says ${ours.months}`)
  process.exitCode = same ? 0 : 1
}
