// The published test vectors of BIP-322: the rows of `bip-0322/basic-test-vectors.json` (the BIPs repository, https://github.com/bitcoin/bips) that
// concern the two forms of address this Account signs a message for. `TX_HASHES` are the message hash and the ids of `to_spend` and `to_sign` for
// an address and a message; `P2WPKH` and `P2TR` are simple signatures of a message by a key (a P2WPKH row lists two, which differ only in
// whether the signer ground the ECDSA nonce for a short r: the first is grinded, the second is the plain RFC 6979 signature). Copied as published.

export interface TxHashVector { message: string, address: string, messageHash: string, toSpendTxid: string, toSignTxid: string }
export interface SimpleVector { message: string, key: string, address: string, signatures: string[] }

export const TX_HASHES: TxHashVector[] = [
  { message: '', address: 'bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l', messageHash: 'c90c269c4f8fcbe6880f72a721ddfbf1914268a794cbb21cfafee13770ae19f1', toSpendTxid: 'c5680aa69bb8d860bf82d4e9cd3504b55dde018de765a91bb566283c545a99a7', toSignTxid: '1e9654e951a5ba44c8604c4de6c67fd78a27e81dcadcfe1edf638ba3aaebaed6' },
  { message: 'Hello World', address: 'bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l', messageHash: 'f0eb03b1a75ac6d9847f55c624a99169b5dccba2a31f5b23bea77ba270de0a7a', toSpendTxid: 'b79d196740ad5217771c1098fc4a4b51e0535c32236c71f1ea4d61a2d603352b', toSignTxid: '88737ae86f2077145f93cc4b153ae9a1cb8d56afa511988c149c5c8c9d93bddf' },
  { message: 'UTF-8 support: öäüéàè 测试文本 😄', address: 'bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l', messageHash: '43936b237ea38c7794eb5d755e0d220b6db92ebfc5c8f482759d22b1286376d7', toSpendTxid: 'c8f4f525fe8afb1bc09b44175bd2096f079c98425e8a1be676b712add1fb62f0', toSignTxid: '8f488e06b89eafd019ec528109eafaf7f1d1811fd617aa1eeb9658f1c1be6586' }
]

export const P2WPKH: SimpleVector[] = [
  {
    message: '',
    key: 'L3VFeEujGtevx9w18HD1fhRbCH67Az2dpCymeRE1SoPK6XQtaN2k',
    address: 'bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l',
    signatures: [
      'smpAkcwRAIgM2gBAQqvZX15ZiysmKmQpDrG83avLIT492QBzLnQIxYCIBaTpOaD20qRlEylyxFSeEA2ba9YOixpX8z46TSDtS40ASECx/EgAxlkQpQ9hYjgGu6EBCPMVPwVIVJqO4XCsMvViHI=',
      'smpAkgwRQIhAPkJ1Q4oYS0htvyuSFHLxRQpFAY56b70UvE7Dxazen0ZAiAtZfFz1S6T6I23MWI2lK/pcNTWncuyL8UL+oMdydVgzAEhAsfxIAMZZEKUPYWI4BruhAQjzFT8FSFSajuFwrDL1Yhy'
    ]
  },
  {
    message: 'Hello World',
    key: 'L3VFeEujGtevx9w18HD1fhRbCH67Az2dpCymeRE1SoPK6XQtaN2k',
    address: 'bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l',
    signatures: [
      'smpAkcwRAIgZRfIY3p7/DoVTty6YZbWS71bc5Vct9p9Fia83eRmw2QCICK/ENGfwLtptFluMGs2KsqoNSk89pO7F29zJLUx9a/sASECx/EgAxlkQpQ9hYjgGu6EBCPMVPwVIVJqO4XCsMvViHI=',
      'smpAkgwRQIhAOzyynlqt93lOKJr+wmmxIens//zPzl9tqIOua93wO6MAiBi5n5EyAcPScOjf1lAqIUIQtr3zKNeavYabHyR8eGhowEhAsfxIAMZZEKUPYWI4BruhAQjzFT8FSFSajuFwrDL1Yhy'
    ]
  }
]

export const P2TR: SimpleVector = {
  message: 'No prefix fallback',
  key: 'KyrSGCFPhqZMjCe5fNTYddiLMp4tMj4gLKuJ26TsB2rvr1VJGPbt',
  address: 'bc1pss0zhytly75awhm6x2hhvd5lnzv3vssgrf9axfheq8ldyzn88ges79fler',
  signatures: [
    'AUCJYOwOjxYAvatTAGYaVlNXBVyFuc4MwNQkOuK2tl8xhfKDONd0NjfYyNSYcRqeCp8hsAnCEPHAVEkO9h6vbQ/R'
  ]
}
