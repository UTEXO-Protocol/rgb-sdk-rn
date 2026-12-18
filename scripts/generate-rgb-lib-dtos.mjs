// UniFFI records -> the typed React Native DTOs. Rust stays in rgb-lib's bindings.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The Kotlin package of the pinned Android binding (iOS has its own pin).
const { kotlinPackage } = JSON.parse(
  fs.readFileSync(path.join(root, 'src/bindings/rgb-lib/manifest.json'), 'utf8')
).android;
/**
 * Reads of DTO fields that rgb-lib names differently. rgb-lib has
 * `rejectList` (a URL or an EVM contract) for `rejectListUrl`: the DTO keeps
 * the URL, and an EVM reject list reads as none, as in rgb-sdk-web.
 */
const fieldReads = {
  rejectListUrl: {
    kotlin: '(v.rejectList as? RgbRejectListInfo.Url)?.url',
    swift:
      '{ if case .url(let url)? = v.rejectList { return url as Any }; return NSNull() }()',
  },
};
const records = {
  Balance: { settled: 'decimal', future: 'decimal', spendable: 'decimal' },
  BtcBalance: { vanilla: 'record', colored: 'record' },
  Media: { filePath: 'string', digest: 'string', mime: 'string' },
  Outpoint: { txid: 'string', vout: 'number' },
  ReceiveData: {
    invoice: 'string',
    recipientId: 'string',
    expirationTimestamp: 'decimal',
    batchTransferIdx: 'number',
    publicKey: 'string',
    address: 'string?',
  },
  OperationResult: {
    txid: 'string',
    batchTransferIdx: 'number',
    entropy: 'decimal',
  },
  PendingVanillaTx: { txid: 'string', type: 'enum' },
  BlockTime: { height: 'number', timestamp: 'decimal' },
  Transaction: {
    transactionType: 'enum',
    txid: 'string',
    received: 'decimal',
    sent: 'decimal',
    fee: 'decimal',
    confirmationTime: 'record?',
  },
  Utxo: {
    outpoint: 'record',
    btcAmount: 'decimal',
    colorable: 'bool',
    exists: 'bool',
  },
  RgbAllocation: { assetId: 'string?', assignment: 'record', settled: 'bool' },
  Unspent: {
    utxo: 'record',
    rgbAllocations: 'records',
    pendingBlinded: 'number',
  },
  TransferTransportEndpoint: {
    endpoint: 'string',
    transportType: 'enum',
    used: 'bool',
  },
  Transfer: {
    idx: 'number',
    batchTransferIdx: 'number',
    createdAt: 'decimal',
    updatedAt: 'decimal',
    status: 'enum',
    requestedAssignment: 'record?',
    assignments: 'records',
    kind: 'enum',
    txid: 'string?',
    recipientId: 'string?',
    receiveUtxo: 'record?',
    changeUtxos: 'records',
    expirationTimestamp: 'decimal?',
    transportEndpoints: 'records',
    invoiceString: 'string?',
    consignmentPath: 'string?',
  },
  TokenLight: {
    index: 'number',
    ticker: 'string?',
    name: 'string?',
    details: 'string?',
    embeddedMedia: 'bool',
    media: 'record?',
    reserves: 'bool',
  },
  Metadata: {
    assetSchema: 'enum',
    initialSupply: 'decimal',
    maxSupply: 'decimal',
    knownCirculatingSupply: 'decimal',
    timestamp: 'decimal',
    name: 'string',
    precision: 'number',
    ticker: 'string?',
    details: 'string?',
    rejectListUrl: 'string?',
    linkedFromContract: 'string?',
    linkedToContract: 'string?',
  },
  ReceivedMint: {
    opid: 'string',
    lockId: 'string',
    amount: 'decimal',
    beforeBlock: 'decimal',
    evmChainId: 'decimal',
    bridgeContract: 'string',
  },
  InvoiceData: {
    recipientId: 'string',
    assetSchema: 'enum?',
    assetId: 'string?',
    assignment: 'record',
    assignmentName: 'string?',
    expirationTimestamp: 'decimal?',
    transportEndpoints: 'strings',
    publicKey: 'string?',
    encryption: 'enum',
  },
  // rgb-lib 0.3.0-beta.8: inspection and validation of consignments, PSBTs.
  PsbtInputInfo: { outpoint: 'record', amountSat: 'decimal', isMine: 'bool' },
  PsbtOutputInfo: {
    address: 'string?',
    scriptPubkeyHex: 'string',
    amountSat: 'decimal',
    isOpReturn: 'bool',
    isMine: 'bool',
  },
  PsbtInspection: {
    txid: 'string',
    inputs: 'records',
    outputs: 'records',
    totalInputSat: 'decimal',
    totalOutputSat: 'decimal',
    // rgb-lib 0.3.0-beta.9: none when the outputs exceed the inputs.
    feeSat: 'decimal?',
    signatureCount: 'number',
    sizeVbytes: 'decimal',
  },
  WalletDescriptors: { colored: 'string', vanilla: 'string' },
  WitnessWithoutProof: { txid: 'string', details: 'string' },
  SpvProofFill: { withoutProof: 'records', rewritten: 'bool' },
  Opout: { opid: 'string', assignmentType: 'enum', index: 'number' },
  RgbInputInfo: { opout: 'record', vin: 'number?', assignment: 'record?' },
  RgbOutputInfo: {
    txid: 'string?',
    vout: 'number?',
    blinding: 'decimal?',
    assignment: 'record',
    isConcealed: 'bool',
    recipientId: 'string?',
    isTerminal: 'bool?',
  },
  RgbTransitionInfo: {
    type: 'enum',
    opid: 'string',
    inputs: 'records',
    outputs: 'records',
    globals: 'records',
    metadata: 'records',
  },
  RgbOperationInfo: {
    assetId: 'string',
    committedTransitionCount: 'number',
    committedInputCount: 'number',
    transitions: 'records',
  },
  RgbInspection: {
    txid: 'string',
    closeMethod: 'enum',
    commitmentHex: 'string',
    operations: 'records',
  },
  RgbMediaInfo: { digest: 'string', mime: 'string' },
  RgbEvmContractInfo: { chainId: 'decimal', address: 'string' },
  RgbGenesisInfo: {
    chainNet: 'string',
    timestamp: 'decimal',
    issuer: 'string',
    name: 'string',
    ticker: 'string?',
    details: 'string?',
    precision: 'number',
    issuedSupply: 'decimal?',
    maxSupply: 'decimal?',
    linkedFromContract: 'string?',
    bridgeLocation: 'record?',
    rejectList: 'record?',
    media: 'records',
    outputs: 'records',
  },
  ConsignmentInspection: {
    consignmentId: 'string',
    version: 'number',
    isTransfer: 'bool',
    assetId: 'string',
    assetSchema: 'enum',
    genesis: 'record',
    witnesses: 'records',
  },
  ValidatedWitness: {
    txid: 'string',
    status: 'record',
    fromConsignment: 'bool',
  },
  ConsignmentValidation: {
    consignmentId: 'string',
    isTransfer: 'bool',
    assetId: 'string',
    assetSchema: 'enum',
    safeHeight: 'number?',
    witnesses: 'records',
    warnings: 'records',
    inspection: 'record?',
  },
  LinkBeginResult: { psbt: 'string', batchTransferIdx: 'number?' },
};
const common = {
  assetId: 'string',
  name: 'string',
  precision: 'number',
  details: 'string?',
  timestamp: 'decimal',
  addedAt: 'decimal',
  balance: 'record',
  media: 'record?',
};
for (const [name, fields] of Object.entries({
  AssetNia: { ticker: 'string', issuedSupply: 'decimal' },
  AssetCfa: { issuedSupply: 'decimal' },
  AssetUda: { ticker: 'string', token: 'record?' },
  // rgb-lib 0.3.0-beta.9: IFA and BFA may be issued without a ticker.
  AssetIfa: {
    ticker: 'string?',
    initialSupply: 'decimal',
    maxSupply: 'decimal',
    knownCirculatingSupply: 'decimal',
    rejectListUrl: 'string?',
  },
  AssetBfa: {
    ticker: 'string?',
    knownCirculatingSupply: 'decimal',
    rejectListUrl: 'string?',
  },
}))
  records[name] = { ...common, ...fields };
