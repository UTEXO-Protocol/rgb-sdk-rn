import type {
  OnchainWalletApi,
  OnchainWalletBackend,
  RgbLibRnBeginEndFlows,
  RgbLibRnOfflineVssBackupInfo,
  RgbLibRnVssBackupInfo,
  RgbLibRnVssBackupOptions,
  WalletBitcoin,
  WalletRgb,
  WalletHistory,
  WalletBackup,
  WalletBfa,
  WalletMaintenance,
  WalletRgbLibOnly,
} from '../wallet-api';
import {
  checkProxyUrlWith,
  fillSpvProofsWith,
  inspectConsignmentWith,
  validateConsignmentWith,
} from './consignment';
import type {
  ConsignmentData,
  ConsignmentInspection,
  ConsignmentValidationResult,
  FillSpvProofsParams,
  InspectConsignmentOptions,
  SpvProofFill,
  ValidateConsignmentParams,
} from './consignment';

import type {
  AddressRotationApi,
  AssetMetadataApi,
  BackupExportApi,
  BurnApi,
  ConsignmentApi,
  ConsignmentFileApi,
  EngineCapabilities,
  FileBackupApi,
  FileIssuanceApi,
  IndexerCheckApi,
  IPsbtSigning,
  ReceivedMintApi,
  RestartableWalletApi,
  SharedWalletApi,
  TxidLookupApi,
  VssBackupApi,
  VssBackupInfoApi,
  VssRestoreApi,
  WalletMaintenanceApi as EngineMaintenanceApi,
} from '@utexo/rgb-sdk-core';
import { RgbLibWalletBackend } from './backend';
import type { RgbLibRnUnlockParams, RgbLibRnParams } from './config';
import type { RgbLibRnKeys } from './key-provider';
import { getRgbLibBinding } from './native';

