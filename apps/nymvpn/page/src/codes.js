// The free offer and the code box. A code is read from its box or from the build, sent once, and kept nowhere.

export const FREE_TAKEN_KEY = 'nymvpn-free-taken'

const WORDS = {
  'bad-code': 'Nym did not accept this code. Check it for typing mistakes; it may also be used up.',
  offline: 'Nym did not answer. Try again: your code is not lost.',
  'device-limit': 'This account already has its full number of devices. Remove one on nym.com, then try again.'
}

/** `redeem(code)` asks the program; `after` reads the view again, told whether the code was taken. */
export function bindCodes ({ el, kept, freeCode, redeem, after }) {
  let busy = false

  async function send (code, problemId) {
    if (busy) return undefined
    busy = true
    el('free-button').disabled = el('redeem-button').disabled = true
    el('free-problem').textContent = el('code-problem').textContent = ''
    el('problem').textContent = el('notice').textContent = ''
    const reply = await redeem(code)
    busy = false
    el('free-button').disabled = el('redeem-button').disabled = false
    if (!reply.ok) el(problemId).textContent = WORDS[reply.code] ?? (reply.words || 'Something went wrong.')
    return reply
  }

  el('code-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const code = el('code').value.replace(/\s+/g, '')
    if (code === '') return el('code').focus()
    const reply = await send(code, 'code-problem')
    if (reply?.ok) el('code').value = ''
    if (reply !== undefined) await after(reply.ok)
  })

  el('free-button').addEventListener('click', async () => {
    const reply = await send(freeCode, 'free-problem')
    if (reply === undefined) return
    if (reply.code === 'bad-code') {
      kept.set(FREE_TAKEN_KEY)
      el('free-problem').textContent = ''
      el('notice').textContent = 'All the free places are taken.'
    }
    await after(reply.ok)
  })

  return {
    /** `coded`: a code was taken and its plan is on its way, so none is asked for. */
    show (screen, coded = false) {
      el('free-card').hidden = !(screen === 'signed-out' && freeCode !== null && !kept.has(FREE_TAKEN_KEY))
      el('code-card').hidden = coded || !(screen === 'signed-out' || screen === 'no-subscription')
    }
  }
}
