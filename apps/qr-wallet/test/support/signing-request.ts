// The requests a signing panel is shown and the answers a device gives, as real registry items: the panel's tests build their codes from
// these, so a part is what a device shows and a camera reads.
import { Buffer, CryptoPSBT, EthSignRequest, ETHSignature } from '../../site/vendor/ur.js'

const { EthDataType } = await import('../../site/vendor/ur.js') as unknown as { EthDataType: { personalMessage: number } }

export const ID = 'request-1'
export const request = (length: number) => EthSignRequest.constructETHRequest(Buffer.alloc(length, 0x61), EthDataType.personalMessage, "M/44'/60'/0'/0/0", '12345678', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', undefined, undefined, 'Orivon')
export const signature = (fill = 7) => new ETHSignature(Buffer.alloc(65, fill), Buffer.from('9b1deb4d3b7d4bad9bdd2b0d7b3dcb6d', 'hex'))
export const answerParts = (size = 20, fill = 7): string[] => signature(fill).toUREncoder(size).encodeWhole()
export const psbtParts = (): string[] => new CryptoPSBT(Buffer.alloc(300, 1)).toUREncoder(60).encodeWhole()

export function message (overrides: Record<string, unknown> = {}) {
  const cbor = Uint8Array.from(request(900).toCBOR())
  return { type: 'request', id: ID, urType: 'eth-sign-request', cbor, fragmentSize: 200, accept: ['eth-signature'], position: undefined, ...overrides }
}

