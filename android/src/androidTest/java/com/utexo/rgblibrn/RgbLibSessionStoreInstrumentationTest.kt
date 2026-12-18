package com.utexo.rgblibrn

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * The Android session store against the Maven Central rgb-lib AAR, on a device
 * or emulator. Offline only: no indexer, proxy or broadcast is needed.
 */
@RunWith(AndroidJUnit4::class)
@Suppress("UNCHECKED_CAST")
class RgbLibSessionStoreInstrumentationTest {
  private val context = InstrumentationRegistry.getInstrumentation().targetContext
  // The provenance RgbLibModule passes: the Android pin, from BuildConfig.
  private val store = RgbLibSessionStore {
    org.json.JSONObject(mapOf("version" to BuildConfig.RGB_LIB_VERSION, "source_commit" to BuildConfig.RGB_LIB_SOURCE_REVISION)).toString()
  }

  /** Code the bridge reports for a real UniFFI error, exactly as JS receives it. */
  private fun rgbLibCode(block: () -> Any?): String? =
    (runCatching(block).exceptionOrNull() as? org.rgbtools.RgbLibException)?.let(::rgbLibErrorCode)

  private fun bridgeCode(block: () -> Any?): String? =
    (runCatching(block).exceptionOrNull() as? RgbLibBridgeError)?.code

  @Test
  fun runtimeInfo_reportsTheAndroidPin() {
    val info = store.execute("getRuntimeInfo", emptyMap()) as Map<String, Any?>
    assertEquals(14, info["bridgeVersion"])
    assertEquals(BuildConfig.RGB_LIB_VERSION, info["version"])
    assertEquals(40, (info["sourceRevision"] as String).length)
  }

