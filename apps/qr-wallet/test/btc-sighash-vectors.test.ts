import { describe, expect, it } from 'vitest'
import { scriptCodeOf, scriptOfKey, viewInput, readPsbt } from '../site/account/psbt.js'
import { Transaction, bytesToHex, hexToBytes, p2wpkh, schnorr, secp256k1 } from '../site/vendor/bitcoin.js'
import { funding } from './support/psbt-builder.ts'
import { BIP143_P2SH_P2WPKH, BIP143_P2WPKH, BIP341_KEY_PATH, MAINNET_LEGACY } from './support/btc-published.ts'
import { HASH } from './support/psbt-builder.ts'

// The host checks a device's signature over the digest the signing library computes, with the library's own functions (some of which its
// typings mark private). Each is held here to a published vector, so a change in the library that moves a digest fails these first.

const OPTIONS = { allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true, allowLegacyWitnessUtxo: true }
const bytes = (text: string): Uint8Array => hexToBytes(text)

describe('the digest of a native P2WPKH input (BIP-143)', () => {
  const row = BIP143_P2WPKH
  it('is the published sigHash, and the published signature holds under the published key', () => {
    const tx = Transaction.fromRaw(bytes(row.unsignedTx), OPTIONS)
    const digest = tx.preimageWitnessV0(row.inputIndex, scriptCodeOf(bytes(row.publicKey)), HASH.ALL, row.amountSats)
    expect(bytesToHex(digest)).toBe(row.sigHash)
    const signature = bytes(row.signature)
    expect(secp256k1.verify(secp256k1.Signature.fromDER(signature.subarray(0, -1)), digest, bytes(row.publicKey), { prehash: false, lowS: true })).toBe(true)
    expect(signature.at(-1)).toBe(HASH.ALL)
  })

  it('pays the published script from the published key', () => {
    expect(bytesToHex(scriptOfKey('wpkh', bytes(row.publicKey)))).toBe(row.scriptPubKey)
  })
})

describe('the digest of a P2SH-P2WPKH input (BIP-143)', () => {
  const row = BIP143_P2SH_P2WPKH
  it('is the published sigHash, and the published signature holds under the published key', () => {
    const tx = Transaction.fromRaw(bytes(row.unsignedTx), OPTIONS)
    const digest = tx.preimageWitnessV0(row.inputIndex, scriptCodeOf(bytes(row.publicKey)), HASH.ALL, row.amountSats)
    expect(bytesToHex(digest)).toBe(row.sigHash)
    const signature = bytes(row.signature)
    expect(secp256k1.verify(secp256k1.Signature.fromDER(signature.subarray(0, -1)), digest, bytes(row.publicKey), { prehash: false, lowS: true })).toBe(true)
  })

  it('pays the published script, through the published redeem script, from the published key', () => {
    expect(bytesToHex(p2wpkh(bytes(row.publicKey)).script)).toBe(row.redeemScript)
    expect(bytesToHex(scriptOfKey('sh(wpkh)', bytes(row.publicKey)))).toBe(row.scriptPubKey)
  })
})

describe('the digest of a Taproot key-path input (BIP-341)', () => {
  const row = BIP341_KEY_PATH
  for (const input of row.inputs) {
    it(`of input ${String(input.inputIndex)} (hash type ${String(input.hashType)}) is the published sigHash, and the published signature holds under its output key`, () => {
      const tx = Transaction.fromRaw(bytes(row.rawUnsignedTx), OPTIONS)
      const scripts = row.utxosSpent.map((spent) => bytes(spent.scriptPubKey))
      const amounts = row.utxosSpent.map((spent) => spent.amountSats)
      const digest = tx.preimageWitnessV1(input.inputIndex, scripts, input.hashType, amounts)
      expect(bytesToHex(digest)).toBe(input.sigHash)
      const witness = bytes(input.witness)
      expect(witness.length).toBe(input.hashType === HASH.DEFAULT ? 64 : 65)
      const script = scripts[input.inputIndex] as Uint8Array
      expect(schnorr.verify(witness.subarray(0, 64), digest, script.subarray(2))).toBe(true)
    })
  }
})

