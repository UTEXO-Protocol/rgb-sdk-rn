# @utexo/rgb-sdk-rn

[![npm](https://img.shields.io/npm/v/@utexo/rgb-sdk-rn)](https://www.npmjs.com/package/@utexo/rgb-sdk-rn)
[![license](https://img.shields.io/npm/l/@utexo/rgb-sdk-rn)](LICENSE)

An RGB wallet for React Native, powered by native [rgb-lib](https://github.com/UTEXO-Protocol/rgb-lib) on iOS and Android. Hold Bitcoin and RGB assets (NIA, CFA, UDA, IFA, BFA), create invoices, send and receive on-chain, and back up the wallet.

`RgbLibRn` implements the shared wallet API from `@utexo/rgb-sdk-core`. Use it directly, or wrap it in `UTEXOWallet` from [`@utexo/rgb-sdk`](https://github.com/UTEXO-Protocol/rgb-sdk).

> [!NOTE]
> This is a beta. The API may change between beta releases; read [CHANGELOG.md](CHANGELOG.md) before upgrading.

> [!WARNING]
> Open each wallet in **one place at a time**. Running the same wallet in two apps or devices at once can spend the same UTXOs twice and lose RGB assets. Within one app the engine locks the wallet directory while a session is open.

## Requirements

|              | Minimum                                                        |
| ------------ | -------------------------------------------------------------- |
| React Native | New Architecture (TurboModules) enabled                        |
| iOS          | 16.0                                                           |
| Android      | `minSdk` 24; ABIs `arm64-v8a` and `x86_64`                     |
| Expo         | A development build (`expo prebuild`, `expo run`); not Expo Go |

## Installation

```bash
npm install @utexo/rgb-sdk-rn @utexo/rgb-sdk-core@1.0.0-beta.15
npm install react-native-get-random-values buffer
cd ios && pod install
```

Set the iOS deployment target in `ios/Podfile` (templates default lower, and `pod install` fails):

```ruby
platform :ios, '16.0'
```

Limit Android to the supported ABIs in `android/gradle.properties` (rgb-lib does not load on `armeabi-v7a` or `x86`):

```properties
reactNativeArchitectures=arm64-v8a,x86_64
```

Load the polyfills at the top of the entry file, before anything imports the SDK:

```ts
// index.js
import 'react-native-get-random-values';
import { Buffer } from 'buffer';
globalThis.Buffer ??= Buffer;
```

Rebuild the app after installing or upgrading: each release pins its native rgb-lib version.

## Quick start

```ts
import { RgbLibRn, generateKeys } from '@utexo/rgb-sdk-rn';
import * as SecureStore from 'expo-secure-store';

// 1. Create a mnemonic once and keep it in secure storage.
const { mnemonic } = await generateKeys('utexo'); // or 'mainnet', 'signet', 'regtest'
await SecureStore.setItemAsync('mnemonic', mnemonic);

// 2. Create the wallet. Each wallet needs its own directory.
const wallet = new RgbLibRn(
  { network: 'utexo', storageDirPath: `${documentDir}/rgb-wallet` },
  () => SecureStore.getItemAsync('mnemonic') // read only when needed
);

// 3. Open it. This makes no network call.
await wallet.init();

// 4. Use it. The first online call connects by itself.
const address = await wallet.getAddress(); // fund it with BTC
const { vanilla } = await wallet.getBtcBalance();
const assets = await wallet.listAssets();

// 5. Close it. The data stays on disk; reopen with a new instance and init().
await wallet.destroy();
```

## Receive RGB assets

Create an invoice and give `invoice` to the sender:

```ts
const { invoice, expirationTimestamp } = await wallet.onchainReceive({
  assetId, // omit to accept any asset
  amount: 100, // omit to accept any amount
  minConfirmations: 1,
  durationSeconds: 86_400,
  // witness: false, // receive on a blinded UTXO of this wallet instead
});

// Same invoice types, as shortcuts:
// await wallet.witnessReceive({ ... }); // = onchainReceive({ witness: true })
// await wallet.blindReceive({ ... });   // = onchainReceive({ witness: false })
```

By default the invoice is a witness invoice: the asset arrives on a new output of the sender's transaction, so the wallet needs no free UTXOs, and the sender pays the fee and that output's sats (`witnessData` in `onchainSend`).

A blinded invoice (`witness: false`) receives on a UTXO of this wallet. Create a few first; this spends a little BTC:

```ts
await wallet.createUtxos({ num: 4, feeRate: 2 });
```

Once the sender has paid, call `refresh()` until the transfer settles:

```ts
await wallet.refresh();
const transfers = await wallet.listTransfers(assetId);
```

## Send RGB assets

```ts
const { txid } = await wallet.onchainSend({
  invoice,
  amount: 100,
  feeRate: 2,
  minConfirmations: 1,
  witnessData: { amountSat: 1000 }, // only for a witness invoice
});
await wallet.refresh(); // settles the transfer after the receiver accepts it
```

As in rgb-lib, `amount` is sent as given, also when the invoice names another amount; leave it out to pay the invoice's. The invoice and its recipient stay as they are. The receiver decides whether it takes another amount: an invoice made with `receiveAmountPolicy: 'Exact'` refuses it, and one with `'AtLeast'` a lower one. A refused transfer becomes `Failed` on `refresh()`, and the SDK does not send it again at the invoice's amount. A `donation: true` send is not checked: any amount goes through. The same holds for each recipient of `onchainSendBatch`.

## Send Bitcoin

```ts
const txid = await wallet.sendBtc({ address, amount: 10_000, feeRate: 2 });
```

## Issue an asset

```ts
const asset = await wallet.issueAssetNia({
  ticker: 'USDT',
  name: 'Tether',
  amounts: [1_000_000],
  precision: 6,
});
```

`issueAssetCfa`, `issueAssetUda` and `issueAssetIfa` issue the other schemas.

NIA and UDA need a `ticker`. For IFA and BFA (`issueAssetBfa`) it is optional: an asset issued without one lists with `ticker: null`, and `getAssetMetadata()` gives `ticker: null` for it and for CFA. A ticker has 1 to 16 Unicode characters, in any case.

## Back up and restore

The mnemonic recovers bitcoin only. RGB assets also need the wallet's data (contracts and transfer history), so make an encrypted backup after each transfer:

```ts
await wallet.exportBackupToFile({ filePath, password });
```

To keep the backup yourself (your own storage or server), take it as bytes. It works offline:

```ts
const bytes = await wallet.exportBackup({ password }); // Uint8Array
```

Write the bytes to a file to restore them.

To restore, unpack the backup into a new, empty directory before `init()`, then open the wallet there with the same mnemonic:

```ts
import { restoreBackupFromFile } from '@utexo/rgb-sdk-rn';

await restoreBackupFromFile({ filePath, password, dataDir: storageDirPath });
```

A backup restores only with this engine; backups made by other engines do not open here. The earlier names `createBackup({ backupPath })` and `restoreFromBackup({ backupFilePath })` still work and are deprecated.

### Cloud backup (VSS)

The wallet can also keep its backup on a VSS server, in addition to local backups. The mnemonic restores keys and bitcoin, not RGB state, so upload after each operation that changes the wallet:

```ts
await wallet.backupToVss(); // the new server version
const info = await wallet.getVssBackupInfo();
// { backupExists, serverVersion, knownVersion, backupRequired, lastBackupError, legacyBackup }
await wallet.getVssBackupInfo({ offline: true }); // the local part only, no server call
```

On a new device, restore first: open the wallet with the same mnemonic, then restore before anything connects it or changes it:

```ts
await wallet.init();
await wallet.restoreFromVss(); // { overwrite: true } replaces a wallet that has local data
```

- **A new device restores first.** A wallet used before its restore is a new, empty one: it does not know the RGB assets of the mnemonic's UTXOs, and could spend them as plain bitcoin or use them as seals. Its uploads conflict with the backup (see below).
- **When to upload.** Blinding secrets of receive invoices, outgoing transitions (change), and received and issued contracts live only in the wallet. Call `backupToVss()` after `blindReceive`/`witnessReceive`, issuance, `inflate`, `burn`, a send (`onchainSend`, `sendBtc`, the `beginEnd` flows), `refresh`/`refreshTransfers`, `createUtxos`, and whenever `getVssBackupInfo()` says `backupRequired`. An upload sends the whole backup, so batch operations where you can. rgb-lib also counts `getAddress()` as a change, even when it returns the same address, so `backupRequired` is often true after it.
- **One writer per backup.** `backupToVss()` replaces only the version this wallet last uploaded or restored (`knownVersion`). When the server has another one (a new install that has not restored, or another install that uploaded since), it rejects with `VSS_VERSION_CONFLICT` and the server copy stays. The wallet keeps working, but its new changes are not backed up: tell the user, and let them decide which state to keep. Retrying does not help.
  - Another install holds the newer state: `restoreFromVss({ overwrite: true })`. The local wallet is not deleted: native keeps it as `<storageDirPath>/<masterFingerprint>.vss-replaced-<time>`; delete it once the restored wallet is checked.
  - This wallet's state is the one to keep (its only install lost track of the server version, for example after a restore from a backup file): read `serverVersion` with `getVssBackupInfo()` and call `backupToVss({ replaceVersion: serverVersion })`. It still conflicts if the server moved on meanwhile. This is a user decision, never an automatic retry: it overwrites what another install uploaded.
- A lost response is not a conflict: call `backupToVss()` again, and the wallet recognizes its own upload.
- **Secrets** come from the 64-byte BIP-39 seed of the mnemonic, as in `wdk-wallet-rgb`, so one mnemonic gives the same key in both: the signing key is `HMAC-SHA256("utexo-vss-signing-key-v1", seed)`, the backup password the hex of `HMAC-SHA256("utexo-vss-backup-password-v1", seed)`. The store is `wallet_<masterFingerprint>_<network>_<witnessVersion>_rn` (for example `wallet_73c5da0a_utexo_taproot_rn`): each network and witness version has its own, apart from the web wallet's. A watch-only wallet cannot use VSS (`UNSUPPORTED_CAPABILITY`).
- **Backups made up to 1.0.0-beta.45** used a key and password derived from the mnemonic text. The server keeps each key's data apart, so they stay in the same store, and the wallet still reads them: `restoreFromVss()` restores the seed-key backup, or, if there is none, the old one; `getVssBackupInfo()` then reports the old one with `legacyBackup: true`. The first `backupToVss()` with the seed key runs only if this wallet uploaded or restored the old backup's current version (an existing install moves to the new key on its next upload). Otherwise it rejects with `VSS_VERSION_CONFLICT`, so a new seed-key backup never hides an old one that has state this wallet lacks: restore first. `replaceVersion` (the user's decision) lifts this; the old backup then stays on the server, unused.
- **An explicit `vss: { serverUrl, storeId, signingKey }`** keeps the given key, and its backup password is still derived from the mnemonic text, as up to 1.0.0-beta.45. Such a backup does not restore from the seed or the mnemonic alone: the app must keep the signing key. There is no legacy lookup with it.
- **`backupRequired`** is `true` when the wallet changed since its last VSS upload, an upload failed or did not complete, the server has no copy, or it holds a version this wallet did not upload or restore (`serverVersion !== knownVersion`). A local backup (`exportBackup`, `exportBackupToFile`, `createBackup`) resets rgb-lib's own flag but not this: it records the change as a due upload first. `lastBackupError` is the error of the last failed upload, kept on disk across restarts and cleared by a successful upload or a restore. With `{ offline: true }`, `backupExists` and `serverVersion` are `null` and the server checks are left out.
- The upload is the wallet's encrypted backup, encrypted again with the VSS key, as one value in one request. It restores only with this engine, not with `@utexo/rgb-sdk-web`. A backup over 256 MB is refused. `getVssBackupInfo()` downloads the stored backup to read its version (and, when there is no seed-key backup, the old one's).
- `restoreFromVss()` works only after `init()` and before the wallet connects (`WALLET_INVALID_STATE`). Without `overwrite: true` it refuses a wallet that already has assets, transfers, UTXOs or transactions. If the restore fails, or the restored wallet does not open (`INVALID_BACKUP`), the previous wallet stays in place. Once the restored wallet opens, a previous wallet that had assets, transfers, UTXOs or transactions is kept as `<masterFingerprint>.vss-replaced-<time>` in `storageDirPath`; the empty wallet `init()` made on a new device is deleted. Kept wallets do not count as data in the directory: a file restore (`restoreBackupFromFile`) into it still works.
- The default server is UTEXO's dev server, `https://dev.vss-server.mint.utexo.com/vss`, on `mainnet` too, until there is a production one. Do not keep your only backup there. Set `vssUrl` for another one, or `vssUrl: null` to turn VSS off. On `regtest` and `signet_custom`, VSS is off unless `vssUrl` or `vss` is set.
- Construction and `init()` make no VSS call; nothing is uploaded automatically.

## Configuration

Each network except `regtest` and `signet_custom` has default endpoints. Override them in the constructor, or per call with `goOnline(params)`, which takes the same fields:

```ts
const wallet = new RgbLibRn(
  {
    network: 'utexo',
    storageDirPath,
    indexerUrl: 'https://esplora.example.com', // Esplora (https://) or Electrum (tcp://, ssl://)
    proxyEndpoint: 'rpcs://proxy.example.com/json-rpc',
    evmRpcUrls: { '42161': 'https://arb1.arbitrum.io/rpc' },
  },
  keys
);
```

| Option                   | Default                                | Notes                                                            |
| ------------------------ | -------------------------------------- | ---------------------------------------------------------------- |
| `indexerUrl` / `indexer` | `DEFAULT_INDEXER_URLS[network]`        | `indexer` also accepts `bitcoind` with credentials               |
| `proxyEndpoint`          | `DEFAULT_TRANSPORT_ENDPOINTS[network]` | RGB proxy, protocol 1.0                                          |
| `evmRpcUrls`             | none                                   | Needed to receive BFA assets minted on an EVM chain, by chain ID |
| `evmMintLockBlocks`      | `{ min: 1200, max: 28800 }` per chain  | Mint lock window the wallet accepts, in blocks of that chain     |
| `proxyAuthKeys`          | none                                   | Proxy endpoint → 32-byte hex key                                 |

For `regtest` and `signet_custom`, set the indexer and proxy in the constructor, or call `goOnline(params)` first.

`signet_custom` is a signet with its own challenge (rgb-lib's `SignetCustom`). Keys and addresses are the same as on `signet`, but its RGB invoices and assets are separate from those of `signet` and `utexo`. There is no challenge setting, and every signet has the same genesis block, so rgb-lib cannot tell one custom signet from another: check the indexer URL, and use a separate `storageDirPath` for each.

Wallet options are set in the constructor only:

| Option                  | Default     | Notes                                                                                                                                                                                                                                                                                          |
| ----------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `witnessVersion`        | `'taproot'` | Or `'segwit-v0'`                                                                                                                                                                                                                                                                               |
| `maxAllocationsPerUtxo` | `5`         |                                                                                                                                                                                                                                                                                                |
| `reuseAddresses`        | wallet's    | rgb-lib's `addressReuseVanilla`: `getAddress()` returns one address, and `rotateVanillaAddress()` rejects. Fixed when the wallet is created (`false` for a new wallet when omitted). Omitted, the wallet opens with its own value; given, another value rejects with `WALLET_SETTING_MISMATCH` |
| `reuseColoredAddresses` | wallet's    | rgb-lib's `addressReuseColoredAuto`. Fixed when the wallet is created, like `reuseAddresses`                                                                                                                                                                                                   |
| `vssUrl`                | UTEXO       | VSS backup server; UTEXO's dev server by default (see [Cloud backup](#cloud-backup-vss)), off on `regtest` and `signet_custom`; `null` turns VSS off                                                                                                                                           |
| `vss`                   | derived     | An explicit VSS identity `{ serverUrl, storeId, signingKey }` instead of the one derived from the seed; not with `vssUrl`. Its backups do not restore from the mnemonic alone (see [Cloud backup](#cloud-backup-vss))                                                                          |
| `allowRecklessSchemas`  | `false`     | rgb-lib's setting. rgb-lib does not allow IFA and BFA on `mainnet`, so with `false` a mainnet wallet opens with NIA, UDA and CFA only and the IFA and BFA operations reject with `UNSUPPORTED_CAPABILITY`. `true` opens it with every schema. Other networks always have every schema          |

The second constructor argument is the keys: a mnemonic string, a sync or async reader, an object with `getMnemonic()`, or account public keys alone for a watch-only wallet.

## API

All methods are async except `getNetwork()`, `isDisposed()` and the `capabilities` getter. Parameter and result types are exported from the package.

**Lifecycle**

| Method              | Description                                                                      |
| ------------------- | -------------------------------------------------------------------------------- |
| `init()`            | Opens the wallet directory. No network call                                      |
| `goOnline(params?)` | Connects to the indexer and proxy. Optional: the first online call connects      |
| `shutdown()`        | Closes the session; the same instance can be reopened                            |
| `reinit(params?)`   | Reopens after `shutdown()`; with `params`, also connects                         |
| `destroy()`         | Closes the session for good; create a new instance to reopen                     |
| `isDisposed()`      | Whether `destroy()` was called                                                   |
| `capabilities`      | What this wallet can do, for example `canSignTransactions` (false if watch-only) |

**Network**

| Method                 | Description                                                 |
| ---------------------- | ----------------------------------------------------------- |
| `getNetwork()`         | The configured network                                      |
| `getNetworkInfo()`     | Network, and block height when the native build reports it  |
| `getWalletIdentity()`  | Stable wallet ID, protocol and network                      |
| `checkIndexerUrl(url)` | Detects the indexer protocol behind a URL before you use it |

**Bitcoin**

| Method                    | Description                                                                             |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `getAddress()`            | The current BTC receive address                                                         |
| `rotateVanillaAddress()`  | A new BTC receive address                                                               |
| `getBtcBalance(options?)` | Vanilla and colored BTC balances                                                        |
| `listUnspents(options?)`  | The wallet's UTXOs with their RGB allocations                                           |
| `createUtxos(params)`     | Creates UTXOs to receive RGB assets on                                                  |
| `sendBtc(params)`         | Sends BTC; returns the txid                                                             |
| `estimateFeeRate(blocks)` | Fee rate for confirmation within `blocks`                                               |
| `drainTo(params)`         | Sends every UTXO to an address; destroys the RGB assets, so needs `destroyAssets: true` |

**RGB assets**

| Method                                                             | Description                              |
| ------------------------------------------------------------------ | ---------------------------------------- |
| `listAssets(options?)`                                             | Assets the wallet holds, by schema       |
| `getAssetBalance(assetId)`                                         | Settled, future and spendable balance    |
| `getAssetMetadata(assetId)`                                        | Contract metadata of one asset           |
| `issueAssetNia`, `issueAssetCfa`, `issueAssetUda`, `issueAssetIfa` | Issues an asset of that schema           |
| `inflate(params)`                                                  | Issues more of an inflatable (IFA) asset |

**Receive and send**

| Method                      | Description                                                           |
| --------------------------- | --------------------------------------------------------------------- |
| `onchainReceive(params)`    | Creates an invoice; witness by default (`witness: false` for blinded) |
| `witnessReceive(params)`    | Creates a witness invoice                                             |
| `blindReceive(params)`      | Creates a blinded invoice                                             |
| `decodeRGBInvoice(params)`  | Reads an invoice's asset, amount, recipient and expiry                |
| `onchainSend(params)`       | Pays an invoice; returns the txid                                     |
| `onchainSendBatch(request)` | Pays several invoices in one transaction                              |

**History**

| Method                         | Description                                      |
| ------------------------------ | ------------------------------------------------ |
| `listTransfers(assetId?)`      | RGB transfers, for one asset or all              |
| `listTransfersByTxid(txid)`    | RGB transfers of one Bitcoin transaction         |
| `listTransactions(options?)`   | The wallet's Bitcoin transactions                |
| `listTransactionsByTxid(txid)` | One Bitcoin transaction, if the wallet has it    |
| `refresh(options?)`            | Advances pending transfers; returns what changed |
| `syncWallet()`                 | Syncs the wallet with the indexer                |
| `failTransfers(params)`        | Marks pending transfers as failed                |
| `deleteTransfers(params?)`     | Removes failed transfers from the local database |

**Backup and BFA**

| Method                                   | Description                                                  |
| ---------------------------------------- | ------------------------------------------------------------ |
| `exportBackupToFile(params)`             | Writes an encrypted backup file                              |
| `exportBackup(params)`                   | The same encrypted backup as bytes                           |
| `restoreBackupFromFile(params)`          | Function export: unpacks a backup into an empty directory    |
| `backupToVss({ replaceVersion? })`       | Uploads the encrypted backup to VSS; returns the version     |
| `restoreFromVss(options?)`               | Replaces the wallet with its VSS backup, before connecting   |
| `getVssBackupInfo({ offline? })`         | Whether the server has a backup, its version, and the flags  |
| `getBfaCapabilities()`                   | Whether this build and wallet can burn and read consignments |
| `burn(params)`                           | Burns RGB assets                                             |
| `getConsignment(assetId, txid)`          | A transfer's consignment as a string                         |
| `getConsignmentPath(assetId, txid)`      | A transfer's consignment as a local file                     |
| `getReceivedMint(recipientId, options?)` | The checked BFA mint for a recipient ID, or `undefined`      |

`getReceivedMint` returns the terms the EVM lock of a received BFA mint has to match (`assetId`, read from the consignment rgb-lib checked, `opid`, `lockId`, `amount`, `beforeBlock`, `evmChainId`, `bridgeContract`; integers as decimal strings). Pass `{ refreshIncoming: true }` to refresh pending incoming transfers first.

**Prepare, approve and submit**

`burn()`, `onchainSend()` and the other one-step methods sign and submit in one call. `wallet.beginEnd` splits them, so an app can show the exact transaction and fee first:

```ts
const begun = await wallet.beginEnd.burnBegin(params);
// Show begun.fee, begun.vbytes and begun.txid. If declined:
// await wallet.failTransfers({ batchTransferIdx: begun.batchTransferIdx });
const signedPsbt = await wallet.psbt!.signPsbt(begun.psbt);
// Store signedPsbt durably, then submit.
const result = await wallet.beginEnd.burnEnd({ signedPsbt });
```

`onchainSendBegin` and `onchainSendBatchBegin` return `{ psbt, batchTransferIdx }` the same way.

After an interruption, call `burnEnd`, `onchainSendEnd` or `inflateEnd` again with the same signed PSBT: it resolves with the result if the operation was already submitted. That result has no `entropy`, which the wallet does not keep; the first end's result has it. `wallet.psbt` is `undefined` on a watch-only wallet, which signs elsewhere and can still use `beginEnd`.

`sendBtcBegin` and `createUtxosBegin` reserve their BTC inputs until their end step. `failTransfers` does not release them. If the user declines, use `abortPendingVanillaTx`:

```ts
import { getPsbtTxid } from '@utexo/rgb-sdk-core';

const psbt = await wallet.beginEnd.sendBtcBegin({ address, amount, feeRate });
const txid = getPsbtTxid(psbt); // keep it with this review
// If declined before signing:
await wallet.beginEnd.abortPendingVanillaTx(txid);
```

`listPendingVanillaTxs()` returns the `txid` and `type` of every such operation, also after a restart. Both methods work offline. Aborting does not invalidate a signed PSBT: anyone who has it can still broadcast it. Abort only if the PSBT was never signed, or every signed copy is gone. If an end step fails with an unclear result, do not abort: the transaction may be on the network. Call the end step again with the same signed PSBT, or check the transaction's status. Do not abort everything on startup either, as another review may still be open.

Aliases kept for the shared contract and older code: `initialize` (`init`), `unlock` (`goOnline`), `dispose` (`destroy`), `refreshWallet` (`refresh` without a result), `refreshTransfers(skipSync?)` (`refresh`) and `listOnchainTransfers` (`listTransfers`).

## Error handling

Every wallet method rejects with an engine error that has a stable `code`. Check it with `isEngineError`:

```ts
import { isEngineError } from '@utexo/rgb-sdk-core';

try {
  await wallet.onchainSend({ invoice, amount: 100, feeRate: 2 });
} catch (error) {
  if (isEngineError(error, 'INSUFFICIENT_FUNDS')) {
    // fund the wallet or create UTXOs
  } else if (isEngineError(error)) {
    console.warn(error.code, error.operation, error.cause);
  } else {
    throw error;
  }
}
```

| Code                                       | Meaning                                                                                   |
| ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `INVALID_PARAMS`, `INVALID_AMOUNT`         | A call's parameter or amount is invalid                                                   |
| `INVALID_CONFIG`                           | The wallet configuration is invalid                                                       |
| `WALLET_SETTING_MISMATCH`                  | A given option differs from the wallet's own (`setting`, `expected`, `provided`); omit it |
| `INSUFFICIENT_FUNDS`                       | Not enough BTC, free UTXOs or asset balance                                               |
| `ASSET_NOT_FOUND`                          | The wallet does not hold this asset                                                       |
| `WALLET_NOT_INITIALIZED`, `WALLET_OFFLINE` | Call `init()` first; on `regtest` and `signet_custom`, configure endpoints                |
| `WALLET_STORAGE_IN_USE`                    | The directory is open in another session or belongs to another wallet                     |
| `WALLET_STORAGE_NOT_EMPTY`                 | The directory holds other files; use a separate empty one                                 |
| `WALLET_INVALID_STATE`                     | The call is not allowed in the current lifecycle state                                    |
| `WALLET_DISPOSED`                          | `destroy()` was called; create a new instance                                             |
| `INVALID_AMOUNT`, `AMOUNT_OVERFLOW`        | An amount is invalid, or a native value does not fit the number field                     |
| `KEYS_UNAVAILABLE`                         | The mnemonic reader failed; see `cause`                                                   |
| `UNSUPPORTED_CAPABILITY`                   | Not possible here, for example sending from a watch-only wallet                           |
| `NATIVE_ERROR`                             | rgb-lib rejected the call; `cause.code` is `RGB_LIB_<Variant>` (below)                    |
| `SEND_CANCELLED`                           | The send can never complete; begin a new one                                              |
| `VSS_BACKUP_NOT_FOUND`                     | The VSS server has no backup for this wallet                                              |
| `VSS_VERSION_CONFLICT`                     | The server has a backup version this wallet does not know; see VSS                        |
| `VSS_AUTH`, `VSS_NETWORK`, `VSS_ERROR`     | The VSS server refused the key, could not be reached, or failed                           |
| `INVALID_BACKUP`                           | The backup does not decrypt or restore; the wallet is unchanged                           |

For `NATIVE_ERROR`, `cause.code` is `RGB_LIB_` and the rgb-lib error variant, spelled exactly as rgb-lib spells it (`RGB_LIB_RecipientIDDuplicated`), not as the native bindings spell it. For example:

- `RGB_LIB_UnknownTransfer`: the end step's PSBT is of no operation this wallet began, or its failed batch was deleted. Nothing was broadcast.
- `RGB_LIB_CannotEndTransfer`: the transfer is no longer waiting for its end step, for example a send failed with `failTransfers()`. A repeated end of a send that already succeeded returns its result instead.
- `RGB_LIB_UnknownRgbSchema`: a consignment or fascia of an asset schema this rgb-lib does not know, such as an IFA or BFA of rgb-lib 0.3.0-beta.8 or earlier (see the CHANGELOG). During `refresh()` such an incoming transfer stays pending instead.

Prefer `isEngineError` to `instanceof`: it also works when the app bundles two copies of the SDK.

## Troubleshooting

**`required a higher minimum deployment target`** during `pod install`: set `platform :ios, '16.0'` in `ios/Podfile`.

**`pod install` asks you to run `npm run bindings:rgb-lib`**: the iOS frameworks are downloaded during `npm install`. If that ran offline, run the command in `node_modules/@utexo/rgb-sdk-rn`, then `pod install` again.

**`NATIVE_BACKEND_UNAVAILABLE`**: the native module is not in the app. Rebuild it after installing (`pod install` on iOS), and check that the New Architecture is enabled.

**`NATIVE_VERSION_MISMATCH`**: the JavaScript bundle and the native build come from different versions of this package. Rebuild the app.

**`generateKeys()` rejects with `CRYPTO_ERROR`**: the polyfills are missing or load too late. Import them at the top of the entry file (see Installation).

**A BFA transfer stays pending** and the rgb-lib log says `no EVM RPC URL configured for chain ID …`: add that chain to `evmRpcUrls`, then call `refresh()`.

## Related packages

- [`@utexo/rgb-sdk`](https://github.com/UTEXO-Protocol/rgb-sdk): the `UTEXOWallet` facade and the WebRGB provider for dApps.
- [`@utexo/rgb-sdk-core`](https://github.com/UTEXO-Protocol/rgb-sdk-core): shared types, errors and key helpers.
- [`@utexo/rgb-sdk-web`](https://github.com/UTEXO-Protocol/rgb-sdk-web): the browser engine with the same API.

## License

[MIT](LICENSE)
