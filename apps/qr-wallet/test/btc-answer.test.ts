import { describe, expect, it } from 'vitest'
import { judgeBtcAnswer } from '../site/account/btc-answer.js'
import { readPsbt } from '../site/account/psbt.js'
import { bytesToHex, secp256k1 } from '../site/vendor/bitcoin.js'
import { signLikeFirmware } from './soft-keystone/bitcoin.ts'
import { HASH, type Kind, type KeyAt, buildPsbt, edited, keyOf } from './support/psbt-builder.ts'
import { mustPrepare, pairedAccount, psbtRequest } from './support/qr-bitcoin.ts'
import { ABANDON_SEED, SoftwareDevice, seedOf } from './support/software-device.ts'

// What the host does with the PSBT a device answered: it writes into the browser's own PSBT only the signatures that pass every rule, and
// refuses the whole answer for anything else, however small. The honest answer is a software Keystone's; each other answer is that PSBT
// edited, so that exactly one rule is broken by each.

const device = new SoftwareDevice(ABANDON_SEED)
const other = new SoftwareDevice(seedOf('another party'))
const { account } = pairedAccount(device)
const payment = { script: keyOf(other, 'wpkh', 4).script, amount: 60_000n }

function asked (kind: Kind, inputs = 1) {
  const key = keyOf(device, kind, 0)
  const spends = Array.from({ length: inputs }, (_, at) => ({ key: at === 0 ? key : keyOf(device, kind, 0, 1), amount: 100_000n }))
  const outputs = kind === 'tr' ? [{ script: keyOf(other, 'tr', 4).script, amount: 60_000n }] : [payment]
  const built = buildPsbt(spends, outputs)
  const prepared = mustPrepare(account, psbtRequest(key.path, built.bytes))
  return { key, prepared, honest: signLikeFirmware(device, prepared.sent) }
}

const judge = (kind: Kind, change: (tx: any, key: KeyAt) => void, inputs = 1): { ok: boolean, detail?: string, psbt?: Uint8Array } => {
  const { key, prepared, honest } = asked(kind, inputs)
  return judgeBtcAnswer(prepared, edited(honest, (tx) => change(tx, key)))
}
const detail = (kind: Kind, change: (tx: any, key: KeyAt) => void, inputs = 1): string | undefined => judge(kind, change, inputs).detail

/** The DER signature as it stands, then with a leading zero in `r` that DER does not allow. */
function padded (signature: Uint8Array): Uint8Array {
  const der = signature.subarray(0, -1)
  const rLength = der[3] as number
  return Uint8Array.of(0x30, (der[1] as number) + 1, 0x02, rLength + 1, 0x00, ...der.subarray(4, 4 + rLength), ...der.subarray(4 + rLength), signature[signature.length - 1] as number)
}

describe('an honest answer', () => {
  for (const kind of ['wpkh', 'sh(wpkh)', 'pkh', 'tr'] as const) {
    it(`of a ${kind} input gives the browser's PSBT with the signature, finalized, and nothing else of the answer`, () => {
      const { prepared, honest } = asked(kind, 2)
      const judged: any = judgeBtcAnswer(prepared, honest)
      expect(judged.ok).toBe(true)
      const result = readPsbt(judged.psbt as Uint8Array) as any
      expect(result.isFinal).toBe(true)
      expect(result.extract().length).toBeGreaterThan(100)
      // The origins are the browser's, with fingerprint zero: the device's never came back.
      expect(bytesToHex(judged.psbt as Uint8Array)).not.toBe(bytesToHex(honest))
      const fingerprints = (result.getInput(0).bip32Derivation ?? []).map(([, origin]: [Uint8Array, any]) => origin.fingerprint)
        .concat((result.getInput(0).tapBip32Derivation ?? []).map(([, origin]: [Uint8Array, any]) => origin.der.fingerprint))
      expect(fingerprints.every((fingerprint: number) => fingerprint === 0)).toBe(true)
    })
  }

  it('is read from the partial signature or from the finalized input, which are the two forms a signer answers', () => {
    for (const kind of ['wpkh', 'sh(wpkh)', 'pkh', 'tr'] as const) {
      const { prepared } = asked(kind, 1)
      const finalized = signLikeFirmware(device, prepared.sent, undefined, { finalize: true })
      expect(judgeBtcAnswer(prepared, finalized).ok, kind).toBe(true)
    }
  })
})

