// nym.com's payment page in a <webview>, as far as the settings page can tell: it loads or fails, runs a script in the page's
// place, keeps a tab's storage, and writes the account it makes down in the steps the real one does (page/src/checkout.js).
import { runInNewContext } from 'node:vm'

export const DOOR = 'https://nym.com/robots.txt'

export interface NymPage {
  readonly loads: string[]
  readonly store: Map<string, string>
  readonly attributes: Map<string, string>
  url: string
  /** How many of the next loads fail. */
  failing: number
  fire: (type: string, extra?: Record<string, unknown>) => void
  /** Makes an account, or signs in to one, as the page does: the account first, the mark of a new one a moment later. */
  signIn: (account: { id: string, words: string }, made?: boolean) => void
  /** Moves by itself, as a page does when its script or another site sends it on. */
  goTo: (url: string) => void
}

export function nymPage (failing = 0): NymPage & Record<string, unknown> {
  const listeners = new Map<string, Array<(event: any) => unknown>>()
  const store = new Map<string, string>()
  const page: any = {
    loads: [],
    store,
    attributes: new Map<string, string>(),
    url: '',
    failing,
    addEventListener (type: string, listener: (event: any) => unknown) { listeners.set(type, [...listeners.get(type) ?? [], listener]) },
    fire (type: string, extra: Record<string, unknown> = {}) { for (const listener of listeners.get(type) ?? []) listener(extra) },
    setAttribute (name: string, value: string) {
      page.attributes.set(name, value)
      if (name === 'src') void page.loadURL(value).catch(() => {})
    },
    async loadURL (url: string) {
      page.loads.push(url)
      await Promise.resolve()
      page.url = url
      if (page.failing > 0) {
        page.failing -= 1
        page.fire('did-fail-load', { errorCode: -21, isMainFrame: true, validatedURL: url })
        // The engine's error page is ready like any other.
        page.fire('dom-ready')
        throw new Error('ERR_NETWORK_CHANGED')
      }
      page.fire('did-navigate')
      page.fire('dom-ready')
    },
    async executeJavaScript (source: string) {
      const { origin, pathname } = new URL(page.url)
      const sessionStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) } }
      return structuredClone(runInNewContext(source, { location: { origin, pathname }, sessionStorage, atob, btoa }))
    },
    signIn ({ id, words }: { id: string, words: string }, made = false) {
      store.set('nym_user_auth', btoa(JSON.stringify({ mnemonic: words, address: id })))
      if (made) setTimeout(() => { store.set('isNewPassphraseAccount', 'true') }, 1)
    },
    goTo (url: string) {
      page.url = url
      page.fire('did-navigate')
      page.fire('dom-ready')
    }
  }
  return page
}

/** The account the page is signed in to. */
export const signedInAs = (page: NymPage): { mnemonic: string, address: string } | null => {
  const kept = page.store.get('nym_user_auth')
  return kept === undefined ? null : JSON.parse(atob(kept))
}
