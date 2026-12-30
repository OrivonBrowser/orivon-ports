import { afterEach, describe, expect, it } from 'vitest'
import { savedKey } from '../page/src/words.js'
import { FAKE_ID, FAKE_PASSPHRASE, FAKE_WORDS } from './fake-program.mjs'
import { at, page, stopPrograms } from './page.js'
import { until } from './harness.js'

afterEach(stopPrograms)

function store () {
  const kept = new Map<string, string>()
  return { kept, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } }
}

const signedIn = JSON.stringify({ signedIn: true })

describe('the words of an account made for the person', () => {
  it('are shown until the person has saved them, and never stored', async () => {
    const storage = store()
    const made = page({ state: signedIn, fake: { made: true } }, { storage })
    await made.view.start()
    await at(made, 'ready')
    await until(() => made.el('words-list').children.length === 24)
    expect(made.el('words-card').hidden).toBe(false)
    expect(made.el('words-list').children.map((item: any) => item.textContent).join(' ')).toBe(FAKE_WORDS)
    made.el('words-copy').fire('click')
    await until(() => made.copied.length === 1)
    expect(made.copied).toEqual([FAKE_WORDS])

    made.el('words-saved').fire('click')
    expect(made.el('words-card').hidden).toBe(true)
    expect(made.el('words-list').children).toEqual([])
    expect([...storage.kept]).toEqual([[savedKey(FAKE_ID), 'yes']])

    expect(made.el('show-words').hidden).toBe(false)
    made.el('show-words').fire('click')
    await until(() => made.el('words-list').children.length === 24)
    expect(made.el('words-saved').textContent).toBe('Hide the words')
    made.el('words-saved').fire('click')
    expect(made.el('words-list').children).toEqual([])

    made.el('signout').fire('click')
    expect(made.el('confirm-words').hidden).toBe(false)
  })

  it('are not put in front of a person who gave them, who can still ask for them', async () => {
    const made = page()
    await made.view.start()
    await at(made, 'signed-out')
    made.el('passphrase').value = FAKE_PASSPHRASE
    made.el('signin').fire('submit')
    await at(made, 'ready')
    expect([made.el('words-card').hidden, made.el('show-words').hidden, made.el('confirm-words').hidden]).toEqual([true, false, false])
    expect(made.launched[0]!.asks).not.toContain('words')
    made.el('show-words').fire('click')
    await until(() => made.el('words-list').children.length === 24)
    expect(made.el('words-saved').textContent).toBe('Hide the words')
  })

  it('are said to be missing for an account signed in to before they were kept', async () => {
    const made = page({ state: signedIn, fake: { wordless: true } })
    await made.view.start()
    await at(made, 'ready')
    made.el('show-words').fire('click')
    await until(() => made.el('words-problem').textContent !== '')
    expect(made.el('words-problem').textContent).toBe('NymVPN does not have the words of this account.')
  })
})
