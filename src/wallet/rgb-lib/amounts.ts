import {
  InvalidAmountError,
  normalizeAmount,
  normalizeIssuanceAmounts,
  U64_MAX,
} from '@utexo/rgb-sdk-core';
import type { AmountInput } from '@utexo/rgb-sdk-core';
import { WalletBackendError } from '../wallet-errors';

/**
 * An unsigned integer the bridge takes as a decimal string: sats, a chain
 * ID, a blinding, a timestamp. RGB amounts use {@link rgbAmount}.
 */
export function u64(
  value: number | bigint | string,
  field: string,
  positive = false
): string {
  if (
    (typeof value === 'number' &&
      (!Number.isSafeInteger(value) || value < 0)) ||
    (typeof value !== 'number' &&
      typeof value !== 'bigint' &&
      typeof value !== 'string') ||
    !/^(0|[1-9]\d{0,19})$/.test(String(value))
  ) {
    throw new WalletBackendError(
      'INVALID_AMOUNT',
      `${field} must be an exact unsigned integer`,
      undefined,
      'RGB_L1'
    );
  }
  const n = BigInt(value);
  if (n > U64_MAX || (positive && n === 0n)) {
    throw new WalletBackendError(
      'INVALID_AMOUNT',
      `${field} is outside the supported u64 range`,
      undefined,
      'RGB_L1'
    );
  }
  return n.toString();
}

/**
 * An RGB amount (core `AmountInput`: a safe-integer number, a bigint or a
 * decimal string) as the decimal string the bridge takes. Out of 0..u64::MAX,
 * or 0 when `positive`, it throws core's `InvalidAmountError`
 * (`INVALID_AMOUNT`).
 */
export function rgbAmount(
  value: AmountInput,
  field: string,
  positive = false
): string {
  const n = normalizeAmount(value, field);
  if (positive && n === 0n)
    throw new InvalidAmountError(`${field} must be at least 1`, field);
  return n.toString();
}

/**
 * Issuance allocations (and inflation rights) as decimal strings. Each is at
 * least 1, and their total, the asset's maximum supply, is at most
 * u64::MAX: rgb-lib's own limit, checked before any native call.
 */
export function issuanceAmounts(
  amounts: readonly AmountInput[],
  inflationAmounts: readonly AmountInput[] = []
): { amounts: string[]; inflationAmounts: string[] } {
  const positive = (values: bigint[], field: string) => {
    const zero = values.indexOf(0n);
    if (zero >= 0)
      throw new InvalidAmountError(
        `${field}[${zero}] must be at least 1`,
        `${field}[${zero}]`
      );
    return values;
  };
  const native = positive(normalizeIssuanceAmounts(amounts), 'amounts');
  const inflation = positive(
    normalizeIssuanceAmounts(inflationAmounts, 'inflationAmounts'),
    'inflationAmounts'
  );
  const total = [...native, ...inflation].reduce((sum, n) => sum + n, 0n);
  if (total > U64_MAX)
    throw new InvalidAmountError(
      'The total of amounts and inflationAmounts must be at most u64::MAX',
      'inflationAmounts'
    );
  return {
    amounts: native.map(String),
    inflationAmounts: inflation.map(String),
  };
}

/** A u64 from the bridge (a decimal string) as an exact `bigint`. */
export function nativeU64(value: unknown, field: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,19})$/.test(value)) {
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      `Invalid native ${field}`,
      undefined,
      'RGB_L1'
    );
  }
  const n = BigInt(value);
  if (n > U64_MAX)
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      `Invalid native ${field}`,
      undefined,
      'RGB_L1'
    );
  return n;
}

/**
 * A bridge integer that the public model keeps a `number`: sats (at most
 * 21 × 10^14), timestamps, sizes. `AMOUNT_OVERFLOW` past 2^53 - 1.
 */
export function safeNumber(value: string, field: string): number {
  if (typeof value !== 'string' || !/^-?(0|[1-9]\d*)$/.test(value)) {
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      `Invalid native ${field}`,
      undefined,
      'RGB_L1'
    );
  }
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new WalletBackendError(
      'AMOUNT_OVERFLOW',
      `${field} cannot be represented by the numeric SDK field`,
      undefined,
      'RGB_L1'
    );
  }
  return number;
}

/** An unsigned {@link safeNumber}: sats and timestamps. */
export function safeAmount(value: string, field: string): number {
  u64(value, field);
  return safeNumber(value, field);
}

export function feeRate(value: number = 2): string {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new WalletBackendError(
      'FEE_RATE_UNSUPPORTED',
      'RGB Lib requires a positive integer feeRate in sat/vB',
      undefined,
      'RGB_L1'
    );
  }
  return String(value);
}
