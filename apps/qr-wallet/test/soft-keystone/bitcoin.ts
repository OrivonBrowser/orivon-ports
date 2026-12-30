// A Keystone's Bitcoin side, written from the rules of its firmware (`rust/apps/bitcoin/src/transactions/psbt/wrapped_psbt.rs`): it signs
// every input whose key origin names its fingerprint at a path under an account it exported, and refuses the whole PSBT when an origin
// names its fingerprint at a path it cannot derive to the key named; it signs by the key path only, never finalizes, and takes the amount
// from `witness_utxo` or `non_witness_utxo`. `SoftKeystone.exchange` reads the `crypto-psbt` it is shown and answers one under the
// limits of `firmware.ts`; the switches make it misbehave on purpose. The PSBT's CBOR is a byte string, read and written with the folder's
// own CBOR (`cbor.ts`), so a fault in the registry classes that wrote a request cannot hide in the classes that read it.
import { scriptOfKey, textOfPath, viewInput } from '../../site/account/psbt.js'
import { Transaction, sha256, secp256k1 } from '../../site/vendor/bitcoin.js'
import { Buffer, UR, UREncoder } from '../../site/vendor/ur.js'
import { HASH } from '../support/psbt-builder.ts'
import type { SoftwareDevice } from '../support/software-device.ts'
import { decode, encode } from './cbor.ts'
import { readCode, Refusal } from './firmware.ts'

const OPTIONS = { allowUnknownInputs: true, allowUnknownOutputs: true, allowLegacyWitnessUtxo: true, disableScriptCheck: true, allowUnknown: true }

export interface PsbtSwitches {
  /** Sign an input of the PSBT whose output it can derive, whatever the key origins say. */
  readonly signUnasked?: boolean
  /** Take 1000 satoshis off the first output before signing, so the answer is a signature over another transaction. */
  readonly changeOutput?: boolean
  /** Sign with SIGHASH_NONE. */
  readonly sighashNone?: boolean
  /** Answer a high-S signature (ECDSA). */
  readonly highS?: boolean
  /** Answer a signature over another digest, by the right key. */
  readonly badSignature?: boolean
  /** Finalize what it signed, as some other signers do. */
  readonly finalize?: boolean
  /** Leave the second input it could sign unsigned. */
  readonly dropSecond?: boolean
  /** The registry name of the answer: `psbt` is the version 2 name. */
  readonly answerType?: string | undefined
  /** Sign with 32 zero bytes of auxiliary randomness, so a Schnorr signature is the same every time. */
  readonly zeroAux?: boolean
}

export const EXPORTED = ["m/44'/0'/0'", "m/49'/0'/0'", "m/84'/0'/0'", "m/86'/0'/0'"]

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, at) => byte === b[at])

interface Origin { readonly publicKey: Uint8Array, readonly fingerprint: number, readonly path: number[], readonly taproot: boolean }

function originsOf (input: any): Origin[] {
  return [
    ...(input.bip32Derivation ?? []).map(([publicKey, origin]: [Uint8Array, any]) => ({ publicKey, fingerprint: origin.fingerprint, path: origin.path, taproot: false })),
    ...(input.tapBip32Derivation ?? []).map(([publicKey, origin]: [Uint8Array, any]) => ({ publicKey, fingerprint: origin.der.fingerprint, path: origin.der.path, taproot: true }))
  ]
}

function signInput (tx: any, index: number, privateKey: Uint8Array, switches: PsbtSwitches): void {
  const input = tx.getInput(index)
  if (switches.sighashNone === true) tx.updateInput(index, { sighashType: HASH.NONE }, true)
  const named = switches.sighashNone === true ? HASH.NONE : input.sighashType
  tx.signIdx(privateKey, index, named === undefined ? undefined : [named], switches.zeroAux === true ? new Uint8Array(32) : undefined)
}

/** Every key a greedy signer would try for an input it was not asked to sign: the first addresses of the four accounts, both chains. */
function* candidates (device: SoftwareDevice): Generator<{ path: string, node: any, script: Uint8Array }> {
  for (const [kind, purpose] of [['wpkh', 84], ['sh(wpkh)', 49], ['pkh', 44], ['tr', 86]] as const) {
    for (const chain of [0, 1]) {
      for (let index = 0; index < 30; index += 1) {
        const path = `m/${String(purpose)}'/0'/0'/${String(chain)}/${String(index)}`
        const node = device.node(path)
        yield { path, node, script: scriptOfKey(kind, node.publicKey) as Uint8Array }
      }
    }
  }
}

