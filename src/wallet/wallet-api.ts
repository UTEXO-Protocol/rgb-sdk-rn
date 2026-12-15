import type {
  AssetCFA,
  AssetUDA,
  AssignmentType,
  BtcBalance,
  EstimateFeeResult,
  IBeginEndFlows,
  IPendingVanillaTxs,
  IBitcoinWallet,
  IRgbAssets,
  IOnchainTransfers,
  IWalletLifecycle,
  InvoiceData,
  Network,
  TransferKind,
  Unspent,
  VssBackupInfo,
  WalletBackupResponse,
  WalletCapabilities,
} from '@utexo/rgb-sdk-core';
import type {
  AssetMetadata,
  AssetSchemaName,
  BfaCapabilities,
  BurnParams,
  ReceivedMint,
  ReceivedMintOptions,
  BurnResult,
  IssueAssetCfaParams,
  IssueAssetUdaParams,
  ListAssets,
  OnchainReceiveParams,
  ReadOptions,
  ReceiveParams,
  Transfer,
} from './types';
import type { RefreshTransfersResult } from './refresh-types';
import type { IndexerUrlInfo } from '@utexo/rgb-sdk-core';

/** Public wallet mode, using the same vocabulary as WebRGB. */
export type WalletProtocol = 'RGB_L1' | 'RGB_LN';
export interface WalletIdentity {
  id: string;
  protocol: WalletProtocol;
  network: Network;
}
/** Additions in RGB 0.11.2 without changing the legacy RLN/core declarations. */
export interface WalletAssignment {
  type: AssignmentType | 'MintRight' | 'LinkRight';
  amount?: number;
  amountBaseUnits?: string;
}
export type WalletTransfer = Omit<
  Transfer,
  'kind' | 'assignments' | 'requestedAssignment' | 'changeUtxo'
> & {
  kind: TransferKind | 'Mint' | 'Link';
  assignments: WalletAssignment[];
  requestedAssignment?: WalletAssignment;
  /** Every change output of the transfer; empty when it has none. */
  changeUtxos: NonNullable<Transfer['changeUtxo']>[];
  /** @deprecated A transfer can have several change outputs; use `changeUtxos`. This is its first element. */
  changeUtxo?: Transfer['changeUtxo'];
};
export type WalletUnspent = Omit<Unspent, 'rgbAllocations'> & {
  rgbAllocations: {
    assetId?: string;
    assignment: WalletAssignment;
    settled: boolean;
  }[];
};
export type WalletInvoiceData = Omit<
  InvoiceData,
  'assignment' | 'assetSchema'
> & {
  assignment: WalletAssignment;
  assetSchema?: InvoiceData['assetSchema'] | 'Bfa';
  publicKey?: string;
  encryption?: 'Required' | 'Optional' | 'Unsupported';
  unknownQueryParams?: Readonly<Record<string, string>>;
};

export interface WalletHistory {
  listTransfers(assetId?: string): Promise<WalletTransfer[]>;
  listTransfersByTxid(txid: string): Promise<WalletTransfer[]>;
  listOnchainTransfers(assetId?: string): Promise<WalletTransfer[]>;
  listTransactions(
    options?: ReadOptions
  ): ReturnType<IRgbAssets['listTransactions']>;
  /** A boolean second argument is the old `skipSync` form; still accepted. */
  listTransactionsByTxid(
    txid: string,
    options?: ReadOptions | boolean
  ): ReturnType<IRgbAssets['listTransactions']>;
  refresh(options?: ReadOptions): Promise<RefreshTransfersResult>;
  refreshWallet(): Promise<void>;
  refreshTransfers(skipSync?: boolean): Promise<RefreshTransfersResult>;
  syncWallet(): Promise<void>;
}
export interface WalletBackup {
  /** Writes the encrypted backup archive to an absolute `filePath`. */
  exportBackupToFile(params: {
    filePath: string;
    password: string;
  }): Promise<WalletBackupResponse>;
  /** The encrypted backup archive as bytes; the app stores them where it wants. */
  exportBackup(params: { password: string }): Promise<Uint8Array>;
  /** @deprecated Use `exportBackupToFile({ filePath, password })`. */
  createBackup(params: {
    backupPath: string;
    password: string;
  }): Promise<WalletBackupResponse>;
}
/**
 * `getVssBackupInfo()` of this engine: core's `VssBackupInfo` with every
 * field present, and what this wallet knows.
 */