describe('an answer that is not the request signed', () => {
  it('is refused when it is not a PSBT, or says another transaction', () => {
    const { prepared } = asked('wpkh')
    expect(judgeBtcAnswer(prepared, new Uint8Array(20))).toEqual({ ok: false, detail: 'answer-unreadable' })
    expect(detail('wpkh', (tx) => tx.updateOutput(0, { amount: 59_000n }, true))).toBe('answer-altered')
    expect(detail('wpkh', (tx) => tx.addOutput({ script: payment.script, amount: 1n }, true))).toBe('answer-altered')
  })

  it('is refused when an input it was asked to sign has no new signature', () => {
    const { prepared, honest } = asked('wpkh')
    expect(judgeBtcAnswer(prepared, edited(honest, (tx) => { tx.updateInput(0, { finalScriptWitness: undefined, partialSig: undefined }, true) }))).toEqual({ ok: false, detail: 'answer-input-unsigned' })
    expect(judgeBtcAnswer(prepared, prepared.sent)).toEqual({ ok: false, detail: 'answer-input-unsigned' })
  })

  it('is refused when an input it was not asked to sign has one', () => {
    const key = keyOf(device, 'wpkh', 0)
    // The second input is at another index of the account than the request names: the request strips its origin, and a greedy device signs it.
    const asking = buildPsbt([{ key, amount: 100_000n }, { key: keyOf(device, 'wpkh', 7), amount: 100_000n }], [payment])
    const request = mustPrepare(account, psbtRequest(key.path, asking.bytes))
    const greedy = signLikeFirmware(device, request.sent, undefined, { signUnasked: true })
    expect(judgeBtcAnswer(request, greedy)).toEqual({ ok: false, detail: 'answer-signed-unasked-input' })
    expect(request.signs).toHaveLength(1)
  })

  it('takes no field of the answer but its signatures', () => {
    const marker = Uint8Array.from({ length: 24 }, (_, at) => 0xa0 + at)
    const { prepared, honest } = asked('wpkh')
    const judged: any = judgeBtcAnswer(prepared, edited(honest, (tx) => {
      tx.updateInput(0, { redeemScript: marker }, true)
      tx.updateOutput(0, { redeemScript: marker }, true)
    }))
    expect(judged.ok).toBe(true)
    expect(bytesToHex(judged.psbt as Uint8Array)).not.toContain(bytesToHex(marker))
  })
})

describe('a signature that is not one the browser would take', () => {
  it('is refused when it is not canonical DER, is high-S, or has another hash type than ALL', () => {
    expect(detail('wpkh', (tx) => {
      const [[key, signature]] = tx.getInput(0).partialSig
      tx.updateInput(0, { partialSig: undefined }, true)
      tx.updateInput(0, { partialSig: [[key, padded(signature)]] }, true)
    })).toBe('answer-form')
    for (const hashType of [HASH.NONE, HASH.SINGLE, HASH.ALL_ANYONECANPAY, HASH.DEFAULT]) {
      expect(detail('wpkh', (tx) => {
        const [[key, signature]] = tx.getInput(0).partialSig
        tx.updateInput(0, { partialSig: undefined }, true)
        tx.updateInput(0, { partialSig: [[key, Uint8Array.of(...signature.subarray(0, -1), hashType)]] }, true)
      }), String(hashType)).toBe('answer-sighash')
    }
  })

  it('is refused when it is another key\'s, or two different ones are given for one input', () => {
    expect(detail('wpkh', (tx) => {
      const [[, signature]] = tx.getInput(0).partialSig
      tx.updateInput(0, { partialSig: undefined }, true)
      tx.updateInput(0, { partialSig: [[keyOf(device, 'wpkh', 3).publicKey, signature]] }, true)
    })).toBe('answer-form')
    expect(detail('wpkh', (tx) => {
      const [[key, signature]] = tx.getInput(0).partialSig
      const second = (secp256k1 as any).sign(new Uint8Array(32).fill(5), device.node(keyOf(device, 'wpkh', 0).path).privateKey, { lowS: true, prehash: false }).toDERRawBytes()
      tx.updateInput(0, { partialSig: undefined }, true)
      tx.updateInput(0, { partialSig: [[key, signature], [keyOf(device, 'wpkh', 3).publicKey, Uint8Array.of(...second, HASH.ALL)]] }, true)
    })).toBe('answer-form')
  })

  it('is refused when a SegWit input holds a script signature, or a witness of the wrong shape', () => {
    expect(detail('wpkh', (tx) => tx.updateInput(0, { finalScriptSig: Uint8Array.of(0x01, 0x51) }, true))).toBe('answer-form')
    expect(detail('wpkh', (tx) => {
      const [[key, signature]] = tx.getInput(0).partialSig
      tx.updateInput(0, { partialSig: undefined, finalScriptWitness: [signature, key, new Uint8Array(1)] }, true)
    })).toBe('answer-form')
  })

  it('is refused for a legacy input whose script signature is not a signature and a key', () => {
    expect(detail('pkh', (tx) => {
      const [[key, signature]] = tx.getInput(0).partialSig
      tx.updateInput(0, { partialSig: undefined, finalScriptSig: Uint8Array.of(signature.length, ...signature, key.length, ...key, 0x51) }, true)
    })).toBe('answer-form')
  })
})

