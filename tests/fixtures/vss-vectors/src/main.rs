// Test vectors for @utexo/rgb-sdk-rn VSS, from code copied from rgb-lib-wasm
// (src/wallet/vss.rs encrypt_data/derive_encryption_key/build_auth_token,
// src/encryption.rs chunk_nonce). `as_chunks` is replaced by chunks_exact,
// which splits the same way.
use std::fmt::Write as _;
use std::io::Write;
use chacha20poly1305::{Key, KeyInit, XChaCha20Poly1305, XNonce, aead::Aead};
use hkdf::Hkdf;
use sha2::{Digest, Sha256};
use secp256k1::{Message, Secp256k1, SecretKey};

const BACKUP_BUFFER_LEN_ENCRYPT: usize = 239;
const HKDF_INFO: &[u8] = b"rgb-lib-vss-backup-encryption-v1";
const SIGNING_CONSTANT: &[u8] = b"VSS Signature Authorizer Signing Salt Constant..................";

fn chunk_nonce(base: &[u8], counter: u32, is_final: bool) -> [u8; 24] {
    let mut nonce = [0u8; 24];
    nonce[..19].copy_from_slice(base);
    nonce[19..23].copy_from_slice(&counter.to_be_bytes());
    nonce[23] = is_final as u8;
    nonce
}

fn derive_encryption_key(signing_key: &SecretKey, salt: &[u8]) -> Key {
    let hk = Hkdf::<Sha256>::new(Some(salt), &signing_key.secret_bytes());
    let mut key_bytes = [0u8; 32];
    hk.expand(HKDF_INFO, &mut key_bytes).unwrap();
    key_bytes.into()
}

fn encrypt_data(data: &[u8], signing_key: &SecretKey, salt: &[u8], nonce: &[u8]) -> Vec<u8> {
    let key = derive_encryption_key(signing_key, salt);
    let aead = XChaCha20Poly1305::new(&key);
    let it = data.chunks_exact(BACKUP_BUFFER_LEN_ENCRYPT);
    let last = it.remainder();
    let chunks: Vec<&[u8]> = it.collect();
    let mut encrypted = Vec::new();
    for (position, (chunk, is_last)) in chunks.iter().map(|c| (*c, false)).chain([(last, true)]).enumerate() {
        let chunk_nonce = XNonce::from(chunk_nonce(nonce, position as u32, is_last));
        encrypted.extend(aead.encrypt(&chunk_nonce, chunk).unwrap());
    }
    encrypted
}

fn build_auth_token(secret_key: &SecretKey, now: u64) -> String {
    let secp_ctx = Secp256k1::signing_only();
    let pubkey = secret_key.public_key(&secp_ctx);
    let mut buffer = [0u8; 64 + 33 + 20];
    let mut stream = &mut buffer[..];
    stream.write_all(SIGNING_CONSTANT).unwrap();
    stream.write_all(&pubkey.serialize()).unwrap();
    write!(stream, "{now}").unwrap();
    let bytes_remaining = stream.len();
    let bytes_to_sign = &buffer[..buffer.len() - bytes_remaining];
    let hash: [u8; 32] = Sha256::digest(bytes_to_sign).into();
    let sig = secp_ctx.sign_ecdsa(&Message::from_digest(hash), secret_key);
    let mut out = String::new();
    write!(&mut out, "{pubkey:x}").unwrap();
    for c in sig.serialize_compact() { write!(&mut out, "{c:02x}").unwrap(); }
    write!(&mut out, "{now}").unwrap();
    out
}

fn main() {
    let key_bytes: Vec<u8> = (1u8..=32).collect();
    let sk = SecretKey::from_slice(&key_bytes).unwrap();
    let salt: Vec<u8> = (0xa0u8..0xc0).collect();
    let nonce: Vec<u8> = (0x10u8..0x23).collect();
    println!("{{");
    println!("  \"signingKey\": \"{}\",", hex::encode(&key_bytes));
    println!("  \"salt\": \"{}\",", hex::encode(&salt));
    println!("  \"nonce\": \"{}\",", hex::encode(&nonce));
    println!("  \"authToken\": {{ \"now\": 1700000000, \"token\": \"{}\" }},", build_auth_token(&sk, 1700000000));
    println!("  \"encrypt\": [");
    let lens = [0usize, 1, 238, 239, 240, 478, 600];
    for (i, len) in lens.iter().enumerate() {
        let data: Vec<u8> = (0..*len).map(|j| (j * 7 % 251) as u8).collect();
        let enc = encrypt_data(&data, &sk, &salt, &nonce);
        println!("    {{ \"length\": {}, \"ciphertext\": \"{}\" }}{}", len, hex::encode(&enc), if i + 1 < lens.len() { "," } else { "" });
    }
    println!("  ]");
    println!("}}");
}
