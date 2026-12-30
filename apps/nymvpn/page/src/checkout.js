// Nym's own payment page, shown inside the settings page in a <webview>: a page of its own, with nothing of Orivon in it.
//
// nym.com keeps the sign-in of a tab in that tab's own storage, under AUTH, as the account's words and address. So an account
// used here is put there before the payment page loads, and the page opens signed in; and an account nym.com makes when the
// person pays, or signs in to, is read from there and handed to NymVPN. The words go from the one to the other and nowhere else.

import { PAY, SITE, SIGN_IN_AND_PAY } from './pay.js'

export const LOOK_MS = 700
/** How many looks in a row must agree on an account the page does not call new: it says so only a moment after it wrote it down. */
export const SURE_LOOKS = 5
export const RETRY_MS = 1_000
const RETRIES = 3

/** A small document of the site, where the sign-in is put in before the page that reads it. */
export const DOOR = `${SITE}/robots.txt`
const AUTH = 'nym_user_auth'
const MADE = 'isNewPassphraseAccount'

const WORDS = /^(?:[a-z]+ ){11}(?:(?:[a-z]+ ){12})?[a-z]+$/
const ID = /^n1[a-z0-9]{20,80}$/

/** Runs in nym.com's page: nothing is written or read when another site stands there. */
const putIn = ({ id, words }) => `(() => {
  if (location.origin !== ${JSON.stringify(SITE)}) return false
  sessionStorage.setItem(${JSON.stringify(AUTH)}, btoa(${JSON.stringify(JSON.stringify({ mnemonic: words, address: id }))}))
  return true
})()`

const LOOK = `(() => {
  if (location.origin !== ${JSON.stringify(SITE)}) return null
  let kept = null
  try { kept = JSON.parse(atob(sessionStorage.getItem(${JSON.stringify(AUTH)}))) } catch {}
  return { words: kept?.mnemonic, id: kept?.address, made: sessionStorage.getItem(${JSON.stringify(MADE)}) === 'true', path: location.pathname }
})()`

/** What the page answered, held to the shape of an account: nym.com is another site, so nothing of it is taken on trust. */
export function accountIn (seen) {
  const { words, id, made } = seen ?? {}
  return typeof words === 'string' && WORDS.test(words) && typeof id === 'string' && ID.test(id) ? { words, id, made: made === true } : null
}

/**
 * `frame` holds the page. `state(name)` is told `opening`, `shown`, `failed` or `unsupported`; `seen(account, path)` what the
 * page is signed in to, once it stands still, and where it is; `popup(address)` of a window it asked for, which never opens.
 */
export function createCheckout ({ document, frame, after, state, seen, popup }) {
  // Counts openings: whatever a page that was closed still answers is dropped.
  let opening = 0
  let again

  function close () {
    opening += 1
    again = undefined
    frame.replaceChildren()
  }

  /** `account` is `{ id, words }`, its `words` null when they are not known, or null when nobody is signed in. */
  function open (account) {
    close()
    const mine = opening
    const live = () => mine === opening
    const page = document.createElement('webview')
    if (typeof page.loadURL !== 'function') return state('unsupported')
    state('opening')

    const known = typeof account?.words === 'string'
    const target = account === null || known ? PAY : SIGN_IN_AND_PAY
    let signedIn = !known
    let failures = 0
    let standing = false
    let before
    let looks = 0
    // Where a load failed, which is where the page goes on: after a payment that is no longer the page to pay on.
    let missed

    const load = () => page.loadURL(missed ?? (signedIn ? target : DOOR)).catch(() => {})

    async function look () {
      if (!live()) return
      const answer = await page.executeJavaScript(LOOK).catch(() => null)
      if (!live()) return
      const found = accountIn(answer)
      looks = found !== null && found.words === before?.words && found.made === before.made ? looks + 1 : 1
      before = found
      // The page writes an account down in steps, the mark of a new one last.
      if (found !== null && looks >= (found.made ? 2 : SURE_LOOKS)) seen(found, answer.path)
      else if (typeof answer?.path === 'string') seen(null, answer.path)
      after(look, LOOK_MS)
    }

    let looking = false
    // The engine's own error page is ready too, and is no page of the site.
    page.addEventListener('did-navigate', () => {
      standing = true
      missed = undefined
    })
    page.addEventListener('dom-ready', async () => {
      if (!live() || !standing) return
      if (!signedIn) {
        const done = await page.executeJavaScript(putIn(account)).catch(() => false)
        if (!live()) return
        if (done !== true) return state('failed')
        signedIn = true
        return load()
      }
      failures = 0
      state('shown')
      if (!looking) {
        looking = true
        void look()
      }
    })
    page.addEventListener('did-fail-load', (event) => {
      // -3 is a load another one took the place of.
      if (!live() || event.isMainFrame === false || event.errorCode === -3) return
      standing = false
      if (signedIn && URL.canParse(event.validatedURL ?? '')) {
        missed = event.validatedURL
        const { origin, pathname } = new URL(missed)
        if (origin === SITE) seen(null, pathname)
      }
      failures += 1
      if (failures > RETRIES) return state('failed')
      after(() => { if (live()) load() }, RETRY_MS)
    })
    again = () => {
      failures = 0
      state('opening')
      load()
    }
    // Gone: its process ended, or the browser took it back.
    for (const type of ['render-process-gone', 'destroyed']) {
      page.addEventListener(type, () => {
        if (!live()) return
        again = undefined
        state('failed')
      })
    }
    page.addEventListener('orivon-popup', (event) => { if (live()) popup(event.detail.url) })
    page.setAttribute('aria-label', 'Nym\'s payment page')
    page.setAttribute('src', signedIn ? target : DOOR)
    frame.replaceChildren(page)
  }

  return {
    open,
    close,
    /** Loads the address that failed once more. False when there is no page to load it in. */
    again () {
      if (again === undefined) return false
      again()
      return true
    }
  }
}
