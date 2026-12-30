// A Keystone in software, used by every test of the Account that needs a device. It is a `SoftwareDevice` (so it shows the pairing codes
// a Keystone shows: `crypto-multi-accounts`, `crypto-hdkey`, `crypto-account`) that also signs: it reads the request it is shown under the
// firmware's limits (`firmware.ts`), refuses what the firmware refuses, and answers an `eth-signature` with `v` as the firmware writes
// it. A `crypto-psbt` is signed as `bitcoin.ts` says, a `btc-sign-request` (a Bitcoin message) as `message.ts` says, and an
// `eth-batch-sign-request` (several transactions as one code) as `batch.ts` says.
// `exchange` is the `device` of `site/account/device.js`: it takes the code the host shows and gives back the parts of the code it
// shows in return. A request the firmware refuses is shown on its screen, never answered; a test cannot wait for ever, so the exchange
// ends as `rejected` and the firmware's word is in `refusals`. The switches make it misbehave, one thing at a time.
import { Buffer, UR, UREncoder } from '../../site/vendor/ur.js'
import { keccak_256 as keccak256 } from '../support/vendored.ts'
import { SoftwareDevice } from '../support/software-device.ts'
import { encode, Tagged } from './cbor.ts'
import type { Cbor } from './cbor.ts'
import { EXPORTED, psbtAnswerParts, readPsbtCode, signLikeFirmware } from './bitcoin.ts'
import type { PsbtSwitches } from './bitcoin.ts'
import { checkBatch, readBatchRequests } from './batch.ts'
import { addressOfKey, checkRequest, digestOf, readCode, readRequest, Refusal, sign, vOf } from './firmware.ts'
import type { DeviceRequest } from './firmware.ts'
import { checkMessageRequest, readMessageRequest, signedMessageDigest } from './message.ts'
import type { MessageRequest } from './message.ts'
import { OKX_PATHS, okxCode } from './okx.ts'
import type { OkxOptions } from './okx.ts'

export { LIMITS, Refusal } from './firmware.ts'
export type { DeviceRequest } from './firmware.ts'
export type { MessageRequest } from './message.ts'
export { signLikeFirmware } from './bitcoin.ts'
export { OKX_PATHS } from './okx.ts'
export type { OkxOptions } from './okx.ts'

/** What the host shows the device: the fields of `ShownCode` in `site/account/device.js` that a device reads. */
export interface Shown {
  readonly parts: readonly string[]
}

export type Exchanged = { ok: true, parts: readonly string[] } | { ok: false, reason: 'rejected' }

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export interface Switches extends Mutable<Required<Omit<PsbtSwitches, 'answerType'>>> {
  /** Bitcoin: the registry name of the answer, `psbt` being the version 2 name. */
  answerType: string | undefined
  /** The person says no on the device. */
  reject: boolean
  /** Answer with the high-s twin of the signature, and the recovery bit that goes with it. */
  highS: boolean
  /** Sign with another private key than the one at the requested path (a sibling path of this seed, or another device's). */
  signWith: ((path: string) => Uint8Array) | undefined
  /** Answer another request's id. */
  otherRequestId: boolean
  /** Leave the request id out of the answer. */
  noRequestId: boolean
  /** Write `v` as stripped big-endian bytes, so that a typed transaction's 0 is no byte at all. */
  strippedV: boolean
  /** Replace what the firmware writes after r and s. */
  v: Uint8Array | undefined
  /** Bitcoin messages: the header byte of the signature, in place of the 27 + 4 + recovery id the firmware writes. */
  header: number | undefined
  /** Bitcoin messages: the key the answer names as the one that signed, in place of the key at the path. */
  publicKey: Uint8Array | undefined
  /** Show the answer as fragments of this many bytes (a code of several parts), where it is one part by default. */
  answerFragment: number | undefined
  /** Answer only when this promise settles: a person who has not decided yet. */
  wait: Promise<unknown> | undefined
  /** Sign these 32 bytes, not the request's digest: a device that signed something else. */
  digest: Uint8Array | undefined
  /** Write these bytes as r and s, not a signature. */
  rs: Uint8Array | undefined
  /** Batches only. */
  batch: BatchSwitches
}

/** How a batch's answer goes wrong, which the switches above (high s, a digest, `v`, ...) do for every element at once. Elements count from 0. */
export interface BatchSwitches {
  /** Answer the elements in the opposite order, as a device that does not keep the order might. */
  reverse: boolean
  /** The element that is signed over another digest. */
  wrongAt: number | undefined
  /** The element whose answer carries another request's id. */
  otherIdAt: number | undefined
  /** Leave the last element's answer out. */
  dropLast: boolean
  /** Answer the first element in place of the last. */
  repeatFirst: boolean
  /** Add an answer for a request that was not asked. */
  extra: boolean
}

export interface SoftKeystoneOptions {
  readonly name?: string
  readonly firmware?: string
}