  @Test
  fun lifecycle_storage_invoices_and_backup() {
    val root = File(context.cacheDir, "rgb-lib-instrumentation-${System.nanoTime()}")
    val params = mutableMapOf<String, Any?>(
      "dataDir" to root.resolve("source").path, "network" to "regtest",
      "witnessVersion" to "taproot", "maxAllocationsPerUtxo" to 5.0, "reuseAddresses" to true, "reuseColoredAddresses" to false, "supportedSchemas" to listOf("Nia", "Uda", "Cfa", "Ifa", "Bfa"), "allowRecklessSchemas" to false,
      "mnemonic" to "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
    )
    var active: String? = null
    fun call(operation: String, values: Map<String, Any?> = emptyMap()): Any? =
      store.execute(operation, mapOf("handle" to active) + values)
    try {
      active = store.execute("openWallet", params) as String
      val identity = call("getWalletIdentity")
      val address = call("getAddress")
      assertTrue((address as String).startsWith("bcrt1p"))
      assertEquals("WALLET_STORAGE_IN_USE", bridgeCode { store.execute("openWallet", params) })
      assertTrue((call("listAssets", mapOf("filterAssetSchemas" to emptyList<String>())) as List<*>).isEmpty())
      assertEquals("RGB_LIB_AssetNotFound", rgbLibCode { call("getAssetBalance", mapOf("assetId" to "rgb:smoke-asset")) })
      assertTrue((call("listPendingVanillaTxs") as List<*>).isEmpty())
      assertEquals("RGB_LIB_CannotAbortPendingVanillaTx", rgbLibCode { call("abortPendingVanillaTx", mapOf("txid" to "ab".repeat(32))) })
      val balance = call("getBtcBalance", mapOf("skipSync" to true)) as Map<String, Any?>
      assertEquals("0", (balance["vanilla"] as Map<*, *>)["settled"])

      val expiry = (System.currentTimeMillis() / 1000 + 86400).toString()
      val receive = call("receive", mapOf(
        "witness" to true, "assetId" to null, "amount" to "9007199254740993", "assignmentKind" to null,
        "expirationTimestamp" to expiry, "transportEndpoints" to emptyList<String>(), "minConfirmations" to 1.0, "receiveAmountPolicy" to "Whatever"
      )) as Map<String, Any?>
      val invoice = call("decodeInvoice", mapOf("invoice" to receive["invoice"])) as Map<String, Any?>
      assertEquals("9007199254740993", (invoice["assignment"] as Map<*, *>)["amount"])
      assertEquals(receive["publicKey"], invoice["publicKey"])
      assertEquals("Required", invoice["encryption"])
      assertEquals(expiry, invoice["expirationTimestamp"])
      val history = call("listTransfers", mapOf("assetId" to null, "txid" to null)) as List<Map<String, Any?>>
      assertEquals(1, history.size)
      assertEquals("9007199254740993", (history[0]["requestedAssignment"] as Map<*, *>)["amount"])
      assertEquals(expiry, history[0]["expiration"])

      // send validates the invoice before going online, so nothing can be broadcast.
      val send = mapOf(
        "assetId" to "rgb:smoke-asset", "amount" to null, "witnessAmountSat" to null, "witnessBlinding" to null,
        "donation" to false, "feeRate" to "2", "minConfirmations" to 1.0, "skipSync" to true,
        "senderTransportEndpoint" to "rpc://localhost:3000/json-rpc"
      )
      fun rejected(values: Map<String, Any?>): RgbLibBridgeError =
        runCatching { call("send", send + values) }.exceptionOrNull() as RgbLibBridgeError
      val conflict = rejected(mapOf("invoice" to receive["invoice"], "amount" to "1"))
      assertEquals("INVALID_PARAMS", conflict.code)
      assertEquals("Amount override does not match invoice", conflict.message)
      val soon = (System.currentTimeMillis() / 1000 + 300).toString()
      val expiring = call("receive", mapOf(
        "witness" to true, "assetId" to null, "amount" to "5", "assignmentKind" to null,
        "expirationTimestamp" to soon, "transportEndpoints" to emptyList<String>(), "minConfirmations" to 1.0, "receiveAmountPolicy" to "Whatever"
      )) as Map<String, Any?>
      assertEquals("Invoice expires too soon", rejected(mapOf("invoice" to expiring["invoice"])).message)

      // The identity reports the address reuse flags rgb-lib keeps for the wallet.
      assertEquals(true, (identity as Map<*, *>)["reuseAddresses"])
      assertEquals(false, identity["reuseColoredAddresses"])
      // Batch begin: two recipients of one asset and one of another reach rgb-lib's
      // sendBegin, which needs a connection (this test is offline). A blank invoice
      // needs an amount; a recipient twice is refused before that.
      fun blank() = (call("receive", mapOf(
        "witness" to true, "assetId" to null, "amount" to null, "assignmentKind" to null,
        "expirationTimestamp" to expiry, "transportEndpoints" to emptyList<String>(), "minConfirmations" to 1.0, "receiveAmountPolicy" to "Whatever"
      )) as Map<String, Any?>)["invoice"] as String
      val blanks = listOf(blank(), blank(), blank())
      assertEquals("Any", ((call("decodeInvoice", mapOf("invoice" to blanks[0])) as Map<*, *>)["assignment"] as Map<*, *>)["type"])
      fun batchBegin(invoices: List<String>, assets: List<String>, amounts: List<String>): RgbLibBridgeError =
        runCatching { call("sendBatchBegin", mapOf(
          "invoices" to invoices, "assetIds" to assets, "amounts" to amounts,
          "witnessAmountsSat" to invoices.map { "" }, "witnessBlindings" to invoices.map { "" }, "donation" to false, "feeRate" to "2",
          "minConfirmations" to 1.0, "expirationTimestamp" to "", "senderTransportEndpoint" to "rpc://localhost:3000/json-rpc"
        )) }.exceptionOrNull() as RgbLibBridgeError
      val twoAssets = listOf("rgb:smoke-a", "rgb:smoke-a", "rgb:smoke-b")
      assertEquals("WALLET_OFFLINE", batchBegin(blanks, twoAssets, listOf("1", "2", "3")).code)
      batchBegin(blanks, twoAssets, listOf("1", "", "3")).let {
        assertEquals("INVALID_PARAMS", it.code); assertEquals("Amount is required", it.message)
      }
      batchBegin(listOf(blanks[0], blanks[0]), listOf("rgb:smoke-a", "rgb:smoke-a"), listOf("1", "1")).let {
        assertEquals("INVALID_PARAMS", it.code); assertEquals("Duplicate recipient", it.message)
      }
      assertEquals("WALLET_OFFLINE", bridgeCode { call("drainToBegin", mapOf("address" to address, "feeRate" to "2")) })
      assertEquals("WALLET_OFFLINE", bridgeCode { call("refresh", mapOf(
        "assetId" to null, "incomingStatuses" to listOf("WaitingCounterparty", "WaitingSafeHeight"),
        "outgoingStatuses" to listOf("WaitingBroadcast", "WaitingConfirmations"), "skipSync" to true
      )) })

      val signet = store.execute("openWallet", params + mapOf("dataDir" to root.resolve("signet").path, "network" to "signet")) as String
      val foreign = try {
        store.execute("receive", mapOf(
          "handle" to signet, "witness" to true, "assetId" to null, "amount" to "5", "assignmentKind" to null,
          "expirationTimestamp" to expiry, "transportEndpoints" to emptyList<String>(), "minConfirmations" to 1.0, "receiveAmountPolicy" to "Whatever"
        )) as Map<String, Any?>
      } finally { store.execute("closeWallet", mapOf("handle" to signet)) }
      // JS maps the public "utexo" deployment to native "signet" before openWallet.
      assertTrue("Standard signet invoice must use sb, not sbc", (foreign["invoice"] as String).contains("/sb:"))
      assertEquals("signet", (call("decodeInvoice", mapOf("invoice" to foreign["invoice"])) as Map<*, *>)["network"])
      // signet_custom is rgb-lib's SignetCustom: sbc invoices, which the bridge names "utexo".
      val customParams = params + mapOf("dataDir" to root.resolve("signet-custom").path, "network" to "signet_custom")
      val custom = store.execute("openWallet", customParams) as String
      try {
        assertEquals("signet_custom", (store.execute("getWalletIdentity", mapOf("handle" to custom)) as Map<*, *>)["network"])
        assertTrue((store.execute("getAddress", mapOf("handle" to custom)) as String).startsWith("tb1"))
        val customReceive = store.execute("receive", mapOf(
          "handle" to custom, "witness" to true, "assetId" to null, "amount" to "5", "assignmentKind" to null,
          "expirationTimestamp" to expiry, "transportEndpoints" to emptyList<String>(), "minConfirmations" to 1.0, "receiveAmountPolicy" to "Whatever"
        )) as Map<String, Any?>
        assertTrue("Custom signet invoice must use sbc", (customReceive["invoice"] as String).contains("/sbc:"))
        assertEquals("utexo", (call("decodeInvoice", mapOf("invoice" to customReceive["invoice"])) as Map<*, *>)["network"])
      } finally { store.execute("closeWallet", mapOf("handle" to custom)) }
      assertEquals("WALLET_PROFILE_MISMATCH", bridgeCode { store.execute("openWallet", customParams + ("network" to "signet")) })
      // Old custom-signet profiles must not be silently reopened on standard signet.
      val legacyParams = params + mapOf("dataDir" to root.resolve("legacy-utexo").path, "network" to "utexo")
      store.execute("closeWallet", mapOf("handle" to store.execute("openWallet", legacyParams)))
      assertEquals("WALLET_PROFILE_MISMATCH", bridgeCode { store.execute("openWallet", legacyParams + ("network" to "signet")) })
      assertEquals("Invoice network does not match wallet", rejected(mapOf("invoice" to foreign["invoice"], "amount" to "5")).message)

      // What only the backup holds: this wallet's transfers (its receives).
      fun transferCount() = (call("listTransfers", mapOf("assetId" to null, "txid" to null)) as List<*>).size
      val transfers = transferCount()
      assertTrue("The receives are missing from history", transfers >= 5)
      val backup = root.resolve("backup.rgb").path
      call("backup", mapOf("backupPath" to backup, "password" to "smoke-test-password"))
      // exportBackup returns the same encrypted backup as bytes (base64) and leaves no temporary file.
      val byteBackup = root.resolve("byte-backup.rgb")
      byteBackup.writeBytes(android.util.Base64.decode(call("exportBackup", mapOf("password" to "smoke-test-password")) as String, android.util.Base64.NO_WRAP))
      assertTrue("exportBackup returned no bytes", byteBackup.length() > 0)
      assertTrue("exportBackup left a temporary backup directory", File(System.getProperty("java.io.tmpdir")).listFiles().orEmpty().none { it.name.startsWith("rgb-backup-") })
      call("closeWallet"); active = null
      active = store.execute("openWallet", params) as String
      assertEquals(identity, call("getWalletIdentity"))
      assertEquals(address, call("getAddress"))
      call("closeWallet"); active = null
      assertEquals("WALLET_PROFILE_MISMATCH", bridgeCode { store.execute("openWallet", params + ("network" to "signet")) })
      // Omitted reuse flags open with the wallet's own (core U1); a given one is strict and
      // rgb-lib refuses it before it changes anything, so the next open works (core U3).
      active = store.execute("openWallet", params - "reuseAddresses" + ("reuseColoredAddresses" to null)) as String
      assertEquals(identity, call("getWalletIdentity"))
      call("closeWallet"); active = null
      val mismatch = runCatching { store.execute("openWallet", params + ("reuseAddresses" to false)) }.exceptionOrNull() as org.rgbtools.RgbLibException
      assertEquals("RGB_LIB_WalletSettingMismatch", rgbLibErrorCode(mismatch))
      val setting = org.json.JSONObject(rgbLibMessage(mismatch))
      assertEquals(listOf("address_reuse_vanilla", "true", "false"), listOf("setting", "expected", "provided").map(setting::getString))
      active = store.execute("openWallet", params) as String
      call("closeWallet"); active = null

      // RGB Lib never opens or restores into another engine's storage. The RLN
      // side (RLN refusing RGB Lib storage) is checked in the combined app.
      val rlnDir = root.resolve("rln").apply { mkdirs() }
      rlnDir.resolve(".rln-sdk-profile").writeText("rln")
      val rln = rlnDir.path
      assertEquals("WALLET_STORAGE_NOT_EMPTY", bridgeCode { store.execute("openWallet", params + ("dataDir" to rln)) })
      val restore = mapOf("dataDir" to root.resolve("restored").path, "backupPath" to backup, "password" to "smoke-test-password")
      assertEquals("WALLET_STORAGE_NOT_EMPTY", bridgeCode { store.execute("restoreBackup", restore + ("dataDir" to rln)) })
      assertEquals("RGB_LIB_WrongPassword", rgbLibCode { store.execute("restoreBackup", restore + ("password" to "wrong")) })
      store.execute("restoreBackup", restore)
      active = store.execute("openWallet", params + ("dataDir" to restore["dataDir"])) as String
      assertEquals(identity, call("getWalletIdentity"))
      assertEquals(transfers, transferCount())
      call("closeWallet"); active = null
      val byteRestore = mapOf("dataDir" to root.resolve("byte-restored").path, "backupPath" to byteBackup.path, "password" to "smoke-test-password")
      store.execute("restoreBackup", byteRestore)
      val replaced = params + ("dataDir" to byteRestore["dataDir"])
      active = store.execute("openWallet", replaced) as String
      assertEquals(identity, call("getWalletIdentity"))
      assertEquals(transfers, transferCount())

      // The VSS state lives with the wallet, and no restore brings back the one in a backup.
      fun vssState() = (call("backupInfo") as Map<*, *>)["vssState"]
      assertEquals(null, vssState())
      call("setVssState", mapOf("state" to "known-old"))
      assertEquals("known-old", vssState())
      val withState = call("exportBackup", mapOf("password" to "smoke-test-password")) as String
      call("closeWallet"); active = null
      val fingerprint = (identity as Map<*, *>)["masterFingerprint"] as String
      val replace = mapOf(
        "backupBase64" to withState, "password" to "smoke-test-password", "dataDir" to byteRestore["dataDir"],
        "replaceFingerprint" to fingerprint, "vssState" to "known-new"
      )
      assertEquals("RGB_LIB_WrongPassword", rgbLibCode { store.execute("restoreBackupBytes", replace + ("password" to "wrong")) })
      // With reuseAddresses every copy has the same address: the VSS state tells the previous
      // wallet ("known-old") from the restored one ("known-new").
      // A restored wallet that does not open: the previous one and its state come back.
      store.execute("restoreBackupBytes", replace)
      val walletDir = File(byteRestore["dataDir"] as String, fingerprint)
      fun corruptWallet() = walletDir.walkTopDown()
        .filter { it.isFile && it.name != "rgb-sdk-profile.json" }.forEach { it.writeText("not a database") }
      corruptWallet()
      assertEquals("RESTORE_ROLLED_BACK", bridgeCode { store.execute("openWallet", replaced) })
      active = store.execute("openWallet", replaced) as String
      assertEquals(address, call("getAddress"))
      assertEquals("known-old", vssState())
      call("closeWallet"); active = null

      val storage = walletDir.parentFile!!
      val previous = File(storage, ".restore-previous")
      // Opens the wallet, checks that it is the previous one, and closes it.
      fun checkPrevious() {
        active = store.execute("openWallet", replaced) as String
        assertEquals(address, call("getAddress"))
        assertEquals("known-old", vssState())
        assertFalse(previous.exists())
        call("closeWallet"); active = null
      }

      // The profile cannot be written: the restore itself puts the previous wallet back.
      val blockedWrite = File(storage, "rgb-sdk-profile.json.tmp")
      assertTrue(blockedWrite.mkdir())
      assertThrows(java.io.IOException::class.java) { store.execute("restoreBackupBytes", replace) }
      assertFalse(previous.exists())
      assertEquals("known-old", File(walletDir, "rgb-sdk-vss.json").readText())
      assertTrue(blockedWrite.delete())
      checkPrevious()

      // Killed after the profile was written, before the restored wallet was installed.
      store.execute("restoreBackupBytes", replace)
      assertTrue(walletDir.deleteRecursively())
      checkPrevious()

      // A directory that cannot be deleted stands in for a kill while deleting:
      // the wallet must already be out of place, not half deleted in it.
      val discarded = File(storage, ".restore-discarded")
      fun blockDeleting() {
        val blocked = File(walletDir, "blocked")
        assertTrue(blocked.mkdir() && File(blocked, "file").createNewFile() && blocked.setWritable(false))
      }
      fun unblockDeleting() {
        assertTrue(discarded.exists())
        discarded.walkTopDown().filter { it.name == "blocked" }.forEach { it.setWritable(true) }
      }
      store.execute("restoreBackupBytes", replace)
      corruptWallet()
      blockDeleting()
      assertEquals("RESTORE_ROLLED_BACK", bridgeCode { store.execute("openWallet", replaced) })
      checkPrevious()
      unblockDeleting()
      checkPrevious()
      assertFalse(discarded.exists())

      // The same for the previous wallet, once the restored one opens.
      fun keptWallets() = storage.listFiles().orEmpty().filter { it.name.startsWith("$fingerprint.vss-replaced-") }
      blockDeleting()
      store.execute("restoreBackupBytes", replace)
      active = store.execute("openWallet", replaced) as String
      assertFalse(previous.exists())
      assertEquals(address, call("getAddress"))
      assertEquals("known-new", vssState())
      call("closeWallet"); active = null
      unblockDeleting()
      active = store.execute("openWallet", replaced) as String
      assertFalse(discarded.exists())
      assertEquals(address, call("getAddress"))
      call("closeWallet"); active = null
      assertTrue(keptWallets().isEmpty())

      // With keepReplaced, the replaced wallet is kept next to the restored one.
      store.execute("restoreBackupBytes", replace + ("keepReplaced" to true))
      active = store.execute("openWallet", replaced) as String
      assertEquals(address, call("getAddress"))
      call("closeWallet"); active = null
      assertFalse(previous.exists())
      assertFalse(discarded.exists())
      assertEquals(1, keptWallets().size)
      val kept = keptWallets()[0]
      assertEquals("known-new", File(kept, "rgb-sdk-vss.json").readText())
      // Killed while keeping it, after its profile copy went: open finishes it.
      store.execute("restoreBackupBytes", replace + ("keepReplaced" to true))
      assertTrue(File(previous, "rgb-sdk-profile.json").delete())
      active = store.execute("openWallet", replaced) as String
      assertFalse(previous.exists())
      assertEquals(address, call("getAddress"))
      call("closeWallet"); active = null
      assertEquals(2, keptWallets().size)

      // A kept wallet does not make a directory non-empty for a restore.
      val keptOnly = root.resolve("kept-only")
      assertTrue(keptOnly.mkdirs())
      kept.copyRecursively(File(keptOnly, kept.name))
      store.execute("restoreBackupBytes", replace + mapOf("dataDir" to keptOnly.path, "replaceFingerprint" to null, "vssState" to null))
      active = store.execute("openWallet", params + ("dataDir" to keptOnly.path)) as String
      assertEquals(address, call("getAddress"))
      call("closeWallet"); active = null
      assertTrue(File(keptOnly, kept.name).exists())
      val local = root.resolve("state-restored").path
      store.execute("restoreBackupBytes", replace + mapOf("dataDir" to local, "replaceFingerprint" to null, "vssState" to null))
      active = store.execute("openWallet", params + ("dataDir" to local)) as String
      assertEquals(address, call("getAddress"))
      assertEquals(null, vssState())
    } finally {
      if (active != null) call("closeWallet")
      root.deleteRecursively()
    }
  }

