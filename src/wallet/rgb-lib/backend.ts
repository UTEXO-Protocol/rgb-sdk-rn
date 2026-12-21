import { isEngineError } from '@utexo/rgb-sdk-core';
import { decodeNativeBase64, encodeBase64 } from './base64';
import type {
  CreateUtxosBeginRequestModel,
  OperationEndResult,
  DrainToParams,
  EstimateFeeResult,
  InflateAssetIfaRequestModel,
  IPsbtSigning,
  Network,
  OnchainSendBatchRequestModel,
  OnchainSendRequestModel,
  AddressReuseOptions,
  RefreshFilterStatus,
  RefreshOptions,
  RefreshTransfersResult,
  SendBtcBeginRequestModel,
} from '@utexo/rgb-sdk-core';
import type { BurnParams, ReceiveParams, RgbLibRnSendOptions } from '../types';
import { getRgbLibBinding, assertRuntime } from './native';
import type {
  NativeInvoice,
  NativeOperation,
  NativeRefreshedTransfer,
  NativeRuntimeInfo,
  Spec,
} from '../../native/NativeRgbLib';
import { toNativeNetwork } from '../../native/network-name';
import { readRgbLibMnemonic, resolveRgbLibKeys } from './key-provider';
import type { ResolvedRgbLibKeys, RgbLibRnKeys } from './key-provider';
import type {
  OnchainWalletBackend,
  RgbLibRnBeginEndFlows,
  RgbLibRnLinkParams,
  RgbLibRnOfflineVssBackupInfo,
  RgbLibRnVssBackupInfo,
  RgbLibRnVssBackupOptions,
  WalletIdentity,
  WalletVss,
} from '../wallet-api';
import {
  asCause,
  CleanupFailure,
  WalletBackendError,
  WalletSettingMismatch,
} from '../wallet-errors';
import { VssBackupClient } from '../vss/client';
import { vssError } from '../vss/errors';
import { VssFailure } from '../vss/failure';
import {
  parseVssState,
  restoredVssState,
  serializeVssState,
  uploadBackup,
  type VssState,
} from '../vss/state';
import {
  deriveLegacyVssBackupPassword,
  legacyVssSecrets,
  rnVssStoreId,
  signingKeyBytes,
  vssSecretsFromMnemonic,
  type VssSecrets,
} from '../vss/keys';
import {
  findWalletSettingMismatch,
  ValidationError,
  validateBurnParams,
  validateConsignmentLookup,
  validateReceiveExpiration,
  validateSendExpiration,
  validateTransportEndpoints,
} from '@utexo/rgb-sdk-core';
import { SerialExecutor } from '../runtime/serial-executor';
import { snapshot } from '../runtime/snapshot';
import {
  param,
  resolveReceiveAssignment,
  validateAssetSchemas,
  localFilePath,
} from '../operations/validation';
import {
  configEquals,
  integer,
  resolveRgbLibConfig,
  resolveVss,
  splitWalletParams,
  supportedSchemas,
  validateWalletParams,
} from './config';
import type {
  ResolvedRgbLibConfig,
  VssSetting,
  RgbLibRnUnlockParams,
  RgbLibRnOptions,
  RgbLibRnParams,
} from './config';
import { feeRate, issuanceAmounts, rgbAmount, u64 } from './amounts';
import * as map from './mappers';
import { bytesInput, mediaInput } from './consignment';
import {
  guardNative,
  isCannotEndTransfer,
  isSendCancelled,
  nativeRejectionCode,
  toArgumentError,
  toPublicError,
} from './errors';
import { psbtTxid, summarizePsbt } from './psbt';

/** A handle already removed by native needs no further close call. */
async function closeHandle(native: Spec, handle: string): Promise<void> {
  try {
    await native.closeWallet(handle);
  } catch (error) {
    // Checked by shape: the error may come from another copy of the SDK.
    if (!isEngineError(error, 'WALLET_NOT_INITIALIZED')) throw error;
  }
}

/**
 * The wallet holds something a restore would replace: assets, transfers,
 * UTXOs or transactions. Local reads only, no sync.
 */
async function hasLocalData(native: Spec, handle: string): Promise<boolean> {
  return (
    (await native.listAssets(handle, [])).length > 0 ||
    (await native.listTransfers(handle, null, null)).length > 0 ||
    (await native.listUnspents(handle, true)).length > 0 ||
    (await native.listTransactions(handle, true)).length > 0
  );
}

/** One backend owns one native handle, one queue, and one immutable wallet profile. */
/**
 * Reads that sync first need a connection. With `skipSync: true` they read
 * the stored state, which native rgb-lib allows without one: so they work
 * offline, also on networks without default endpoints (regtest and
 * signet_custom).
 */
const syncs = (options: { skipSync?: boolean } | null | undefined) =>
  !skipSyncOf(options?.skipSync);

/**
 * The one reading of a `skipSync` flag: omitted or null is `false`; anything
 * but a boolean is an INVALID_PARAMS before admission, so the same value
 * decides the connection and reaches native.
 */
function skipSyncOf(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean')
    throw new ValidationError('skipSync must be a boolean', 'skipSync');
  return value;
}

/** Drops fields set to `undefined`, so they do not override a configured value. */
function definedOnly<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined)
  ) as T;
}

/** `refresh()` options for native: no filter refreshes every pending transfer. */
interface RefreshInput {
  assetId: string | null;
  incoming: string[];
  outgoing: string[];
}
const REFRESH_ALL: RefreshInput = { assetId: null, incoming: [], outgoing: [] };
/** rgb-lib `RefreshTransferStatus`: every status a refresh can filter by (core `RefreshFilterStatus`). */
const REFRESH_STATUSES: readonly RefreshFilterStatus[] = [
  'WaitingCounterparty',
  'WaitingSafeHeight',
  'WaitingBroadcast',
  'WaitingConfirmations',
];

/**
 * `refresh()`'s `assetId` and `filter` (core `RefreshOptions`): each filter
 * entry is a status rgb-lib can refresh by and a direction.
 */
function refreshInput(options: RefreshOptions | undefined): RefreshInput {
  const assetId =
    options?.assetId === undefined
      ? null
      : nullableString(options.assetId, 'assetId');
  const filter: unknown = options?.filter;
  if (filter === undefined) return { ...REFRESH_ALL, assetId };
  if (!Array.isArray(filter))
    throw new ValidationError('filter must be an array', 'filter');
  const incoming: string[] = [];
  const outgoing: string[] = [];
  filter.forEach((entry: unknown, i) => {
    const { status, incoming: inbound } = (entry ?? {}) as {
      status?: unknown;
      incoming?: unknown;
    };
    if (
      typeof status !== 'string' ||
      !(REFRESH_STATUSES as readonly string[]).includes(status)
    )
      throw new ValidationError(
        `filter[${i}].status must be one of ${REFRESH_STATUSES.join(', ')}`,
        'filter'
      );
    if (typeof inbound !== 'boolean')
      throw new ValidationError(
        `filter[${i}].incoming must be a boolean`,
        'filter'
      );
    (inbound ? incoming : outgoing).push(status);
  });
  return { assetId, incoming, outgoing };
}

/** One native refresh, mapped; shared by `refresh` and its compat aliases. */
async function refreshed(
  native: Spec,
  handle: string,
  skipSync: boolean,
  input: RefreshInput = REFRESH_ALL
): Promise<RefreshTransfersResult> {
  return refreshResult(
    await native.refresh(
      handle,
      skipSync,
      input.assetId,
      input.incoming,
      input.outgoing
    )
  );
}

/** The native refresh list as the public refresh result. */
function refreshResult(
  items: NativeRefreshedTransfer[]
): RefreshTransfersResult {
  return {
    transfers: Object.fromEntries(
      items.map((item) => [
        item.batchTransferIdx,
        {
          updatedStatus:
            item.updatedStatus === null
              ? undefined
              : map.transferStatus(item.updatedStatus),
          failure:
            item.failure === null
              ? undefined
              : map.refreshFailure(item.failure),
        },
      ])
    ),
  };
}

const createUtxosInput = (params: CreateUtxosBeginRequestModel) => ({
  num: params.num === undefined ? null : param(params.num, 'num', 1, 255),
  size:
    params.size === undefined
      ? null
      : param(params.size, 'size', 1, 0xffffffff),
  feeRate: feeRate(params.feeRate),
});

const sendBtcInput = (params: SendBtcBeginRequestModel) => ({
  amount: u64(params.amount, 'amount', true),
  feeRate: feeRate(params.feeRate),
});

const inflateInput = (params: InflateAssetIfaRequestModel) => ({
  amounts: issuanceAmounts([], params.inflationAmounts).inflationAmounts,
  feeRate: feeRate(params.feeRate),
  minConfirmations: param(
    params.minConfirmations ?? 1,
    'minConfirmations',
    1,
    255
  ),
});

function sendInput(operation: string, params: OnchainSendRequestModel) {
  // rgb-lib-bfa send always syncs, so skipSync: true cannot be
  // honored; it is refused instead of ignored (decision 5).
  if (params.skipSync === true)
    throw new WalletBackendError(
      'UNSUPPORTED_CAPABILITY',
      `${operation} always syncs on RGB_L1; skipSync: true is not supported`,
      operation,
      'RGB_L1'
    );
  return {
    amount:
      params.amount === undefined
        ? null
        : rgbAmount(params.amount, 'amount', true),
    witnessAmount: params.witnessData
      ? u64(params.witnessData.amountSat, 'witness amount', true)
      : null,
    blinding:
      params.witnessData?.blinding === undefined ||
      params.witnessData.blinding === null
        ? null
        : u64(params.witnessData.blinding, 'blinding'),
    feeRate: feeRate(params.feeRate),
    minConfirmations: param(
      params.minConfirmations ?? 1,
      'minConfirmations',
      1,
      255
    ),
    outOfBand: flag((params as RgbLibRnSendOptions).outOfBand, 'outOfBand'),
    donation: flag(params.donation, 'donation'),
  };
}

/**
 * The signed PSBT of an end step. rgb-lib's end steps take no sync flag, so
 * skipSync: true cannot be honored; it is refused instead of ignored.
 */
function endInput(
  operation: string,
  params: { signedPsbt: string; skipSync?: boolean }
) {
  if (params.skipSync === true)
    throw new WalletBackendError(
      'UNSUPPORTED_CAPABILITY',
      `${operation} takes no sync option on RGB_L1; skipSync: true is not supported`,
      operation,
      'RGB_L1'
    );
  return { signedPsbt: params.signedPsbt, txid: psbtTxid(params.signedPsbt) };
}

/** Non-empty bytes, or base64 of them, as a base64 string for native. */
function importContractInput(contract: unknown, options: unknown) {
  if (
    options !== undefined &&
    (options === null || typeof options !== 'object')
  )
    throw new ValidationError('options must be an object', 'options');
  return {
    contract: bytesInput(contract, 'contract'),
    media: mediaInput((options as { media?: unknown } | undefined)?.media),
  };
}

const RECEIVE_AMOUNT_POLICIES = ['Whatever', 'Exact', 'AtLeast'] as const;
const ENCRYPTIONS = ['Required', 'Unsupported', 'Optional'] as const;

/**
 * Core's consent to destroy the assets: `drainTo` and `drainToBegin` reject
 * with `INVALID_PARAMS` unless `destroyAssets` is `true`, before any other
 * check (watch-only, state, network). Thrown synchronously, which the guarded
 * group turns into the rejection.
 */
function drainConsent(params: unknown): void {
  if ((params as { destroyAssets?: unknown } | null)?.destroyAssets !== true)
    throw new ValidationError(
      'drainTo spends every UTXO, colored ones included, and destroys every RGB asset of the wallet; pass destroyAssets: true',
      'destroyAssets'
    );
}

/** `drainTo` / `drainToBegin` input, after {@link drainConsent}. */
function drainInput(params: DrainToParams) {
  if (typeof params.address !== 'string' || params.address.length === 0)
    throw new ValidationError('address must be a non-empty string', 'address');
  return { address: params.address, feeRate: feeRate(params.feeRate) };
}

/**
 * `onchainSendBatch` input, as the bridge's parallel arrays (an empty string
 * for an absent value). The invoices and the expiry are checked in the queue
 * (`checkRecipients`) before any connection.
 */