const highS = (signature: Uint8Array): Uint8Array => {
  const parsed = secp256k1.Signature.fromDER(signature.subarray(0, -1))
  return Uint8Array.of(...new secp256k1.Signature(parsed.r, secp256k1.CURVE.n - parsed.s).toDERRawBytes(), signature[signature.length - 1] as number)
}

/**
 * The PSBT as the device signs it. `exported` are the account paths it showed when it was paired.
 * @throws Refusal where the firmware stops
 */
export function signLikeFirmware (device: SoftwareDevice, psbt: Uint8Array, exported: readonly string[] = EXPORTED, switches: PsbtSwitches = {}): Uint8Array {
  const tx: any = Transaction.fromPSBT(psbt, OPTIONS)
  const fingerprint = device.master.fingerprint as number
  if (switches.changeOutput === true) tx.updateOutput(0, { amount: tx.getOutput(0).amount - 1000n }, true)
  const signed: Array<{ index: number, publicKey: Uint8Array, taproot: boolean, privateKey: Uint8Array }> = []
  for (let index = 0; index < tx.inputsLength; index += 1) {
    for (const entry of originsOf(tx.getInput(index))) {
      if (entry.fingerprint !== fingerprint) continue
      const path = textOfPath(entry.path) as string
      const node = device.node(path)
      if (!exported.some((account) => path.startsWith(`${account}/`)) || !sameBytes(entry.publicKey, entry.taproot ? node.publicKey.slice(1) : node.publicKey)) {
        throw new Refusal('CannotDeriveAssociatedPublicKey')
      }
      if (switches.dropSecond === true && signed.length === 1) break
      signInput(tx, index, node.privateKey, switches)
      signed.push({ index, publicKey: node.publicKey, taproot: entry.taproot, privateKey: node.privateKey })
      break
    }
  }
  if (switches.signUnasked === true) {
    const keys = [...candidates(device)]
    for (let index = 0; index < tx.inputsLength; index += 1) {
      if (signed.some((done) => done.index === index)) continue
      const script = viewInput(tx, index).script as Uint8Array | null
      const found = script === null ? undefined : keys.find((candidate) => sameBytes(candidate.script, script))
      if (found === undefined) continue
      if (script !== null && script.length === 34 && tx.getInput(index).tapInternalKey === undefined) tx.updateInput(index, { tapInternalKey: found.node.publicKey.slice(1) }, true)
      signInput(tx, index, found.node.privateKey, switches)
      signed.push({ index, publicKey: found.node.publicKey, taproot: script !== null && script.length === 34, privateKey: found.node.privateKey })
    }
  }
  if (signed.length === 0) throw new Refusal('NoInputToSign')
  for (const { index, publicKey, taproot, privateKey } of signed) {
    if (switches.badSignature === true) {
      const digest = sha256(Uint8Array.of(index))
      if (taproot) tx.updateInput(index, { tapKeySig: undefined }, true)
      else tx.updateInput(index, { partialSig: undefined }, true)
      tx.updateInput(index, taproot ? { tapKeySig: Uint8Array.of(...(secp256k1 as any).sign(digest, privateKey).toCompactRawBytes()) } : { partialSig: [[publicKey, Uint8Array.of(...(secp256k1 as any).sign(digest, privateKey, { lowS: true }).toDERRawBytes(), HASH.ALL)]] }, true)
    } else if (switches.highS === true && !taproot) {
      const [, signature] = (tx.getInput(index).partialSig as Array<[Uint8Array, Uint8Array]>)[0] as [Uint8Array, Uint8Array]
      tx.updateInput(index, { partialSig: undefined }, true)
      tx.updateInput(index, { partialSig: [[publicKey, highS(signature as Uint8Array)]] }, true)
    }
    if (switches.finalize === true) tx.finalizeIdx(index)
  }
  return tx.toPSBT(0)
}

/** The PSBT a `crypto-psbt` code carries (a CBOR byte string), after the firmware's limits on the code. */
export function readPsbtCode (parts: readonly string[]): Uint8Array {
  let value
  try {
    value = decode(readCode(parts, 'crypto-psbt'))
  } catch (error) {
    if (error instanceof Refusal) throw error
    throw new Refusal('CorruptCode')
  }
  if (!(value instanceof Uint8Array)) throw new Refusal('NotAPsbt')
  return value
}

/** The parts of a signed PSBT as a camera gives them: upper case, the last part first, and the first part twice. */
export function psbtAnswerParts (psbt: Uint8Array, options: { type?: string | undefined, fragment?: number | undefined } = {}): string[] {
  const parts = new UREncoder(new UR(Buffer.from(encode(psbt)), options.type ?? 'crypto-psbt'), options.fragment ?? 150).encodeWhole().map((part: string) => part.toUpperCase()) as string[]
  return [...parts].reverse().concat(parts.slice(0, 1))
}
