import type {
  Assignment,
  OnchainReceiveParams as CoreOnchainReceiveParams,
  ReceiveParams as CoreReceiveParams,
  Transfer as CoreTransfer,
  TransferAmount,
  WalletListAssets,
} from '@utexo/rgb-sdk-core';

// The engine contract's models (core v2), under the names this package has
// always exported. RGB amounts are `bigint` out and `AmountInput` in.
export type {
  AssetBfa,
  AssetSchemaName,
  BfaCapabilities,
  BurnParams,
  BurnResult,
  ReadOptions,
  ReceiveAssignmentKind,
  TransferAmount,
} from '@utexo/rgb-sdk-core';
/** `listAssets()` result: core's, with BFA assets. */
export type ListAssets = WalletListAssets;

/** An assignment of the legacy core `Transfer`; `amount` is `bigint`. */
export type TransferAssignment = Assignment;
/** Core-compatible history with requested allocations and an exact amount. */
export type Transfer = CoreTransfer &
  TransferAmount & {
    requestedAssignment?: TransferAssignment;
    assignments: TransferAssignment[];
  };

/** rgb-lib 0.3.0-beta.8 receive options, with the names rgb-sdk-web uses. */
export interface RgbLibRnReceiveOptions {
  /**
   * How many transfers the invoice takes (rgb-lib's `quota`), default 1. A
   * blind receive takes at most `maxAllocationsPerUtxo`. With more than one,
   * `getReceivedMint()` rejects once several mints pay the invoice.
   */
  quota?: number;
  /**
   * How rgb-lib checks the received amount: `Whatever` (default: any amount
   * is accepted), `Exact` or `AtLeast` the invoice amount. `Exact` and
   * `AtLeast` need an `amount`.
   */
  receiveAmountPolicy?: 'Whatever' | 'Exact' | 'AtLeast';
  /** The invoice's encryption preference; rgb-lib's default `Required`. */
  encryption?: 'Required' | 'Unsupported' | 'Optional';
  /**
   * Witness receive only: reuse the `address` of an earlier witness receive
   * on this wallet (its result's `address`). Reuse links the payments
   * on-chain.
   */
  address?: string;
  /**
   * Make an invoice with no transport endpoint: the sender pays it out of
   * band and hands over the consignment, which `provideOutOfBandConsignment`
   * takes; then give the sender the ACK so it can call
   * `provideOutOfBandAck(recipientId)`. Needs no connection. Not with a
   * `quota` above 1, an `address` or `transportEndpoints`.
   */
  outOfBand?: boolean;
}
/** rgb-lib 0.3.0-beta.8 send options, with the names rgb-sdk-web uses. */
export interface RgbLibRnSendOptions {
  /**
   * Pay an invoice that has no transport endpoint out of band. Without it
   * such an invoice is refused (`UNSUPPORTED_CAPABILITY`). The send then
   * waits (`WaitingCounterparty`) until the app hands the consignment
   * (`getConsignment(assetId, txid)`) to the receiver, gets its ACK back and
   * calls `provideOutOfBandAck(recipientId)`, which broadcasts the TX. An
   * invoice with an endpoint is `INVALID_PARAMS` with it.
   */
  outOfBand?: boolean;
}
/**
 * Receive input: core's (`InvoiceRequest` with `assignmentKind`, including
 * `expirationTimestamp` and `transportEndpoints`) and rgb-lib's options.
 */
export type ReceiveParams = CoreReceiveParams & RgbLibRnReceiveOptions;
export type OnchainReceiveParams = CoreOnchainReceiveParams &
  RgbLibRnReceiveOptions;

// Issuance and metadata models live in core with the extensions that use them.
export type {
  AssetMetadata,
  IssueAssetCfaParams,
  IssueAssetUdaParams,
  ReceivedMint,
  ReceivedMintOptions,
} from '@utexo/rgb-sdk-core';

/** `restoreBackupFromFile()` input. Both paths are absolute. */
export interface RestoreBackupFromFileParams {
  /** Archive written by RGB_L1 `exportBackupToFile()`. */
  filePath: string;
  password: string;
  /** New, empty directory; pass it as `storageDirPath` to the wallet. */
  dataDir: string;
}

/** @deprecated `restoreFromBackup()` input; use `RestoreBackupFromFileParams`. */
export interface RestoreFromBackupParams {
  /** Archive written by RGB_L1 `createBackup()`. */
  backupFilePath: string;
  password: string;
  /** New, empty directory; pass it as `storageDirPath` to the wallet. */
  dataDir: string;
}
export interface WalletRestoreResponse {
  message: string;
}
