/**
 * VSS secrets derived from the mnemonic, so a backup restores with the
 * mnemonic alone.
 *
 * - Signing key: core's `deriveVssSigningKeyFromMnemonic`, the same key the
 *   web engine uses. It authenticates to the server and keys the VSS layer
 *   encryption.
 * - Backup password: the password of the rgb-lib `backup()` archive. A
 *   separate domain, so the server auth key alone does not open the archive.
 */

import { deriveVssSigningKeyFromMnemonic } from '@utexo/rgb-sdk-core';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { fromHex, toHex } from './crypto';

const BACKUP_PASSWORD_DOMAIN = 'utexo-rn-vss-backup-password-v1';

/**
 * Store id of the RN backup: one store per wallet profile. The master
 * fingerprint is the same on every network and witness version, so both are
 * part of the id, or a mainnet and a signet wallet of one mnemonic would
 * overwrite each other's backup. The web engine uses `wallet_<fingerprint>`.
 */
export function rnVssStoreId(
  masterFingerprint: string,
  network: string,
  witnessVersion: string
): string {
  return `wallet_${masterFingerprint}_${network}_${witnessVersion}_rn`;
}

/** HMAC-SHA256(BACKUP_PASSWORD_DOMAIN, mnemonic) as 64 hex characters. */
export function deriveVssBackupPassword(mnemonic: string): string {
  // Validates the mnemonic the same way as the signing key derivation.
  deriveVssSigningKeyFromMnemonic(mnemonic);
  const encoder = new TextEncoder();
  return toHex(
    hmac(
      sha256,
      encoder.encode(BACKUP_PASSWORD_DOMAIN),
      encoder.encode(mnemonic.trim())
    )
  );
}

export function signingKeyBytes(signingKeyHex: string): Uint8Array {
  return fromHex(signingKeyHex, 32);
}
