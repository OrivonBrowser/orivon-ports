// A small RLP reader and writer of the test folder's own. The software Keystone reads a legacy transaction's chain id the way a signer
// does, from the bytes it is shown and not from anything the host says; the tests write the unsigned transactions they sign.

export type Rlp = Uint8Array | Rlp[]

class RlpError extends Error {}

function read (bytes: Uint8Array, at: number, end: number): { value: Rlp, next: number } {
  const first = bytes[at]
  if (first === undefined || at >= end) throw new RlpError('ends early')
  if (first < 0x80) return { value: bytes.slice(at, at + 1), next: at + 1 }
  const list = first >= 0xc0
  let length = first - (list ? 0xc0 : 0x80)
  let from = at + 1
  if (length > 55) {
    const size = length - 55
    length = 0
    for (let index = 0; index < size; index += 1) length = length * 256 + (bytes[from + index] ?? 0)
    from += size
  }
  const to = from + length
  if (to > end) throw new RlpError('ends early')
  if (!list) return { value: bytes.slice(from, to), next: to }
  const items: Rlp[] = []
  for (let cursor = from; cursor < to;) {
    const item = read(bytes, cursor, to)
    items.push(item.value)
    cursor = item.next
  }
  return { value: items, next: to }
}

/** The one RLP value `bytes` holds. */
export function rlpDecode (bytes: Uint8Array): Rlp {
  const { value, next } = read(bytes, 0, bytes.length)
  if (next !== bytes.length) throw new RlpError('bytes after the value')
  return value
}

/** An RLP byte string as the whole number it holds. */
export const rlpNumber = (value: Rlp | undefined): bigint => {
  if (!(value instanceof Uint8Array)) throw new RlpError('not a byte string')
  return value.reduce((total, byte) => total * 256n + BigInt(byte), 0n)
}

const concat = (...parts: Uint8Array[]): Uint8Array => Uint8Array.from(parts.flatMap((part) => [...part]))

function lengthPrefix (length: number, short: number): Uint8Array {
  if (length < 56) return Uint8Array.of(short + length)
  const digits: number[] = []
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) digits.unshift(rest % 256)
  return Uint8Array.of(short + 55 + digits.length, ...digits)
}

/** The RLP of a value: a byte string or a list. */
export function rlpEncode (value: Rlp): Uint8Array {
  if (value instanceof Uint8Array) return value.length === 1 && (value[0] as number) < 0x80 ? value : concat(lengthPrefix(value.length, 0x80), value)
  const body = concat(...value.map(rlpEncode))
  return concat(lengthPrefix(body.length, 0xc0), body)
}

/** A number as the shortest big-endian bytes (none at all for 0), as RLP carries an integer. */
export function quantity (value: bigint | number): Uint8Array {
  const digits: number[] = []
  for (let rest = BigInt(value); rest > 0n; rest >>= 8n) digits.unshift(Number(rest & 255n))
  return Uint8Array.from(digits)
}

export interface TransactionFields {
  readonly chain: bigint | number
  readonly nonce?: number
  readonly gasPrice?: bigint | number
  readonly tip?: bigint | number
  readonly cap?: bigint | number
  readonly gas?: number
  readonly to?: Uint8Array
  readonly value?: bigint | number
  readonly data?: Uint8Array
}

const RECIPIENT = Uint8Array.from({ length: 20 }, () => 0x35)

/** An unsigned legacy transaction as EIP-155 signs it: nine fields, the chain id in the seventh and two empty signature slots. */
export function legacyTransaction (fields: TransactionFields): Uint8Array {
  return rlpEncode([quantity(fields.nonce ?? 0), quantity(fields.gasPrice ?? 9), quantity(fields.gas ?? 21_000), fields.to ?? RECIPIENT, quantity(fields.value ?? 0), fields.data ?? new Uint8Array(), quantity(fields.chain), new Uint8Array(), new Uint8Array()])
}

/** An unsigned EIP-1559 transaction: type byte 2, then the nine fields. */
export function eip1559Transaction (fields: TransactionFields): Uint8Array {
  return concat(Uint8Array.of(2), rlpEncode([quantity(fields.chain), quantity(fields.nonce ?? 0), quantity(fields.tip ?? 5), quantity(fields.cap ?? 9), quantity(fields.gas ?? 21_000), fields.to ?? RECIPIENT, quantity(fields.value ?? 0), fields.data ?? new Uint8Array(), []]))
}
