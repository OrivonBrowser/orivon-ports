// The parts of a document the panel's pages are built with: elements that keep their attributes, children, listeners and a few
// properties, so a test can read what a view drew and press its buttons. There is no DOM library in this repository; the real page is
// drawn in a browser by the port's end-to-end tests. A test file installs it around its tests with installFakeDom and removeFakeDom.

type Listener = (event: unknown) => void

export class FakeText {
  constructor (public data: string) {}
  get textContent (): string { return this.data }
}

/** A canvas's 2d context that only counts what was drawn. */
export class FakeContext {
  fillStyle = ''
  rects = 0
  fills = 0
  images: unknown[] = []
  beginPath (): void { this.rects = 0 }
  rect (): void { this.rects += 1 }
  fill (): void { this.fills += 1 }
  fillRect (): void { this.fills += 1 }
  drawImage (...args: unknown[]): void { this.images.push(args) }
  getImageData (_x: number, _y: number, width: number, height: number): { data: Uint8ClampedArray, width: number, height: number } {
    return { data: new Uint8ClampedArray(width * height * 4), width, height }
  }
}

export class FakeElement {
  children: Array<FakeElement | FakeText> = []
  parent: FakeElement | null = null
  attrs: Record<string, string> = {}
  listeners: Record<string, Listener[]> = {}
  style: Record<string, string> = {}
  // Properties a page sets and reads.
  checked = false
  muted = false
  srcObject: unknown = null
  readyState = 0
  videoWidth = 0
  videoHeight = 0
  width = 0
  height = 0
  played = 0
  private context: FakeContext | undefined

  constructor (public tag: string) {}

  setAttribute (name: string, value: string): void { this.attrs[name] = String(value) }
  getAttribute (name: string): string | null { return this.attrs[name] ?? null }
  hasAttribute (name: string): boolean { return name in this.attrs }
  removeAttribute (name: string): void { delete this.attrs[name] }
  addEventListener (type: string, listener: Listener): void { (this.listeners[type] ??= []).push(listener) }
  /** Adds nodes at the end; an element that was somewhere else leaves its old parent, as in a document. */
  append (...nodes: Array<FakeElement | FakeText | string>): void {
    for (const node of nodes) {
      const child = typeof node === 'string' ? new FakeText(node) : node
      if (child instanceof FakeElement) {
        child.parent?.children.splice(child.parent.children.indexOf(child), 1)
        child.parent = this
      }
      this.children.push(child)
    }
  }
  replaceChildren (...nodes: Array<FakeElement | FakeText | string>): void {
    for (const child of this.children) if (child instanceof FakeElement) child.parent = null
    this.children = []
    this.append(...nodes)
  }

  get id (): string { return this.attrs['id'] ?? '' }
  get hidden (): boolean { return this.hasAttribute('hidden') }
  set hidden (value: boolean) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden') }
  get className (): string { return this.attrs['class'] ?? '' }
  get textContent (): string { return this.children.map((child) => child.textContent).join('') }
  set textContent (value: string) { this.children = value === '' ? [] : [new FakeText(value)] }

  getContext (): FakeContext { return (this.context ??= new FakeContext()) }
  async play (): Promise<void> { this.played += 1 }

  /** Presses a button, or changes a control: calls the listeners the page added. */
  fire (type: string, event: Record<string, unknown> = {}): void { for (const listener of this.listeners[type] ?? []) listener({ target: this, ...event }) }
  click (): void { if (!this.hasAttribute('disabled')) this.fire('click') }

  /** Every element below this one, in document order. */
  all (): FakeElement[] {
    const found: FakeElement[] = []
    for (const child of this.children) {
      if (child instanceof FakeElement) found.push(child, ...child.all())
    }
    return found
  }

  /** The elements matching a selector of the forms this page's tests use: `#id`, `.class`, `tag`, `[attr]` and `[attr=value]`. */
  select (selector: string): FakeElement[] {
    const attribute = /^\[([a-z-]+)(?:=(.+))?\]$/.exec(selector)
    return this.all().filter((node) => {
      if (selector.startsWith('#')) return node.id === selector.slice(1)
      if (selector.startsWith('.')) return node.className.split(' ').includes(selector.slice(1))
      if (attribute !== null) return node.hasAttribute(attribute[1] ?? '') && (attribute[2] === undefined || node.getAttribute(attribute[1] ?? '') === attribute[2])
      return node.tag === selector
    })
  }

  one (selector: string): FakeElement {
    const [first] = this.select(selector)
    if (first === undefined) throw new Error(`no element matches ${selector}`)
    return first
  }

  /** Whether the element and every element above it are shown: the page hides with `hidden`. */
  get visible (): boolean {
    for (let node: FakeElement | null = this; node !== null; node = node.parent) if (node.hidden) return false
    return true
  }
}

const globals = globalThis as Record<string, unknown>

export function installFakeDom (): FakeElement {
  const body = new FakeElement('body')
  globals['document'] = {
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_namespace: string, tag: string) => new FakeElement(tag),
    getElementById: (id: string) => body.all().find((node) => node.id === id) ?? null
  }
  return body
}

export function removeFakeDom (): void {
  delete globals['document']
}
