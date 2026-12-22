package com.utexo.rgblibrn

import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.channels.FileLock
import java.security.MessageDigest
import java.util.UUID
import org.rgbtools.*

internal class RgbLibBridgeError(val code: String, message: String) : Exception(message)

/**
 * `RGB_LIB_<Variant>` with rgb-lib's own variant name (`RecipientIDDuplicated`,
 * not UniFFI's `RecipientIdDuplicated`), matching RgbLibSwiftHelper's
 * rgbLibErrorCode. Used for rejections and for per-transfer refresh failures.
 */
internal fun rgbLibErrorCode(error: RgbLibException) = "RGB_LIB_" + rgbLibErrorName(error.javaClass.simpleName)
/**
 * The rejection message of an rgb-lib error. `WalletSettingMismatch` carries
 * its fields as JSON (`setting`, `expected`, `provided`), which the JS engine
 * reads into `WALLET_SETTING_MISMATCH`; the bridge passes only a code and a
 * message.
 */
internal fun rgbLibMessage(error: RgbLibException): String? = when (error) {
  is RgbLibException.WalletSettingMismatch ->
    JSONObject(mapOf("setting" to error.setting, "expected" to error.expected, "provided" to error.provided)).toString()
  else -> error.message
}
/**
 * `RESTORE_ROLLED_BACK`'s message: JSON with the reason and the rejection
 * that made the restored wallet fail to open, so the app learns why (a
 * setting mismatch, a wrong key).
 */
private fun rolledBack(error: Exception): String {
  val (code, message) = when (error) {
    is RgbLibBridgeError -> error.code to error.message
    is RgbLibException -> rgbLibErrorCode(error) to rgbLibMessage(error)
    else -> "NATIVE_ERROR" to "The restored wallet does not open"
  }
  return JSONObject(mapOf(
    "message" to "The restored wallet does not open; the previous wallet was put back",
    "cause" to JSONObject(mapOf("code" to code, "message" to message))
  )).toString()
}

/**
 * Thread-safe. The registry lock is held only for handle lookup and ownership
 * changes; each session's lock serializes its own native calls, so slow indexer
 * I/O on one wallet does not block others. UniFFI owns the Rust wallet.
 */
/**
 * [artifactInfo] returns the rgb-lib provenance (`version`, `source_commit`) as
 * JSON, or null. The upstream AAR has no such file; RgbLibModule passes the
 * Android pin.
 */
