// What a Keystone does with an `eth-batch-sign-request`, written from the rules of its firmware and not copied from its code:
//
//   - `rust/rust_c/src/ethereum/mod.rs`, `eth_check_batch_tx` and `eth_check_then_parse_batch_tx`: every request names the device's master
//     fingerprint (else `InvalidMasterFingerprint` or `MasterFingerprintMismatch`), every request has the same derivation path (else
//     `InvalidHDPath`, which is also what a batch of none says), each is a legacy transaction or a typed one of type 0x02 (messages and typed
//     data are `UnsupportedTransaction`, "Batch signing Message");
//   - `rust/apps/ethereum/src/batch_tx_rules.rs`, `rule_swap`, over the transactions' call data as hex: one to three of them; with two, the
//     first is an ERC-20 `approve` (exactly 136 hex characters, selector 095ea7b3); with three, the first is an `approve` of 0 and the second
//     an `approve`; the last of two or three is the swap and is not read. Anything else is `InvalidSwapTransaction`;
//   - `eth_sign_batch_tx`: one `eth-signature` for each request in the order asked, each with its own request id, in an `eth-batch-signature`.
//
// The code is read under the same limits as any other (`readCode`). The `approve` is read off the call data as text, as the firmware reads
// it, and not with the host's own byte reading, so that a fault in the host's cannot hide in the same code.
import { decode, Tagged } from './cbor.ts'
import type { Cbor } from './cbor.ts'
import { readRequestFields, Refusal } from './firmware.ts'
import type { DeviceRequest } from './firmware.ts'
import { rlpDecode } from './rlp.ts'
import type { Rlp } from './rlp.ts'

const refuse = (word: string): never => { throw new Refusal(word) }

/** The requests of a batch's CBOR: the map `{1: [#6.401(eth-sign-request), ...]}`, each element read as a request of its own. */
export function readBatchRequests (cbor: Uint8Array): DeviceRequest[] {
  let map: Cbor
  try {
    map = decode(cbor)
  } catch {
    return refuse('NotARequest')
  }
  const list = map instanceof Map ? map.get(1) : undefined
  if (!Array.isArray(list)) return refuse('NotARequest')
  return list.map((element) => {
    if (!(element instanceof Tagged) || !(element.value instanceof Map)) return refuse('NotARequest')
    return readRequestFields(element.value)
  })
}

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

/** The call data of a transaction as lower-case hex with no prefix, which is what the firmware's rule is given. */
function inputOf (request: DeviceRequest): string {
  const typed = request.dataType === 4
  let fields: Rlp
  try {
    fields = rlpDecode(typed ? request.signData.subarray(1) : request.signData)
  } catch {
    return refuse('InvalidTransaction')
  }
  const data = Array.isArray(fields) ? fields[typed ? 7 : 5] : undefined
  return data instanceof Uint8Array ? hexOf(data) : refuse('InvalidTransaction')
}

/** `parse_erc20_approval(input, 0)`: the spender and the amount as a decimal string, or the firmware's refusal of a call that is no approval. */
function approval (input: string): { spender: string, value: string } {
  if (input.length !== 136) return refuse('InvalidSwapTransaction')
  if (input.slice(0, 8) !== '095ea7b3') return refuse('InvalidSwapTransaction')
  return { spender: `0x${input.slice(32, 72)}`, value: BigInt(`0x${input.slice(72)}`).toString() }
}

/** What the firmware refuses of a batch before it shows anything. */
export function checkBatch (requests: readonly DeviceRequest[], own: { fingerprint: number }): void {
  for (const request of requests) {
    if (request.fingerprint === undefined) refuse('InvalidMasterFingerprint')
    if (request.fingerprint !== own.fingerprint) refuse('MasterFingerprintMismatch')
  }
  const [first] = requests
  if (first === undefined || requests.some((request) => request.path !== first.path)) refuse('InvalidHDPath')
  const inputs: string[] = []
  for (const request of requests) {
    // The device's own key list: a path under an exported account of Ethereum, as for a request of its own.
    if (!request.path.startsWith("m/44'/60'/")) refuse('InvalidHDPath')
    if (request.dataType === 1) {
      if ((request.signData[0] ?? 0) < 0xc0) refuse('UnsupportedTransaction')
    } else if (request.dataType === 4) {
      if (request.signData[0] !== 0x02) refuse('UnsupportedTransaction')
    } else {
      refuse('UnsupportedTransaction')
    }
    inputs.push(inputOf(request))
  }
  if (inputs.length > 3) refuse('InvalidSwapTransaction')
  if (inputs.length === 2) approval(inputs[0] as string)
  if (inputs.length === 3) {
    if (approval(inputs[0] as string).value !== '0') refuse('InvalidSwapTransaction')
    approval(inputs[1] as string)
  }
}