/** The RGB_L1 engine and this package's main entry point. The backend owns native sessions and serialization. */
export class RgbLibRn
  implements
    OnchainWalletApi<RgbLibRnUnlockParams>,
    WalletMaintenance,
    WalletRgbLibOnly,
    // The engine contract (core) and the extensions rgb-lib implements.
    SharedWalletApi<RgbLibRnUnlockParams>,
    RestartableWalletApi<RgbLibRnUnlockParams>,
    FileBackupApi,
    BackupExportApi,
    EngineMaintenanceApi,
    BurnApi,
    ConsignmentApi,
    ConsignmentFileApi,
    IndexerCheckApi,
    AssetMetadataApi,
    ReceivedMintApi,
    FileIssuanceApi,
    TxidLookupApi,
    AddressRotationApi,
    VssBackupApi,
    VssRestoreApi,
    VssBackupInfoApi
{
  /**
   * The engine contract this class implements. Embedded here, never read
   * from core: a newer core copy must not make this engine claim more.
   */
  readonly contractVersion = '1' as const;

  /**
   * What a consignment holds: the asset, its genesis, and the transitions of
   * the selected bundles (default: the terminal ones). Takes the bytes or the
   * base64 string `getConsignment()` returns. Needs no wallet and no network.
   * It does not validate the consignment, and it does not mean the witness
   * transactions are broadcast.
   */
  static inspectConsignment(
    consignment: ConsignmentData,
    options?: InspectConsignmentOptions
  ): Promise<ConsignmentInspection> {
    return inspectConsignmentWith(consignment, options);
  }
  /**
   * Validates a consignment as rgb-lib does, without a wallet: the RGB rules,
   * the witnesses through the indexer (default: the network's, as for the
   * wallet; regtest needs one), BFA mints through `evmRpcUrls`, and the
   * asset's reject list. Pass `txid` for a witness that may not be broadcast
   * yet. A valid consignment resolves with `valid: true`; one that is not
   * valid, not for `expectedAssetId`, or without the `txid` witness resolves
   * with `valid: false` and an `error` reason. Bad arguments and bytes that
   * are no consignment reject (`INVALID_CONFIG`, `INVALID_PARAMS`), as do
   * indexer or EVM failures (`NATIVE_ERROR`).
   */
  static validateConsignment(
    consignment: ConsignmentData,
    params: ValidateConsignmentParams
  ): Promise<ConsignmentValidationResult> {
    return validateConsignmentWith(consignment, params);
  }
  /**
   * Adds the SPV proofs the witnesses of a transfer consignment miss, from
   * the indexer, without a wallet. `consignment` holds the new bytes when a
   * proof was added.
   */
  static fillSpvProofs(
    consignment: ConsignmentData,
    params: FillSpvProofsParams
  ): Promise<SpvProofFill> {
    return fillSpvProofsWith(consignment, params);
  }
  /**
   * Resolves when `proxyUrl` (`rpc(s)://` or `http(s)://`) is an RGB proxy
   * of the protocol version rgb-lib supports; rejects otherwise. Needs no
   * wallet.
   */
  static checkProxyUrl(proxyUrl: string): Promise<void> {
    return checkProxyUrlWith(proxyUrl);
  }
  /** Signing and fee reading; absent on a watch-only wallet, which cannot sign. */
  readonly psbt: IPsbtSigning | undefined;
  /** Prepare, approve and submit as separate steps. */
  readonly beginEnd: RgbLibRnBeginEndFlows;

  readonly protocol = 'RGB_L1' as const;
  private readonly backend: RgbLibWalletBackend;
  private readonly ports: OnchainWalletBackend<RgbLibRnUnlockParams>;

  constructor(
    params: RgbLibRnParams,
    keys: RgbLibRnKeys,
    loadBinding: typeof getRgbLibBinding = getRgbLibBinding
  ) {
    this.backend = new RgbLibWalletBackend(params, keys, loadBinding);
    this.ports = this.backend;
    this.psbt = this.backend.canSignTransactions
      ? this.backend.psbt
      : undefined;
    this.beginEnd = this.backend.beginEnd;
  }

  get capabilities(): EngineCapabilities {
    return {
      psbtSigning: this.psbt !== undefined,
      beginEndFlows: this.beginEnd !== undefined,
      // Describes the configuration: false for a watch-only wallet.
      canSignTransactions: this.backend.canSignTransactions,
    };
  }

  init() {
    return this.ports.lifecycle.init();
  }
  initialize() {
    return this.init();
  }
  /**
   * Connects to the indexer and proxy (rgb-lib `goOnline`). Optional except
   * on regtest without connection settings: the first operation that needs
   * the network connects by itself, once. Without params it uses the
   * constructor's connection settings, then the network defaults; explicit
   * fields override them.
   */
  goOnline(params?: RgbLibRnUnlockParams) {
    return this.ports.lifecycle.goOnline(params);
  }
  /**
   * The `SharedWalletApi` name for {@link goOnline}: same parameters and
   * behavior, for code written against the shared contract. rgb-lib has no
   * separate unlock step.
   */
  unlock(params?: RgbLibRnUnlockParams) {
    return this.ports.lifecycle.unlock(params);
  }
  reinit(params?: RgbLibRnUnlockParams) {
    return this.ports.lifecycle.reinit(params);
  }
  shutdown() {
    return this.ports.lifecycle.shutdown();
  }
  destroy() {
    return this.ports.lifecycle.destroy();
  }
  dispose() {
    return this.destroy();
  }
  isDisposed() {
    return this.ports.lifecycle.isDisposed();
  }
  getNetwork() {
    return this.ports.network.getNetwork();
  }
  getNetworkInfo() {
    return this.ports.network.getNetworkInfo();
  }
  getWalletIdentity() {
    return this.ports.network.getWalletIdentity();
  }

  getBtcBalance(...args: Parameters<WalletBitcoin['getBtcBalance']>) {
    return this.ports.bitcoin.getBtcBalance(...args);
  }
  getAddress() {
    return this.ports.bitcoin.getAddress();
  }
  rotateVanillaAddress() {
    return this.ports.bitcoin.rotateVanillaAddress();
  }
  listUnspents(...args: Parameters<WalletBitcoin['listUnspents']>) {
    return this.ports.bitcoin.listUnspents(...args);
  }
  checkIndexerUrl(...args: Parameters<WalletBitcoin['checkIndexerUrl']>) {
    return this.ports.bitcoin.checkIndexerUrl(...args);
  }
  /** RGB_L1 only. */
  drainTo(...args: Parameters<WalletMaintenance['drainTo']>) {
    return this.ports.maintenance.drainTo(...args);
  }
  /** RGB_L1 only. */
  deleteTransfers(...args: Parameters<WalletMaintenance['deleteTransfers']>) {
    return this.ports.maintenance.deleteTransfers(...args);
  }
  createUtxos(...args: Parameters<WalletBitcoin['createUtxos']>) {
    return this.ports.bitcoin.createUtxos(...args);
  }
  sendBtc(...args: Parameters<WalletBitcoin['sendBtc']>) {
    return this.ports.bitcoin.sendBtc(...args);
  }
  estimateFeeRate(...args: Parameters<WalletBitcoin['estimateFeeRate']>) {
    return this.ports.bitcoin.estimateFeeRate(...args);
  }

  listAssets(...args: Parameters<WalletRgb['listAssets']>) {
    return this.ports.rgb.listAssets(...args);
  }
  getAssetMetadata(...args: Parameters<WalletRgb['getAssetMetadata']>) {
    return this.ports.rgb.getAssetMetadata(...args);
  }
  exportContract(...args: Parameters<WalletRgb['exportContract']>) {
    return this.ports.rgb.exportContract(...args);
  }
  importContract(...args: Parameters<WalletRgb['importContract']>) {
    return this.ports.rgb.importContract(...args);
  }
  issueAssetCfa(...args: Parameters<WalletRgb['issueAssetCfa']>) {
    return this.ports.rgb.issueAssetCfa(...args);
  }
  issueAssetUda(...args: Parameters<WalletRgb['issueAssetUda']>) {
    return this.ports.rgb.issueAssetUda(...args);
  }
  getAssetBalance(...args: Parameters<WalletRgb['getAssetBalance']>) {
    return this.ports.rgb.getAssetBalance(...args);
  }
  issueAssetNia(...args: Parameters<WalletRgb['issueAssetNia']>) {
    return this.ports.rgb.issueAssetNia(...args);
  }
  issueAssetIfa(...args: Parameters<WalletRgb['issueAssetIfa']>) {
    return this.ports.rgb.issueAssetIfa(...args);
  }
  inflate(...args: Parameters<WalletRgb['inflate']>) {
    return this.ports.rgb.inflate(...args);
  }
  blindReceive(...args: Parameters<WalletRgb['blindReceive']>) {
    return this.ports.rgb.blindReceive(...args);
  }
  witnessReceive(...args: Parameters<WalletRgb['witnessReceive']>) {
    return this.ports.rgb.witnessReceive(...args);
  }
  onchainReceive(...args: Parameters<WalletRgb['onchainReceive']>) {
    return this.ports.rgb.onchainReceive(...args);
  }
  onchainSend(...args: Parameters<WalletRgb['onchainSend']>) {
    return this.ports.rgb.onchainSend(...args);
  }
  decodeRGBInvoice(...args: Parameters<WalletRgb['decodeRGBInvoice']>) {
    return this.ports.rgb.decodeRGBInvoice(...args);
  }
  failTransfers(...args: Parameters<WalletRgb['failTransfers']>) {
    return this.ports.rgb.failTransfers(...args);
  }

  listTransactions(...args: Parameters<WalletHistory['listTransactions']>) {
    return this.ports.history.listTransactions(...args);
  }
  listTransactionsByTxid(
    ...args: Parameters<WalletHistory['listTransactionsByTxid']>
  ) {
    return this.ports.history.listTransactionsByTxid(...args);
  }
  listTransfers(...args: Parameters<WalletHistory['listTransfers']>) {
    return this.ports.history.listTransfers(...args);
  }
  listTransfersByTxid(
    ...args: Parameters<WalletHistory['listTransfersByTxid']>
  ) {
    return this.ports.history.listTransfersByTxid(...args);
  }
  listOnchainTransfers(
    ...args: Parameters<WalletHistory['listOnchainTransfers']>
  ) {
    return this.ports.history.listOnchainTransfers(...args);
  }
  /** Refreshes pending transfers; `skipSync: true` skips the sync first. */
  refresh(...args: Parameters<WalletHistory['refresh']>) {
    return this.ports.history.refresh(...args);
  }
  /** `refresh()` without the result. */
  refreshWallet() {
    return this.ports.history.refreshWallet();
  }
  refreshTransfers(...args: Parameters<WalletHistory['refreshTransfers']>) {
    return this.ports.history.refreshTransfers(...args);
  }
  syncWallet() {
    return this.ports.history.syncWallet();
  }

  exportBackupToFile(...args: Parameters<WalletBackup['exportBackupToFile']>) {
    return this.ports.backup.exportBackupToFile(...args);
  }
  /** The encrypted backup as bytes. Works offline. */
  exportBackup(...args: Parameters<WalletBackup['exportBackup']>) {
    return this.ports.backup.exportBackup(...args);
  }
  /** @deprecated Use `exportBackupToFile({ filePath, password })`. */
  createBackup(...args: Parameters<WalletBackup['createBackup']>) {
    return this.ports.backup.createBackup(...args);
  }
  /**
   * Uploads the wallet state to the VSS server now and returns the new
   * server version. Rejects with `VSS_VERSION_CONFLICT` when the server has
   * a version this wallet did not upload or restore; retrying does not help.
   * Then decide which state to keep: another install's, with
   * `restoreFromVss({ overwrite: true })`, or this one's, with
   * `backupToVss({ replaceVersion: serverVersion })`.
   */
  backupToVss(options?: RgbLibRnVssBackupOptions) {
    return this.ports.vss.backupToVss(options);
  }
  /**
   * Replaces the local wallet state with the VSS backup. Only after `init()`
   * and before the wallet connects; on a wallet with local data only with
   * `{ overwrite: true }`. The wallet is reopened with the restored state.
   */
  restoreFromVss(options?: { overwrite?: boolean }) {
    return this.ports.vss.restoreFromVss(options);
  }
  /**
   * Whether the server holds a backup, its version, the version this wallet
   * knows, and whether an upload is due. `{ offline: true }` answers from the
   * local state only, without a server call.
   */
  getVssBackupInfo(): Promise<RgbLibRnVssBackupInfo>;
  getVssBackupInfo(options: {
    offline: true;
  }): Promise<RgbLibRnOfflineVssBackupInfo>;
  getVssBackupInfo(options?: {
    offline?: boolean;
  }): Promise<RgbLibRnVssBackupInfo | RgbLibRnOfflineVssBackupInfo>;
  getVssBackupInfo(options?: { offline?: boolean }) {
    return this.ports.vss.getVssBackupInfo(options);
  }
  getBfaCapabilities() {
    return this.ports.bfa.getBfaCapabilities();
  }
  /**
   * Out of band, sender side: records the receiver's ACK of a send made with
   * `outOfBand: true`. Resolves with the operation when this ACK completes
   * the batch and its TX is broadcast, else `undefined`.
   */
  provideOutOfBandAck(
    ...args: Parameters<WalletRgbLibOnly['provideOutOfBandAck']>
  ) {
    return this.ports.rgbLib.provideOutOfBandAck(...args);
  }
  /**
   * Out of band, receiver side: takes the consignment the sender handed over
   * (bytes or base64) for an invoice made with `outOfBand: true`, validates
   * it and accepts it. The result is `refresh()`'s. Then give the sender the
   * ACK.
   */
  provideOutOfBandConsignment(
    ...args: Parameters<WalletRgbLibOnly['provideOutOfBandConsignment']>
  ) {
    return this.ports.rgbLib.provideOutOfBandConsignment(...args);
  }
  /**
   * Issues a BFA (Bridged Fungible Asset) with mint rights and no units;
   * mainnet needs `allowRecklessSchemas`.
   */
  issueAssetBfa(...args: Parameters<WalletRgbLibOnly['issueAssetBfa']>) {
    return this.ports.rgbLib.issueAssetBfa(...args);
  }
  /**
   * What a PSBT (base64) spends and pays, and which inputs and outputs are
   * this wallet's, without signing or changing it.
   */
  inspectPsbt(...args: Parameters<WalletRgbLibOnly['inspectPsbt']>) {
    return this.ports.rgbLib.inspectPsbt(...args);
  }
  /**
   * The colored and vanilla output descriptors. **A wallet opened from a
   * mnemonic gives descriptors that hold its account private keys**: treat
   * them as the mnemonic.
   */
  getDescriptors() {
    return this.ports.rgbLib.getDescriptors();
  }
  /**
   * rgb-lib's `drainTo`: sends every UTXO, colored ones included, to
   * `address`. **It destroys the wallet's RGB assets**, so
   * `destroyAssets: true` is required. Resolves with the txid.
   */
  drainWalletTo(...args: Parameters<WalletRgbLibOnly['drainWalletTo']>) {
    return this.ports.rgbLib.drainWalletTo(...args);
  }
  /**
   * {@link drainWalletTo} in two steps: the unsigned PSBT to sign elsewhere,
   * with its inputs reserved until {@link drainWalletEnd} or
   * `abortPendingVanillaTx`.
   */
  drainWalletBegin(...args: Parameters<WalletRgbLibOnly['drainWalletBegin']>) {
    return this.ports.rgbLib.drainWalletBegin(...args);
  }
  /** Broadcasts a signed {@link drainWalletBegin} PSBT. */
  drainWalletEnd(...args: Parameters<WalletRgbLibOnly['drainWalletEnd']>) {
    return this.ports.rgbLib.drainWalletEnd(...args);
  }
  /**
   * rgb-lib's `deleteTransfers`: deletes failed transfers, one batch or all.
   * Resolves `true` when any was deleted.
   */
  deleteFailedTransfers(
    ...args: Parameters<WalletRgbLibOnly['deleteFailedTransfers']>
  ) {
    return this.ports.rgbLib.deleteFailedTransfers(...args);
  }
  /**
   * Links an IFA or BFA asset that has the link right to another contract.
   * Mainnet needs `allowRecklessSchemas`.
   */
  link(...args: Parameters<WalletRgbLibOnly['link']>) {
    return this.ports.rgbLib.link(...args);
  }
  /**
   * {@link link} in two steps: the unsigned PSBT to sign elsewhere; release
   * its inputs with `failTransfers` if it is not approved.
   */
  linkBegin(...args: Parameters<WalletRgbLibOnly['linkBegin']>) {
    return this.ports.rgbLib.linkBegin(...args);
  }
  /** Broadcasts a signed {@link linkBegin} PSBT. */
  linkEnd(...args: Parameters<WalletRgbLibOnly['linkEnd']>) {
    return this.ports.rgbLib.linkEnd(...args);
  }
  burn(...args: Parameters<WalletBfa['burn']>) {
    return this.ports.bfa.burn(...args);
  }
  getConsignment(...args: Parameters<WalletBfa['getConsignment']>) {
    return this.ports.bfa.getConsignment(...args);
  }
  getConsignmentPath(...args: Parameters<WalletBfa['getConsignmentPath']>) {
    return this.ports.bfa.getConsignmentPath(...args);
  }
  /**
   * The checked BFA mint paying `recipientId`, or `undefined`. Offline unless
   * `refreshIncoming` is set, which first refreshes pending incoming transfers
   * only (no send or burn is progressed). Receiving a mint needs the EVM RPC
   * endpoint of its chain in the online options.
   */
  getReceivedMint(...args: Parameters<WalletBfa['getReceivedMint']>) {
    return this.ports.bfa.getReceivedMint(...args);
  }
}