internal class RgbLibSessionStore(private val artifactInfo: () -> String? = { null }) {
  private class Lease(input: File) : AutoCloseable {
    val root = input.canonicalFile
    private val file: RandomAccessFile
    private val lock: FileLock
    init {
      if (!input.isAbsolute) throw RgbLibBridgeError("INVALID_CONFIG", "Storage path must be absolute")
      if (!root.exists() && !root.mkdirs()) throw java.io.IOException("Cannot create wallet directory")
      if (!File(root, PROFILE).exists() && root.listFiles().orEmpty().any { !ignorable(it.name) })
        throw RgbLibBridgeError("WALLET_STORAGE_NOT_EMPTY", "Use a separate empty wallet directory")
      file = RandomAccessFile(File(root, LOCK), "rw")
      try {
        lock = file.channel.tryLock() ?: throw IllegalStateException()
      } catch (_: Exception) {
        file.close()
        throw RgbLibBridgeError("WALLET_STORAGE_IN_USE", "Wallet storage is already in use")
      }
    }
    override fun close() {
      if (lock.isValid) lock.release()
      if (file.channel.isOpen) file.close()
    }
  }
  private data class Session(
    val wallet: Wallet, val lease: Lease, val profile: JSONObject,
    var online: Online? = null, var closed: Boolean = false
  )
  private val sessions = mutableMapOf<String, Session>()
  private val registry = Any()
  private fun fail(message: String): Nothing = throw RgbLibBridgeError("INVALID_CONFIG", message)
  /** A send argument rgb-lib would refuse; the JS engine checks these first. */
  private fun invalid(message: String): Nothing = throw RgbLibBridgeError("INVALID_PARAMS", message)
  /** A nullable boolean parameter: null when absent or null. */
  private fun optionalBool(p: JSONObject, key: String): Boolean? = if (!p.has(key) || p.isNull(key)) null else p.getBoolean(key)
  /**
   * Opens the rgb-lib wallet. A reuse flag passed as null takes the value the
   * wallet was created with: rgb-lib checks the flags against its manifest
   * before it writes anything (WalletSettingMismatch), so a refused open
   * leaves nothing behind and is tried again with the recorded value, at most
   * once per flag. A new wallet, or one from before rgb-lib's manifest, gets
   * false. A given flag is strict.
   */
  private fun openWallet(data: (Boolean, Boolean) -> WalletData, keys: SinglesigKeys, vanilla: Boolean?, colored: Boolean?): Wallet {
    var v = vanilla ?: false
    var c = colored ?: false
    while (true) {
      try {
        return Wallet(data(v, c), keys)
      } catch (error: RgbLibException.WalletSettingMismatch) {
        val stored = error.expected.toBooleanStrictOrNull() ?: throw error
        when {
          error.setting == "address_reuse_vanilla" && vanilla == null && stored != v -> v = stored
          error.setting == "address_reuse_colored_auto" && colored == null && stored != c -> c = stored
          else -> throw error
        }
      }
    }
  }
  private fun optional(p: JSONObject, key: String): String? = if (p.isNull(key)) null else p.getString(key)
  private fun schema(name: String): AssetSchema = when (name) {
    "Nia" -> AssetSchema.NIA
    "Uda" -> AssetSchema.UDA
    "Cfa" -> AssetSchema.CFA
    "Ifa" -> AssetSchema.IFA
    "Bfa" -> AssetSchema.BFA
    else -> fail("Unknown asset schema")
  }
  private fun receiveAssignment(kind: String?, amount: ULong?): Assignment = when (kind ?: if (amount == null) "Any" else "Fungible") {
    "Fungible" -> Assignment.Fungible(amount ?: fail("Fungible receive requires an amount"))
    "InflationRight" -> Assignment.InflationRight(amount ?: fail("InflationRight receive requires an amount"))
    "NonFungible", "MintRight", "Any" -> {
      if (amount != null) fail("This assignment kind takes no amount")
      when (kind) { "NonFungible" -> Assignment.NonFungible; "MintRight" -> Assignment.MintRight; else -> Assignment.Any }
    }
    else -> fail("Unknown assignment kind")
  }
  private fun receiveAmountPolicy(name: String) = when (name) {
    "Whatever" -> ReceiveAmountPolicy.WHATEVER
    "Exact" -> ReceiveAmountPolicy.EXACT
    "AtLeast" -> ReceiveAmountPolicy.AT_LEAST
    else -> fail("Unknown receiveAmountPolicy")
  }
  private fun encryption(name: String) = when (name) {
    "Required" -> Encryption.REQUIRED
    "Unsupported" -> Encryption.UNSUPPORTED
    "Optional" -> Encryption.OPTIONAL
    else -> fail("Unknown encryption")
  }
  private fun amount(p: JSONObject, key: String): ULong =
    (p.get(key) as? String)?.toULongOrNull() ?: fail("Invalid decimal $key")
  private fun number(p: JSONObject, key: String, max: Long): Long {
    val n = p.getDouble(key)
    if (!n.isFinite() || n < 0 || n > max || n % 1.0 != 0.0) fail("Invalid $key")
    return n.toLong()
  }
  private fun strings(p: JSONObject, key: String) =
    p.getJSONArray(key).let { a -> (0 until a.length()).map { a.getString(it) } }
  private fun online(s: Session) = s.online ?: throw RgbLibBridgeError("WALLET_OFFLINE", "Call unlock first")
  private fun network(name: String) = when (name) {
    "mainnet" -> BitcoinNetwork.MAINNET
    "testnet" -> BitcoinNetwork.TESTNET
    "testnet4" -> BitcoinNetwork.TESTNET4
    "signet" -> BitcoinNetwork.SIGNET
    "regtest" -> BitcoinNetwork.REGTEST
    "signet_custom" -> BitcoinNetwork.SIGNET_CUSTOM
    "utexo" -> BitcoinNetwork.SIGNET_CUSTOM
    else -> fail("Unsupported Bitcoin network")
  }
  private fun write(file: File, text: String) {
    val pending = File(file.parentFile, file.name + ".tmp")
    FileOutputStream(pending).use { it.write(text.toByteArray(Charsets.UTF_8)); it.fd.sync() }
    if (!pending.renameTo(file)) throw java.io.IOException("Cannot save ${file.name}")
  }
  private fun write(file: File, profile: JSONObject) = write(file, profile.toString())
  private fun save(s: Session) {
    write(File(s.wallet.getWalletDir(), PROFILE), s.profile)
    write(File(s.lease.root, PROFILE), s.profile)
  }
  private fun open(p: JSONObject): String {
    val net = p.getString("network")
    val witness = when (p.getString("witnessVersion")) {
      "taproot" -> WitnessVersion.TAPROOT
      "segwit-v0" -> WitnessVersion.SEG_WIT_V0
      else -> fail("Unsupported witness version")
    }
    // A mnemonic, public keys, or both (which must match). Keys alone are watch-only.
    val mnemonic = optional(p, "mnemonic")
    val given = optional(p, "accountXpubVanilla")?.let {
      Triple(it, p.getString("accountXpubColored"), p.getString("masterFingerprint"))
    }
    val derived = mnemonic?.let { restoreKeys(network(net), it, witness) }
    if (derived != null && given != null &&
      (derived.accountXpubVanilla != given.first || derived.accountXpubColored != given.second ||
        !derived.masterFingerprint.equals(given.third, ignoreCase = true)))
      fail("The public keys do not match the mnemonic")
    val keys = derived?.let { Triple(it.accountXpubVanilla, it.accountXpubColored, it.masterFingerprint) }
      ?: given ?: fail("A mnemonic or public keys are required")
    val max = number(p,"maxAllocationsPerUtxo",0xffffffffL).toUInt()
    if (max == 0U) fail("maxAllocationsPerUtxo must be positive")
    // Chosen by the JS engine: on mainnet without allowRecklessSchemas, only
    // the schemas rgb-lib allows there (it refuses IFA and BFA).
    val schemas = strings(p, "supportedSchemas").map { schema(it) }
    val identity = "$net:${p.getString("witnessVersion")}:${keys.first}:${keys.second}"
    val id = MessageDigest.getInstance("SHA-256").digest(identity.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    val expected = JSONObject(mapOf(
      "formatVersion" to 1,"backend" to "rgb-lib","id" to id,"network" to net,
      "witnessVersion" to p.getString("witnessVersion"),"maxAllocations" to max.toLong(),
      "masterFingerprint" to keys.third,"accountXpubVanilla" to keys.first,
      "accountXpubColored" to keys.second
    ))
    val lease = Lease(File(p.getString("dataDir")))
    var wallet: Wallet? = null
    var created = false
    try {
      val pending = recover(lease)
      val marker = File(lease.root, PROFILE)
      val profile = if (marker.exists()) JSONObject(marker.readText()) else expected
      if (expected.keys().asSequence().any { profile.opt(it)?.toString() != expected.get(it).toString() })
        throw RgbLibBridgeError("WALLET_PROFILE_MISMATCH", "Storage belongs to a different wallet profile")
      if (!marker.exists()) {
        if (lease.root.listFiles().orEmpty().any { !ignorable(it.name) })
          throw RgbLibBridgeError("WALLET_STORAGE_NOT_EMPTY", "Use a separate empty wallet directory")
        write(marker, expected)
        created = true
      }
      wallet = try {
        // rgb-lib records both address-reuse flags when it creates the wallet and
        // refuses another value later (WalletSettingMismatch); null adopts it.
        openWallet(
          { vanilla, colored -> WalletData(lease.root.path, network(net), DatabaseType.SQLITE, max, schemas, p.getBoolean("allowRecklessSchemas"), vanilla, colored) },
          SinglesigKeys(keys.first, keys.second, null, keys.third, mnemonic, witness),
          optionalBool(p, "reuseAddresses"), optionalBool(p, "reuseColoredAddresses")
        )
      } catch (error: Exception) {
        if (!pending) throw error
        // The restored wallet does not open: the previous one is still there.
        rollback(lease)
        throw RgbLibBridgeError("RESTORE_ROLLED_BACK", rolledBack(error))
      }
      // The restored wallet opens: the previous one can go, or, when the
      // restore asked for it, is kept aside for the app. If keeping it fails,
      // the next open tries again; see [keepReplaced].
      if (pending) {
        val previous = File(lease.root, PREVIOUS)
        if (File(previous, KEEP).exists()) try { keepReplaced(lease) } catch (_: Exception) {}
        else discard(lease, previous)
      }
      val session = Session(wallet, lease, profile)
      save(session)
      val handle = UUID.randomUUID().toString()
      synchronized(registry) { sessions[handle] = session }
      return handle
    } catch (error: Exception) {
      wallet?.close()
      // The directory was empty before this call: return it to that state, or
      // the profile written above would bind it to keys rgb-lib rejected.
      if (created) lease.root.listFiles().orEmpty().filter { !ignorable(it.name) }.forEach { it.deleteRecursively() }
      lease.close()
      throw error
    }
  }
  /**
   * The state a replacing restore left, which may have failed or been killed
   * at any step. The last step of [replaceWallet] is the rename that installs
   * the restored wallet, and wallet directories are only ever renamed in and
   * out of place. So both wallets present is a complete restore not yet
   * opened: returns `true`, and [open] keeps the restored wallet once it
   * opens, or calls [rollback]. In any other state the previous wallet and
   * its profile are put back.
   */
  private fun recover(lease: Lease): Boolean {
    File(lease.root, DISCARDED).deleteRecursively()
    val previous = File(lease.root, PREVIOUS)
    if (!previous.exists()) return false
    File(lease.root, STAGE).deleteRecursively()
    val aside = asideWallets(previous)
    if (aside.isNotEmpty() && aside.all { File(lease.root, it.name).exists() }) return true
    rollback(lease)
    return false
  }
  /**
   * Keeps the wallet a replacing restore set aside, once the restored wallet
   * has opened: renamed to `<fingerprint>.vss-replaced-<time>` next to the
   * wallet directory, for the app to check and delete. It may hold state the
   * backup does not (newer transfers). The aside profile goes first, so a
   * [recover] after a kill here never puts it over the restored wallet's;
   * with the profile gone and the wallet still aside, [recover] reads a
   * complete restore and the next [open] comes back here.
   */
  private fun keepReplaced(lease: Lease) {
    val previous = File(lease.root, PREVIOUS)
    val profile = File(previous, PROFILE)
    if (profile.exists() && !profile.delete()) throw java.io.IOException("Cannot keep the replaced wallet")
    val time = System.currentTimeMillis()
    for (old in asideWallets(previous)) {
      var kept = File(lease.root, "${old.name}$REPLACED$time")
      var n = 1
      while (kept.exists()) kept = File(lease.root, "${old.name}$REPLACED$time-${n++}")
      if (!old.renameTo(kept)) throw java.io.IOException("Cannot keep the replaced wallet")
    }
    discard(lease, previous)
  }
  /** An unreadable directory must not look like an empty one: that would discard the wallet in it. */
  private fun asideWallets(previous: File): List<File> =
    (previous.listFiles() ?: throw java.io.IOException("Cannot read the previous wallet")).filter { it.isDirectory }
  /**
   * Deletes a directory that may hold a wallet. Deleting is not atomic, and
   * rgb-lib opens a half-deleted wallet as a new empty one, so the directory
   * is first renamed away. What cannot be deleted now is deleted by a later
   * [recover].
   */
  private fun discard(lease: Lease, dir: File) {
    val discarded = File(lease.root, DISCARDED)
    discarded.mkdir()
    if (!dir.renameTo(File(discarded, UUID.randomUUID().toString())))
      throw java.io.IOException("Cannot remove a replaced wallet")
    discarded.deleteRecursively()
  }
  /**
   * Puts the wallet and profile a replacing restore set aside back in place.
   * Only renames, so it needs no disk space, and [recover] finishes it if it
   * fails or is killed.
   */
  private fun rollback(lease: Lease) {
    val previous = File(lease.root, PREVIOUS)
    for (old in asideWallets(previous)) {
      val target = File(lease.root, old.name)
      if (target.exists()) discard(lease, target)
      if (!old.renameTo(target)) throw java.io.IOException("Cannot recover the previous wallet")
    }
    val profile = File(previous, PROFILE)
    if (profile.isFile && !profile.renameTo(File(lease.root, PROFILE)))
      throw java.io.IOException("Cannot recover the previous wallet")
    discard(lease, previous)
  }
  /**
   * Restores the backup into the staging directory and checks its profile.
   * The VSS state in the backup is replaced by [vssState] (or removed), so
   * the state is installed and rolled back together with the wallet.
   */
  private fun stage(lease: Lease, backupPath: String, password: String, vssState: String?): Pair<File, JSONObject> {
    val stage = File(lease.root, STAGE)
    stage.deleteRecursively()
    if (!stage.mkdir()) throw java.io.IOException("Cannot create restore staging directory")
    restoreBackup(backupPath, password, stage.path)
    val dirs = stage.listFiles().orEmpty().filter { it.isDirectory && File(it,PROFILE).isFile }
    if (dirs.size != 1) throw RgbLibBridgeError("BACKUP_PROFILE_MISSING", "Backup does not contain an SDK RGB Lib profile")
    val profile = JSONObject(File(dirs[0],PROFILE).readText())
    val fingerprint = profile.getString("masterFingerprint")
    if (profile.getInt("formatVersion") != 1 || profile.getString("backend") != "rgb-lib" ||
      !Regex("[a-fA-F0-9]{8}").matches(fingerprint) || dirs[0].name != fingerprint)
      throw RgbLibBridgeError("BACKUP_PROFILE_MISMATCH", "Invalid backup profile")
    val state = File(dirs[0], VSS_STATE)
    if (state.exists() && !state.delete()) throw java.io.IOException("Cannot remove the backup's VSS state")
    if (vssState != null) write(state, vssState)
    return dirs[0] to profile
  }
  private fun restore(backupPath: String, password: String, dataDir: String, vssState: String? = null) {
    Lease(File(dataDir)).use { lease ->
      if (lease.root.listFiles().orEmpty().any { !ignorable(it.name) })
        throw RgbLibBridgeError("WALLET_STORAGE_NOT_EMPTY", "Restore requires an empty directory")
      try {
        val (dir, profile) = stage(lease, backupPath, password, vssState)
        if (!dir.renameTo(File(lease.root,dir.name))) throw java.io.IOException("Cannot install restored wallet")
        write(File(lease.root,PROFILE),profile)
      } finally { File(lease.root, STAGE).deleteRecursively() }
    }
  }
  /**
   * Replaces the closed wallet [fingerprint] in [dataDir] with a backup of the
   * same wallet. The SDK profile stays: the backup must have the same wallet
   * id. The old wallet directory and profile are set aside, the profile is
   * updated, and the restored wallet is renamed into place last: a failure
   * before that puts the old wallet back. After it, the old one stays until
   * [open] has opened the restored wallet; see [recover].
   */
  private fun replaceWallet(backupPath: String, password: String, dataDir: String, fingerprint: String, vssState: String?, keep: Boolean) {
    Lease(File(dataDir)).use { lease ->
      // A restore that was never opened is dropped for the previous wallet.
      if (recover(lease)) rollback(lease)
      val marker = File(lease.root, PROFILE)
      if (!marker.isFile) throw RgbLibBridgeError("WALLET_NOT_INITIALIZED", "No wallet to replace in this directory")
      val current = JSONObject(marker.readText())
      val name = current.getString("masterFingerprint")
      if (!name.equals(fingerprint, ignoreCase = true))
        throw RgbLibBridgeError("WALLET_PROFILE_MISMATCH", "Storage belongs to a different wallet")
      try {
        val (dir, profile) = stage(lease, backupPath, password, vssState)
        if (profile.getString("id") != current.getString("id") || !dir.name.equals(name, ignoreCase = true))
          throw RgbLibBridgeError("BACKUP_PROFILE_MISMATCH", "The backup belongs to a different wallet")
        val walletDir = File(lease.root, name)
        val previous = File(lease.root, PREVIOUS)
        // The profile keeps the fields the app's parameters are checked
        // against. "cachedAddress" is the address cache of SDK 1.0.0-beta.45
        // and earlier, no longer read.
        val merged = JSONObject(current.toString())
        merged.remove("cachedAddress")
        if (!previous.mkdir()) throw java.io.IOException("Cannot set the current wallet aside")
        try {
          write(File(previous, PROFILE), current)
          // Read by [open]: keep the replaced wallet instead of deleting it.
          if (keep) write(File(previous, KEEP), "")
          if (walletDir.exists() && !walletDir.renameTo(File(previous, name)))
            throw java.io.IOException("Cannot set the current wallet aside")
          write(marker, merged)
          // Must stay the last step that can fail.
          if (!dir.renameTo(walletDir)) throw java.io.IOException("Cannot install restored wallet")
        } catch (error: Exception) {
          // If this fails too, the next recover puts the old wallet back.
          try { rollback(lease) } catch (failed: Exception) { error.addSuppressed(failed) }
          throw error
        }
      } finally { File(lease.root, STAGE).deleteRecursively() }
    }
  }
  /** A backup given as base64, through a private temporary file that is always deleted. */
  private fun restoreBytes(p: JSONObject) {
    val bytes = try { Base64.decode(p.getString("backupBase64"), Base64.NO_WRAP) }
      catch (_: IllegalArgumentException) { fail("Invalid backup encoding") }
    val dir = File(System.getProperty("java.io.tmpdir"), "rgb-backup-${UUID.randomUUID()}")
    if (!dir.mkdirs()) throw RgbLibBridgeError("NATIVE_ERROR", "Cannot create a temporary backup directory")
    try {
      val file = File(dir, "wallet.backup")
      FileOutputStream(file).use { it.write(bytes); it.fd.sync() }
      val replace = optional(p, "replaceFingerprint")
      val vssState = optional(p, "vssState")
      if (replace == null) restore(file.path, p.getString("password"), p.getString("dataDir"), vssState)
      else replaceWallet(file.path, p.getString("password"), p.getString("dataDir"), replace, vssState, p.optBoolean("keepReplaced", false))
    } finally {
      dir.deleteRecursively()
    }
  }
  /** A private temporary directory for [block], always deleted. */
  private fun <T> withTempDir(prefix: String, block: (File) -> T): T {
    val dir = File(System.getProperty("java.io.tmpdir"), "$prefix-${UUID.randomUUID()}")
    if (!dir.mkdirs()) throw RgbLibBridgeError("NATIVE_ERROR", "Cannot create a temporary directory")
    try { return block(dir) } finally { dir.deleteRecursively() }
  }
  private fun base64(text: String, what: String): ByteArray =
    try { Base64.decode(text, Base64.NO_WRAP) } catch (_: IllegalArgumentException) { fail("Invalid $what encoding") }
  /** The media files rgb-lib keeps for an asset: its media, and a UDA token's media and attachments. */
  private fun assetMediaPaths(w: Wallet, assetId: String): List<String> {
    val assets = w.listAssets(emptyList())
    val media: List<Media?> = assets.nia.orEmpty().filter { it.assetId == assetId }.map { it.media } +
      assets.ifa.orEmpty().filter { it.assetId == assetId }.map { it.media } +
      assets.bfa.orEmpty().filter { it.assetId == assetId }.map { it.media } +
      assets.cfa.orEmpty().filter { it.assetId == assetId }.map { it.media } +
      assets.uda.orEmpty().filter { it.assetId == assetId }.flatMap { a ->
        listOf(a.media, a.token?.media) + a.token?.attachments?.values.orEmpty()
      }
    return media.mapNotNull { it?.filePath }.distinct()
  }
  /** The indexer of `goOnline`, `validateConsignment` and `fillSpvProofs`. */
  private fun indexerConfig(p: JSONObject): IndexerConfig {
    val url=p.getString("indexerUrl")
    return when(p.getString("indexerKind")) {
      "electrum" -> IndexerConfig.Electrum(url)
      "esplora" -> IndexerConfig.Esplora(url)
      "bitcoind" -> IndexerConfig.Bitcoind(url,optional(p,"cookieFile")?.let { BitcoindAuth.CookieFile(it) } ?: BitcoindAuth.UserPass(p.getString("username"),p.getString("password")))
      else -> fail("Unsupported indexer")
    }
  }
  private fun bundleFilter(kind: String, witnessTxid: String?): BundleFilter = when(kind) {
    "All" -> BundleFilter.All
    "Terminals" -> BundleFilter.Terminals
    "Witness" -> BundleFilter.Witness(witnessTxid ?: fail("Witness bundle filter needs a txid"))
    else -> fail("Unknown bundle filter")
  }
  private fun writeTemp(dir: File, name: String, data: String, what: String): File =
    File(dir, name).also { f -> FileOutputStream(f).use { it.write(base64(data, what)) } }
  private fun refreshed(result: Map<Int, RefreshedTransfer>) = result.map { (id,r) -> mapOf("batchTransferIdx" to id.toDouble(),"updatedStatus" to r.updatedStatus?.let { rgbEnum(it) },"failure" to r.failure?.let { mapOf("name" to rgbLibErrorCode(it),"message" to (it.message ?: "RGB Lib operation failed")) }) }
  /** rgb-lib reads consignments only from files: a private temporary one, always deleted. */
  private fun inspect(p: JSONObject) = withTempDir("rgb-consignment") { dir ->
    rgbDto(inspectConsignment(writeTemp(dir,"consignment.rgb",p.getString("consignment"),"consignment").path,bundleFilter(p.getString("bundleFilter"),optional(p,"witnessTxid"))))
  }
  private fun validate(p: JSONObject) = withTempDir("rgb-consignment") { dir ->
    val file=writeTemp(dir,"consignment.rgb",p.getString("consignment"),"consignment")
    val ids=strings(p,"evmChainIds"); val urls=strings(p,"evmRpcUrls")
    if (ids.size != urls.size) fail("Configuration arrays do not match")
    val evm=ids.indices.associate { i -> (ids[i].toULongOrNull() ?: fail("Invalid EVM chain")) to urls[i] }
    val min=if(p.isNull("minConfirmations")) null else number(p,"minConfirmations",255).toUByte()
    val inspect=optional(p,"inspect")?.let { bundleFilter(it,optional(p,"inspectWitnessTxid")) }
    rgbDto(validateConsignment(file.path,indexerConfig(p),evm,min,ValidationOptions(network(p.getString("network")),optional(p,"txid"),optional(p,"expectedAssetId"),inspect)))
  }
  private fun fillProofs(p: JSONObject) = withTempDir("rgb-consignment") { dir ->
    val file=writeTemp(dir,"consignment.rgb",p.getString("consignment"),"consignment")
    val fill=fillSpvProofs(file.path,indexerConfig(p))
    mapOf("consignment" to (if (fill.rewritten) Base64.encodeToString(file.readBytes(), Base64.NO_WRAP) else null),"withoutProof" to fill.withoutProof.map { rgbDto(it) })
  }
  private fun provideOutOfBandConsignment(s: Session, p: JSONObject) = withTempDir("rgb-consignment") { dir ->
    val file=writeTemp(dir,"consignment.rgb",p.getString("consignment"),"consignment")
    val media=strings(p,"media").mapIndexed { i, item -> writeTemp(dir,"media-$i",item,"media").path }
    refreshed(s.wallet.provideOutOfBandConsignment(online(s),file.path,media))
  }
  /** rgb-lib exports a contract only to a directory: use a private temporary one. */
  private fun exportContract(w: Wallet, assetId: String): Map<String, Any?> = withTempDir("rgb-contract") { dir ->
    val contract = File(w.exportContract(assetId, dir.path))
    mapOf(
      "contract" to Base64.encodeToString(contract.readBytes(), Base64.NO_WRAP),
      "media" to assetMediaPaths(w, assetId).map { Base64.encodeToString(File(it).readBytes(), Base64.NO_WRAP) },
    )
  }
  /** rgb-lib imports a contract only from files: write them to a private temporary directory. */
  private fun importContract(w: Wallet, contract: String, media: List<String>) = withTempDir("rgb-contract") { dir ->
    val contractFile = File(dir, "contract.rgb")
    FileOutputStream(contractFile).use { it.write(base64(contract, "contract")) }
    val mediaPaths = media.mapIndexed { i, item ->
      File(dir, "media-$i").also { f -> FileOutputStream(f).use { it.write(base64(item, "media")) } }.path
    }
    w.importContract(contractFile.path, mediaPaths)
  }
  /** rgb-lib writes backups only to a file: use a private temporary one and always delete it. */
  private fun exportBackup(s: Session, password: String): String {
    save(s)
    val dir = File(System.getProperty("java.io.tmpdir"), "rgb-backup-${UUID.randomUUID()}")
    if (!dir.mkdirs()) throw RgbLibBridgeError("NATIVE_ERROR", "Cannot create a temporary backup directory")
    try {
      val file = File(dir, "wallet.backup")
      s.wallet.backup(file.path, password)
      return Base64.encodeToString(file.readBytes(), Base64.NO_WRAP)
    } finally {
      dir.deleteRecursively()
    }
  }
  private fun consignment(s: Session, p: JSONObject): File {
    return walletConsignment(s.wallet,s.wallet.listTransfers(AssetFilter.Id(p.getString("assetId")),TransferScope.Txid(p.getString("txid"))).mapNotNull { it.consignmentPath }.distinct())
  }
  private fun walletConsignment(w: Wallet,paths: List<String>): File {
    if (paths.size != 1) throw RgbLibBridgeError("CONSIGNMENT_NOT_FOUND","No unique consignment for this transfer")
    val file = File(paths.single()).canonicalFile
    if (!file.isFile || !file.path.startsWith(File(w.getWalletDir()).canonicalPath + File.separator))
      throw RgbLibBridgeError("INVALID_CONSIGNMENT_PATH","Consignment is outside wallet storage")
    return file
  }
  /**
   * The asset of the consignment rgb-lib checked for this mint. rgb-lib's ReceivedMint does not
   * carry it, and links an any-asset receive to its asset only once the lock is found. The opid
   * ties the file read here to the checked mint; inspecting it does not validate it again.
   */
  private fun receivedMintAssetId(w: Wallet,recipientId: String,opid: String): String {
    val file = walletConsignment(w,w.listTransfers(AssetFilter.AnyOrNone,TransferScope.All).filter { it.recipientId == recipientId }.mapNotNull { it.consignmentPath }.distinct())
    val inspection = inspectConsignment(file.path,BundleFilter.Terminals)
    val carriesMint = inspection.witnesses.any { witness -> witness.operations.any { operation -> operation.assetId == inspection.assetId && operation.transitions.any { it.opid == opid } } }
    if (!carriesMint) throw RgbLibBridgeError("CONSIGNMENT_NOT_FOUND","No consignment carries this received mint")
    return inspection.assetId
  }
  /** One recipient of a send, as the bridge passes it; null for an absent value. */
  private class SendItem(val invoice: String, val assetId: String?, val amount: ULong?, val witnessAmountSat: ULong?, val witnessBlinding: ULong?)
  private fun sendItem(p: JSONObject) = SendItem(p.getString("invoice"),optional(p,"assetId"),if (p.isNull("amount")) null else amount(p,"amount"),
    if (p.isNull("witnessAmountSat")) null else amount(p,"witnessAmountSat"),if (p.isNull("witnessBlinding")) null else amount(p,"witnessBlinding"))
  /** The recipients of a batch: parallel arrays, an empty string for an absent value. */
  private fun batchItems(p: JSONObject): List<SendItem> {
    val invoices = strings(p,"invoices"); val assets = strings(p,"assetIds"); val amounts = strings(p,"amounts")
    val witnessAmounts = strings(p,"witnessAmountsSat"); val blindings = strings(p,"witnessBlindings")
    if (invoices.isEmpty()) fail("A batch needs at least one recipient")
    if (listOf(assets,amounts,witnessAmounts,blindings).any { it.size != invoices.size }) fail("Recipient arrays do not match")
    fun u64(value: String, what: String): ULong? = if (value.isEmpty()) null else value.toULongOrNull() ?: fail("Invalid decimal $what")
    return invoices.indices.map { i ->
      SendItem(invoices[i],assets[i].ifEmpty { null },u64(amounts[i],"amount"),u64(witnessAmounts[i],"witnessAmountSat"),u64(blindings[i],"witnessBlinding"))
    }
  }
  /**
   * The checks of a send and what rgb-lib needs for it: the recipient map (the
   * recipients of one asset in one entry) and the transfer's expiry. Shared by
   * the single and the batch send. [expiry] is the batch's own; without it the
   * transfer expires 10 minutes before the first invoice does, or in an hour.
   */
  private fun sendRequest(s: Session,items: List<SendItem>,expiry: ULong?): Pair<Map<String,List<Recipient>>,ULong> {
    val now = (System.currentTimeMillis()/1000).toULong()
    val recipients = linkedMapOf<String,MutableList<Recipient>>()
    var earliest: ULong? = null
    val seen = mutableSetOf<String>()
    for (item in items) {
      val invoice = Invoice(item.invoice).use { it.invoiceData() }
      if (invoice.network != network(s.profile.getString("network"))) invalid("Invoice network does not match wallet")
      if (!seen.add(invoice.recipientId)) invalid("Duplicate recipient")
      if (item.assetId != null && invoice.assetId != null && item.assetId != invoice.assetId) invalid("Asset override does not match invoice")
      val asset = invoice.assetId ?: item.assetId ?: invalid("Asset ID is required")
      val n = item.amount
      val assignment = when(val a=invoice.assignment) {
        // rgb-lib makes a blank invoice `Any`; a UDA moves its one token (as rgb-sdk-web).
        Assignment.Any -> if (schemaOf(s.wallet,invoice,asset) == AssetSchema.UDA) {
            if (n != null && n != 1UL) invalid("A UDA is sent whole: amount must be 1 or absent")
            Assignment.NonFungible
          } else if (n != null && n > 0UL) Assignment.Fungible(n) else invalid("Amount is required")
        // As rgb-lib: the given amount is sent; the receiver's amount policy decides.
        is Assignment.Fungible -> if (n != null) Assignment.Fungible(n) else a
        else -> { if (n != null) invalid("Amount override is incompatible with invoice"); a }
      }
      invoice.expirationTimestamp?.let {
        // rgb-lib needs the send to expire 300 s from now at the earliest, and
        // 600 s before the invoice; the JS engine checks a given expiry.
        if (expiry == null && it < now + 900UL) invalid("Invoice expires too soon")
        if (earliest == null || it - 600UL < earliest!!) earliest = it - 600UL
      }
      val witness = item.witnessAmountSat?.let { WitnessData(it,item.witnessBlinding) }
      recipients.getOrPut(asset) { mutableListOf() }.add(Recipient(invoice.recipientId,witness,assignment,invoice.transportEndpoints,invoice.publicKey,invoice.encryption,invoice.expirationTimestamp))
    }
    if (expiry != null && expiry <= now) invalid("expirationTimestamp is in the past")
    return recipients to (expiry ?: earliest ?: (now+3600UL))
  }
  /** The invoice's schema, else the wallet's asset's; null when neither knows it. */
  private fun schemaOf(w: Wallet,invoice: InvoiceData,asset: String): AssetSchema? =
    invoice.assetSchema ?: try { w.getAssetMetadata(asset).assetSchema } catch (_: RgbLibException.AssetNotFound) { null }
  private fun batchExpiry(p: JSONObject): ULong? = p.getString("expirationTimestamp").let { if (it.isEmpty()) null else it.toULongOrNull() ?: fail("Invalid decimal expirationTimestamp") }
  private fun send(s: Session,p: JSONObject,items: List<SendItem>,expiry: ULong?): Any {
    val (recipients,until) = sendRequest(s,items,expiry)
    return rgbDto(s.wallet.send(online(s),recipients,p.getBoolean("donation"),amount(p,"feeRate"),number(p,"minConfirmations",255).toUByte(),until,p.getString("senderTransportEndpoint")))
  }
  /** rgb-lib `sendBegin` (not a dry run, so it reserves the inputs and has a batch transfer). */
  private fun sendBegin(s: Session,p: JSONObject,items: List<SendItem>,expiry: ULong?): Any {
    val (recipients,until) = sendRequest(s,items,expiry)
    val begun = s.wallet.sendBegin(online(s),recipients,p.getBoolean("donation"),amount(p,"feeRate"),number(p,"minConfirmations",255).toUByte(),until,p.getString("senderTransportEndpoint"),false)
    return mapOf("psbt" to begun.psbt,"batchTransferIdx" to (begun.batchTransferIdx ?: throw RgbLibBridgeError("INVALID_NATIVE_RESPONSE","sendBegin returned no batch transfer")))
  }
  /** The statuses of one direction of a refresh filter. */
  private fun refreshFilter(p: JSONObject): List<RefreshFilter> {
    fun status(name: String) = when (name) {
      "WaitingCounterparty" -> RefreshTransferStatus.WAITING_COUNTERPARTY
      "WaitingSafeHeight" -> RefreshTransferStatus.WAITING_SAFE_HEIGHT
      "WaitingBroadcast" -> RefreshTransferStatus.WAITING_BROADCAST
      "WaitingConfirmations" -> RefreshTransferStatus.WAITING_CONFIRMATIONS
      else -> fail("Unknown refresh status")
    }
    return strings(p,"incomingStatuses").map { RefreshFilter(status(it),true) } + strings(p,"outgoingStatuses").map { RefreshFilter(status(it),false) }
  }
  fun execute(operation: String, params: Map<String, Any?>): Any? {
    val p = JSONObject(params)
    when(operation) {
      "getRuntimeInfo" -> {
        val artifact = runCatching { JSONObject(artifactInfo()!!) }.getOrNull()
        return mapOf("version" to (artifact?.optString("version") ?: ""),"sourceRevision" to (artifact?.optString("source_commit") ?: ""),"bridgeVersion" to 15,"burn" to true,"consignment" to true,"bfa" to true)
      }
      "openWallet" -> return open(p)
      "restoreBackup" -> { restore(p.getString("backupPath"), p.getString("password"), p.getString("dataDir")); return null }
      "restoreBackupBytes" -> { restoreBytes(p); return null }
      "inspectConsignment" -> return inspect(p)
      "validateConsignment" -> return validate(p)
      "fillSpvProofs" -> return fillProofs(p)
    }
    val handle = p.getString("handle")
    val s = synchronized(registry) { sessions[handle] } ?: throw RgbLibBridgeError("WALLET_NOT_INITIALIZED","Unknown or closed wallet")
    return synchronized(s) {
      // A close may have released the handle while this call waited for the lock.
      if (s.closed) throw RgbLibBridgeError("WALLET_NOT_INITIALIZED","Unknown or closed wallet")
      run(operation, handle, s, p)
    }
  }
  private fun run(operation: String, handle: String, s: Session, p: JSONObject): Any? {
    val w = s.wallet
    return when(operation) {
      "closeWallet" -> {
        synchronized(registry) { sessions.remove(handle) }
        s.closed = true; s.online = null
        try { w.close() } finally { s.lease.close() }
        null
      }
      "getWalletIdentity" -> {
        val data = w.getWalletData()
        mapOf("id" to s.profile.getString("id"),"network" to s.profile.getString("network"),"masterFingerprint" to s.profile.getString("masterFingerprint"),
          "reuseAddresses" to data.addressReuseVanilla,"reuseColoredAddresses" to data.addressReuseColoredAuto)
      }
      "goOnline" -> {
        val config=indexerConfig(p)
        val ids=strings(p,"evmChainIds"); val urls=strings(p,"evmRpcUrls")
        val minLocks=strings(p,"evmMinMintLockBlocks"); val maxLocks=strings(p,"evmMaxMintLockBlocks")
        val endpoints=strings(p,"proxyEndpoints"); val keys=strings(p,"proxyAuthKeys")
        if (ids.size != urls.size || ids.size != minLocks.size || ids.size != maxLocks.size || endpoints.size != keys.size) fail("Configuration arrays do not match")
        val evm=ids.indices.associate { i ->
          val id=ids[i].toULongOrNull(); val minLock=minLocks[i].toULongOrNull(); val maxLock=maxLocks[i].toULongOrNull()
          if (id == null || minLock == null || maxLock == null) fail("Invalid EVM chain")
          id to EvmChain(urls[i],minLock,maxLock)
        }
        s.online=w.goOnline(OnlineOptions(config,false,20U,86400U,endpoints.zip(keys).toMap(),evm))
        null
      }
      "getAddress" -> w.getAddress()
      "getBtcBalance" -> rgbDto(w.getBtcBalance(s.online,p.getBoolean("skipSync")))
      "getAssetBalance" -> rgbDto(w.getAssetBalance(p.getString("assetId")))
      "listAssets" -> rgbDto(w.listAssets(strings(p,"filterAssetSchemas").map { schema(it) }))
      "getAssetMetadata" -> rgbDto(w.getAssetMetadata(p.getString("assetId")))
      "getReceivedMint" -> {
        val recipientId = p.getString("recipientId")
        if (p.getBoolean("refreshIncoming")) {
          val refreshed = w.refresh(online(s),null,RefreshTransferStatus.entries.map { RefreshFilter(it,true) },false)
          // Refresh reports a per-transfer failure in its result, not as an error: a failed check
          // of this receive must reject rather than read as a pending mint.
          w.listTransfers(AssetFilter.AnyOrNone,TransferScope.All).filter { it.recipientId == recipientId }
            .firstNotNullOfOrNull { refreshed[it.batchTransferIdx]?.failure }?.let { throw it }
        }
        // rgb-lib lists one mint per transfer of an invoice with a quota above 1: never pick
        // one of several (as rgb-sdk-web).
        val mints = w.getReceivedMint(recipientId)
        if (mints.size > 1) throw RgbLibBridgeError("NATIVE_ERROR","Several mints pay this recipient")
        mints.firstOrNull()?.let { rgbDto(it) + ("assetId" to receivedMintAssetId(w,recipientId,it.opid)) }
      }
      "listUnspents" -> w.listUnspents(s.online,false,p.getBoolean("skipSync")).map { rgbDto(it) }
      "listTransactions" -> w.listTransactions(s.online,p.getBoolean("skipSync")).map { rgbDto(it) }
      "listTransfers" -> w.listTransfers(optional(p,"assetId")?.let { AssetFilter.Id(it) } ?: AssetFilter.AnyOrNone,optional(p,"txid")?.let { TransferScope.Txid(it) } ?: TransferScope.All).map { rgbDto(it) }
      "createUtxos" -> w.createUtxos(online(s),p.getBoolean("upTo"),if(p.isNull("num")) null else number(p,"num",255).toUByte(),if(p.isNull("size")) null else number(p,"size",0xffffffffL).toUInt(),amount(p,"feeRate"),p.getBoolean("skipSync")).toDouble()
      "sendBtc" -> w.sendBtc(online(s),p.getString("address"),amount(p,"amount"),amount(p,"feeRate"),p.getBoolean("skipSync"))
      "receive" -> {
        val assignment=receiveAssignment(optional(p,"assignmentKind"),if(p.isNull("amount")) null else amount(p,"amount"))
        // JS checks the options; null quota and encryption take rgb-lib's defaults (one transfer, Required).
        val policy=receiveAmountPolicy(p.getString("receiveAmountPolicy"))
        val encryption=optional(p,"encryption")?.let { encryption(it) }
        val quota=if(p.isNull("quota")) null else number(p,"quota",0xffffffffL).toUInt()
        rgbDto(if(p.getBoolean("witness")) w.witnessReceive(s.online,optional(p,"assetId"),assignment,policy,amount(p,"expirationTimestamp"),strings(p,"transportEndpoints"),number(p,"minConfirmations",255).toUByte(),encryption,quota,optional(p,"address"))
          else {
            if(!p.isNull("address")) fail("address is for a witness receive only")
            w.blindReceive(s.online,optional(p,"assetId"),assignment,policy,amount(p,"expirationTimestamp"),strings(p,"transportEndpoints"),number(p,"minConfirmations",255).toUByte(),encryption,quota)
          })
      }
      "decodeInvoice" -> Invoice(p.getString("invoice")).use { rgbDto(it.invoiceData()) }
      "send" -> send(s,p,listOf(sendItem(p)),null)
      "issueAssetNia" -> rgbDto(w.issueAssetNia(p.getString("ticker"),p.getString("name"),number(p,"precision",18).toUByte(),strings(p,"amounts").map { it.toULong() }))
      "issueAssetCfa" -> rgbDto(w.issueAssetCfa(p.getString("name"),optional(p,"details"),number(p,"precision",18).toUByte(),strings(p,"amounts").map { it.toULong() },optional(p,"filePath")))
      "issueAssetUda" -> rgbDto(w.issueAssetUda(p.getString("ticker"),p.getString("name"),optional(p,"details"),number(p,"precision",18).toUByte(),optional(p,"mediaFilePath"),strings(p,"attachmentsFilePaths")))
      "issueAssetIfa" -> rgbDto(w.issueAssetIfa(optional(p,"ticker"),p.getString("name"),number(p,"precision",18).toUByte(),strings(p,"amounts").map { it.toULong() },strings(p,"inflationAmounts").map { it.toULong() },optional(p,"rejectListUrl"),p.getBoolean("linkRight"),optional(p,"linkedFromContract"),p.getBoolean("skipContractChecks")))
      "inflate" -> rgbDto(w.inflate(online(s),p.getString("assetId"),strings(p,"amounts").map { it.toULong() },amount(p,"feeRate"),number(p,"minConfirmations",255).toUByte()))
      "burn" -> rgbDto(w.burn(online(s),p.getString("assetId"),amount(p,"amount"),optional(p,"burnReason"),amount(p,"feeRate"),number(p,"minConfirmations",255).toUByte()))
      "createUtxosBegin" -> w.createUtxosBegin(online(s),p.getBoolean("upTo"),if(p.isNull("num")) null else number(p,"num",255).toUByte(),if(p.isNull("size")) null else number(p,"size",0xffffffffL).toUInt(),amount(p,"feeRate"),p.getBoolean("skipSync"),false)
      "createUtxosEnd" -> w.createUtxosEnd(online(s),p.getString("signedPsbt")).toDouble()
      "sendBtcBegin" -> w.sendBtcBegin(online(s),p.getString("address"),amount(p,"amount"),amount(p,"feeRate"),p.getBoolean("skipSync"),false)
      "sendBtcEnd" -> w.sendBtcEnd(online(s),p.getString("signedPsbt"))
      "listPendingVanillaTxs" -> w.listPendingVanillaTxs().map { rgbDto(it) }
      "abortPendingVanillaTx" -> { w.abortPendingVanillaTx(p.getString("txid")); null }
      "sendBegin" -> sendBegin(s,p,listOf(sendItem(p)),null)
      "sendBatch" -> send(s,p,batchItems(p),batchExpiry(p))
      "sendBatchBegin" -> sendBegin(s,p,batchItems(p),batchExpiry(p))
      "sendEnd" -> rgbDto(w.sendEnd(online(s),p.getString("signedPsbt")))
      "inflateBegin" -> w.inflateBegin(online(s),p.getString("assetId"),strings(p,"amounts").map { it.toULong() },amount(p,"feeRate"),number(p,"minConfirmations",255).toUByte(),false).psbt
      "inflateEnd" -> rgbDto(w.inflateEnd(online(s),p.getString("signedPsbt")))
      "burnBegin" -> {
        val begun = w.burnBegin(online(s),p.getString("assetId"),amount(p,"amount"),optional(p,"burnReason"),amount(p,"feeRate"),number(p,"minConfirmations",255).toUByte(),false)
        mapOf("psbt" to begun.psbt,"batchTransferIdx" to begun.batchTransferIdx?.toDouble())
      }
      "burnEnd" -> rgbDto(w.burnEnd(online(s),p.getString("signedPsbt")))
      "signPsbt" -> w.signPsbt(p.getString("psbt"))
      "failTransfers" -> w.failTransfers(online(s),if(p.isNull("batchTransferIdx")) null else number(p,"batchTransferIdx",Int.MAX_VALUE.toLong()).toInt(),p.getBoolean("noAssetOnly"),p.getBoolean("skipSync"))
      "refresh" -> refreshed(w.refresh(online(s),optional(p,"assetId"),refreshFilter(p),p.getBoolean("skipSync")))
      "deleteTransfers" -> w.deleteTransfers(if(p.isNull("batchTransferIdx")) null else number(p,"batchTransferIdx",Int.MAX_VALUE.toLong()).toInt(),p.getBoolean("noAssetOnly"))
      "drainTo" -> w.drainTo(online(s),p.getString("address"),amount(p,"feeRate"))
      "drainToBegin" -> w.drainToBegin(online(s),p.getString("address"),amount(p,"feeRate"),false)
      "drainToEnd" -> w.drainToEnd(online(s),p.getString("signedPsbt"))
      "provideOutOfBandAck" -> w.provideOutOfBandAck(online(s),p.getString("recipientId"))?.let { rgbDto(it) }
      "provideOutOfBandConsignment" -> provideOutOfBandConsignment(s,p)
      "issueAssetBfa" -> rgbDto(w.issueAssetBfa(optional(p,"ticker"),p.getString("name"),number(p,"precision",18).toUByte(),number(p,"mintRights",255).toUByte(),p.getString("chainId").toULongOrNull() ?: fail("Invalid chainId"),p.getString("contractAddress"),optional(p,"rejectListAddress"),p.getBoolean("linkRight"),optional(p,"linkedFromContract"),p.getBoolean("skipContractChecks")))
      "inspectPsbt" -> rgbDto(w.inspectPsbt(p.getString("psbt")))
      "getDescriptors" -> rgbDto(w.getDescriptors())
      "link" -> rgbDto(w.link(online(s),p.getString("assetId"),p.getString("linkedToContract"),amount(p,"feeRate"),number(p,"minConfirmations",255).toUByte(),p.getBoolean("skipContractChecks")))
      "linkBegin" -> rgbDto(w.linkBegin(online(s),p.getString("assetId"),p.getString("linkedToContract"),amount(p,"feeRate"),number(p,"minConfirmations",255).toUByte(),p.getBoolean("skipContractChecks"),false))
      "linkEnd" -> rgbDto(w.linkEnd(online(s),p.getString("signedPsbt")))
      "exportContract" -> exportContract(w,p.getString("assetId"))
      "importContract" -> { importContract(w,p.getString("contract"),strings(p,"media")); null }
      "checkIndexerUrl" -> checkIndexerUrl(p.getString("indexerUrl"),null,network(s.profile.getString("network"))).name.lowercase()
      "sync" -> { w.sync(online(s),SyncOptions(SyncKeychain.Colored,SyncStrategy.FULL_SYNC)); w.sync(online(s),SyncOptions(SyncKeychain.Vanilla(20U),SyncStrategy.FULL_SYNC)); null }
      "estimateFeeRate" -> w.getFeeEstimation(online(s),number(p,"blocks",65535).toUShort())
      // This UniFFI release has no block-height method. Preserve the optional API field.
      "getNetworkInfo" -> mapOf("network" to s.profile.getString("network"),"blockHeight" to null)
      "backup" -> { save(s); w.backup(p.getString("backupPath"),p.getString("password")); null }
      "exportBackup" -> exportBackup(s,p.getString("password"))
      "backupInfo" -> {
        val file = File(w.getWalletDir(),VSS_STATE)
        // An unreadable state is not "none": the SDK reads "" as damaged.
        val state = if (!file.exists()) null else try { file.readText() } catch (_: java.io.IOException) { "" }
        mapOf("required" to w.backupInfo(),"vssState" to state)
      }
      "setVssState" -> { write(File(w.getWalletDir(),VSS_STATE),p.getString("state")); null }
      "getConsignmentPath" -> consignment(s,p).path
      "getConsignment" -> Base64.encodeToString(consignment(s,p).readBytes(),Base64.NO_WRAP)
      else -> fail("Unknown native operation")
    }
  }
  companion object {
    private const val PROFILE="rgb-sdk-profile.json"
    private const val LOCK=".rgb-sdk.lock"
    /** rgb-lib restores into this staging directory first. */
    private const val STAGE=".restore"
    /** The wallet directory a replacing restore set aside; see [recover]. */
    private const val PREVIOUS=".restore-previous"
    /** Directories to delete. Nothing in it is ever opened or put back; see [discard]. */
    private const val DISCARDED=".restore-discarded"
    /** Suffix of a wallet a replacing restore replaced; see [keepReplaced]. */
    private const val REPLACED=".vss-replaced-"
    /** In [PREVIOUS]: the restore asked to keep the replaced wallet. */
    private const val KEEP="keep-replaced"
    private val KEPT_WALLET = Regex("[0-9a-fA-F]{8}\\.vss-replaced-[0-9]+(-[0-9]+)?")
    /**
     * Entries an empty wallet directory may hold: the lock, and the wallets
     * [keepReplaced] kept, which the app deletes when it wants.
     */
    private fun ignorable(name: String) = name == LOCK || KEPT_WALLET.matches(name)
    /**
     * The text of `setVssState`, in the wallet directory. rgb-lib's backups
     * include it; [stage] drops it.
     */
    private const val VSS_STATE="rgb-sdk-vss.json"
  }
}
