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
  OnchainSendRequestModel,
  Outpoint,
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
  RgbLibRnSendOptions,
  Transfer,
  AssetBfa,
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
  /** With `outOfBand: true`, pays an invoice without transport endpoint. */
  onchainSendBegin(
    params: OnchainSendRequestModel & RgbLibRnSendOptions
  ): Promise<string>;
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
/** `exportContract()` result, as in rgb-sdk-web. */
export interface RgbLibRnExportedContract {
  contract: Uint8Array;
  media: Uint8Array[];
}
/** Options of `importContract()`. */
export interface RgbLibRnImportContractOptions {
  /** The contract's media, as `exportContract` gives them. */
  media?: Uint8Array[];
}
export interface WalletMaintenance {
  /**
   * Sends the whole vanilla BTC balance to `address`, with no change;
   * returns the txid. Colored UTXOs (and their assets) stay. To send those
   * too, use `drainWalletTo`.
   */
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
  /**
   * An asset's contract (without bundles) and its media, as bytes, for
   * {@link importContract} on another wallet (rgb-lib 0.3.0-beta.8).
   */
  exportContract(assetId: string): Promise<RgbLibRnExportedContract>;
  /**
   * Makes an asset known to this wallet from its contract (bytes or base64),
   * so it can be received without a consignment first. The contract must be
   * unknown to the wallet; media it needs and the wallet lacks go in
   * `options.media`.
   */
  importContract(
    contract: Uint8Array | string,
    options?: RgbLibRnImportContractOptions
  ): Promise<void>;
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
  /** With `outOfBand: true`, pays an invoice without transport endpoint. */
  onchainSend(
    params: OnchainSendRequestModel & RgbLibRnSendOptions
  ): ReturnType<IOnchainTransfers['onchainSend']>;
}
/** `provideOutOfBandConsignment()` options. */
export interface RgbLibRnOutOfBandConsignmentOptions {
  /**
   * The media an asset unknown to this wallet needs, as bytes; each matches
   * an attachment of the consignment by its SHA-256 digest.
   */
  media?: Uint8Array[];
}
/** `issueAssetBfa()` input: a BFA with mint rights and no units. */
export interface RgbLibRnIssueAssetBfaParams {
  ticker: string;
  name: string;
  precision: number;
  /** How many mint rights to issue, 1 to 255. */
  mintRights: number;
  /** The EVM chain ID, as a u64. */
  chainId: number | bigint | string;
  /** The bridge contract on that chain. */
  contractAddress: string;
  /** An optional reject list contract on the same chain. */
  rejectListAddress?: string | null;
  /** Issue the link right. Default false. */
  linkRight?: boolean;
  /** The contract this asset is linked from. */
  linkedFromContract?: string | null;
  /** Skip the checks on `linkedFromContract`. Default false. */
  skipContractChecks?: boolean;
}
/** `inspectPsbt()` result; amounts in sats. */
export interface RgbLibRnPsbtInspection {
  txid: string;
  inputs: { outpoint: Outpoint; amountSat: number; isMine: boolean }[];
  outputs: {
    /** Absent for a script with no address (an OP_RETURN). */
    address?: string;
    scriptPubkeyHex: string;
    amountSat: number;
    isOpReturn: boolean;
    isMine: boolean;
  }[];
  totalInputSat: number;
  totalOutputSat: number;
  feeSat: number;
  signatureCount: number;
  sizeVbytes: number;
}
export interface RgbLibRnWalletDescriptors {
  colored: string;
  vanilla: string;
}
/**
 * `drainWalletTo()`: rgb-lib's `drainTo`. Sends every UTXO of the wallet,
 * colored ones included, to `address`, which **destroys the wallet's RGB
 * assets**. `destroyAssets: true` is required to say so.
 */
