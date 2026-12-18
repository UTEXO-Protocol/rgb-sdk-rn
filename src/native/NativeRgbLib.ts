import { TurboModuleRegistry, type TurboModule } from 'react-native';

/** Decimal strings preserve the complete Rust u64 range across the RN bridge. */
export type NativeBalance = {
  settled: string;
  future: string;
  spendable: string;
};
export type NativeAssignment = { type: string; amount: string | null };
/** rgb-lib `SendBeginResult` without its details; the index is set (not a dry run). */
export type NativeSendBegin = { psbt: string; batchTransferIdx: number };
export type NativeBurnBegin = {
  psbt: string;
  batchTransferIdx: number | null;
};
export type NativeOutpoint = { txid: string; vout: number };
export type NativeMedia = {
  filePath: string;
  mime: string;
  digest: string;
};
export type NativeAttachment = {
  key: number;
  filePath: string;
  mime: string;
  digest: string;
};
export type NativeToken = {
  index: number;
  ticker: string | null;
  name: string | null;
  details: string | null;
  embeddedMedia: boolean;
  media: NativeMedia | null;
  attachments: NativeAttachment[];
  reserves: boolean;
};
export type NativeAsset = {
  schema: string;
  assetId: string;
  ticker: string | null;
  name: string;
  details: string | null;
  precision: number;
  issuedSupply: string | null;
  initialSupply: string | null;
  maxSupply: string | null;
  knownCirculatingSupply: string | null;
  timestamp: string;
  addedAt: string;
  balance: NativeBalance;
  media: NativeMedia | null;
  token: NativeToken | null;
  rejectListUrl: string | null;
};
export type NativeTransfer = {
  idx: number;
  batchTransferIdx: number;
  createdAt: string;
  updatedAt: string;
  status: string;
  requestedAssignment: NativeAssignment | null;
  assignments: NativeAssignment[];
  kind: string;
  txid: string | null;
  recipientId: string | null;
  receiveUtxo: NativeOutpoint | null;
  changeUtxos: NativeOutpoint[];
  expiration: string | null;
  transportEndpoints: {
    endpoint: string;
    transportType: string;
    used: boolean;
  }[];
  invoiceString: string | null;
  consignmentPath: string | null;
};
export type NativeTransaction = {
  transactionType: string;
  txid: string;
  received: string;
  sent: string;
  fee: string;
  confirmationTime: { height: number; timestamp: string } | null;
};
export type NativeUnspent = {
  utxo: {
    outpoint: NativeOutpoint;
    btcAmount: string;
    colorable: boolean;
    exists: boolean;
  };
  rgbAllocations: {
    assetId: string | null;
    assignment: NativeAssignment;
    settled: boolean;
  }[];
  pendingBlinded: number;
};
export type NativeReceive = {
  invoice: string;
  recipientId: string;
  expirationTimestamp: string;
  batchTransferIdx: number;
  publicKey: string;
  /** A witness receive's address (for a later receive to reuse); null for a blind one. */
  address: string | null;
};
export type NativeInvoice = {
  recipientId: string;
  assetSchema: string | null;
  assetId: string | null;
  assignment: NativeAssignment;
  assignmentName: string | null;
  network: string;
  expirationTimestamp: string | null;
  transportEndpoints: string[];
  publicKey: string | null;
  encryption: string;
  unknownQueryParams: { key: string; value: string }[];
};
export type NativeOperation = {
  txid: string;
  batchTransferIdx: number;
  entropy: string;
};
export type NativePendingVanillaTx = { txid: string; type: string };
export type NativeRuntimeInfo = {
  version: string;
  sourceRevision: string;
  bridgeVersion: number;
  burn: boolean;
  consignment: boolean;
  bfa: boolean;
};
export type NativeReceivedMint = {
  /** Read by the bridge from the consignment rgb-lib checked for this mint. */
  assetId: string;
  opid: string;
  lockId: string;
  amount: string;
  beforeBlock: string;
  evmChainId: string;
  bridgeContract: string;
};
export type NativeAssetMetadata = {
  assetSchema: string;
  initialSupply: string;
  maxSupply: string;
  knownCirculatingSupply: string;
  timestamp: string;
  name: string;
  precision: number;
  ticker: string | null;
  details: string | null;
  rejectListUrl: string | null;
  /** IFA/BFA link: the contract this asset was linked from, or to. */
  linkedFromContract: string | null;
  linkedToContract: string | null;
};
export type NativeIdentity = {
  id: string;
  network: string;
  masterFingerprint: string;
  /** The open wallet's rgb-lib `addressReuseVanilla`. */
  reuseAddresses: boolean;
  /** The open wallet's rgb-lib `addressReuseColoredAuto`. */
  reuseColoredAddresses: boolean;
};

