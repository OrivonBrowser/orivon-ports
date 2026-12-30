// A series of Ethereum transactions as a site asks it (an approval of nothing, an approval, the swap), written by hand and apart from the host:
// the call data of each, the browser's request for each, and the signature the key at a path makes over it, so that a test compares what
// the Account gave with what the key makes and not with the Account's own reading.
import { ECDSA } from '../../site/account/key-list.js'
import { eip1559Transaction, legacyTransaction } from '../soft-keystone/rlp.ts'
import { ABANDON_SEED, SoftwareDevice } from './software-device.ts'
import { keccak_256, secp256k1 } from './vendored.ts'

export const PATH = "m/44'/60'/0'/0/0"
export const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')

const SPENDER = BigInt('0x7a250d5630b4cf539739df2c5dacb4c659f2488d')
const word = (value: bigint): number[] => Array.from({ length: 32 }, (_, at) => Number((value >> BigInt(8 * (31 - at))) & 255n))
const call = (selector: number[], ...words: bigint[]): Uint8Array => Uint8Array.from([...selector, ...words.flatMap(word)])

/** `approve(spender, amount)`: the selector 095ea7b3 and two 32-byte words, which is 68 bytes. */
export const approve = (amount: bigint, spender = SPENDER): Uint8Array => call([0x09, 0x5e, 0xa7, 0xb3], spender, amount)
/** `transfer(to, amount)`: the same shape as an approval with another selector, which is not an approval. */
export const transfer = (amount: bigint): Uint8Array => call([0xa9, 0x05, 0x9c, 0xbb], SPENDER, amount)
/** A swap's call data: a selector the rule never reads and a few words. */
export const swap = (): Uint8Array => call([0x38, 0xed, 0x17, 0x39], 1000n, 1n, 0xa0n, SPENDER, 1_900_000_000n, 2n)

export interface Shape {
  readonly legacy?: boolean
  readonly chain?: number
  readonly path?: string
}

/** The browser's request for a transaction: the payload is the tag byte 1 and the unsigned transaction. */
export function transaction (data: Uint8Array, nonce: number, shape: Shape = {}): Record<string, unknown> {
  const fields = { chain: shape.chain ?? 1, nonce, data, gas: 90_000 }
  const body = shape.legacy === true ? legacyTransaction(fields) : eip1559Transaction(fields)
  return { scheme: ECDSA, path: shape.path ?? PATH, payloadType: 'eth-transaction', payload: Uint8Array.from([1, ...body]), context: {} }
}

/** An approval of nothing, an approval and the swap: the series the firmware's rule is made for. */
export const swapSeries = (shape: Shape = {}): Array<Record<string, unknown>> => [transaction(approve(0n), 0, shape), transaction(approve(1_000n), 1, shape), transaction(swap(), 2, shape)]

const DEVICE = new SoftwareDevice(ABANDON_SEED)
const text = (value: string): Uint8Array => new TextEncoder().encode(value)

/** A personal message request: a request of the same account that is no transaction, so no part of a batch. */
export const message = (body = 'hello world', path = PATH): Record<string, unknown> => ({ scheme: ECDSA, path, payloadType: 'eth-personal-message', payload: Uint8Array.from([2, ...text(body)]), context: {} })

/** The 65 bytes (r, a low s, the recovery bit) the key at the request's path makes over what the request asks to be signed. */
export function expected (request: Record<string, unknown>): Uint8Array {
  const payload = request['payload'] as Uint8Array
  const digest = request['payloadType'] === 'eth-transaction' ? keccak_256(payload.subarray(1)) : keccak_256(Uint8Array.from([...text(`\x19Ethereum Signed Message:\n${String(payload.length - 1)}`), ...payload.subarray(1)]))
  const signature = secp256k1.sign(digest, DEVICE.node(request['path'] as string).privateKey)
  return Uint8Array.from([...signature.toCompactRawBytes(), signature.recovery ?? 0])
}