describe('the legacy digest, over a transaction of Bitcoin\'s chain (block 128835)', () => {
  const row = MAINNET_LEGACY
  const tx = Transaction.fromRaw(bytes(row.rawTx), OPTIONS)

  row.inputs.forEach((input, index) => {
    it(`holds the signature that spent input ${String(index)}, a ${index === 1 ? 'P2PKH' : 'P2PK'} output`, () => {
      const signature = bytes(input.signature)
      expect(signature.at(-1)).toBe(HASH.ALL)
      const digest = tx.preimageLegacy(index, bytes(input.scriptPubKey), HASH.ALL)
      // The wallets of 2011 did not make low-S signatures: the chain holds them as they were.
      expect(secp256k1.verify(secp256k1.Signature.fromDER(signature.subarray(0, -1)), digest, bytes(input.publicKey), { prehash: false, lowS: false })).toBe(true)
    })
  })

  it('does not hold for a script the signature was not made over', () => {
    const second = row.inputs[1] as { scriptPubKey: string, signature: string, publicKey: string }
    const other = bytes(second.scriptPubKey.replace('12ab8dc5', '12ab8dc6'))
    const signature = bytes(second.signature)
    const digest = tx.preimageLegacy(1, other, HASH.ALL)
    expect(secp256k1.verify(secp256k1.Signature.fromDER(signature.subarray(0, -1)), digest, bytes(second.publicKey), { prehash: false, lowS: false })).toBe(false)
  })
})

describe('the proof an input gives of the output it spends', () => {
  const row = MAINNET_LEGACY

  /** A PSBT of one input, the one that spends output 0 of `row.previousRawTx`, with what an input may carry as proof. */
  function spend (proof: Record<string, unknown>): Uint8Array {
    const raw = Transaction.fromRaw(bytes(row.rawTx), OPTIONS)
    const input = raw.getInput(1)
    const tx = new Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true })
    tx.addInput({ txid: input.txid, index: input.index, ...proof })
    tx.addOutput({ script: bytes('0014' + '11'.repeat(20)), amount: 1000n })
    return tx.toPSBT(0)
  }

  function view (psbt: Uint8Array): ReturnType<typeof viewInput> {
    const read = readPsbt(psbt)
    if (read === null) throw new Error('the PSBT was not read')
    return viewInput(read, 0)
  }

  it('is the previous transaction, when it hashes to the outpoint, and then script and amount are its output\'s', () => {
    const found = view(spend({ nonWitnessUtxo: bytes(row.previousRawTx) }))
    expect(found).toMatchObject({ proof: 'previous-transaction', contradictory: false, amount: 10_000_000_000n })
    expect(bytesToHex(found.script as Uint8Array)).toBe(row.inputs[1]?.scriptPubKey)
  })

  it('is not a PSBT the library reads when a witness output beside it says another amount or another script', () => {
    const script = bytes('0014' + 'aa'.repeat(20))
    const made = funding([{ script, amount: 70_000n }], 1)
    const lie = (witnessUtxo: { script: Uint8Array, amount: bigint }): Uint8Array => {
      const tx = new Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true, disableScriptCheck: true })
      tx.addInput({ txid: made.txid, index: 0, nonWitnessUtxo: made.raw, witnessUtxo })
      tx.addOutput({ script, amount: 1000n })
      return tx.toPSBT(0)
    }
    expect(view(lie({ script, amount: 70_000n }))).toMatchObject({ proof: 'previous-transaction', contradictory: false, amount: 70_000n })
    expect(readPsbt(lie({ script, amount: 60_000n }))).toBeNull()
    expect(readPsbt(lie({ script: bytes('0014' + 'bb'.repeat(20)), amount: 70_000n }))).toBeNull()
  })

  it('is not a PSBT at all when the previous transaction is not the one the outpoint names', () => {
    expect(readPsbt(spend({ nonWitnessUtxo: bytes(row.rawTx) }))).toBeNull()
  })

  it('is nothing for a witness output alone, but for a Taproot output it is the amount its signature commits to', () => {
    const p2wpkh = view(spend({ witnessUtxo: { script: bytes('0014' + '33'.repeat(20)), amount: 5000n } }))
    expect(p2wpkh).toMatchObject({ proof: 'none', contradictory: false, amount: null })
    expect(bytesToHex(p2wpkh.script as Uint8Array)).toBe('0014' + '33'.repeat(20))
    expect(view(spend({ witnessUtxo: { script: bytes('5120' + '44'.repeat(32)), amount: 5000n } }))).toMatchObject({ proof: 'taproot-commitment', amount: 5000n })
    expect(view(spend({}))).toMatchObject({ proof: 'none', contradictory: false, script: null, amount: null })
  })
})
