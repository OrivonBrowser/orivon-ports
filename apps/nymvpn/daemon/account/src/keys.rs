//! The account keys from the passphrase, and this device's own key.

use base64::prelude::{Engine, BASE64_STANDARD, BASE64_URL_SAFE_NO_PAD};
use bech32::{Bech32, Hrp};
use bip32::{DerivationPath, XPrv};
use bip39::{Language, Mnemonic};
use k256::ecdsa::signature::Signer;
use k256::ecdsa::{Signature, SigningKey};
use nym_credentials_interface::KeyPairUser;
use nym_crypto::asymmetric::ed25519;
use ripemd::Ripemd160;
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

use crate::error::{failed, Error};
use crate::secret::Secret;

const PATH: &str = "m/44'/118'/0'/0/0";

pub(crate) struct AccountKeys {
    signing: SigningKey,
    pub public_b58: String,
    /// The bech32 address, which is the account id in every path.
    pub address: String,
}

/// 24 new words for an account the program makes.
/// Words as they are read and kept: small letters, one space between them.
pub(crate) fn tidy(words: &str) -> Secret {
    Secret::new(words.split_whitespace().map(str::to_lowercase).collect::<Vec<_>>().join(" "))
}

pub(crate) fn new_words() -> Result<Secret, Error> {
    let mut entropy = Zeroizing::new([0u8; 32]);
    rand::fill(&mut entropy[..]);
    let words = Mnemonic::from_entropy_in(Language::English, &entropy[..]).map_err(|_| failed("the words could not be made"))?;
    Ok(Secret::new(words.to_string()))
}

impl AccountKeys {
    /// Accepts 12 or 24 BIP39 words, whatever their capitals and spacing.
    pub fn from_passphrase(passphrase: &str) -> Result<Self, Error> {
        let words = tidy(passphrase);
        if !matches!(words.expose().split(' ').count(), 12 | 24) {
            return Err(Error::BadPassphrase);
        }
        let mnemonic = Mnemonic::parse_in_normalized(Language::English, words.expose())
            .map_err(|_| Error::BadPassphrase)?;
        let seed = Zeroizing::new(mnemonic.to_seed_normalized(""));
        let path: DerivationPath = PATH.parse().map_err(|_| failed("derivation path"))?;
        let key = XPrv::derive_from_path(&seed[..], &path).map_err(|_| Error::BadPassphrase)?;
        let mut bytes = key.private_key().to_bytes();
        let keys = Self::from_bytes(&bytes);
        bytes.zeroize();
        keys
    }

    pub fn from_secret(secret: &Secret) -> Result<Self, Error> {
        let bytes = Zeroizing::new(hex::decode(secret.expose()).map_err(|_| failed("account key"))?);
        Self::from_bytes(&bytes)
    }

    fn from_bytes(bytes: &[u8]) -> Result<Self, Error> {
        let signing = SigningKey::from_slice(bytes).map_err(|_| failed("account key"))?;
        let point = signing.verifying_key().to_encoded_point(true);
        let hash = Ripemd160::digest(Sha256::digest(point.as_bytes()));
        let hrp = Hrp::parse("n").map_err(|_| failed("address prefix"))?;
        let address = bech32::encode::<Bech32>(hrp, &hash).map_err(|_| failed("address"))?;
        Ok(AccountKeys { public_b58: bs58::encode(point.as_bytes()).into_string(), address, signing })
    }

    pub fn to_secret(&self) -> Secret {
        let bytes = Zeroizing::new(self.signing.to_bytes().to_vec());
        Secret::new(hex::encode(&bytes[..]))
    }

    /// `r || s` over the SHA-256 of `message`, deterministic and low-s.
    pub fn sign(&self, message: &[u8]) -> [u8; 64] {
        let signature: Signature = self.signing.sign(message);
        signature.to_bytes().into()
    }

    /// Shows Nym that whoever names this address holds its key.
    pub fn ownership_signature(&self) -> String {
        BASE64_URL_SAFE_NO_PAD.encode(self.sign(self.address.as_bytes()))
    }

