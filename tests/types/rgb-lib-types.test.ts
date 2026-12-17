// Compile-only checks for the public engine API (checked by `npm run typecheck`).
import {
  RgbLibRn,
  restoreBackupFromFile,
  restoreFromBackup,
  type OnchainWalletApi,
  type RgbLibRnKeys,
  type RgbLibRnPublicKeys,
  type RgbLibRnUnlockParams,
  type RgbLibRnParams,
  type WalletProtocol,
  type WalletRestoreResponse,
  type WalletTransfer,
  type WalletBackendErrorCode,
  type WalletSettingMismatchError,
  findWalletSettingMismatch,
} from '../../src';
import type {
  BurnApi,
  ConsignmentApi,
  ConsignmentFileApi,
  FileBackupApi,
  IUTEXOProtocol,
  RestartableWalletApi,
  SharedWalletApi,
  WalletMaintenanceApi,
} from '@utexo/rgb-sdk-core';

// The engine implements the core contract and the extensions it declares.
export async function engineContract(
  params: RgbLibRnParams,
  keys: RgbLibRnKeys,
  unlock: RgbLibRnUnlockParams
) {
  const wallet = new RgbLibRn(params, keys);
  const shared: SharedWalletApi<RgbLibRnUnlockParams> = wallet;
  const extensions: [
    RestartableWalletApi<RgbLibRnUnlockParams>,
    FileBackupApi,
    WalletMaintenanceApi,
    BurnApi,
    ConsignmentApi,
    ConsignmentFileApi,
  ] = [wallet, wallet, wallet, wallet, wallet, wallet];
  const onchain: OnchainWalletApi<RgbLibRnUnlockParams> = wallet;
  const version: '2' = wallet.contractVersion;
  const protocol: 'RGB_L1' = wallet.protocol;
  const publicProtocol: WalletProtocol = protocol;
  const canSign: boolean = wallet.capabilities.canSignTransactions;
  const transfers: WalletTransfer[] = await wallet.listTransfers();
  await wallet.unlock(unlock);
  // A missing indexer and proxy use the network defaults.
  await wallet.unlock({});
  // @ts-expect-error The engine is not the legacy RLN-shaped contract.
  const legacy: IUTEXOProtocol<RgbLibRnUnlockParams> = wallet;
  // @ts-expect-error Lightning belongs to the RLN engine.
  void wallet.createLightningInvoice({ amountSats: 1 });
  // @ts-expect-error RLN node identity is not an RGB Lib capability.
  void wallet.getNodeInfo();
  // @ts-expect-error No message signing extension on RGB Lib.
  void wallet.signMessage('message');
  // goOnline is a deprecated alias of unlock(); both take optional params.
  void wallet.goOnline(unlock);
  void wallet.goOnline();
  void wallet.unlock();
  // @ts-expect-error The protocol is fixed.
  wallet.protocol = 'RGB_L1';
  // @ts-expect-error A URL alone is not an RGB Lib connection config.
  void wallet.unlock('tcp://localhost:50001');
  return [
    shared,
    extensions,
    onchain,
    version,
    publicProtocol,
    canSign,
    transfers,
    legacy,
  ];
}

// Core contract v2: exact amounts, drain consent, batch send, refresh filters.
export async function contractV2(wallet: RgbLibRn, address: string) {
  const balance: bigint = (await wallet.getAssetBalance('rgb:asset')).settled!;
  const sats: number = (await wallet.getBtcBalance()).vanilla.spendable;
  const supply: bigint = (await wallet.listAssets()).nia[0]!.issuedSupply;
  const moved: bigint | undefined = (await wallet.listTransfers())[0]!.amount;
  await wallet.issueAssetNia({
    ticker: 'T',
    name: 'Token',
    precision: 0,
    amounts: [1, 2n, '18446744073709551615'],
  });
  await wallet.drainTo({ address, destroyAssets: true });
  // @ts-expect-error A drain destroys the assets: the consent is required.
  await wallet.drainTo({ address });
  // @ts-expect-error The consent is the literal true.
  await wallet.drainTo({ address, destroyAssets: false });
  const psbt: string = await wallet.beginEnd.drainToBegin({
    address,
    destroyAssets: true,
  });
  const txid: string = await wallet.beginEnd.drainToEnd({ signedPsbt: psbt });
  await wallet.onchainSendBatch({
    recipients: [{ invoice: 'rgb:a' }, { invoice: 'rgb:b', amount: 5n }],
    expirationTimestamp: 2_000_000_000,
  });
  // A begin says which transfer it began, to fail it if it is abandoned.
  const begun: { psbt: string; batchTransferIdx: number } =
    await wallet.beginEnd.onchainSendBatchBegin({
      recipients: [{ invoice: 'rgb:a', assetId: 'rgb:asset', amount: '7' }],
    });
  const single: { psbt: string; batchTransferIdx: number } =
    await wallet.beginEnd.onchainSendBegin({ invoice: 'rgb:a', amount: 1 });
  await wallet.failTransfers({ batchTransferIdx: begun.batchTransferIdx });
  await wallet.refresh({
    assetId: 'rgb:asset',
    filter: [
      { status: 'WaitingCounterparty', incoming: true },
      { status: 'WaitingSafeHeight', incoming: false },
      { status: 'WaitingBroadcast', incoming: false },
      { status: 'WaitingConfirmations', incoming: true },
    ],
  });
  // @ts-expect-error rgb-lib refreshes by its four waiting statuses only.
  await wallet.refresh({ filter: [{ status: 'Settled', incoming: true }] });
  await wallet.blindReceive({
    expirationTimestamp: 2_000_000_000,
    transportEndpoints: ['rpcs://proxy.example.com/json-rpc'],
  });
  await wallet.issueAssetIfa({
    ticker: 'I',
    name: 'Ifa',
    precision: 0,
    amounts: [1],
    inflationAmounts: [],
    rejectListUrl: null,
    linkRight: true,
    linkedFromContract: null,
    skipContractChecks: false,
  });
  // @ts-expect-error drainWalletTo became drainTo.
  void wallet.drainWalletTo;
  // @ts-expect-error deleteFailedTransfers was a duplicate of deleteTransfers.
  void wallet.deleteFailedTransfers;
  return [balance, sats, supply, moved, txid, single];
}

