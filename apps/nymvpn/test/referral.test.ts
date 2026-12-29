import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bindReferral, DECLINED_KEY, DISCLOSURE, pricingLink, referralCode } from '../page/src/referral.js'

const index = readFileSync(new URL('../page/index.html', import.meta.url), 'utf8')

function bind (code: string | null, storage?: any) {
  let change = () => {}
  const disclosure = { hidden: true }
  const words = { textContent: '' }
  const declined = { checked: false, addEventListener: (_type: string, listener: () => void) => { change = listener } }
  const shown: string[] = []
  bindReferral({ code, disclosure, words, declined, storage, show: (url: string) => { shown.push(url) } })
  return { disclosure, words, declined, shown, set (checked: boolean) { declined.checked = checked; change() } }
}

describe('the referral', () => {
  it('is Orivon\'s own code in the file as it is shipped, on the link and said beside it', () => {
    const config = JSON.parse(readFileSync(new URL('../referral.json', import.meta.url), 'utf8'))
    const made = bind(referralCode(config))
    expect(made.shown).toEqual(['https://nym.com/pricing?ref=orivon'])
    expect(made.disclosure.hidden).toBe(false)
  })

  it('leaves the link plain and says nothing with no code', () => {
    const made = bind(null)
    expect(made.shown).toEqual(['https://nym.com/pricing'])
    expect(made.disclosure.hidden).toBe(true)
  })

  it('takes only a code that is one', () => {
    expect(referralCode({ code: 'aB_9-x' })).toBe('aB_9-x')
    for (const code of ['', 'a b', 'x&ref=y', 'a'.repeat(65), 5]) expect(referralCode({ code })).toBeNull()
  })

  it('says who earns, and the switch takes the code off and is remembered', () => {
    const kept = new Map<string, string>()
    const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } }
    const made = bind('CODE1', storage)
    expect(made.words.textContent).toBe(DISCLOSURE)
    expect(made.disclosure.hidden).toBe(false)
    made.set(true)
    expect(made.shown).toEqual(['https://nym.com/pricing?ref=CODE1', 'https://nym.com/pricing'])
    expect(kept.get(DECLINED_KEY)).toBe('yes')
    expect(bind('CODE1', storage).shown).toEqual(['https://nym.com/pricing'])
    expect(pricingLink('CODE1', false)).toBe('https://nym.com/pricing?ref=CODE1')
  })

  it('says which plans earn, how long the code stays and that the switch comes first', () => {
    for (const words of ['half of the price of a 1-month, 1-year or 2-year plan', 'you pay the same', '30 days', 'replaces a friend\'s code', 'before you open the link', 'does not undo']) expect(DISCLOSURE).toContain(words)
  })

  it('has a link on the site\'s page that names no code until the script writes it, and words that are not small', () => {
    expect(index).toContain('<a id="get" class="button primary" href="https://nym.com/pricing" target="_blank" rel="noreferrer">Get NymVPN</a>')
    expect(index).not.toMatch(/<small|class="muted"[^>]*id="disclosure/)
  })
})