describe('a Taproot signature', () => {
  it('is refused when it is not 64 bytes, or 65 with the byte ALL', () => {
    // The library does not write a Schnorr signature of another size, so the field is cut or grown in the bytes: the answer is not a PSBT.
    for (const size of [63, 66]) {
      const { prepared, honest } = asked('tr')
      const head = Uint8Array.of(0x01, 0x13, 0x40)
      const at = honest.findIndex((_, i) => head.every((byte, k) => honest[i + k] === byte))
      expect(at).toBeGreaterThan(0)
      const resized = Uint8Array.of(...honest.subarray(0, at), 0x01, 0x13, size, ...Array.from({ length: size }, (_, k) => honest[at + 3 + (k % 64)] as number), ...honest.subarray(at + 3 + 64))
      expect(judgeBtcAnswer(prepared, resized), String(size)).toEqual({ ok: false, detail: 'answer-unreadable' })
    }
    for (const hashType of [0, 2, 3, 0x81]) {
      expect(detail('tr', (tx) => tx.updateInput(0, { tapKeySig: Uint8Array.of(...tx.getInput(0).tapKeySig.subarray(0, 64), hashType) }, true)), String(hashType)).toBe('answer-sighash')
    }
  })

  it('is refused when it does not hold under the output key over the digest, and when a script-path signature comes with it', () => {
    expect(detail('tr', (tx) => {
      const sig = Uint8Array.from(tx.getInput(0).tapKeySig)
      sig[10] = (sig[10] as number) ^ 1
      tx.updateInput(0, { tapKeySig: sig }, true)
    })).toBe('answer-signature')
    expect(detail('tr', (tx, key) => {
      const place = { pubKey: key.publicKey.subarray(1), leafHash: new Uint8Array(32).fill(3) }
      tx.updateInput(0, { tapScriptSig: [[place, new Uint8Array(64)]] }, true)
    })).toBe('answer-form')
  })

  it('is refused when it names the hash type the input does not', () => {
    const key = keyOf(device, 'tr', 0)
    const built = buildPsbt([{ key, amount: 100_000n, sighashType: HASH.ALL }], [{ script: keyOf(other, 'tr', 4).script, amount: 60_000n }])
    const prepared = mustPrepare(account, psbtRequest(key.path, built.bytes))
    const honest = signLikeFirmware(device, prepared.sent)
    expect(judgeBtcAnswer(prepared, honest).ok).toBe(true)
    const defaulted = edited(honest, (tx) => tx.updateInput(0, { tapKeySig: tx.getInput(0).tapKeySig.subarray(0, 64) }, true))
    expect(judgeBtcAnswer(prepared, defaulted)).toEqual({ ok: false, detail: 'answer-sighash' })
  })
})
