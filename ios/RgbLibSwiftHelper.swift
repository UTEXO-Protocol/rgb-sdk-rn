#if canImport(RGBLib)
import Foundation
import CryptoKit
import Darwin
import RGBLib

private struct RgbBridgeFailure: Error {
  let code: String
  let message: String
}
private func rgbInvalid(_ message: String) -> RgbBridgeFailure {
  RgbBridgeFailure(code: "INVALID_CONFIG", message: message)
}
/// A send argument rgb-lib would refuse; the JS engine checks these first.
private func rgbBadParam(_ message: String) -> RgbBridgeFailure {
  RgbBridgeFailure(code: "INVALID_PARAMS", message: message)
}
/// The rejection message of an rgb-lib error. `WalletSettingMismatch` carries
/// its fields as JSON (`setting`, `expected`, `provided`), which the JS engine
/// reads into `WALLET_SETTING_MISMATCH`; the bridge passes only a code and a
/// message.
func rgbLibMessage(_ error: RGBLib.RgbLibError) -> String {
  if case let .WalletSettingMismatch(setting, expected, provided) = error {
    return rgbJsonText(["setting": setting, "expected": expected, "provided": provided])
  }
  return String(describing: error)
}
private func rgbJsonText(_ value: [String: Any]) -> String {
  guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]),
        let text = String(data: data, encoding: .utf8) else { return "{}" }
  return text
}
/// `RESTORE_ROLLED_BACK`'s message: JSON with the reason and the rejection
/// that made the restored wallet fail to open, so the app learns why.
private func rgbRolledBack(_ error: Error) -> String {
  let cause: [String: Any]
  switch error {
  case let failure as RgbBridgeFailure: cause = ["code": failure.code, "message": failure.message]
  case let failure as RGBLib.RgbLibError: cause = ["code": rgbLibErrorCode(failure), "message": rgbLibMessage(failure)]
  default: cause = ["code": "NATIVE_ERROR", "message": "The restored wallet does not open"]
  }
  return rgbJsonText(["message": "The restored wallet does not open; the previous wallet was put back", "cause": cause])
}
/// `RGB_LIB_<Variant>` with rgb-lib's own variant name (`RecipientIDDuplicated`,
/// not UniFFI's `RecipientIdDuplicated`), matching the Kotlin bridge. Used for rejections and for per-transfer refresh failures.
/// The case name comes from reflection (payload cases) or the bare case text
/// (payload-free cases), never from a type-qualified description.
func rgbLibErrorCode(_ error: RGBLib.RgbLibError) -> String {
  let described = String(describing: error).prefix { $0 != "(" }
  let name = Mirror(reflecting: error).children.first?.label
    ?? String(described.split(separator: ".").last ?? "")
  guard let first = name.first, first.isLetter, name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else {
    return "RGB_LIB_Unknown"
  }
  return "RGB_LIB_" + rgbLibErrorName(name.prefix(1).uppercased() + name.dropFirst())
}
private struct RgbParams {
  let values: [String: Any]
  func optional(_ key: String) -> String? { values[key] as? String }
  func has(_ key: String) -> Bool { values[key] != nil && !(values[key] is NSNull) }
  func string(_ key: String) throws -> String {
    guard let value = optional(key) else { throw rgbInvalid("Missing \(key)") }
    return value
  }
  func bool(_ key: String) throws -> Bool {
    guard let value = values[key] as? Bool else { throw rgbInvalid("Invalid \(key)") }
    return value
  }
  /// A nullable boolean: nil when absent or null.
  func optionalBool(_ key: String) throws -> Bool? { has(key) ? try bool(key) : nil }
  func strings(_ key: String) throws -> [String] {
    guard let value = values[key] as? [String] else { throw rgbInvalid("Invalid \(key)") }
    return value
  }
  func amount(_ key: String) throws -> UInt64 {
    guard let text = optional(key), !text.isEmpty, text.allSatisfy({ $0 >= "0" && $0 <= "9" }), let n = UInt64(text) else { throw rgbInvalid("Invalid decimal \(key)") }
    return n
  }
  func number<T: FixedWidthInteger>(_ key: String, _ type: T.Type) throws -> T {
    guard let value = values[key] as? NSNumber, let n = T(exactly: value.doubleValue) else { throw rgbInvalid("Invalid \(key)") }
    return n
  }
}
private func rgbSchema(_ name: String) throws -> RGBLib.AssetSchema {
  switch name {
  case "Nia": return .nia
  case "Uda": return .uda
  case "Cfa": return .cfa
  case "Ifa": return .ifa
  case "Bfa": return .bfa
  default: throw rgbInvalid("Unknown asset schema")
  }
}
private func rgbReceiveAssignment(_ kind: String?, _ amount: UInt64?) throws -> RGBLib.Assignment {
  switch kind ?? (amount == nil ? "Any" : "Fungible") {
  case "Fungible":
    guard let amount else { throw rgbInvalid("Fungible receive requires an amount") }
    return .fungible(amount: amount)
  case "InflationRight":
    guard let amount else { throw rgbInvalid("InflationRight receive requires an amount") }
    return .inflationRight(amount: amount)
  case "NonFungible", "MintRight", "Any":
    guard amount == nil else { throw rgbInvalid("This assignment kind takes no amount") }
    return kind == "NonFungible" ? .nonFungible : kind == "MintRight" ? .mintRight : .any
  default: throw rgbInvalid("Unknown assignment kind")
  }
}
/// Provenance of the linked RGBLib framework (the pin's version and rgb-lib
/// commit), written by scripts/setup-rgb-lib-bindings.mjs. Empty when missing.
private func rgbArtifactInfo() -> [String: Any] {
  guard let url = Bundle(for: RGBLib.Wallet.self).url(forResource: "rgb-lib-version", withExtension: "json"),
        let data = try? Data(contentsOf: url),
        let info = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return [:] }
  return info
}
private func rgbReceiveAmountPolicy(_ name: String) throws -> RGBLib.ReceiveAmountPolicy {
  switch name {
  case "Whatever": return .whatever
  case "Exact": return .exact
  case "AtLeast": return .atLeast
  default: throw rgbInvalid("Unknown receiveAmountPolicy")
  }
}
private func rgbEncryption(_ name: String) throws -> RGBLib.Encryption {
  switch name {
  case "Required": return .required
  case "Unsupported": return .unsupported
  case "Optional": return .optional
  default: throw rgbInvalid("Unknown encryption")
  }
}
private func rgbNetworkFromName(_ name: String) throws -> RGBLib.BitcoinNetwork {
  switch name {
  case "mainnet": return .mainnet
  case "testnet": return .testnet
  case "testnet4": return .testnet4
  case "signet": return .signet
  case "regtest": return .regtest
  case "signet_custom": return .signetCustom
  case "utexo": return .signetCustom
  default: throw rgbInvalid("Unsupported Bitcoin network")
  }
}
private let rgbProfileName = "rgb-sdk-profile.json"
private let rgbLockName = ".rgb-sdk.lock"
/// rgb-lib restores into this staging directory first.
private let rgbStageName = ".restore"
/// The wallet directory a replacing restore set aside; see `recover`.
private let rgbPreviousName = ".restore-previous"
/// Directories to delete. Nothing in it is ever opened or put back; see `discard`.
private let rgbDiscardedName = ".restore-discarded"
/// Suffix of a wallet a replacing restore replaced; see `keepReplaced`.
private let rgbReplacedSuffix = ".vss-replaced-"
/// In `rgbPreviousName`: the restore asked to keep the replaced wallet.
private let rgbKeepName = "keep-replaced"
/// Entries an empty wallet directory may hold: the lock, and the wallets
/// `keepReplaced` kept, which the app deletes when it wants.
private func rgbIgnorable(_ name: String) -> Bool {
  name == rgbLockName ||
    name.range(of: "^[0-9a-fA-F]{8}\\.vss-replaced-[0-9]+(-[0-9]+)?$", options: .regularExpression) != nil
}
/// The text of `setVssState`, in the wallet directory. rgb-lib's backups
/// include it; `stage` drops it.
private let rgbVssStateName = "rgb-sdk-vss.json"
private final class RgbLibLease {
  let root: URL
  private var descriptor: Int32 = -1
  init(_ path: String) throws {
    guard path.hasPrefix("/") else { throw rgbInvalid("Storage path must be absolute") }
    root = URL(fileURLWithPath: path, isDirectory: true).resolvingSymlinksInPath().standardizedFileURL
    let fm = FileManager.default
    try fm.createDirectory(at: root, withIntermediateDirectories: true)
    if try !fm.fileExists(atPath: root.appendingPathComponent(rgbProfileName).path) &&
       fm.contentsOfDirectory(atPath: root.path).contains(where: { !rgbIgnorable($0) }) {
      throw RgbBridgeFailure(code: "WALLET_STORAGE_NOT_EMPTY", message: "Use a separate empty wallet directory")
    }
    descriptor = Darwin.open(root.appendingPathComponent(rgbLockName).path, O_CREAT | O_RDWR, 0o600)
    guard descriptor >= 0 else { throw rgbInvalid("Cannot open wallet storage lock") }
    if flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
      Darwin.close(descriptor); descriptor = -1
      throw RgbBridgeFailure(code: "WALLET_STORAGE_IN_USE", message: "Wallet storage is already in use")
    }
  }
  deinit { release() }
  func release() {
    if descriptor >= 0 { flock(descriptor, LOCK_UN); Darwin.close(descriptor); descriptor = -1 }
  }
}
private final class RgbLibSession {
  var wallet: RGBLib.Wallet?
  let lease: RgbLibLease
  var profile: [String: Any]
  var online: RGBLib.Online?
  /// Serializes calls on this native handle; other sessions run independently.
  let lock = NSLock()
  init(wallet: RGBLib.Wallet, lease: RgbLibLease, profile: [String: Any]) {
    self.wallet = wallet; self.lease = lease; self.profile = profile
  }
  func requireOnline() throws -> RGBLib.Online {
    guard let value = online else { throw RgbBridgeFailure(code: "WALLET_OFFLINE", message: "Call unlock first") }
    return value
  }
  func save() throws {
    guard let wallet else { throw rgbInvalid("Wallet is closed") }
    let data = try JSONSerialization.data(withJSONObject: profile)
    try data.write(to: URL(fileURLWithPath: wallet.getWalletDir()).appendingPathComponent(rgbProfileName), options: .atomic)
    try data.write(to: lease.root.appendingPathComponent(rgbProfileName), options: .atomic)
  }
}

