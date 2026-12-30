// PSBTs as the browser builds them, for the tests that sign: every key origin names fingerprint zero, each segwit input carries the
// previous transaction that proves its amount, a Taproot input carries its witness output. The keys come from a software device's seed,
// and the scripts are the library's (`scriptOfKey`), so a test never writes a script by hand.
import { scriptOfKey } from '../../site/account/psbt.js'
import { parsePath } from '../../site/account/key-list.js'
import { RawTx, Transaction, bytesToHex, sha256 } from '../../site/vendor/bitcoin.js'
import type { SoftwareDevice } from './software-device.ts'

/** The sighash types of BIP-143, BIP-341 and Bitcoin Core, by their published values (not the library's constants, which a test then checks). */
export const HASH = { DEFAULT: 0, ALL: 1, NONE: 2, SINGLE: 3, ALL_ANYONECANPAY: 0x81 } as const

export type Kind = 'wpkh' | 'tr' | 'sh(wpkh)' | 'pkh'
const PURPOSE: Record<Kind, number> = { pkh: 44, 'sh(wpkh)': 49, wpkh: 84, tr: 86 }
const HARDENED = 2 ** 31

export interface KeyAt {
  readonly kind: Kind
  readonly path: string
  /** Compressed, 33 bytes, whatever the kind. */
  readonly publicKey: Uint8Array
  readonly script: Uint8Array
}

/** The key of a device's seed at `m/<purpose>'/<coin>'/0'/<chain>/<index>`. */
export function keyOf (device: SoftwareDevice, kind: Kind, index: number, chain = 0, coin = 0): KeyAt {
  const path = `m/${String(PURPOSE[kind])}'/${String(coin)}'/0'/${String(chain)}/${String(index)}`
  const publicKey = device.node(path).publicKey as Uint8Array
  return { kind, path, publicKey, script: scriptOfKey(kind, publicKey) as Uint8Array }
}

/** The numbers a PSBT writes for a path. */
export const segmentsOf = (path: string): number[] => (parsePath(path) as Array<{ index: number, hardened: boolean }>).map(({ index, hardened }) => index + (hardened ? HARDENED : 0))

/** The key origin fields of an input or an output for `key`, under `fingerprint` (zero, as the browser writes it). */
export function originOf (key: KeyAt, fingerprint = 0): Record<string, unknown> {
  const path = segmentsOf(key.path)
  if (key.kind === 'tr') {
    const internal = key.publicKey.subarray(1)
    return { tapInternalKey: internal, tapBip32Derivation: [[internal, { hashes: [], der: { fingerprint, path } }]] }
  }
  return { bip32Derivation: [[key.publicKey, { fingerprint, path }]] }
}

export interface Funding {
  readonly raw: Uint8Array
  /** The id an outpoint spells: the double hash, reversed. */
  readonly txid: string
}

/** A transaction that pays `outputs` from a made-up input: only its id and outputs matter to the one that spends them. */
export function funding (outputs: ReadonlyArray<{ script: Uint8Array, amount: bigint }>, salt: number): Funding {
  const input = { txid: Uint8Array.from({ length: 32 }, (_, at) => (at === 0 ? salt : 0)), index: 0, finalScriptSig: new Uint8Array(), sequence: 0xffffffff }
  const raw = RawTx.encode({ version: 2, segwitFlag: false, inputs: [input], outputs: outputs.map(({ script, amount }) => ({ script, amount })), lockTime: 0 })
  return { raw, txid: bytesToHex(sha256(sha256(raw)).reverse()) }
}

export interface SpendInput {
  readonly key: KeyAt
  readonly amount: bigint
  /** Write the key origin (default true); a foreign input that names no key is `false`. */
  readonly origin?: boolean
  /** The fingerprint of the origin, zero by default; another party's input names theirs. */
  readonly fingerprint?: number
  /** Leave out the previous transaction that proves the amount of a segwit or legacy input. */
  readonly noProof?: boolean
  readonly sighashType?: number
  /** Extra fields of the input, such as a script-path leaf. */
  readonly extra?: Record<string, unknown>
}

export interface SpendOutput {
  readonly script: Uint8Array
  readonly amount: bigint
  /** The key the output pays to, when it is change that names its origin. */
  readonly key?: KeyAt
}

export interface Built {
  readonly bytes: Uint8Array
  readonly tx: any
}

/** A version 0 PSBT spending `inputs` into `outputs`, the way the browser's builder writes one. */
export function buildPsbt (inputs: readonly SpendInput[], outputs: readonly SpendOutput[], salt = 1): Built {
  const tx = new Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true })
  inputs.forEach((spend, at) => {
    const made = funding([{ script: spend.key.script, amount: spend.amount }], salt + at)
    const { kind } = spend.key
    const witnessUtxo = { script: spend.key.script, amount: spend.amount }
    tx.addInput({
      txid: made.txid, index: 0, sequence: 0xfffffffd,
      ...(kind === 'pkh' ? {} : { witnessUtxo }),
      ...(kind !== 'tr' && spend.noProof !== true ? { nonWitnessUtxo: made.raw } : {}),
      ...(spend.sighashType === undefined ? {} : { sighashType: spend.sighashType }),
      ...(spend.origin === false ? {} : originOf(spend.key, spend.fingerprint ?? 0)),
      ...(spend.extra ?? {})
    })
  })
  for (const output of outputs) tx.addOutput({ script: output.script, amount: output.amount, ...(output.key === undefined ? {} : originOf(output.key)) })
  return { bytes: tx.toPSBT(0), tx }
}

/** `bytes` read, edited and written again. */
export function edited (bytes: Uint8Array, change: (tx: any) => void): Uint8Array {
  const tx = Transaction.fromPSBT(bytes, { allowUnknownInputs: true, allowUnknownOutputs: true, allowLegacyWitnessUtxo: true, disableScriptCheck: true, allowUnknown: true })
  change(tx)
  return tx.toPSBT(0)
}