const OTHER_REQUEST = Uint8Array.from({ length: 16 }, (_, index) => 0xa0 + index)

export class SoftKeystone extends SoftwareDevice {
  readonly switches: Switches = { signUnasked: false, changeOutput: false, sighashNone: false, badSignature: false, finalize: false, dropSecond: false, zeroAux: false, answerType: undefined, reject: false, highS: false, signWith: undefined, otherRequestId: false, noRequestId: false, strippedV: false, v: undefined, header: undefined, publicKey: undefined, answerFragment: undefined, wait: undefined, digest: undefined, rs: undefined, batch: { reverse: false, wrongAt: undefined, otherIdAt: undefined, dropLast: false, repeatFirst: false, extra: false } }
  /** Every code the host showed, as it was shown. */
  readonly shown: Shown[] = []
  /** Every request the firmware read and accepted, as the firmware read it. */
  readonly seen: DeviceRequest[] = []
  /** The firmware's word for every request it refused. */
  readonly refusals: string[] = []
  /** What the device wrote after the request id, as signature bytes (r, s and `v`), for every answer. */
  readonly answers: Uint8Array[] = []
  /** Every batch the firmware read and accepted, as its requests were read. */
  readonly batches: DeviceRequest[][] = []
  /** Every Bitcoin message request the firmware read and accepted, as the firmware read it. */
  readonly messages: MessageRequest[] = []
  /** Every PSBT the firmware read and accepted, as the firmware read it, and the parts it came in. */
  readonly psbts: Array<{ psbt: Uint8Array, parts: number }> = []
  /** The parts of the last answer shown. */
  lastParts: string[] = []
  /** How many times the host asked, whatever the device made of it. */
  asked = 0
  readonly name: string
  readonly firmware: string

  constructor (seed: Uint8Array, options: SoftKeystoneOptions = {}) {
    super(seed)
    this.name = options.name ?? 'Keystone 3 Pro'
    this.firmware = options.firmware ?? '1.1.0'
  }

  /** What the device shows for "OKX Wallet": Ethereum and Bitcoin in one code, written as the firmware writes it (`okx.ts`). */
  okxCode (options: OkxOptions = {}, paths: readonly string[] = OKX_PATHS): string {
    return okxCode(this, paths, { device: this.name, firmware: this.firmware, ...options })
  }