export type NativeBackupInfo = {
  /** rgb-lib `backupInfo()`: the wallet changed since its last backup. */
  required: boolean;
  /** The text of `setVssState`, or null when there is none. */
  vssState: string | null;
};

/** rgb-lib's `RgbOutputInfo`; `txid`, `vout` and `blinding` only for a revealed seal. */
export type NativeRgbOutput = {
  txid: string | null;
  vout: number | null;
  blinding: string | null;
  assignment: NativeAssignment;
  isConcealed: boolean;
  recipientId: string | null;
  isTerminal: boolean | null;
};
export type NativeRgbInput = {
  opout: { opid: string; assignmentType: string; index: number };
  vin: number | null;
  assignment: NativeAssignment | null;
};
/** A `TransitionGlobal` or `TransitionMetadata`; numbers are decimal strings. */
export type NativeTaggedValue = { type: string; value: string | null };
export type NativeEvmContract = { chainId: string; address: string };
/** `RgbBridgeLocationInfo` (`Evm`) or `RgbRejectListInfo` (`Url` or `Evm`). */
export type NativeContractLocation = {
  type: string;
  url: string | null;
  contract: NativeEvmContract | null;
};
export type NativeRgbWitness = {
  txid: string;
  closeMethod: string;
  commitmentHex: string;
  operations: {
    assetId: string;
    committedTransitionCount: number;
    committedInputCount: number;
    transitions: {
      type: string;
      opid: string;
      inputs: NativeRgbInput[];
      outputs: NativeRgbOutput[];
      globals: NativeTaggedValue[];
      metadata: NativeTaggedValue[];
    }[];
  }[];
};
/** rgb-lib's `ConsignmentInspection`. */
export type NativeConsignmentInspection = {
  consignmentId: string;
  version: number;
  isTransfer: boolean;
  assetId: string;
  assetSchema: string;
  genesis: {
    chainNet: string;
    timestamp: string;
    issuer: string;
    name: string;
    ticker: string | null;
    details: string | null;
    precision: number;
    issuedSupply: string | null;
    maxSupply: string | null;
    linkedFromContract: string | null;
    bridgeLocation: NativeContractLocation | null;
    rejectList: NativeContractLocation | null;
    media: { digest: string; mime: string }[];
    outputs: NativeRgbOutput[];
  };
  witnesses: NativeRgbWitness[];
};
/** rgb-lib's `ConsignmentValidation` (a valid consignment). */
export type NativeConsignmentValidation = {
  consignmentId: string;
  isTransfer: boolean;
  assetId: string;
  assetSchema: string;
  safeHeight: number | null;
  witnesses: {
    txid: string;
    /** `Mined` has `height`, `timestamp` and maybe `blockHash`. */
    status: {
      type: string;
      height: number | null;
      timestamp: string | null;
      blockHash: string | null;
    };
    fromConsignment: boolean;
  }[];
  warnings: {
    type: string;
    txids: string[];
    bundleId: string | null;
    txid: string | null;
    details: string | null;
  }[];
  inspection: NativeConsignmentInspection | null;
};
export type NativeRefreshedTransfer = {
  batchTransferIdx: number;
  updatedStatus: string | null;
  failure: { name: string; message: string } | null;
};
/** rgb-lib's `PsbtInspection`; amounts are decimal strings. */
export type NativePsbtInspection = {
  txid: string;
  inputs: { outpoint: NativeOutpoint; amountSat: string; isMine: boolean }[];
  outputs: {
    address: string | null;
    scriptPubkeyHex: string;
    amountSat: string;
    isOpReturn: boolean;
    isMine: boolean;
  }[];
  totalInputSat: string;
  totalOutputSat: string;
  /** `null` when the outputs exceed the inputs (rgb-lib 0.3.0-beta.9). */
  feeSat: string | null;
  signatureCount: number;
  sizeVbytes: string;
};

