/**
 * VSS secrets, derived from the wallet's 64-byte BIP-39 seed (the seed of
 * its mnemonic, without a passphrase), as in wdk-wallet-rgb, so a backup
 * restores with the mnemonic alone and one seed gives the same key in every
 * SDK:
 *
 * - Signing key: HMAC-SHA256("utexo-vss-signing-key-v1", seed). It
 *   authenticates to the server and keys the VSS layer encryption.
 * - Backup password: hex(HMAC-SHA256("utexo-vss-backup-password-v1", seed)),
 *   the password of the rgb-lib `backup()` archive. A separate domain, so the
 *   server key alone does not open the archive.
 *
 * Up to 1.0.0-beta.45 both came from the mnemonic text instead (core's
 * `deriveVssSigningKeyFromMnemonic` and the "utexo-rn-vss-backup-password-v1"
 * domain). The server keeps data apart by signing key, so those backups stay
 * under the same store id; `legacyVssSecrets` still reads them.
 */

import {
  deriveVssSigningKeyFromMnemonic,
  seedFromMnemonic,
} from '@utexo/rgb-sdk-core';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { fromHex, toHex } from './crypto';

const SIGNING_KEY_DOMAIN = 'utexo-vss-signing-key-v1';
const BACKUP_PASSWORD_DOMAIN = 'utexo-vss-backup-password-v1';
const LEGACY_BACKUP_PASSWORD_DOMAIN = 'utexo-rn-vss-backup-password-v1';

export interface VssSecrets {
  /** The 32-byte signing key. */
  signingKey: Uint8Array;
  /** The password of rgb-lib's backup archive. */
  password: string;
}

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

/** The secrets of a 64-byte seed, with wdk-wallet-rgb's domains. */
export function deriveVssSecrets(seed: Uint8Array): VssSecrets {
  if (!(seed instanceof Uint8Array) || seed.length !== 64)
    throw new TypeError('The VSS secrets need the 64-byte seed');
  const encoder = new TextEncoder();
  return {
    signingKey: hmac(sha256, encoder.encode(SIGNING_KEY_DOMAIN), seed),
    password: toHex(hmac(sha256, encoder.encode(BACKUP_PASSWORD_DOMAIN), seed)),
  };
}

/** The secrets of a mnemonic: those of its BIP-39 seed. */
export function vssSecretsFromMnemonic(mnemonic: string): VssSecrets {
  return deriveVssSecrets(seedFromMnemonic(mnemonic));
}

/**
 * HMAC-SHA256("utexo-rn-vss-backup-password-v1", mnemonic) as 64 hex
 * characters: the archive password up to 1.0.0-beta.45, still used with an
 * explicit `vss` option.
 */
export function deriveLegacyVssBackupPassword(mnemonic: string): string {
  // Validates the mnemonic the same way as the signing key derivation.
  deriveVssSigningKeyFromMnemonic(mnemonic);
  const encoder = new TextEncoder();
  return toHex(
    hmac(
      sha256,
      encoder.encode(LEGACY_BACKUP_PASSWORD_DOMAIN),
      encoder.encode(mnemonic.trim())
    )
  );
}

/** The phrase-derived secrets of the backups made up to 1.0.0-beta.45. */
export function legacyVssSecrets(mnemonic: string): VssSecrets {
  return {
    signingKey: fromHex(deriveVssSigningKeyFromMnemonic(mnemonic), 32),
    password: deriveLegacyVssBackupPassword(mnemonic),
  };
}

export function signingKeyBytes(signingKeyHex: string): Uint8Array {
  return fromHex(signingKeyHex, 32);
}
