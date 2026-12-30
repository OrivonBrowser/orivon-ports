// The 24 words of the account in use. Those of one made for the person open by themselves until they are saved. They are asked for when their card opens and leave the document
// when it closes.

export const savedKey = (id) => `nymvpn-words-saved-${id}`

const listOf = (words) => (Array.isArray(words) ? words : String(words ?? '').split(/\s+/)).filter(Boolean)

/** `read()` asks the program; `changed` draws the page again. */
export function bindWords ({ document, el, kept, clipboard, say, read, changed }) {
  let id
  let asked = false
  let words
  let loading = false
  let failed = false
  // Counts openings: an answer for a card that has closed since is dropped.
  let opening = 0

  function close () {
    opening += 1
    words = undefined
    loading = failed = false
    el('words-list').replaceChildren()
    el('words-problem').textContent = ''
  }

  async function load () {
    const mine = opening
    loading = true
    const reply = await read()
    if (mine !== opening) return
    loading = false
    const list = reply.ok ? listOf(reply.words) : []
    if (list.length === 0) {
      failed = true
      el('words-problem').textContent = reply.ok ? 'NymVPN does not have the words of this account.' : 'NymVPN could not read your words.'
    } else {
      words = list
      el('words-list').replaceChildren(...list.map((word) => {
        const item = document.createElement('li')
        item.textContent = word
        return item
      }))
    }
    changed()
  }

  el('words-saved').addEventListener('click', () => {
    kept.set(savedKey(id))
    asked = false
    changed()
  })
  el('words-copy').addEventListener('click', async () => {
    if (words === undefined) return
    try {
      await clipboard.writeText(words.join(' '))
      say('Words copied.')
    } catch {
      document.getSelection?.()?.selectAllChildren(el('words-list'))
      say('Press Ctrl+C (Command+C on a Mac) to copy the words.')
    }
  })
  el('words-retry').addEventListener('click', () => {
    close()
    changed()
  })
  el('show-words').addEventListener('click', () => {
    asked = true
    close()
    changed()
    el('words-saved').focus?.()
  })

  return {
    /** `account` is the signed-in account of the status, or null. `quiet`: the card opens only when it is asked for. */
    show (account, quiet = false) {
      const next = typeof account?.id === 'string' ? account.id : undefined
      if (next !== id) {
        if (id !== undefined) close()
        id = next
        asked = false
      }
      // A person who gave the words has them.
      const saved = account?.made !== true || kept.has(savedKey(id))
      const open = id !== undefined && (asked || (!saved && !quiet))
      if (!open && (words !== undefined || loading || failed)) close()
      el('words-card').hidden = !open
      el('show-words').hidden = id === undefined || open
      el('confirm-words').hidden = id === undefined
      el('words-saved').textContent = saved ? 'Hide the words' : 'I have saved them'
      el('words-copy').hidden = words === undefined
      el('words-retry').hidden = !failed
      if (open && words === undefined && !loading && !failed) void load()
    }
  }
}
