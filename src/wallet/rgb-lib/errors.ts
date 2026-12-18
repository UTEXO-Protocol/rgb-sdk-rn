import { isEngineError } from '@utexo/rgb-sdk-core';
import type { EngineError } from '@utexo/rgb-sdk-core';
import {
  asCause,
  WalletBackendError,
  WalletSettingMismatch,
  withOperation,
} from '../wallet-errors';
import type { WalletBackendErrorCode } from '../wallet-errors';
import type { Spec } from '../../native/NativeRgbLib';

export { NativeRejection } from '../wallet-errors';

// Both bridges reject with these codes; see RgbLibSessionStore.kt and RgbLibSwiftHelper.swift.
const BRIDGE_CODES: readonly WalletBackendErrorCode[] = [
  'NATIVE_BACKEND_UNAVAILABLE',
  'WALLET_NOT_INITIALIZED',
  'WALLET_DISPOSED',
  'INVALID_CONFIG',
  // A send argument the bridge refuses (the engine checks these first).
  'INVALID_PARAMS',
  'INVALID_NATIVE_RESPONSE',
  'WALLET_PROFILE_MISMATCH',
  'WALLET_STORAGE_IN_USE',
  'WALLET_STORAGE_NOT_EMPTY',
  'CONSIGNMENT_NOT_FOUND',
  'INVALID_CONSIGNMENT_PATH',
];

/**
 * rgb-lib error variants, without the `RGB_LIB_` bridge prefix. The bridges
 * report rgb-lib's own names (`RecipientIDDuplicated`, as rgb-sdk-web), not
 * UniFFI's (`src/bindings/rgb-lib/error-names.json`).
 */
function libraryCode(variant: string): WalletBackendErrorCode {
  if (variant === 'AssetNotFound') return 'ASSET_NOT_FOUND';
  if (variant === 'WatchOnly') return 'UNSUPPORTED_CAPABILITY';
  // The send was revoked on the sender proxy and can never complete: the app
  // must begin a new one, so it needs its own code (as rgb-sdk-web).
  if (variant === 'SendCancelled') return 'SEND_CANCELLED';
  // A recipient ID given twice (send, and inflate since rgb-lib 0.3.0-beta.9).
  if (variant === 'RecipientIDDuplicated') return 'INVALID_PARAMS';
  // As rgb-sdk-web: the engine connects first, so this is a backstop.
  if (variant === 'Offline') return 'WALLET_OFFLINE';
  if (variant.startsWith('Invalid')) return 'INVALID_PARAMS';
  if (variant.startsWith('Insufficient')) return 'INSUFFICIENT_FUNDS';
  return 'NATIVE_ERROR';
}

/** Stable SDK code for an rgb-lib variant name such as `RGB_LIB_InvalidInvoice`. */
export function rgbLibErrorCode(code: unknown): WalletBackendErrorCode {
  if (typeof code !== 'string') return 'NATIVE_ERROR';
  if (code.startsWith('RGB_LIB_'))
    return libraryCode(code.slice('RGB_LIB_'.length));
  return (BRIDGE_CODES as readonly string[]).includes(code)
    ? (code as WalletBackendErrorCode)
    : 'NATIVE_ERROR';
}

/**
 * rgb-lib refused to end a transfer that is no longer waiting for its end
 * step. The variant name survives on the cause of the mapped error.
 */
export function isCannotEndTransfer(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause?.code === 'RGB_LIB_CannotEndTransfer';
}

/** rgb-lib refused to end a send its own earlier end cancelled. */
export function isSendCancelled(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause?.code === 'RGB_LIB_SendCancelled';
}

/**
 * The bridge code of a native rejection that guardNative mapped: an Error
 * from the bridge carries `code`, a plain rejection is wrapped.
 */
export function nativeRejectionCode(error: unknown): string | undefined {
  const cause = (
    error as {
      cause?: { code?: unknown; rejection?: { code?: unknown } };
    } | null
  )?.cause;
  const code = cause?.code ?? cause?.rejection?.code;
  return typeof code === 'string' ? code : undefined;
}

/** rgb-lib's setting names, under the engine's option names (core U3). */
const SETTING_NAMES: Readonly<Record<string, string>> = {
  address_reuse_vanilla: 'reuseAddresses',
  address_reuse_colored_auto: 'reuseColoredAddresses',
};

