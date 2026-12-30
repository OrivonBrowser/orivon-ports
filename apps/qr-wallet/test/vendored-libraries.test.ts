import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserAvailable, browserModule, NEEDS_BROWSER } from './support/browser.ts'

// What the vendored files do, not only that they are the files the build gives: each is loaded as the page loads it and
// made to answer published vectors (the registries' own fixtures, BIP-84 and BIP-86 addresses, EIP-712's Mail example).

const VENDOR = new URL('../site/vendor/', import.meta.url).pathname
const load = async <T = any>(name: string): Promise<T> => await import(pathToFileURL(join(VENDOR, name)).href) as T

// The registry classes are built over the bundle's own `Buffer`: a Node `Buffer` handed to them is written as an array of numbers.
const { Buffer: UrBuffer } = await load('ur.js')

const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex')
const REQUEST_ID = '9b1deb4d3b7d4bad9bdd2b0d7b3dcb6d'
// The crypto-account of the registry's own tests: six outputs under the master fingerprint 37b5eed4.
const ACCOUNT_HEX = 'A2011A37B5EED40286D90193D9012FA403582103EB3E2863911826374DE86C231A4B76F0B89DFA174AFB78D7F478199884D9DD320458206456A5DF2DB0F6D9AF72B2A1AF4B25F45200ED6FCC29C3440B311D4796B70B5B06D90130A10186182CF500F500F5081A99F9CDF7D90190D90194D9012FA403582102C7E4823730F6EE2CF864E2C352060A88E60B51A84E89E4C8C75EC22590AD6B690458209D2F86043276F9251A4A4F577166A5ABEB16B6EC61E226B5B8FA11038BFDA42D06D90130A101861831F500F500F5081AA80F7CDBD90194D9012FA403582103FD433450B6924B4F7EFDD5D1ED017D364BE95AB2B592DC8BDDB3B00C1C24F63F04582072EDE7334D5ACF91C6FDA622C205199C595A31F9218ED30792D301D5EE9E3A8806D90130A101861854F500F500F5081A0D5DE1D7D90190D9012FA4035821035CCD58B63A2CDC23D0812710603592E7457573211880CB59B1EF012E168E059A04582088D3299B448F87215D96B0C226235AFC027F9E7DC700284F3E912A34DAEB1A2306D90130A10182182DF5081A37B5EED4D90190D90191D9012FA4035821032C78EBFCABDAC6D735A0820EF8732F2821B4FB84CD5D6B26526938F90C0507110458207953EFE16A73E5D3F9F2D4C6E49BD88E22093BBD85BE5A7E862A4B98A16E0AB606D90130A101881830F500F500F501F5081A59B69B2AD90191D9012FA40358210260563EE80C26844621B06B74070BAF0E23FB76CE439D0237E87502EBBD3CA3460458202FA0E41C9DC43DC4518659BFCEF935BA8101B57DBC0812805DD983BC1D34B81306D90130A101881830F500F500F502F5081A59B69B2A'

describe('each vendored module imports in Node', () => {
  const EXPECTED: Record<string, string[]> = {
    'ur.js': ['UR', 'UREncoder', 'URDecoder', 'Buffer', 'CryptoPSBT', 'CryptoAccount', 'CryptoHDKey', 'CryptoKeypath', 'EthSignRequest', 'ETHSignature', 'ETHBatchSignRequest', 'ETHBatchSignature', 'BtcSignRequest', 'BtcSignature'],
    'bitcoin.js': ['Transaction', 'HDKey', 'p2wpkh', 'p2tr', 'secp256k1', 'schnorr', 'sha256', 'base58check', 'bech32'],
    'eth-digest.js': ['keccak_256', 'hashTypedData'],
    'qr-draw.js': ['qrcode'],
    'qr-read.js': ['readBarcodes', 'prepareZXingModule', 'setZXingModuleOverrides']
  }
  for (const [file, names] of Object.entries(EXPECTED)) {
    it(`${file} loads and exports what the host modules take from it`, async () => {
      const module = await load(file)
      for (const name of names) expect(module[name], `${file} exports ${name}`).toBeDefined()
    })
  }

  it('holds no import of its own: a page loads each file with nothing else beside it', () => {
    for (const file of Object.keys(EXPECTED)) expect(readFileSync(join(VENDOR, file), 'utf8'), file).not.toMatch(/^import\s.+\sfrom\s/m)
  })
})