function batchInput(operation: string, params: OnchainSendBatchRequestModel) {
  // rgb-lib send always syncs (see sendInput). Core v2 has no skipSync on a
  // batch; a caller that still passes true is told so.
  if ((params as { skipSync?: unknown }).skipSync === true)
    throw new WalletBackendError(
      'UNSUPPORTED_CAPABILITY',
      `${operation} always syncs on RGB_L1; skipSync: true is not supported`,
      operation,
      'RGB_L1'
    );
  const recipients: unknown = params.recipients;
  if (!Array.isArray(recipients) || recipients.length === 0)
    throw new ValidationError(
      'recipients must be a non-empty array',
      'recipients'
    );
  const items = recipients.map((entry: unknown, i) => {
    const field = (name: string) => `recipients[${i}].${name}`;
    if (typeof entry !== 'object' || entry === null)
      throw new ValidationError(
        `recipients[${i}] must be an object`,
        field('')
      );
    const r = entry as OnchainSendBatchRequestModel['recipients'][number];
    if (typeof r.invoice !== 'string' || r.invoice.length === 0)
      throw new ValidationError(
        `${field('invoice')} must be a non-empty string`,
        field('invoice')
      );
    return {
      invoice: r.invoice,
      assetId:
        r.assetId === undefined
          ? ''
          : (nullableString(r.assetId, field('assetId')) ?? ''),
      amount:
        r.amount === undefined
          ? ''
          : rgbAmount(r.amount, field('amount'), true),
      witnessAmountSat: r.witnessData
        ? u64(r.witnessData.amountSat, field('witnessData.amountSat'), true)
        : '',
      witnessBlinding:
        r.witnessData?.blinding === undefined || r.witnessData.blinding === null
          ? ''
          : u64(r.witnessData.blinding, field('witnessData.blinding')),
    };
  });
  const expiry: unknown = params.expirationTimestamp;
  if (expiry !== undefined && !Number.isSafeInteger(expiry))
    throw new ValidationError(
      'expirationTimestamp must be a Unix time in seconds',
      'expirationTimestamp'
    );
  return {
    items,
    donation: flag(params.donation, 'donation'),
    feeRate: feeRate(params.feeRate),
    minConfirmations: param(
      params.minConfirmations ?? 1,
      'minConfirmations',
      1,
      255
    ),
    expirationTimestamp: expiry === undefined ? null : (expiry as number),
  };
}
type BatchInput = ReturnType<typeof batchInput>;

/** One recipient of a send, as the bridge takes it: `''` for an absent value. */
interface SendRecipient {
  invoice: string;
  assetId: string;
  amount: string;
}

/** What {@link checkRecipients} needs besides the recipients. */
interface SendContext {
  operation: string;
  /** The wallet's native network name (`toNativeNetwork`). */
  network: string;
  /** A batch: field names get a `recipients[i].` prefix, no out of band. */
  batch: boolean;
  /** A single send's `outOfBand` option. */
  outOfBand: boolean;
  donation: boolean;
  expirationTimestamp: number | null;
}

/**
 * rgb-lib needs a send to expire at least 300 s from now, and at least 600 s
 * before its earliest invoice: an invoice must expire later than this when
 * the send's expiry is derived from it.
 */
const INVOICE_MIN_LEAD_SECONDS = 900;

/**
 * The checks of a single or batch send that rgb-lib (or the bridge) would
 * make only after connecting, made first, with no connection: a bad input
 * rejects with `INVALID_PARAMS` (as rgb-sdk-web) and spends no network call.
 * For each recipient: the invoice is for this wallet's network, has a
 * transport endpoint (or the single send asks for out of band), names an
 * asset or gets one that matches, is not paid twice, takes the given amount
 * (a fungible invoice fixes it; a blank one needs it, except a UDA, which
 * moves its one token), and does not expire too soon. Then the send's own
 * `expirationTimestamp` (core `validateSendExpiration`). Native decoding and
 * the asset lookup are local. Runs inside the queue, so it calls native
 * directly.
 */
async function checkRecipients(
  native: Spec,
  handle: string,
  recipients: readonly SendRecipient[],
  ctx: SendContext
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const seen = new Set<string>();
  const expirations: number[] = [];
  for (const [i, item] of recipients.entries()) {
    const prefix = ctx.batch ? `recipients[${i}].` : '';
    const at = ctx.batch ? `recipients[${i}]: ` : '';
    // An invoice rgb-lib cannot read rejects as INVALID_PARAMS (InvalidInvoice).
    const decoded = await native.decodeInvoice(handle, item.invoice);
    if (
      typeof decoded?.recipientId !== 'string' ||
      !Array.isArray(decoded.transportEndpoints) ||
      typeof decoded.assignment?.type !== 'string'
    )
      throw new WalletBackendError(
        'INVALID_NATIVE_RESPONSE',
        'Invalid native invoice',
        ctx.operation,
        'RGB_L1'
      );
    const network =
      decoded.network === 'utexo' ? 'signet_custom' : decoded.network;
    if (network !== ctx.network)
      throw new ValidationError(
        `${at}the invoice is for ${network}, this wallet for ${ctx.network}`,
        `${prefix}invoice`
      );
    const endpoints = decoded.transportEndpoints.length;
    if (ctx.batch && endpoints === 0)
      throw new WalletBackendError(
        'UNSUPPORTED_CAPABILITY',
        `${at}the invoice has no transport endpoint, so it would be paid out of band; a batch does not pay out of band`,
        ctx.operation,
        'RGB_L1'
      );
    // rgb-lib 0.3.0-beta.8 pays an invoice with no transport endpoint out of
    // band: the send waits for provideOutOfBandAck, so the caller must ask
    // for it, or the assets stay locked in the send (as rgb-sdk-web).
    if (!ctx.batch && endpoints === 0 && !ctx.outOfBand)
      throw new WalletBackendError(
        'UNSUPPORTED_CAPABILITY',
        'the invoice has no transport endpoint, so it would be paid out of band; pass outOfBand: true to do so',
        ctx.operation,
        'RGB_L1'
      );
    if (!ctx.batch && endpoints > 0 && ctx.outOfBand)
      throw new ValidationError(
        'outOfBand: the invoice has a transport endpoint',
        'outOfBand'
      );
    if (seen.has(decoded.recipientId))
      throw new ValidationError(
        `${at}the recipient appears twice in the batch`,
        `${prefix}invoice`
      );
    seen.add(decoded.recipientId);
    if (item.assetId && decoded.assetId && item.assetId !== decoded.assetId)
      throw new ValidationError(
        `${prefix}assetId does not match the invoice`,
        `${prefix}assetId`
      );
    const asset = decoded.assetId ?? (item.assetId || null);
    if (asset === null)
      throw new ValidationError(
        `${at}the invoice names no asset; pass assetId`,
        `${prefix}assetId`
      );
    await checkAssignment(native, handle, decoded, asset, item.amount, prefix);
    if (decoded.expirationTimestamp !== null) {
      const expiry = Number(decoded.expirationTimestamp);
      // Without its own expiry the send expires 600 s before the invoice.
      if (
        ctx.expirationTimestamp === null &&
        expiry < now + INVOICE_MIN_LEAD_SECONDS
      )
        throw new ValidationError(
          `${at}the invoice expires at ${expiry}; rgb-lib pays it only until ${INVOICE_MIN_LEAD_SECONDS} s before that`,
          `${prefix}invoice`
        );
      expirations.push(expiry);
    }
  }
  if (ctx.expirationTimestamp !== null)
    validateSendExpiration(ctx.expirationTimestamp, {
      invoiceExpirations: expirations,
      donation: ctx.donation,
      now,
    });
}

/**
 * A recipient's amount against its invoice, as the bridge builds the
 * assignment: a fungible invoice fixes the amount, which may only be repeated;
 * a blank (`Any`) invoice needs one, except for a UDA, which is sent whole
 * (amount 1 or absent); any other assignment takes none.
 */
async function checkAssignment(
  native: Spec,
  handle: string,
  decoded: NativeInvoice,
  asset: string,
  amount: string,
  prefix: string
): Promise<void> {
  const field = `${prefix}amount`;
  const { type, amount: fixed } = decoded.assignment;
  if (type === 'Fungible') {
    if (amount && fixed !== null && BigInt(amount) !== BigInt(fixed))
      throw new ValidationError(
        `${field} ${amount} does not match the invoice's amount ${fixed}`,
        field
      );
    return;
  }
  if (type !== 'Any') {
    if (amount)
      throw new ValidationError(
        `${field}: the invoice asks for ${type}, which takes no amount`,
        field
      );
    return;
  }
  if (
    (decoded.assetSchema ?? (await schemaOf(native, handle, asset))) === 'Uda'
  ) {
    if (amount && amount !== '1')
      throw new ValidationError(
        `${field}: a UDA is sent whole, so the amount must be 1 or absent`,
        field
      );
    return;
  }
  if (!amount)
    throw new ValidationError(
      `${field} is required: the invoice names no amount`,
      field
    );
}

/** The schema of a wallet asset, or null when the wallet does not know it. */
async function schemaOf(
  native: Spec,
  handle: string,
  asset: string
): Promise<string | null> {
  try {
    return (await native.getAssetMetadata(handle, asset)).assetSchema;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ASSET_NOT_FOUND')
      return null;
    throw error;
  }
}

/** The arguments of native `sendBatch` / `sendBatchBegin` after the handle. */
function batchArgs(v: BatchInput, proxyEndpoint: string) {
  return [
    v.items.map((r) => r.invoice),
    v.items.map((r) => r.assetId),
    v.items.map((r) => r.amount),
    v.items.map((r) => r.witnessAmountSat),
    v.items.map((r) => r.witnessBlinding),
    v.donation,
    v.feeRate,
    v.minConfirmations,
    v.expirationTimestamp === null ? '' : String(v.expirationTimestamp),
    proxyEndpoint,
  ] as const;
}

function linkInput(params: RgbLibRnLinkParams) {
  for (const field of ['assetId', 'linkedToContract'] as const)
    if (typeof params[field] !== 'string' || params[field].length === 0)
      throw new ValidationError(`${field} must be a non-empty string`, field);
  return {
    assetId: params.assetId,
    linkedToContract: params.linkedToContract,
    feeRate: feeRate(params.feeRate),
    minConfirmations: param(
      params.minConfirmations ?? 1,
      'minConfirmations',
      1,
      255
    ),
    skipContractChecks: flag(params.skipContractChecks, 'skipContractChecks'),
  };
}

function nullableString(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length === 0)
    throw new ValidationError(`${field} must be a non-empty string`, field);
  return value;
}

/** An optional boolean option, default false. */
function flag(value: unknown, field: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean')
    throw new ValidationError(`${field} must be a boolean`, field);
  return value;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string
): T | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !allowed.includes(value as T))
    throw new ValidationError(
      `${field} must be one of ${allowed.join(', ')}`,
      field
    );
  return value as T;
}

/**
 * The rgb-lib 0.3.0-beta.8 receive options, checked as rgb-sdk-web checks
 * them. Without options: `Whatever` (any received amount is accepted, as
 * before beta.8), rgb-lib's encryption default and one transfer.
 */
function receiveOptions(params: ReceiveParams, witness: boolean) {
  const receiveAmountPolicy =
    oneOf(
      params.receiveAmountPolicy,
      RECEIVE_AMOUNT_POLICIES,
      'receiveAmountPolicy'
    ) ?? 'Whatever';
  if (receiveAmountPolicy !== 'Whatever' && params.amount === undefined)
    throw new ValidationError(
      `receiveAmountPolicy ${receiveAmountPolicy} needs an amount`,
      'receiveAmountPolicy'
    );
  const quota =
    params.quota === undefined
      ? null
      : param(params.quota, 'quota', 1, 0xffffffff);
  const address = params.address === undefined ? null : params.address;
  if (address !== null) {
    if (typeof address !== 'string' || address.length === 0)
      throw new ValidationError(
        'address must be a non-empty string',
        'address'
      );
    if (!witness)
      throw new ValidationError(
        'address is for a witness receive only',
        'address'
      );
  }
  const outOfBand = flag(params.outOfBand, 'outOfBand');
  if (outOfBand && quota !== null && quota > 1)
    throw new ValidationError(
      'an out-of-band invoice takes one transfer: quota must be 1',
      'quota'
    );
  if (outOfBand && address !== null)
    throw new ValidationError(
      'address needs a transport endpoint: not with outOfBand',
      'address'
    );
  // rgb-lib takes at most one endpoint (MAX_TRANSPORT_ENDPOINTS); none is
  // `outOfBand: true`.
  const endpoints: unknown = params.transportEndpoints;
  if (endpoints !== undefined) {
    validateTransportEndpoints(endpoints);
    if (endpoints.length === 0)
      throw new ValidationError(
        'transportEndpoints needs one endpoint; for an invoice without one pass outOfBand: true',
        'transportEndpoints'
      );
  }
  if (outOfBand && endpoints !== undefined)
    throw new ValidationError(
      'an out-of-band invoice has no transport endpoint: not with transportEndpoints',
      'transportEndpoints'
    );
  return {
    transportEndpoints: endpoints as string[] | undefined,
    receiveAmountPolicy,
    encryption: oneOf(params.encryption, ENCRYPTIONS, 'encryption'),
    quota,
    address,
    outOfBand,
  };
}

/**
 * A receive's `expirationTimestamp`: rgb-lib's bounds (core
 * `validateReceiveExpiration`: from now to 10 years ahead), `INVALID_PARAMS`.
 */
