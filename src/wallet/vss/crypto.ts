/**
 * Encryption of the VSS payload, byte for byte as `rgb-lib-wasm`
 * (`wallet/vss.rs` `encrypt_data` / `decrypt_data`, `encryption.rs`
 * `chunk_nonce`):
 *
 * - key = HKDF-SHA256(salt, IKM = signing key, info = HKDF_INFO), 32 bytes;
 * - XChaCha20-Poly1305 over 239-byte plaintext blocks (255 bytes sealed);
 * - block nonce = 19-byte nonce ‖ block index (u32 BE) ‖ 1 on the last block.
 *
 * The plaintext always ends with a (possibly empty) last block, so an empty
 * payload still has one sealed block.
 */

import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';

export const VSS_BACKUP_VERSION = 1;
export const BACKUP_SALT_LENGTH = 32;
export const BACKUP_NONCE_LENGTH = 19;
const BACKUP_KEY_LENGTH = 32;
const BLOCK_PLAIN = 239;
const BLOCK_SEALED = BLOCK_PLAIN + 16;
const HKDF_INFO = new TextEncoder().encode('rgb-lib-vss-backup-encryption-v1');

/** Hex salt and nonce, and the format version; stored in the blob header. */
export interface VssEncryptionMetadata {
  salt: string;
  nonce: string;
  version: number;
}

export class VssDecryptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VssDecryptionError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function fromHex(hex: string, length?: number): Uint8Array {
  if (
    hex.length % 2 !== 0 ||
    !/^[0-9a-fA-F]*$/.test(hex) ||
    (length !== undefined && hex.length !== length * 2)
  )
    throw new VssDecryptionError('Invalid hex value');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Random bytes from `crypto.getRandomValues`; React Native needs a polyfill. */
export function randomBytes(length: number): Uint8Array {
  const webCrypto = (
    globalThis as {
      crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array };
    }
  ).crypto;
  if (typeof webCrypto?.getRandomValues !== 'function')
    throw new Error(
      'crypto.getRandomValues is unavailable; install react-native-get-random-values and import it first'
    );
  return webCrypto.getRandomValues(new Uint8Array(length));
}

/** New metadata with a random salt and nonce, for one backup. */
export function newEncryptionMetadata(
  random: (length: number) => Uint8Array = randomBytes
): VssEncryptionMetadata {
  const salt = random(BACKUP_SALT_LENGTH);
  const nonce = random(BACKUP_NONCE_LENGTH);
  if (
    salt.length !== BACKUP_SALT_LENGTH ||
    nonce.length !== BACKUP_NONCE_LENGTH
  )
    throw new Error('Random source returned the wrong length');
  return {
    salt: toHex(salt),
    nonce: toHex(nonce),
    version: VSS_BACKUP_VERSION,
  };
}

function keyAndNonce(
  signingKey: Uint8Array,
  metadata: VssEncryptionMetadata
): { key: Uint8Array; nonce: Uint8Array } {
  const salt = fromHex(metadata.salt, BACKUP_SALT_LENGTH);
  const nonce = fromHex(metadata.nonce, BACKUP_NONCE_LENGTH);
  return {
    key: hkdf(sha256, signingKey, salt, HKDF_INFO, BACKUP_KEY_LENGTH),
    nonce,
  };
}

function blockNonce(base: Uint8Array, index: number, last: boolean) {
  const nonce = new Uint8Array(24);
  nonce.set(base, 0);
  new DataView(nonce.buffer).setUint32(19, index, false);
  nonce[23] = last ? 1 : 0;
  return nonce;
}

export function encryptData(
  data: Uint8Array,
  signingKey: Uint8Array,
  metadata: VssEncryptionMetadata
): Uint8Array {
  const { key, nonce } = keyAndNonce(signingKey, metadata);
  const full = Math.floor(data.length / BLOCK_PLAIN);
  const out = new Uint8Array(data.length + (full + 1) * 16);
  let offset = 0;
  for (let i = 0; i <= full; i++) {
    const last = i === full;
    const block = data.subarray(
      i * BLOCK_PLAIN,
      last ? data.length : (i + 1) * BLOCK_PLAIN
    );
    const sealed = xchacha20poly1305(key, blockNonce(nonce, i, last)).encrypt(
      block
    );
    out.set(sealed, offset);
    offset += sealed.length;
  }
  return out;
}

export function decryptData(
  encrypted: Uint8Array,
  signingKey: Uint8Array,
  metadata: VssEncryptionMetadata
): Uint8Array {
  const { key, nonce } = keyAndNonce(signingKey, metadata);
  const full = Math.floor(encrypted.length / BLOCK_SEALED);
  const rest = encrypted.length % BLOCK_SEALED;
  // encryptData always ends with a shorter block marked last (16 to 254
  // bytes), so a length that is a multiple of 255 was cut at a block
  // boundary. rgb-lib-wasm decrypts such a payload; it is refused here.
  if (rest < 16) throw new VssDecryptionError('Truncated encrypted payload');
  const count = full + 1;
  const parts: Uint8Array[] = [];
  let size = 0;
  for (let i = 0; i < count; i++) {
    const last = i === full;
    const block = encrypted.subarray(
      i * BLOCK_SEALED,
      Math.min((i + 1) * BLOCK_SEALED, encrypted.length)
    );
    let plain: Uint8Array;
    try {
      plain = xchacha20poly1305(key, blockNonce(nonce, i, last)).decrypt(block);
    } catch {
      throw new VssDecryptionError(
        'Decryption failed: wrong signing key or corrupted data'
      );
    }
    parts.push(plain);
    size += plain.length;
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