  @Test
  fun watch_only_open_from_public_keys() {
    val root = File(context.cacheDir, "rgb-lib-watch-only-${System.nanoTime()}")
    val full = mapOf<String, Any?>(
      "dataDir" to root.resolve("full").path, "network" to "regtest",
      "witnessVersion" to "taproot", "maxAllocationsPerUtxo" to 5.0, "reuseAddresses" to true, "reuseColoredAddresses" to false, "supportedSchemas" to listOf("Nia", "Uda", "Cfa", "Ifa", "Bfa"), "allowRecklessSchemas" to false,
      "mnemonic" to "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
    )
    fun open(values: Map<String, Any?>) = store.execute("openWallet", values) as String
    fun close(handle: String) = store.execute("closeWallet", mapOf("handle" to handle))
    try {
      var handle = open(full)
      val identity = store.execute("getWalletIdentity", mapOf("handle" to handle))
      val address = store.execute("getAddress", mapOf("handle" to handle))
      close(handle)
      val profile = org.json.JSONObject(root.resolve("full").resolve("rgb-sdk-profile.json").readText())
      val keys = mapOf(
        "accountXpubVanilla" to profile.getString("accountXpubVanilla"),
        "accountXpubColored" to profile.getString("accountXpubColored"),
        "masterFingerprint" to profile.getString("masterFingerprint")
      )
      val watch = full + keys + mapOf("mnemonic" to null, "dataDir" to root.resolve("watch").path)
      handle = open(watch)
      assertEquals(identity, store.execute("getWalletIdentity", mapOf("handle" to handle)))
      assertEquals(address, store.execute("getAddress", mapOf("handle" to handle)))
      close(handle)
      // The same keys reopen the full wallet's storage, with or without the mnemonic.
      close(open(watch + ("dataDir" to full["dataDir"])))
      close(open(full + keys))
      assertEquals("INVALID_CONFIG", bridgeCode { open(full + keys + ("accountXpubColored" to keys["accountXpubVanilla"])) })
      assertEquals("INVALID_CONFIG", bridgeCode { open(watch + ("accountXpubVanilla" to null)) })
    } finally {
      root.deleteRecursively()
    }
  }

