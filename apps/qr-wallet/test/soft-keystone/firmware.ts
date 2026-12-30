// What Keystone's firmware does with an Ethereum request, written from its published rules (the budget of a code in `ur_budget.rs`, the
// Ethereum signature's `serialize`, and what `rust_c/src/ethereum/mod.rs` accepts) and not copied from its code. It reads the
// UR text and the request's CBOR with the test folder's own CBOR reader (`cbor.ts`); the vendored bc-ur only carries the UR text
// (Bytewords and the fountain code), which is the transport and says nothing of what a request means.
import { URDecoder } from '../../site/vendor/ur.js'
import { decode, Tagged } from './cbor.ts'
import type { Cbor } from './cbor.ts'
import { rlpDecode, rlpNumber } from './rlp.ts'
import { hashTypedData, keccak_256, secp256k1 } from '../support/vendored.ts'

/** What the firmware accepts of a code. */
export const LIMITS = { cborBytes: 14 * 1024, parts: 256, partChars: 1536 } as const

/** A refusal in the firmware's own word (`MasterFingerprintMismatch`, `UnsupportedTransaction`): the device shows it and signs nothing. */
export class Refusal extends Error {
  constructor (readonly word: string) { super(word) }
}

export interface DeviceRequest {
  readonly requestId: Uint8Array | undefined
  readonly signData: Uint8Array
  readonly dataType: number
  readonly chainId: number | undefined
  /** The path as text, `m/44'/60'/0'/0/0`. */
  readonly path: string
  readonly fingerprint: number | undefined
  readonly address: Uint8Array | undefined
  readonly origin: string | undefined
}

const PART = /^ur:([a-z0-9-]{1,64})\/(?:(\d{1,6})-(\d{1,6})\/)?([a-z]+)$/

const cborIntegerBytes = (value: number): number => value < 24 ? 1 : value < 256 ? 2 : value < 65_536 ? 3 : 5
const refuse = (word: string): never => { throw new Refusal(word) }
const asMap = (value: Cbor | undefined, word: string): Map<Cbor, Cbor> => value instanceof Map ? value : refuse(word)
const asBytes = (value: Cbor | undefined, word: string): Uint8Array => value instanceof Uint8Array ? value : refuse(word)
const asInteger = (value: Cbor | undefined, word: string): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : refuse(word)

/** The CBOR of the one code of UR type `type` that the parts make, after the firmware's limits on the code. */
export function readCode (parts: readonly string[], type = 'eth-sign-request'): Uint8Array {
  if (parts.length === 0) return refuse('NothingScanned')
  const shapes = parts.map((part) => {
    if (part.length > LIMITS.partChars) return refuse('PartTooLong')
    const match = PART.exec(part.toLowerCase())
    // A fragment's own size is the body less the bytes its sequence number takes in the part's CBOR (one byte below 24, two below 256, ...),
    // two letters a byte: so one size for the whole code is one number here.
    return match === null ? refuse('NotAUr') : { type: match[1] as string, of: match[3] === undefined ? 1 : Number(match[3]), body: (match[4] as string).length - (match[2] === undefined ? 0 : 2 * cborIntegerBytes(Number(match[2]))) }
  })
  const [first] = shapes
  if (first === undefined || first.type !== type) return refuse('UnsupportedType')
  if (first.of > LIMITS.parts) return refuse('TooManyParts')
  // One fragment size and one part count for the whole code: a session is rejected when the metadata changes in the middle.
  if (shapes.some((shape) => shape.type !== first.type || shape.of !== first.of)) return refuse('FragmentMetadataChanged')
  if (shapes.some((shape) => shape.body !== first.body)) return refuse('FragmentSizeChanged')
  const decoder = new URDecoder()
  try {
    for (const part of parts) decoder.receivePart(part.toLowerCase())
  } catch {
    return refuse('CorruptCode')
  }
  if (!decoder.isComplete()) return refuse('Incomplete')
  if (!decoder.isSuccess()) return refuse('CorruptCode')
  const cbor = Uint8Array.from(decoder.resultUR().cbor)
  return cbor.length > LIMITS.cborBytes ? refuse('TooLarge') : cbor
}

/** A `crypto-keypath` (tag 304) as the path's text, `m/44'/60'/0'/0/0`, and the master fingerprint it names, when it names one. */
export function readKeypath (tagged: Cbor | undefined): { path: string, fingerprint: number | undefined } {
  if (!(tagged instanceof Tagged) || tagged.tag !== 304) refuse('InvalidHDPath')
  const keypath = asMap((tagged as Tagged).value, 'InvalidHDPath')
  const components = keypath.get(1)
  if (!Array.isArray(components) || components.length % 2 !== 0 || components.length === 0) refuse('InvalidHDPath')
  const steps: string[] = []
  for (let at = 0; at < (components as Cbor[]).length; at += 2) {
    steps.push(`${String(asInteger((components as Cbor[])[at], 'InvalidHDPath'))}${(components as Cbor[])[at + 1] === true ? "'" : ''}`)
  }
  const fingerprint = keypath.get(2)
  return { path: `m/${steps.join('/')}`, fingerprint: fingerprint === undefined ? undefined : asInteger(fingerprint, 'InvalidMasterFingerprint') }
}