export interface RgbLibRnVssBackupInfo extends VssBackupInfo {
  /** Version of the server copy; null when there is none. */
  serverVersion: number | null;
  /**
   * The server version this wallet last uploaded or restored; null if it
   * knows none. An upload conflicts unless it equals `serverVersion`.
   */
  knownVersion: number | null;
  /**
   * True when the backup is due: the wallet changed since its last upload
   * (a file backup does not count), an upload failed or is unfinished, the
   * server has no copy, or holds one this wallet did not upload or restore.
   */
  backupRequired: boolean;
  /** Error of the last failed upload, kept across restarts; null after a success. */
  lastBackupError: string | null;
  /**
   * The server has no backup under the seed-derived key, only one made up to
   * 1.0.0-beta.45 with the key derived from the mnemonic text. `serverVersion`
   * and `knownVersion` are then that backup's. `restoreFromVss()` restores
   * it; `backupToVss()` makes the first seed-key backup only if this wallet
   * uploaded or restored that version (`knownVersion === serverVersion`).
   */
  legacyBackup: boolean;
}
/** `getVssBackupInfo({ offline: true })`: the local part only, no server call. */
export interface RgbLibRnOfflineVssBackupInfo {
  backupExists: null;
  serverVersion: null;
  knownVersion: number | null;
  /** As `RgbLibRnVssBackupInfo.backupRequired`, without the server checks. */
  backupRequired: boolean;
  lastBackupError: string | null;
}
export interface RgbLibRnVssBackupOptions {
  /**
   * The server version to replace: `serverVersion` from `getVssBackupInfo()`.
   * Only after a `VSS_VERSION_CONFLICT`, as the user's decision that this
   * wallet's state is the one to keep; never as an automatic retry. The
   * upload still conflicts if the server holds another version.
   */
  replaceVersion?: number;
}
/** Backup to a VSS server (core's VssBackupApi, VssRestoreApi, VssBackupInfoApi). */
export interface WalletVss {
  /** Uploads the wallet state now; returns the new server version. */
  backupToVss(options?: RgbLibRnVssBackupOptions): Promise<number>;
  /**
   * Replaces the local wallet state with the server copy. Only after
   * `init()` and before the wallet connects; on a wallet with local data
   * only with `overwrite: true`.
   */
  restoreFromVss(options?: { overwrite?: boolean }): Promise<void>;
  /** What the server holds for this wallet, and whether an upload is due. */
  getVssBackupInfo(): Promise<RgbLibRnVssBackupInfo>;
  getVssBackupInfo(options: {
    offline: true;
  }): Promise<RgbLibRnOfflineVssBackupInfo>;
  getVssBackupInfo(options?: {
    offline?: boolean;
  }): Promise<RgbLibRnVssBackupInfo | RgbLibRnOfflineVssBackupInfo>;
}
export interface WalletBfa {
  getBfaCapabilities(): Promise<BfaCapabilities>;
  burn(params: BurnParams): Promise<BurnResult>;
  getConsignment(assetId: string, txid: string): Promise<string>;
  getConsignmentPath(assetId: string, txid: string): Promise<string>;
  getReceivedMint(
    recipientId: string,
    options?: ReceivedMintOptions
  ): Promise<ReceivedMint | undefined>;
}
/** What `burnBegin` shows before approval, and what recovery needs. */
export interface BurnBeginResult extends EstimateFeeResult {
  /** The unsigned PSBT (base64) to show and sign. */
  psbt: string;
  txid: string;
  /** For `failTransfers` if the burn is not approved. */
  batchTransferIdx: number;
}
/**
 * Prepare, approve and submit as separate steps. Store the signed PSBT before
 * calling an end step: after an interruption, call it again with the same
 * PSBT and it resolves with the result if the operation was already
 * submitted. To abandon a begun RGB operation, call
 * `failTransfers({ batchTransferIdx })`. To abandon `sendBtcBegin` or
 * `createUtxosBegin`, call `abortPendingVanillaTx(txid)` (see core's
 * `IPendingVanillaTxs` for when it is safe).
 */
