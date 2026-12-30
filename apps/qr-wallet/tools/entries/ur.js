// The UR layer, in one output so that the text codec, the registries and the Buffer they share exist once: UR text,
// Bytewords and fountain codes (`@ngraveio/bc-ur`), the types a QR signer speaks (the base registry, the four Ethereum
// messages from their own files, the two Bitcoin messages).
import { patchTags } from '@keystonehq/bc-ur-registry'
import { ExtendedRegistryTypes } from '../node_modules/@keystonehq/bc-ur-registry-eth/dist/RegistryType.mjs'

// The Ethereum registry's index (which this entry does not load: it also pulls `hdkey` and `@ethereumjs/util`, MPL-2.0)
// registers the CBOR tags of its own types as it loads. These are the same tags, registered the same way.
patchTags(Object.values(ExtendedRegistryTypes).filter((type) => !!type.getTag()).map((type) => type.getTag()))

export { UR, UREncoder, URDecoder } from '@ngraveio/bc-ur'
export { Buffer } from 'buffer'
export {
  Bytes, CryptoAccount, CryptoCoinInfo, CryptoCoinInfoNetwork, CryptoCoinInfoType, CryptoECKey, CryptoHDKey, CryptoKeypath, CryptoMultiAccounts,
  CryptoOutput, CryptoPSBT, CryptoPSBTExtend, DataItem, MultiKey, PathComponent, RegistryItem, RegistryType, ScriptExpressions, URRegistryDecoder, extend
} from '@keystonehq/bc-ur-registry'
export { EthSignRequest, DataType as EthDataType } from '../node_modules/@keystonehq/bc-ur-registry-eth/dist/EthSignRequest.mjs'
export { ETHSignature } from '../node_modules/@keystonehq/bc-ur-registry-eth/dist/EthSignature.mjs'
export { ETHBatchSignRequest } from '../node_modules/@keystonehq/bc-ur-registry-eth/dist/EthBatchSignRequest.mjs'
export { ETHBatchSignature } from '../node_modules/@keystonehq/bc-ur-registry-eth/dist/EthBatchSignature.mjs'
export { BtcSignRequest, DataType as BtcDataType, BtcSignature } from '../node_modules/@keystonehq/bc-ur-registry-btc/dist/bc-ur-registry-btc.esm.js'
