// A small CBOR reader and writer of the test folder's own (RFC 8949, definite lengths only), so that the software Keystone reads a request
// and writes an answer without the classes that wrote the request: a fault in the registry's CBOR cannot hide in itself. It knows
// exactly what the Keystone registry's types are made of: unsigned and negative integers, byte and text strings, arrays, maps, tags,
// booleans and null.

export type Cbor = number | bigint | boolean | null | Uint8Array | string | Cbor[] | Map<Cbor, Cbor> | Tagged

export class Tagged {
  constructor (readonly tag: number, readonly value: Cbor) {}
}

export class CborError extends Error {}

const fail = (why: string): never => { throw new CborError(why) }

class Reader {
  at = 0
  constructor (readonly bytes: Uint8Array) {}

  byte (): number {
    const value = this.bytes[this.at]
    if (value === undefined) return fail('ends early')
    this.at += 1
    return value
  }

  take (count: number): Uint8Array {
    if (count > this.bytes.length - this.at) return fail('ends early')
    const out = this.bytes.slice(this.at, this.at + count)
    this.at += count
    return out
  }

  /** The argument of an item whose initial byte has additional information `info`. */
  argument (info: number): bigint {
    if (info < 24) return BigInt(info)
    if (info > 27) return fail('indefinite or reserved length')
    let value = 0n
    for (const byte of this.take(1 << (info - 24))) value = value * 256n + BigInt(byte)
    return value
  }

  item (depth: number): Cbor {
    if (depth > 32) return fail('nests too deep')
    const first = this.byte()
    const major = first >> 5
    const info = first & 31
    if (major === 7) {
      if (info === 20) return false
      if (info === 21) return true
      if (info === 22) return null
      return fail('a simple value or float this reader does not take')
    }
    const argument = this.argument(info)
    const small = argument <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(argument) : null
    switch (major) {
      case 0: return small ?? argument
      case 1: return small === null ? -1n - argument : -1 - small
      case 2: return this.take(small ?? fail('too long'))
      case 3: return new TextDecoder('utf-8', { fatal: true }).decode(this.take(small ?? fail('too long')))
      case 4: {
        const items: Cbor[] = []
        for (let index = 0; index < (small ?? fail('too long')); index += 1) items.push(this.item(depth + 1))
        return items
      }
      case 5: {
        const map = new Map<Cbor, Cbor>()
        for (let index = 0; index < (small ?? fail('too long')); index += 1) {
          const key = this.item(depth + 1)
          if (map.has(key)) fail('a key twice')
          map.set(key, this.item(depth + 1))
        }
        return map
      }
      default: return new Tagged(small ?? fail('tag too large'), this.item(depth + 1))
    }
  }
}

/** The one CBOR item `bytes` holds; anything left over is an error. */
export function decode (bytes: Uint8Array): Cbor {
  const reader = new Reader(bytes)
  const value = reader.item(0)
  if (reader.at !== bytes.length) fail('bytes after the item')
  return value
}

function head (major: number, argument: number | bigint): number[] {
  const value = BigInt(argument)
  if (value < 24n) return [(major << 5) | Number(value)]
  const size = value < 256n ? 1 : value < 65536n ? 2 : value < 4294967296n ? 4 : 8
  const info = 24 + Math.log2(size)
  const digits: number[] = []
  for (let index = size - 1; index >= 0; index -= 1) digits.push(Number((value >> BigInt(8 * index)) & 255n))
  return [(major << 5) | info, ...digits]
}

/** The shortest CBOR of `value`; a map is written in the order its keys were set. */
export function encode (value: Cbor): Uint8Array {
  const out: number[] = []
  const write = (item: Cbor): void => {
    if (item === null) out.push(0xf6)
    else if (typeof item === 'boolean') out.push(item ? 0xf5 : 0xf4)
    else if (typeof item === 'number' || typeof item === 'bigint') {
      if (typeof item === 'number' && !Number.isSafeInteger(item)) fail('not an integer')
      out.push(...(item >= 0 ? head(0, item) : head(1, -1n - BigInt(item))))
    } else if (typeof item === 'string') {
      const bytes = new TextEncoder().encode(item)
      out.push(...head(3, bytes.length), ...bytes)
    } else if (item instanceof Uint8Array) out.push(...head(2, item.length), ...item)
    else if (item instanceof Tagged) {
      out.push(...head(6, item.tag))
      write(item.value)
    } else if (Array.isArray(item)) {
      out.push(...head(4, item.length))
      item.forEach(write)
    } else {
      out.push(...head(5, item.size))
      for (const [key, entry] of item) {
        write(key)
        write(entry)
      }
    }
  }
  write(value)
  return Uint8Array.from(out)
}