/** The request in CBOR, as EIP-4527 lays it out: the integers 1 to 7 are the keys of a map. */
export function readRequest (cbor: Uint8Array): DeviceRequest {
  let map: Map<Cbor, Cbor>
  try {
    map = asMap(decode(cbor), 'NotARequest')
  } catch {
    return refuse('NotARequest')
  }
  return readRequestFields(map)
}

/** An `eth-sign-request`'s map as a request: a request of its own, or one of a batch's elements. */
export function readRequestFields (map: Map<Cbor, Cbor>): DeviceRequest {
  const id = map.get(1)
  if (id !== undefined && !(id instanceof Tagged && id.tag === 37 && id.value instanceof Uint8Array && id.value.length === 16)) refuse('InvalidRequestId')
  const { path, fingerprint } = readKeypath(map.get(5))
  const chain = map.get(4)
  const address = map.get(6)
  const origin = map.get(7)
  return {
    requestId: id instanceof Tagged ? id.value as Uint8Array : undefined,
    signData: asBytes(map.get(2), 'InvalidSignData'),
    dataType: asInteger(map.get(3), 'InvalidDataType'),
    chainId: chain === undefined ? undefined : asInteger(chain, 'InvalidChainId'),
    path,
    fingerprint,
    address: address === undefined ? undefined : asBytes(address, 'InvalidAddress'),
    origin: typeof origin === 'string' ? origin : undefined
  }
}

/** What the firmware refuses before it shows anything: its limits on data types, transactions, the path and the master fingerprint. */
export function checkRequest (request: DeviceRequest, own: { fingerprint: number }): void {
  if (![1, 2, 3, 4].includes(request.dataType)) refuse('UnsupportedDataType')
  if (request.fingerprint === undefined) refuse('InvalidMasterFingerprint')
  if (request.fingerprint !== own.fingerprint) refuse('MasterFingerprintMismatch')
  if (!request.path.startsWith("m/44'/60'/")) refuse('InvalidHDPath')
  const first = request.signData[0]
  // Typed transactions are taken as 0x02 only; a legacy transaction is an RLP list, which opens with 0xc0 or more.
  if (request.dataType === 4 && first !== 0x02) refuse('UnsupportedTransaction')
  if (request.dataType === 1 && (first === undefined || first < 0xc0)) refuse('UnsupportedTransaction')
}

const personalDigest = (message: Uint8Array): Uint8Array => keccak_256(Uint8Array.from([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${String(message.length)}`), ...message]))

/** The digest the device signs, and what it needs of the request to write `v`. */
export function digestOf (request: DeviceRequest): { digest: Uint8Array, chain: bigint | undefined } {
  switch (request.dataType) {
    case 1: {
      const fields = rlpDecode(request.signData)
      if (!Array.isArray(fields) || fields.length !== 9) return refuse('InvalidTransaction')
      return { digest: keccak_256(request.signData), chain: rlpNumber(fields[6]) }
    }
    case 4:
      return { digest: keccak_256(request.signData), chain: undefined }
    case 2: {
      let typed: any
      try {
        typed = JSON.parse(new TextDecoder().decode(request.signData))
        if (typed?.types?.EIP712Domain === undefined) refuse('InvalidTypedData')
        return { digest: Uint8Array.from(Buffer.from(hashTypedData({ domain: typed.domain, types: typed.types, primaryType: typed.primaryType, message: typed.message }).slice(2), 'hex')), chain: undefined }
      } catch (error) {
        if (error instanceof Refusal) throw error
        return refuse('InvalidTypedData')
      }
    }
    default:
      return { digest: personalDigest(request.signData), chain: undefined }
  }
}

const bigEndian = (value: bigint): number[] => {
  const bytes: number[] = []
  for (let rest = value; rest > 0n; rest >>= 8n) bytes.unshift(Number(rest & 255n))
  return bytes
}

/** `v` as the firmware writes it: stripped big-endian bytes of `recovery + chainId * 2 + 35` for a legacy transaction, 0 or 1 for a typed one, 27 or 28 for the rest. */
export function vOf (request: DeviceRequest, chain: bigint | undefined, recovery: number, options: { stripped: boolean }): Uint8Array {
  if (request.dataType === 1) return Uint8Array.from(bigEndian(BigInt(recovery) + (chain ?? 0n) * 2n + 35n))
  if (request.dataType === 4) return Uint8Array.from(options.stripped ? bigEndian(BigInt(recovery)) : [recovery])
  return Uint8Array.of(27 + recovery)
}

/** r and s of the signature of `digest` by `privateKey` (low s, as libsecp256k1 gives it), and its recovery bit. */
export function sign (digest: Uint8Array, privateKey: Uint8Array, options: { highS: boolean }): { r: Uint8Array, s: Uint8Array, recovery: number } {
  const signature = secp256k1.sign(digest, privateKey)
  const flipped = options.highS
  const s = flipped ? secp256k1.CURVE.n - signature.s : signature.s
  const hex = (value: bigint): Uint8Array => Uint8Array.from(Buffer.from(value.toString(16).padStart(64, '0'), 'hex'))
  return { r: hex(signature.r), s: hex(s), recovery: (signature.recovery ?? 0) ^ (flipped ? 1 : 0) }
}

/** The 20 bytes of the Ethereum address of a compressed key. */
export const addressOfKey = (publicKey: Uint8Array): Uint8Array => keccak_256(secp256k1.ProjectivePoint.fromHex(publicKey).toRawBytes(false).subarray(1)).subarray(12)
