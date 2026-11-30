/**
 * The stored backup, one value as `rgb-lib-wasm` (`wallet/backup_store.rs`
 * `encode_backup_blob` / `decode_backup_blob`):
 *
 *   version (1 byte) ‖ salt (32) ‖ nonce (19) ‖ ciphertext
 *
 * The plaintext is fingerprint length (1 byte) ‖ fingerprint ‖ payload, so
 * the fingerprint is authenticated. Here the payload is rgb-lib's backup
 * archive, so a backup still restores only with this engine.
 */

import {
  BACKUP_NONCE_LENGTH,
  BACKUP_SALT_LENGTH,
  decryptData,
  encryptData,
  fromHex,
  newEncryptionMetadata,
  randomBytes,
  toHex,
  VSS_BACKUP_VERSION,
  VssDecryptionError,
} from './crypto';
import { VssFailure } from './failure';

/** Largest stored backup. It is held in memory, more than once. */
export const MAX_BACKUP_SIZE = 256 * 1024 * 1024;
const HEADER_LENGTH = 1 + BACKUP_SALT_LENGTH + BACKUP_NONCE_LENGTH;

export interface BackupBlob {
  /** The blob's random salt: it tells our own upload from any other. */
  id: string;
  bytes: Uint8Array;
}

export function encodeBackupBlob(
  payload: Uint8Array,
  fingerprint: string,
  signingKey: Uint8Array,
  random: (length: number) => Uint8Array = randomBytes
): BackupBlob {
  // Before the encryption, which is slow for a large backup.
  if (payload.length > MAX_BACKUP_SIZE) throw tooLarge();
  const name = new TextEncoder().encode(fingerprint);
  const plain = new Uint8Array(1 + name.length + payload.length);
  plain[0] = name.length;
  plain.set(name, 1);
  plain.set(payload, 1 + name.length);
  const metadata = newEncryptionMetadata(random);
  const encrypted = encryptData(plain, signingKey, metadata);
  const bytes = new Uint8Array(HEADER_LENGTH + encrypted.length);
  if (bytes.length > MAX_BACKUP_SIZE) throw tooLarge();
  bytes[0] = VSS_BACKUP_VERSION;
  bytes.set(fromHex(metadata.salt), 1);
  bytes.set(fromHex(metadata.nonce), 1 + BACKUP_SALT_LENGTH);
  bytes.set(encrypted, HEADER_LENGTH);
  return { id: metadata.salt, bytes };
}

/** The `id` of a stored blob; `undefined` when it is not in this format. */
export function backupBlobId(blob: Uint8Array): string | undefined {
  if (blob.length < HEADER_LENGTH || blob[0] !== VSS_BACKUP_VERSION)
    return undefined;
  return toHex(blob.subarray(1, 1 + BACKUP_SALT_LENGTH));
}

/** Decrypts a blob and checks that it belongs to the wallet `fingerprint`. */
export function decodeBackupBlob(
  blob: Uint8Array,
  fingerprint: string,
  signingKey: Uint8Array
): Uint8Array {
  if (blob.length < HEADER_LENGTH)
    throw new VssFailure('invalidBackup', 'The VSS backup is truncated');
  if (blob[0] !== VSS_BACKUP_VERSION)
    throw new VssFailure(
      'unsupportedVersion',
      `Unsupported backup version ${blob[0]}`
    );
  let plain: Uint8Array;
  try {
    plain = decryptData(blob.subarray(HEADER_LENGTH), signingKey, {
      salt: toHex(blob.subarray(1, 1 + BACKUP_SALT_LENGTH)),
      nonce: toHex(blob.subarray(1 + BACKUP_SALT_LENGTH, HEADER_LENGTH)),
      version: VSS_BACKUP_VERSION,
    });
  } catch (error) {
    throw new VssFailure(
      'invalidBackup',
      error instanceof VssDecryptionError
        ? error.message
        : 'Backup decryption failed',
      error
    );
  }
  const end = 1 + (plain[0] ?? 0);
  if (plain.length < end)
    throw new VssFailure('invalidBackup', 'The VSS backup is truncated');
  const expected = new TextEncoder().encode(fingerprint);
  const stored = plain.subarray(1, end);
  if (
    stored.length !== expected.length ||
    !stored.every((byte, i) => byte === expected[i])
  )
    throw new VssFailure(
      'fingerprintMismatch',
      'The VSS backup belongs to a different wallet'
    );
  return plain.slice(end);
}

function tooLarge(): VssFailure {
  return new VssFailure(
    'invalidRequest',
    `The backup is larger than ${MAX_BACKUP_SIZE} bytes`
  );
}
