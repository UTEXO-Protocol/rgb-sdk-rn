# Changelog

## 1.0.0-beta.46 (unreleased)

Needs `@utexo/rgb-sdk-core` 1.0.0-beta.13 (engine contract v2).

**changed**

- Native rgb-lib is upstream rgb-lib 0.3.0-beta.8 (rgb-lib `5006b038`) on both platforms: Android uses rgb-lib-kotlin 0.3.0-beta.8.1 (`org.rgbtools:rgb-lib-android`; 0.3.0-beta.8 could not open any wallet on Android, `try_lock() not supported`), iOS rgb-lib-swift 0.3.0-beta.8 (it was the UTEXO build `0.3.0-beta.7-upstream-dev-bfa.8-bfa`). The iOS installer downloads the release's `rgb_libFFI.xcframework` and the `RgbLib.swift` of its commit, each checked against its SHA-256 in the manifest. Wallets are migrated when they first open and may not open with an older SDK afterwards. The native bridge version is now 12 (it was 11): run `npm run bindings:rgb-lib` and `pod install`, and rebuild the app.
- The default `mainnet` indexer is `ssl://electrum.iriswallet.com:50003` (was `ssl://electrs-01.utexo.com:50002`, which accepted no connections).
- **Breaking:** the engine implements core's engine contract v2 (`contractVersion` is `'2'`); it needs `@utexo/rgb-sdk-core` with contract v2.
- **Breaking:** RGB amounts are `bigint` in every result (`getAssetBalance`, `listAssets`, transfers, assignments, received mints, asset metadata supplies). Transfer `amountBaseUnits` is removed: `amount` is the exact `bigint`. RGB amount inputs take core's `AmountInput` (`number`, `bigint` or a decimal string) up to u64::MAX; an invalid one rejects with `INVALID_AMOUNT` (core's `InvalidAmountError`, naming the field) before any native call. `AMOUNT_OVERFLOW` no longer applies to RGB amounts. Sat amounts (`getBtcBalance`, `SatBalance`) stay `number`.
- **Breaking:** `reuseAddresses` is rgb-lib's `addressReuseVanilla`: with it, `getAddress()` returns one address, and `rotateVanillaAddress()` rejects with `UNSUPPORTED_CAPABILITY`. The SDK's own cached address is gone. New `reuseColoredAddresses` is rgb-lib's `addressReuseColoredAuto`. rgb-lib records both when it creates the wallet (a new wallet gets `false` for an omitted one) and never changes them.
  - Omitted, each opens the wallet with the value it was created with, also after a file or VSS restore. Wallets created by earlier versions have both off.
  - Given, it is strict: a wallet created with another value rejects on open with `WALLET_SETTING_MISMATCH` (core's `WalletSettingMismatchError`: `setting` is the option name, `reuseAddresses` or `reuseColoredAddresses`, with the wallet's `expected` value and the `provided` one, as `'true'`/`'false'`). rgb-lib refuses before it changes anything, so the wallet opens again without the option.
  - `restoreFromVss()` of a backup whose wallet has other values than the ones given rejects with `WALLET_SETTING_MISMATCH` and keeps the previous wallet; any other restored wallet that does not open is `INVALID_BACKUP` with the native error as its cause.
  - Migration: an app that passed `reuseAddresses: true` for wallets created by an earlier version (which have it off) gets `WALLET_SETTING_MISMATCH`: stop passing it, or omit both options to open every wallet with its own values.
- **Breaking:** `drainTo(params)` is core's v2 drain: rgb-lib's `drainTo`, which spends every UTXO, colored ones included, and so destroys the wallet's RGB assets. It requires `destroyAssets: true` (a missing flag rejects with `INVALID_PARAMS` before any native call). `beginEnd.drainToBegin` and `beginEnd.drainToEnd` are the two-step form.
- `refresh(options)` takes core's `RefreshOptions`: `assetId` refreshes one asset, `filter` limits it to transfers in the given direction and status (rgb-lib's four: `WaitingCounterparty`, `WaitingSafeHeight`, `WaitingBroadcast`, `WaitingConfirmations`). Every filter error names the field `filter`.
- Receives (`blindReceive`, `witnessReceive`, `onchainReceive`) take `expirationTimestamp` (Unix seconds, in the future; it wins over `durationSeconds`) and `transportEndpoints` (exactly one, rgb-lib's limit; replaces the wallet's proxy for this invoice; not with `outOfBand`). An expiry rgb-lib would refuse (in the past, or more than 10 years ahead), an empty or longer endpoint list and other bad receive options reject with `INVALID_PARAMS` before any native call.
- `issueAssetIfa` takes `linkRight`, `linkedFromContract` and `skipContractChecks`, passed to rgb-lib.
- Sending a UDA on an invoice that names no assignment sends it as `NonFungible`; the amount must be 1 or absent.
- `onchainSend` and `beginEnd.onchainSendBegin` read the invoice first and refuse one without a transport endpoint with `UNSUPPORTED_CAPABILITY` unless `outOfBand: true` is passed: rgb-lib 0.3.0-beta.8 would pay it out of band and keep the assets locked until `provideOutOfBandAck`. An invalid invoice now rejects with `INVALID_PARAMS` before anything is sent.
- **Breaking:** `beginEnd.onchainSendBegin` and `beginEnd.onchainSendBatchBegin` return core's `OnchainSendBeginResult`, `{ psbt, batchTransferIdx }` (rgb-lib's `SendBeginResult`), instead of the PSBT string: pass `batchTransferIdx` to `failTransfers` when the user declines.
- Sends (`onchainSend`, `onchainSendBatch` and their begin steps) check every recipient before connecting, with `INVALID_PARAMS` (as `RgbLibWeb`): the invoice's network, an amount the invoice does not take (another amount than a fungible invoice's, an amount on a non-fungible one, none on a blank one, other than 1 for a UDA), an invoice that expires within 15 minutes when no `expirationTimestamp` is given, and an `expirationTimestamp` rgb-lib would refuse (less than 5 minutes or more than 10 years ahead, or later than 10 minutes before an invoice expires, unless `donation`). They rejected with `INVALID_CONFIG` from native, after connecting. `onchainSend` takes `donation`.
- Bad per-call parameters (integers such as `minConfirmations`, `quota`, `durationSeconds`, `batchTransferIdx`) reject with `INVALID_PARAMS`; they were `INVALID_CONFIG`, which now means wallet configuration only. The native bridge also reports bad parameters as `INVALID_PARAMS`.
- `deleteTransfers({ batchTransferIdx })` accepts 0, as `RgbLibWeb`.
- `getReceivedMint()` rejects with `NATIVE_ERROR` when several mints pay one recipient (an invoice with a `quota` above 1), as `RgbLibWeb` does.
- VSS backups use secrets derived from the 64-byte BIP-39 seed of the mnemonic, with the domains of `wdk-wallet-rgb`: the signing key is `HMAC-SHA256("utexo-vss-signing-key-v1", seed)` and the backup password the hex of `HMAC-SHA256("utexo-vss-backup-password-v1", seed)`. The store id does not change. Backups made with the earlier phrase-derived key stay readable: `restoreFromVss()` restores one when there is no seed-key backup, and `getVssBackupInfo()` reports it with `legacyBackup: true`. An existing install that made the last old backup moves to the new key on its next `backupToVss()`; a wallet that did not upload or restore the old backup's current version gets `VSS_VERSION_CONFLICT` until it restores (or the user passes `replaceVersion`). An explicit `vss: { serverUrl, storeId, signingKey }` keeps its key and its phrase-derived password; such a backup does not restore from the mnemonic alone.
- File backups (`exportBackup`, `exportBackupToFile`, `createBackup`) no longer hide a due VSS upload: they record it before rgb-lib clears its flag, and an upload clears it only if no such mark came while it ran.
- `getVssBackupInfo()` also returns `knownVersion` (the server version this wallet last uploaded or restored) and `legacyBackup`, and `backupRequired` is also true when the server has no copy or holds another version than `knownVersion`. `getVssBackupInfo({ offline: true })` answers from the local state, without a server call. `lastBackupError` is kept on disk across restarts, until an upload succeeds.
- `restoreFromVss()` keeps the wallet it replaced as `<storageDirPath>/<masterFingerprint>.vss-replaced-<time>` once the restored wallet opens, when that wallet had assets, transfers, UTXOs or transactions; it was deleted. The empty wallet of a new device is still deleted. The app deletes kept wallets when they are no longer needed; they do not block a file restore or a new wallet in that directory. `restoreBackupBytes` takes a `keepReplaced` flag, and the native bridge version is now 11 (it was 10): rebuild the app.