  @Test
  fun rejected_keys_leave_the_directory_reusable() {
    val root = File(context.cacheDir, "rgb-lib-rejected-keys-${System.nanoTime()}")
    val params = mapOf<String, Any?>(
      "dataDir" to root.path, "network" to "regtest",
      "witnessVersion" to "taproot", "maxAllocationsPerUtxo" to 5.0, "reuseAddresses" to false, "reuseColoredAddresses" to false, "supportedSchemas" to listOf("Nia", "Uda", "Cfa", "Ifa", "Bfa"), "allowRecklessSchemas" to false
    )
    try {
      // rgb-lib rejects these keys after the bridge has written the profile.
      val error = runCatching {
        store.execute("openWallet", params + mapOf(
          "accountXpubVanilla" to "tpubNotAValidKey", "accountXpubColored" to "tpubNotAValidKey",
          "masterFingerprint" to "abcdef12"
        ))
      }.exceptionOrNull()
      assertTrue("invalid public keys opened a wallet", error != null)
      assertTrue("rejected keys left a wallet profile", !root.resolve("rgb-sdk-profile.json").exists())
      val handle = store.execute("openWallet", params + ("mnemonic" to
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about")) as String
      store.execute("closeWallet", mapOf("handle" to handle))
    } finally {
      root.deleteRecursively()
    }
  }
}
