// The registry calls `bs58check.encode` to spell an extended public key. The npm package hashes through `create-hash`,
// which needs Node's `stream` and `events` in a browser; this takes the same call over `@scure/base`, which the PSBT
// bundle carries anyway.
import { base58check } from '@scure/base'
import { sha256 } from '@noble/hashes/sha2.js'
import { Buffer } from 'buffer'

const codec = base58check(sha256)

export const encode = (payload) => codec.encode(payload)
export const decode = (text) => Buffer.from(codec.decode(text))
export function decodeUnsafe (text) {
  try {
    return decode(text)
  } catch {
    return undefined
  }
}
export default { encode, decode, decodeUnsafe }