// Omitted reuse flags take the wallet's own values; a mismatch is a typed error.
export function walletSettingMismatch(error: unknown) {
  const mismatch: WalletSettingMismatchError | undefined =
    findWalletSettingMismatch(error);
  const code: 'WALLET_SETTING_MISMATCH' | undefined = mismatch?.code;
  const setting: string | undefined = mismatch?.setting;
  const known: WalletBackendErrorCode = 'WALLET_SETTING_MISMATCH';
  const params: RgbLibRnParams = {
    network: 'regtest',
    storageDirPath: '/w',
    reuseColoredAddresses: true,
  };
  return [code, setting, known, params];
}

// The pre-beta.10 restore shape is the public one again.
export const restoreShape: Promise<WalletRestoreResponse> = restoreFromBackup({
  backupFilePath: '/backups/w.rgb',
  password: 'pw',
  dataDir: '/wallets/restored',
});
const renamed = { backupPath: '/b', password: 'pw', storageDirPath: '/w' };
// @ts-expect-error The old field names are required.
void restoreFromBackup(renamed);

export const restoredFromFile: Promise<WalletRestoreResponse> =
  restoreBackupFromFile({
    filePath: '/backups/w.rgb',
    password: 'pw',
    dataDir: '/wallets/restored',
  });
const oldFields = { backupFilePath: '/b', password: 'pw', dataDir: '/w' };
// @ts-expect-error restoreBackupFromFile takes filePath, not backupFilePath.
void restoreBackupFromFile(oldFields);

// Compile-only coverage of every `keys` form.
declare const SecureStore: {
  getItemAsync(key: string): Promise<string | null>;
};
export function keysForms(
  params: RgbLibRnParams,
  publicKeys: RgbLibRnPublicKeys
) {
  const forms: RgbLibRnKeys[] = [
    'mnemonic words',
    () => SecureStore.getItemAsync('mnemonic'),
    () => 'mnemonic words',
    { mnemonic: 'mnemonic words' },
    { getMnemonic: () => SecureStore.getItemAsync('mnemonic') },
    { mnemonic: 'mnemonic words', ...publicKeys },
    publicKeys,
  ];
  const wallets = forms.map((keys) => new RgbLibRn(params, keys));
  // @ts-expect-error A mnemonic source must not be given twice.
  new RgbLibRn(params, { mnemonic: 'a', getMnemonic: () => 'b' });
  // @ts-expect-error Without a mnemonic, all public keys are required.
  new RgbLibRn(params, { accountXpubVanilla: 'tpub' });
  // @ts-expect-error The reader returns the mnemonic as text.
  new RgbLibRn(params, () => 42);
  return wallets;
}

// Connection settings sit next to the wallet settings, like `goOnline(params)`.
export function flatConstructorParams(keys: RgbLibRnKeys) {
  new RgbLibRn(
    {
      network: 'utexo',
      storageDirPath: '/wallets/a',
      indexerUrl: 'https://esplora.example.com',
      proxyEndpoint: 'rpcs://proxy.example.com/json-rpc',
      evmRpcUrls: { '42161': 'https://arb1.arbitrum.io/rpc' },
      evmMintLockBlocks: { '42161': { min: 1200, max: 28800 } },
    },
    keys
  );
  new RgbLibRn(
    {
      network: 'regtest',
      storageDirPath: '/wallets/b',
      indexerUrl: 'http://localhost:3000',
      // @ts-expect-error: indexer and indexerUrl are exclusive
      indexer: { type: 'esplora', url: 'http://localhost:3000' },
    },
    keys
  );
  new RgbLibRn(
    { network: 'signet_custom', storageDirPath: '/wallets/d' },
    keys
  );
  new RgbLibRn(
    {
      network: 'signet',
      storageDirPath: '/wallets/c',
      // @ts-expect-error: no nested `online` object
      online: { indexerUrl: 'https://esplora.example.com' },
    },
    keys
  );
}
