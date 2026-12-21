import { AssetSchema } from '@utexo/rgb-sdk-core';
import type {
  AssetNIA,
  AssetIfa,
  AssetCFA,
  AssetUDA,
  Transaction,
  TransferStatus,
  TransactionType,
  BitcoinNetwork,
  PendingVanillaTx,
  ReceivedMint,
} from '@utexo/rgb-sdk-core';
import type {
  NativeAsset,
  NativeAssetMetadata,
  NativeReceivedMint,
  NativeAssignment,
  NativeBalance,
  NativeInvoice,
  NativeBurnBegin,
  NativeOperation,
  NativeSendBegin,
  NativePendingVanillaTx,
  NativePsbtInspection,
  NativeReceive,
  NativeTransaction,
  NativeTransfer,
  NativeUnspent,
} from '../../native/NativeRgbLib';
import type { AssetBfa, AssetMetadata, ListAssets } from '../types';
import type { RgbLibRnPsbtInspection } from '../wallet-api';
import type {
  WalletAssignment,
  WalletInvoiceData,
  WalletTransfer,
  WalletUnspent,
} from '../wallet-api';
import { WalletBackendError } from '../wallet-errors';
import { nativeU64, safeAmount, safeNumber, u64 } from './amounts';

export function known<T extends string>(
  value: string,
  values: readonly T[],
  field: string
): T {
  if (!values.includes(value as T)) {
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      `Unknown native ${field}`,
      undefined,
      'RGB_L1'
    );
  }
  return value as T;
}
/** An RGB balance: exact base units. */
export function balance(value: NativeBalance) {
  return {
    settled: nativeU64(value.settled, 'settled'),
    future: nativeU64(value.future, 'future'),
    spendable: nativeU64(value.spendable, 'spendable'),
  };
}
/** A BTC balance of one keychain: sats, which fit a safe number. */
export function satBalance(value: NativeBalance) {
  return {
    settled: safeAmount(value.settled, 'settled'),
    future: safeAmount(value.future, 'future'),
    spendable: safeAmount(value.spendable, 'spendable'),
  };
}
export function assignment(value: NativeAssignment): WalletAssignment {
  const type = known(
    value.type,
    [
      'Fungible',
      'NonFungible',
      'InflationRight',
      'MintRight',
      'LinkRight',
      'Any',
    ] as const,
    'assignment'
  );
  if (type === 'Fungible' || type === 'InflationRight') {
    if (value.amount === null)
      throw new WalletBackendError(
        'INVALID_NATIVE_RESPONSE',
        'Missing assignment amount',
        undefined,
        'RGB_L1'
      );
    return { type, amount: nativeU64(value.amount, 'assignment') };
  }
  if (value.amount !== null)
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      'Unexpected assignment amount',
      undefined,
      'RGB_L1'
    );
  return { type };
}
export function transferStatus(value: string): TransferStatus {
  return known(
    value,
    [
      'Initiated',
      'WaitingCounterparty',
      'WaitingSafeHeight',
      'WaitingBroadcast',
      'WaitingConfirmations',
      'Settled',
      'Failed',
    ] as const,
    'transfer status'
  );
}
/**
 * The amount of one transfer. For an outgoing one it is only what was
 * requested: its assignments are change, or all the amounts of an inflation,
 * and rows of one batch share them. For an incoming one or an issuance it is
 * what the wallet got, or the invoice amount while nothing has arrived.
 */