const expr = (type, value, swift) => {
  const optional = type.endsWith('?');
  type = type.replace('?', '');
  const basic = (v) =>
    ({
      decimal: swift ? `String(${v})` : `${v}.toString()`,
      number: swift ? `NSNumber(value: ${v})` : `${v}.toDouble()`,
      bool: v,
      string: v,
      strings: v,
      enum: `rgbEnum(${v})`,
      record: `rgbDto(${v})`,
      records: swift ? `${v}.map { rgbDto($0) }` : `${v}.map { rgbDto(it) }`,
    })[type];
  if (!optional) return basic(value);
  return swift
    ? `${value}.map { ${basic('$0')} as Any } ?? NSNull()`
    : `${value}?.let { ${basic('it')} }`;
};
let swift = `// Generated by scripts/generate-rgb-lib-dtos.mjs. Do not edit.
#if canImport(RGBLib)
import Foundation
import RGBLib
func rgbEnum<T>(_ value: T) -> String {
  let text = String(describing: value)
  return text.prefix(1).uppercased() + text.dropFirst()
}
func rgbNetwork(_ value: RGBLib.BitcoinNetwork) -> String {
  switch value {
  case .mainnet: return "mainnet"
  case .testnet: return "testnet"
  case .testnet4: return "testnet4"
  case .signet: return "signet"
  case .regtest: return "regtest"
  case .signetCustom: return "utexo"
  // RGBLib is built with library evolution; JS rejects an unknown network.
  @unknown default: return String(describing: value)
  }
}
func rgbDto(_ v: RGBLib.Assignment) -> [String: Any] {
  switch v {
  case .fungible(let n): return ["type":"Fungible","amount":String(n)]
  case .inflationRight(let n): return ["type":"InflationRight","amount":String(n)]
  case .any: return ["type":"Any","amount":NSNull()]
  case .nonFungible: return ["type":"NonFungible","amount":NSNull()]
  case .mintRight: return ["type":"MintRight","amount":NSNull()]
  case .linkRight: return ["type":"LinkRight","amount":NSNull()]
  // JS rejects an unknown assignment type instead of guessing one.
  @unknown default: return ["type":rgbEnum(v),"amount":NSNull()]
  }
}
// rgb-lib's enums with data: { type, ... } objects, every field present.
func rgbDto(_ v: RGBLib.TransitionGlobal) -> [String: Any] {
  switch v {
  case .issuedSupply(let n): return ["type":"IssuedSupply","value":String(n)]
  case .burnedAsset(let n): return ["type":"BurnedAsset","value":String(n)]
  case .burnedInflation(let n): return ["type":"BurnedInflation","value":String(n)]
  case .burnReason(let reason): return ["type":"BurnReason","value":reason]
  case .linkedToContract(let id): return ["type":"LinkedToContract","value":id]
  @unknown default: return ["type":rgbEnum(v),"value":NSNull()]
  }
}
func rgbDto(_ v: RGBLib.TransitionMetadata) -> [String: Any] {
  switch v {
  case .allowedInflation(let n): return ["type":"AllowedInflation","value":String(n)]
  case .beforeBlock(let n): return ["type":"BeforeBlock","value":String(n)]
  @unknown default: return ["type":rgbEnum(v),"value":NSNull()]
  }
}
func rgbDto(_ v: RGBLib.RgbBridgeLocationInfo) -> [String: Any] {
  switch v {
  case .evm(let contract): return ["type":"Evm","url":NSNull(),"contract":rgbDto(contract)]
  @unknown default: return ["type":rgbEnum(v),"url":NSNull(),"contract":NSNull()]
  }
}
func rgbDto(_ v: RGBLib.RgbRejectListInfo) -> [String: Any] {
  switch v {
  case .url(let url): return ["type":"Url","url":url,"contract":NSNull()]
  case .evm(let contract): return ["type":"Evm","url":NSNull(),"contract":rgbDto(contract)]
  @unknown default: return ["type":rgbEnum(v),"url":NSNull(),"contract":NSNull()]
  }
}
func rgbDto(_ v: RGBLib.WitnessValidationStatus) -> [String: Any] {
  switch v {
  case .mined(let height, let timestamp, let blockHash): return ["type":"Mined","height":NSNumber(value:height),"timestamp":String(timestamp),"blockHash":blockHash.map { $0 as Any } ?? NSNull()]
  case .tentative: return ["type":"Tentative","height":NSNull(),"timestamp":NSNull(),"blockHash":NSNull()]
  case .ignored: return ["type":"Ignored","height":NSNull(),"timestamp":NSNull(),"blockHash":NSNull()]
  case .archived: return ["type":"Archived","height":NSNull(),"timestamp":NSNull(),"blockHash":NSNull()]
  @unknown default: return ["type":rgbEnum(v),"height":NSNull(),"timestamp":NSNull(),"blockHash":NSNull()]
  }
}
func rgbDto(_ v: RGBLib.ValidationWarning) -> [String: Any] {
  switch v {
  case .unsafeHistory(let txids): return ["type":"UnsafeHistory","txids":txids,"bundleId":NSNull(),"txid":NSNull(),"details":NSNull()]
  case .invalidSpvProof(let bundleId, let txid): return ["type":"InvalidSpvProof","txids":[String](),"bundleId":bundleId,"txid":txid,"details":NSNull()]
  case .other(let details): return ["type":"Other","txids":[String](),"bundleId":NSNull(),"txid":NSNull(),"details":details]
  @unknown default: return ["type":rgbEnum(v),"txids":[String](),"bundleId":NSNull(),"txid":NSNull(),"details":NSNull()]
  }
}
`;
let kotlin = `// Generated by scripts/generate-rgb-lib-dtos.mjs. Do not edit.
package com.utexo.rgblibrn
import ${kotlinPackage}.*
internal fun rgbEnum(value: Enum<*>) = value.name.lowercase().split('_').joinToString("") { it.replaceFirstChar { c -> c.uppercase() } }
internal fun rgbNetwork(value: BitcoinNetwork) = when(value) {
  BitcoinNetwork.MAINNET -> "mainnet"
  BitcoinNetwork.TESTNET -> "testnet"
  BitcoinNetwork.TESTNET4 -> "testnet4"
  BitcoinNetwork.SIGNET -> "signet"
  BitcoinNetwork.REGTEST -> "regtest"
  BitcoinNetwork.SIGNET_CUSTOM -> "utexo"
}
internal fun rgbDto(v: Assignment): Map<String, Any?> = when(v) {
  is Assignment.Fungible -> mapOf("type" to "Fungible", "amount" to v.amount.toString())
  is Assignment.InflationRight -> mapOf("type" to "InflationRight", "amount" to v.amount.toString())
  Assignment.Any -> mapOf("type" to "Any", "amount" to null)
  Assignment.NonFungible -> mapOf("type" to "NonFungible", "amount" to null)
  Assignment.MintRight -> mapOf("type" to "MintRight", "amount" to null)
  Assignment.LinkRight -> mapOf("type" to "LinkRight", "amount" to null)
}
// rgb-lib's enums with data: { type, ... } objects, every field present.
internal fun rgbDto(v: TransitionGlobal): Map<String, Any?> = when(v) {
  is TransitionGlobal.IssuedSupply -> mapOf("type" to "IssuedSupply", "value" to v.amount.toString())
  is TransitionGlobal.BurnedAsset -> mapOf("type" to "BurnedAsset", "value" to v.amount.toString())
  is TransitionGlobal.BurnedInflation -> mapOf("type" to "BurnedInflation", "value" to v.amount.toString())
  is TransitionGlobal.BurnReason -> mapOf("type" to "BurnReason", "value" to v.reason)
  is TransitionGlobal.LinkedToContract -> mapOf("type" to "LinkedToContract", "value" to v.contractId)
}
internal fun rgbDto(v: TransitionMetadata): Map<String, Any?> = when(v) {
  is TransitionMetadata.AllowedInflation -> mapOf("type" to "AllowedInflation", "value" to v.amount.toString())
  is TransitionMetadata.BeforeBlock -> mapOf("type" to "BeforeBlock", "value" to v.block.toString())
}
internal fun rgbDto(v: RgbBridgeLocationInfo): Map<String, Any?> = when(v) {
  is RgbBridgeLocationInfo.Evm -> mapOf("type" to "Evm", "url" to null, "contract" to rgbDto(v.contract))
}
internal fun rgbDto(v: RgbRejectListInfo): Map<String, Any?> = when(v) {
  is RgbRejectListInfo.Url -> mapOf("type" to "Url", "url" to v.url, "contract" to null)
  is RgbRejectListInfo.Evm -> mapOf("type" to "Evm", "url" to null, "contract" to rgbDto(v.contract))
}
internal fun rgbDto(v: WitnessValidationStatus): Map<String, Any?> = when(v) {
  is WitnessValidationStatus.Mined -> mapOf("type" to "Mined", "height" to v.height.toDouble(), "timestamp" to v.timestamp.toString(), "blockHash" to v.blockHash)
  WitnessValidationStatus.Tentative -> mapOf("type" to "Tentative", "height" to null, "timestamp" to null, "blockHash" to null)
  WitnessValidationStatus.Ignored -> mapOf("type" to "Ignored", "height" to null, "timestamp" to null, "blockHash" to null)
  WitnessValidationStatus.Archived -> mapOf("type" to "Archived", "height" to null, "timestamp" to null, "blockHash" to null)
}
internal fun rgbDto(v: ValidationWarning): Map<String, Any?> = when(v) {
  is ValidationWarning.UnsafeHistory -> mapOf("type" to "UnsafeHistory", "txids" to v.txids, "bundleId" to null, "txid" to null, "details" to null)
  is ValidationWarning.InvalidSpvProof -> mapOf("type" to "InvalidSpvProof", "txids" to emptyList<String>(), "bundleId" to v.bundleId, "txid" to v.txid, "details" to null)
  is ValidationWarning.Other -> mapOf("type" to "Other", "txids" to emptyList<String>(), "bundleId" to null, "txid" to null, "details" to v.details)
}
`;
for (const [name, fields] of Object.entries(records)) {
  const entries = Object.entries(fields).map(([field, type]) => ({
    key:
      name === 'Transfer' && field === 'expirationTimestamp'
        ? 'expiration'
        : field,
    field,
    type,
  }));
  swift += `func rgbDto(_ v: RGBLib.${name}) -> [String: Any] {\n  var result: [String: Any] = [\n${entries.map((e) => `    "${e.key}": ${fieldReads[e.field]?.swift ?? expr(e.type, `v.${e.field}`, true)},`).join('\n')}\n  ]\n`;
  kotlin += `internal fun rgbDto(v: ${name}): Map<String, Any?> {\n  val result = mutableMapOf<String, Any?>(\n${entries.map((e) => `    "${e.key}" to ${fieldReads[e.field]?.kotlin ?? expr(e.type, `v.${e.field}`, false)},`).join('\n')}\n  )\n`;
  if (name === 'TokenLight') {
    swift +=
      '  result["attachments"] = v.attachments.sorted { $0.key < $1.key }.map { key, media in var item = rgbDto(media); item["key"] = NSNumber(value:key); return item }\n';
    kotlin +=
      '  result["attachments"] = v.attachments.toSortedMap().map { (key, media) -> rgbDto(media) + ("key" to key.toDouble()) }\n';
  }
  if (name === 'InvoiceData') {
    swift +=
      '  result["network"] = rgbNetwork(v.network)\n  result["unknownQueryParams"] = v.unknownQueryParams.sorted { $0.key < $1.key }.map { ["key":$0.key, "value":$0.value] }\n';
    kotlin +=
      '  result["network"] = rgbNetwork(v.network)\n  result["unknownQueryParams"] = v.unknownQueryParams.toSortedMap().map { (key,value) -> mapOf("key" to key,"value" to value) }\n';
  }
  if (name.startsWith('Asset')) {
    const absent = [
      'ticker',
      'details',
      'issuedSupply',
      'initialSupply',
      'maxSupply',
      'knownCirculatingSupply',
      'media',
      'token',
      'rejectListUrl',
    ].filter((f) => !fields[f]);
    swift +=
      `  result["schema"] = "${name.slice(5)}"\n` +
      absent.map((f) => `  result["${f}"] = NSNull()\n`).join('');
    kotlin +=
      `  result["schema"] = "${name.slice(5)}"\n` +
      absent.map((f) => `  result["${f}"] = null\n`).join('');
  }
  swift += '  return result\n}\n';
  kotlin += '  return result\n}\n';
}
swift +=
  'func rgbDto(_ v: RGBLib.Assets) -> [[String: Any]] {\n  var result: [[String: Any]] = []\n';
for (const field of ['nia', 'ifa', 'bfa', 'cfa', 'uda'])
  swift += `  result.append(contentsOf: (v.${field} ?? []).map { rgbDto($0) })\n`;
swift += '  return result\n}\n#endif\n';
kotlin +=
  'internal fun rgbDto(v: Assets): List<Map<String, Any?>> = v.nia.orEmpty().map { rgbDto(it) } + v.ifa.orEmpty().map { rgbDto(it) } + v.bfa.orEmpty().map { rgbDto(it) } + v.cfa.orEmpty().map { rgbDto(it) } + v.uda.orEmpty().map { rgbDto(it) }\n';
for (const [file, content] of [
  ['ios/RgbLibDtos.swift', swift],
  ['android/src/main/java/com/utexo/rgblibrn/RgbLibDtos.kt', kotlin],
]) {
  const dest = path.join(root, file);
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(dest) || fs.readFileSync(dest, 'utf8') !== content)
      throw Error(`${file} needs regeneration`);
  } else fs.writeFileSync(dest, content);
}