describe('the UR layer', () => {
  const PSBT_HEX = '70736274ff01009a020000000258e87a21b56daf0c23be8e7070456c336f7cbaa5c8757924f545887bb2abdd750000000000ffffffff838d0427d0ec650a68aa46bb0b098aea4422c071b2ca78352a077959d07cea1d0100000000ffffffff0270aaf00800000000160014d85c2b71d0060b09c9886aeb815e50991dda124d00e1f5050000000016001400aea9a2e5f0f876a588df5546e8742d1d87008f000000000000000000'
  const PSBT_UR = 'ur:crypto-psbt/hdosjojkidjyzmadaenyaoaeaeaeaohdvsknclrejnpebncnrnmnjojofejzeojlkerdonspkpkkdkykfelokgprpyutkpaeaeaeaeaezmzmzmzmlslgaaditiwpihbkispkfgrkbdaslewdfycprtjsprsgksecdratkkhktikewdcaadaeaeaeaezmzmzmzmaojopkwtayaeaeaeaecmaebbtphhdnjstiambdassoloimwmlyhygdnlcatnbggtaevyykahaeaeaeaecmaebbaeplptoevwwtyakoonlourgofgvsjydpcaltaemyaeaeaeaeaeaeaeaeaebkgdcarh'

  it('writes a PSBT as the single-part UR the registry publishes, and reads it back', async () => {
    const { CryptoPSBT, URDecoder } = await load('ur.js')
    const written = new CryptoPSBT(UrBuffer.from(PSBT_HEX, 'hex')).toUREncoder(1000).nextPart()
    expect(written).toBe(PSBT_UR)
    const decoder = new URDecoder()
    decoder.receivePart(PSBT_UR)
    expect(decoder.isComplete() && decoder.isSuccess()).toBe(true)
    const ur = decoder.resultUR()
    expect(ur.type).toBe('crypto-psbt')
    expect(hexOf(CryptoPSBT.fromCBOR(ur.cbor).getPSBT())).toBe(PSBT_HEX)
  })

  it('reads the registry\'s crypto-account: master fingerprint, then each output\'s script, key, chain code and path', async () => {
    const { CryptoAccount, ScriptExpressions } = await load('ur.js')
    const account = CryptoAccount.fromCBOR(UrBuffer.from(ACCOUNT_HEX, 'hex'))
    expect(hexOf(account.getMasterFingerprint())).toBe('37b5eed4')
    const outputs = account.getOutputDescriptors()
    expect(outputs).toHaveLength(6)
    expect(outputs[0].getScriptExpressions()).toStrictEqual([ScriptExpressions.PUBLIC_KEY_HASH])
    expect(hexOf(outputs[0].getHDKey().getKey())).toBe('03eb3e2863911826374de86c231a4b76f0b89dfa174afb78d7f478199884d9dd32')
    expect(hexOf(outputs[0].getHDKey().getChainCode())).toBe('6456a5df2db0f6d9af72b2a1af4b25f45200ed6fcc29c3440b311d4796b70b5b')
    expect(outputs[0].getHDKey().getOrigin().getPath()).toBe("44'/0'/0'")
    expect(outputs[2].getScriptExpressions()).toStrictEqual([ScriptExpressions.WITNESS_PUBLIC_KEY_HASH])
    expect(hexOf(outputs[2].getHDKey().getKey())).toBe('03fd433450b6924b4f7efdd5d1ed017d364be95ab2b592dc8bddb3b00c1c24f63f')
    expect(outputs[2].getHDKey().getOrigin().getPath()).toBe("84'/0'/0'")
    expect(hexOf(account.toCBOR())).toBe(ACCOUNT_HEX.toLowerCase())
  })

  it('writes an extended public key as the registry does, so the Base58Check shim gives the xpub back', async () => {
    const { CryptoHDKey, CryptoKeypath } = await load('ur.js')
    const { base58check, sha256, ripemd160 } = await load('bitcoin.js')
    const xpub = 'xpub661MyMwAqRbcGrSy23RC9y3S1QS1TUFmwj64mpx6k2vFwz1vcS7BcToj4NoTsu1pjZHJnHxTsrKu2UHaKhRqRbHHhbjAN2ytU8hUpYgkaYq'
    const node: Uint8Array = base58check(sha256).decode(xpub)
    expect(node).toHaveLength(78)
    const key = UrBuffer.from(node.subarray(45, 78))
    const fingerprint = UrBuffer.from(ripemd160(sha256(key)).subarray(0, 4))
    const hdkey = new CryptoHDKey({ isMaster: false, key, chainCode: UrBuffer.from(node.subarray(13, 45)), origin: new CryptoKeypath([], fingerprint) })
    expect(hdkey.getBip32Key()).toBe(xpub)
    expect(hexOf(hdkey.toCBOR())).toBe('a303582103ac3df08ec59f6f1cdc55b3007f90f1a98435ec345c3cac400ede1dd533d75fa9045820e8145db627e79188e14c1fd6c772998509961d358fe8ecf3d7cc43bb1d0f952006d90130a20180021a854bc782')
    expect(hdkey.toUREncoder(1000).nextPart()).toBe('ur:crypto-hdkey/otaxhdclaxpsfswtmnsknejlceuogoqdaelbmhwnptlrecwpeehhfnpsfzbauecatleotsheptaahdcxvsbbhlrpdivdmelovygscttbstjpnllpasmtcaecmyvswpwftssffxrkcabsmdcxamtaaddyoeadlaaocylpgrstlfiewtseje')
  })

  describe('Ethereum messages (EIP-4527)', () => {
    const TX = 'f849808609184e72a00082271094000000000000000000000000000000000000000080a47f7465737432000000000000000000000000000000000000000000000000000000600057808080'
    const REQUEST_UR = 'ur:eth-sign-request/oladtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaohdgryagalalnascsgljpnbaelfdibemwaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaelaoxlbjyihjkjyeyaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaehnaehglalalaaxadaaadahtaaddyoeadlecsdwykadykadykaewkadwkaocybgeehfksatisjnihjyhsjnhsjkjetlnndant'
    const SIGNATURE = 'd4f0a7bcd95bba1fbb1051885054730e3f47064288575aacc102fbbf6a9a14daa066991e360d3e3406c20c00a40973eff37c7d641e5b351ec4a99bfe86f335f713'
    const SIGNATURE_UR = 'ur:eth-signature/otadtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaohdfptywtosrftahprdctrkbegylogdghjkbafhflamfwlohghtpsseaozorsimnybbtnnbiynlckenbtfmeeamsabnaeoxasjkwswfkekiieckhpecckssptndzelnwfecylbwaxisjeihkkjkjyjljtihdwlkamiy'

    async function request (): Promise<any> {
      const { EthSignRequest, EthDataType, CryptoKeypath, PathComponent } = await load('ur.js')
      const path = new CryptoKeypath([44, 1, 1].map((index) => new PathComponent({ index, hardened: true })).concat([0, 1].map((index) => new PathComponent({ index, hardened: false }))), UrBuffer.from('12345678', 'hex'))
      return new EthSignRequest({ signData: UrBuffer.from(TX, 'hex'), dataType: EthDataType.transaction, chainId: 1, derivationPath: path, requestId: UrBuffer.from(REQUEST_ID, 'hex'), origin: 'metamask' })
    }

    it('writes an eth-sign-request as the Keystone SDK publishes it, and reads the fields back from the UR text', async () => {
      const { EthSignRequest, URDecoder } = await load('ur.js')
      const built = await request()
      expect(built.toUREncoder(1000).nextPart()).toBe(REQUEST_UR)
      const decoder = new URDecoder()
      decoder.receivePart(REQUEST_UR)
      const read = EthSignRequest.fromCBOR(decoder.resultUR().cbor)
      expect(hexOf(read.getRequestId())).toBe(REQUEST_ID)
      expect(read.getChainId()).toBe(1)
      expect(read.getDataType()).toBe(1)
      expect(read.getDerivationPath()).toBe("44'/1'/1'/0/1")
      expect(hexOf(read.getSourceFingerprint())).toBe('12345678')
      expect(hexOf(read.getSignData())).toBe(TX)
      expect(read.getOrigin()).toBe('metamask')
    })

    it('builds a request from strings, as the host will, and gets the same bytes the registry publishes', async () => {
      const { EthSignRequest, EthDataType } = await load('ur.js')
      const request = EthSignRequest.constructETHRequest(UrBuffer.from(TX, 'hex'), EthDataType.transaction, "M/44'/1'/1'/0/1", '12345678', '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', 1)
      expect(request.toUREncoder(1000).nextPart()).toBe('ur:eth-sign-request/onadtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaohdgryagalalnascsgljpnbaelfdibemwaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaelaoxlbjyihjkjyeyaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaeaehnaehglalalaaxadaaadahtaaddyoeadlecsdwykadykadykaewkadwkaocybgeehfkswdtklffd')
    })

    it('writes and reads an eth-signature', async () => {
      const { ETHSignature, URDecoder } = await load('ur.js')
      expect(new ETHSignature(UrBuffer.from(SIGNATURE, 'hex'), UrBuffer.from(REQUEST_ID, 'hex'), 'keystone').toUREncoder(1000).nextPart()).toBe(SIGNATURE_UR)
      const decoder = new URDecoder()
      decoder.receivePart(SIGNATURE_UR)
      const read = ETHSignature.fromCBOR(decoder.resultUR().cbor)
      expect(hexOf(read.getRequestId())).toBe(REQUEST_ID)
      expect(hexOf(read.getSignature())).toBe(SIGNATURE)
      expect(read.getOrigin()).toBe('keystone')
    })

    it('writes a batch request as the Keystone SDK publishes it, and reads a batch signature (the extended tags are registered)', async () => {
      const { ETHBatchSignRequest, ETHBatchSignature, EthSignRequest, URDecoder } = await load('ur.js')
      const cbor = UrBuffer.from('a601d825509b1deb4d3b7d4bad9bdd2b0d7b3dcb6d02584bf849808609184e72a00082271094000000000000000000000000000000000000000080a47f74657374320000000000000000000000000000000000000000000000000000006000578080800301040105d90130a2018a182cf501f501f500f401f4021a1234567807686d6574616d61736b', 'hex')
      const batch = new ETHBatchSignRequest([EthSignRequest.fromCBOR(cbor)])
      const text = batch.toUREncoder(1000).nextPart()
      expect(text).toMatch(/^ur:eth-batch-sign-request\/oyadlytaadmeoladtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaohdgryagalalnascsgljpnbaelfd/)
      const decoder = new URDecoder()
      decoder.receivePart(text)
      const back = ETHBatchSignRequest.fromCBOR(decoder.resultUR().cbor)
      expect(back.getRequests()).toHaveLength(1)
      expect(hexOf(back.getRequests()[0].getRequestId())).toBe(REQUEST_ID)

      const signatures = UrBuffer.from('a10181d90192a301d825509b1deb4d3b7d4bad9bdd2b0d7b3dcb6d0258416ff1602c5074594261319e77d58697565aeebebac538628434b13c939b9ac7f52d8fb08e7892e26ebcf901bf8c5b38d5900dbc6466b9b9e976287324e92c1aa12403686b657973746f6e65', 'hex')
      const read = ETHBatchSignature.fromCBOR(signatures)
      expect(read.getSignatures()).toHaveLength(1)
      expect(hexOf(read.getSignatures()[0].getSignature())).toBe('6ff1602c5074594261319e77d58697565aeebebac538628434b13c939b9ac7f52d8fb08e7892e26ebcf901bf8c5b38d5900dbc6466b9b9e976287324e92c1aa124')
    })
  })

  describe('Bitcoin messages (Keystone btc-sign-request)', () => {
    const DATA = '48656c6c6f2063727970746f20776f726c6421'
    const REQUEST_UR = 'ur:btc-sign-request/oladtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaogufdihjzjzjlcxiajpkkjojyjlcxktjljpjzieclaxadaalytaaddyoeadlecsdwykaeykaeykaewkaewkaocykscnayaaahlykscpehgtiminkkkpkpjoimhggrechkiheheoiyetfwfpgdkoioidkkechgfwkpgyhdkkgeksamimidjyiacxkthsjzjzihjypffpsbdy'
    const SIGNATURE = '47e7b510784406dfa14d9fd13c3834128b49c56ddfc28edb02c5047219779adeed12017e2f9f116e83762e86f805c7311ea88fb403ff21900e069142b1fb310e'
    const SIGNATURE_UR = 'ur:btc-signature/otadtpdagdndcawmgtfrkigrpmndutdnbtkgfssbjnaohdfzflvdrebeksfyamuroygtnettfneteebglugaskjnursamnuyaoskaajpcfktnyuewebgadkbdlnebyjtlskodmlnyaahstehckpdmyqzaxzmclmhbaammefwpazoehbaaxhdcxmnguvdpaamhflyjnvdaydkvladjlseoektvdksdavydedauogwcnnefpleprvtgloynbcfut'

    it('writes a btc-sign-request over the one base registry copy, as the Keystone SDK publishes it, and reads it back', async () => {
      const { BtcSignRequest, BtcDataType, CryptoKeypath, PathComponent, URDecoder } = await load('ur.js')
      const path = new CryptoKeypath([44, 0, 0].map((index) => new PathComponent({ index, hardened: true })).concat([0, 0].map((index) => new PathComponent({ index, hardened: false }))), UrBuffer.from('78230804', 'hex'))
      const built = new BtcSignRequest({ requestId: UrBuffer.from(REQUEST_ID, 'hex'), signData: UrBuffer.from(DATA, 'hex'), dataType: BtcDataType.message, derivationPaths: [path], addresses: ['1MjiyuupjWK5Ye13f8BAPvgby5WBuQXyJx'], origin: 'btc wallet' })
      expect(built.toUREncoder(1000).nextPart()).toBe(REQUEST_UR)
      const decoder = new URDecoder()
      decoder.receivePart(REQUEST_UR)
      const read = BtcSignRequest.fromCBOR(decoder.resultUR().cbor)
      expect(hexOf(read.getRequestId())).toBe(REQUEST_ID)
      expect(hexOf(read.getSignData())).toBe(DATA)
      expect(read.getDerivationPaths()).toEqual(["44'/0'/0'/0/0"])
      expect(read.getAddress()).toEqual(['1MjiyuupjWK5Ye13f8BAPvgby5WBuQXyJx'])
      expect(read.getOrigin()).toBe('btc wallet')
    })

    it('builds the same request from strings', async () => {
      const { BtcSignRequest, BtcDataType } = await load('ur.js')
      const built = BtcSignRequest.constructBtcRequest('9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', ['78230804'], UrBuffer.from(DATA, 'hex'), BtcDataType.message, ["m/44'/0'/0'/0/0"], ['1MjiyuupjWK5Ye13f8BAPvgby5WBuQXyJx'], 'btc wallet')
      expect(built.toUREncoder(1000).nextPart()).toBe(REQUEST_UR)
    })

    it('writes and reads a btc-signature', async () => {
      const { BtcSignature, URDecoder } = await load('ur.js')
      const publicKey = UrBuffer.from('8e53e7b10656816de70824e3016fc1a277e77825e12825dc4f239f418ab2e04e', 'hex')
      expect(new BtcSignature(UrBuffer.from(SIGNATURE, 'hex'), UrBuffer.from(REQUEST_ID, 'hex'), publicKey).toUREncoder(1000).nextPart()).toBe(SIGNATURE_UR)
      const decoder = new URDecoder()
      decoder.receivePart(SIGNATURE_UR)
      const read = BtcSignature.fromCBOR(decoder.resultUR().cbor)
      expect(hexOf(read.getRequestId())).toBe(REQUEST_ID)
      expect(hexOf(read.getSignature())).toBe(SIGNATURE)
      expect(hexOf(read.getPublicKey())).toBe(hexOf(publicKey))
    })
  })

  it('carries a PSBT too large for one code as animated parts and rebuilds it though a third of them are lost', async () => {
    const { CryptoPSBT, UREncoder, URDecoder } = await load('ur.js')
    const psbt = UrBuffer.from(Array.from({ length: 3000 }, (_, at) => (at * 37 + 11) & 255))
    const encoder = new UREncoder(new CryptoPSBT(psbt).toUR(), 100)
    expect(encoder.fragmentsLength).toBeGreaterThan(10)
    const decoder = new URDecoder()
    for (let sent = 0; !decoder.isComplete() && sent < 400; sent++) {
      const part: string = encoder.nextPart()
      expect(part, 'a part is one QR code').toMatch(/^ur:crypto-psbt\/\d+-\d+\//)
      if (sent % 3 !== 1) decoder.receivePart(part)
    }
    expect(decoder.isComplete() && decoder.isSuccess()).toBe(true)
    expect(hexOf(CryptoPSBT.fromCBOR(decoder.resultUR().cbor).getPSBT())).toBe(hexOf(psbt))
  })
})

describe('keys, addresses and signatures (the libraries the signing code calls)', () => {
  // The seed of the BIP-39 test mnemonic "abandon abandon ... about" with no passphrase.
  const SEED = '5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4'

  async function derive (path: string): Promise<{ publicKey: Uint8Array, privateKey: Uint8Array }> {
    const { HDKey, hexToBytes } = await load('bitcoin.js')
    return HDKey.fromMasterSeed(hexToBytes(SEED)).derive(path)
  }

  it('derives the BIP-49, BIP-84 and BIP-86 addresses the specifications publish', async () => {
    const { p2pkh, p2sh, p2wpkh, p2tr } = await load('bitcoin.js')
    expect(p2wpkh((await derive("m/84'/0'/0'/0/0")).publicKey).address).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')
    expect(p2sh(p2wpkh((await derive("m/49'/0'/0'/0/0")).publicKey)).address).toBe('37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf')
    expect(p2tr((await derive("m/86'/0'/0'/0/0")).publicKey.subarray(1)).address).toBe('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr')
    expect(p2pkh).toBeTypeOf('function')
  })

  it('derives the Ethereum address of the test mnemonic from an uncompressed key and Keccak-256', async () => {
    const { secp256k1 } = await load('bitcoin.js')
    const { keccak_256 } = await load('eth-digest.js')
    const uncompressed: Uint8Array = secp256k1.getPublicKey((await derive("m/44'/60'/0'/0/0")).privateKey, false)
    expect(uncompressed).toHaveLength(65)
    expect(`0x${hexOf(keccak_256(uncompressed.subarray(1)).subarray(12))}`).toBe('0x9858effd232b4033e47d90003d41ec34ecaeda94')
  })

  it('signs and verifies with ECDSA (a published vector) and with BIP-340 Schnorr', async () => {
    const { secp256k1, schnorr, sha256, hexToBytes, bytesToHex } = await load('bitcoin.js')
    const one = hexToBytes(`${'00'.repeat(31)}01`)
    const digest: Uint8Array = sha256(new TextEncoder().encode('Satoshi Nakamoto'))
    const signature = secp256k1.sign(digest, one)
    expect(bytesToHex(signature.toCompactRawBytes())).toBe('934b1ea10a4b3c1757e2b0c017d0b6143ce3c9a7e6a4a49860d7a6ab210ee3d82442ce9d2b916064108014783e923ec36b49743e2ffa1c4496f01a512aafd9e5')
    expect(secp256k1.verify(signature, digest, secp256k1.getPublicKey(one))).toBe(true)
    expect(secp256k1.verify(signature, sha256(digest), secp256k1.getPublicKey(one))).toBe(false)

    const message = sha256(new TextEncoder().encode('taproot'))
    const proof: Uint8Array = schnorr.sign(message, one)
    expect(proof).toHaveLength(64)
    expect(schnorr.verify(proof, message, schnorr.getPublicKey(one))).toBe(true)
    expect(schnorr.verify(proof, sha256(message), schnorr.getPublicKey(one))).toBe(false)
  })

  it('reads the PSBT the registry publishes as a transaction with two inputs and two outputs', async () => {
    const { Transaction, hexToBytes } = await load('bitcoin.js')
    const psbt = '70736274ff01009a020000000258e87a21b56daf0c23be8e7070456c336f7cbaa5c8757924f545887bb2abdd750000000000ffffffff838d0427d0ec650a68aa46bb0b098aea4422c071b2ca78352a077959d07cea1d0100000000ffffffff0270aaf00800000000160014d85c2b71d0060b09c9886aeb815e50991dda124d00e1f5050000000016001400aea9a2e5f0f876a588df5546e8742d1d87008f000000000000000000'
    const transaction = Transaction.fromPSBT(hexToBytes(psbt), { allowUnknownInputs: true, allowUnknownOutputs: true, allowLegacyWitnessUtxo: true, disableScriptCheck: true })
    expect(transaction.inputsLength).toBe(2)
    expect(transaction.outputsLength).toBe(2)
    expect(transaction.getOutput(0).amount).toBe(0x08f0aa70n)
  })
})

describe('the Ethereum digests', () => {
  const MAIL = {
    domain: { name: 'Ether Mail', version: '1', chainId: 1, verifyingContract: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC' },
    types: {
      Person: [{ name: 'name', type: 'string' }, { name: 'wallet', type: 'address' }],
      Mail: [{ name: 'from', type: 'Person' }, { name: 'to', type: 'Person' }, { name: 'contents', type: 'string' }]
    },
    primaryType: 'Mail',
    message: {
      from: { name: 'Cow', wallet: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826' },
      to: { name: 'Bob', wallet: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB' },
      contents: 'Hello, Bob!'
    }
  }
  const MAIL_DIGEST = '0xbe609aee343fb3c4b28e1df9e632fca64fcfaede20f02e86244efddf30957bd2'

  it('hashes the empty string and a message the way Ethereum does', async () => {
    const { keccak_256 } = await load('eth-digest.js')
    expect(hexOf(keccak_256(new Uint8Array()))).toBe('c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')
    expect(hexOf(keccak_256(new TextEncoder().encode('\x19Ethereum Signed Message:\n11hello world')))).toBe('d9eba16ed0ecae432b71fe008c98cc872bb4cc214d3220a36f365326cf807d68')
  })

  it('hashes the EIP-712 Mail example to the digest the specification gives', async () => {
    const { hashTypedData } = await load('eth-digest.js')
    expect(hashTypedData(MAIL)).toBe(MAIL_DIGEST)
  })

  it('gives the digests the browser computes for the same personal message and typed data', async ({ skip }) => {
    skip(!browserAvailable, NEEDS_BROWSER)
    const { ethDigest, ethPayload, personalMessageDigest } = await browserModule<any>('packages/coin-lib/sign-payloads/eth.ts')
    const { keccak_256 } = await load('eth-digest.js')
    const message = new TextEncoder().encode('hello world')
    expect(hexOf(ethDigest('eth-personal-message', ethPayload('eth-personal-message', message)))).toBe(hexOf(personalMessageDigest(message)))
    expect(hexOf(personalMessageDigest(message))).toBe(hexOf(keccak_256(new TextEncoder().encode('\x19Ethereum Signed Message:\n11hello world'))))

    const typed = ethDigest('eth-typed-data', ethPayload('eth-typed-data', new TextEncoder().encode(JSON.stringify(MAIL))))
    expect(`0x${hexOf(typed)}`).toBe(MAIL_DIGEST)
  })
})

describe('QR codes', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  /** The modules of a QR code as the RGBA pixels a camera frame has: a quiet zone of four modules, `scale` pixels a module. */
  function pixels (code: { getModuleCount: () => number, isDark: (row: number, column: number) => boolean }, scale: number): { data: Uint8ClampedArray, width: number, height: number } {
    const side = (code.getModuleCount() + 8) * scale
    const data = new Uint8ClampedArray(side * side * 4).fill(255)
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const row = Math.floor(y / scale) - 4
        const column = Math.floor(x / scale) - 4
        if (row >= 0 && column >= 0 && row < code.getModuleCount() && column < code.getModuleCount() && code.isDark(row, column)) data.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3)
      }
    }
    return { data, width: side, height: side }
  }

  it('draws a UR part and reads it back with the WebAssembly reader, fetching only the local file', async () => {
    const wasm = join(VENDOR, 'zxing_reader.wasm')
    expect(existsSync(wasm)).toBe(true)
    const requested: string[] = []
    vi.stubGlobal('fetch', async (input: unknown) => {
      requested.push(String(input))
      if (!String(input).startsWith(pathToFileURL(VENDOR).href)) throw new Error(`no network in this test: ${String(input)}`)
      return new Response(readFileSync(wasm), { headers: { 'content-type': 'application/wasm' } })
    })
    const { qrcode } = await load('qr-draw.js')
    const { readBarcodes } = await load('qr-read.js')
    const text = 'ur:crypto-psbt/hdosjojkidjyzmadaenyaoaeaeaeaohdvsknclrejnpebncnrnmnjojofejzeojlkerdonspkpkkdkykfelokgprpyutkpaeaeaeaeaezmzmzmzmlslgaaditiwpihbkispkfgrkbdaslewdfycprtjsprsgksecdratkkhktikewdcaadaeaeaeaezmzmzmzmaojopkwtayaeaeaeaecmaebbtphhdnjstiambdassoloimwmlyhygdnlcatnbggtaevyykahaeaeaeaecmaebbaeplptoevwwtyakoonlourgofgvsjydpcaltaemyaeaeaeaeaeaeaeaeaebkgdcarh'
    for (const [spelling, mode] of [[text, 'Byte'], [text.toUpperCase(), 'Alphanumeric']] as const) {
      const code = qrcode(0, 'L')
      code.addData(spelling, mode)
      code.make()
      const read = await readBarcodes(pixels(code, 4), { formats: ['QRCode'], tryHarder: true, maxNumberOfSymbols: 1 })
      expect(read, mode).toHaveLength(1)
      expect(read[0].text, mode).toBe(spelling)
    }
    expect(requested).toEqual([pathToFileURL(wasm).href])
  }, 60_000)
})
