import { describe, expect, it } from 'vitest'
import { readPairing } from '../site/account/pairing.js'
import { createDecoder } from '../site/account/ur-codec.js'
import { readableMessage } from '../site/panel-model.js'
import { ABANDON_SEED, SoftwareDevice } from './support/software-device.ts'

// A character a person cannot see must not pass as nothing: the message panel writes each as its code point, and the name a device gives
// itself has each taken out. A few of every class the browser counts as hidden.

const CLASSES: Array<[string, number[]]> = [
  ['controls', [0x00, 0x0d, 0x1b, 0x7f, 0x85]],
  ['format characters', [0x00ad, 0x200b, 0x202e, 0x2066, 0xfeff, 0x110bd, 0xe0041]],
  ['line and paragraph separators', [0x2028, 0x2029]],
  ['private use', [0xe000, 0xf0000, 0x10fffd]],
  ['unassigned', [0x0378, 0xfdd0, 0xffff, 0xe0000]],
  ['default ignorable', [0x034f, 0x115f, 0x1160, 0x3164, 0xffa0, 0xfe0f, 0xe0100]],
  ['the blank Braille cell', [0x2800]]
]
const marked = (code: number): string => `<U+${code.toString(16).toUpperCase().padStart(4, '0')}>`

const nameRead = (name: string): string => {
  const decoder = createDecoder()
  decoder.receive(new SoftwareDevice(ABANDON_SEED).multiAccountsCode(["m/84'/0'/0'"], { device: name }))
  const { type, cbor } = decoder.state() as { type: string, cbor: Uint8Array }
  return readPairing({ type, cbor }).device.name
}

describe.each(CLASSES)('%s', (_, codes) => {
  it('is written out in a message', () => {
    for (const code of codes) expect(readableMessage(`a${String.fromCodePoint(code)}b`), code.toString(16)).toBe(`a${marked(code)}b`)
  })

  it('is taken out of a device\'s name', () => {
    for (const code of codes) expect(nameRead(`a${String.fromCodePoint(code)}b`), code.toString(16)).toBe('a b')
  })
})

describe('what a person can see', () => {
  it('stays as it is, with the tab and the line feed of a message', () => {
    expect(readableMessage('two\nlines\tand 日本語 \u{1F600} \u2801')).toBe('two\nlines\tand 日本語 \u{1F600} \u2801')
  })
})