/** A JSON object message of the bridge, or undefined. */
function jsonMessage(message: unknown): Record<string, unknown> | undefined {
  if (typeof message !== 'string' || !message.startsWith('{')) return undefined;
  try {
    const value: unknown = JSON.parse(message);
    return typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * rgb-lib's `WalletSettingMismatch`: the bridge sends its fields as a JSON
 * message. Undefined when the message is not that.
 */
function settingMismatch(
  error: unknown,
  operation: string
): WalletSettingMismatch | undefined {
  const fields = jsonMessage((error as { message?: unknown }).message);
  const { setting, expected, provided } = fields ?? {};
  if (
    typeof setting !== 'string' ||
    typeof expected !== 'string' ||
    typeof provided !== 'string'
  )
    return undefined;
  const name = SETTING_NAMES[setting] ?? setting;
  // Only the address reuse options adopt the wallet's value when omitted.
  const hint =
    SETTING_NAMES[setting] === undefined
      ? ''
      : `; omit ${name} to open it with the wallet's own value`;
  return new WalletSettingMismatch(
    name,
    expected,
    provided,
    `This wallet was created with ${name} ${expected}, and ${provided} was passed${hint}`,
    operation,
    'RGB_L1',
    asCause(error)
  );
}

/**
 * Native `RESTORE_ROLLED_BACK`: the restored wallet did not open and the
 * previous one is back. Its code stays on the cause (see
 * nativeRejectionCode); the reason the restored wallet did not open is the
 * cause's own cause, mapped like any rejection.
 */
export class RestoreRolledBack extends Error {
  readonly code = 'RESTORE_ROLLED_BACK';
  constructor(message: string, cause: EngineError | undefined) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'RestoreRolledBack';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function rolledBack(error: unknown, operation: string): EngineError {
  const parsed = jsonMessage((error as { message?: unknown }).message);
  const message =
    typeof parsed?.message === 'string'
      ? parsed.message
      : 'The restored wallet does not open; the previous wallet was put back';
  const reason =
    typeof parsed?.cause === 'object' && parsed.cause !== null
      ? toBackendError(parsed.cause, operation)
      : undefined;
  return new WalletBackendError(
    'NATIVE_ERROR',
    message,
    operation,
    'RGB_L1',
    new RestoreRolledBack(message, reason)
  );
}

/** Platform rejections never reach callers; only WalletBackendError does. */
export function toBackendError(error: unknown, operation: string): EngineError {
  if (isEngineError(error)) return error;
  const native = error as { code?: unknown; message?: unknown } | null;
  if (native?.code === 'RGB_LIB_WalletSettingMismatch') {
    const mismatch = settingMismatch(error, operation);
    if (mismatch) return mismatch;
  }
  if (native?.code === 'RESTORE_ROLLED_BACK')
    return rolledBack(error, operation);
  if (native?.code === 'RGB_LIB_WatchOnly') {
    return new WalletBackendError(
      'UNSUPPORTED_CAPABILITY',
      `${operation} needs the mnemonic; this RGB_L1 wallet was opened watch-only from public keys`,
      operation,
      'RGB_L1',
      asCause(error)
    );
  }
  return new WalletBackendError(
    rgbLibErrorCode(native?.code),
    typeof native?.message === 'string' && native.message
      ? native.message
      : 'RGB Lib operation failed',
    operation,
    'RGB_L1',
    asCause(error)
  );
}

/**
 * The error a public operation rejects with. Applied once, at the public
 * boundary:
 *   - a wallet backend error (any copy): see withOperation(), with RGB_L1;
 *   - a validation error (core `ValidationError`, any copy) → `INVALID_PARAMS`;
 *   - anything else is mapped like a native rejection.
 * The original is never mutated.
 */
export function toPublicError(error: unknown, operation: string): EngineError {
  if (isEngineError(error)) return withOperation(error, operation, 'RGB_L1');
  const value = error as { code?: unknown; message?: unknown } | null;
  if (value?.code === 'VALIDATION_ERROR' && typeof value.message === 'string') {
    return new WalletBackendError(
      'INVALID_PARAMS',
      value.message,
      operation,
      'RGB_L1',
      asCause(error)
    );
  }
  return toBackendError(error, operation);
}

/**
 * A synchronous throw while a public operation reads its arguments (before
 * admission, so nothing has run). Errors that already carry a code go through
 * toPublicError; anything else (a `TypeError` from a malformed argument, a
 * throwing getter) is an `INVALID_PARAMS` with the original as cause.
 */
export function toArgumentError(
  error: unknown,
  operation: string
): EngineError {
  const value = error as { code?: unknown } | null;
  if (isEngineError(error) || value?.code === 'VALIDATION_ERROR')
    return toPublicError(error, operation);
  return new WalletBackendError(
    'INVALID_PARAMS',
    `Invalid arguments for ${operation}`,
    operation,
    'RGB_L1',
    asCause(error)
  );
}

/** The native transport, with every rejection translated by toBackendError. */
export function guardNative(native: Spec): Spec {
  return new Proxy(native, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof value !== 'function') return value;
      const operation = String(key);
      return (...args: unknown[]) => {
        try {
          return Promise.resolve(value.apply(target, args)).catch(
            (error: unknown) => {
              throw toBackendError(error, operation);
            }
          );
        } catch (error) {
          return Promise.reject(toBackendError(error, operation));
        }
      };
    },
  });
}