export interface RgbLibRnBeginEndFlows
  extends IBeginEndFlows, IPendingVanillaTxs {
  /** Prepares a burn and reserves its inputs; nothing is signed or sent. */
  burnBegin(params: BurnParams): Promise<BurnBeginResult>;
  /** Broadcasts a burn signed after `burnBegin`. */
  burnEnd(params: { signedPsbt: string }): Promise<BurnResult>;
}
export interface WalletBitcoin extends Omit<
  IBitcoinWallet,
  'getBtcBalance' | 'listUnspents' | 'createUtxos'
> {
  getBtcBalance(options?: ReadOptions): Promise<BtcBalance>;
  listUnspents(options?: ReadOptions): Promise<WalletUnspent[]>;
  createUtxos(
    params: Parameters<IBitcoinWallet['createUtxos']>[0] & ReadOptions
  ): Promise<number>;
  rotateVanillaAddress(): Promise<string>;
  /** Detects the indexer protocol behind `url`. */
  checkIndexerUrl(url: string): Promise<IndexerUrlInfo>;
}
/** rgb-lib operations RLN has no equivalent for. Not part of the shared contract. */
export interface WalletMaintenance {
  /** Sends the whole vanilla BTC balance to `address`; returns the txid. */
  drainTo(params: { address: string; feeRate?: number }): Promise<string>;
  /** Removes failed transfers from the local database. */
  deleteTransfers(params?: {
    batchTransferIdx?: number;
    noAssetOnly?: boolean;
  }): Promise<boolean>;
}
export interface WalletRgb
  extends
    Omit<
      IRgbAssets,
      | 'listAssets'
      | 'listTransfers'
      | 'listTransactions'
      | 'decodeRGBInvoice'
      | 'blindReceive'
      | 'witnessReceive'
    >,
    Pick<IOnchainTransfers, 'onchainSend'> {
  listAssets(options?: {
    filterAssetSchemas?: AssetSchemaName[];
  }): Promise<ListAssets>;
  getAssetMetadata(assetId: string): Promise<AssetMetadata>;
  issueAssetCfa(params: IssueAssetCfaParams): Promise<AssetCFA>;
  issueAssetUda(params: IssueAssetUdaParams): Promise<AssetUDA>;
  blindReceive(params: ReceiveParams): ReturnType<IRgbAssets['blindReceive']>;
  witnessReceive(
    params: ReceiveParams
  ): ReturnType<IRgbAssets['witnessReceive']>;
  onchainReceive(
    params: OnchainReceiveParams
  ): ReturnType<IOnchainTransfers['onchainReceive']>;
  decodeRGBInvoice(params: { invoice: string }): Promise<WalletInvoiceData>;
}
export interface WalletNetwork {
  getNetwork(): Network;
  getNetworkInfo(): Promise<{ network: string; blockHeight?: number }>;
  getWalletIdentity(): Promise<WalletIdentity>;
}
export interface WalletLifecycle<T> extends IWalletLifecycle<T> {
  /** Without params: the constructor's connection settings, then the network defaults. */
  goOnline(params?: T): Promise<void>;
  /** The shared contract's name for `goOnline`; same call. */
  unlock(params?: T): Promise<void>;
  initialize(): Promise<void>;
  reinit(params?: T): Promise<void>;
  shutdown(): Promise<void>;
  destroy(): Promise<void>;
}
export interface OnchainWalletApi<TUnlockParams>
  extends
    WalletBitcoin,
    WalletRgb,
    WalletHistory,
    WalletBackup,
    WalletBfa,
    WalletNetwork,
    WalletLifecycle<TUnlockParams> {
  readonly protocol: WalletProtocol;
  readonly capabilities: WalletCapabilities;
}

/** Backend ports are composed once; facades do not branch on backend per operation. */
export interface OnchainWalletBackend<T> {
  lifecycle: Omit<WalletLifecycle<T>, 'initialize' | 'dispose'>;
  bitcoin: WalletBitcoin;
  rgb: WalletRgb;
  history: WalletHistory;
  backup: WalletBackup;
  vss: WalletVss;
  bfa: WalletBfa;
  network: WalletNetwork;
  maintenance: WalletMaintenance;
}