function receiveExpiration(value: unknown): number {
  if (typeof value !== 'number')
    throw new ValidationError(
      'expirationTimestamp must be a Unix time in seconds',
      'expirationTimestamp'
    );
  validateReceiveExpiration(value);
  return value;
}

/**
 * A transfer that left `Initiated` for good: its end ran. Since rgb-lib
 * 0.3.0-beta.9 a send waiting for its counterparty is not ended again either
 * (`CannotEndTransfer`): its end succeeded, so that is its result too.
 */
const SUBMITTED: ReadonlySet<string> = new Set([
  'WaitingCounterparty',
  'WaitingBroadcast',
  'WaitingConfirmations',
  'Settled',
]);

/**
 * Ends an operation so the same signed PSBT can be submitted again after an
 * interruption. rgb-lib refuses to end a transfer that already moved on; if
 * the history shows this very operation as submitted, that is its result.
 * Runs inside the queue, so it calls native directly.
 */
async function endOnce(
  native: Spec,
  handle: string,
  { signedPsbt, txid }: { signedPsbt: string; txid: string },
  kind: 'Send' | 'Burn' | 'Inflation',
  end: (signedPsbt: string) => Promise<NativeOperation>
): Promise<OperationEndResult> {
  try {
    return map.operation(await end(signedPsbt));
  } catch (error) {
    if (!isCannotEndTransfer(error)) throw error;
    const submitted = (await native.listTransfers(handle, null, txid))
      .map(map.transfer)
      .find(
        (t) => t.txid === txid && t.kind === kind && SUBMITTED.has(t.status)
      );
    if (!submitted) throw error;
    // Rebuilt from the transfer, which does not keep the entropy.
    return { txid, batchTransferIdx: submitted.batchTransferIdx };
  }
}

/**
 * A cancelled send can never complete, but `onchainSendBegin` saved it as
 * `Initiated`, which keeps its inputs reserved: refresh skips it, and only
 * `failTransfers` releases it. Fail it here, so a new send can use the inputs.
 * The result is always `SEND_CANCELLED`: a cleanup that fails only changes
 * what its message says to do (as rgb-sdk-web). Runs inside the queue.
 */
async function releaseCancelledSend(
  native: Spec,
  handle: string,
  txid: string,
  cause: unknown
): Promise<WalletBackendError> {
  let detail: string;
  let batchTransferIdx: number | undefined;
  try {
    const initiated = (await native.listTransfers(handle, null, txid))
      .map(map.transfer)
      .find(
        (t) => t.txid === txid && t.kind === 'Send' && t.status === 'Initiated'
      );
    if (!initiated) {
      detail = 'nothing was reserved';
    } else {
      batchTransferIdx = initiated.batchTransferIdx;
      const released = await native.failTransfers(
        handle,
        batchTransferIdx,
        false,
        true
      );
      detail = released
        ? 'its inputs were released'
        : `its inputs were not released: call failTransfers({ batchTransferIdx: ${batchTransferIdx} })`;
    }
  } catch {
    detail =
      batchTransferIdx === undefined
        ? 'release its inputs with failTransfers() for its batch transfer'
        : `release its inputs with failTransfers({ batchTransferIdx: ${batchTransferIdx} })`;
  }
  return new WalletBackendError(
    'SEND_CANCELLED',
    `The send was cancelled: its signed transaction was revoked after a failed consignment post, so it can never complete. Begin a new send; ${detail}`,
    'onchainSendEnd',
    'RGB_L1',
    asCause(cause)
  );
}

export class RgbLibWalletBackend implements OnchainWalletBackend<RgbLibRnUnlockParams> {
  private readonly queue = new SerialExecutor();
  /**
   * VSS operations, one at a time. Their network calls run here, outside the
   * wallet queue, so other wallet operations are not held up by the server.
   */
  private readonly vssQueue = new SerialExecutor();
  private readonly vssConfig: VssSetting;
  private readonly params: Readonly<RgbLibRnOptions>;
  /** The constructor's connection settings, owned and validated; read on every connect. */
  private readonly configuredOnline?: Readonly<RgbLibRnUnlockParams>;
  private handle?: string;
  private native?: Spec;
  private runtime?: NativeRuntimeInfo;
  private online?: ResolvedRgbLibConfig;
  private identity?: WalletIdentity;
  /** Master fingerprint of the open wallet: its directory and VSS store. */
  private fingerprint?: string;
  /** The address reuse settings the open wallet has (core U1). */
  private addressReuse?: Required<AddressReuseOptions>;
  private opening?: Promise<void>;
  private connecting?: { config: ResolvedRgbLibConfig; promise: Promise<void> };
  private stopping?: Promise<void>;
  /**
   * Operations accepted but not yet settled. A close waits for all of them,
   * including an accepted operation's own lazy connect step.
   */
  private readonly accepted = new Set<Promise<unknown>>();
  private stopRequested = false;
  /**
   * init() failed and so did closing its handle. The handle is kept only so
   * that shutdown()/destroy() can retry the close; no operation may use it.
   */
  private sessionFailed = false;
  private disposeRequested = false;
  private disposed = false;
  private readonly keys: ResolvedRgbLibKeys;

  constructor(
    params: RgbLibRnParams,
    keys: RgbLibRnKeys,
    private readonly loadBinding: () => Spec = getRgbLibBinding
  ) {
    validateWalletParams(params);
    this.keys = resolveRgbLibKeys(keys, params.network);
    const { options, connection } = splitWalletParams(params);
    this.params = Object.freeze(options);
    this.vssConfig = resolveVss(this.params);
    if (connection) {
      const owned = Object.freeze(snapshot(connection));
      // Invalid endpoints fail here, not on the first online operation.
      resolveRgbLibConfig(owned, params.network);
      this.configuredOnline = owned;
    }
  }

  /** Opened from public keys alone: it cannot sign. */
  private get watchOnly(): boolean {
    return !this.keys.readMnemonic;
  }

  /** IFA and BFA are off: mainnet without `allowRecklessSchemas`. */
  private get recklessRefused(): boolean {
    return (
      this.params.network === 'mainnet' &&
      !(this.params.allowRecklessSchemas ?? false)
    );
  }

  /** Rejects an IFA or BFA operation the wallet was opened without. */
  private refuseReckless(operation: string): void {
    if (this.recklessRefused)
      throw new WalletBackendError(
        'UNSUPPORTED_CAPABILITY',
        `${operation} needs IFA or BFA, which rgb-lib refuses on mainnet unless allowRecklessSchemas is true`,
        operation,
        'RGB_L1'
      );
  }

  /** `run`, after the IFA/BFA rule: the rejection is the public error. */
  private reckless<T>(
    operation: string,
    requiresOnline: boolean,
    action: (native: Spec, handle: string) => Promise<T>
  ): Promise<T> {
    try {
      this.refuseReckless(operation);
    } catch (error) {
      return Promise.reject(toPublicError(error, operation));
    }
    return this.run(operation, requiresOnline, action);
  }

  /**
   * The wallet configuration can sign transactions (it has a mnemonic
   * source). It does not promise that a signing call succeeds.
   */
  get canSignTransactions(): boolean {
    return !this.watchOnly;
  }

  private assertAccepting() {
    if (this.disposeRequested || this.disposed) {
      throw new WalletBackendError(
        'WALLET_DISPOSED',
        'This wallet session is disposed',
        undefined,
        'RGB_L1'
      );
    }
    if (this.stopRequested) {
      throw new WalletBackendError(
        'WALLET_STOPPING',
        'Wallet cleanup is in progress',
        undefined,
        'RGB_L1'
      );
    }
  }

  /** Accepted work that reaches a session whose init() failed. */
  private failedSessionError(operation: string): WalletBackendError {
    return new WalletBackendError(
      'WALLET_STOPPING',
      'Wallet initialization failed; call shutdown() or destroy() to release it',
      operation,
      'RGB_L1'
    );
  }

  /** Registers an accepted operation until it settles; see `close()`. */
  private track<T>(promise: Promise<T>): Promise<T> {
    this.accepted.add(promise);
    const settle = () => {
      this.accepted.delete(promise);
    };
    void promise.then(settle, settle);
    return promise;
  }

