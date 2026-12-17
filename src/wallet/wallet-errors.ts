import { SDKError } from '@utexo/rgb-sdk-core';
import type {
  EngineError,
  WalletSettingMismatchError,
} from '@utexo/rgb-sdk-core';
import type { WalletProtocol } from './wallet-api';

export type WalletBackendErrorCode =
  | 'NATIVE_BACKEND_UNAVAILABLE'
  | 'NATIVE_VERSION_MISMATCH'
  | 'WALLET_NOT_INITIALIZED'
  | 'WALLET_OFFLINE'
  | 'WALLET_STOPPING'
  | 'WALLET_INVALID_STATE'
  | 'WALLET_DISPOSED'
  | 'WALLET_CONFIG_MISMATCH'
  | 'INVALID_CONFIG'
  | 'KEYS_UNAVAILABLE'
  | 'INVALID_AMOUNT'
  | 'AMOUNT_OVERFLOW'
  | 'FEE_RATE_UNSUPPORTED'
  | 'INVALID_NATIVE_RESPONSE'
  | 'UNSUPPORTED_CAPABILITY'
  | 'ASSET_NOT_FOUND'
  | 'INVALID_PARAMS'
  | 'INSUFFICIENT_FUNDS'
  | 'WALLET_PROFILE_MISMATCH'
  | 'WALLET_STORAGE_IN_USE'
  | 'WALLET_STORAGE_NOT_EMPTY'
  | 'CONSIGNMENT_NOT_FOUND'
  | 'INVALID_CONSIGNMENT_PATH'
  /** VSS: the server holds no backup for this wallet. */
  | 'VSS_BACKUP_NOT_FOUND'
  /** VSS: another backup was written since this one read the server state. */
  | 'VSS_VERSION_CONFLICT'
  /** VSS: the server refused the signing key. */
  | 'VSS_AUTH'
  /** VSS: the server could not be reached or did not answer in time. */
  | 'VSS_NETWORK'
  /** VSS: any other server error or an invalid server response. */
  | 'VSS_ERROR'
  /** The backup is unreadable, of another wallet, or of an unknown version. */
  | 'INVALID_BACKUP'
  /**
   * A send whose end failed to post a consignment after its signed TX was
   * registered: the sender proxy revoked the TX, so this send can never
   * complete and ending it again is refused. Begin a new send.
   */
  | 'SEND_CANCELLED'
  /**
   * The wallet or backup was created with another value of a setting rgb-lib
   * fixes at creation (`reuseAddresses`, `reuseColoredAddresses`): a
   * {@link WalletSettingMismatch} with `setting`, `expected` and `provided`.
   */
  | 'WALLET_SETTING_MISMATCH'
  | 'NATIVE_ERROR';

/**
 * Errors are recognized by shape with core's `isEngineError()` (`EngineError`),
 * never by class: `instanceof` fails across duplicated SDK copies.
 */
export class WalletBackendError extends SDKError implements EngineError {
  // Always own properties, even when undefined: isEngineError() checks them.
  readonly operation: string | undefined;
  readonly protocol: WalletProtocol | undefined;

  constructor(
    readonly code: WalletBackendErrorCode,
    message: string,
    operation?: string,
    protocol?: WalletProtocol,
    cause?: Error
  ) {
    super(message, code, undefined, cause);
    this.operation = operation;
    this.protocol = protocol;
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = 'WalletBackendError';
  }
}

/**
 * Core's `WalletSettingMismatchError`: rgb-lib's `WalletSettingMismatch`, with
 * the setting under the engine's option name when it has one. Find it in an
 * error or its cause chain with core's `findWalletSettingMismatch()`, which
 * types it as `WalletSettingMismatchError`.
 */
export class WalletSettingMismatch extends WalletBackendError {
  constructor(
    readonly setting: string,
    readonly expected: string,
    readonly provided: string,
    message: string,
    operation?: string,
    protocol?: WalletProtocol,
    cause?: Error
  ) {
    super('WALLET_SETTING_MISMATCH', message, operation, protocol, cause);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = 'WalletSettingMismatch';
  }
}

/** A rejection value that is not an `Error`, kept whole as `rejection`. */
export class NativeRejection extends Error {
  constructor(readonly rejection: unknown) {
    const message = (rejection as { message?: unknown } | null)?.message;
    super(typeof message === 'string' ? message : 'Native rejection');
    this.name = 'NativeRejection';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * A failure followed by a failed cleanup: both are kept, neither replaces the
 * other. Used as the `cause` of the error the caller gets.
 */
export class CleanupFailure extends Error {
  constructor(
    readonly error: unknown,
    readonly cleanupError: unknown
  ) {
    super(
      `${messageOf(error)}; cleanup also failed: ${messageOf(cleanupError)}`
    );
    this.name = 'CleanupFailure';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function messageOf(value: unknown): string {
  const message = (value as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : String(value);
}

/** Any rejection value as an `Error` cause; nothing is dropped. */
export function asCause(value: unknown): Error | undefined {
  if (value === undefined) return undefined;
  return value instanceof Error ? value : new NativeRejection(value);
}

/**
 * A wallet backend error in the context of a public operation:
 *   - returned as is (same object, stack and extra fields) when its operation
 *     and protocol already match;
 *   - otherwise a new error with the public operation and protocol, keeping
 *     the code and message. The cause is the original error, except for this
 *     package's own WalletBackendError, a lossless wrapper whose own cause is
 *     used instead (when it has one).
 * The original is never mutated.
 */
export function withOperation(
  error: EngineError,
  operation: string,
  protocol: WalletProtocol
): EngineError {
  if (error.operation === operation && error.protocol === protocol)
    return error;
  const cause =
    error instanceof WalletBackendError && error.cause instanceof Error
      ? error.cause
      : asCause(error);
  // Its fields are part of the error (core WalletSettingMismatchError).
  const fields = error as Partial<WalletSettingMismatchError>;
  if (
    error.code === 'WALLET_SETTING_MISMATCH' &&
    typeof fields.setting === 'string' &&
    typeof fields.expected === 'string' &&
    typeof fields.provided === 'string'
  )
    return new WalletSettingMismatch(
      fields.setting,
      fields.expected,
      fields.provided,
      error.message,
      operation,
      protocol,
      cause
    );
  return new WalletBackendError(
    // A code from another copy is kept even if this copy does not list it.
    error.code as WalletBackendErrorCode,
    error.message,
    operation,
    protocol,
    cause
  );
}