  /** The `device` of the host. */
  readonly exchange = async (shown: Shown): Promise<Exchanged> => {
    this.asked += 1
    this.shown.push(shown)
    await Promise.resolve()
    if (/^ur:crypto-psbt\//i.test(shown.parts[0] ?? '')) return await this.signPsbt(shown)
    if (/^ur:btc-sign-request\//i.test(shown.parts[0] ?? '')) return await this.signMessage(shown)
    if (/^ur:eth-batch-sign-request\//i.test(shown.parts[0] ?? '')) return await this.signBatch(shown)
    let request: DeviceRequest
    try {
      request = readRequest(readCode(shown.parts))
      checkRequest(request, this.master)
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      this.refusals.push(error.word)
      return { ok: false, reason: 'rejected' }
    }
    this.seen.push(request)
    if (this.switches.wait !== undefined) await this.switches.wait
    if (this.switches.reject) return { ok: false, reason: 'rejected' }
    return this.answer(request)
  }

  /** The Bitcoin side: a `crypto-psbt` in, the same PSBT signed out, or the firmware's refusal. */
  private async signPsbt (shown: Shown): Promise<Exchanged> {
    let answer: Uint8Array
    try {
      const psbt = readPsbtCode(shown.parts)
      this.psbts.push({ psbt, parts: shown.parts.length })
      if (this.switches.wait !== undefined) await this.switches.wait
      if (this.switches.reject) return { ok: false, reason: 'rejected' }
      answer = signLikeFirmware(this, psbt, EXPORTED, this.switches)
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      this.refusals.push(error.word)
      return { ok: false, reason: 'rejected' }
    }
    this.lastParts = psbtAnswerParts(answer, { type: this.switches.answerType, fragment: this.switches.answerFragment })
    return { ok: true, parts: this.lastParts }
  }

  /** The Bitcoin message side: a `btc-sign-request` in, a `btc-signature` out, or the firmware's refusal. */
  private async signMessage (shown: Shown): Promise<Exchanged> {
    let request: MessageRequest
    try {
      request = readMessageRequest(readCode(shown.parts, 'btc-sign-request'))
      checkMessageRequest(request, this.master)
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      this.refusals.push(error.word)
      return { ok: false, reason: 'rejected' }
    }
    this.messages.push(request)
    if (this.switches.wait !== undefined) await this.switches.wait
    if (this.switches.reject) return { ok: false, reason: 'rejected' }
    const node = this.node(request.path)
    const key: Uint8Array = this.switches.signWith === undefined ? node.privateKey : this.switches.signWith(request.path)
    const { r, s, recovery } = sign(this.switches.digest ?? signedMessageDigest(request.message), key, { highS: this.switches.highS })
    const signature = Uint8Array.from([this.switches.header ?? 27 + 4 + recovery, ...(this.switches.rs ?? [...r, ...s])])
    this.answers.push(signature)
    const map = new Map<Cbor, Cbor>()
    if (request.requestId !== undefined && !this.switches.noRequestId) map.set(1, new Tagged(37, this.switches.otherRequestId ? OTHER_REQUEST : request.requestId))
    map.set(2, signature)
    map.set(3, this.switches.publicKey ?? Uint8Array.from(node.publicKey as Uint8Array))
    const encoder = new UREncoder(new UR(Buffer.from(encode(map)), 'btc-signature'), this.switches.answerFragment ?? 100_000)
    this.lastParts = encoder.encodeWhole().map((part: string) => part.toUpperCase())
    return { ok: true, parts: this.lastParts }
  }

  /** The signature of one request as the firmware writes it (r, s, then `v`) and the request id it carries, or undefined when the device refuses to sign. */
  private signature (request: DeviceRequest, options: { digest?: Uint8Array } = {}): { signature: Uint8Array, id: Uint8Array | undefined } | undefined {
    const node = this.node(request.path)
    if (request.address !== undefined && !addressOfKey(node.publicKey).every((byte, at) => byte === request.address?.[at])) {
      this.refusals.push('AddressMismatch')
      return undefined
    }
    let digest: Uint8Array
    let chain: bigint | undefined
    try {
      ({ digest, chain } = digestOf(request))
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      this.refusals.push(error.word)
      return undefined
    }
    const key: Uint8Array = this.switches.signWith === undefined ? node.privateKey : this.switches.signWith(request.path)
    const { r, s, recovery } = sign(options.digest ?? this.switches.digest ?? digest, key, { highS: this.switches.highS })
    const v = this.switches.v ?? vOf(request, chain, recovery, { stripped: this.switches.strippedV })
    const signature = Uint8Array.from([...(this.switches.rs ?? [...r, ...s]), ...v])
    this.answers.push(signature)
    return { signature, id: this.switches.otherRequestId ? OTHER_REQUEST : request.requestId }
  }

  private answerMap (signature: Uint8Array, id: Uint8Array | undefined): Map<Cbor, Cbor> {
    const map = new Map<Cbor, Cbor>()
    if (id !== undefined && !this.switches.noRequestId) map.set(1, new Tagged(37, id))
    map.set(2, signature)
    return map
  }

  /** A QR code is read in its alphanumeric mode, which is upper case. */
  private show (type: string, body: Cbor): Exchanged {
    const encoder = new UREncoder(new UR(Buffer.from(encode(body)), type), this.switches.answerFragment ?? 100_000)
    this.lastParts = encoder.encodeWhole().map((part: string) => part.toUpperCase())
    return { ok: true, parts: this.lastParts }
  }

  private answer (request: DeviceRequest): Exchanged {
    const signed = this.signature(request)
    if (signed === undefined) return { ok: false, reason: 'rejected' }
    return this.show('eth-signature', this.answerMap(signed.signature, signed.id))
  }

  /** The batch side: an `eth-batch-sign-request` in, an `eth-batch-signature` of one signature for each request out, or the firmware's refusal. */
  private async signBatch (shown: Shown): Promise<Exchanged> {
    let requests: DeviceRequest[]
    try {
      requests = readBatchRequests(readCode(shown.parts, 'eth-batch-sign-request'))
      checkBatch(requests, this.master)
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      this.refusals.push(error.word)
      return { ok: false, reason: 'rejected' }
    }
    this.batches.push(requests)
    if (this.switches.wait !== undefined) await this.switches.wait
    if (this.switches.reject) return { ok: false, reason: 'rejected' }
    const { wrongAt, otherIdAt } = this.switches.batch
    const answers: Cbor[] = []
    for (const [at, request] of requests.entries()) {
      const signed = this.signature(request, wrongAt === at ? { digest: keccak256(new TextEncoder().encode('something else')) } : {})
      if (signed === undefined) return { ok: false, reason: 'rejected' }
      answers.push(new Tagged(402, this.answerMap(signed.signature, otherIdAt === at ? OTHER_REQUEST : signed.id)))
    }
    if (this.switches.batch.repeatFirst) answers[answers.length - 1] = answers[0] as Cbor
    if (this.switches.batch.dropLast) answers.pop()
    if (this.switches.batch.extra) answers.push(new Tagged(402, this.answerMap(new Uint8Array(65), OTHER_REQUEST)))
    if (this.switches.batch.reverse) answers.reverse()
    return this.show('eth-batch-signature', new Map<Cbor, Cbor>([[1, answers]]))
  }
}