/// All wallet operations call generated UniFFI methods.
/// The registry lock is held only for handle lookup and ownership changes; each
/// session's lock serializes its own native calls, including slow indexer I/O.
@objc(RgbLibSwiftHelper)
public final class RgbLibSwiftHelper: NSObject {
  private static let registry = NSLock()
  private static var sessions: [String: RgbLibSession] = [:]

  @objc(execute:params:)
  public static func execute(_ operation: String, params: NSDictionary) -> NSDictionary {
    do { return ["result": try call(operation, RgbParams(values: params as? [String: Any] ?? [:]))] }
    catch let error as RgbBridgeFailure { return ["error": ["code": error.code, "message": error.message]] }
    catch let error as RGBLib.RgbLibError { return ["error": ["code": rgbLibErrorCode(error), "message": rgbLibMessage(error)]] }
    catch { return ["error": ["code": "NATIVE_BRIDGE_ERROR", "message": "RGB Lib native bridge operation failed"]] }
  }
  /// Opens the rgb-lib wallet. A reuse flag passed as nil takes the value the
  /// wallet was created with: rgb-lib checks the flags against its manifest
  /// before it writes anything (WalletSettingMismatch), so a refused open
  /// leaves nothing behind and is tried again with the recorded value, at most
  /// once per flag. A new wallet, or one from before rgb-lib's manifest, gets
  /// false. A given flag is strict.
  private static func openWallet(_ data: (Bool, Bool) -> RGBLib.WalletData, _ keys: RGBLib.SinglesigKeys, _ vanilla: Bool?, _ colored: Bool?) throws -> RGBLib.Wallet {
    var v = vanilla ?? false
    var c = colored ?? false
    while true {
      do {
        return try RGBLib.Wallet(walletData: data(v, c), keys: keys)
      } catch let RGBLib.RgbLibError.WalletSettingMismatch(setting, expected, provided) {
        let stored: Bool
        switch expected {
        case "true": stored = true
        case "false": stored = false
        default: throw RGBLib.RgbLibError.WalletSettingMismatch(setting: setting, expected: expected, provided: provided)
        }
        if setting == "address_reuse_vanilla" && vanilla == nil && stored != v { v = stored }
        else if setting == "address_reuse_colored_auto" && colored == nil && stored != c { c = stored }
        else { throw RGBLib.RgbLibError.WalletSettingMismatch(setting: setting, expected: expected, provided: provided) }
      }
    }
  }
  private static func open(_ p: RgbParams) throws -> String {
    let net = try p.string("network")
    let witnessName = try p.string("witnessVersion")
    let witness: RGBLib.WitnessVersion
    switch witnessName {
    case "taproot": witness = .taproot
    case "segwit-v0": witness = .segWitV0
    default: throw rgbInvalid("Unsupported witness version")
    }
    // A mnemonic, public keys, or both (which must match). Keys alone are watch-only.
    let mnemonic = p.optional("mnemonic")
    var given: (vanilla: String, colored: String, fingerprint: String)?
    if let vanilla = p.optional("accountXpubVanilla") {
      given = (vanilla, try p.string("accountXpubColored"), try p.string("masterFingerprint"))
    }
    var keys: (vanilla: String, colored: String, fingerprint: String)
    if let mnemonic {
      let derived = try RGBLib.restoreKeys(bitcoinNetwork: rgbNetworkFromName(net), mnemonic: mnemonic, witnessVersion: witness)
      keys = (derived.accountXpubVanilla, derived.accountXpubColored, derived.masterFingerprint)
      if let given, given.vanilla != keys.vanilla || given.colored != keys.colored
        || given.fingerprint.lowercased() != keys.fingerprint.lowercased() {
        throw rgbInvalid("The public keys do not match the mnemonic")
      }
    } else if let given {
      keys = given
    } else {
      throw rgbInvalid("A mnemonic or public keys are required")
    }
    let max = try p.number("maxAllocationsPerUtxo", UInt32.self)
    guard max > 0 else { throw rgbInvalid("maxAllocationsPerUtxo must be positive") }
    // Chosen by the JS engine: on mainnet without allowRecklessSchemas, only
    // the schemas rgb-lib allows there (it refuses IFA and BFA).
    let schemas = try p.strings("supportedSchemas").map(rgbSchema)
    let reckless = try p.bool("allowRecklessSchemas")
    let text = "\(net):\(witnessName):\(keys.vanilla):\(keys.colored)"
    let id = SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    let expected: [String: Any] = [
      "formatVersion": 1, "backend": "rgb-lib", "id": id, "network": net,
      "witnessVersion": witnessName, "maxAllocations": NSNumber(value: max),
      "masterFingerprint": keys.fingerprint, "accountXpubVanilla": keys.vanilla,
      "accountXpubColored": keys.colored
    ]
    let lease = try RgbLibLease(p.string("dataDir"))
    let pending = try recover(lease)
    let marker = lease.root.appendingPathComponent(rgbProfileName)
    var profile = expected
    var created = false
    if FileManager.default.fileExists(atPath: marker.path) {
      guard let stored = try JSONSerialization.jsonObject(with: Data(contentsOf: marker)) as? [String: Any],
        expected.allSatisfy({ key, value in (stored[key] as? NSObject)?.isEqual(value) == true }) else {
        throw RgbBridgeFailure(code: "WALLET_PROFILE_MISMATCH", message: "Storage belongs to a different wallet profile")
      }
      profile = stored
    } else {
      guard try FileManager.default.contentsOfDirectory(atPath: lease.root.path).allSatisfy(rgbIgnorable) else {
        throw RgbBridgeFailure(code: "WALLET_STORAGE_NOT_EMPTY", message: "Use a separate empty wallet directory")
      }
      try JSONSerialization.data(withJSONObject: expected).write(to: marker, options: .atomic)
      created = true
    }
    let session: RgbLibSession
    do {
      let wallet: RGBLib.Wallet
      do {
        // rgb-lib records both address-reuse flags when it creates the wallet and
        // refuses another value later (WalletSettingMismatch); nil adopts it.
        let network = try rgbNetworkFromName(net)
        wallet = try openWallet(
          { vanilla, colored in RGBLib.WalletData(dataDir: lease.root.path, bitcoinNetwork: network, databaseType: .sqlite, maxAllocationsPerUtxo: max, supportedSchemas: schemas, allowRecklessSchemas: reckless, addressReuseVanilla: vanilla, addressReuseColoredAuto: colored) },
          RGBLib.SinglesigKeys(accountXpubVanilla: keys.vanilla, accountXpubColored: keys.colored, vanillaKeychain: nil, masterFingerprint: keys.fingerprint, mnemonic: mnemonic, witnessVersion: witness),
          try p.optionalBool("reuseAddresses"), try p.optionalBool("reuseColoredAddresses")
        )
      } catch {
        guard pending else { throw error }
        // The restored wallet does not open: the previous one is still there.
        try rollback(lease)
        throw RgbBridgeFailure(code: "RESTORE_ROLLED_BACK", message: rgbRolledBack(error))
      }
      // The restored wallet opens: the previous one can go, or, when the
      // restore asked for it, is kept aside for the app. If keeping it fails,
      // the next open tries again; see `keepReplaced`.
      if pending {
        let previous = lease.root.appendingPathComponent(rgbPreviousName)
        if FileManager.default.fileExists(atPath: previous.appendingPathComponent(rgbKeepName).path) {
          try? keepReplaced(lease)
        } else {
          try discard(lease, previous)
        }
      }
      session = RgbLibSession(wallet: wallet, lease: lease, profile: profile)
      try session.save()
    } catch {
      // The directory was empty before this call: return it to that state, or
      // the profile written above would bind it to keys rgb-lib rejected.
      if created {
        let fm = FileManager.default
        for name in (try? fm.contentsOfDirectory(atPath: lease.root.path)) ?? [] where !rgbIgnorable(name) {
          try? fm.removeItem(at: lease.root.appendingPathComponent(name))
        }
      }
      throw error
    }
    let handle = UUID().uuidString
    registry.lock(); sessions[handle] = session; registry.unlock()
    return handle
  }
  /// The state a replacing restore left, which may have failed or been killed
  /// at any step. The last step of `replaceWallet` is the rename that installs
  /// the restored wallet, and wallet directories are only ever renamed in and
  /// out of place. So both wallets present is a complete restore not yet
  /// opened: returns `true`, and `open` keeps the restored wallet once it
  /// opens, or calls `rollback`. In any other state the previous wallet and
  /// its profile are put back.
  private static func recover(_ lease: RgbLibLease) throws -> Bool {
    let fm = FileManager.default
    try? fm.removeItem(at: lease.root.appendingPathComponent(rgbDiscardedName))
    let previous = lease.root.appendingPathComponent(rgbPreviousName)
    guard fm.fileExists(atPath: previous.path) else { return false }
    try? fm.removeItem(at: lease.root.appendingPathComponent(rgbStageName))
    let aside = try asideWallets(previous)
    if !aside.isEmpty && aside.allSatisfy({ fm.fileExists(atPath: lease.root.appendingPathComponent($0.lastPathComponent).path) }) {
      return true
    }
    try rollback(lease)
    return false
  }
  /// Keeps the wallet a replacing restore set aside, once the restored wallet
  /// has opened: renamed to `<fingerprint>.vss-replaced-<time>` next to the
  /// wallet directory, for the app to check and delete. It may hold state the
  /// backup does not (newer transfers). The aside profile goes first, so a
  /// `recover` after a kill here never puts it over the restored wallet's;
  /// with the profile gone and the wallet still aside, `recover` reads a
  /// complete restore and the next `open` comes back here.
  private static func keepReplaced(_ lease: RgbLibLease) throws {
    let fm = FileManager.default
    let previous = lease.root.appendingPathComponent(rgbPreviousName)
    let profile = previous.appendingPathComponent(rgbProfileName)
    if fm.fileExists(atPath: profile.path) { try fm.removeItem(at: profile) }
    let time = Int64(Date().timeIntervalSince1970 * 1000)
    for old in try asideWallets(previous) {
      let base = "\(old.lastPathComponent)\(rgbReplacedSuffix)\(time)"
      var kept = lease.root.appendingPathComponent(base)
      var n = 1
      while fm.fileExists(atPath: kept.path) {
        kept = lease.root.appendingPathComponent("\(base)-\(n)")
        n += 1
      }
      try fm.moveItem(at: old, to: kept)
    }
    try discard(lease, previous)
  }
  private static func asideWallets(_ previous: URL) throws -> [URL] {
    try FileManager.default.contentsOfDirectory(at: previous, includingPropertiesForKeys: [.isDirectoryKey])
      .filter { try $0.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true }
  }
  /// Deletes a directory that may hold a wallet. Deleting is not atomic, and
  /// rgb-lib opens a half-deleted wallet as a new empty one, so the directory
  /// is first renamed away. What cannot be deleted now is deleted by a later
  /// `recover`.
  private static func discard(_ lease: RgbLibLease, _ dir: URL) throws {
    let fm = FileManager.default
    let discarded = lease.root.appendingPathComponent(rgbDiscardedName)
    try fm.createDirectory(at: discarded, withIntermediateDirectories: true)
    try fm.moveItem(at: dir, to: discarded.appendingPathComponent(UUID().uuidString))
    try? fm.removeItem(at: discarded)
  }
  /// Puts the wallet and profile a replacing restore set aside back in place.
  /// Only renames, so it needs no disk space, and `recover` finishes it if it
  /// fails or is killed.
  private static func rollback(_ lease: RgbLibLease) throws {
    let fm = FileManager.default
    let previous = lease.root.appendingPathComponent(rgbPreviousName)
    for old in try asideWallets(previous) {
      let target = lease.root.appendingPathComponent(old.lastPathComponent)
      if fm.fileExists(atPath: target.path) { try discard(lease, target) }
      try fm.moveItem(at: old, to: target)
    }
    let profile = previous.appendingPathComponent(rgbProfileName)
    if fm.fileExists(atPath: profile.path),
      Darwin.rename(profile.path, lease.root.appendingPathComponent(rgbProfileName).path) != 0 {
      throw RgbBridgeFailure(code: "NATIVE_ERROR", message: "Cannot recover the previous wallet")
    }
    try discard(lease, previous)
  }
  /// Restores the backup into the staging directory and checks its profile.
  /// The VSS state in the backup is replaced by `vssState` (or removed), so
  /// the state is installed and rolled back together with the wallet.
  private static func stage(_ lease: RgbLibLease, backupPath: String, password: String, vssState: String?) throws -> (dir: URL, profile: [String: Any]) {
    let fm = FileManager.default
    let stage = lease.root.appendingPathComponent(rgbStageName)
    try? fm.removeItem(at: stage)
    try fm.createDirectory(at: stage, withIntermediateDirectories: false)
    try RGBLib.restoreBackup(backupPath: backupPath, password: password, dataDir: stage.path)
    let dirs = try fm.contentsOfDirectory(at: stage, includingPropertiesForKeys: nil).filter { fm.fileExists(atPath: $0.appendingPathComponent(rgbProfileName).path) }
    guard dirs.count == 1,
      let profile = try JSONSerialization.jsonObject(with: Data(contentsOf: dirs[0].appendingPathComponent(rgbProfileName))) as? [String: Any] else {
      throw RgbBridgeFailure(code: "BACKUP_PROFILE_MISSING", message: "Backup does not contain an SDK RGB Lib profile")
    }
    guard profile["formatVersion"] as? Int == 1, profile["backend"] as? String == "rgb-lib",
      let fingerprint = profile["masterFingerprint"] as? String, fingerprint.count == 8,
      fingerprint.allSatisfy({ $0.isHexDigit }), dirs[0].lastPathComponent == fingerprint else {
      throw RgbBridgeFailure(code: "BACKUP_PROFILE_MISMATCH", message: "Invalid backup profile")
    }
    let state = dirs[0].appendingPathComponent(rgbVssStateName)
    if fm.fileExists(atPath: state.path) { try fm.removeItem(at: state) }
    if let vssState { try Data(vssState.utf8).write(to: state, options: .atomic) }
    return (dirs[0], profile)
  }
  private static func restore(backupPath: String, password: String, dataDir: String, vssState: String? = nil) throws {
    let lease = try RgbLibLease(dataDir)
    let fm = FileManager.default
    guard try fm.contentsOfDirectory(atPath: lease.root.path).allSatisfy(rgbIgnorable) else {
      throw RgbBridgeFailure(code: "WALLET_STORAGE_NOT_EMPTY", message: "Restore requires an empty directory")
    }
    defer { try? fm.removeItem(at: lease.root.appendingPathComponent(rgbStageName)) }
    let staged = try stage(lease, backupPath: backupPath, password: password, vssState: vssState)
    try fm.moveItem(at: staged.dir, to: lease.root.appendingPathComponent(staged.dir.lastPathComponent))
    try JSONSerialization.data(withJSONObject: staged.profile).write(to: lease.root.appendingPathComponent(rgbProfileName), options: .atomic)
  }
  /// Replaces the closed wallet `fingerprint` in `dataDir` with a backup of the
  /// same wallet. The SDK profile stays: the backup must have the same wallet
  /// id. The old wallet directory and profile are set aside, the profile is
  /// updated, and the restored wallet is renamed into place last: a failure
  /// before that puts the old wallet back. After it, the old one stays until
  /// `open` has opened the restored wallet; see `recover`.
  private static func replaceWallet(backupPath: String, password: String, dataDir: String, fingerprint: String, vssState: String?, keep: Bool) throws {
    let lease = try RgbLibLease(dataDir)
    let fm = FileManager.default
    // A restore that was never opened is dropped for the previous wallet.
    if try recover(lease) { try rollback(lease) }
    let marker = lease.root.appendingPathComponent(rgbProfileName)
    guard fm.fileExists(atPath: marker.path),
      let current = try JSONSerialization.jsonObject(with: Data(contentsOf: marker)) as? [String: Any],
      let name = current["masterFingerprint"] as? String, let id = current["id"] as? String else {
      throw RgbBridgeFailure(code: "WALLET_NOT_INITIALIZED", message: "No wallet to replace in this directory")
    }
    guard name.lowercased() == fingerprint.lowercased() else {
      throw RgbBridgeFailure(code: "WALLET_PROFILE_MISMATCH", message: "Storage belongs to a different wallet")
    }
    defer { try? fm.removeItem(at: lease.root.appendingPathComponent(rgbStageName)) }
    let staged = try stage(lease, backupPath: backupPath, password: password, vssState: vssState)
    guard staged.profile["id"] as? String == id, staged.dir.lastPathComponent.lowercased() == name.lowercased() else {
      throw RgbBridgeFailure(code: "BACKUP_PROFILE_MISMATCH", message: "The backup belongs to a different wallet")
    }
    let walletDir = lease.root.appendingPathComponent(name)
    let previous = lease.root.appendingPathComponent(rgbPreviousName)
    // The profile keeps the fields the app's parameters are checked against.
    // "cachedAddress" is the address cache of SDK 1.0.0-beta.45 and earlier,
    // no longer read.
    var merged = current
    merged.removeValue(forKey: "cachedAddress")
    try fm.createDirectory(at: previous, withIntermediateDirectories: false)
    do {
      try JSONSerialization.data(withJSONObject: current).write(to: previous.appendingPathComponent(rgbProfileName), options: .atomic)
      // Read by `open`: keep the replaced wallet instead of deleting it.
      if keep { try Data().write(to: previous.appendingPathComponent(rgbKeepName), options: .atomic) }
      if fm.fileExists(atPath: walletDir.path) {
        try fm.moveItem(at: walletDir, to: previous.appendingPathComponent(name))
      }
      try JSONSerialization.data(withJSONObject: merged).write(to: marker, options: .atomic)
      // Must stay the last step that can fail.
      try fm.moveItem(at: staged.dir, to: walletDir)
    } catch {
      // If this fails too, the next `recover` puts the old wallet back.
      try? rollback(lease)
      throw error
    }
  }
  /// A backup given as base64, through a private temporary file that is always deleted.
  private static func restoreBytes(_ p: RgbParams) throws {
    guard let bytes = Data(base64Encoded: try p.string("backupBase64")) else { throw rgbInvalid("Invalid backup encoding") }
    let fm = FileManager.default
    let dir = fm.temporaryDirectory.appendingPathComponent("rgb-backup-\(UUID().uuidString)", isDirectory: true)
    do { try fm.createDirectory(at: dir, withIntermediateDirectories: true) } catch {
      throw RgbBridgeFailure(code: "NATIVE_ERROR", message: "Cannot create a temporary backup directory")
    }
    defer { try? fm.removeItem(at: dir) }
    let file = dir.appendingPathComponent("wallet.backup")
    try bytes.write(to: file, options: [.atomic, .completeFileProtection])
    if let replace = p.optional("replaceFingerprint") {
      try replaceWallet(backupPath: file.path, password: p.string("password"), dataDir: p.string("dataDir"), fingerprint: replace, vssState: p.optional("vssState"), keep: p.values["keepReplaced"] as? Bool ?? false)
    } else {
      try restore(backupPath: file.path, password: p.string("password"), dataDir: p.string("dataDir"), vssState: p.optional("vssState"))
    }
  }
  /// A private temporary directory for `body`, always deleted.
  private static func withTempDir<T>(_ prefix: String, _ body: (URL) throws -> T) throws -> T {
    let fm = FileManager.default
    let dir = fm.temporaryDirectory.appendingPathComponent("\(prefix)-\(UUID().uuidString)", isDirectory: true)
    do { try fm.createDirectory(at: dir, withIntermediateDirectories: true) } catch {
      throw RgbBridgeFailure(code: "NATIVE_ERROR", message: "Cannot create a temporary directory")
    }
    defer { try? fm.removeItem(at: dir) }
    return try body(dir)
  }
  /// The media files rgb-lib keeps for an asset: its media, and a UDA token's media and attachments.
  private static func assetMediaPaths(_ w: RGBLib.Wallet, assetId: String) throws -> [String] {
    let assets = try w.listAssets(filterAssetSchemas: [])
    var media: [RGBLib.Media?] = []
    media += (assets.nia ?? []).filter { $0.assetId == assetId }.map { $0.media }
    media += (assets.ifa ?? []).filter { $0.assetId == assetId }.map { $0.media }
    media += (assets.bfa ?? []).filter { $0.assetId == assetId }.map { $0.media }
    media += (assets.cfa ?? []).filter { $0.assetId == assetId }.map { $0.media }
    for uda in (assets.uda ?? []) where uda.assetId == assetId {
      media.append(uda.media)
      media.append(uda.token?.media)
      media += (uda.token?.attachments ?? [:]).sorted { $0.key < $1.key }.map { Optional($0.value) }
    }
    var seen = Set<String>()
    return media.compactMap { $0?.filePath }.filter { seen.insert($0).inserted }
  }
  /// The indexer of `goOnline`, `validateConsignment` and `fillSpvProofs`.
  private static func indexerConfig(_ p: RgbParams) throws -> RGBLib.IndexerConfig {
    let url = try p.string("indexerUrl")
    switch try p.string("indexerKind") {
    case "electrum": return .electrum(url: url)
    case "esplora": return .esplora(url: url)
    case "bitcoind":
      let auth: RGBLib.BitcoindAuth = try p.optional("cookieFile").map { .cookieFile(path: $0) } ?? .userPass(username: p.string("username"), password: p.string("password"))
      return .bitcoind(url: url, auth: auth)
    default: throw rgbInvalid("Unsupported indexer")
    }
  }
  private static func bundleFilter(_ kind: String, _ witnessTxid: String?) throws -> RGBLib.BundleFilter {
    switch kind {
    case "All": return .all
    case "Terminals": return .terminals
    case "Witness":
      guard let txid = witnessTxid else { throw rgbInvalid("Witness bundle filter needs a txid") }
      return .witness(txid: txid)
    default: throw rgbInvalid("Unknown bundle filter")
    }
  }
  private static func writeTemp(_ dir: URL, _ name: String, _ text: String, _ what: String) throws -> URL {
    guard let data = Data(base64Encoded: text) else { throw rgbInvalid("Invalid \(what) encoding") }
    let file = dir.appendingPathComponent(name)
    try data.write(to: file)
    return file
  }
  private static func refreshed(_ result: [Int32: RGBLib.RefreshedTransfer]) -> [[String: Any]] {
    result.map { id, r -> [String: Any] in
      ["batchTransferIdx": NSNumber(value: id), "updatedStatus": r.updatedStatus.map { rgbEnum($0) as Any } ?? NSNull(), "failure": r.failure.map { ["name": rgbLibErrorCode($0), "message": String(describing: $0)] as Any } ?? NSNull()]
    }
  }
  /// rgb-lib reads consignments only from files: a private temporary one, always deleted.
  private static func inspect(_ p: RgbParams) throws -> Any {
    try withTempDir("rgb-consignment") { dir in
      let file = try writeTemp(dir, "consignment.rgb", p.string("consignment"), "consignment")
      return rgbDto(try RGBLib.inspectConsignment(consignmentPath: file.path, bundleFilter: bundleFilter(p.string("bundleFilter"), p.optional("witnessTxid"))))
    }
  }
  private static func validate(_ p: RgbParams) throws -> Any {
    try withTempDir("rgb-consignment") { dir in
      let file = try writeTemp(dir, "consignment.rgb", p.string("consignment"), "consignment")
      let ids = try p.strings("evmChainIds"), urls = try p.strings("evmRpcUrls")
      guard ids.count == urls.count else { throw rgbInvalid("Configuration arrays do not match") }
      var evm: [UInt64: String] = [:]
      for i in ids.indices {
        guard let id = UInt64(ids[i]) else { throw rgbInvalid("Invalid EVM chain") }
        evm[id] = urls[i]
      }
      let min: UInt8? = p.has("minConfirmations") ? try p.number("minConfirmations", UInt8.self) : nil
      let inspect = try p.optional("inspect").map { try bundleFilter($0, p.optional("inspectWitnessTxid")) }
      let options = RGBLib.ValidationOptions(bitcoinNetwork: try rgbNetworkFromName(p.string("network")), offchainTxid: p.optional("txid"), expectedAssetId: p.optional("expectedAssetId"), inspect: inspect)
      return rgbDto(try RGBLib.validateConsignment(consignmentPath: file.path, indexerConfig: indexerConfig(p), evmRpcUrls: evm, minConfirmations: min, options: options))
    }
  }
  private static func fillProofs(_ p: RgbParams) throws -> Any {
    try withTempDir("rgb-consignment") { dir in
      let file = try writeTemp(dir, "consignment.rgb", p.string("consignment"), "consignment")
      let fill = try RGBLib.fillSpvProofs(consignmentPath: file.path, indexerConfig: indexerConfig(p))
      let rewritten: Any = fill.rewritten ? try Data(contentsOf: file).base64EncodedString() : NSNull()
      return ["consignment": rewritten, "withoutProof": fill.withoutProof.map { rgbDto($0) }] as [String: Any]
    }
  }
  private static func provideOutOfBandConsignment(_ s: RgbLibSession, _ w: RGBLib.Wallet, _ p: RgbParams) throws -> Any {
    try withTempDir("rgb-consignment") { dir in
      let file = try writeTemp(dir, "consignment.rgb", p.string("consignment"), "consignment")
      let media = try p.strings("media").enumerated().map { i, item in try writeTemp(dir, "media-\(i)", item, "media").path }
      return refreshed(try w.provideOutOfBandConsignment(online: s.requireOnline(), consignmentPath: file.path, mediaFilePaths: media))
    }
  }
  /// rgb-lib exports a contract only to a directory: use a private temporary one.
  private static func exportContract(_ w: RGBLib.Wallet, assetId: String) throws -> [String: Any] {
    try withTempDir("rgb-contract") { dir in
      let contract = try w.exportContract(assetId: assetId, destinationDir: dir.path)
      return [
        "contract": try Data(contentsOf: URL(fileURLWithPath: contract)).base64EncodedString(),
        "media": try assetMediaPaths(w, assetId: assetId).map { try Data(contentsOf: URL(fileURLWithPath: $0)).base64EncodedString() },
      ]
    }
  }
  /// rgb-lib imports a contract only from files: write them to a private temporary directory.
  private static func importContract(_ w: RGBLib.Wallet, contract: String, media: [String]) throws {
    try withTempDir("rgb-contract") { dir in
      guard let bytes = Data(base64Encoded: contract) else { throw rgbInvalid("Invalid contract encoding") }
      let contractFile = dir.appendingPathComponent("contract.rgb")
      try bytes.write(to: contractFile)
      let mediaPaths = try media.enumerated().map { i, item -> String in
        guard let data = Data(base64Encoded: item) else { throw rgbInvalid("Invalid media encoding") }
        let file = dir.appendingPathComponent("media-\(i)")
        try data.write(to: file)
        return file.path
      }
      try w.importContract(contractPath: contractFile.path, mediaFilePaths: mediaPaths)
    }
  }
  /// rgb-lib writes backups only to a file: use a private temporary one and always delete it.
  private static func exportBackup(_ s: RgbLibSession, password: String) throws -> String {
    try s.save()
    let fm = FileManager.default
    let dir = fm.temporaryDirectory.appendingPathComponent("rgb-backup-\(UUID().uuidString)", isDirectory: true)
    do { try fm.createDirectory(at: dir, withIntermediateDirectories: true) } catch {
      throw RgbBridgeFailure(code: "NATIVE_ERROR", message: "Cannot create a temporary backup directory")
    }
    defer { try? fm.removeItem(at: dir) }
    let file = dir.appendingPathComponent("wallet.backup")
    try s.wallet!.backup(backupPath: file.path, password: password)
    return try Data(contentsOf: file).base64EncodedString()
  }
  private static func consignment(_ s: RgbLibSession, _ p: RgbParams) throws -> URL {
    let w = s.wallet!
    return try walletConsignment(w, Set(try w.listTransfers(assetFilter: .id(assetId: p.string("assetId")), scope: .txid(txid: p.string("txid"))).compactMap { $0.consignmentPath }))
  }
  private static func walletConsignment(_ w: RGBLib.Wallet, _ paths: Set<String>) throws -> URL {
    guard paths.count == 1, let path = paths.first else { throw RgbBridgeFailure(code: "CONSIGNMENT_NOT_FOUND", message: "No unique consignment for this transfer") }
    let file = URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL
    let root = URL(fileURLWithPath: w.getWalletDir()).resolvingSymlinksInPath().standardizedFileURL.path
    guard file.path.hasPrefix(root + "/"), (try file.resourceValues(forKeys: [.isRegularFileKey])).isRegularFile == true else {
      throw RgbBridgeFailure(code: "INVALID_CONSIGNMENT_PATH", message: "Consignment is outside wallet storage")
    }
    return file
  }
  /// The asset of the consignment rgb-lib checked for this mint. rgb-lib's ReceivedMint does not
  /// carry it, and links an any-asset receive to its asset only once the lock is found. The opid
  /// ties the file read here to the checked mint; inspecting it does not validate it again.
  private static func receivedMintAssetId(_ w: RGBLib.Wallet, _ recipientId: String, _ opid: String) throws -> String {
    let file = try walletConsignment(w, Set(try w.listTransfers(assetFilter: .anyOrNone, scope: .all).filter { $0.recipientId == recipientId }.compactMap { $0.consignmentPath }))
    let inspection = try RGBLib.inspectConsignment(consignmentPath: file.path, bundleFilter: .terminals)
    let carriesMint = inspection.witnesses.contains { $0.operations.contains { $0.assetId == inspection.assetId && $0.transitions.contains { $0.opid == opid } } }
    guard carriesMint else { throw RgbBridgeFailure(code: "CONSIGNMENT_NOT_FOUND", message: "No consignment carries this received mint") }
    return inspection.assetId
  }
  /// One recipient of a send, as the bridge passes it; nil for an absent value.
  private struct SendItem {
    let invoice: String, assetId: String?, amount: UInt64?, witnessAmountSat: UInt64?, witnessBlinding: UInt64?
  }
  private static func sendItem(_ p: RgbParams) throws -> SendItem {
    SendItem(invoice: try p.string("invoice"), assetId: p.optional("assetId"), amount: try p.has("amount") ? p.amount("amount") : nil,
      witnessAmountSat: try p.has("witnessAmountSat") ? p.amount("witnessAmountSat") : nil, witnessBlinding: try p.has("witnessBlinding") ? p.amount("witnessBlinding") : nil)
  }
  /// A decimal u64 of a batch array; the empty string is an absent value.
  private static func batchU64(_ text: String, _ what: String) throws -> UInt64? {
    if text.isEmpty { return nil }
    guard text.allSatisfy({ $0 >= "0" && $0 <= "9" }), let n = UInt64(text) else { throw rgbInvalid("Invalid decimal \(what)") }
    return n
  }
  /// The recipients of a batch: parallel arrays, an empty string for an absent value.
  private static func batchItems(_ p: RgbParams) throws -> [SendItem] {
    let invoices = try p.strings("invoices"), assets = try p.strings("assetIds"), amounts = try p.strings("amounts")
    let witnessAmounts = try p.strings("witnessAmountsSat"), blindings = try p.strings("witnessBlindings")
    guard !invoices.isEmpty else { throw rgbInvalid("A batch needs at least one recipient") }
    guard [assets, amounts, witnessAmounts, blindings].allSatisfy({ $0.count == invoices.count }) else { throw rgbInvalid("Recipient arrays do not match") }
    return try invoices.indices.map { i in
      SendItem(invoice: invoices[i], assetId: assets[i].isEmpty ? nil : assets[i], amount: try batchU64(amounts[i], "amount"),
        witnessAmountSat: try batchU64(witnessAmounts[i], "witnessAmountSat"), witnessBlinding: try batchU64(blindings[i], "witnessBlinding"))
    }
  }
  private static func batchExpiry(_ p: RgbParams) throws -> UInt64? { try batchU64(p.string("expirationTimestamp"), "expirationTimestamp") }
  /// The invoice's schema, else the wallet's asset's; nil when neither knows it.
  private static func schemaOf(_ w: RGBLib.Wallet, _ invoice: RGBLib.InvoiceData, _ asset: String) throws -> RGBLib.AssetSchema? {
    if let schema = invoice.assetSchema { return schema }
    do { return try w.getAssetMetadata(assetId: asset).assetSchema } catch RGBLib.RgbLibError.AssetNotFound { return nil }
  }
  /// The checks of a send and what rgb-lib needs for it: the recipient map (the
  /// recipients of one asset in one entry) and the transfer's expiry. Shared by
  /// the single and the batch send. `expiry` is the batch's own; without it the
  /// transfer expires 10 minutes before the first invoice does, or in an hour.
  private static func sendRequest(_ s: RgbLibSession, _ items: [SendItem], _ expiry: UInt64?) throws -> (recipients: [String: [RGBLib.Recipient]], expiry: UInt64) {
    let now = UInt64(Date().timeIntervalSince1970)
    var recipients: [String: [RGBLib.Recipient]] = [:]
    var earliest: UInt64?
    var seen = Set<String>()
    for item in items {
      let invoice = try RGBLib.Invoice(invoiceString: item.invoice).invoiceData()
      guard invoice.network == (try rgbNetworkFromName(s.profile["network"] as! String)) else { throw rgbBadParam("Invoice network does not match wallet") }
      guard seen.insert(invoice.recipientId).inserted else { throw rgbBadParam("Duplicate recipient") }
      if let supplied = item.assetId, let embedded = invoice.assetId, supplied != embedded { throw rgbBadParam("Asset override does not match invoice") }
      guard let asset = invoice.assetId ?? item.assetId else { throw rgbBadParam("Asset ID is required") }
      let amount = item.amount
      let assignment: RGBLib.Assignment
      switch invoice.assignment {
      case .any:
        // rgb-lib makes a blank invoice `Any`; a UDA moves its one token (as rgb-sdk-web).
        if try schemaOf(s.wallet!, invoice, asset) == .uda {
          if let amount, amount != 1 { throw rgbBadParam("A UDA is sent whole: amount must be 1 or absent") }
          assignment = .nonFungible
        } else {
          guard let amount, amount > 0 else { throw rgbBadParam("Amount is required") }
          assignment = .fungible(amount: amount)
        }
      case .fungible:
        // As rgb-lib: the given amount is sent; the receiver's amount policy decides.
        assignment = amount.map { .fungible(amount: $0) } ?? invoice.assignment
      default:
        guard amount == nil else { throw rgbBadParam("Amount override is incompatible with invoice") }
        assignment = invoice.assignment
      }
      if let timestamp = invoice.expirationTimestamp {
        // rgb-lib needs the send to expire 300 s from now at the earliest, and
        // 600 s before the invoice; the JS engine checks a given expiry.
        if expiry == nil && timestamp < now + 900 { throw rgbBadParam("Invoice expires too soon") }
        earliest = min(earliest ?? .max, timestamp - 600)
      }
      let witness = item.witnessAmountSat.map { RGBLib.WitnessData(amountSat: $0, blinding: item.witnessBlinding) }
      recipients[asset, default: []].append(RGBLib.Recipient(recipientId: invoice.recipientId, witnessData: witness, assignment: assignment, transportEndpoints: invoice.transportEndpoints, publicKey: invoice.publicKey, encryption: invoice.encryption, expirationTimestamp: invoice.expirationTimestamp))
    }
    if let expiry, expiry <= now { throw rgbBadParam("expirationTimestamp is in the past") }
    return (recipients, expiry ?? earliest ?? now + 3600)
  }
  private static func send(_ s: RgbLibSession, _ p: RgbParams, _ items: [SendItem], _ expiry: UInt64?) throws -> Any {
    let request = try sendRequest(s, items, expiry)
    return try rgbDto(s.wallet!.send(online: s.requireOnline(), recipientMap: request.recipients, donation: p.bool("donation"), feeRate: p.amount("feeRate"), minConfirmations: p.number("minConfirmations", UInt8.self), expirationTimestamp: request.expiry, senderTransportEndpoint: p.string("senderTransportEndpoint")))
  }
  private static func sendBegin(_ s: RgbLibSession, _ p: RgbParams, _ items: [SendItem], _ expiry: UInt64?) throws -> Any {
    let request = try sendRequest(s, items, expiry)
    // Not a dry run: it reserves the inputs and has a batch transfer.
    let begun = try s.wallet!.sendBegin(online: s.requireOnline(), recipientMap: request.recipients, donation: p.bool("donation"), feeRate: p.amount("feeRate"), minConfirmations: p.number("minConfirmations", UInt8.self), expirationTimestamp: request.expiry, senderTransportEndpoint: p.string("senderTransportEndpoint"), dryRun: false)
    guard let idx = begun.batchTransferIdx else { throw RgbBridgeFailure(code: "INVALID_NATIVE_RESPONSE", message: "sendBegin returned no batch transfer") }
    return ["psbt": begun.psbt, "batchTransferIdx": NSNumber(value: idx)]
  }
  /// A refresh filter from the statuses of the incoming and outgoing transfers.
  private static func refreshFilter(_ p: RgbParams) throws -> [RGBLib.RefreshFilter] {
    func status(_ name: String) throws -> RGBLib.RefreshTransferStatus {
      switch name {
      case "WaitingCounterparty": return .waitingCounterparty
      case "WaitingSafeHeight": return .waitingSafeHeight
      case "WaitingBroadcast": return .waitingBroadcast
      case "WaitingConfirmations": return .waitingConfirmations
      default: throw rgbInvalid("Unknown refresh status")
      }
    }
    return try p.strings("incomingStatuses").map { RGBLib.RefreshFilter(status: try status($0), incoming: true) }
      + p.strings("outgoingStatuses").map { RGBLib.RefreshFilter(status: try status($0), incoming: false) }
  }
  private static func call(_ operation: String, _ p: RgbParams) throws -> Any {
    switch operation {
    case "getRuntimeInfo":
      let artifact = rgbArtifactInfo()
      return ["version": artifact["version"] as? String ?? "", "sourceRevision": artifact["source_commit"] as? String ?? "", "bridgeVersion": 15, "burn": true, "consignment": true, "bfa": true]
    case "openWallet": return try open(p)
    case "restoreBackup": try restore(backupPath: p.string("backupPath"), password: p.string("password"), dataDir: p.string("dataDir")); return NSNull()
    case "restoreBackupBytes": try restoreBytes(p); return NSNull()
    case "inspectConsignment": return try inspect(p)
    case "validateConsignment": return try validate(p)
    case "fillSpvProofs": return try fillProofs(p)
    default: break
    }
    let handle = try p.string("handle")
    registry.lock()
    let found = sessions[handle]
    registry.unlock()
    guard let s = found else { throw RgbBridgeFailure(code: "WALLET_NOT_INITIALIZED", message: "Unknown or closed wallet") }
    s.lock.lock()
    defer { s.lock.unlock() }
    // A close may have released the handle while this call waited for the lock.
    guard let w = s.wallet else { throw RgbBridgeFailure(code: "WALLET_NOT_INITIALIZED", message: "Unknown or closed wallet") }
    if operation == "closeWallet" {
      registry.lock(); sessions.removeValue(forKey: handle); registry.unlock()
      s.wallet = nil; s.online = nil; s.lease.release()
      return NSNull()
    }
    return try run(operation, s, w, p)
  }
  private static func run(_ operation: String, _ s: RgbLibSession, _ w: RGBLib.Wallet, _ p: RgbParams) throws -> Any {
    switch operation {
    case "getWalletIdentity":
      let data = w.getWalletData()
      return ["id": s.profile["id"]!, "network": s.profile["network"]!, "masterFingerprint": s.profile["masterFingerprint"]!,
              "reuseAddresses": data.addressReuseVanilla, "reuseColoredAddresses": data.addressReuseColoredAuto]
    case "goOnline":
      let indexer = try indexerConfig(p)
      let ids = try p.strings("evmChainIds"), urls = try p.strings("evmRpcUrls")
      let minLocks = try p.strings("evmMinMintLockBlocks"), maxLocks = try p.strings("evmMaxMintLockBlocks")
      let endpoints = try p.strings("proxyEndpoints"), keys = try p.strings("proxyAuthKeys")
      guard ids.count == urls.count, ids.count == minLocks.count, ids.count == maxLocks.count, endpoints.count == keys.count else { throw rgbInvalid("Configuration arrays do not match") }
      var evm: [UInt64: RGBLib.EvmChain] = [:]
      for i in ids.indices {
        guard let id = UInt64(ids[i]), let minLock = UInt64(minLocks[i]), let maxLock = UInt64(maxLocks[i]) else { throw rgbInvalid("Invalid EVM chain") }
        evm[id] = RGBLib.EvmChain(rpcUrl: urls[i], minMintLockBlocks: minLock, maxMintLockBlocks: maxLock)
      }
      let proxy = zip(endpoints, keys).reduce(into: [String: String]()) { $0[$1.0] = $1.1 }
      s.online = try w.goOnline(onlineOptions: RGBLib.OnlineOptions(indexerConfig: indexer, skipConsistencyCheck: false, vanillaSyncLookback: 20, failedWitnessReceiveGraceSecs: 86400, proxyAuthKeys: proxy, evmChains: evm))
      return NSNull()
    case "getAddress": return try w.getAddress()
    case "getBtcBalance": return try rgbDto(w.getBtcBalance(online: s.online, skipSync: p.bool("skipSync")))
    case "getAssetBalance": return try rgbDto(w.getAssetBalance(assetId: p.string("assetId")))
    case "listAssets": return try rgbDto(w.listAssets(filterAssetSchemas: p.strings("filterAssetSchemas").map(rgbSchema)))
    case "getAssetMetadata": return try rgbDto(w.getAssetMetadata(assetId: p.string("assetId")))
    case "getReceivedMint":
      let recipientId = try p.string("recipientId")
      if try p.bool("refreshIncoming") {
        let incoming: [RGBLib.RefreshFilter] = [.waitingCounterparty, .waitingSafeHeight, .waitingBroadcast, .waitingConfirmations].map { RGBLib.RefreshFilter(status: $0, incoming: true) }
        let refreshed = try w.refresh(online: s.requireOnline(), assetId: nil, filter: incoming, skipSync: false)
        // Refresh reports a per-transfer failure in its result, not as an error: a failed check
        // of this receive must reject rather than read as a pending mint.
        let batches = try w.listTransfers(assetFilter: .anyOrNone, scope: .all).filter { $0.recipientId == recipientId }.map { $0.batchTransferIdx }
        if let failure = batches.lazy.compactMap({ refreshed[$0]?.failure }).first { throw failure }
      }
      // rgb-lib lists one mint per transfer of an invoice with a quota above 1: never pick
      // one of several (as rgb-sdk-web).
      let mints = try w.getReceivedMint(recipientId: recipientId)
      if mints.count > 1 { throw RgbBridgeFailure(code: "NATIVE_ERROR", message: "Several mints pay this recipient") }
      guard let mint = mints.first else { return NSNull() }
      var received = rgbDto(mint)
      received["assetId"] = try receivedMintAssetId(w, recipientId, mint.opid)
      return received
    case "listUnspents": return try w.listUnspents(online: s.online, settledOnly: false, skipSync: p.bool("skipSync")).map { rgbDto($0) }
    case "listTransactions": return try w.listTransactions(online: s.online, skipSync: p.bool("skipSync")).map { rgbDto($0) }
    case "listTransfers": return try w.listTransfers(assetFilter: p.optional("assetId").map { .id(assetId: $0) } ?? .anyOrNone, scope: p.optional("txid").map { .txid(txid: $0) } ?? .all).map { rgbDto($0) }
    case "createUtxos": return try w.createUtxos(online: s.requireOnline(), upTo: p.bool("upTo"), num: p.has("num") ? p.number("num", UInt8.self) : nil, size: p.has("size") ? p.number("size", UInt32.self) : nil, feeRate: p.amount("feeRate"), skipSync: p.bool("skipSync"))
    case "sendBtc": return try w.sendBtc(online: s.requireOnline(), address: p.string("address"), amount: p.amount("amount"), feeRate: p.amount("feeRate"), skipSync: p.bool("skipSync"))
    case "receive":
      let assignment = try rgbReceiveAssignment(p.optional("assignmentKind"), p.has("amount") ? p.amount("amount") : nil)
      // JS checks the options; nil quota and encryption take rgb-lib's defaults (one transfer, Required).
      let policy = try rgbReceiveAmountPolicy(p.string("receiveAmountPolicy"))
      let encryption = try p.optional("encryption").map(rgbEncryption)
      let quota: UInt32? = p.has("quota") ? try p.number("quota", UInt32.self) : nil
      if try p.bool("witness") {
        return try rgbDto(w.witnessReceive(online: s.online, assetId: p.optional("assetId"), assignment: assignment, receiveAmountPolicy: policy, expirationTimestamp: p.amount("expirationTimestamp"), transportEndpoints: p.strings("transportEndpoints"), minConfirmations: p.number("minConfirmations", UInt8.self), encryption: encryption, quota: quota, address: p.optional("address")))
      }
      if p.has("address") { throw rgbInvalid("address is for a witness receive only") }
      return try rgbDto(w.blindReceive(online: s.online, assetId: p.optional("assetId"), assignment: assignment, receiveAmountPolicy: policy, expirationTimestamp: p.amount("expirationTimestamp"), transportEndpoints: p.strings("transportEndpoints"), minConfirmations: p.number("minConfirmations", UInt8.self), encryption: encryption, quota: quota))
    case "decodeInvoice": return try rgbDto(RGBLib.Invoice(invoiceString: p.string("invoice")).invoiceData())
    case "send": return try send(s, p, [sendItem(p)], nil)
    case "issueAssetNia": return try rgbDto(w.issueAssetNia(ticker: p.string("ticker"), name: p.string("name"), precision: p.number("precision", UInt8.self), amounts: p.strings("amounts").map { guard let n = UInt64($0) else { throw rgbInvalid("Invalid amount") }; return n }))
    case "issueAssetCfa": return try rgbDto(w.issueAssetCfa(name: p.string("name"), details: p.optional("details"), precision: p.number("precision", UInt8.self), amounts: p.strings("amounts").map { guard let n = UInt64($0) else { throw rgbInvalid("Invalid amount") }; return n }, filePath: p.optional("filePath")))
    case "issueAssetUda": return try rgbDto(w.issueAssetUda(ticker: p.string("ticker"), name: p.string("name"), details: p.optional("details"), precision: p.number("precision", UInt8.self), mediaFilePath: p.optional("mediaFilePath"), attachmentsFilePaths: p.strings("attachmentsFilePaths")))
    case "issueAssetIfa": return try rgbDto(w.issueAssetIfa(ticker: p.optional("ticker"), name: p.string("name"), precision: p.number("precision", UInt8.self), amounts: p.strings("amounts").map { guard let n = UInt64($0) else { throw rgbInvalid("Invalid amount") }; return n }, inflationAmounts: p.strings("inflationAmounts").map { guard let n = UInt64($0) else { throw rgbInvalid("Invalid amount") }; return n }, rejectListUrl: p.optional("rejectListUrl"), linkRight: p.bool("linkRight"), linkedFromContract: p.optional("linkedFromContract"), skipContractChecks: p.bool("skipContractChecks")))
    case "inflate": return try rgbDto(w.inflate(online: s.requireOnline(), assetId: p.string("assetId"), inflationAmounts: p.strings("amounts").map { guard let n = UInt64($0) else { throw rgbInvalid("Invalid amount") }; return n }, feeRate: p.amount("feeRate"), minConfirmations: p.number("minConfirmations", UInt8.self)))
    case "burn": return try rgbDto(w.burn(online: s.requireOnline(), assetId: p.string("assetId"), amount: p.amount("amount"), burnReason: p.optional("burnReason"), feeRate: p.amount("feeRate"), minConfirmations: p.number("minConfirmations", UInt8.self)))
    case "createUtxosBegin": return try w.createUtxosBegin(online: s.requireOnline(), upTo: p.bool("upTo"), num: p.has("num") ? p.number("num", UInt8.self) : nil, size: p.has("size") ? p.number("size", UInt32.self) : nil, feeRate: p.amount("feeRate"), skipSync: p.bool("skipSync"), dryRun: false)
    case "createUtxosEnd": return try w.createUtxosEnd(online: s.requireOnline(), signedPsbt: p.string("signedPsbt"))
    case "sendBtcBegin": return try w.sendBtcBegin(online: s.requireOnline(), address: p.string("address"), amount: p.amount("amount"), feeRate: p.amount("feeRate"), skipSync: p.bool("skipSync"), dryRun: false)
    case "sendBtcEnd": return try w.sendBtcEnd(online: s.requireOnline(), signedPsbt: p.string("signedPsbt"))
    case "listPendingVanillaTxs": return try w.listPendingVanillaTxs().map { rgbDto($0) }
    case "abortPendingVanillaTx": try w.abortPendingVanillaTx(txid: p.string("txid")); return NSNull()
    case "sendBegin": return try sendBegin(s, p, [sendItem(p)], nil)
    case "sendBatch": return try send(s, p, batchItems(p), batchExpiry(p))
    case "sendBatchBegin": return try sendBegin(s, p, batchItems(p), batchExpiry(p))
    case "sendEnd": return try rgbDto(w.sendEnd(online: s.requireOnline(), signedPsbt: p.string("signedPsbt")))
    case "inflateBegin": return try w.inflateBegin(online: s.requireOnline(), assetId: p.string("assetId"), inflationAmounts: p.strings("amounts").map { guard let n = UInt64($0) else { throw rgbInvalid("Invalid amount") }; return n }, feeRate: p.amount("feeRate"), minConfirmations: p.number("minConfirmations", UInt8.self), dryRun: false).psbt
    case "inflateEnd": return try rgbDto(w.inflateEnd(online: s.requireOnline(), signedPsbt: p.string("signedPsbt")))
    case "burnBegin":
      let begun = try w.burnBegin(online: s.requireOnline(), assetId: p.string("assetId"), amount: p.amount("amount"), burnReason: p.optional("burnReason"), feeRate: p.amount("feeRate"), minConfirmations: p.number("minConfirmations", UInt8.self), dryRun: false)
      return ["psbt": begun.psbt, "batchTransferIdx": begun.batchTransferIdx.map { NSNumber(value: $0) as Any } ?? NSNull()]
    case "burnEnd": return try rgbDto(w.burnEnd(online: s.requireOnline(), signedPsbt: p.string("signedPsbt")))
    case "signPsbt": return try w.signPsbt(unsignedPsbt: p.string("psbt"))
    case "failTransfers": return try w.failTransfers(online: s.requireOnline(), batchTransferIdx: p.has("batchTransferIdx") ? p.number("batchTransferIdx", Int32.self) : nil, noAssetOnly: p.bool("noAssetOnly"), skipSync: p.bool("skipSync"))
    case "refresh": return try refreshed(w.refresh(online: s.requireOnline(), assetId: p.optional("assetId"), filter: refreshFilter(p), skipSync: p.bool("skipSync")))
    case "deleteTransfers": return try w.deleteTransfers(batchTransferIdx: p.has("batchTransferIdx") ? p.number("batchTransferIdx", Int32.self) : nil, noAssetOnly: p.bool("noAssetOnly"))
    case "drainTo": return try w.drainTo(online: s.requireOnline(), address: p.string("address"), feeRate: p.amount("feeRate"))
    case "drainToBegin": return try w.drainToBegin(online: s.requireOnline(), address: p.string("address"), feeRate: p.amount("feeRate"), dryRun: false)
    case "drainToEnd": return try w.drainToEnd(online: s.requireOnline(), signedPsbt: p.string("signedPsbt"))
    case "provideOutOfBandAck": return try w.provideOutOfBandAck(online: s.requireOnline(), recipientId: p.string("recipientId")).map { rgbDto($0) as Any } ?? NSNull()
    case "provideOutOfBandConsignment": return try provideOutOfBandConsignment(s, w, p)
    case "issueAssetBfa":
      guard let chainId = UInt64(try p.string("chainId")) else { throw rgbInvalid("Invalid chainId") }
      return try rgbDto(w.issueAssetBfa(ticker: p.optional("ticker"), name: p.string("name"), precision: p.number("precision", UInt8.self), mintRights: p.number("mintRights", UInt8.self), chainId: chainId, contractAddress: p.string("contractAddress"), rejectListAddress: p.optional("rejectListAddress"), linkRight: p.bool("linkRight"), linkedFromContract: p.optional("linkedFromContract"), skipContractChecks: p.bool("skipContractChecks")))
    case "inspectPsbt": return try rgbDto(w.inspectPsbt(psbt: p.string("psbt")))
    case "getDescriptors": return rgbDto(w.getDescriptors())
    case "link": return try rgbDto(w.link(online: s.requireOnline(), assetId: p.string("assetId"), linkedToContract: p.string("linkedToContract"), feeRate: p.amount("feeRate"), minConfirmations: p.number("minConfirmations", UInt8.self), skipContractChecks: p.bool("skipContractChecks")))
    case "linkBegin": return try rgbDto(w.linkBegin(online: s.requireOnline(), assetId: p.string("assetId"), linkedToContract: p.string("linkedToContract"), feeRate: p.amount("feeRate"), minConfirmations: p.number("minConfirmations", UInt8.self), skipContractChecks: p.bool("skipContractChecks"), dryRun: false))
    case "linkEnd": return try rgbDto(w.linkEnd(online: s.requireOnline(), signedPsbt: p.string("signedPsbt")))
    case "exportContract": return try exportContract(w, assetId: p.string("assetId"))
    case "importContract": try importContract(w, contract: p.string("contract"), media: p.strings("media")); return NSNull()
    case "checkIndexerUrl":
      switch try RGBLib.checkIndexerUrl(indexerUrl: p.string("indexerUrl"), bitcoindAuth: nil, bitcoinNetwork: rgbNetworkFromName(s.profile["network"] as! String)) {
      case .bitcoind: return "bitcoind"
      case .electrum: return "electrum"
      case .esplora: return "esplora"
      @unknown default: throw rgbInvalid("Unknown indexer protocol")
      }
    case "sync":
      try w.sync(online: s.requireOnline(), options: RGBLib.SyncOptions(keychain: .colored, strategy: .fullSync))
      try w.sync(online: s.requireOnline(), options: RGBLib.SyncOptions(keychain: .vanilla(lookback: 20), strategy: .fullSync))
      return NSNull()
    case "estimateFeeRate": return try w.getFeeEstimation(online: s.requireOnline(), blocks: p.number("blocks", UInt16.self))
    // This UniFFI release has no block-height method; the shared API makes it optional.
    case "getNetworkInfo": return ["network": s.profile["network"]!, "blockHeight": NSNull()]
    case "backup": try s.save(); try w.backup(backupPath: p.string("backupPath"), password: p.string("password")); return NSNull()
    case "exportBackup": return try exportBackup(s, password: p.string("password"))
    case "backupInfo":
      let file = URL(fileURLWithPath: w.getWalletDir()).appendingPathComponent(rgbVssStateName)
      // An unreadable state is not "none": the SDK reads "" as damaged.
      let state: Any = FileManager.default.fileExists(atPath: file.path) ? (try? String(contentsOf: file, encoding: .utf8)) ?? "" : NSNull()
      return ["required": try w.backupInfo(), "vssState": state]
    case "setVssState":
      let file = URL(fileURLWithPath: w.getWalletDir()).appendingPathComponent(rgbVssStateName)
      try Data(p.string("state").utf8).write(to: file, options: .atomic)
      return NSNull()
    case "getConsignmentPath": return try consignment(s, p).path
    case "getConsignment": return try Data(contentsOf: consignment(s, p)).base64EncodedString()
    default: throw rgbInvalid("Unknown native operation")
    }
  }
}
#endif