**added**

- `onchainSendBatch(request)` and `beginEnd.onchainSendBatchBegin(request)` (ended by `onchainSendEnd`): one transaction paying several invoices (core's `OnchainSendBatchRequestModel`). Every invoice needs a transport endpoint (`UNSUPPORTED_CAPABILITY`); duplicate recipients, an asset that does not match the invoice and the send checks above reject with `INVALID_PARAMS` before connecting.
- Exports from core: `findWalletSettingMismatch`, `InvalidAmountError`, `InvalidParamsError` and the types `WalletSettingMismatchError`, `AddressReuseOptions`, `AmountInput`, `OnchainSendBeginResult`, `RefreshFilterStatus`. `WalletSettingMismatch` is the engine's error class (a `WalletBackendError` with `setting`, `expected`, `provided`).
- `backupToVss({ replaceVersion })`: after a `VSS_VERSION_CONFLICT`, uploads over the server version from `getVssBackupInfo()`, when the user decides this wallet's state is the one to keep. A positive integer; the upload still conflicts if the server holds another version.
- Types `RgbLibRnVssBackupInfo`, `RgbLibRnOfflineVssBackupInfo` and `RgbLibRnVssBackupOptions`.
- rgb-lib 0.3.0-beta.8 receive options on `blindReceive`, `witnessReceive` and `onchainReceive`, with `RgbLibWeb`'s names and checks (type `RgbLibRnReceiveOptions`): `receiveAmountPolicy` (`Whatever`, the default and the earlier behaviour, `Exact` or `AtLeast`; the last two need an `amount`), `encryption` (`Required`, `Unsupported`, `Optional`; default rgb-lib's `Required`), `quota` (transfers the invoice takes, default 1) and, on a witness receive, `address` (reuse an earlier witness receive's address; this links the payments on-chain). A witness receive returns its `address`.
- `exportContract(assetId)` returns `{ contract, media }` as bytes, and `importContract(contract, { media })` (bytes or base64) makes an asset known to another wallet without a consignment, as on `RgbLibWeb`. Types `RgbLibRnExportedContract`, `RgbLibRnImportContractOptions`.
- Error code `SEND_CANCELLED`: `onchainSendEnd` of a send whose earlier end failed to post its consignment (the sender proxy revoked the signed TX, so it can never complete). The end releases the inputs `onchainSendBegin` reserved, or its message says to call `failTransfers`. Begin a new send. It was `NATIVE_ERROR`.
- The rest of rgb-lib 0.3.0-beta.8 that `RgbLibWeb` has, with its names, checks and result shapes:
  - Without a wallet, as static methods: `RgbLibRn.inspectConsignment(consignment, { bundleFilter })` (what a consignment holds, with no network), `RgbLibRn.validateConsignment(consignment, { network, indexer | indexerUrl, evmRpcUrls, minConfirmations, txid, expectedAssetId, inspect })` (a consignment that is not valid, not for `expectedAssetId` or without the `txid` witness resolves with `valid: false` and an `error` reason), `RgbLibRn.fillSpvProofs(consignment, { network, indexer | indexerUrl })` and `RgbLibRn.checkProxyUrl(proxyUrl)`. Consignments are bytes or the base64 of `getConsignment()`. The indexer defaults to the network's, as for the wallet; regtest needs one. `checkProxyUrl` asks the proxy for `server.info` from JavaScript, as rgb-lib's `check_proxy_url` does (UniFFI does not export it).
  - Out of band: `outOfBand: true` on a receive makes an invoice with no transport endpoint and needs no connection; on `onchainSend` and `beginEnd.onchainSendBegin` it pays such an invoice. `provideOutOfBandConsignment(consignment, { media })` (receiver) and `provideOutOfBandAck(recipientId)` (sender) complete the transfer.
  - `issueAssetBfa(params)` (mainnet needs `allowRecklessSchemas`), `link`, `linkBegin` and `linkEnd` (link an IFA or BFA asset to another contract).
  - `inspectPsbt(psbt)`, `getDescriptors()` (the descriptors of a wallet with a mnemonic hold its private keys).
  - Types: `WalletRgbLibOnly`, `RgbLibRnSendOptions`, `RgbLibRnOutOfBandConsignmentOptions`, `RgbLibRnIssueAssetBfaParams`, `RgbLibRnPsbtInspection`, `RgbLibRnWalletDescriptors`, `RgbLibRnLinkParams`, `RgbLibRnLinkBeginResult` and the consignment types of `RgbLibWeb` (`ConsignmentInspection`, `ConsignmentValidationResult`, `ValidateConsignmentParams`, `SpvProofFill` and the rest).

## 1.0.0-beta.45 (2026-12-01)

**changed**

- The default `signet` endpoints (public signet) are now the indexer `ssl://stage.electrs-signet.mint.utexo.com:60602` (it was `ssl://electrum.iriswallet.com:50033`) and the proxy `rpcs://sandbox.rgb-proxy.utexo.com/json-rpc`. The old proxy, `rpcs://staging.rgb-proxy.utexo.com/json-rpc`, no longer works: receives that used it failed with `RGB_LIB_NoValidTransportEndpoint`. Existing signet wallets that use the defaults switch to the new endpoints, for new invoices too. An invoice created earlier keeps its own proxy. Explicit endpoints and the other networks do not change. No native rebuild is needed.
- The default VSS server is now UTEXO's dev server, `https://dev.vss-server.mint.utexo.com/vss`, on every network with a default, mainnet included, until there is a production one. The old default, core's `DEFAULT_VSS_SERVER_URL` (`https://vss-server.utexo.com/vss`), does not resolve. Do not keep your only backup on the dev server. Backups are not moved between servers: after the update, call `backupToVss()` again. To use an older backup on another server, set `vssUrl` to that server. VSS stays off by default on `regtest` and `signet_custom`.

## 1.0.0-beta.44 (2026-12-01)

Needs `@utexo/rgb-sdk-core` 1.0.0-beta.12.

**added**

- VSS cloud backup (core's `VssBackupApi`, `VssRestoreApi`, `VssBackupInfoApi`), alongside local backups. The methods are the same as `RgbLibWeb`'s; uploads are explicit only, and a backup restores only with this engine.
  - `backupToVss()` uploads the wallet's encrypted backup and returns the new server version. It replaces only the version this wallet last uploaded or restored, and rejects with `VSS_VERSION_CONFLICT` otherwise, so a new install that has not restored, or one behind the server, cannot overwrite the backup. The known version is kept on disk with the wallet: a VSS restore sets it, a rolled back restore brings the previous one back, and a restore from a local backup clears it. An upload whose response was lost is recognized by the next one.
  - `restoreFromVss({ overwrite? })` replaces the wallet with the server copy, after `init()` and before the wallet connects (`WALLET_INVALID_STATE` otherwise). It refuses a wallet with local data unless `overwrite: true`. The previous wallet is kept until the restored one opens: a failed restore, or a restored wallet that does not open (`INVALID_BACKUP`), keeps it, also when the app is killed during the restore.
  - `getVssBackupInfo()` returns `backupExists`, `serverVersion`, `backupRequired` and `lastBackupError`. `backupRequired` is rgb-lib's flag (a local `exportBackup()` also resets it), or a `backupToVss()` that did not complete, which is kept on disk across restarts.
  - The VSS key comes from the mnemonic (core's derivation). The store is `wallet_<masterFingerprint>_<network>_<witnessVersion>_rn`, so wallets of one mnemonic on other networks or witness versions keep their own backups, apart from the web wallet's `wallet_<masterFingerprint>`. The backup password is derived from the mnemonic as well, so the mnemonic alone restores. Watch-only wallets reject with `UNSUPPORTED_CAPABILITY`.
  - Encryption (HKDF-SHA256 and XChaCha20-Poly1305) and SigsAuth tokens are tested against vectors from `rgb-lib-wasm`'s Rust code. The backup is one value under `backup/wallet/<masterFingerprint>/<network>`, with the fingerprint inside the ciphertext, as in `rgb-lib-wasm` 1.0.0-beta.7. Uploads and downloads are limited to 256 MB.
  - Options: `vssUrl` (default the UTEXO server, `DEFAULT_VSS_SERVER_URL`; `null` turns VSS off; off on regtest and `signet_custom` unless set) and `vss` (an explicit `{ serverUrl, storeId, signingKey }`, not with `vssUrl`). Construction and `init()` make no VSS call, and nothing uploads automatically.
  - New error codes: `VSS_BACKUP_NOT_FOUND`, `VSS_VERSION_CONFLICT`, `VSS_AUTH`, `VSS_NETWORK`, `VSS_ERROR`, `INVALID_BACKUP`.
- `beginEnd.listPendingVanillaTxs()` and `beginEnd.abortPendingVanillaTx(txid)` (core's `IPendingVanillaTxs`). `sendBtcBegin` and `createUtxosBegin` reserve their BTC inputs until their end step. If the user declines, abort releases them, which `failTransfers` does not do. Get the txid from the begin's PSBT with core's `getPsbtTxid(psbt)`. Both methods work offline and on a watch-only wallet. Abort rejects with `NATIVE_ERROR` (`cause.code` is `RGB_LIB_CannotAbortPendingVanillaTx`) when no such operation is pending. It does not invalidate a signed PSBT.
- Network `signet_custom`: a signet with its own challenge (rgb-lib's `SignetCustom`). It has no default endpoints: set the indexer and the proxy. The other networks, `utexo` included, do not change.
- The native bridge version is now 10 (it was 8): rebuild the app.

**changed**

- `decodeRGBInvoice()` returns `signet_custom` for a custom signet (`sbc`) invoice; it returned `utexo`. Invoices of `utexo` wallets are `sb` ones and still decode as `signet`.
- Types: `Network` includes `signet_custom`, and `DEFAULT_INDEXER_URLS` and `DEFAULT_TRANSPORT_ENDPOINTS` are keyed by `DefaultEndpointNetwork`, which does not.

**fixed**

- Transfer history shows the right amount of outgoing transfers, in `listTransfers()`, `listTransfersByTxid()`, `listOnchainTransfers()` and WebRGB history. `amount` and `amountBaseUnits` of a send, burn, inflation or mint are now always the requested amount of that transfer. Before, a partial send or burn showed its change, and each transfer of an inflation of several amounts showed their total. A transfer that moves a right, not an amount, has no amount. Receives and issuances do not change, nor do `requestedAssignment` and `assignments`. Only the reported amount was wrong, not what was sent or burned: an app that stored amounts from the history should read them again. No native rebuild is needed.

## 1.0.0-beta.43

**fixed**

- Mainnet wallets could not open: the bridge opened every wallet with every schema and `allowRecklessSchemas: false`, so rgb-lib refused any mainnet wallet with `RGB_LIB_CannotUseSchemaOnMainnet` (it does not allow IFA or BFA on mainnet) and even BTC and NIA were unusable. A mainnet wallet now opens with the schemas rgb-lib allows there (NIA, UDA, CFA). Other networks keep every schema.

**added**

- `allowRecklessSchemas` wallet option (rgb-lib's name), default `false`. With `false`, a mainnet wallet opens with NIA, UDA and CFA only, and the IFA and BFA operations (`issueAssetIfa`, `inflate`, `inflateBegin/End`, `burn`, `burnBegin/End`, `getConsignment`, `getConsignmentPath`, `getReceivedMint`) reject with `UNSUPPORTED_CAPABILITY` before any native call; `getBfaCapabilities()` reports `burn`, `consignment` and `bfa` as `false`. With `true`, a mainnet wallet opens with every schema and rgb-lib logs a warning. A value that is not a boolean is `INVALID_CONFIG`. It has no effect on other networks.
- The native bridge version is now 8 (`openWallet` takes the schemas and the flag): rebuild the app.

## 1.0.0-beta.42

Needs `@utexo/rgb-sdk-core` with `ReceivedMintApi` (1.0.0-beta.11).

**added**

- `getReceivedMint(recipientId, options?)` (core's `ReceivedMintApi`) returns the checked BFA mint paying a recipient ID (`assetId`, read from the consignment rgb-lib checked for this mint, `opid`, `lockId`, `amount`, `beforeBlock`, `evmChainId`, `bridgeContract`; u64 values as decimal strings) or `undefined`. It is offline; `{ refreshIncoming: true }` first refreshes pending incoming transfers only (with `RefreshFilter { incoming: true }`), so no send or burn is progressed; a refresh failure reported for that receive rejects instead of reading as no mint. Receiving a mint needs the chain's `evmRpcUrls` entry.
- `beginEnd` (core's `IBeginEndFlows`) prepares, approves and submits as separate steps: `createUtxosBegin/End`, `sendBtcBegin/End`, `onchainSendBegin/End`, `inflateBegin/End`, plus `burnBegin/End`. `burn()` and the other one-step methods stay as they are. `burnBegin` returns the unsigned `psbt`, `txid`, exact `fee`, `vbytes`, `feeRate` and the `batchTransferIdx` to pass to `failTransfers` if the burn is declined. Store the signed PSBT before an end step: calling `onchainSendEnd`, `inflateEnd` or `burnEnd` again with the same PSBT resolves with the result if that operation was already submitted. `skipSync: true` on an end step is `UNSUPPORTED_CAPABILITY`, since rgb-lib's end steps take no sync option.
- `psbt` (core's `IPsbtSigning`) signs with the wallet's keys (`signPsbt`) and reads the fee of a PSBT (`estimateFee`). It is `undefined` on a watch-only wallet. For SegWit v0 inputs `vbytes` is an upper bound.
- The native bridge version is now 7: rebuild the app.

**changed**

- rgb-lib is updated from `v0.3.0-beta.7-upstream-dev-bfa.6` (`5010eef`) to `v0.3.0-beta.7-upstream-dev-bfa.8` (`cafe66e`): iOS from the [rgb-lib-swift release](https://github.com/UTEXO-Protocol/rgb-lib-swift/releases/tag/0.3.0-beta.7-upstream-dev-bfa.8-bfa), Android from `com.utexo:rgb-lib-bfa-android:0.3.0-beta.7-upstream-dev-bfa.8-bfa`. Rebuild the app (`pod install` on iOS).
  - BFA assets from `listAssets()` no longer report `initialSupply` (rgb-lib removed it); use `knownCirculatingSupply`.
  - Wallets open with `allowRecklessSchemas: false`, so IFA and BFA stay refused on mainnet (`RGB_LIB_CannotUseSchemaOnMainnet`), as before. IFA issuance passes `skipContractChecks: false`.
  - Error variants: `TransferExpired` no longer exists; `InvalidLinkedContract` and `UnknownLinkedContract` are new.

## 1.0.0-beta.41

**added**

- `exportBackup({ password })` returns the encrypted backup as a `Uint8Array` (core's `BackupExportApi`), so the `UTEXOWallet` facade forwards it. It works offline; a missing or empty password is `INVALID_CONFIG`. Native writes the backup to a private temporary file and always deletes it. The bytes restore through `restoreBackupFromFile()` once written to a file. Rebuild the app.

**changed**

- The engine and its types use the `RgbLibRn` prefix, to match `RgbLibWeb*` in `@utexo/rgb-sdk-web`: `RgbLibWallet` → `RgbLibRn`, `RgbLibWalletParams` → `RgbLibRnParams`, `RgbLibUnlockParams` → `RgbLibRnUnlockParams`, `RgbLibIndexer` → `RgbLibRnIndexer`, `RgbLibKeys` → `RgbLibRnKeys`, `RgbLibMnemonicReader` → `RgbLibRnMnemonicReader`, `RgbLibMnemonicResult` → `RgbLibRnMnemonicResult`, `RgbLibPublicKeys` → `RgbLibRnPublicKeys`, `IRgbLibKeyProvider` → `IRgbLibRnKeyProvider`, `CallbackRgbLibKeyProvider` → `CallbackRgbLibRnKeyProvider`. The old names are removed.
- Backup names follow one rule across engines (every name says `Backup`): `exportBackupToFile({ filePath, password })` replaces `createBackup({ backupPath, password })`, and `restoreBackupFromFile({ filePath, password, dataDir })` replaces `restoreFromBackup({ backupFilePath, password, dataDir })`. The old names still work with their old parameters and are deprecated; errors name the method that was called. `FileBackupApi` in core now has `exportBackupToFile`, so the `UTEXOWallet` facade forwards that name. A backup restores only on the engine that made it.
- rgb-lib is updated from `v0.3.0-beta.7-upstream-dev-bfa.5` (`0a9d352`) to `v0.3.0-beta.7-upstream-dev-bfa.6` (`5010eef`): iOS from the [rgb-lib-swift release](https://github.com/UTEXO-Protocol/rgb-lib-swift/releases/tag/0.3.0-beta.7-upstream-dev-bfa.6-bfa), Android from `com.utexo:rgb-lib-bfa-android:0.3.0-beta.7-upstream-dev-bfa.6-bfa`. Rebuild the app (`pod install` on iOS).
- `evmMintLockBlocks` in `RgbLibRnUnlockParams` and the constructor sets the mint lock window the wallet accepts for each `evmRpcUrls` chain, in blocks of that chain. It is optional: a chain without an entry uses `DEFAULT_EVM_MINT_LOCK_BLOCKS` (`{ min: 1200, max: 28800 }`), so existing `evmRpcUrls` configs keep working.
  ```ts
  evmRpcUrls: { '42161': 'https://arb1.arbitrum.io/rpc' },
  evmMintLockBlocks: { '42161': { min: 1200, max: 28800 } },
  ```
  Bounds are safe integers with `min` not above `max`. Bounds for a chain that has no `evmRpcUrls` entry throw `INVALID_CONFIG`. `DEFAULT_EVM_MINT_LOCK_BLOCKS` and the `RgbLibRnMintLockBlocks` type are exported.
- The constructor also takes the connection settings of `goOnline(params)` (`indexerUrl` or `indexer`, `proxyEndpoint`, `evmRpcUrls`, `evmMintLockBlocks`, `proxyAuthKeys`), next to `network` and `storageDirPath`. The wallet uses them when it connects without explicit parameters, so on `regtest` they make `goOnline()` optional. Invalid values throw `INVALID_CONFIG` from the constructor, which still makes no network call. The wallet settings alone are typed `RgbLibRnOptions`.
  ```ts
  new RgbLibRn(
    { network: 'utexo', storageDirPath, indexerUrl, proxyEndpoint },
    keys
  );
  ```
- Transfers return `changeUtxos` (every change output, possibly empty). `changeUtxo` is deprecated and is the first of them.
- BFA assets from `listAssets()` report `knownCirculatingSupply`.
- `goOnline(params?)` is the documented connect call again (rgb-lib has no unlock step); it is no longer deprecated. `unlock(params?)` stays as the `SharedWalletApi` name for the same call. Errors and the lazy connect now report `goOnline`, and an explicit `goOnline()`/`unlock()` after the lazy connect with the same config makes no native call.
- The native bridge version is 5 (the `goOnline` arguments changed); a JS bundle and a native build from different versions refuse to start.
- rgb-lib renamed some error variants; the native rejection in `error.cause` (`RGB_LIB_<Variant>`) and the message carry the new names: `MintEventExpired` / `MintEventNotFound` are now `MintLockExpired` / `MintLockNotFound`, and `NoAnchorResolver` is `NoClaimResolver`. `PsbtTooLarge` no longer exists; `CannotLinkToItself` and `InvalidEvmChain` (`INVALID_PARAMS`) are new.

## 1.0.0-beta.40

**added**

- `issueAssetCfa()` and `issueAssetUda()` on both protocols. RGB_LN uploads `filePath` / `mediaFilePath` / `attachmentsFilePaths` to the node and issues with their digests; RGB_L1 passes the paths to rgb-lib.
- `getAssetMetadata(assetId)` on both protocols; supplies are exact u64 decimal strings.
- RGB_L1 `restoreFromBackup({ backupFilePath, password, dataDir })` restores a `createBackup()` file into an empty directory before `init()`. It has the name and shape of the function removed in `1.0.0-beta.10`, and now also passes `dataDir` to native (the old version ignored it). It returns `{ message }`.
- `checkIndexerUrl(url)` is shared (was RGB_LN only) and returns a lowercase `indexerProtocol` on both.
- RGB_L1 only: `drainTo({ address, feeRate? })` and `deleteTransfers({ batchTransferIdx?, noAssetOnly? })`.
- `assignmentKind` for `blindReceive()`, `witnessReceive()` and `onchainReceive()` (`Fungible`, `NonFungible`, `InflationRight`, `MintRight`, `Any`). Both engines validate it the same way; `MintRight` is RGB_L1 only.
- `listAssets({ filterAssetSchemas })`, and `{ skipSync }` for `getBtcBalance()`, `listUnspents()`, `listTransactions()` and `createUtxos()` on both protocols.
- RLN `createLightningInvoice()` / `createHodlInvoice()` accept `description`.
- RLN `getNodeInfo()` returns the channel and HTLC limits, network graph size, `eventualCloseFeesSat`, `pendingOutboundPaymentsSat` and account xpubs. Both bridges used to drop them.
- RLN `decodeLnInvoice()` returns `minFinalCltvExpiryDelta`.

**fixed**

- Android `getPayment()` / `getLightningReceiveStatus()` now find inbound payments; they searched outbound payments only.
- RLN payments report `paymentType` and `inbound` correctly. Neither platform's native spelling matched the wire type, so every payment was reported as inbound.
- RLN `createUtxos()` returns the number of UTXOs it created instead of echoing `num`. The reads and the create run as one native-queue operation, so concurrent calls do not count each other's UTXOs.
- RLN `issueAssetNia()`, `issueAssetCfa()` and `issueAssetIfa()` reject a total supply (with inflation) above `Number.MAX_SAFE_INTEGER` with `AMOUNT_OVERFLOW` before any native call, like RGB_L1.
- Issuance file fields (`filePath`, `mediaFilePath`, `attachmentsFilePaths`) accept an absolute path or a `file://` URI on both protocols. URIs are decoded (for example `%20`) in JS; other schemes and relative paths are rejected with `ValidationError`. RGB_L1 used to pass URIs to rgb-lib, which rejected them.
- RLN numeric inputs (`createUtxos`, `inflate`, `sendBtc`, issuance, receive, `failTransfers`, `estimateFeeRate`, `keysend`, `payLightningInvoice`) are rejected with `ValidationError` when the bridge would truncate them. Default `feeRate` for `createUtxos()` and `inflate()` is `1` (the old `1.5` was already truncated to 1).
- RLN `estimateFeeRate()` rounds up to an integer, like RGB_L1.
- RGB_L1 public keys are decoded in full (base58 checksum, version and key), not checked by prefix only, and an invalid key throws `INVALID_CONFIG` from the constructor. If rgb-lib still rejects the keys when a wallet is created, both bridges remove the profile they wrote, so the directory can be opened again with the right keys. Before, it failed with `WALLET_PROFILE_MISMATCH`.
- A watch-only RGB_L1 wallet reports `burn: false` from `getBfaCapabilities()`, so WebRGB does not offer `burnAsset`, and `burn()` rejects with `UNSUPPORTED_CAPABILITY` before calling native. `BurnOperations` refuses a wallet that reports `burn: false` before writing a record. An `UNSUPPORTED_CAPABILITY` failure from `burn()` cancels the record instead of leaving it pending, which blocked the next burn.
- The iOS native smoke test (`npm run test:rgb-lib:ios`) links RLN only when `rgbSdk.rln` is enabled. Before, it failed after a clean install without RLN.
- `NativeExternalRLNSigner` unlock passes `ethRpcUrl` to RLN and rejects `gossipRgsServerUrl` instead of dropping it.

**changed**

- RGB_L1 `keys` accepts a mnemonic string, a function that returns the mnemonic (sync or async, `string | null | undefined`, so `() => SecureStore.getItemAsync(key)` works directly), `{ mnemonic }`, `{ getMnemonic() }`, or public keys (`accountXpubVanilla`, `accountXpubColored`, `masterFingerprint`). With a mnemonic, public keys are optional and native checks that they match. Public keys alone open the wallet **watch-only**; operations rgb-lib cannot sign reject with `UNSUPPORTED_CAPABILITY`. `CallbackRgbLibKeyProvider` is deprecated; pass the function.
- A reader that throws, or returns no mnemonic, rejects `init()` / `reinit()` with the new code `KEYS_UNAVAILABLE` (the thrown error is the `cause`). Before, an empty result gave `INVALID_CONFIG` and a thrown error reached the caller unchanged. Invalid `keys` throw `INVALID_CONFIG` from the constructor.
- The RGB Lib bridge version is 4: `openWallet` takes optional public keys. Rebuild the app after updating.
- **RLN (`RGB_LN`) is temporarily disabled.** `rgbSdk.rln` in `package.json` is `false`: `postinstall` no longer downloads `RGBLightningNode.xcframework`, Gradle no longer resolves `com.utexo:rgb-lightning-node-android`, and the RLN native sources are left out of the iOS and Android builds. Set it to `true` to build RLN again.
- The RLN native module (`Rgb`) is optional at runtime. Without it the SDK still imports and RGB_L1 works; creating an RGB_LN wallet (options or legacy form) throws `WalletBackendError` `NATIVE_BACKEND_UNAVAILABLE` with `protocol: 'RGB_LN'`, and any RLN native call rejects with the same error. Before, importing the SDK threw.
- Default endpoints differ from `@utexo/rgb-sdk-core`: `mainnet` uses the indexer `ssl://electrs-01.utexo.com:50002` and the proxy `rpcs://rgb-proxy.utexo.com/json-rpc`; `utexo` uses the indexer `https://dev.esplora-01.mint.utexo.com` and the proxy `rpcs://dev.rgb-proxy.utexo.com/json-rpc`; `signet` keeps the public signet indexer and uses the proxy `rpcs://staging.rgb-proxy.utexo.com/json-rpc`. The exported `DEFAULT_INDEXER_URLS` and `DEFAULT_TRANSPORT_ENDPOINTS` now hold these values (they were core's tables, which RGB_LN did not use for these networks) and are read-only.
- RGB_L1 `goOnline()` / `unlock()` / `reinit()` fill a missing indexer or proxy from the same network defaults as RGB_LN; `goOnline()` accepts no arguments. Both fields used to be required.
- RGB_L1 `goOnline()` is optional except on `regtest`. Without it, the first operation that needs the network connects once with the network defaults; offline operations work right after `init()`. An explicit `goOnline(params)` still sets other endpoints if it comes first, and an operation started while it connects waits for it. On `regtest`, online operations still reject with `WALLET_OFFLINE` until `goOnline(params)`. The lazy connection calls the engine directly, so a subclass `unlock()` override does not run for it.
- **Breaking:** `RGB_L1` (rgb-lib) is the default `UTEXOWallet` protocol.
  - `new UTEXOWallet({ params, keys })` selects RGB_L1; `protocol: 'RGB_L1'` is still accepted. RGB_LN options must set `protocol: 'RGB_LN'`; passing a `signer` without it throws `INVALID_CONFIG`.
  - The generic default is `'RGB_L1'`: a bare `UTEXOWallet` annotation or `extends UTEXOWallet` now means RGB_L1. Annotate RLN wallets and subclasses as `UTEXOWallet<'RGB_LN'>`.
  - The legacy `new UTEXOWallet(params, signer)` still selects RLN at runtime. TypeScript infers `RGB_LN` from the new `IRLNSigner.protocol` marker, which `PasswordRLNSigner` and `NativeExternalRLNSigner` set. A custom signer without `protocol: 'RGB_LN'` no longer compiles with this form; add the marker or use the options form.

- rgb-lib is updated from `v0.3.0-beta.7-upstream-dev-bfa.1` (`ad87acb`) to `v0.3.0-beta.7-upstream-dev-bfa.5` (`0a9d352`). It is no longer installed from a local bundle:
  - **iOS:** `postinstall` downloads the [rgb-lib-swift release](https://github.com/UTEXO-Protocol/rgb-lib-swift/releases/tag/0.3.0-beta.7-upstream-dev-bfa.5-bfa), verifies it and builds the frameworks.
  - **Android:** Gradle resolves `com.utexo:rgb-lib-bfa-android:0.3.0-beta.7-upstream-dev-bfa.5-bfa` from Maven Central.
  - bfa.5 is rebased on newer upstream rgb-lib (RGB 0.11.2-rc.2). Behaviour visible through the SDK: coin selection skips UTXOs that would exceed `maxAllocationsPerUtxo`; operations whose PSBT is too large fail before broadcast; incoming consignments that pay an invoice more than one allocation, or would freeze the receiving UTXO, are refused; the reject list is checked for every operation; operations must expire at least the clock-skew margin in the future.
  - rgb-lib adds IFA/BFA links. RGB_L1 history maps the `Link` transfer kind and `LinkRight` assignments, and `getAssetMetadata()` returns `linkedFromContract` / `linkedToContract`. Issuing linked assets and the `link` operation are not exposed yet; `issueAssetIfa()` issues without a link right, as before.
  - `--from` and `RGB_LIB_BINDINGS_DIR` are removed. RGB_L1 now needs iOS 16.0; on Android it is available on `arm64-v8a` and `x86_64` only.
- iOS: the podspec ships `PrivacyInfo.xcprivacy` (file timestamp `C617.1`, disk space `E174.1`) for the required-reason APIs the native libraries call. When the rgb-lib iOS bindings are installed, the pod requires iOS 16.0.
- rgb-lib `getRuntimeInfo` reports the version and source revision from the artifact's own `version.json`, not from constants in the bridge, so a mismatched native library is detected.
- RGB_LN `createBackup()` rejects with `WalletBackendError` `UNSUPPORTED_CAPABILITY` in JS. The native `rlnBackup` stubs, which always failed, are removed from the TurboModule spec.
- RLN `getBtcBalance()` throws `WalletError` for a malformed native balance instead of reporting zeros. The parser for the old Rust display string is removed.
- The Android AAR's Kotlin bindings use the `com.utexo` package instead of `uniffi.rgb_lib` and load `librgblibuniffi.so` themselves, so the `libraryOverride` workaround is removed. The AAR no longer ships `libc++_shared.so`, so apps do not need `pickFirsts` for it.
- iOS: switches over RGBLib enums handle unknown cases, as library evolution requires.
- Android registers `RgbLibModule` directly instead of looking it up by reflection.
- The rgb-lib session store test runs as an Android instrumentation test against the Maven Central AAR, replacing the JVM test that needed a local desktop bundle.
- Removed unused code left from the earlier rgb-lib integration: most of `Interfaces.ts`, `RgbError`, `src/constants`, and `AppConstants` on iOS and Android.
- Readme: documented how backup differs between protocols. `createBackup()` is RGB_L1 only. `vssAllowEmptyRestore` means start empty when the VSS restore fails, which is unsafe with channels; the old description was wrong.
- RGB Lib bridge version is `3` (new operations and parameters). Rebuild the app so the native module matches the JS SDK.
- RLN stays on `0.17.0-beta.3`; only rgb-lib moves to rgb-lib-bfa. The Swift bindings regenerated from [rgb-lightning-node#212](https://github.com/UTEXO-Protocol/rgb-lightning-node/pull/212) are reverted, because no RLN release ships that API yet.
- RLN `onchainSend()` uses `amount` from a fungible invoice when it is omitted.
- RLN `listOnchainTransfers()` passes a `Mint` transfer kind through instead of reporting it as `Send`.
- RLN `onchainSend()` rejects values the bridge would truncate: `amount`, `feeRate`, `minConfirmations` and `witnessData` must be in-range integers (`ValidationError`). The default `feeRate` is now `1`. The old default `1.5` was already truncated to 1 sat/vB, so fees do not change.
- Documented that RGB_L1 `onchainSend()` ignores `skipSync`.
- RLN `onchainSend()` copies the request before decoding the invoice, so the invoice and amounts sent to native are the ones it validated even if the caller changes the object meanwhile.

## 1.0.0-beta.38

**changed**

- Updated iOS and Android RLN native bindings from **`v0.16.0-beta.3` to `v0.17.0-beta.3`**.

## 1.0.0-beta.37

**added**

- `WebRgbProvider.witnessReceive()` creates witness invoices with the same validation, confirmation floor and per-call approval as `blindReceive()`.
- `WebRgbProvider.signMessage()` requests approval for the exact message and returns `{ signature }`. Both methods are advertised by `getInfo()` and recheck session authorization before calling the wallet.

**changed**

- Updated iOS and Android RLN native bindings from **`v0.15.0-beta.3` to `v0.16.0-beta.3`**.
- Updated `@utexo/webrgb` to **`0.1.2`** and added `@utexo/webrgb-walletconnect` **`0.1.2`**.

**fixed**

- Transfer history preserves `requestedAssignment`. Burn, send and inflation amounts use the requested allocation for that transfer; receive and issuance amounts use actual allocations. Change and amounts for other recipients are never substituted for an outgoing transfer's amount.
- `listTransfers()`, `listTransfersByTxid()`, `listOnchainTransfers()` and WebRGB history expose exact decimal `amountBaseUnits`. Numeric `amount` is omitted above `Number.MAX_SAFE_INTEGER`; native assignments remain separate and also preserve exact base units.

## 1.0.0-beta.34

**added**

- Added a mainnet gate in `UTEXOWallet` that rejects Lightning/LSP calls with `LIGHTNING_DISABLED_ON_MAINNET` while keeping on-chain operations available.
- **`WebRgbProvider`** (`@utexo/rgb-sdk-rn/webrgb`) — `enable()` / `revoke()` for session access; `getInfo()`, `getAddress()`, `blindReceive()`, `decodeRgbInvoice()`, `listAssets()`, `getAssetBalance()`, `listTransfers()`, and `getTransferStatus()` for dApp requests. Optional `burnAsset()` and `getConsignment()` extensions.
- **`UTEXOWallet.getBfaCapabilities()`** — reports BFA, burn, and consignment support for the native build and signer.
- **`UTEXOWallet.burn(params)`** — burns asset units and returns `{ txid, batchTransferIdx }`. Uses decimal-string amounts; supported by `PasswordRLNSigner` on iOS and Android.
- **`UTEXOWallet.getConsignment(assetId, txid)` / `getConsignmentPath(assetId, txid)`** — export the saved proof as Base64 or a local file path.
- **`BurnOperations`** — persistent burn journal with `execute()`, `records()`, `retryPersistence()`, and `reconcile()` for execution and recovery without automatically retrying burns.
- **`IRLNUnlockParams.ethRpcUrl`** — optional Ethereum RPC for BFA validation with the password signer.
- RN-specific types: `BurnParams`, `BurnResult`, `BfaCapabilities`, `AssetBfa`, `BurnOperationRecord`, `BurnOperationStore`, and `BurnOperationMetadata`.

**changed**

- Updated RLN native bindings to **`v0.15.0-beta.3`**.
- **`UTEXOWallet.listAssets()`** now includes a `bfa` collection on iOS and Android.

## 1.0.0-beta.30

**added**

- **`UTEXOWallet.refreshTransfers(skipSync?)`** — refreshes RGB transfers and returns `{ transfers }`, keyed by batch transfer ID. Each entry contains an optional `updatedStatus` and optional `failure: { name, message }`. `skipSync` defaults to `false`. Keys identify batches, not individual `Transfer.idx` values.
- RN-specific exports `RefreshTransfersResult`, `RefreshedTransfer`, and `RefreshFailure`.
- **`decodeLnInvoice()`** now exposes optional `description` and `descriptionHash` fields on iOS and Android.

**changed**

- Bumped iOS and Android RLN native bindings from **`0.11.0-beta.3` to `0.13.0-beta.3`**.
- Adapted password and external-signer unlock paths to the native `SdkLdkChainSync` API. Complete bitcoind RPC parameters select block sync; otherwise `indexerUrl` selects transaction sync. Existing JS parameter names are preserved, and bitcoind ports must be integers between 1 and 65535.
- Low-level `rlnRefreshTransfers()` now returns the native refresh result instead of `void`. The shared **`refreshWallet(): Promise<void>`** contract remains unchanged; detailed refresh results belong to the RN-specific `refreshTransfers()` API.

**fixed**

- **Transfer statuses are preserved and validated** in `listTransfers()`, `listTransfersByTxid()`, and detailed refresh results. `WaitingBroadcast` is supported, platform casing is normalized, and unknown statuses throw `ValidationError` instead of silently becoming `WaitingCounterparty`.
- **`listUnspents()` preserves native `utxo.exists`**, including `false`, instead of always reporting `true`.
- iOS native error messages retain embedded quotes and the text after them, preserving underlying error details.

**upgrade**

- Rebuild the iOS or Android app after updating the native bindings; reloading Metro alone does not update the embedded RLN library. In an existing iOS SDK checkout, refresh the xcframework as described in the `1.0.0-beta.25` note below, since the download script skips an already-present framework.

## 1.0.0-beta.29

**changed**

- Bumped `@utexo/rgb-sdk-core` to **1.0.0-beta.8**.
- **`lsp.receiveAsset()` no longer sends the on-chain asset id by default.** You name only what you are paid over Lightning; the LSP resolves the on-chain counterpart from its own convertible pairs, so a sender can pay in the canonical asset it already holds without that contract id ever being configured here. It comes back as `onchainAssetId`, with `converted` saying whether the two legs differ. Pass `onchainAsset: 'payout'` for the previous one-asset-end-to-end behaviour — also the only form LSPs predating convertible `/lightning_receive` accept.

**added**

- Re-exports for the new LSP surface in core, so it is reachable from `@utexo/rgb-sdk-rn` directly:
  - `lsp.quoteAddress()` — everything `payAddress` does except paying.
  - `lsp.discoverAddress()` / `lsp.listPayableAssets()` — what an address can be paid in, from LNURL discovery, with tickers and precisions.
  - `lsp.requestExternalInvoice()` — quote a hosted BOLT11 for a payer that is not this wallet. Any RGB Lightning node with the right channel settles it with a bare `POST /sendpayment`; no LNURL and no SDK on that side.
  - `lsp.payExternalInvoice()` / `lsp.quoteExternalPayment()` / `lsp.externalPaymentStatus()` — pay a third party's plain BOLT11 out of an asset this wallet does not hold. Both legs share the third party's payment hash, and the SDK decodes the LSP's HODL invoice locally and refuses the quote unless the hash, the assets and the amounts match what the LSP reported.
  - Types `PayAddressAssetParam`, `AddressQuote`, `PayableAssets`, `RequestExternalInvoiceOptions`, `ExternalInvoice`, `PayExternalInvoiceOptions`, `ExternalPaymentQuote`, `SelectPaymentAssetOptions`, `AssetSelection`, `LspSupportedAsset`, `LspLnurlpDiscovery`, `LspLightningSend*`; errors `LspAmbiguousPayableAssetError`, `LspInsufficientAssetLiquidityError`, `LspNoPayableAssetError`, `LspQuoteMismatchError`, `LspUnknownPayableAssetError`.
- `lsp.payAddress()` accepts an asset leg with no `assetId`, which asks the SDK to choose one: it reads the address's payout and accepted assets off discovery and picks by local liquidity, returning the choice as `assetSelection`. Conversion is the fallback, not the default.
- **[examples/lsp-two-assets](./examples/lsp-two-assets)** — four annotated flows for an LSP serving one asset over Lightning and converting another 1:1: paying a Lightning Address, being paid by an outside node, paying an outside node's invoice, and receiving on-chain in one asset to be delivered another.
- `docs/lsp.md` covers all of the above, plus `POST /lightning_send` and the full error list.

## 1.0.0-beta.28

**changed**

- Bumped RLN native bindings to **v0.11.0-beta.3** (from `0.10.0-beta.3`) — iOS xcframework and the Maven artifact `com.utexo:rgb-lightning-node-android`.
- The binding merged the txid-filtered list calls into the general ones: `listTransactionsByTxid(txid, skipSync)` → `listTransactions(skipSync, txid)`, `listTransfersByTxid(txid)` → `listTransfers(assetId, txid)`, with `assetId` now nullable. The native layers were rewired accordingly; **the JS surface is unchanged** — `listTransactionsByTxid()` / `listTransfersByTxid()` / `listTransfers()` keep working exactly as before, and `listTransfers()` with no asset id now passes `null` instead of an empty string.

**added**

- Linked-asset fields on IFA assets, surfaced by `rlnListAssets` and `rlnIssueAssetIfa`: `issuanceLinkRightOutpoint` (`{ txid, vout }`), `linkedFromAssetId`, `linkedToAssetId` (`RlnAssetIfa` in `src/binding/rln-types.ts`).
- `proxyRecipientId` on transfers (`RlnTransfer`) and on the decoded RGB invoice (`RlnDecodeRgbInvoiceResponse`) — the recipient id as registered with the proxy, which may differ from `recipientId`.

Both live on the raw `Rln*` binding types only; they do not reach the `UTEXOWallet` return types until `@utexo/rgb-sdk-core` declares them.

**not wired yet**

- `assetLink(SdkAssetLinkRequest)` (link a child asset to a parent) and the new `issuanceType` field on the IFA issuance request (`Legacy` / `LinkRightOnly` / `LinkedFromParent`) exist in `0.11.0-beta.3` but are not exposed through the TurboModule yet.
- `Payment.description` and `LnInvoiceRequest.description` are likewise available in the binding but not bridged (the bridge does not surface `descriptionHash` either).

## 1.0.0-beta.27

**changed**

- Bumped `@utexo/rgb-sdk-core` to **1.0.0-beta.7**. `LspGetInfoResponse` gains optional `host`/`port` fields (P2P address, additive-only contract).
- **`createLsp()` no-arg form now discovers peer host and port from `GET /get_info`** instead of taking the hostname from `lspBaseUrl` and defaulting the port to `9735`. Falls back to the HTTP hostname and the `peerPort` argument only when the LSP publishes no address.

## 1.0.0-beta.26

**changed**

- Bumped RLN native bindings to **v0.10.0-beta.3** (from `0.9.0-beta.3`). The only binding API change is a new `RlnError.FailedVssInit` variant, so no call sites moved.
- **Native errors now carry the real reason instead of a generic category message.** Previously every node-state conflict surfaced as `"conflict with current node state"`, no matter whether the wallet already had enough UTXOs, the node was already initialized, fees could not be estimated, or the network did not match. The `RlnError` variants now carry the underlying `APIError` display string, so the rejection reaching JS has the actual message (e.g. `"wallet has enough allocations available"`) while `error.code` keeps the category (`Conflict`, `NotFound`, `InsufficientFunds`, …). Note the category is still coarse — `AllocationsAlreadyAvailable`, `NetworkMismatch`, `CannotEstimateFees` and friends all remain `Conflict`, distinguishable only by message.
- **iOS `errorCode` is now the error category, not `"RlnError"`.** `RgbSwiftHelper` derived the code from the Swift type name, which for a UniFFI enum is just the enum itself, so every RLN failure reached JS as `code: "RlnError"`. It now reports the case name, matching what Android already reported.

**fixed**

- Conflict-retry paths (`rlnInitNode`, `rlnUnlockNode`, `rlnUnlockNodeWithExternalSigner`) no longer depend on the word "conflict" appearing in the message. With the richer messages from `0.10.0-beta.3` the old text match would have stopped firing, silently dropping the init/unlock retry on both platforms; detection now keys off the error category.

---

## 1.0.0-beta.25

**added**

- **`verifyMessage(message, signature)`** on `UTEXOWallet` — previously threw "not implemented", now backed by the native `verifyMessage`. Verification is always against the node's own key; passing `accountXpub` throws rather than silently ignoring it.
- **`rotateVanillaAddress()`** on `UTEXOWallet` — previously threw "not implemented", now backed by the native `rotateAddress`. (`rotateColoredAddress()` still throws — the binding has no colored equivalent.)
- **`listTransactionsByTxid(txid, skipSync?)`** and **`listTransfersByTxid(txid)`** on `UTEXOWallet` — filter to a single txid instead of listing full history.
- **`reuseAddresses`** on `UTEXOWalletNodeParams` — reuse on-chain addresses instead of deriving a fresh one per call. Defaults to `false` (unchanged behaviour).
- **`pendingBlinded`** on `RlnUnspent` — blinded assignments awaiting a matching incoming transfer.

**changed**

- Bumped RLN native bindings to **v0.9.0-beta.3** (from `0.6.0-beta.2`).
- **`NativeExternalRLNSigner` now uses a disk-backed VLS store** (`NativeExternalSigner.newWithStorage`) rooted at the node's `storageDirPath`. The previous ephemeral signer lost all VLS channel state on process restart: it could re-derive channel keys from the seed but could not validate commitment state it never tracked, so payments over channels restored from LDK persistence failed validation and force-closed the channel. Existing deployments start with an empty store, so behaviour is no worse than before and correct from the next restart on. No caller changes required — `UTEXOWallet` injects the path.
- **`IRLNSigner.initNode`/`unlockNode` take an optional trailing `storageDirPath`.** Existing implementations that ignore it keep compiling; custom signers that persist state should thread it through.

**note**

- `scripts/download-rln-bindings.js` skips the download when `ios/RGBLightningNode.xcframework` already exists, so upgrading in an existing checkout requires `rm -rf ios/RGBLightningNode.xcframework` before `postinstall` — otherwise iOS keeps running the old framework against the new Android binding.

---

## 1.0.0-beta.17

**added**

- **`apayNewWithAddress(hostNodeId, username, domain)`** on `UTEXOWallet` — registers an async-payment hash pool together with a Lightning Address attestation (`address_sig`). Required for APay hash-substitution resistance; works with password and external signers. Native bridge: `rlnApayNewWithAddress` on iOS and Android.
- **`UtexoLsp.refillHashPool()`** — tops up the APay hash pool with a fresh attested batch when `unusedHashes` runs low.
- **`ApayInvoiceProof`** / **`ApayMerkleProofElement`** types — Merkle proof returned on LNURL-pay callbacks so payers can verify the payment hash before paying.
- Per-network default `lspBaseUrl` — `network: 'utexo'` resolves to `https://lsp-signet.utexo.com` when `lspBaseUrl` is omitted. Helpers in `src/wallet/network-defaults.ts`: `getDefaultLspBaseUrl(network)` and `resolveLspBaseUrl(network, lspBaseUrl?)` (throws when neither an explicit value nor a network default exists).

**changed**

- **`UtexoLsp.enableLightningAddress()`** — now polls the LSP for a provisioned username/domain (`getLightningAddressByPubkey`), then registers a single attested batch via `apayNewWithAddress` (no bootstrap `apayNew` first — avoids `invalid_hash_batch` overflow). Returns `unusedHashes`, `nextIndexExpected`, and `refillBatchSize` from the pool response.
- **`createLsp()`** — auto-wires virtual channels: fetches the LSP pubkey (`GET /get_info`), sets `enableVirtualChannelsV0: true`, and adds that pubkey to `virtualPeerPubkeys`. Callers no longer need to fetch the LSP pubkey manually for LSP-backed virtual channels.
- **`UtexoLSPClient`** — explicit snake_case wire mapping for `getLightningAddressByPubkey` (`recipient_pubkey`, `address_sig`) and LNURL-pay callbacks (`proof` → `ApayInvoiceProof`). Fixes fields that were `undefined` against utexo-lsp >= 0.6.
- Bumped RLN native bindings to **v0.6.0-beta.2** (from `0.6.0-beta.1`).

**breaking**

- **`createLsp()` must be called before `init()`/`reinit()`** — virtual-channel params are baked into the node at init time. Calling `createLsp()` after the node exists throws. Update any `init() → createLsp()` ordering to `createLsp() → init()`.

---

## 1.0.0-beta.14

**added**

- Plain BTC Lightning invoices — `createLightningInvoice` now accepts requests without `asset` (`RlnCreateLightningInvoiceRequestModel`).
- `listChannels` returns previously missing fields on both platforms: `status`, `nextOutboundHtlcLimitMsat`, `nextOutboundHtlcMinimumMsat`, `peerAlias`, `shortChannelId`, `virtualOpenMode` (host-side only).
- Canonical enum unions: `RlnTransactionType`, `RlnChannelStatus`.

**fixed**

- iOS/Android enum case divergence — enum-as-string results normalized at the `RLNBinding` boundary (`rlnInvoiceStatus`, `rlnSendPayment`, `rlnKeysend`, channel `status`, `transactionType`). Fixes settlement polling stuck on `Pending` on iOS.
- `listTransactions` — transaction types no longer collapse to `'User'`; native values map correctly onto core `TransactionType`.
- `UtexoLsp.receiveAsset` — sends the LN invoice's remaining lifetime as `durationSeconds`; full expiry failed utexo-lsp's expiry-match validation (HTTP 400) on slow invoice creation.
- `UtexoLSPClient.onchainSend` — response fields were always `undefined` (snake_case wire keys); now mapped explicitly.
- iOS build error in `Rgb.mm` — `bitcoindRpcPort` nullability conflict with the codegen protocol.

**changed**

- `UtexoLSPClient` (`getInfo`, `lightningReceive`, `onchainSend`) — strict snake_case wire parsing, defensive fallback chains removed.

---

## 1.0.0-beta.13

**added**

- `virtualPeerPubkeys` param on `UTEXOWalletNodeParams` / `IRLNNodeCreateParams` — host-key allowlist for inbound virtual channel acceptance. Pass `null` or `[]` for permissive mode (accept from any host); pass a list of pubkeys to restrict to specific hosts. Wired through the full native stack: `NativeRgb.ts` spec → `RLNBinding` → `RgbModule.kt` (Android) and `RgbSwiftHelper.swift` (iOS).
- `docs/virtual-channels.md` — full reference for virtual channels: roles, open/payment/close flows, no-user-value predicate, allowlist semantics, and SDK usage examples.
- Virtual Channels section in `Readme.md` with setup snippet, channel readiness poll, and payment example.

---

## 1.0.0-beta.12

**added**

- **VSS (Versioned Storage Service)** — encrypted remote node backup. New `UTEXOWalletNodeParams` fields: `vssUrl`, `vssAllowHttp`, `vssAllowEmptyRestore`. New method `vssClearFence(password)` to release the single-writer fence lock during restore on a new device.
- **LSP integration** — `UtexoLsp` composed flow class (connect, wait for channel, receive/send asset, Lightning Address). Created via `wallet.createLsp(peer?)`. Raw HTTP client exposed as `lsp.http` (`UtexoLSPClient`). New types: `LspPeer`, `LspChannel`, `LspAssetConfig`. New `UTEXOWalletNodeParams` fields: `lspBaseUrl`, `lspBearerToken`.
- **Async payments (APay)** — HODL-invoice–based offline receive. New methods: `apayNew(hostNodeId)`, `createHodlInvoice(params)`, `claimHodlInvoice(paymentHash, preimage)`, `cancelHodlInvoice(paymentHash)`, `listPaymentsRaw()`.
- `enableVirtualChannelsV0` flag on `UTEXOWalletNodeParams` — enables the `trusted_no_broadcast` virtual channel mode on the node at startup.
- Network defaults — `IRLNUnlockParams` fields are now optional with sensible per-network fallbacks (`indexerUrl`, `proxyEndpoint`, `bitcoindRpc*`). Defaults managed in `src/wallet/network-defaults.ts`.
- `gossipRgsServerUrl` and `announceAlias` fields on `IRLNUnlockParams`.
- `paymentHash` and `minFinalCltvExpiryDelta` params on `createLightningInvoice` / `rlnLnInvoice` for HODL invoice support.
- `docs/lsp.md` and `docs/async-payments.md`.

**changed**

- Bumped RLN bindings to `v1.0.0-beta.12`.
- Internal refactor: removed legacy `WalletManager` abstraction; `UTEXOWallet` is now the sole public wallet class.
- `listUnspents` updated to reflect latest RLN response shape.
- `@utexo/rgb-sdk-core` dependency updated.

---

## 1.0.0-beta.10

**added**

- **`UTEXOWallet`** — new high-level wallet class implementing both `IWalletManager` and `IUTEXOProtocol`, backed by an on-device RLN (RGB Lightning Node). Replaces the old rgb-lib-backed `UTEXOWallet`.
- **`RLNManager` / `RLNBinding`** — native bridge layer exposing the full RLN node lifecycle (`rlnCreateNode`, `rlnShutdown`, `rlnDestroyNode`, all channel / payment / RGB operations) to TypeScript.
- **`IRLNSigner` + two implementations** — `PasswordRLNSigner` (password-based init/unlock) and `NativeExternalRLNSigner` (BIP39 seed, no password stored in memory), with a shared `IRLNUnlockParams` connection type.
- **Node lifecycle** — `init()` → `unlock()` → use → `shutdown()` / `reinit()` / `destroy()`. `reinit()` recreates the internal `RLNManager` so the same `UTEXOWallet` instance can be restarted after shutdown without hitting the "node already created" guard.
- **iOS / Android native bridge** (`Rgb.mm` / `RgbSwiftHelper.swift` / `RgbModule.kt`) expanded with ~60 new RLN methods. `RlnNodeStore` handles per-node lifecycle including `SHUTDOWN → INITIALIZED` restart on both platforms.

**changed**

- Old rgb-lib-backed `UTEXOWallet` removed; `src/index.ts` updated accordingly.
- README fully rewritten to document `UTEXOWallet`, both signers, lifecycle phases, method reference, and core workflows.

---