function transferAmount(
  kind: WalletTransfer['kind'],
  requested: WalletAssignment | undefined,
  assignments: WalletAssignment[]
): bigint | undefined {
  const incoming =
    kind === 'Issuance' || kind === 'ReceiveBlind' || kind === 'ReceiveWitness';
  const got = incoming ? assignments.filter((a) => a.type === 'Fungible') : [];
  if (got.length) return got.reduce((sum, a) => sum + a.amount!, 0n);
  return requested?.type === 'Fungible' ? requested.amount : undefined;
}
export function transfer(value: NativeTransfer): WalletTransfer {
  const assignments = value.assignments.map(assignment);
  const requestedAssignment = value.requestedAssignment
    ? assignment(value.requestedAssignment)
    : undefined;
  const kind = known(
    value.kind,
    [
      'Issuance',
      'ReceiveBlind',
      'ReceiveWitness',
      'Send',
      'Inflation',
      'Burn',
      'Mint',
      'Link',
    ] as const,
    'transfer kind'
  );
  const total = transferAmount(kind, requestedAssignment, assignments);
  return {
    idx: value.idx,
    batchTransferIdx: value.batchTransferIdx,
    createdAt: safeNumber(value.createdAt, 'createdAt'),
    updatedAt: safeNumber(value.updatedAt, 'updatedAt'),
    status: transferStatus(value.status),
    kind,
    requestedAssignment,
    assignments,
    ...(total !== undefined && { amount: total }),
    txid: value.txid ?? undefined,
    recipientId: value.recipientId ?? undefined,
    receiveUtxo: value.receiveUtxo ?? undefined,
    changeUtxos: value.changeUtxos,
    changeUtxo: value.changeUtxos[0],
    expiration:
      value.expiration === null
        ? undefined
        : safeAmount(value.expiration, 'expiration'),
    transportEndpoints: value.transportEndpoints,
    invoiceString: value.invoiceString ?? undefined,
    consignmentPath: value.consignmentPath ?? undefined,
  };
}
export function transaction(value: NativeTransaction): Transaction {
  return {
    txid: value.txid,
    transactionType: known<TransactionType>(
      value.transactionType,
      ['RgbSend', 'Drain', 'CreateUtxos', 'SendBtc', 'Incoming'],
      'transaction type'
    ),
    received: safeAmount(value.received, 'received'),
    sent: safeAmount(value.sent, 'sent'),
    fee: safeAmount(value.fee, 'fee'),
    confirmationTime: value.confirmationTime
      ? {
          height: value.confirmationTime.height,
          timestamp: safeAmount(
            value.confirmationTime.timestamp,
            'confirmation timestamp'
          ),
        }
      : undefined,
  };
}
export function unspent(value: NativeUnspent): WalletUnspent {
  return {
    utxo: {
      ...value.utxo,
      btcAmount: safeAmount(value.utxo.btcAmount, 'btcAmount'),
    },
    pendingBlinded: value.pendingBlinded,
    rgbAllocations: value.rgbAllocations.map((a) => ({
      assetId: a.assetId ?? undefined,
      assignment: assignment(a.assignment),
      settled: a.settled,
    })),
  };
}
function baseAsset(value: NativeAsset) {
  return {
    assetId: value.assetId,
    name: value.name,
    details: value.details ?? undefined,
    precision: value.precision,
    timestamp: safeNumber(value.timestamp, 'timestamp'),
    addedAt: safeNumber(value.addedAt, 'addedAt'),
    balance: balance(value.balance),
    media: value.media ?? undefined,
  };
}
function required<T>(value: T | null, name: string): T {
  if (value === null)
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      `Missing ${name}`,
      undefined,
      'RGB_L1'
    );
  return value;
}
export function nia(value: NativeAsset): AssetNIA {
  known(value.schema, ['Nia'], 'asset schema');
  return {
    ...baseAsset(value),
    ticker: required(value.ticker, 'ticker'),
    issuedSupply: nativeU64(
      required(value.issuedSupply, 'issuedSupply'),
      'issuedSupply'
    ),
  };
}
export function ifa(value: NativeAsset): AssetIfa {
  known(value.schema, ['Ifa'], 'asset schema');
  return {
    ...baseAsset(value),
    // IFA and BFA may have no ticker (rgb-lib 0.3.0-beta.9): null, as in core.
    ticker: value.ticker ?? null,
    initialSupply: nativeU64(
      required(value.initialSupply, 'initialSupply'),
      'initialSupply'
    ),
    maxSupply: nativeU64(required(value.maxSupply, 'maxSupply'), 'maxSupply'),
    knownCirculatingSupply: nativeU64(
      required(value.knownCirculatingSupply, 'knownCirculatingSupply'),
      'knownCirculatingSupply'
    ),
    rejectListUrl: value.rejectListUrl ?? undefined,
  };
}
export function cfa(value: NativeAsset): AssetCFA {
  known(value.schema, ['Cfa'], 'asset schema');
  return {
    ...baseAsset(value),
    issuedSupply: nativeU64(
      required(value.issuedSupply, 'issuedSupply'),
      'issuedSupply'
    ),
  };
}
export function uda(value: NativeAsset): AssetUDA {
  known(value.schema, ['Uda'], 'asset schema');
  return {
    ...baseAsset(value),
    ticker: required(value.ticker, 'ticker'),
    token: value.token
      ? {
          ...value.token,
          ticker: value.token.ticker ?? undefined,
          name: value.token.name ?? undefined,
          details: value.token.details ?? undefined,
          media: value.token.media ?? undefined,
        }
      : undefined,
  };
}
export function receivedMint(
  // The iOS bridge resolves a native null as undefined.
  value: NativeReceivedMint | null | undefined
): ReceivedMint | undefined {
  if (value === null || value === undefined) return undefined;
  return {
    assetId: value.assetId,
    opid: value.opid,
    lockId: value.lockId,
    amount: nativeU64(value.amount, 'amount'),
    beforeBlock: u64(value.beforeBlock, 'beforeBlock'),
    evmChainId: u64(value.evmChainId, 'evmChainId'),
    bridgeContract: value.bridgeContract,
  };
}
export function assetMetadata(value: NativeAssetMetadata): AssetMetadata {
  return {
    assetSchema: known(
      value.assetSchema,
      ['Nia', 'Ifa', 'Cfa', 'Uda', 'Bfa'] as const,
      'asset schema'
    ),
    name: value.name,
    precision: value.precision,
    // Always present: null for CFA and for an IFA/BFA issued without a ticker
    // (rgb-lib 0.3.0-beta.9). The iOS bridge may drop the null field.
    ticker: value.ticker ?? null,
    details: value.details ?? undefined,
    timestamp: safeNumber(value.timestamp, 'timestamp'),
    initialSupply: nativeU64(value.initialSupply, 'initialSupply'),
    maxSupply: nativeU64(value.maxSupply, 'maxSupply'),
    knownCirculatingSupply: nativeU64(
      value.knownCirculatingSupply,
      'knownCirculatingSupply'
    ),
    rejectListUrl: value.rejectListUrl ?? undefined,
    linkedFromContract: value.linkedFromContract ?? undefined,
    linkedToContract: value.linkedToContract ?? undefined,
  };
}
export function assets(values: NativeAsset[]): ListAssets {
  const result: ListAssets = { nia: [], ifa: [], cfa: [], uda: [], bfa: [] };
  for (const value of values) {
    const schema = known(
      value.schema,
      ['Nia', 'Ifa', 'Cfa', 'Uda', 'Bfa'] as const,
      'asset schema'
    );
    switch (schema) {
      case 'Nia':
        result.nia.push(nia(value));
        break;
      case 'Ifa':
        result.ifa.push(ifa(value));
        break;
      case 'Cfa':
        result.cfa.push(cfa(value));
        break;
      case 'Bfa':
        result.bfa.push(bfa(value));
        break;
      case 'Uda':
        result.uda.push(uda(value));
        break;
    }
  }
  return result;
}
export function bfa(value: NativeAsset): AssetBfa {
  known(value.schema, ['Bfa'], 'asset schema');
  return {
    ...baseAsset(value),
    // IFA and BFA may have no ticker (rgb-lib 0.3.0-beta.9): null, as in core.
    ticker: value.ticker ?? null,
    ...(value.initialSupply !== null && {
      initialSupply: nativeU64(value.initialSupply, 'initialSupply'),
    }),
    knownCirculatingSupply: nativeU64(
      required(value.knownCirculatingSupply, 'knownCirculatingSupply'),
      'knownCirculatingSupply'
    ),
    rejectListUrl: value.rejectListUrl ?? undefined,
  };
}
/** A prepared link; rgb-lib names its batch whenever it is not a dry run. */
export function linkBegin(value: {
  psbt: string;
  batchTransferIdx: number | null;
}) {
  const batchTransferIdx = value?.batchTransferIdx;
  if (
    typeof value?.psbt !== 'string' ||
    typeof batchTransferIdx !== 'number' ||
    !Number.isSafeInteger(batchTransferIdx) ||
    batchTransferIdx < 0
  ) {
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      'Invalid link begin result',
      undefined,
      'RGB_L1'
    );
  }
  return { psbt: value.psbt, batchTransferIdx };
}
/** `inspectPsbt()`: amounts in sats fit a safe number. */
export function psbtInspection(
  value: NativePsbtInspection
): RgbLibRnPsbtInspection {
  return {
    txid: value.txid,
    inputs: value.inputs.map((i) => ({
      outpoint: { txid: i.outpoint.txid, vout: i.outpoint.vout },
      amountSat: safeAmount(i.amountSat, 'amountSat'),
      isMine: i.isMine,
    })),
    outputs: value.outputs.map((o) => ({
      address: o.address ?? undefined,
      scriptPubkeyHex: o.scriptPubkeyHex,
      amountSat: safeAmount(o.amountSat, 'amountSat'),
      isOpReturn: o.isOpReturn,
      isMine: o.isMine,
    })),
    totalInputSat: safeAmount(value.totalInputSat, 'totalInputSat'),
    totalOutputSat: safeAmount(value.totalOutputSat, 'totalOutputSat'),
    // null when the outputs exceed the inputs (rgb-lib 0.3.0-beta.9); the iOS
    // bridge may drop the null field.
    feeSat:
      value.feeSat === null || value.feeSat === undefined
        ? null
        : safeAmount(value.feeSat, 'feeSat'),
    signatureCount: value.signatureCount,
    sizeVbytes: safeAmount(value.sizeVbytes, 'sizeVbytes'),
  };
}
/** Both bridges name a failed transfer `RGB_LIB_<Variant>`, as for rejections. */
export function refreshFailure(value: { name: string; message: string }) {
  if (
    typeof value?.name !== 'string' ||
    !/^RGB_LIB_[A-Z][A-Za-z0-9]*$/.test(value.name) ||
    typeof value.message !== 'string'
  ) {
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      'Invalid refresh failure',
      undefined,
      'RGB_L1'
    );
  }
  return { name: value.name, message: value.message };
}
/** core `OnchainSendBeginResult`: the unsigned PSBT and the transfer it began. */
export function sendBegin(value: NativeSendBegin) {
  if (
    typeof value?.psbt !== 'string' ||
    value.psbt.length === 0 ||
    !Number.isSafeInteger(value.batchTransferIdx) ||
    value.batchTransferIdx < 1
  ) {
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      'Invalid send begin result',
      undefined,
      'RGB_L1'
    );
  }
  return { psbt: value.psbt, batchTransferIdx: value.batchTransferIdx };
}
/** Result of a broadcast operation, with rgb-lib's u64 entropy as a bigint. */
export function operation(value: NativeOperation) {
  if (
    typeof value?.txid !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value.txid) ||
    !Number.isSafeInteger(value.batchTransferIdx) ||
    value.batchTransferIdx < 0
  ) {
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      'Invalid operation result',
      undefined,
      'RGB_L1'
    );
  }
  return {
    txid: value.txid,
    batchTransferIdx: value.batchTransferIdx,
    entropy: nativeU64(value.entropy, 'entropy'),
  };
}
/** A prepared burn; rgb-lib names its batch whenever it is not a dry run. */
export function burnBegin(value: NativeBurnBegin) {
  const batchTransferIdx = value?.batchTransferIdx;
  if (
    typeof value?.psbt !== 'string' ||
    typeof batchTransferIdx !== 'number' ||
    !Number.isSafeInteger(batchTransferIdx) ||
    batchTransferIdx < 0
  ) {
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      'Invalid burn begin result',
      undefined,
      'RGB_L1'
    );
  }
  return { psbt: value.psbt, batchTransferIdx };
}
export function pendingVanillaTx(
  value: NativePendingVanillaTx
): PendingVanillaTx {
  return {
    txid: value.txid,
    type: known(
      value.type,
      ['CreateUtxos', 'Drain', 'SendBtc'],
      'pending transaction type'
    ),
  };
}
/** `address` is left out when absent (a blind receive), as in rgb-sdk-web. */
export function receive(value: NativeReceive) {
  const { address, ...rest } = value;
  return {
    ...rest,
    expirationTimestamp: safeAmount(
      value.expirationTimestamp,
      'expirationTimestamp'
    ),
    ...(address === null || address === undefined ? {} : { address }),
  };
}
export function invoice(
  value: NativeInvoice,
  encoded: string
): WalletInvoiceData {
  const schema =
    value.assetSchema === null
      ? undefined
      : known(
          value.assetSchema,
          [
            AssetSchema.Nia,
            AssetSchema.Cfa,
            AssetSchema.Ifa,
            AssetSchema.Uda,
            AssetSchema.Bfa,
          ] as const,
          'invoice schema'
        );
  // The bridge names rgb-lib's SignetCustom "utexo". The SDK's utexo runs on
  // rgb-lib's Signet, so its invoices come as "signet".
  const network = known<BitcoinNetwork>(
    value.network === 'utexo' ? 'signet_custom' : value.network,
    ['mainnet', 'testnet', 'testnet4', 'regtest', 'signet', 'signet_custom'],
    'invoice network'
  );
  return {
    invoice: encoded,
    recipientId: value.recipientId,
    assetId: value.assetId ?? undefined,
    assetSchema: schema,
    assignment: assignment(value.assignment),
    assignmentName: value.assignmentName ?? undefined,
    network,
    expirationTimestamp:
      value.expirationTimestamp === null
        ? null
        : safeAmount(value.expirationTimestamp, 'expirationTimestamp'),
    transportEndpoints: value.transportEndpoints,
    publicKey: value.publicKey ?? undefined,
    encryption: known(
      value.encryption,
      ['Required', 'Unsupported', 'Optional'] as const,
      'encryption'
    ),
    unknownQueryParams: Object.fromEntries(
      value.unknownQueryParams.map(({ key, value: item }) => [key, item])
    ),
  };
}
