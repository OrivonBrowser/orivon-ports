// The settings page over the fake program: a stand-in document and the channel between the two pages.
import { readFileSync } from 'node:fs'
import { createGui } from '../page/src/gui.js'
import { createService } from '../page/src/service.js'
import { harness, until } from './harness.js'
import { nymPage } from './nym-page.js'

export const HTML = readFileSync(new URL('../page/gui.html', import.meta.url), 'utf8')

/** Only what gui.js uses, for the elements gui.html has: an id the script names and the document lacks throws. */
function fakeDocument (webview: () => any) {
  const element = (hidden = false): any => {
    const listeners: Record<string, Array<(event: any) => unknown>> = {}
    return {
      hidden,
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      children: [] as any[],
      focused: 0,
      href: '',
      title: '',
      addEventListener (type: string, listener: (event: any) => unknown) { (listeners[type] ??= []).push(listener) },
      fire (type: string, extra: Record<string, unknown> = {}) {
        for (const listener of listeners[type] ?? []) listener({ preventDefault () {}, ...extra })
      },
      focus () { this.focused += 1 },
      replaceChildren (...children: any[]) { this.children = children }
    }
  }
  const elements = new Map<string, any>()
  for (const [, tag] of HTML.matchAll(/<([a-z0-9]+\s[^>]*\bid="[^"]+"[^>]*)>/g)) {
    elements.set(/\bid="([^"]+)"/.exec(tag!)![1]!, element(/\shidden\b/.test(tag!)))
  }
  return {
    elements,
    getElementById (id: string) {
      const found = elements.get(id)
      if (found === undefined) throw new Error(`gui.html has no #${id}`)
      return found
    },
    createElement: (tag: string) => tag === 'webview' ? webview() : element(),
    visibilityState: 'visible',
    seen: [] as Array<() => void>,
    addEventListener (_type: string, listener: () => void) { this.seen.push(listener) }
  }
}

/** A BroadcastChannel is not delivered to its own sender: two ends here stand for two documents. */
function channelPair () {
  const ends = [new Set<(event: any) => void>(), new Set<(event: any) => void>()]
  return ends.map((mine, i) => ({
    addEventListener: (_type: string, listener: (event: any) => void) => { mine.add(listener) },
    postMessage: (data: unknown) => {
      const copy = structuredClone(data)
      queueMicrotask(() => { for (const listener of ends[1 - i]!) listener({ data: copy }) })
    }
  })) as [any, any]
}

const programs: Array<{ stop: () => void }> = []
export const stopPrograms = (): void => { for (const program of programs.splice(0)) program.stop() }

/** `gui.failing`: how many loads of each new page of Nym's fail; `gui.webviews` false: the page may show no website. */
export function page (options: Parameters<typeof harness>[0] = {}, gui: Record<string, unknown> = {}) {
  const webviews: any[] = []
  const [hostEnd, guiEnd] = channelPair()
  let service: ReturnType<typeof createService>
  const made = harness(options)
  programs.push(made.program)
  const statuses = made.statuses
  const vault = { persistent: true }
  let forced: unknown
  const shownProgram = { get status () { return forced ?? made.program.status }, start: () => made.program.start(), ask: (name: string, fields?: any) => made.program.ask(name, fields) }
  service = createService({ program: shownProgram, channel: hostEnd, vault })
  const publishStatus = (next: unknown): void => { forced = next; service.publish() }
  const push = setInterval(() => { if (statuses.length > 0) service.publish() }, 10)
  programs.push({ stop: () => clearInterval(push) })
  const document = fakeDocument(() => {
    if (gui['webviews'] === false) return { setAttribute () {}, addEventListener () {} }
    webviews.push(nymPage(gui['failing'] as number | undefined))
    return webviews.at(-1)
  })
  const copied: string[] = []
  const view = createGui({
    document,
    channel: guiEnd,
    clipboard: { readText: async () => '  from\nthe clipboard ', writeText: async (text: string) => { copied.push(text) } },
    storage: undefined,
    names: new Intl.DisplayNames(['en'], { type: 'region' }),
    ...gui
  } as any)
  const el = (id: string) => document.getElementById(id)
  const screen = (): string | undefined => view.screen
  return { ...made, view, el, screen, webviews, gui, copied, vault, publishStatus, document }
}

export const at = (made: ReturnType<typeof page>, screen: string) => until(() => made.screen() === screen)