  /**
   * A public operation group whose methods never throw synchronously: a throw
   * while reading arguments (destructuring, snapshot, a throwing getter)
   * becomes a rejection, normalized under the method name. The methods in
   * `sync` return plain values and are left as they are.
   */
  private guarded<G extends object>(group: G, sync: readonly string[] = []): G {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(group)) {
      out[key] =
        typeof value !== 'function' || sync.includes(key)
          ? value
          : (...args: unknown[]) => {
              try {
                return value(...args);
              } catch (error) {
                return Promise.reject(toArgumentError(error, key));
              }
            };
    }
    return out as G;
  }

  /** Every rejection of a public operation goes through toPublicError once. */
  private publicly<T>(operation: string, promise: Promise<T>): Promise<T> {
    return promise.catch((error: unknown) => {
      throw toPublicError(error, operation);
    });
  }

  /** Public entry: admission check, then the tracked operation. */
  private run<T>(
    operation: string,
    requiresOnline: boolean,
    action: (native: Spec, handle: string) => Promise<T>
  ): Promise<T> {
    try {
      this.assertAccepting();
    } catch (error) {
      return Promise.reject(toPublicError(error, operation));
    }
    return this.publicly(
      operation,
      this.track(this.execute(operation, requiresOnline, action))
    );
  }

  /** The operation itself, without an admission check. Callers are already accepted. */
  private execute<T>(
    operation: string,
    requiresOnline: boolean,
    action: (native: Spec, handle: string) => Promise<T>
  ): Promise<T> {
    // Connect before entering the queue: the connect step queues its own native call.
    const ready = requiresOnline
      ? this.connectLazily(operation)
      : Promise.resolve();
    return ready.then(() =>
      this.queue.run(async () => {
        if (this.sessionFailed) throw this.failedSessionError(operation);
        if (!this.handle || !this.native) {
          throw new WalletBackendError(
            'WALLET_NOT_INITIALIZED',
            'Call init() before this operation',
            operation,
            'RGB_L1'
          );
        }
        if (requiresOnline && !this.online) {
          throw new WalletBackendError(
            'WALLET_OFFLINE',
            'Call goOnline() before this operation',
            operation,
            'RGB_L1'
          );
        }
        return action(this.native, this.handle);
      })
    );
  }

  /**
   * goOnline() is optional: the first operation that needs a connection makes
   * one with the network defaults. An explicit goOnline(params) that is
   * already connecting is awaited instead.
   */
  private async connectLazily(operation: string): Promise<void> {
    // Read through a function: the state changes across the await below.
    const pending = () => this.connecting?.promise;
    if (this.online) return;
    if (pending()) return pending();
    // An init() in progress is awaited; without one, the queue reports
    // WALLET_NOT_INITIALIZED for the operation itself.
    if (this.opening) await this.opening.catch(() => undefined);
    if (this.sessionFailed) throw this.failedSessionError(operation);
    if (this.online || !this.handle) return;
    if (pending()) return pending();
    // Regtest stacks are local and differ per setup, so they are never guessed:
    // only the constructor's connection settings connect a regtest wallet lazily.
    let defaults: ResolvedRgbLibConfig | undefined;
    if (this.configuredOnline) {
      defaults = resolveRgbLibConfig(
        this.configuredOnline,
        this.params.network
      );
    } else if (this.params.network !== 'regtest') {
      try {
        defaults = resolveRgbLibConfig({}, this.params.network);
      } catch {
        defaults = undefined;
      }
    }
    if (!defaults) {
      throw new WalletBackendError(
        'WALLET_OFFLINE',
        `${operation} needs a connection; on ${this.params.network} call goOnline(params) with the indexer and proxy first, or pass them as \`online\` to the constructor`,
        operation,
        'RGB_L1'
      );
    }
    // Part of the accepted operation: a close requested meanwhile must not
    // reject this step as new work.
    return this.connect(defaults);
  }

  /** Like input(), for an optional options object (may be undefined). */
  private withOptions<O, T>(
    operation: string,
    // A function decides from the owned options, so a getter is read once.
    requiresOnline: boolean | ((owned: O | undefined) => boolean),
    options: O | undefined,
    action: (native: Spec, handle: string, owned: O | undefined) => Promise<T>
  ): Promise<T> {
    if (
      // null was always read like "no options"; keep accepting it.
      options != null &&
      typeof options !== 'object'
    )
      throw new ValidationError(
        `${operation} options must be an object`,
        'options'
      );
    const owned = snapshot(options);
    const online =
      typeof requiresOnline === 'function'
        ? requiresOnline(owned)
        : requiresOnline;
    return this.run(operation, online, (native, handle) =>
      action(native, handle, owned)
    );
  }

  /**
   * A public operation with a params object. Before admission, and so before
   * any lazy connect or native call (decision 7): the params are owned
   * (snapshot), a signing operation on a watch-only wallet is refused, and
   * `prepare` validates them once and converts what it can. The action gets
   * both the owned params and the prepared values.
   */
  private input<P, T>(
    operation: string,
    requiresOnline: boolean,
    params: P,
    action: (native: Spec, handle: string, owned: P) => Promise<T>
  ): Promise<T> {
    return this.checked(operation, requiresOnline, params, {}, action);
  }

  /** input() with rules; they come before the action so `R` is inferred. */
  private checked<P, T, R = undefined>(
    operation: string,
    requiresOnline: boolean,
    params: P,
    rules: {
      signs?: boolean;
      /** An IFA or BFA operation (see `refuseReckless`). */
      reckless?: boolean;
      prepare?: (owned: P) => R;
    },
    action: (native: Spec, handle: string, owned: P, prepared: R) => Promise<T>
  ): Promise<T> {
    if (typeof params !== 'object' || params === null)
      throw new ValidationError(`${operation} needs a params object`, 'params');
    const owned = snapshot(params);
    // Before admission and any connect; actions read it with skipSyncOf again.
    skipSyncOf((owned as { skipSync?: unknown }).skipSync);
    if (rules.reckless) this.refuseReckless(operation);
    if (rules.signs && this.watchOnly) throw this.watchOnlyError(operation);
    const prepared = rules.prepare?.(owned) as R;
    return this.run(operation, requiresOnline, (native, handle) =>
      action(native, handle, owned, prepared)
    );
  }

  private watchOnlyError(operation: string): WalletBackendError {
    return new WalletBackendError(
      'UNSUPPORTED_CAPABILITY',
      `${operation} needs the mnemonic; this RGB_L1 wallet was opened watch-only from public keys`,
      operation,
      'RGB_L1'
    );
  }

  private init(): Promise<void> {
    try {
      this.assertAccepting();
    } catch (error) {
      return Promise.reject(error);
    }
    return this.open();
  }

  /**
   * Stop, then start again, as one accepted operation: admission is checked
   * and the config resolved once, here. The open is queued at once and the
   * connect after it runs without a second admission check, so a shutdown
   * requested meanwhile waits for the whole restart instead of cutting it off.
   */
  private reinit(params?: RgbLibRnUnlockParams): Promise<void> {
    let config: ResolvedRgbLibConfig | undefined;
    try {
      config = params ? this.readConfig(params, 'reinit') : undefined;
    } catch (error) {
      return Promise.reject(error);
    }
    // From the admission check to track() no caller code runs, so a shutdown
    // can never fall between them.
    try {
      this.assertAccepting();
      if (this.handle || this.opening) {
        throw new WalletBackendError(
          'WALLET_INVALID_STATE',
          'Call shutdown() before reinit()',
          undefined,
          'RGB_L1'
        );
      }
    } catch (error) {
      return Promise.reject(error);
    }
    const opening = this.open();
    const resolved = config;
    return this.track(
      resolved ? opening.then(() => this.connect(resolved)) : opening
    );
  }

  /** Opens the native wallet. No admission check: callers are accepted. */
  private open(): Promise<void> {
    if (this.opening) return this.opening;
    if (this.handle) return Promise.resolve();
    const opening = this.queue.run(async () => {
      await this.openSession();
    });
    this.opening = opening;
    void opening.then(
      () => {
        if (this.opening === opening) this.opening = undefined;
      },
      () => {
        if (this.opening === opening) this.opening = undefined;
      }
    );
    return opening;
  }

  /**
   * Opens the native session. Runs inside the queue: `open()` queues it,
   * and `restoreFromVss()` calls it from its own queued task.
   *
   * A replacing restore keeps the previous wallet until the restored one
   * opens. When it does not, native puts the previous wallet back and
   * rejects with `RESTORE_ROLLED_BACK`; the previous wallet is opened then,
   * and the result is that rejection, whose cause chain says why the restored
   * wallet did not open (e.g. `WALLET_SETTING_MISMATCH`). This also covers a
   * restore the app was killed in, on the next init().
   */
  private async openSession(): Promise<Error | undefined> {
    let rolledBack: Error;
    try {
      await this.openSessionOnce();
      return undefined;
    } catch (error) {
      if (nativeRejectionCode(error) !== 'RESTORE_ROLLED_BACK') throw error;
      rolledBack = error as Error;
    }
    await this.openSessionOnce();
    return rolledBack;
  }

  private async openSessionOnce(): Promise<void> {
    // Native rejections become WalletBackendError before any caller sees them.
    const native = guardNative(this.loadBinding());
    const runtime = await native.getRuntimeInfo();
    assertRuntime(runtime);
    // Keep the public deployment name, but use the same chain mapping as RLN.
    // Passing "utexo" directly selects custom signet (sbc) in these bindings.
    const nativeNetwork = toNativeNetwork(this.params.network);
    // Without a mnemonic source the wallet opens watch-only from public keys.
    // The reader's result is not cached between sessions.
    let mnemonic: string | null = this.keys.readMnemonic
      ? await readRgbLibMnemonic(this.keys.readMnemonic, 'init')
      : null;
    const publicKeys = this.keys.publicKeys;
    let handle: string;
    try {
      handle = await native.openWallet(
        this.params.storageDirPath,
        nativeNetwork,
        mnemonic,
        publicKeys?.accountXpubVanilla ?? null,
        publicKeys?.accountXpubColored ?? null,
        publicKeys?.masterFingerprint ?? null,
        this.params.witnessVersion ?? 'taproot',
        this.params.maxAllocationsPerUtxo ?? 5,
        // Omitted: native opens with the value the wallet was created with.
        this.params.reuseAddresses ?? null,
        supportedSchemas(
          this.params.network,
          this.params.allowRecklessSchemas ?? false
        ),
        this.params.allowRecklessSchemas ?? false,
        this.params.reuseColoredAddresses ?? null
      );
    } finally {
      mnemonic = null;
    }
    this.native = native;
    this.handle = handle;
    try {
      const identity = await native.getWalletIdentity(handle);
      if (!identity.id || identity.network !== nativeNetwork) {
        throw new WalletBackendError(
          'WALLET_CONFIG_MISMATCH',
          'Native wallet identity does not match the profile',
          undefined,
          'RGB_L1'
        );
      }
      if (
        typeof identity.reuseAddresses !== 'boolean' ||
        typeof identity.reuseColoredAddresses !== 'boolean'
      )
        throw new WalletBackendError(
          'INVALID_NATIVE_RESPONSE',
          'Native wallet identity has no address reuse settings',
          undefined,
          'RGB_L1'
        );
      this.addressReuse = {
        reuseAddresses: identity.reuseAddresses,
        reuseColoredAddresses: identity.reuseColoredAddresses,
      };
      this.fingerprint = identity.masterFingerprint;
      this.identity = {
        id: identity.id,
        network: this.params.network as Network,
        protocol: 'RGB_L1',
      };
      this.runtime = runtime;
    } catch (error) {
      // Keep ownership if cleanup fails. A subsequent dispose/shutdown can retry it.
      try {
        await closeHandle(native, handle);
        this.handle = undefined;
        this.native = undefined;
      } catch (cleanupError) {
        this.stopRequested = true;
        this.sessionFailed = true;
        // Keep both errors (§5 #7): the code says what to do next.
        const failure = new CleanupFailure(error, cleanupError);
        throw new WalletBackendError(
          'WALLET_STOPPING',
          `init failed (${failure.message}); call shutdown() or destroy() to retry the cleanup`,
          'init',
          'RGB_L1',
          failure
        );
      }
      throw error;
    }
  }

  /** rgb-lib's goOnline; the contract's unlock() is the same call. */
  private goOnline(
    params: RgbLibRnUnlockParams | undefined,
    operation: 'goOnline' | 'unlock'
  ): Promise<void> {
    let config: ResolvedRgbLibConfig;
    try {
      // Caller code (getters) runs here, before admission; see reinit().
      config = this.readConfig(params, operation);
      this.assertAccepting();
    } catch (error) {
      return Promise.reject(error);
    }
    return this.track(this.connect(config));
  }

  /**
   * Reads a caller's online config once, before admission. A failure without
   * a code (a throwing getter) is an argument error, not a native one.
   */
  private readConfig(
    params: RgbLibRnUnlockParams | undefined,
    operation: string
  ): ResolvedRgbLibConfig {
    try {
      return resolveRgbLibConfig(
        this.withConfigured(params === undefined ? {} : snapshot(params)),
        this.params.network
      );
    } catch (error) {
      throw toArgumentError(error, operation);
    }
  }
  /**
   * Explicit fields override the constructor's connection settings one by one; an
   * explicit indexer (either form) replaces both indexer fields.
   */
  private withConfigured(owned: RgbLibRnUnlockParams): RgbLibRnUnlockParams {
    // null keeps failing validation as before.
    if (!this.configuredOnline || owned === null) return owned;
    const explicit = definedOnly(owned);
    const base: Record<string, unknown> = { ...this.configuredOnline };
    if ('indexer' in explicit || 'indexerUrl' in explicit) {
      delete base.indexer;
      delete base.indexerUrl;
    }
    return { ...base, ...explicit } as RgbLibRnUnlockParams;
  }

  /** Connects with a resolved config. No admission check: callers are accepted. */
  private connect(config: ResolvedRgbLibConfig): Promise<void> {
    if (this.connecting) {
      return configEquals(this.connecting.config, config)
        ? this.connecting.promise
        : Promise.reject(
            new WalletBackendError(
              'WALLET_CONFIG_MISMATCH',
              'A different online configuration is already connecting',
              undefined,
              'RGB_L1'
            )
          );
    }
    if (this.online) {
      return configEquals(this.online, config)
        ? Promise.resolve()
        : Promise.reject(
            new WalletBackendError(
              'WALLET_CONFIG_MISMATCH',
              'Restart the wallet to change its online configuration',
              undefined,
              'RGB_L1'
            )
          );
    }
    const connecting = this.execute(
      'goOnline',
      false,
      async (native, handle) => {
        const auth =
          config.indexer.type === 'bitcoind' ? config.indexer.auth : undefined;
        await native.goOnline(
          handle,
          config.indexer.type,
          config.indexer.url,
          auth?.username ?? null,
          auth?.password ?? null,
          auth?.cookieFile ?? null,
          Object.keys(config.evmRpcUrls),
          Object.keys(config.evmRpcUrls).map((id) => config.evmRpcUrls[id]!),
          Object.keys(config.evmRpcUrls).map((id) =>
            String(config.evmMintLockBlocks[id]!.min)
          ),
          Object.keys(config.evmRpcUrls).map((id) =>
            String(config.evmMintLockBlocks[id]!.max)
          ),
          Object.keys(config.proxyAuthKeys),
          Object.values(config.proxyAuthKeys)
        );
        this.online = config;
      }
    );
    this.connecting = { config, promise: connecting };
    void connecting.then(
      () => {
        if (this.connecting?.promise === connecting)
          this.connecting = undefined;
      },
      () => {
        if (this.connecting?.promise === connecting)
          this.connecting = undefined;
      }
    );
    return connecting;
  }

  private close(terminal: boolean): Promise<void> {
    if (terminal) this.disposeRequested = true;
    if (this.disposed) return Promise.resolve();
    this.stopRequested = true;
    if (this.stopping) return this.stopping;
    // New work is rejected from here on. Work accepted before this call may
    // not have reached the queue yet (it can be waiting for its connect step),
    // so wait for it to settle before queueing the close.
    const accepted = [...this.accepted];
    const stopping = Promise.allSettled(accepted).then(() =>
      this.queue.run(async () => {
        if (this.handle && this.native)
          await closeHandle(this.native, this.handle);
        this.handle = undefined;
        this.native = undefined;
        this.runtime = undefined;
        this.identity = undefined;
        this.fingerprint = undefined;
        this.addressReuse = undefined;
        this.online = undefined;
        this.disposed = this.disposeRequested;
        this.stopRequested = false;
        this.sessionFailed = false;
      })
    );
    this.stopping = stopping;
    void stopping.then(
      () => {
        if (this.stopping === stopping) this.stopping = undefined;
      },
      () => {
        if (this.stopping === stopping) this.stopping = undefined;
      }
    );
    return stopping;
  }

  readonly lifecycle: OnchainWalletBackend<RgbLibRnUnlockParams>['lifecycle'] =
    this.guarded(
      {
        init: () => this.publicly('init', this.init()),
        goOnline: (params) =>
          this.publicly('goOnline', this.goOnline(params, 'goOnline')),
        unlock: (params) =>
          this.publicly('unlock', this.goOnline(params, 'unlock')),
        reinit: (params) => this.publicly('reinit', this.reinit(params)),
        shutdown: () => this.publicly('shutdown', this.close(false)),
        destroy: () => this.publicly('destroy', this.close(true)),
        isDisposed: () => this.disposed,
      },
      ['isDisposed']
    );

  readonly network: OnchainWalletBackend<RgbLibRnUnlockParams>['network'] =
    this.guarded(
      {
        getNetwork: () => this.params.network as Network,
        getWalletIdentity: () =>
          this.run('getWalletIdentity', false, async () => ({
            ...this.identity!,
          })),
        getNetworkInfo: () =>
          this.run('getNetworkInfo', true, async (native, handle) => {
            const info = await native.getNetworkInfo(handle);
            if (info.blockHeight === null)
              return { network: this.params.network };
            integer(info.blockHeight, 'blockHeight', 0, 0xffffffff);
            return {
              network: this.params.network,
              blockHeight: info.blockHeight,
            };
          }),
      },
      ['getNetwork']
    );

  readonly bitcoin: OnchainWalletBackend<RgbLibRnUnlockParams>['bitcoin'] =
    this.guarded({
      // rgb-lib's address: a new one each call, or always the same with
      // `reuseAddresses` (rgb-lib's addressReuseVanilla).
      getAddress: () =>
        this.run('getAddress', false, (native, handle) =>
          native.getAddress(handle)
        ),
      // With vanilla reuse on (as opened: given, or adopted from the
      // wallet), rgb-lib returns the same address: there is no new one.
      rotateVanillaAddress: () =>
        this.run('rotateVanillaAddress', false, (native, handle) => {
          if (this.addressReuse?.reuseAddresses)
            throw new WalletBackendError(
              'UNSUPPORTED_CAPABILITY',
              'This wallet reuses its vanilla address (reuseAddresses: true), so rgb-lib gives no new one',
              'rotateVanillaAddress',
              'RGB_L1'
            );
          return native.getAddress(handle);
        }),
      getBtcBalance: (options) =>
        this.withOptions(
          'getBtcBalance',
          syncs,
          options,
          async (native, handle, options) => {
            const value = await native.getBtcBalance(
              handle,
              skipSyncOf(options?.skipSync)
            );
            return {
              vanilla: map.satBalance(value.vanilla),
              colored: map.satBalance(value.colored),
            };
          }
        ),
      listUnspents: (options) =>
        this.withOptions(
          'listUnspents',
          syncs,
          options,
          async (native, handle, options) =>
            (
              await native.listUnspents(handle, skipSyncOf(options?.skipSync))
            ).map(map.unspent)
        ),
      checkIndexerUrl: (url) =>
        this.run('checkIndexerUrl', false, async (native, handle) => ({
          indexerProtocol: await native.checkIndexerUrl(handle, url),
        })),
      createUtxos: (params) =>
        this.checked(
          'createUtxos',
          true,
          params,
          {
            signs: true,
            prepare: createUtxosInput,
          },
          (native, handle, params, v) =>
            native.createUtxos(
              handle,
              params.upTo ?? true,
              v.num,
              v.size,
              v.feeRate,
              skipSyncOf(params.skipSync)
            )
        ),
      sendBtc: (params) =>
        this.checked(
          'sendBtc',
          true,
          params,
          {
            signs: true,
            prepare: sendBtcInput,
          },
          (native, handle, params, v) =>
            native.sendBtc(
              handle,
              params.address,
              v.amount,
              v.feeRate,
              skipSyncOf(params.skipSync)
            )
        ),
      estimateFeeRate: (blocks) =>
        this.run('estimateFeeRate', true, async (native, handle) => {
          const estimate = await native.estimateFeeRate(
            handle,
            param(blocks, 'blocks', 1, 0xffff)
          );
          if (
            !Number.isFinite(estimate) ||
            estimate <= 0 ||
            estimate > Number.MAX_SAFE_INTEGER
          ) {
            throw new WalletBackendError(
              'INVALID_NATIVE_RESPONSE',
              'Invalid fee estimation',
              undefined,
              'RGB_L1'
            );
          }
          // Estimation is a recommendation. Explicit send inputs are never rounded.
          return { feeRate: Math.ceil(estimate) };
        }),
    });

  private receive(
    operation: 'blindReceive' | 'witnessReceive' | 'onchainReceive',
    witness: boolean,
    params: ReceiveParams
  ) {
    return this.checked(
      operation,
      // An out-of-band invoice has no endpoint and needs no connection.
      (params as { outOfBand?: unknown } | null)?.outOfBand !== true,
      params,
      {
        prepare: (params) => ({
          // An absolute expiry wins over durationSeconds, which is then ignored.
          expiresAt:
            params.expirationTimestamp === undefined
              ? null
              : receiveExpiration(params.expirationTimestamp),
          duration:
            params.expirationTimestamp === undefined
              ? param(
                  params.durationSeconds ?? 86400,
                  'durationSeconds',
                  1,
                  0xffffffff
                )
              : 0,
          assignmentKind: resolveReceiveAssignment(
            params.assignmentKind,
            params.amount
          ),
          amount:
            params.amount === undefined
              ? null
              : rgbAmount(params.amount, 'amount', true),
          minConfirmations: param(
            params.minConfirmations ?? 0,
            'minConfirmations',
            0,
            255
          ),
          ...receiveOptions(params, witness),
        }),
      },
      async (native, handle, params, v) => {
        const result = await native.receive(
          handle,
          witness,
          params.assetId ?? null,
          v.amount,
          // A duration starts when the invoice is made, not when it was asked for.
          u64(
            v.expiresAt ?? Math.floor(Date.now() / 1000) + v.duration,
            'expirationTimestamp'
          ),
          v.outOfBand
            ? []
            : (v.transportEndpoints ?? [this.online!.proxyEndpoint]),
          v.minConfirmations,
          v.assignmentKind,
          v.receiveAmountPolicy,
          v.encryption,
          v.quota,
          v.address
        );
        return map.receive(result);
      }
    );
  }

  readonly rgb: OnchainWalletBackend<RgbLibRnUnlockParams>['rgb'] =
    this.guarded({
      listAssets: (options) =>
        this.withOptions(
          'listAssets',
          false,
          options,
          async (native, handle, options) =>
            map.assets(
              await native.listAssets(
                handle,
                validateAssetSchemas(options?.filterAssetSchemas)
              )
            )
        ),
      getAssetMetadata: (assetId) =>
        this.run('getAssetMetadata', false, async (native, handle) =>
          map.assetMetadata(await native.getAssetMetadata(handle, assetId))
        ),
      exportContract: (assetId) => {
        if (typeof assetId !== 'string' || assetId.length === 0)
          throw new ValidationError(
            'assetId must be a non-empty string',
            'assetId'
          );
        return this.run('exportContract', false, async (native, handle) => {
          const result = await native.exportContract(handle, assetId);
          if (!Array.isArray(result?.media))
            throw new WalletBackendError(
              'INVALID_NATIVE_RESPONSE',
              'Invalid native contract export',
              'exportContract',
              'RGB_L1'
            );
          return {
            contract: decodeNativeBase64(result.contract, 'contract'),
            media: result.media.map((m) => decodeNativeBase64(m, 'media')),
          };
        });
      },
      importContract: (contract, options) => {
        const v = importContractInput(contract, options);
        return this.run('importContract', false, (native, handle) =>
          native.importContract(handle, v.contract, v.media)
        );
      },
      issueAssetCfa: (params) =>
        this.input(
          'issueAssetCfa',
          false,
          params,
          async (native, handle, params) => {
            const { amounts } = issuanceAmounts(params.amounts);
            return map.cfa(
              await native.issueAssetCfa(
                handle,
                params.name,
                params.details ?? null,
                param(params.precision, 'precision', 0, 18),
                amounts,
                params.filePath
                  ? localFilePath(params.filePath, 'filePath')
                  : null
              )
            );
          }
        ),
      issueAssetUda: (params) =>
        this.input(
          'issueAssetUda',
          false,
          params,
          async (native, handle, params) =>
            map.uda(
              await native.issueAssetUda(
                handle,
                params.ticker,
                params.name,
                params.details ?? null,
                param(params.precision, 'precision', 0, 18),
                params.mediaFilePath
                  ? localFilePath(params.mediaFilePath, 'mediaFilePath')
                  : null,
                (params.attachmentsFilePaths ?? []).map((path) =>
                  localFilePath(path, 'attachmentsFilePaths')
                )
              )
            )
        ),
      getAssetBalance: (assetId) =>
        this.run('getAssetBalance', false, async (native, handle) =>
          map.balance(await native.getAssetBalance(handle, assetId))
        ),
      issueAssetNia: (params) =>
        this.input(
          'issueAssetNia',
          false,
          params,
          async (native, handle, params) => {
            const { amounts } = issuanceAmounts(params.amounts);
            return map.nia(
              await native.issueAssetNia(
                handle,
                params.ticker,
                params.name,
                param(params.precision, 'precision', 0, 18),
                amounts
              )
            );
          }
        ),
      issueAssetIfa: (params) =>
        this.checked(
          'issueAssetIfa',
          false,
          params,
          {
            reckless: true,
            prepare: (p) => ({
              linkRight: flag(p.linkRight, 'linkRight'),
              linkedFromContract: nullableString(
                p.linkedFromContract,
                'linkedFromContract'
              ),
              skipContractChecks: flag(
                p.skipContractChecks,
                'skipContractChecks'
              ),
            }),
          },
          async (native, handle, params, link) => {
            const { amounts, inflationAmounts } = issuanceAmounts(
              params.amounts,
              params.inflationAmounts
            );
            return map.ifa(
              await native.issueAssetIfa(
                handle,
                // Optional since rgb-lib 0.3.0-beta.9; rgb-lib checks a given one.
                nullableString(params.ticker, 'ticker'),
                params.name,
                param(params.precision, 'precision', 0, 18),
                amounts,
                inflationAmounts,
                params.rejectListUrl,
                link.linkRight,
                link.linkedFromContract,
                link.skipContractChecks
              )
            );
          }
        ),
      inflate: (params) =>
        this.checked(
          'inflate',
          true,
          params,
          {
            signs: true,
            reckless: true,
            prepare: inflateInput,
          },
          async (native, handle, params, v) =>
            map.operation(
              await native.inflate(
                handle,
                params.assetId,
                v.amounts,
                v.feeRate,
                v.minConfirmations
              )
            )
        ),
      blindReceive: (params) => this.receive('blindReceive', false, params),
      witnessReceive: (params) => this.receive('witnessReceive', true, params),
      onchainReceive: (params) =>
        this.receive('onchainReceive', params.witness ?? true, params),
      decodeRGBInvoice: ({ invoice }) =>
        this.run('decodeRGBInvoice', false, async (native, handle) =>
          map.invoice(await native.decodeInvoice(handle, invoice), invoice)
        ),
      onchainSend: (params) =>
        this.singleSend(
          'onchainSend',
          params,
          true,
          async (native, handle, params, v) =>
            map.operation(
              await native.send(
                handle,
                params.invoice,
                params.assetId ?? null,
                v.amount,
                v.witnessAmount,
                v.blinding,
                v.donation,
                v.feeRate,
                v.minConfirmations,
                // The bridge still takes the flag; only false reaches it (see prepare).
                false,
                this.online!.proxyEndpoint
              )
            )
        ),
      onchainSendBatch: (params) =>
        this.sendBatch('onchainSendBatch', params, true, async (native, h, v) =>
          map.operation(
            await native.sendBatch(
              h,
              ...batchArgs(v, this.online!.proxyEndpoint)
            )
          )
        ),
      failTransfers: (params) =>
        this.checked(
          'failTransfers',
          true,
          params,
          {
            prepare: (params) =>
              params.batchTransferIdx === undefined
                ? null
                : param(
                    params.batchTransferIdx,
                    'batchTransferIdx',
                    1,
                    0x7fffffff
                  ),
          },
          (native, handle, params, batchTransferIdx) =>
            native.failTransfers(
              handle,
              batchTransferIdx,
              params.noAssetOnly ?? false,
              skipSyncOf(params.skipSync)
            )
        ),
    });

  readonly history: OnchainWalletBackend<RgbLibRnUnlockParams>['history'] =
    this.guarded({
      listTransactions: (options) =>
        this.withOptions(
          'listTransactions',
          syncs,
          options,
          async (native, handle, options) =>
            (
              await native.listTransactions(
                handle,
                skipSyncOf(options?.skipSync)
              )
            ).map(map.transaction)
        ),
      listTransactionsByTxid: (txid, options) => {
        // An object is the contract form; anything else the old positional flag.
        const skip = skipSyncOf(
          typeof options === 'object' && options !== null
            ? snapshot(options).skipSync
            : options
        );
        return this.run(
          'listTransactionsByTxid',
          !skip,
          async (native, handle) =>
            (await native.listTransactions(handle, skip))
              .filter((t) => t.txid === txid)
              .map(map.transaction)
        );
      },
      listTransfers: (assetId) => this.listTransfers('listTransfers', assetId),
      listTransfersByTxid: (txid) =>
        this.run('listTransfersByTxid', false, async (native, handle) =>
          (await native.listTransfers(handle, null, txid)).map(map.transfer)
        ),
      listOnchainTransfers: (assetId) =>
        this.listTransfers('listOnchainTransfers', assetId),
      syncWallet: () =>
        this.run('syncWallet', true, (native, handle) => native.sync(handle)),
      refresh: (options) => {
        let input = REFRESH_ALL;
        return this.withOptions(
          'refresh',
          // Always online; the options are checked here, before any connect.
          (owned) => {
            skipSyncOf(owned?.skipSync);
            input = refreshInput(owned);
            return true;
          },
          options,
          (native, handle, owned) =>
            refreshed(native, handle, skipSyncOf(owned?.skipSync), input)
        );
      },
      refreshWallet: () =>
        this.run('refreshWallet', true, (native, handle) =>
          refreshed(native, handle, false)
        ).then(() => undefined),
      refreshTransfers: (skipSync) => {
        const skip = skipSyncOf(skipSync);
        return this.run('refreshTransfers', true, (native, handle) =>
          refreshed(native, handle, skip)
        );
      },
    });

  // Shared by a method and its alias; each normalizes under its own name, once.
  private listTransfers(operation: string, assetId?: string) {
    return this.run(operation, false, async (native, handle) =>
      (await native.listTransfers(handle, assetId ?? null, null)).map(
        map.transfer
      )
    );
  }

  /**
   * rgb-lib's backup() clears its backup-required flag, which does not tell a
   * file backup from a VSS upload: changes the VSS server has not got yet are
   * recorded as a due upload (a new revision) first. Inside the wallet queue.
   */
  private async markVssDue(
    native: Spec,
    handle: string,
    operation: string
  ): Promise<void> {
    const { required, state, stored } = await this.readBackupState(
      native,
      handle,
      operation
    );
    // A wallet that never used VSS, with VSS off, gets no state file.
    if (!required || (this.vssConfig.kind === 'off' && !stored)) return;
    await native.setVssState(
      handle,
      serializeVssState({
        ...state,
        pending: true,
        revision: state.revision + 1,
      })
    );
  }

  /** One backup to a file; each public name reports its own operation. */
  private backupToFile(
    operation: string,
    params: unknown,
    read: (owned: Record<string, unknown>) => unknown
  ) {
    return this.input(
      operation,
      false,
      params as Record<string, unknown>,
      async (native, handle, owned) => {
        const path = read(owned);
        if (
          typeof path !== 'string' ||
          !path.startsWith('/') ||
          typeof owned.password !== 'string' ||
          !owned.password
        ) {
          throw new WalletBackendError(
            'INVALID_CONFIG',
            'Backup requires an absolute path and a nonempty password',
            undefined,
            'RGB_L1'
          );
        }
        await this.markVssDue(native, handle, operation);
        await native.backup(handle, path, owned.password);
        return { message: 'Backup created successfully', backupPath: path };
      }
    );
  }

  readonly backup: OnchainWalletBackend<RgbLibRnUnlockParams>['backup'] =
    this.guarded({
      exportBackupToFile: (params) =>
        this.backupToFile('exportBackupToFile', params, (p) => p.filePath),
      createBackup: (params) =>
        this.backupToFile('createBackup', params, (p) => p.backupPath),
      exportBackup: (params) =>
        this.input(
          'exportBackup',
          false,
          params as unknown as Record<string, unknown>,
          async (native, handle, owned) => {
            if (typeof owned.password !== 'string' || !owned.password) {
              throw new WalletBackendError(
                'INVALID_CONFIG',
                'Backup requires a nonempty password',
                undefined,
                'RGB_L1'
              );
            }
            await this.markVssDue(native, handle, 'exportBackup');
            return decodeNativeBase64(
              await native.exportBackup(handle, owned.password),
              'backup'
            );
          }
        ),
    });

  // ── VSS ──────────────────────────────────────────────────────────────────

  /** A VSS operation: admitted, tracked, one at a time, VSS errors mapped. */
  private vssOperation<T>(operation: string, work: () => Promise<T>) {
    try {
      this.assertAccepting();
    } catch (error) {
      return Promise.reject(toPublicError(error, operation));
    }
    return this.publicly(
      operation,
      this.track(
        this.vssQueue.run(async () => {
          try {
            return await work();
          } catch (error) {
            throw vssError(error, operation);
          }
        })
      )
    );
  }

  private vssSetting(operation: string): Exclude<VssSetting, { kind: 'off' }> {
    if (this.vssConfig.kind === 'off')
      throw new WalletBackendError(
        'INVALID_CONFIG',
        `VSS backup is off (${this.vssConfig.reason}); pass vssUrl or vss to turn it on`,
        operation,
        'RGB_L1'
      );
    return this.vssConfig;
  }

  /** Read for this call only; never kept. Watch-only wallets have none. */
  private async vssMnemonic(operation: string): Promise<string> {
    if (!this.keys.readMnemonic) throw this.watchOnlyError(operation);
    return readRgbLibMnemonic(this.keys.readMnemonic, operation);
  }

  /** Inside the wallet queue: init() set it. */
  private openFingerprint(operation: string): string {
    if (!this.fingerprint)
      throw new WalletBackendError(
        'WALLET_NOT_INITIALIZED',
        'Call init() before this operation',
        operation,
        'RGB_L1'
      );
    // It names the VSS store and the wallet directory a restore replaces.
    if (!/^[0-9a-fA-F]{8}$/.test(this.fingerprint))
      throw new WalletBackendError(
        'INVALID_NATIVE_RESPONSE',
        'Invalid native master fingerprint',
        operation,
        'RGB_L1'
      );
    return this.fingerprint;
  }

  /**
   * The secrets of the backups this wallet makes (`current`), and those of
   * the backups made up to 1.0.0-beta.45 (`legacy`), which a restore and the
   * first upload still look for. The derived identity comes from the seed of
   * the mnemonic; an explicit `vss` option sets the signing key, and its
   * archive password stays the one derived from the mnemonic text (as up to
   * 1.0.0-beta.45), so such a backup does not restore from the seed alone.
   * `mnemonic` is undefined only for `getVssBackupInfo()` with an explicit
   * key, which needs no password.
   */
  private vssSecrets(
    setting: Exclude<VssSetting, { kind: 'off' }>,
    mnemonic: string | undefined
  ): { current: VssSecrets; legacy?: VssSecrets } {
    if (setting.kind === 'explicit')
      return {
        current: {
          signingKey: signingKeyBytes(setting.config.signingKey),
          password:
            mnemonic === undefined
              ? ''
              : deriveLegacyVssBackupPassword(mnemonic),
        },
      };
    return {
      current: vssSecretsFromMnemonic(mnemonic!),
      legacy: legacyVssSecrets(mnemonic!),
    };
  }

  private vssClient(
    setting: Exclude<VssSetting, { kind: 'off' }>,
    fingerprint: string,
    signingKey: Uint8Array
  ): VssBackupClient {
    const explicit = setting.kind === 'explicit' ? setting.config : undefined;
    return new VssBackupClient({
      serverUrl:
        explicit?.serverUrl ?? (setting as { serverUrl: string }).serverUrl,
      // The server keeps data apart by signing key: the store id is the same
      // for the seed key and the legacy one.
      storeId:
        explicit?.storeId ??
        rnVssStoreId(
          fingerprint,
          this.params.network,
          this.params.witnessVersion ?? 'taproot'
        ),
      signingKey,
      fingerprint,
      network: this.params.network,
    });
  }

  /** The clients of the current and the legacy identity. */
  private vssClients(
    setting: Exclude<VssSetting, { kind: 'off' }>,
    fingerprint: string,
    secrets: { current: VssSecrets; legacy?: VssSecrets }
  ): { current: VssBackupClient; legacy?: VssBackupClient } {
    return {
      current: this.vssClient(setting, fingerprint, secrets.current.signingKey),
      legacy:
        secrets.legacy &&
        this.vssClient(setting, fingerprint, secrets.legacy.signingKey),
    };
  }

  /** Inside the wallet queue. `stored`: the wallet has a VSS state file. */
  private async readBackupState(
    native: Spec,
    handle: string,
    operation: string
  ): Promise<{ required: boolean; state: VssState; stored: boolean }> {
    const info = await native.backupInfo(handle);
    if (
      info === null ||
      typeof info !== 'object' ||
      typeof info.required !== 'boolean' ||
      (info.vssState !== null && typeof info.vssState !== 'string')
    )
      throw new WalletBackendError(
        'INVALID_NATIVE_RESPONSE',
        'Invalid native backupInfo',
        operation,
        'RGB_L1'
      );
    return {
      required: info.required,
      state: parseVssState(info.vssState),
      stored: info.vssState !== null,
    };
  }

  /** restoreFromVss() replaces the state of a wallet that has not connected. */
  private assertNotConnected(operation: string): void {
    if (this.online || this.connecting)
      throw new WalletBackendError(
        'WALLET_INVALID_STATE',
        `${operation} runs only after init() and before the wallet connects`,
        operation,
        'RGB_L1'
      );
  }

  /**
   * Holds the first upload under the seed key while the server has a legacy
   * backup this wallet has not uploaded or restored: that upload would make
   * restores take the new backup and hide the old one. A legacy backup this
   * wallet knows (it made the last one, or restored it) does not hold it.
   */
  private async checkLegacyBackup(
    legacy: VssBackupClient,
    state: VssState
  ): Promise<void> {
    const stored = await legacy.read();
    if (!stored) return;
    const entry = state.targets[legacy.target];
    if (stored.version === entry?.version) return;
    if (stored.id !== undefined && entry?.attempts.includes(stored.id)) return;
    throw new VssFailure(
      'conflict',
      'The VSS server has a backup made with the earlier mnemonic-derived key that this wallet has not restored; restore it with restoreFromVss() first'
    );
  }

  private backupToVss(options?: unknown): Promise<number> {
    const operation = 'backupToVss';
    let replaceVersion: number | undefined;
    try {
      const owned: unknown = options === undefined ? {} : snapshot(options);
      if (owned === null || typeof owned !== 'object')
        throw new WalletBackendError(
          'INVALID_PARAMS',
          'backupToVss options must be an object',
          operation,
          'RGB_L1'
        );
      const value = (owned as { replaceVersion?: unknown }).replaceVersion;
      if (
        value !== undefined &&
        (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
      )
        throw new WalletBackendError(
          'INVALID_PARAMS',
          'replaceVersion must be a positive integer: serverVersion from getVssBackupInfo()',
          operation,
          'RGB_L1'
        );
      replaceVersion = value;
    } catch (error) {
      return Promise.reject(toArgumentError(error, operation));
    }
    return this.vssOperation(operation, async () => {
      const setting = this.vssSetting(operation);
      const secrets = this.vssSecrets(
        setting,
        await this.vssMnemonic(operation)
      );
      // Native work in the wallet queue; the network calls after it, outside.
      // rgb-lib's backup() marks the wallet as backed up, so the due upload
      // is recorded on disk first (a new revision): an upload that fails, or
      // that the app is killed in, still reads as a backup due after a
      // restart.
      const started = await this.execute(
        operation,
        false,
        async (native, handle) => {
          const fingerprint = this.openFingerprint(operation);
          const { state } = await this.readBackupState(
            native,
            handle,
            operation
          );
          const due: VssState = {
            ...state,
            pending: true,
            revision: state.revision + 1,
          };
          await native.setVssState(handle, serializeVssState(due));
          return {
            archive: decodeNativeBase64(
              await native.exportBackup(handle, secrets.current.password),
              'backup'
            ),
            fingerprint,
            handle,
            state: due,
          };
        }
      );
      // Only in the session the archive came from: after a reopen, the
      // directory may hold another state of the wallet. A change marked
      // while the upload runs (a file backup's mark) keeps the backup due.
      const save = (next: VssState, done: boolean) =>
        this.execute(operation, false, async (native, handle) => {
          if (handle !== started.handle)
            throw new WalletBackendError(
              'WALLET_INVALID_STATE',
              'The wallet was reopened during the backup; try again',
              operation,
              'RGB_L1'
            );
          const { state: current } = await this.readBackupState(
            native,
            handle,
            operation
          );
          await native.setVssState(
            handle,
            serializeVssState({
              ...next,
              revision: current.revision,
              pending:
                next.pending || current.revision !== started.state.revision,
              lastError: done ? null : current.lastError,
            })
          );
        });
      const clients = this.vssClients(setting, started.fingerprint, secrets);
      let state = started.state;
      let uploaded: { version: number; state: VssState };
      try {
        if (replaceVersion !== undefined) {
          // The user's decision: this wallet's state replaces that server
          // version, which it lost track of.
          state = {
            ...state,
            targets: {
              ...state.targets,
              [clients.current.target]: {
                version: replaceVersion,
                attempts: [],
              },
            },
          };
        } else if (
          clients.legacy &&
          state.targets[clients.current.target]?.version === undefined
        ) {
          await this.checkLegacyBackup(clients.legacy, state);
        }
        uploaded = await uploadBackup(
          clients.current,
          started.archive,
          state,
          (next) => save(next, false)
        );
      } catch (error) {
        // Kept in the state, across restarts, until an upload succeeds.
        const message = error instanceof Error ? error.message : String(error);
        await this.execute(operation, false, async (native, handle) => {
          if (handle !== started.handle) return;
          const { state: current } = await this.readBackupState(
            native,
            handle,
            operation
          );
          await native.setVssState(
            handle,
            serializeVssState({ ...current, lastError: message })
          );
        }).catch(() => undefined);
        throw error;
      }
      // The upload is done. If this is not saved (the wallet closed
      // meanwhile), a backup reads as due, and the next upload recognizes
      // this one as its own.
      await save(uploaded.state, true).catch(() => undefined);
      return uploaded.version;
    });
  }

  private restoreFromVss(options?: { overwrite?: boolean }): Promise<void> {
    const operation = 'restoreFromVss';
    let overwrite: boolean;
    try {
      const owned: unknown = options === undefined ? {} : snapshot(options);
      if (owned === null || typeof owned !== 'object')
        throw new WalletBackendError(
          'INVALID_PARAMS',
          'restoreFromVss options must be an object',
          operation,
          'RGB_L1'
        );
      const value = (owned as { overwrite?: unknown }).overwrite;
      if (value !== undefined && typeof value !== 'boolean')
        throw new WalletBackendError(
          'INVALID_PARAMS',
          'overwrite must be a boolean',
          operation,
          'RGB_L1'
        );
      overwrite = value === true;
    } catch (error) {
      return Promise.reject(toArgumentError(error, operation));
    }
    const refuseLocalData = () =>
      new WalletBackendError(
        'WALLET_INVALID_STATE',
        'This wallet already has local data; pass { overwrite: true } to replace it with the backup',
        operation,
        'RGB_L1'
      );
    return this.vssOperation(operation, async () => {
      const setting = this.vssSetting(operation);
      const secrets = this.vssSecrets(
        setting,
        await this.vssMnemonic(operation)
      );
      this.assertNotConnected(operation);
      // Checked before the download, and again before the state is replaced.
      const { fingerprint, hasData } = await this.execute(
        operation,
        false,
        async (native, handle) => ({
          fingerprint: this.openFingerprint(operation),
          hasData: overwrite ? false : await hasLocalData(native, handle),
        })
      );
      if (hasData) throw refuseLocalData();
      const clients = this.vssClients(setting, fingerprint, secrets);
      // The seed-key backup first; without one, a legacy backup.
      let client = clients.current;
      let password = secrets.current.password;
      let downloaded: { archive: Uint8Array; version: number };
      try {
        downloaded = await client.download();
      } catch (error) {
        if (
          !clients.legacy ||
          !secrets.legacy ||
          !(error instanceof VssFailure) ||
          error.kind !== 'notFound'
        )
          throw error;
        client = clients.legacy;
        password = secrets.legacy.password;
        downloaded = await client.download();
      }
      const { archive, version } = downloaded;
      const backup = encodeBase64(archive);
      await this.queue.run(async () => {
        if (this.sessionFailed) throw this.failedSessionError(operation);
        const native = this.native;
        const handle = this.handle;
        if (!native || !handle || this.fingerprint !== fingerprint)
          throw new WalletBackendError(
            'WALLET_NOT_INITIALIZED',
            'Call init() before this operation',
            operation,
            'RGB_L1'
          );
        this.assertNotConnected(operation);
        // A wallet with data is kept aside by native, not deleted; the empty
        // one init() made on a new device is not worth keeping.
        const keepReplaced = await hasLocalData(native, handle);
        if (!overwrite && keepReplaced) throw refuseLocalData();
        // Native restores into the wallet directory: the session must be closed.
        await closeHandle(native, handle);
        this.handle = undefined;
        this.native = undefined;
        this.runtime = undefined;
        this.identity = undefined;
        this.fingerprint = undefined;
        this.addressReuse = undefined;
        let restoreError: unknown;
        try {
          // With `keepReplaced`, native keeps the replaced wallet as
          // `<fp>.vss-replaced-<time>` once the restored one opens.
          await native.restoreBackupBytes(
            backup,
            password,
            this.params.storageDirPath,
            fingerprint,
            // Installed with the wallet: it is the server copy at `version`.
            serializeVssState(restoredVssState(client.target, version)),
            keepReplaced
          );
        } catch (error) {
          // Native put the previous wallet back, or does so when it opens.
          restoreError = error;
        }
        let rolledBack: Error | undefined;
        try {
          rolledBack = await this.openSession();
        } catch (openError) {
          throw new WalletBackendError(
            'WALLET_INVALID_STATE',
            restoreError === undefined
              ? 'The wallet was restored but did not reopen; call reinit()'
              : 'The restore failed and the wallet did not reopen; call reinit()',
            operation,
            'RGB_L1',
            asCause(openError)
          );
        }
        if (restoreError !== undefined) throw restoreError;
        if (rolledBack) {
          // The backup's wallet was created with other reuse settings than
          // the ones this engine was given: say which (core U3).
          const mismatch = findWalletSettingMismatch(rolledBack);
          if (mismatch)
            throw new WalletSettingMismatch(
              mismatch.setting,
              mismatch.expected,
              mismatch.provided,
              `The backup's wallet was created with ${mismatch.setting} ${mismatch.expected}, and ${mismatch.provided} was passed; the previous wallet was kept. Omit ${mismatch.setting} to restore it with the backup's value`,
              operation,
              'RGB_L1',
              rolledBack
            );
          throw new WalletBackendError(
            'INVALID_BACKUP',
            'The restored wallet does not open; the previous wallet was kept',
            operation,
            'RGB_L1',
            rolledBack
          );
        }
      });
    });
  }

  private getVssBackupInfo(
    options?: unknown
  ): Promise<RgbLibRnVssBackupInfo | RgbLibRnOfflineVssBackupInfo> {
    const operation = 'getVssBackupInfo';
    let offline: boolean;
    try {
      const owned: unknown = options === undefined ? {} : snapshot(options);
      if (owned === null || typeof owned !== 'object')
        throw new WalletBackendError(
          'INVALID_PARAMS',
          'getVssBackupInfo options must be an object',
          operation,
          'RGB_L1'
        );
      const value = (owned as { offline?: unknown }).offline;
      if (value !== undefined && typeof value !== 'boolean')
        throw new WalletBackendError(
          'INVALID_PARAMS',
          'offline must be a boolean',
          operation,
          'RGB_L1'
        );
      offline = value === true;
    } catch (error) {
      return Promise.reject(toArgumentError(error, operation));
    }
    return this.vssOperation(operation, async () => {
      const setting = this.vssSetting(operation);
      const secrets = this.vssSecrets(
        setting,
        setting.kind === 'explicit'
          ? undefined
          : await this.vssMnemonic(operation)
      );
      const { info, fingerprint } = await this.execute(
        operation,
        false,
        async (native, handle) => ({
          info: await this.readBackupState(native, handle, operation),
          fingerprint: this.openFingerprint(operation),
        })
      );
      const clients = this.vssClients(setting, fingerprint, secrets);
      const { state } = info;
      const knownVersion =
        state.targets[clients.current.target]?.version ?? null;
      // Due if no upload is known, one is pending (also one a file backup
      // took over), or the wallet changed since its last backup.
      const local = {
        knownVersion,
        backupRequired: info.required || state.pending || knownVersion === null,
        lastBackupError: state.lastError,
      };
      if (offline) return { backupExists: null, serverVersion: null, ...local };
      const serverVersion = (await clients.current.version()) ?? null;
      if (serverVersion === null && clients.legacy) {
        const legacyVersion = await clients.legacy.version();
        if (legacyVersion !== undefined)
          return {
            backupExists: true,
            serverVersion: legacyVersion,
            knownVersion: state.targets[clients.legacy.target]?.version ?? null,
            // No backup under the seed key yet.
            backupRequired: true,
            lastBackupError: state.lastError,
            legacyBackup: true,
          };
      }
      return {
        backupExists: serverVersion !== null,
        serverVersion,
        ...local,
        // Also due if the server holds no copy, or not the one this wallet
        // uploaded or restored.
        backupRequired: local.backupRequired || serverVersion !== knownVersion,
        legacyBackup: false,
      };
    });
  }

  readonly vss: OnchainWalletBackend<RgbLibRnUnlockParams>['vss'] =
    this.guarded({
      backupToVss: (options?: RgbLibRnVssBackupOptions) =>
        this.backupToVss(options),
      restoreFromVss: (options?: { overwrite?: boolean }) =>
        this.restoreFromVss(options),
      getVssBackupInfo: ((options?: { offline?: boolean }) =>
        this.getVssBackupInfo(options)) as WalletVss['getVssBackupInfo'],
    });

  readonly maintenance: OnchainWalletBackend<RgbLibRnUnlockParams>['maintenance'] =
    this.guarded({
      // rgb-lib's drainTo: every UTXO, so every asset is destroyed.
      drainTo: (params) => {
        drainConsent(params);
        return this.checked(
          'drainTo',
          true,
          params,
          { signs: true, prepare: drainInput },
          (native, handle, _params, v) =>
            native.drainTo(handle, v.address, v.feeRate)
        );
      },
      deleteTransfers: (params = {}) =>
        this.input('deleteTransfers', false, params, (native, handle, params) =>
          native.deleteTransfers(
            handle,
            params.batchTransferIdx === undefined
              ? null
              : param(
                  params.batchTransferIdx,
                  'batchTransferIdx',
                  0,
                  0x7fffffff
                ),
            flag(params.noAssetOnly, 'noAssetOnly')
          )
        ),
    });

  /**
   * A send: the input is checked, then the recipients in the queue with no
   * connection (`checkRecipients`; core: before any network call), then the
   * send itself connects and runs.
   */
  private checkedSend<P, V, T>(
    operation: string,
    params: P,
    signs: boolean,
    prepare: (owned: P) => V,
    recipients: (
      owned: P,
      v: V
    ) => [SendRecipient[], Omit<SendContext, 'operation' | 'network'>],
    send: (native: Spec, handle: string, owned: P, v: V) => Promise<T>
  ): Promise<T> {
    return this.checked(
      operation,
      false,
      params,
      { signs, prepare },
      async (native, handle, owned, v) => {
        const [items, ctx] = recipients(owned, v);
        await checkRecipients(native, handle, items, {
          ...ctx,
          operation,
          network: toNativeNetwork(this.params.network),
        });
        return { owned, v };
      }
    ).then(({ owned, v }) =>
      this.run(operation, true, (native, handle) =>
        send(native, handle, owned, v)
      )
    );
  }

  private singleSend<T>(
    operation: 'onchainSend' | 'onchainSendBegin',
    params: OnchainSendRequestModel,
    signs: boolean,
    send: (
      native: Spec,
      handle: string,
      owned: OnchainSendRequestModel,
      v: ReturnType<typeof sendInput>
    ) => Promise<T>
  ): Promise<T> {
    return this.checkedSend(
      operation,
      params,
      signs,
      (p) => sendInput(operation, p),
      (p, v) => [
        [
          {
            invoice: p.invoice,
            assetId: p.assetId ?? '',
            amount: v.amount ?? '',
          },
        ],
        {
          batch: false,
          outOfBand: v.outOfBand,
          donation: v.donation,
          expirationTimestamp: null,
        },
      ],
      send
    );
  }

  private sendBatch<T>(
    operation: 'onchainSendBatch' | 'onchainSendBatchBegin',
    params: OnchainSendBatchRequestModel,
    signs: boolean,
    send: (native: Spec, handle: string, v: BatchInput) => Promise<T>
  ): Promise<T> {
    return this.checkedSend(
      operation,
      params,
      signs,
      (p) => batchInput(operation, p),
      (_p, v) => [
        v.items,
        {
          batch: true,
          outOfBand: false,
          donation: v.donation,
          expirationTimestamp: v.expirationTimestamp,
        },
      ],
      (native, handle, _p, v) => send(native, handle, v)
    );
  }

  private burnInput(operation: string, params: BurnParams): void {
    validateBurnParams(params);
    if (this.runtime && !this.runtime.burn)
      throw new WalletBackendError(
        'UNSUPPORTED_CAPABILITY',
        'This native build does not support burn',
        operation,
        'RGB_L1'
      );
  }

  /** The runtime is known only after init(); checked again in the queue. */
  private assertBurnRuntime(): void {
    if (!this.runtime?.burn)
      throw new WalletBackendError(
        'UNSUPPORTED_CAPABILITY',
        'This native build does not support burn',
        undefined,
        'RGB_L1'
      );
  }

  /**
   * Prepare, approve and submit as separate steps. Begin and end do not sign,
   * so a watch-only wallet can run them around an external signer.
   */
  readonly beginEnd: RgbLibRnBeginEndFlows = this.guarded({
    createUtxosBegin: (params) =>
      this.checked(
        'createUtxosBegin',
        true,
        params,
        { prepare: createUtxosInput },
        (native, handle, params, v) =>
          native.createUtxosBegin(
            handle,
            params.upTo ?? true,
            v.num,
            v.size,
            v.feeRate,
            skipSyncOf((params as { skipSync?: boolean }).skipSync)
          )
      ),
    createUtxosEnd: (params) =>
      this.checked(
        'createUtxosEnd',
        true,
        params,
        { prepare: (params) => endInput('createUtxosEnd', params) },
        (native, handle, _params, v) =>
          native.createUtxosEnd(handle, v.signedPsbt)
      ),
    sendBtcBegin: (params) =>
      this.checked(
        'sendBtcBegin',
        true,
        params,
        { prepare: sendBtcInput },
        (native, handle, params, v) =>
          native.sendBtcBegin(
            handle,
            params.address,
            v.amount,
            v.feeRate,
            skipSyncOf(params.skipSync)
          )
      ),
    sendBtcEnd: (params) =>
      this.checked(
        'sendBtcEnd',
        true,
        params,
        { prepare: (params) => endInput('sendBtcEnd', params) },
        (native, handle, _params, v) => native.sendBtcEnd(handle, v.signedPsbt)
      ),
    listPendingVanillaTxs: () =>
      this.run('listPendingVanillaTxs', false, async (native, handle) =>
        (await native.listPendingVanillaTxs(handle)).map(map.pendingVanillaTx)
      ),
    abortPendingVanillaTx: (txid) => {
      if (typeof txid !== 'string' || !/^[0-9a-fA-F]{64}$/.test(txid))
        throw new ValidationError('txid must be 64 hex characters', 'txid');
      return this.run(
        'abortPendingVanillaTx',
        false,
        async (native, handle) => {
          await native.abortPendingVanillaTx(handle, txid.toLowerCase());
        }
      );
    },
    onchainSendBegin: (params) =>
      this.singleSend(
        'onchainSendBegin',
        params,
        false,
        async (native, handle, params, v) =>
          map.sendBegin(
            await native.sendBegin(
              handle,
              params.invoice,
              params.assetId ?? null,
              v.amount,
              v.witnessAmount,
              v.blinding,
              v.donation,
              v.feeRate,
              v.minConfirmations,
              this.online!.proxyEndpoint
            )
          )
      ),
    onchainSendBatchBegin: (params) =>
      this.sendBatch(
        'onchainSendBatchBegin',
        params,
        false,
        async (native, h, v) =>
          map.sendBegin(
            await native.sendBatchBegin(
              h,
              ...batchArgs(v, this.online!.proxyEndpoint)
            )
          )
      ),
    // Ends onchainSendBegin and onchainSendBatchBegin: rgb-lib has one sendEnd.
    onchainSendEnd: (params) =>
      this.checked(
        'onchainSendEnd',
        true,
        params,
        { prepare: (params) => endInput('onchainSendEnd', params) },
        async (native, handle, _params, v) => {
          try {
            return await endOnce(native, handle, v, 'Send', (signed) =>
              native.sendEnd(handle, signed)
            );
          } catch (error) {
            if (!isSendCancelled(error)) throw error;
            throw await releaseCancelledSend(native, handle, v.txid, error);
          }
        }
      ),
    inflateBegin: (params) =>
      this.checked(
        'inflateBegin',
        true,
        params,
        { reckless: true, prepare: inflateInput },
        (native, handle, params, v) =>
          native.inflateBegin(
            handle,
            params.assetId,
            v.amounts,
            v.feeRate,
            v.minConfirmations
          )
      ),
    inflateEnd: (params) =>
      this.checked(
        'inflateEnd',
        true,
        params,
        { reckless: true, prepare: (params) => endInput('inflateEnd', params) },
        (native, handle, _params, v) =>
          endOnce(native, handle, v, 'Inflation', (signed) =>
            native.inflateEnd(handle, signed)
          )
      ),
    burnBegin: (params) =>
      this.checked(
        'burnBegin',
        true,
        params,
        {
          reckless: true,
          prepare: (params) => this.burnInput('burnBegin', params),
        },
        async (native, handle, params) => {
          this.assertBurnRuntime();
          const begun = map.burnBegin(
            await native.burnBegin(
              handle,
              params.assetId,
              rgbAmount(params.amount, 'amount', true),
              params.burnRecipient ?? null,
              feeRate(params.feeRate),
              params.minConfirmations
            )
          );
          return { ...begun, ...summarizePsbt(begun.psbt) };
        }
      ),
    burnEnd: (params) =>
      this.checked(
        'burnEnd',
        true,
        params,
        { reckless: true, prepare: (params) => endInput('burnEnd', params) },
        (native, handle, _params, v) =>
          endOnce(native, handle, v, 'Burn', (signed) =>
            native.burnEnd(handle, signed)
          )
      ),
    /**
     * rgb-lib's drainToBegin: the unsigned PSBT that spends every UTXO; its
     * inputs stay reserved until drainToEnd or abortPendingVanillaTx.
     */
    drainToBegin: (params) => {
      drainConsent(params);
      return this.checked(
        'drainToBegin',
        true,
        params,
        { prepare: drainInput },
        (native, handle, _params, v) =>
          native.drainToBegin(handle, v.address, v.feeRate)
      );
    },
    drainToEnd: (params) =>
      this.checked(
        'drainToEnd',
        true,
        params,
        { prepare: (params) => endInput('drainToEnd', params) },
        (native, handle, _params, v) => native.drainToEnd(handle, v.signedPsbt)
      ),
  });

  readonly psbt: IPsbtSigning = this.guarded({
    signPsbt: (psbt, mnemonic) => {
      if (mnemonic !== undefined)
        throw new ValidationError(
          'signPsbt signs with the keys of this wallet and takes no mnemonic',
          'mnemonic'
        );
      if (this.watchOnly) throw this.watchOnlyError('signPsbt');
      summarizePsbt(psbt);
      return this.run('signPsbt', false, (native, handle) =>
        native.signPsbt(handle, psbt)
      );
    },
    estimateFee: (psbt) => {
      const { fee, vbytes, feeRate: rate } = summarizePsbt(psbt);
      const estimate: EstimateFeeResult = { fee, vbytes, feeRate: rate };
      return Promise.resolve(estimate);
    },
  });

  /** rgb-lib 0.3.0-beta.8 operations with no shared-contract equivalent, as in rgb-sdk-web. */
  readonly rgbLib: OnchainWalletBackend<RgbLibRnUnlockParams>['rgbLib'] =
    this.guarded({
      provideOutOfBandAck: (recipientId) => {
        if (typeof recipientId !== 'string' || recipientId.length === 0)
          throw new ValidationError(
            'recipientId must be a non-empty string',
            'recipientId'
          );
        return this.run('provideOutOfBandAck', true, async (native, handle) => {
          const result = await native.provideOutOfBandAck(handle, recipientId);
          // The iOS bridge resolves a native null as undefined.
          return result === null || result === undefined
            ? undefined
            : map.operation(result);
        });
      },
      provideOutOfBandConsignment: (consignment, options) => {
        if (
          options !== undefined &&
          (options === null || typeof options !== 'object')
        )
          throw new ValidationError('options must be an object', 'options');
        const v = {
          consignment: bytesInput(consignment, 'consignment'),
          media: mediaInput(options?.media),
        };
        return this.run(
          'provideOutOfBandConsignment',
          true,
          async (native, handle) =>
            refreshResult(
              await native.provideOutOfBandConsignment(
                handle,
                v.consignment,
                v.media
              )
            )
        );
      },
      issueAssetBfa: (params) =>
        this.checked(
          'issueAssetBfa',
          false,
          params,
          {
            reckless: true,
            prepare: (p) => ({
              precision: param(p.precision, 'precision', 0, 18),
              mintRights: param(p.mintRights, 'mintRights', 1, 255),
              chainId: u64(p.chainId, 'chainId', true),
              rejectListAddress: nullableString(
                p.rejectListAddress,
                'rejectListAddress'
              ),
              linkRight: flag(p.linkRight, 'linkRight'),
              linkedFromContract: nullableString(
                p.linkedFromContract,
                'linkedFromContract'
              ),
              skipContractChecks: flag(
                p.skipContractChecks,
                'skipContractChecks'
              ),
            }),
          },
          async (native, handle, p, v) =>
            map.bfa(
              await native.issueAssetBfa(
                handle,
                // Optional since rgb-lib 0.3.0-beta.9; rgb-lib checks a given one.
                nullableString(p.ticker, 'ticker'),
                p.name,
                v.precision,
                v.mintRights,
                v.chainId,
                p.contractAddress,
                v.rejectListAddress,
                v.linkRight,
                v.linkedFromContract,
                v.skipContractChecks
              )
            )
        ),
      inspectPsbt: (psbt) => {
        if (typeof psbt !== 'string' || psbt.length === 0)
          throw new ValidationError('psbt must be a base64 string', 'psbt');
        return this.run('inspectPsbt', false, async (native, handle) =>
          map.psbtInspection(await native.inspectPsbt(handle, psbt))
        );
      },
      getDescriptors: () =>
        this.run('getDescriptors', false, async (native, handle) => {
          const d = await native.getDescriptors(handle);
          if (typeof d?.colored !== 'string' || typeof d?.vanilla !== 'string')
            throw new WalletBackendError(
              'INVALID_NATIVE_RESPONSE',
              'Invalid native descriptors',
              'getDescriptors',
              'RGB_L1'
            );
          return { colored: d.colored, vanilla: d.vanilla };
        }),
      link: (params) =>
        this.checked(
          'link',
          true,
          params,
          { signs: true, reckless: true, prepare: linkInput },
          async (native, handle, _params, v) =>
            map.operation(
              await native.link(
                handle,
                v.assetId,
                v.linkedToContract,
                v.feeRate,
                v.minConfirmations,
                v.skipContractChecks
              )
            )
        ),
      linkBegin: (params) =>
        this.checked(
          'linkBegin',
          true,
          params,
          { reckless: true, prepare: linkInput },
          async (native, handle, _params, v) => {
            const begun = await native.linkBegin(
              handle,
              v.assetId,
              v.linkedToContract,
              v.feeRate,
              v.minConfirmations,
              v.skipContractChecks
            );
            // rgb-lib names the batch whenever it is not a dry run.
            const { psbt, batchTransferIdx } = map.linkBegin(begun);
            return {
              psbt,
              txid: (await native.inspectPsbt(handle, psbt)).txid,
              batchTransferIdx,
            };
          }
        ),
      linkEnd: (params) =>
        this.checked(
          'linkEnd',
          true,
          params,
          {
            reckless: true,
            prepare: (params) => endInput('linkEnd', params),
          },
          async (native, handle, _params, v) =>
            map.operation(await native.linkEnd(handle, v.signedPsbt))
        ),
    });

  readonly bfa: OnchainWalletBackend<RgbLibRnUnlockParams>['bfa'] =
    this.guarded({
      getBfaCapabilities: async () => {
        // Mainnet without allowRecklessSchemas has no BFA schema at all.
        const open =
          !this.disposed && !this.stopRequested && !this.recklessRefused;
        return {
          // Burning signs a transaction: a watch-only wallet cannot do it.
          burn: open && !this.watchOnly && (this.runtime?.burn ?? false),
          consignment: open && (this.runtime?.consignment ?? false),
          bfa: open && (this.runtime?.bfa ?? false),
        };
      },
      burn: (params) =>
        this.checked(
          'burn',
          true,
          params,
          {
            signs: true,
            reckless: true,
            prepare: (params) => this.burnInput('burn', params),
          },
          async (native, handle, params) => {
            this.assertBurnRuntime();
            return map.operation(
              await native.burn(
                handle,
                params.assetId,
                rgbAmount(params.amount, 'amount', true),
                params.burnRecipient ?? null,
                feeRate(params.feeRate),
                params.minConfirmations
              )
            );
          }
        ),
      getConsignment: (assetId, txid) =>
        this.reckless('getConsignment', false, (native, handle) => {
          validateConsignmentLookup(assetId, txid);
          return native.getConsignment(handle, assetId, txid);
        }),
      getConsignmentPath: (assetId, txid) =>
        this.reckless('getConsignmentPath', false, (native, handle) => {
          validateConsignmentLookup(assetId, txid);
          return native.getConsignmentPath(handle, assetId, txid);
        }),
      getReceivedMint: (recipientId, options) => {
        const refreshIncoming = options?.refreshIncoming === true;
        return this.reckless(
          'getReceivedMint',
          refreshIncoming,
          async (native, handle) => {
            if (
              typeof recipientId !== 'string' ||
              recipientId.length === 0 ||
              recipientId.length > 1024
            ) {
              throw new ValidationError(
                'recipientId must be a non-empty string',
                'recipientId'
              );
            }
            return map.receivedMint(
              await native.getReceivedMint(handle, recipientId, refreshIncoming)
            );
          }
        );
      },
    });
}
