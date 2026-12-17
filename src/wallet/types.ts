import type {
  Assignment as CoreAssignment,
  Balance,
  InvoiceRequest,
  ListAssets as CoreListAssets,
  OnchainReceiveRequestModel,
  Transfer as CoreTransfer,
} from '@utexo/rgb-sdk-core';
export interface BurnParams {
  assetId: string;
  /** Exact decimal base units. */
  amount: string;
  /** 32-byte commitment encoded as 64 hex characters, without 0x. */
  burnRecipient?: string;
  /** Positive integer sat/vB. */
  feeRate: number;
  minConfirmations: number;
}
export interface BurnResult {
  txid: string;
  batchTransferIdx: number;
  /** Exact native entropy when supplied by the backend. */
  entropy?: string;
}
export interface BfaCapabilities {
  burn: boolean;
  consignment: boolean;
  bfa: boolean;
}
/** BFA collection until the shared SDK model includes this schema. */
export interface AssetBfa {
  assetId: string;
  ticker: string;
  name: string;
  details?: string;
  precision: number;
  /** Supply known to circulate, as read from the bridge contract. */
  knownCirculatingSupply: number;
  timestamp: number;
  addedAt: number;
  balance: Balance & { offchainOutbound?: number; offchainInbound?: number };
  media?: { filePath: string; digest: string; mime: string };
  rejectListUrl?: string;
}
export type ListAssets = CoreListAssets & { bfa: AssetBfa[] };

/** Exact native amount; the legacy number is absent outside the safe range. */
export type TransferAssignment = CoreAssignment & { amountBaseUnits?: string };
export interface TransferAmount {
  /** Decimal base units, safe to serialize over JSON/WalletConnect. */
  amountBaseUnits?: string;
  /** Present only when the exact amount fits Number.MAX_SAFE_INTEGER. */
  amount?: number;
}
/** Core-compatible history with requested allocations and an exact amount. */
export type Transfer = CoreTransfer &
  TransferAmount & {
    requestedAssignment?: TransferAssignment;
    assignments: TransferAssignment[];
  };

/** Asset schema names as both native engines report them. */
export type AssetSchemaName = 'Nia' | 'Cfa' | 'Uda' | 'Ifa' | 'Bfa';

/**
 * Assignment an RGB invoice requests. `Fungible` and `InflationRight` need
 * `amount`; the others take none. RGB_LN does not support `MintRight`.
 * Omitted: `Fungible` when `amount` is set, otherwise `Any`.
 */
export type ReceiveAssignmentKind =
  | 'Fungible'
  | 'NonFungible'
  | 'InflationRight'
  | 'MintRight'
  | 'Any';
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
   * `quota` above 1 or an `address`.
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
export type ReceiveParams = InvoiceRequest &
  RgbLibRnReceiveOptions & {
    assignmentKind?: ReceiveAssignmentKind;
  };
export type OnchainReceiveParams = OnchainReceiveRequestModel &
  RgbLibRnReceiveOptions & {
    assignmentKind?: ReceiveAssignmentKind;
  };

/** Read options shared by balance, unspent and transaction listings. */
export interface ReadOptions {
  /** Use the local wallet state without syncing first. Default `false`. */
  skipSync?: boolean;
}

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