export interface RgbLibRnDrainParams {
  address: string;
  /** sat/vB. Default: the SDK's fee rate. */
  feeRate?: number;
  /** Must be `true`: the colored UTXOs are spent and their assets destroyed. */
  destroyAssets: true;
}
export interface RgbLibRnDrainBeginResult {
  /** The unsigned PSBT (base64) to show and sign. */
  psbt: string;
  txid: string;
}
/** `deleteFailedTransfers()`: one failed batch, or every failed one. */
export interface RgbLibRnDeleteTransfersParams {
  batchTransferIdx?: number;
  /** Without `batchTransferIdx`: only the transfers with no asset. */
  noAssetOnly?: boolean;
}
/** `link()`: links an IFA or BFA asset that has the link right to another contract. */
export interface RgbLibRnLinkParams {
  assetId: string;
  /** The contract the asset is linked to. */
  linkedToContract: string;
  /** sat/vB. Default: the SDK's fee rate. */
  feeRate?: number;
  /** Default 1. */
  minConfirmations?: number;
  /** Skip the checks on `linkedToContract`. Default false. */
  skipContractChecks?: boolean;
}
/** What `linkBegin` shows before approval, and what recovery needs. */
export interface RgbLibRnLinkBeginResult {
  /** The unsigned PSBT (base64) to show and sign. */
  psbt: string;
  txid: string;
  /** For `failTransfers` if the link is not approved. */
  batchTransferIdx: number;
}
/** rgb-lib 0.3.0-beta.8 operations with no shared-contract equivalent, as in rgb-sdk-web. */
export interface WalletRgbLibOnly {
  /**
   * Out of band, sender side: records the receiver's ACK of a send made
   * with `outOfBand: true`. Resolves with the operation when this ACK
   * completes the batch and its TX is broadcast, else `undefined`.
   */
  provideOutOfBandAck(
    recipientId: string
  ): Promise<{ txid: string; batchTransferIdx: number } | undefined>;
  /**
   * Out of band, receiver side: takes the consignment the sender handed
   * over (bytes or base64) for an invoice made with `outOfBand: true`,
   * validates it and accepts it. The result is `refresh()`'s. Then give the
   * sender the ACK.
   */
  provideOutOfBandConsignment(
    consignment: Uint8Array | string,
    options?: RgbLibRnOutOfBandConsignmentOptions
  ): Promise<RefreshTransfersResult>;
  /**
   * Issues a BFA (Bridged Fungible Asset) with mint rights and no units;
   * mainnet needs `allowRecklessSchemas`.
   */
  issueAssetBfa(params: RgbLibRnIssueAssetBfaParams): Promise<AssetBfa>;
  /**
   * What a PSBT (base64) spends and pays, and which inputs and outputs are
   * this wallet's, without signing or changing it.
   */
  inspectPsbt(psbt: string): Promise<RgbLibRnPsbtInspection>;
  /**
   * The colored and vanilla output descriptors. **A wallet opened from a
   * mnemonic gives descriptors that hold its account private keys**: treat
   * them as the mnemonic.
   */
  getDescriptors(): Promise<RgbLibRnWalletDescriptors>;
  /**
   * rgb-lib's `drainTo`: sends every UTXO, colored ones included, to
   * `address`. **It destroys the wallet's RGB assets**, so
   * `destroyAssets: true` is required. Resolves with the txid.
   */
  drainWalletTo(params: RgbLibRnDrainParams): Promise<string>;
  /**
   * {@link drainWalletTo} in two steps: the unsigned PSBT to sign elsewhere,
   * with its inputs reserved until {@link drainWalletEnd} or
   * `abortPendingVanillaTx`.
   */
  drainWalletBegin(
    params: RgbLibRnDrainParams
  ): Promise<RgbLibRnDrainBeginResult>;
  /** Broadcasts a signed {@link drainWalletBegin} PSBT. */
  drainWalletEnd(params: { signedPsbt: string }): Promise<{ txid: string }>;
  /**
   * rgb-lib's `deleteTransfers`: deletes failed transfers, one batch or all.
   * Resolves `true` when any was deleted.
   */
  deleteFailedTransfers(
    params?: RgbLibRnDeleteTransfersParams
  ): Promise<boolean>;
  /**
   * Links an IFA or BFA asset that has the link right to another contract.
   * Mainnet needs `allowRecklessSchemas`.
   */
  link(
    params: RgbLibRnLinkParams
  ): Promise<{ txid: string; batchTransferIdx: number }>;
  /**
   * {@link link} in two steps: the unsigned PSBT to sign elsewhere; release
   * its inputs with `failTransfers` if it is not approved.
   */
  linkBegin(params: RgbLibRnLinkParams): Promise<RgbLibRnLinkBeginResult>;
  /** Broadcasts a signed {@link linkBegin} PSBT. */
  linkEnd(params: {
    signedPsbt: string;
  }): Promise<{ txid: string; batchTransferIdx: number }>;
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
  rgbLib: WalletRgbLibOnly;
}