    /// The key pair tickets are asked for with: seeded by the account's private key.
    pub fn ecash(&self) -> KeyPairUser {
        let bytes = Zeroizing::new(self.signing.to_bytes().to_vec());
        KeyPairUser::new_seeded(&bytes[..])
    }
}

impl std::fmt::Debug for AccountKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("<redacted>")
    }
}

pub(crate) struct DeviceKey {
    keys: ed25519::KeyPair,
}

impl DeviceKey {
    pub fn generate() -> Self {
        DeviceKey { keys: ed25519::KeyPair::new(&mut rand::rng()) }
    }

    pub fn from_secret(secret: &Secret) -> Result<Self, Error> {
        let bytes = Zeroizing::new(hex::decode(secret.expose()).map_err(|_| failed("device key"))?);
        Self::from_bytes(&bytes)
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Error> {
        let private = ed25519::PrivateKey::from_bytes(bytes).map_err(|_| failed("device key"))?;
        Ok(DeviceKey { keys: ed25519::KeyPair::from(private) })
    }

    pub fn to_secret(&self) -> Secret {
        let bytes = Zeroizing::new(self.keys.private_key().to_bytes());
        Secret::new(hex::encode(&bytes[..]))
    }

    /// The device id in every path.
    pub fn identity(&self) -> String {
        self.keys.public_key().to_base58_string()
    }

    /// An Ed25519 signature over the SHA-256 of `message`, not over the message.
    pub fn sign(&self, message: &[u8]) -> [u8; 64] {
        self.keys.private_key().sign(Sha256::digest(message)).to_bytes()
    }

    pub fn registration_signature(&self) -> String {
        BASE64_STANDARD.encode(self.sign(self.identity().as_bytes()))
    }
}

impl std::fmt::Debug for DeviceKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("<redacted>")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORDS: &str = "range mystery picture decline olympic acoustic lesson quick rebuild panda royal fold start leader egg hammer width olympic worry length crawl couch link mobile";

    #[test]
    fn the_published_passphrase_gives_its_address_and_ecash_seed() {
        let keys = AccountKeys::from_passphrase(WORDS).unwrap();
        assert_eq!(keys.address, "n1sslaag27wfydyrvyua72hg5e0vteglxrs8nw3c");
        let seed = keys.to_secret();
        assert!(seed.expose().ends_with("cb87fd2f9e"), "seed tail");
        assert!(seed.expose().starts_with("9bbeaa761f384aff8532cf8f8f78e9cbbe"), "seed head");
    }

    #[test]
    fn capitals_and_spacing_are_forgiven_and_bad_words_are_not() {
        let messy = format!("  {}  \n", WORDS.to_uppercase().replace(' ', "   "));
        assert_eq!(AccountKeys::from_passphrase(&messy).unwrap().address, "n1sslaag27wfydyrvyua72hg5e0vteglxrs8nw3c");
        let twelve = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
        assert!(AccountKeys::from_passphrase(twelve).is_ok());
        let bad_sum = twelve.replace("about", "abandon");
        for words in [bad_sum.as_str(), "abandon about", "", "not words at all here now ok one two three four five"] {
            assert_eq!(AccountKeys::from_passphrase(words).err(), Some(Error::BadPassphrase));
        }
    }

    #[test]
    fn a_secret_key_prints_redacted() {
        let keys = AccountKeys::from_passphrase(WORDS).unwrap();
        assert_eq!(format!("{:?} {:?} {:?}", keys, keys.to_secret(), DeviceKey::generate()), "<redacted> <redacted> <redacted>");
    }

    #[test]
    fn the_registration_signature_is_over_the_hash_of_the_identity() {
        let device = DeviceKey::generate();
        let bytes = BASE64_STANDARD.decode(device.registration_signature()).unwrap();
        let signature = ed25519::Signature::from_bytes(&bytes).unwrap();
        let public = ed25519::PublicKey::from_base58_string(device.identity()).unwrap();
        public.verify(Sha256::digest(device.identity().as_bytes()), &signature).unwrap();
    }
}
