// What a Keystone does with a `btc-sign-request`, written from the rules of its firmware (`rust/rust_c/src/bitcoin/msg.rs`) and not copied
// from its code: the request is one data type (1, a message), its message must be UTF-8, it names the master fingerprint it is for, and it
// is signed with the key at its first derivation path, by ECDSA, whatever that path is and whatever address the request names (the address
// is shown, never checked against the key). The signature is 65 bytes with the header of a compressed key, 27 + 4 + the recovery id, so 31
// to 34 for every address; the answer also names the 33-byte key that signed. The digest is written here with its own length prefixes, not
// with the host's, so that a fault in the host's cannot hide in the same code.
import { sha256 } from '../../site/vendor/bitcoin.js'
import { decode, Tagged } from './cbor.ts'
import type { Cbor } from './cbor.ts'
import { readKeypath, Refusal } from './firmware.ts'

export interface MessageRequest {
  readonly requestId: Uint8Array | undefined
  readonly message: Uint8Array
  readonly dataType: number
  /** The first derivation path, as text. */
  readonly path: string
  /** How many derivation paths the request carries. */
  readonly paths: number
  readonly fingerprint: number | undefined
  readonly addresses: readonly string[]
  readonly origin: string | undefined
}

const MAGIC = new TextEncoder().encode('Bitcoin Signed Message:\n')
const refuse = (word: string): never => { throw new Refusal(word) }

const compactSize = (value: number): number[] => {
  if (value < 0xfd) return [value]
  if (value <= 0xffff) return [0xfd, value & 0xff, value >> 8]
  return [0xfe, value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, value >>> 24]
}

/** The digest of a message as Bitcoin Core's `signmessage` signs it. */
export const signedMessageDigest = (message: Uint8Array): Uint8Array =>
  sha256(sha256(Uint8Array.from([...compactSize(MAGIC.length), ...MAGIC, ...compactSize(message.length), ...message])))

/** The request in CBOR, as the Keystone registry lays it out: the integers 1 to 6 are the keys of a map. */
export function readMessageRequest (cbor: Uint8Array): MessageRequest {
  let map: Cbor
  try {
    map = decode(cbor)
  } catch {
    return refuse('NotARequest')
  }
  if (!(map instanceof Map)) return refuse('NotARequest')
  const id = map.get(1)
  if (id !== undefined && !(id instanceof Tagged && id.tag === 37 && id.value instanceof Uint8Array && id.value.length === 16)) refuse('InvalidRequestId')
  const message = map.get(2)
  if (!(message instanceof Uint8Array)) refuse('InvalidSignData')
  const dataType = map.get(3)
  if (typeof dataType !== 'number' || !Number.isSafeInteger(dataType) || dataType < 0) refuse('InvalidDataType')
  const paths = map.get(4)
  if (!Array.isArray(paths) || paths.length === 0) refuse('InvalidHDPath')
  const { path, fingerprint } = readKeypath((paths as Cbor[])[0])
  const addresses = map.get(5)
  if (addresses !== undefined && !(Array.isArray(addresses) && addresses.every((address) => typeof address === 'string'))) refuse('InvalidAddress')
  const origin = map.get(6)
  return {
    requestId: id instanceof Tagged ? id.value as Uint8Array : undefined,
    message: message as Uint8Array,
    dataType: dataType as number,
    path,
    paths: (paths as Cbor[]).length,
    fingerprint,
    addresses: (addresses ?? []) as string[],
    origin: typeof origin === 'string' ? origin : undefined
  }
}

/** What the firmware refuses before it shows anything: another data type than a message, a fingerprint that is not its own, a message that is not UTF-8. */
export function checkMessageRequest (request: MessageRequest, own: { fingerprint: number }): void {
  if (request.dataType !== 1) refuse('UnsupportedDataType')
  if (request.fingerprint === undefined) refuse('InvalidMasterFingerprint')
  if (request.fingerprint !== own.fingerprint) refuse('MasterFingerprintMismatch')
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(request.message)
  } catch {
    refuse('InvalidMessage')
  }
}
