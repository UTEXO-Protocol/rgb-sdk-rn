import { asCause, WalletBackendError } from '../wallet-errors';
import type { WalletBackendErrorCode } from '../wallet-errors';
import { nativeRejectionCode } from '../rgb-lib/errors';
import { VssFailure, type VssFailureKind } from './failure';

const CODES: Record<VssFailureKind, WalletBackendErrorCode> = {
  notFound: 'VSS_BACKUP_NOT_FOUND',
  conflict: 'VSS_VERSION_CONFLICT',
  auth: 'VSS_AUTH',
  network: 'VSS_NETWORK',
  invalidRequest: 'VSS_ERROR',
  server: 'VSS_ERROR',
  invalidResponse: 'VSS_ERROR',
  invalidBackup: 'INVALID_BACKUP',
  unsupportedVersion: 'INVALID_BACKUP',
  fingerprintMismatch: 'INVALID_BACKUP',
};

/** Native codes of a backup archive that does not open with this wallet. */
const NATIVE_BACKUP_CODES = new Set([
  'RGB_LIB_WrongPassword',
  'RGB_LIB_InvalidBackup',
  'RGB_LIB_UnsupportedBackupVersion',
  'BACKUP_PROFILE_MISSING',
  'BACKUP_PROFILE_MISMATCH',
]);

/** A VSS client failure as the engine error; anything else is returned as is. */
export function vssError(error: unknown, operation: string): unknown {
  if (error instanceof VssFailure)
    return new WalletBackendError(
      CODES[error.kind],
      error.message,
      operation,
      'RGB_L1',
      asCause(error)
    );
  // A native rejection of the archive itself, after guardNative mapped it.
  const code = nativeRejectionCode(error);
  if (code !== undefined && NATIVE_BACKUP_CODES.has(code))
    return new WalletBackendError(
      'INVALID_BACKUP',
      'The VSS backup does not open with this wallet',
      operation,
      'RGB_L1',
      asCause(error)
    );
  return error;
}