export interface Spec extends TurboModule {
  getRuntimeInfo(): Promise<NativeRuntimeInfo>;
  /**
   * Pass a mnemonic, public keys, or both (they must match). Public keys
   * without a mnemonic open the wallet watch-only.
   */
  openWallet(
    dataDir: string,
    network: string,
    mnemonic: string | null,
    accountXpubVanilla: string | null,
    accountXpubColored: string | null,
    masterFingerprint: string | null,
    witnessVersion: string,
    maxAllocationsPerUtxo: number,
    /**
     * rgb-lib `WalletData.addressReuseVanilla`; null adopts the value the
     * wallet was created with (a new wallet: false).
     */
    reuseAddresses: boolean | null,
    /** rgb-lib `AssetSchema` names (`Nia`, `Uda`, `Cfa`, `Ifa`, `Bfa`). */
    supportedSchemas: string[],
    allowRecklessSchemas: boolean,
    /** rgb-lib `WalletData.addressReuseColoredAuto`; null as for `reuseAddresses`. */
    reuseColoredAddresses: boolean | null
  ): Promise<string>;
  closeWallet(handle: string): Promise<void>;
  getWalletIdentity(handle: string): Promise<NativeIdentity>;
  goOnline(
    handle: string,
    indexerKind: string,
    indexerUrl: string,
    username: string | null,
    password: string | null,
    cookieFile: string | null,
    evmChainIds: string[],
    evmRpcUrls: string[],
    evmMinMintLockBlocks: string[],
    evmMaxMintLockBlocks: string[],
    proxyEndpoints: string[],
    proxyAuthKeys: string[]
  ): Promise<void>;
  /** rgb-lib `getAddress`: a new address unless vanilla address reuse is on. */
  getAddress(handle: string): Promise<string>;
  getBtcBalance(
    handle: string,
    skipSync: boolean
  ): Promise<{ vanilla: NativeBalance; colored: NativeBalance }>;
  getAssetBalance(handle: string, assetId: string): Promise<NativeBalance>;
  listAssets(
    handle: string,
    filterAssetSchemas: string[]
  ): Promise<NativeAsset[]>;
  getAssetMetadata(
    handle: string,
    assetId: string
  ): Promise<NativeAssetMetadata>;
  /** `refreshIncoming` first refreshes pending incoming transfers only (online). */
  getReceivedMint(
    handle: string,
    recipientId: string,
    refreshIncoming: boolean
  ): Promise<NativeReceivedMint | null>;
  listUnspents(handle: string, skipSync: boolean): Promise<NativeUnspent[]>;
  listTransactions(
    handle: string,
    skipSync: boolean
  ): Promise<NativeTransaction[]>;
  listTransfers(
    handle: string,
    assetId: string | null,
    txid: string | null
  ): Promise<NativeTransfer[]>;
  createUtxos(
    handle: string,
    upTo: boolean,
    num: number | null,
    size: number | null,
    feeRate: string,
    skipSync: boolean
  ): Promise<number>;
  sendBtc(
    handle: string,
    address: string,
    amount: string,
    feeRate: string,
    skipSync: boolean
  ): Promise<string>;
  receive(
    handle: string,
    witness: boolean,
    assetId: string | null,
    amount: string | null,
    expirationTimestamp: string,
    transportEndpoints: string[],
    minConfirmations: number,
    assignmentKind: string | null,
    /** rgb-lib `ReceiveAmountPolicy`: `Whatever`, `Exact` or `AtLeast`. */
    receiveAmountPolicy: string,
    /** rgb-lib `Encryption` (`Required`, `Unsupported`, `Optional`); null for its default. */
    encryption: string | null,
    /** How many transfers the invoice takes; null for rgb-lib's default (one). */
    quota: number | null,
    /** Witness receive only: the address of an earlier witness receive to reuse. */
    address: string | null
  ): Promise<NativeReceive>;
  decodeInvoice(handle: string, invoice: string): Promise<NativeInvoice>;
  send(
    handle: string,
    invoice: string,
    assetId: string | null,
    amount: string | null,
    witnessAmountSat: string | null,
    witnessBlinding: string | null,
    donation: boolean,
    feeRate: string,
    minConfirmations: number,
    skipSync: boolean,
    senderTransportEndpoint: string
  ): Promise<NativeOperation>;
  issueAssetNia(
    handle: string,
    ticker: string,
    name: string,
    precision: number,
    amounts: string[]
  ): Promise<NativeAsset>;
  issueAssetCfa(
    handle: string,
    name: string,
    details: string | null,
    precision: number,
    amounts: string[],
    filePath: string | null
  ): Promise<NativeAsset>;
  issueAssetUda(
    handle: string,
    ticker: string,
    name: string,
    details: string | null,
    precision: number,
    mediaFilePath: string | null,
    attachmentsFilePaths: string[]
  ): Promise<NativeAsset>;
  /** `ticker` is optional for IFA and BFA (rgb-lib 0.3.0-beta.9). */
  issueAssetIfa(
    handle: string,
    ticker: string | null,
    name: string,
    precision: number,
    amounts: string[],
    inflationAmounts: string[],
    rejectListUrl: string | null,
    linkRight: boolean,
    linkedFromContract: string | null,
    skipContractChecks: boolean
  ): Promise<NativeAsset>;
  inflate(
    handle: string,
    assetId: string,
    amounts: string[],
    feeRate: string,
    minConfirmations: number
  ): Promise<NativeOperation>;
  burn(
    handle: string,
    assetId: string,
    amount: string,
    burnReason: string | null,
    feeRate: string,
    minConfirmations: number
  ): Promise<NativeOperation>;
  createUtxosBegin(
    handle: string,
    upTo: boolean,
    num: number | null,
    size: number | null,
    feeRate: string,
    skipSync: boolean
  ): Promise<string>;
  createUtxosEnd(handle: string, signedPsbt: string): Promise<number>;
  sendBtcBegin(
    handle: string,
    address: string,
    amount: string,
    feeRate: string,
    skipSync: boolean
  ): Promise<string>;
  sendBtcEnd(handle: string, signedPsbt: string): Promise<string>;
  /** The begun BTC operations that still reserve their inputs; works offline. */
  listPendingVanillaTxs(handle: string): Promise<NativePendingVanillaTx[]>;
  abortPendingVanillaTx(handle: string, txid: string): Promise<void>;
  sendBegin(
    handle: string,
    invoice: string,
    assetId: string | null,
    amount: string | null,
    witnessAmountSat: string | null,
    witnessBlinding: string | null,
    donation: boolean,
    feeRate: string,
    minConfirmations: number,
    senderTransportEndpoint: string
  ): Promise<NativeSendBegin>;
  sendEnd(handle: string, signedPsbt: string): Promise<NativeOperation>;
  inflateBegin(
    handle: string,
    assetId: string,
    amounts: string[],
    feeRate: string,
    minConfirmations: number
  ): Promise<string>;
  inflateEnd(handle: string, signedPsbt: string): Promise<NativeOperation>;
  burnBegin(
    handle: string,
    assetId: string,
    amount: string,
    burnReason: string | null,
    feeRate: string,
    minConfirmations: number
  ): Promise<NativeBurnBegin>;
  burnEnd(handle: string, signedPsbt: string): Promise<NativeOperation>;
  signPsbt(handle: string, psbt: string): Promise<string>;
  getConsignment(
    handle: string,
    assetId: string,
    txid: string
  ): Promise<string>;
  getConsignmentPath(
    handle: string,
    assetId: string,
    txid: string
  ): Promise<string>;
  failTransfers(
    handle: string,
    batchTransferIdx: number | null,
    noAssetOnly: boolean,
    skipSync: boolean
  ): Promise<boolean>;
  /**
   * rgb-lib `refresh(assetId, filter, skipSync)`. The filter is given as the
   * `RefreshTransferStatus` names (`WaitingCounterparty`,
   * `WaitingConfirmations`) of the incoming and of the outgoing transfers to
   * refresh; both empty refreshes every pending transfer.
   */
  refresh(
    handle: string,
    skipSync: boolean,
    assetId: string | null,
    incomingStatuses: string[],
    outgoingStatuses: string[]
  ): Promise<NativeRefreshedTransfer[]>;
  deleteTransfers(
    handle: string,
    batchTransferIdx: number | null,
    noAssetOnly: boolean
  ): Promise<boolean>;
  /** rgb-lib `drainTo`: spends every UTXO, colored ones included. */
  drainTo(handle: string, address: string, feeRate: string): Promise<string>;
  /**
   * rgb-lib `exportContract` through a private temporary directory: the
   * contract consignment (no bundles) and the asset's media files, as base64.
   */
  exportContract(
    handle: string,
    assetId: string
  ): Promise<{ contract: string; media: string[] }>;
  /**
   * rgb-lib `importContract`: the contract and media are base64; native
   * writes them to private temporary files and always deletes them.
   */
  importContract(
    handle: string,
    contract: string,
    media: string[]
  ): Promise<void>;
  /** Resolves the indexer protocol: `electrum`, `esplora` or `bitcoind`. */
  checkIndexerUrl(handle: string, indexerUrl: string): Promise<string>;
  sync(handle: string): Promise<void>;
  estimateFeeRate(handle: string, blocks: number): Promise<number>;
  getNetworkInfo(
    handle: string
  ): Promise<{ network: string; blockHeight: number | null }>;
  backup(handle: string, backupPath: string, password: string): Promise<void>;
  /** Encrypted backup as base64; native writes it to a temporary file and deletes it. */
  exportBackup(handle: string, password: string): Promise<string>;
  restoreBackup(
    backupPath: string,
    password: string,
    dataDir: string
  ): Promise<void>;
  /** rgb-lib `backupInfo()` and the VSS state of `setVssState`. */
  backupInfo(handle: string): Promise<NativeBackupInfo>;
  /**
   * Saves what the wallet knows about its VSS backup, a text native does not
   * read. It is a file in the wallet's own directory, so a replacing restore
   * or a rollback swaps it with the wallet. Every restore drops the one in
   * the backup.
   */
  setVssState(handle: string, state: string): Promise<void>;
  /**
   * Restores a backup given as base64 (native writes it to a private
   * temporary file and always deletes it). With `replaceFingerprint` null,
   * `dataDir` must be empty, as `restoreBackup`. Otherwise it must hold the
   * closed wallet with that fingerprint: it is moved aside and the backup (of
   * the same wallet) is restored in its place. A failed restore puts the old
   * wallet back. The old wallet is kept until the next `openWallet`: when the
   * restored wallet opens, the old one is deleted, or with `keepReplaced`
   * renamed to `<fingerprint>.vss-replaced-<time>` in `dataDir`; when it does
   * not, the old one is put back and `openWallet` rejects with
   * `RESTORE_ROLLED_BACK`. `vssState` (see `setVssState`) is installed
   * together with the restored wallet; with null it has none.
   * `keepReplaced` is ignored without `replaceFingerprint`.
   */
  restoreBackupBytes(
    backupBase64: string,
    password: string,
    dataDir: string,
    replaceFingerprint: string | null,
    vssState: string | null,
    keepReplaced: boolean
  ): Promise<void>;
  // ── rgb-lib 0.3.0-beta.8; appended, positions are the ABI ──
  /**
   * rgb-lib `inspectConsignment`, without a wallet: the consignment is base64
   * (a private temporary file natively). `bundleFilter` is `All`, `Terminals`
   * or `Witness` with `witnessTxid`.
   */
  inspectConsignment(
    consignment: string,
    bundleFilter: string,
    witnessTxid: string | null
  ): Promise<NativeConsignmentInspection>;
  /**
   * rgb-lib `validateConsignment`, without a wallet. The indexer is as in
   * `goOnline`; EVM RPC URLs are keyed by decimal chain ID (parallel
   * arrays). `inspect` is a bundle filter as in `inspectConsignment`, or null.
   * A consignment that is not valid rejects with its rgb-lib error.
   */
  validateConsignment(
    consignment: string,
    network: string,
    indexerKind: string,
    indexerUrl: string,
    username: string | null,
    password: string | null,
    cookieFile: string | null,
    evmChainIds: string[],
    evmRpcUrls: string[],
    minConfirmations: number | null,
    txid: string | null,
    expectedAssetId: string | null,
    inspect: string | null,
    inspectWitnessTxid: string | null
  ): Promise<NativeConsignmentValidation>;
  /**
   * rgb-lib `fillSpvProofs`, without a wallet. `consignment` in the result is
   * the rewritten consignment (base64) when a proof was added, else null.
   */
  fillSpvProofs(
    consignment: string,
    indexerKind: string,
    indexerUrl: string,
    username: string | null,
    password: string | null,
    cookieFile: string | null
  ): Promise<{
    consignment: string | null;
    withoutProof: { txid: string; details: string }[];
  }>;
  /** Sender side of an out-of-band send; null until the batch is complete. */
  provideOutOfBandAck(
    handle: string,
    recipientId: string
  ): Promise<NativeOperation | null>;
  /** Receiver side: the consignment and media are base64 (temporary files natively). */
  provideOutOfBandConsignment(
    handle: string,
    consignment: string,
    media: string[]
  ): Promise<NativeRefreshedTransfer[]>;
  /** `ticker` is optional for IFA and BFA (rgb-lib 0.3.0-beta.9). */
  issueAssetBfa(
    handle: string,
    ticker: string | null,
    name: string,
    precision: number,
    mintRights: number,
    chainId: string,
    contractAddress: string,
    rejectListAddress: string | null,
    linkRight: boolean,
    linkedFromContract: string | null,
    skipContractChecks: boolean
  ): Promise<NativeAsset>;
  inspectPsbt(handle: string, psbt: string): Promise<NativePsbtInspection>;
  getDescriptors(handle: string): Promise<{ colored: string; vanilla: string }>;
  /** rgb-lib `drainToBegin(dryRun = false)` (reserves the inputs); spends colored UTXOs too. */
  drainToBegin(
    handle: string,
    address: string,
    feeRate: string
  ): Promise<string>;
  drainToEnd(handle: string, signedPsbt: string): Promise<string>;
  link(
    handle: string,
    assetId: string,
    linkedToContract: string,
    feeRate: string,
    minConfirmations: number,
    skipContractChecks: boolean
  ): Promise<NativeOperation>;
  linkBegin(
    handle: string,
    assetId: string,
    linkedToContract: string,
    feeRate: string,
    minConfirmations: number,
    skipContractChecks: boolean
  ): Promise<{ psbt: string; batchTransferIdx: number | null }>;
  linkEnd(handle: string, signedPsbt: string): Promise<NativeOperation>;
  /**
   * rgb-lib `send` with several recipients: one per index of the parallel
   * arrays. An empty string is an absent value (`assetIds`, `amounts`,
   * `witnessAmountsSat`, `witnessBlindings`, `expirationTimestamp`).
   * Recipients of one asset go in one `recipientMap` entry. Without
   * `expirationTimestamp` the transfer expires as a single send's does, by
   * the invoice that expires first.
   */
  sendBatch(
    handle: string,
    invoices: string[],
    assetIds: string[],
    amounts: string[],
    witnessAmountsSat: string[],
    witnessBlindings: string[],
    donation: boolean,
    feeRate: string,
    minConfirmations: number,
    expirationTimestamp: string,
    senderTransportEndpoint: string
  ): Promise<NativeOperation>;
  /** {@link sendBatch} as rgb-lib `sendBegin` (reserves the inputs). */
  sendBatchBegin(
    handle: string,
    invoices: string[],
    assetIds: string[],
    amounts: string[],
    witnessAmountsSat: string[],
    witnessBlindings: string[],
    donation: boolean,
    feeRate: string,
    minConfirmations: number,
    expirationTimestamp: string,
    senderTransportEndpoint: string
  ): Promise<NativeSendBegin>;
}

// Looked up without throwing: a missing native module is reported when a wallet
// is first used (NATIVE_BACKEND_UNAVAILABLE), not on import.
export default TurboModuleRegistry.get<Spec>('RgbLib');
