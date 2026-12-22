import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { findWalletSettingMismatch, SDKError } from '@utexo/rgb-sdk-core';
import { WalletBackendError } from '../lib/module/wallet/wallet-errors.js';
import { RgbLibRn } from '../lib/module/wallet/rgb-lib/rgb-lib-rn.js';
import {
  restoreBackupFromFile,
  restoreBackupFromFileWith,
  restoreFromBackup,
  restoreFromBackupWith,
} from '../lib/module/wallet/rgb-lib/restore.js';
import {
  RGB_LIB_VERSION,
  RGB_LIB_REVISION,
  RGB_LIB_ANDROID_VERSION,
  RGB_LIB_ANDROID_REVISION,
  RGB_LIB_BRIDGE_VERSION,
  resolveRgbLibConfig,
  configEquals,
  DEFAULT_EVM_MINT_LOCK_BLOCKS,
} from '../lib/module/wallet/rgb-lib/config.js';
import * as amounts from '../lib/module/wallet/rgb-lib/amounts.js';
import * as map from '../lib/module/wallet/rgb-lib/mappers.js';
import { decodeNativeBase64 } from '../lib/module/wallet/rgb-lib/base64.js';
import { toBackendError } from '../lib/module/wallet/rgb-lib/errors.js';
import { assertRuntime } from '../lib/module/wallet/rgb-lib/native.js';
import {
  checkProxyUrlWith,
  fillSpvProofsWith,
  inspectConsignmentWith,
  validateConsignmentWith,
} from '../lib/module/wallet/rgb-lib/consignment.js';
import {
  DEFAULT_INDEXER_URLS,
  DEFAULT_TRANSPORT_ENDPOINTS,
  getNetworkDefaults,
} from '../lib/module/wallet/network-endpoints.js';
import { HDKey } from '@scure/bip32';

const params = { network: 'regtest', storageDirPath: '/wallets/rgb-lib/test' };
const config = {
  indexerUrl: 'http://localhost:3000',
  proxyEndpoint: 'http://localhost:3001/json-rpc',
};
const runtime = {
  version: RGB_LIB_VERSION,
  sourceRevision: RGB_LIB_REVISION,
  bridgeVersion: RGB_LIB_BRIDGE_VERSION,
  burn: true,
  consignment: true,
  bfa: true,
};
const code = (expected) => (error) => {
  assert.equal(error.code, expected);
  return true;
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
/** rgb-lib's `AssetSchema` names, and those it allows on mainnet (`allowed_on_mainnet`). */
const ALL_SCHEMAS = ['Nia', 'Uda', 'Cfa', 'Ifa', 'Bfa'];
const MAINNET_SCHEMAS = ['Nia', 'Uda', 'Cfa'];
/**
 * rgb-lib's wallet creation check: an empty schema list is refused, and so is
 * a mainnet wallet supporting a schema not allowed there, unless
 * `allowRecklessSchemas`. Without the arguments it checks what the bridge
 * used to hardcode (every schema, flag off).
 */
function rgbLibOpenCheck(network, schemas = ALL_SCHEMAS, reckless = false) {
  if (schemas.length === 0)
    throw Object.assign(new Error('No supported schemas'), {
      code: 'RGB_LIB_NoSupportedSchemas',
    });
  const refused = schemas.find((s) => !MAINNET_SCHEMAS.includes(s));
  if (network === 'mainnet' && refused && !reckless)
    throw Object.assign(new Error(`Cannot use ${refused} schema on mainnet`), {
      code: 'RGB_LIB_CannotUseSchemaOnMainnet',
    });
}
const SEND_TXID = 'e'.repeat(64);
const BURN_TXID = 'd'.repeat(64);
function fixture(overrides = {}) {
  const calls = [];
  const native = {
    async getRuntimeInfo() {
      calls.push('runtime');
      return runtime;
    },
    async openWallet(...args) {
      calls.push(['open', ...args]);
      rgbLibOpenCheck(args[1], args[9], args[10]);
      return 'handle-1';
    },
    async closeWallet(h) {
      calls.push(['close', h]);
    },
    async getWalletIdentity() {
      return {
        id: 'identity',
        network: 'regtest',
        masterFingerprint: 'abc12345',
        reuseAddresses: false,
        reuseColoredAddresses: false,
      };
    },
    async goOnline(...args) {
      calls.push(['online', ...args]);
    },
    async getAddress() {
      calls.push('address');
      return 'address';
    },
    async listAssets() {
      return [];
    },
    async sendBtc(...args) {
      calls.push(['btc', ...args]);
      return 'txid';
    },
    async createUtxos() {
      return 3;
    },
    // A send first reads the invoice (offline): network, endpoints, asset.
    async decodeInvoice() {
      return {
        ...nativeInvoice('regtest'),
        assetId: 'rgb:asset',
        assetSchema: 'Nia',
        transportEndpoints: ['rpc://proxy'],
      };
    },
    async send(...args) {
      calls.push(['send', ...args]);
      return {
        txid: SEND_TXID,
        batchTransferIdx: 17,
        entropy: '18446744073709551615',
      };
    },
    async refresh() {
      return [
        {
          batchTransferIdx: 17,
          updatedStatus: 'WaitingSafeHeight',
          failure: null,
        },
      ];
    },
    async issueAssetNia(...args) {
      calls.push(['issueNia', ...args]);
      throw new Error('unexpected issuance');
    },
    async issueAssetIfa(...args) {
      calls.push(['issueIfa', ...args]);
      throw new Error('unexpected issuance');
    },
    async burn(...args) {
      calls.push(['burn', ...args]);
      return { txid: BURN_TXID, batchTransferIdx: 21, entropy: '3' };
    },
    async getConsignment(...args) {
      calls.push(['consignment', ...args]);
      return 'consignment-bytes';
    },
    async getConsignmentPath(...args) {
      calls.push(['consignmentPath', ...args]);
      return '/wallets/consignment.rgb';
    },
    async backup(...args) {
      calls.push(['backup', ...args]);
    },
    async exportBackup(...args) {
      calls.push(['exportBackup', ...args]);
      return 'AAEC/w==';
    },
    async backupInfo() {
      return { required: false, vssState: null };
    },
    async restoreBackup(...args) {
      calls.push(['restore', ...args]);
    },
    ...overrides,
  };
  const keys = {
    async getMnemonic() {
      calls.push('keys');
      return 'test mnemonic';
    },
  };
  const wallet = new RgbLibRn(params, keys, () => native);
  return { wallet, native, calls, keys };
}

function publicWalletFixture(overrides = {}, walletParams = params) {
  const f = fixture(overrides);
  // The engine itself is the public API; only the native transport is faked.
  const wallet = new RgbLibRn(walletParams, f.keys, () => f.native);
  return { ...f, wallet };
}

test('native failures preserve the SDK error contract, protocol, operation and cause', async () => {
  const cause = Object.assign(new Error('Invalid invoice'), {
    code: 'RGB_LIB_InvalidInvoice',
  });
  const { wallet } = publicWalletFixture({
    async getAddress() {
      throw cause;
    },
  });
  await wallet.init();
  await assert.rejects(wallet.getAddress(), (error) => {
    assert.ok(error instanceof SDKError);
    assert.ok(error instanceof WalletBackendError);
    assert.equal(error.code, 'INVALID_PARAMS');
    assert.equal(error.protocol, 'RGB_L1');
    assert.equal(error.operation, 'getAddress');
    assert.equal(error.cause, cause);
    return true;
  });
  await wallet.dispose();
});

test('native pins agree with the UniFFI artifact manifest', () => {
  const manifest = JSON.parse(
    fs.readFileSync(
      new URL('../src/bindings/rgb-lib/manifest.json', import.meta.url)
    )
  );
  assert.equal(manifest.version, RGB_LIB_VERSION);
  assert.equal(manifest.sourceRevision, RGB_LIB_REVISION);
  assert.equal(manifest.bridgeVersion, RGB_LIB_BRIDGE_VERSION);
  assert.equal(manifest.android.version, RGB_LIB_ANDROID_VERSION);
  assert.equal(manifest.android.sourceRevision, RGB_LIB_ANDROID_REVISION);
  // The Kotlin sources import the package of the pinned Android binding.
  for (const file of ['RgbLibSessionStore.kt', 'RgbLibDtos.kt']) {
    const text = fs.readFileSync(
      new URL(
        `../android/src/main/java/com/utexo/rgblibrn/${file}`,
        import.meta.url
      ),
      'utf8'
    );
    assert.ok(text.includes(`import ${manifest.android.kotlinPackage}.*`));
  }
});
test('each platform accepts only its own rgb-lib pin', () => {
  const android = {
    ...runtime,
    version: RGB_LIB_ANDROID_VERSION,
    sourceRevision: RGB_LIB_ANDROID_REVISION,
  };
  assert.doesNotThrow(() => assertRuntime(android, 'android'));
  assert.doesNotThrow(() => assertRuntime(runtime, 'ios'));
  // The pins may name the same release (0.3.0-beta.9 on both); a runtime of
  // any other version or revision is refused on either platform.
  for (const platform of ['android', 'ios'])
    for (const other of [
      { ...runtime, version: '0.0.0-other' },
      { ...runtime, sourceRevision: '0'.repeat(40) },
    ])
      assert.throws(
        () => assertRuntime(other, platform),
        code('NATIVE_VERSION_MISMATCH')
      );
  if (
    RGB_LIB_ANDROID_VERSION !== runtime.version ||
    RGB_LIB_ANDROID_REVISION !== runtime.sourceRevision
  ) {
    assert.throws(
      () => assertRuntime(runtime, 'android'),
      code('NATIVE_VERSION_MISMATCH')
    );
    assert.throws(
      () => assertRuntime(android, 'ios'),
      code('NATIVE_VERSION_MISMATCH')
    );
  }
});
test('native bridges report the manifest bridge version and read artifact provenance', () => {
  const source = (file) =>
    fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const swift = source('ios/RgbLibSwiftHelper.swift');
  const kotlin = source(
    'android/src/main/java/com/utexo/rgblibrn/RgbLibSessionStore.kt'
  );
  assert.match(
    swift,
    new RegExp(`"bridgeVersion": ${RGB_LIB_BRIDGE_VERSION},`)
  );
  assert.match(
    kotlin,
    new RegExp(`"bridgeVersion" to ${RGB_LIB_BRIDGE_VERSION},`)
  );
  // Version and revision come from the artifact (iOS) or the Gradle pin
  // (Android, through BuildConfig), never from constants in the bridges.
  for (const text of [swift, kotlin]) {
    assert.ok(!text.includes(RGB_LIB_REVISION));
    assert.ok(!text.includes(RGB_LIB_ANDROID_REVISION));
    assert.ok(text.includes('source_commit'));
  }
  const module = source(
    'android/src/main/java/com/utexo/rgblibrn/RgbLibModule.kt'
  );
  assert.ok(module.includes('BuildConfig.RGB_LIB_SOURCE_REVISION'));
  assert.match(
    source('android/build.gradle'),
    /buildConfigField "String", "RGB_LIB_SOURCE_REVISION", "\\"\$\{rgbLibPin\.sourceRevision\}\\""/
  );
});
test('network info omits block height when the UniFFI API does not expose it', async () => {
  const { wallet } = fixture({
    async getNetworkInfo() {
      return { network: 'regtest', blockHeight: null };
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  assert.deepEqual(await wallet.getNetworkInfo(), { network: 'regtest' });
  await wallet.dispose();
});
test('native chain selection preserves public network names across open and reopen', async () => {
  for (const [network, nativeNetwork] of [
    ['utexo', 'signet'],
    ['signet', 'signet'],
    ['signet_custom', 'signet_custom'],
    ['mainnet', 'mainnet'],
    ['testnet', 'testnet'],
    ['testnet4', 'testnet4'],
    ['regtest', 'regtest'],
  ]) {
    const { wallet, calls } = publicWalletFixture(
      {
        async getWalletIdentity() {
          return {
            id: 'identity',
            network: nativeNetwork,
            masterFingerprint: 'abc12345',
            reuseAddresses: false,
            reuseColoredAddresses: false,
          };
        },
        async getNetworkInfo() {
          return { network: nativeNetwork, blockHeight: null };
        },
      },
      { ...params, network }
    );
    await wallet.init();
    await wallet.unlock(config);
    assert.equal(
      calls.find((c) => Array.isArray(c) && c[0] === 'open')[2],
      nativeNetwork
    );
    assert.equal(wallet.getNetwork(), network);
    assert.deepEqual(await wallet.getNetworkInfo(), { network });
    assert.deepEqual(await wallet.getWalletIdentity(), {
      id: 'identity',
      network,
      protocol: 'RGB_L1',
    });
    await wallet.shutdown();
    await wallet.reinit(config);
    assert.deepEqual(
      calls.filter((c) => Array.isArray(c) && c[0] === 'open').map((c) => c[2]),
      [nativeNetwork, nativeNetwork]
    );
    await wallet.dispose();
  }
});
const nativeInvoice = (network) => ({
  recipientId: 'recipient',
  assetId: null,
  assetSchema: null,
  assignment: { type: 'Any', amount: null },
  assignmentName: null,
  network,
  expirationTimestamp: null,
  transportEndpoints: [],
  publicKey: null,
  encryption: 'Optional',
  unknownQueryParams: [],
});
test('invoices: the bridge\'s "utexo" is signet_custom; utexo invoices stay signet', async () => {
  for (const [walletNetwork, bridged, expected] of [
    ['signet_custom', 'utexo', 'signet_custom'],
    ['signet_custom', 'signet', 'signet'],
    ['utexo', 'signet', 'signet'],
    ['utexo', 'utexo', 'signet_custom'],
    ['signet', 'signet', 'signet'],
  ]) {
    const { wallet } = networkFixture(
      walletNetwork,
      {},
      { decodeInvoice: async () => nativeInvoice(bridged) }
    );
    await wallet.init();
    const decoded = await wallet.decodeRGBInvoice({ invoice: 'rgb:x' });
    assert.equal(decoded.network, expected);
    await wallet.dispose();
  }
});
test('signet_custom has no default endpoints and rejects incomplete settings', async () => {
  assert.equal(getNetworkDefaults('signet_custom'), undefined);
  const indexerUrl = 'https://esplora.example.com';
  const proxyEndpoint = 'rpc://proxy.example.com/json-rpc';
  const create = (connection) =>
    networkFixture('signet_custom', connection).wallet;
  assert.throws(() => create({ indexerUrl }), code('INVALID_CONFIG'));
  assert.throws(() => create({ proxyEndpoint }), code('INVALID_CONFIG'));

  const offline = networkFixture('signet_custom');
  await offline.wallet.init();
  await assert.rejects(offline.wallet.getBtcBalance(), code('WALLET_OFFLINE'));
  await assert.rejects(offline.wallet.goOnline(), code('INVALID_CONFIG'));
  await offline.wallet.goOnline({ indexerUrl, proxyEndpoint });
  await offline.wallet.dispose();

  const configured = create({ indexerUrl, proxyEndpoint });
  await configured.init();
  await configured.goOnline();
  await configured.dispose();

  for (const network of ['signetcustom', 'signet-custom', 'SignetCustom'])
    assert.throws(
      () => networkFixture(network),
      code('INVALID_CONFIG'),
      network
    );
});
test('utexo rejects a custom-signet native identity instead of treating it as standard signet', async () => {
  const { wallet, calls } = publicWalletFixture(
    {
      async getWalletIdentity() {
        return {
          id: 'custom-signet',
          network: 'utexo',
          masterFingerprint: 'abc12345',
          reuseAddresses: false,
          reuseColoredAddresses: false,
        };
      },
    },
    { ...params, network: 'utexo' }
  );
  await assert.rejects(wallet.init(), code('WALLET_CONFIG_MISMATCH'));
  assert.equal(
    calls.find((c) => Array.isArray(c) && c[0] === 'open')[2],
    'signet'
  );
  assert.deepEqual(
    calls.filter((c) => Array.isArray(c) && c[0] === 'close'),
    [['close', 'handle-1']]
  );
  await assert.rejects(
    wallet.getWalletIdentity(),
    code('WALLET_NOT_INITIALIZED')
  );
  await wallet.dispose();
});
test('missing native artifacts fail explicitly without loading key material', async () => {
  let reads = 0;
  // No fake transport: the real binding loader finds no native module.
  const w = new RgbLibRn(params, {
    async getMnemonic() {
      reads++;
      return 'unused';
    },
  });
  await assert.rejects(w.init(), code('NATIVE_BACKEND_UNAVAILABLE'));
  assert.equal(reads, 0);
});
test('init joins concurrent requests and validates artifacts before reading keys', async () => {
  const { wallet, calls } = fixture();
  await Promise.all([wallet.init(), wallet.initialize(), wallet.init()]);
  assert.equal(calls.filter((c) => c === 'keys').length, 1);
  assert.equal(
    calls.filter((c) => Array.isArray(c) && c[0] === 'open').length,
    1
  );
  assert.deepEqual(await wallet.getWalletIdentity(), {
    id: 'identity',
    protocol: 'RGB_L1',
    network: 'regtest',
  });
  const mismatch = fixture({
    async getRuntimeInfo() {
      return { ...runtime, bridgeVersion: 99 };
    },
  });
  await assert.rejects(mismatch.wallet.init(), code('NATIVE_VERSION_MISMATCH'));
  assert.deepEqual(mismatch.calls, []);
});
test('online methods reject before unlock; matching config is idempotent and changes require restart', async () => {
  const { wallet, calls } = fixture();
  await assert.rejects(wallet.getAddress(), code('WALLET_NOT_INITIALIZED'));
  await wallet.init();
  await assert.rejects(
    wallet.sendBtc({ address: 'btc', amount: 1 }),
    code('WALLET_OFFLINE')
  );
  await Promise.all([wallet.unlock(config), wallet.unlock({ ...config })]);
  await wallet.unlock(config);
  assert.equal(
    calls.filter((c) => Array.isArray(c) && c[0] === 'online').length,
    1
  );
  await assert.rejects(
    wallet.unlock({ ...config, indexerUrl: 'http://localhost:3002' }),
    code('WALLET_CONFIG_MISMATCH')
  );
});
test('a different config is rejected while the first connection is still pending', async () => {
  const gate = deferred();
  let connections = 0;
  const { wallet } = publicWalletFixture({
    async goOnline() {
      connections++;
      await gate.promise;
    },
  });
  const online = {
    indexer: { type: 'electrum', url: 'tcp://localhost:50001' },
    proxyEndpoint: config.proxyEndpoint,
  };
  await wallet.init();
  const connecting = wallet.unlock(online);
  const joining = wallet.unlock({ ...online });
  let outcome = 'pending';
  wallet.unlock({ ...online, proxyEndpoint: 'http://localhost:3002' }).then(
    () => (outcome = 'resolved'),
    (error) => (outcome = error)
  );
  try {
    // A timer tick drains every microtask while the connection stays gated.
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(connections, 1);
    assert.equal(outcome?.code, 'WALLET_CONFIG_MISMATCH');
    assert.equal(outcome?.operation, 'unlock');
  } finally {
    gate.resolve();
  }
  await Promise.all([connecting, joining]);
  assert.equal(connections, 1);
  assert.equal(await wallet.sendBtc({ address: 'btc', amount: 1 }), 'txid');
  await wallet.dispose();
});
// unlock() is optional on networks with defaults; regtest still needs it.
const utexoFixture = (overrides = {}) =>
  publicWalletFixture(
    {
      async getWalletIdentity() {
        return {
          id: 'identity',
          network: 'signet',
          masterFingerprint: 'abc12345',
          reuseAddresses: false,
          reuseColoredAddresses: false,
        };
      },
      ...overrides,
    },
    { ...params, network: 'utexo' }
  );
const onlineCalls = (calls) =>
  calls.filter((c) => Array.isArray(c) && c[0] === 'online');

test('goOnline is the rgb-lib connect; lazy, explicit goOnline and unlock share one native goOnline', async () => {
  const { wallet, calls } = utexoFixture();
  await wallet.init();
  // Lazy connect, then explicit calls with the same config: one native goOnline.
  assert.equal(await wallet.sendBtc({ address: 'btc', amount: 1 }), 'txid');
  await wallet.goOnline();
  await wallet.unlock();
  assert.equal(await wallet.sendBtc({ address: 'btc', amount: 1 }), 'txid');
  assert.equal(onlineCalls(calls).length, 1);
  // Each public name reports itself.
  await assert.rejects(
    wallet.goOnline({ proxyEndpoint: 'http://localhost:3999' }),
    (error) =>
      error.code === 'WALLET_CONFIG_MISMATCH' && error.operation === 'goOnline'
  );
  await assert.rejects(
    wallet.unlock({ proxyEndpoint: 'http://localhost:3999' }),
    (error) =>
      error.code === 'WALLET_CONFIG_MISMATCH' && error.operation === 'unlock'
  );
  assert.equal(onlineCalls(calls).length, 1);
  await wallet.dispose();
});
test('without unlock, the first online operation connects once with the network defaults', async () => {
  const { wallet, calls } = utexoFixture();
  await wallet.init();
  // Offline operations never connect.
  assert.equal(await wallet.getAddress(), 'address');
  assert.equal(onlineCalls(calls).length, 0);
  // Concurrent first calls share one connection.
  await Promise.all([
    wallet.sendBtc({ address: 'btc', amount: 1 }),
    wallet.sendBtc({ address: 'btc', amount: 2 }),
  ]);
  const online = onlineCalls(calls);
  assert.equal(online.length, 1);
  assert.equal(online[0][3], DEFAULT_INDEXER_URLS.utexo);
  await wallet.sendBtc({ address: 'btc', amount: 3 });
  assert.equal(onlineCalls(calls).length, 1);
  // An explicit unlock() with the defaults is now a no-op; other endpoints need a restart.
  await wallet.unlock({});
  await assert.rejects(wallet.unlock(config), code('WALLET_CONFIG_MISMATCH'));
  await wallet.dispose();
});

// Reads with skipSync: true use the stored state; native rgb-lib needs no
// Online object for them, so they work before unlock, also on regtest.
const btcReads = (calls) => ({
  async getBtcBalance(handle, skipSync) {
    calls.push(['btcBalance', skipSync]);
    const zero = { settled: '0', future: '0', spendable: '0' };
    return { vanilla: zero, colored: zero };
  },
  async listUnspents(handle, skipSync) {
    calls.push(['unspents', skipSync]);
    return [];
  },
  async listTransactions(handle, skipSync) {
    calls.push(['transactions', skipSync]);
    return [];
  },
});

test('BTC reads with skipSync: true work offline; without it they need a connection', async () => {
  const reads = [];
  const { wallet, calls } = fixture(btcReads(reads));
  await wallet.init();
  const zero = { settled: 0, future: 0, spendable: 0 };
  assert.deepEqual(await wallet.getBtcBalance({ skipSync: true }), {
    vanilla: zero,
    colored: zero,
  });
  assert.deepEqual(await wallet.listUnspents({ skipSync: true }), []);
  assert.deepEqual(await wallet.listTransactions({ skipSync: true }), []);
  assert.deepEqual(
    await wallet.listTransactionsByTxid('a'.repeat(64), true),
    []
  );
  assert.deepEqual(reads, [
    ['btcBalance', true],
    ['unspents', true],
    ['transactions', true],
    ['transactions', true],
  ]);
  assert.equal(onlineCalls(calls).length, 0);
  // Without skipSync (or with false) they sync, so regtest needs unlock first.
  for (const read of [
    () => wallet.getBtcBalance(),
    () => wallet.getBtcBalance({ skipSync: false }),
    () => wallet.listUnspents({}),
    () => wallet.listTransactions(null),
    () => wallet.listTransactionsByTxid('a'.repeat(64)),
  ]) {
    await assert.rejects(read(), code('WALLET_OFFLINE'));
  }
  assert.equal(reads.length, 4);
  // A skipSync getter is read once, from the owned snapshot.
  let getterReads = 0;
  const options = {
    get skipSync() {
      getterReads++;
      return getterReads === 1;
    },
  };
  await wallet.getBtcBalance(options);
  assert.equal(getterReads, 1);
  assert.deepEqual(reads.at(-1), ['btcBalance', true]);
  await wallet.dispose();
});

test('skipSync must be a boolean; it is checked before connecting and reaches native as a boolean', async () => {
  const reads = [];
  const native = [];
  const { wallet, calls } = utexoFixture({
    ...btcReads(reads),
    async refresh(handle, skipSync) {
      native.push(['refresh', skipSync]);
      return [];
    },
  });
  await wallet.init();
  for (const bad of ['false', 'true', 0, 1, {}, []]) {
    for (const call of [
      () => wallet.getBtcBalance({ skipSync: bad }),
      () => wallet.listUnspents({ skipSync: bad }),
      () => wallet.listTransactions({ skipSync: bad }),
      () => wallet.listTransactionsByTxid('a'.repeat(64), { skipSync: bad }),
      // The old positional flag; an object there is the options form.
      ...(typeof bad === 'object'
        ? []
        : [() => wallet.listTransactionsByTxid('a'.repeat(64), bad)]),
      () => wallet.refreshTransfers(bad),
      () => wallet.refresh({ skipSync: bad }),
      () => wallet.createUtxos({ num: 1, feeRate: 1, skipSync: bad }),
      () => wallet.sendBtc({ address: 'btc', amount: 1, skipSync: bad }),
    ]) {
      await assert.rejects(call(), (error) => {
        assert.equal(error.code, 'INVALID_PARAMS');
        assert.equal(error.cause?.field, 'skipSync');
        return true;
      });
    }
  }
  // Rejected before any connect or native call.
  assert.equal(onlineCalls(calls).length, 0);
  assert.deepEqual(reads, []);
  assert.deepEqual(native, []);
  // null and omitted mean false (sync), so these connect once and pass false.
  await wallet.getBtcBalance({ skipSync: null });
  await wallet.listTransactionsByTxid('a'.repeat(64), null);
  await wallet.listTransactionsByTxid('a'.repeat(64), { skipSync: true });
  await wallet.refreshTransfers();
  await wallet.refresh({ skipSync: null });
  await wallet.refresh({ skipSync: true });
  assert.deepEqual(reads, [
    ['btcBalance', false],
    ['transactions', false],
    ['transactions', true],
  ]);
  assert.deepEqual(native, [
    ['refresh', false],
    ['refresh', false],
    ['refresh', true],
  ]);
  assert.equal(onlineCalls(calls).length, 1);
  await wallet.dispose();
});

test('BTC reads with skipSync: true do not connect lazily on networks with defaults', async () => {
  const reads = [];
  const { wallet, calls } = utexoFixture(btcReads(reads));
  await wallet.init();
  await wallet.getBtcBalance({ skipSync: true });
  await wallet.listUnspents({ skipSync: true });
  assert.equal(onlineCalls(calls).length, 0);
  await wallet.getBtcBalance();
  assert.equal(onlineCalls(calls).length, 1);
  await wallet.dispose();
});

test('an explicit unlock keeps its endpoints, even while it is still connecting', async () => {
  const gate = deferred();
  const { wallet, calls } = utexoFixture({
    async goOnline(...args) {
      calls.push(['online', ...args]);
      await gate.promise;
    },
  });
  await wallet.init();
  const connecting = wallet.unlock(config);
  const send = wallet.sendBtc({ address: 'btc', amount: 1 });
  gate.resolve();
  await connecting;
  assert.equal(await send, 'txid');
  const online = onlineCalls(calls);
  assert.equal(online.length, 1);
  assert.equal(online[0][3], config.indexerUrl);
  await wallet.dispose();
});

test('a failed lazy connection reaches the caller and the next operation retries', async () => {
  let attempts = 0;
  const { wallet, calls } = utexoFixture({
    async goOnline(...args) {
      calls.push(['online', ...args]);
      if (++attempts === 1) throw new Error('indexer unavailable');
    },
  });
  await wallet.init();
  await assert.rejects(
    wallet.sendBtc({ address: 'btc', amount: 1 }),
    /indexer unavailable/
  );
  assert.equal(await wallet.sendBtc({ address: 'btc', amount: 1 }), 'txid');
  assert.equal(onlineCalls(calls).length, 2);
  await wallet.dispose();
});

test('constructor connection settings: lazy connect on regtest, unlock() and goOnline() defaults, explicit fields override', async () => {
  const withOnline = { ...params, ...config };
  // Lazy: the first online operation connects with the constructor's settings.
  const lazy = publicWalletFixture({}, withOnline);
  withOnline.indexerUrl = 'http://changed-after-construction:1'; // owned copy is used
  await lazy.wallet.init();
  assert.equal(onlineCalls(lazy.calls).length, 0);
  assert.equal(
    await lazy.wallet.sendBtc({ address: 'btc', amount: 1 }),
    'txid'
  );
  const [lazyCall] = onlineCalls(lazy.calls);
  assert.deepEqual(lazyCall.slice(2, 4), ['esplora', config.indexerUrl]);
  await lazy.wallet.dispose();

  // unlock() and goOnline() without params, or with undefined fields, use it too.
  for (const call of [
    (w) => w.unlock(),
    (w) => w.goOnline(),
    (w) => w.unlock({ indexerUrl: undefined }),
  ]) {
    const f = publicWalletFixture({}, { ...params, ...config });
    await f.wallet.init();
    await call(f.wallet);
    assert.deepEqual(onlineCalls(f.calls)[0].slice(2, 4), [
      'esplora',
      config.indexerUrl,
    ]);
    await f.wallet.dispose();
  }

  // An explicit indexer replaces the configured one; the deprecated alias behaves the same.
  const explicit = publicWalletFixture({}, { ...params, ...config });
  await explicit.wallet.init();
  await explicit.wallet.goOnline({ indexerUrl: 'tcp://localhost:50001' });
  assert.deepEqual(onlineCalls(explicit.calls)[0].slice(2, 4), [
    'electrum',
    'tcp://localhost:50001',
  ]);
  await explicit.wallet.dispose();
});

test('invalid constructor connection settings are rejected at construction', () => {
  const keys = { getMnemonic: () => 'test mnemonic' };
  for (const connection of [
    { indexerUrl: 'ftp://localhost:3000' },
    { indexerUrl: 'http://x', indexer: { type: 'esplora', url: 'http://x' } },
    { ...config, proxyEndpoint: 'ftp://localhost:3000' },
    { ...config, evmRpcUrls: { 0: 'http://localhost:8545' } },
  ]) {
    assert.throws(
      () => new RgbLibRn({ ...params, ...connection }, keys, () => ({})),
      code('INVALID_CONFIG'),
      JSON.stringify(connection)
    );
  }
});

test('regtest never connects lazily and online operations before init report WALLET_NOT_INITIALIZED', async () => {
  const { wallet, calls } = fixture();
  await assert.rejects(
    wallet.sendBtc({ address: 'btc', amount: 1 }),
    code('WALLET_NOT_INITIALIZED')
  );
  await wallet.init();
  await assert.rejects(
    wallet.sendBtc({ address: 'btc', amount: 1 }),
    (error) => {
      assert.equal(error.code, 'WALLET_OFFLINE');
      assert.match(error.message, /goOnline\(params\)/);
      return true;
    }
  );
  assert.equal(onlineCalls(calls).length, 0);
  // An init() in progress is awaited before deciding.
  const u = utexoFixture();
  const opening = u.wallet.init();
  assert.equal(await u.wallet.sendBtc({ address: 'btc', amount: 1 }), 'txid');
  await opening;
  await u.wallet.dispose();
});

test('shutdown waits for accepted operations, rejects later work, and supports reopening', async () => {
  const gate = deferred(),
    started = deferred();
  const { wallet, calls } = fixture({
    async getAddress() {
      started.resolve();
      await gate.promise;
      return 'address';
    },
  });
  await wallet.init();
  const read = wallet.getAddress();
  await started.promise;
  const close = wallet.shutdown();
  await assert.rejects(wallet.getAddress(), code('WALLET_STOPPING'));
  assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'close'));
  gate.resolve();
  assert.equal(await read, 'address');
  await close;
  assert.equal(wallet.isDisposed(), false);
  await wallet.reinit(config);
  assert.equal(
    calls.filter((c) => Array.isArray(c) && c[0] === 'open').length,
    2
  );
});

// Same-turn calls: an operation accepted before shutdown()/destroy() must run
// before the close, including its own connect step.
const callIndex = (calls, name) =>
  calls.findIndex((c) => (Array.isArray(c) ? c[0] : c) === name);
test('shutdown in the same turn as an offline read runs the read first', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  const read = wallet.getAddress();
  const close = wallet.shutdown();
  assert.equal(await read, 'address');
  await close;
  assert.ok(callIndex(calls, 'address') !== -1);
  assert.ok(callIndex(calls, 'address') < callIndex(calls, 'close'));
});
test('shutdown in the same turn as unlock connects before closing', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  const unlock = wallet.unlock(config);
  const close = wallet.shutdown();
  await unlock;
  await close;
  assert.ok(callIndex(calls, 'online') !== -1);
  assert.ok(callIndex(calls, 'online') < callIndex(calls, 'close'));
});
test('an accepted send runs before a failing destroy, never after it', async () => {
  const { wallet, calls } = fixture({
    async closeWallet(h) {
      calls.push(['close', h]);
      throw new Error('close failed');
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const send = wallet.sendBtc({ address: 'btc', amount: 1, feeRate: 1 });
  const disposing = wallet.destroy();
  assert.equal(await send, 'txid');
  await assert.rejects(disposing, /close failed/);
  assert.ok(callIndex(calls, 'btc') !== -1);
  assert.ok(callIndex(calls, 'btc') < callIndex(calls, 'close'));
  await assert.rejects(
    wallet.sendBtc({ address: 'btc', amount: 1, feeRate: 1 }),
    code('WALLET_DISPOSED')
  );
});
test('shutdown does not cut off an accepted operation that is still connecting lazily', async () => {
  const gate = deferred();
  const { wallet, calls } = utexoFixture({
    async goOnline(...args) {
      calls.push(['online', ...args]);
      await gate.promise;
    },
  });
  await wallet.init();
  const send = wallet.sendBtc({ address: 'btc', amount: 1 });
  const close = wallet.shutdown();
  await assert.rejects(wallet.getAddress(), code('WALLET_STOPPING'));
  gate.resolve();
  assert.equal(await send, 'txid');
  await close;
  const online = callIndex(calls, 'online');
  const btc = callIndex(calls, 'btc');
  assert.ok(online !== -1 && online < btc);
  assert.ok(btc < callIndex(calls, 'close'));
});
test('dispose during init drains the created handle exactly once and permanently closes the facade', async () => {
  const gate = deferred(),
    started = deferred();
  const { wallet, calls } = fixture({
    async openWallet() {
      started.resolve();
      await gate.promise;
      return 'handle-1';
    },
  });
  const opening = wallet.init();
  await started.promise;
  const disposing = wallet.dispose();
  const duplicate = wallet.destroy();
  await assert.rejects(wallet.init(), code('WALLET_DISPOSED'));
  gate.resolve();
  await Promise.all([opening, disposing, duplicate]);
  assert.equal(
    calls.filter((c) => Array.isArray(c) && c[0] === 'close').length,
    1
  );
  assert.equal(wallet.isDisposed(), true);
  await assert.rejects(wallet.reinit(), code('WALLET_DISPOSED'));
});
test('failed cleanup retains ownership and blocks operations until cleanup succeeds', async () => {
  let attempts = 0;
  const { wallet } = fixture({
    async closeWallet() {
      if (++attempts === 1) throw new Error('close failed');
    },
  });
  await wallet.init();
  await assert.rejects(wallet.shutdown(), /close failed/);
  await assert.rejects(wallet.getAddress(), code('WALLET_STOPPING'));
  await wallet.shutdown();
  await wallet.init();
  await wallet.dispose();
  assert.equal(attempts, 3);
});
test('a close retry that finds the handle already released by native completes cleanup', async () => {
  // Mirrors RgbLibSessionStore.kt: the handle is unregistered even when close fails.
  let attempts = 0;
  const { wallet } = fixture({
    async closeWallet() {
      if (++attempts === 1) throw new Error('close failed');
      throw {
        code: 'WALLET_NOT_INITIALIZED',
        message: 'Unknown or closed wallet',
      };
    },
  });
  await wallet.init();
  await assert.rejects(wallet.dispose(), /close failed/);
  await wallet.dispose();
  assert.equal(wallet.isDisposed(), true);
  assert.equal(attempts, 2);
});
test('failed native calls do not poison the queue or cause transaction retries', async () => {
  let sends = 0;
  const { wallet } = fixture({
    async sendBtc() {
      sends++;
      throw new Error('ambiguous broadcast');
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  await assert.rejects(
    wallet.sendBtc({ address: 'btc', amount: 1 }),
    /ambiguous broadcast/
  );
  assert.equal(await wallet.getAddress(), 'address');
  assert.equal(sends, 1);
});
test('init preserves its validation error when native already released the failed handle', async () => {
  let invalidIdentity = true;
  const { wallet, calls } = fixture({
    async getWalletIdentity() {
      return {
        id: 'identity',
        network: invalidIdentity ? 'signet' : 'regtest',
        reuseAddresses: false,
        reuseColoredAddresses: false,
      };
    },
    async closeWallet() {
      throw {
        code: 'WALLET_NOT_INITIALIZED',
        message: 'Unknown or closed wallet',
      };
    },
  });
  await assert.rejects(wallet.init(), code('WALLET_CONFIG_MISMATCH'));
  invalidIdentity = false;
  await wallet.init();
  assert.equal(
    calls.filter((c) => Array.isArray(c) && c[0] === 'open').length,
    2
  );
  assert.equal(await wallet.getAddress(), 'address');
  await wallet.dispose();
  assert.equal(wallet.isDisposed(), true);
});
test('queued transactions own their input even when the caller mutates the original object', async () => {
  const gate = deferred(),
    started = deferred();
  const { wallet, calls } = fixture({
    async getAddress() {
      started.resolve();
      await gate.promise;
      return 'address';
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const read = wallet.getAddress();
  await started.promise;
  const request = {
    invoice: 'original',
    amount: 7,
    witnessData: { amountSat: 1000 },
  };
  const send = wallet.onchainSend(request);
  request.amount = 99;
  request.invoice = 'changed';
  request.witnessData.amountSat = 99999;
  gate.resolve();
  await Promise.all([read, send]);
  const sent = calls.find((c) => Array.isArray(c) && c[0] === 'send');
  assert.equal(sent[2], 'original');
  assert.equal(sent[4], '7');
  assert.equal(sent[5], '1000');
});
test('a witness blinding is u64: bigint and decimal strings pass exactly, null is none', async () => {
  const batches = [];
  const { wallet, calls } = fixture({
    async sendBatch(...args) {
      batches.push(args[5]);
      return { txid: 'f'.repeat(64), batchTransferIdx: 1, entropy: '1' };
    },
    async getAssetMetadata() {
      return { assetSchema: 'Nia' };
    },
    async decodeInvoice(handle, invoice) {
      return {
        ...nativeInvoice('regtest'),
        transportEndpoints: ['rpc://proxy'],
        assetId: 'rgb:x',
        recipientId: invoice,
      };
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const max = 18446744073709551615n;
  const sends = () =>
    calls.filter((c) => Array.isArray(c) && c[0] === 'send').map((c) => c[6]);
  for (const blinding of [max, '9007199254740993', 7, null])
    await wallet.onchainSend({
      invoice: 'rgb:a',
      amount: 1,
      witnessData: { amountSat: 1000, blinding },
    });
  assert.deepEqual(sends(), [
    '18446744073709551615',
    '9007199254740993',
    '7',
    null,
  ]);
  await wallet.onchainSendBatch({
    recipients: [
      {
        invoice: 'rgb:a',
        amount: 1,
        witnessData: { amountSat: 1000, blinding: max },
      },
      {
        invoice: 'rgb:b',
        amount: 1,
        witnessData: { amountSat: 1000, blinding: '9007199254740993' },
      },
      {
        invoice: 'rgb:c',
        amount: 1,
        witnessData: { amountSat: 1000, blinding: null },
      },
    ],
  });
  assert.deepEqual(batches, [['18446744073709551615', '9007199254740993', '']]);
  for (const blinding of [max + 1n, '1e3', 1.5, -1])
    await assert.rejects(
      wallet.onchainSend({
        invoice: 'rgb:a',
        amount: 1,
        witnessData: { amountSat: 1000, blinding },
      }),
      code('INVALID_AMOUNT')
    );
});
test('identity validation cleans up a handle and allows init to be retried', async () => {
  let reads = 0;
  const { wallet, calls } = fixture({
    async getWalletIdentity() {
      return {
        id: 'id',
        network: ++reads === 1 ? 'mainnet' : 'regtest',
        reuseAddresses: false,
        reuseColoredAddresses: false,
      };
    },
  });
  await assert.rejects(wallet.init(), code('WALLET_CONFIG_MISMATCH'));
  assert.equal(
    calls.filter((c) => Array.isArray(c) && c[0] === 'close').length,
    1
  );
  await wallet.init();
});
test('native operation results and full invoice reach the public API unchanged', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  await wallet.unlock(config);
  assert.equal(await wallet.createUtxos({ num: 5 }), 3);
  const invoice = 'rgb:full-invoice?pk=preserved&enc=required&expiry=123';
  const result = await wallet.onchainSend({ invoice, amount: 7, feeRate: 2 });
  assert.deepEqual(result, {
    txid: SEND_TXID,
    batchTransferIdx: 17,
    entropy: 18446744073709551615n,
  });
  const sent = calls.find((c) => Array.isArray(c) && c[0] === 'send');
  assert.equal(sent[2], invoice);
  assert.equal(sent[4], '7');
  assert.equal(sent.at(-1), 'rpc://localhost:3001/json-rpc');
  assert.equal(
    (await wallet.refreshTransfers()).transfers[17].updatedStatus,
    'WaitingSafeHeight'
  );
});
test('native rejections reach callers only as SDK errors and map to WebRGB codes', async () => {
  const reject = (nativeCode, message) => async () => {
    throw Object.assign(new Error(message), { code: nativeCode });
  };
  const { wallet } = fixture({
    getAssetBalance: reject('RGB_LIB_AssetNotFound', 'Asset not found'),
    decodeInvoice: reject('RGB_LIB_InvalidInvoice', 'Invalid invoice'),
    listTransfers: reject('WALLET_PROFILE_MISMATCH', 'Profile mismatch'),
    listAssets: reject('NATIVE_BRIDGE_ERROR', 'RGB Lib native bridge failed'),
    sendBtc: reject('RGB_LIB_InsufficientBitcoins', 'Not enough sats'),
  });
  await wallet.init();
  await wallet.unlock(config);
  const sdk = (expected, operation) => (error) => {
    assert.equal(error.name, 'WalletBackendError');
    assert.equal(error.code, expected);
    assert.equal(error.operation, operation);
    return true;
  };
  await assert.rejects(
    wallet.getAssetBalance('rgb:unknown'),
    sdk('ASSET_NOT_FOUND', 'getAssetBalance')
  );
  await assert.rejects(
    wallet.decodeRGBInvoice({ invoice: 'rgb:malformed' }),
    sdk('INVALID_PARAMS', 'decodeRGBInvoice')
  );
  await assert.rejects(
    wallet.listTransfers(),
    sdk('WALLET_PROFILE_MISMATCH', 'listTransfers')
  );
  await assert.rejects(wallet.listAssets(), sdk('NATIVE_ERROR', 'listAssets'));
  await assert.rejects(
    wallet.sendBtc({ address: 'btc', amount: 1 }),
    sdk('INSUFFICIENT_FUNDS', 'sendBtc')
  );
  await wallet.dispose();
});
// Every public rejection is a WalletBackendError with the public operation name.
const publicError = (expected, operation) => (error) => {
  assert.ok(error instanceof WalletBackendError, String(error));
  assert.equal(error.code, expected);
  assert.equal(error.operation, operation);
  assert.equal(error.protocol, 'RGB_L1');
  return true;
};
test('JS validation failures are normalized before any native call', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  await wallet.unlock(config);
  await assert.rejects(
    wallet.getConsignment('rgb:asset', 'not-a-txid'),
    publicError('INVALID_PARAMS', 'getConsignment')
  );
  await assert.rejects(
    wallet.getConsignmentPath('not-an-asset', 'a'.repeat(64)),
    publicError('INVALID_PARAMS', 'getConsignmentPath')
  );
  await assert.rejects(
    wallet.burn({
      assetId: 'rgb:asset',
      amount: '-1',
      feeRate: 1,
      minConfirmations: 1,
    }),
    (error) => {
      // Core's InvalidAmountError keeps its own code.
      publicError('INVALID_AMOUNT', 'burn')(error);
      assert.equal(error.cause.field, 'amount');
      return true;
    }
  );
  await assert.rejects(
    wallet.blindReceive({ assignmentKind: 'NonFungible', amount: 5 }),
    publicError('INVALID_PARAMS', 'blindReceive')
  );
  await assert.rejects(
    wallet.listAssets({ filterAssetSchemas: ['Nope'] }),
    publicError('INVALID_PARAMS', 'listAssets')
  );
  for (const name of ['consignment', 'consignmentPath', 'burn']) {
    assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === name), name);
  }
  await wallet.dispose();
});
test('native failures report the public operation, not the bridge method', async () => {
  const reject = (nativeCode) => async () => {
    throw Object.assign(new Error('native failed'), { code: nativeCode });
  };
  const { wallet } = fixture({
    decodeInvoice: reject('RGB_LIB_InvalidInvoice'),
    send: reject('RGB_LIB_InsufficientBitcoins'),
    receive: reject('RGB_LIB_InvalidAmount'),
    sync: reject('NATIVE_BRIDGE_ERROR'),
  });
  await wallet.init();
  await wallet.unlock(config);
  await assert.rejects(
    wallet.decodeRGBInvoice({ invoice: 'rgb:x' }),
    publicError('INVALID_PARAMS', 'decodeRGBInvoice')
  );
  // The send reads the invoice first: an invalid one never reaches send.
  await assert.rejects(
    wallet.onchainSend({ invoice: 'rgb:x' }),
    publicError('INVALID_PARAMS', 'onchainSend')
  );
  const funds = fixture({ send: reject('RGB_LIB_InsufficientBitcoins') });
  await funds.wallet.init();
  await funds.wallet.unlock(config);
  await assert.rejects(
    funds.wallet.onchainSend({ invoice: 'rgb:x', amount: 1 }),
    publicError('INSUFFICIENT_FUNDS', 'onchainSend')
  );
  await funds.wallet.dispose();
  await assert.rejects(
    wallet.witnessReceive({}),
    publicError('INVALID_PARAMS', 'witnessReceive')
  );
  await assert.rejects(
    wallet.onchainReceive({}),
    publicError('INVALID_PARAMS', 'onchainReceive')
  );
  await assert.rejects(
    wallet.syncWallet(),
    publicError('NATIVE_ERROR', 'syncWallet')
  );
  await wallet.dispose();
});
test('lifecycle rejections carry the public operation', async () => {
  const { wallet } = fixture({
    async closeWallet() {
      throw new Error('close failed');
    },
  });
  await wallet.init();
  await assert.rejects(
    wallet.shutdown(),
    publicError('NATIVE_ERROR', 'shutdown')
  );
  await assert.rejects(
    wallet.getAddress(),
    publicError('WALLET_STOPPING', 'getAddress')
  );
  await assert.rejects(
    wallet.destroy(),
    publicError('NATIVE_ERROR', 'destroy')
  );
  await assert.rejects(
    wallet.unlock(config),
    publicError('WALLET_DISPOSED', 'unlock')
  );
});
test('a structurally valid error from another SDK copy keeps its code', async () => {
  // Same shape as WalletBackendError, but not this copy's class.
  const foreign = Object.assign(new Error('watch-only'), {
    code: 'UNSUPPORTED_CAPABILITY',
    operation: 'getAddress',
    protocol: 'RGB_L1',
  });
  const { wallet } = fixture({
    async getAddress() {
      throw foreign;
    },
  });
  await wallet.init();
  // Passed through as is: right code, operation and protocol, same object.
  await assert.rejects(wallet.getAddress(), (error) => {
    assert.equal(error, foreign);
    assert.equal(error.code, 'UNSUPPORTED_CAPABILITY');
    return true;
  });
  await wallet.dispose();
});
test('a non-Error native rejection is kept as the cause', async () => {
  const rejection = { code: 'RGB_LIB_InvalidAddress', message: 'bad address' };
  const { wallet } = fixture({
    async getAddress() {
      throw rejection;
    },
  });
  await wallet.init();
  await assert.rejects(wallet.getAddress(), (error) => {
    publicError('INVALID_PARAMS', 'getAddress')(error);
    assert.equal(error.message, 'bad address');
    assert.ok(error.cause instanceof Error);
    assert.equal(error.cause.rejection, rejection);
    return true;
  });
  await wallet.dispose();
});
test('init and restore translate native rejections; key reader failures become KEYS_UNAVAILABLE', async () => {
  const opening = fixture({
    async openWallet() {
      throw Object.assign(new Error('Storage busy'), {
        code: 'WALLET_STORAGE_IN_USE',
      });
    },
  });
  await assert.rejects(opening.wallet.init(), code('WALLET_STORAGE_IN_USE'));
  const keyError = new Error('keychain locked');
  const locked = fixture();
  locked.keys.getMnemonic = async () => {
    throw keyError;
  };
  await assert.rejects(locked.wallet.init(), (error) => {
    assert.ok(error instanceof WalletBackendError);
    assert.equal(error.code, 'KEYS_UNAVAILABLE');
    assert.equal(error.protocol, 'RGB_L1');
    assert.equal(error.cause, keyError);
    return true;
  });
  await assert.rejects(
    restoreFromBackupWith(
      {
        backupFilePath: '/backups/a.rgb',
        password: 'pw',
        dataDir: '/wallets/restored',
      },
      () => ({
        getRuntimeInfo: async () => runtime,
        restoreBackup: async () => {
          throw Object.assign(new Error('Wrong password'), {
            code: 'RGB_LIB_WrongPassword',
          });
        },
      })
    ),
    (error) =>
      error.name === 'WalletBackendError' && error.code === 'NATIVE_ERROR'
  );
});
test('refresh failures use the cross-platform RGB_LIB_<Variant> name', async () => {
  let failure = {
    name: 'RGB_LIB_InsufficientAssignments',
    message: 'Insufficient assignments',
  };
  const { wallet } = fixture({
    async refresh() {
      return [
        { batchTransferIdx: 4, updatedStatus: 'Failed', failure },
        { batchTransferIdx: 5, updatedStatus: null, failure: null },
      ];
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const { transfers } = await wallet.refreshTransfers();
  // refresh() is the contract name; it returns the same mapped result.
  assert.deepEqual(await wallet.refresh(), { transfers });
  assert.deepEqual(transfers[4].failure, {
    name: 'RGB_LIB_InsufficientAssignments',
    message: 'Insufficient assignments',
  });
  assert.equal(transfers[5].failure, undefined);
  // The pre-fix iOS shape lost the variant; it must not reach callers.
  for (const name of ['RgbLibError', 'RGB_LIB_', 'InsufficientAssignments']) {
    failure = { name, message: 'x' };
    await assert.rejects(
      wallet.refreshTransfers(),
      code('INVALID_NATIVE_RESPONSE')
    );
  }
});
test('receive converts durationSeconds to absolute Unix seconds and uses the proxy endpoint', async () => {
  const received = [];
  const { wallet } = fixture({
    async receive(...args) {
      received.push(args);
      return {
        invoice: 'rgb:invoice',
        recipientId: 'recipient',
        expirationTimestamp: args[4],
        batchTransferIdx: 9,
        publicKey: 'pk',
      };
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const realNow = Date.now;
  Date.now = () => 1_700_000_000_999;
  try {
    const blind = await wallet.blindReceive({
      assetId: 'rgb:asset',
      amount: 9,
      durationSeconds: 60,
      minConfirmations: 2,
    });
    await wallet.witnessReceive({});
    await wallet.onchainReceive({ durationSeconds: 1 });
    await wallet.onchainReceive({ witness: false });
    assert.deepEqual(blind, {
      invoice: 'rgb:invoice',
      recipientId: 'recipient',
      expirationTimestamp: 1_700_000_060,
      batchTransferIdx: 9,
      publicKey: 'pk',
    });
  } finally {
    Date.now = realNow;
  }
  const endpoints = [config.proxyEndpoint.replace('http:', 'rpc:')];
  // receiveAmountPolicy, encryption, quota, address: rgb-lib's pre-beta.8 behaviour.
  const defaults = ['Whatever', null, null, null];
  assert.deepEqual(received, [
    [
      'handle-1',
      false,
      'rgb:asset',
      '9',
      '1700000060',
      endpoints,
      2,
      'Fungible',
      ...defaults,
    ],
    [
      'handle-1',
      true,
      null,
      null,
      '1700086400',
      endpoints,
      0,
      'Any',
      ...defaults,
    ],
    [
      'handle-1',
      true,
      null,
      null,
      '1700000001',
      endpoints,
      0,
      'Any',
      ...defaults,
    ],
    [
      'handle-1',
      false,
      null,
      null,
      '1700086400',
      endpoints,
      0,
      'Any',
      ...defaults,
    ],
  ]);
  for (const durationSeconds of [0, 1.5, -1, 2 ** 32]) {
    await assert.rejects(wallet.witnessReceive({ durationSeconds }));
  }
  assert.equal(received.length, 4);
});
test('receive passes the beta.8 options and returns a witness receive address', async () => {
  const received = [];
  const { wallet } = fixture({
    async receive(...args) {
      received.push(args);
      return {
        invoice: 'rgb:invoice',
        recipientId: 'recipient',
        expirationTimestamp: '1700000000',
        batchTransferIdx: 1,
        publicKey: 'pk',
        address: args[1] ? 'bcrt1qaddress' : null,
      };
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const witness = await wallet.witnessReceive({
    amount: 5,
    receiveAmountPolicy: 'AtLeast',
    encryption: 'Optional',
    quota: 3,
    address: 'bcrt1qaddress',
  });
  assert.equal(witness.address, 'bcrt1qaddress');
  const blind = await wallet.blindReceive({ quota: 2 });
  assert.equal('address' in blind, false);
  assert.deepEqual(
    received.map((args) => args.slice(8)),
    [
      ['AtLeast', 'Optional', 3, 'bcrt1qaddress'],
      ['Whatever', null, 2, null],
    ]
  );
  for (const bad of [
    { receiveAmountPolicy: 'Exact' },
    { receiveAmountPolicy: 'Most', amount: 1 },
    { encryption: 'Maybe' },
    { quota: 0 },
    { quota: 1.5 },
    { address: '' },
  ])
    await assert.rejects(wallet.witnessReceive(bad));
  await assert.rejects(wallet.blindReceive({ address: 'bcrt1qaddress' }));
  assert.equal(received.length, 2);
});
test('exportContract and importContract move bytes through base64', async () => {
  const imported = [];
  const { wallet } = fixture({
    async exportContract(handle, assetId) {
      assert.equal(assetId, 'rgb:asset');
      return { contract: 'AQID', media: ['BAU='] };
    },
    async importContract(...args) {
      imported.push(args);
    },
  });
  await wallet.init();
  assert.deepEqual(await wallet.exportContract('rgb:asset'), {
    contract: new Uint8Array([1, 2, 3]),
    media: [new Uint8Array([4, 5])],
  });
  await wallet.importContract(new Uint8Array([1, 2, 3]), {
    media: [new Uint8Array([4, 5])],
  });
  await wallet.importContract('AQID');
  assert.deepEqual(imported, [
    ['handle-1', 'AQID', ['BAU=']],
    ['handle-1', 'AQID', []],
  ]);
  for (const [contract, options] of [
    [new Uint8Array(), undefined],
    ['not base64!', undefined],
    ['AQID', { media: ['AQID'] }],
    ['AQID', null],
  ])
    await assert.rejects(
      wallet.importContract(contract, options),
      code('INVALID_PARAMS')
    );
  await assert.rejects(wallet.exportContract(''), code('INVALID_PARAMS'));
  assert.equal(imported.length, 2);
});
test('fee rates and amounts reject lossy inputs instead of silently rounding', () => {
  assert.equal(
    amounts.u64(18446744073709551615n, 'amount'),
    '18446744073709551615'
  );
  assert.throws(
    () => amounts.u64(Number.MAX_SAFE_INTEGER + 1, 'amount'),
    code('INVALID_AMOUNT')
  );
  assert.throws(
    () => amounts.u64('18446744073709551616', 'amount'),
    code('INVALID_AMOUNT')
  );
  assert.throws(() => amounts.u64('-1', 'amount'), code('INVALID_AMOUNT'));
  assert.throws(() => amounts.feeRate(1.5), code('FEE_RATE_UNSUPPORTED'));
  // RGB amounts: core's AmountInput in, exact bigint out, up to u64::MAX.
  assert.equal(
    amounts.rgbAmount('18446744073709551615', 'amount'),
    '18446744073709551615'
  );
  assert.equal(amounts.rgbAmount(7n, 'amount'), '7');
  for (const bad of [
    Number.MAX_SAFE_INTEGER + 1,
    1.5,
    '18446744073709551616',
    '01',
    '-1',
  ])
    assert.throws(
      () => amounts.rgbAmount(bad, 'amount'),
      code('INVALID_AMOUNT')
    );
  assert.throws(
    () => amounts.rgbAmount(0, 'amount', true),
    code('INVALID_AMOUNT')
  );
  assert.deepEqual(
    map.balance({
      settled: '18446744073709551615',
      future: '9007199254740993',
      spendable: '0',
    }),
    { settled: 18446744073709551615n, future: 9007199254740993n, spendable: 0n }
  );
  assert.throws(
    () =>
      map.balance({
        settled: '18446744073709551616',
        future: '0',
        spendable: '0',
      }),
    code('INVALID_NATIVE_RESPONSE')
  );
  // Sats stay numbers; past 2^53 - 1 they cannot be (more than 21M BTC).
  assert.throws(
    () =>
      map.satBalance({
        settled: '9007199254740993',
        future: '0',
        spendable: '0',
      }),
    code('AMOUNT_OVERFLOW')
  );
});
test('history preserves new statuses, mint rights, exact amounts and real batch IDs', () => {
  const transfer = map.transfer({
    idx: 4,
    batchTransferIdx: 19,
    createdAt: '100',
    updatedAt: '101',
    status: 'WaitingBroadcast',
    requestedAssignment: { type: 'Fungible', amount: '9007199254740993' },
    assignments: [{ type: 'MintRight', amount: null }],
    kind: 'Mint',
    txid: 'txid',
    recipientId: null,
    receiveUtxo: null,
    changeUtxos: [],
    expiration: null,
    transportEndpoints: [],
    invoiceString: null,
    consignmentPath: null,
  });
  assert.equal(transfer.batchTransferIdx, 19);
  assert.equal(transfer.amount, 9007199254740993n);
  assert.equal('amountBaseUnits' in transfer, false);
  assert.deepEqual(transfer.assignments, [{ type: 'MintRight' }]);
  assert.throws(
    () => map.transferStatus('new-unknown-status'),
    code('INVALID_NATIVE_RESPONSE')
  );
});
/** What rgb-lib returns per kind: [name, kind, requested, assignments, amount]. */
const fungible = (amount) => ({ type: 'Fungible', amount });
const inflationRight = (amount) => ({ type: 'InflationRight', amount });
const unit = (type) => ({ type, amount: null });
const HISTORY_AMOUNTS = [
  // Outgoing: the requested amount. The assignments are change or the batch.
  ['a partial send', 'Send', fungible('1000'), [fungible('9000')], '1000'],
  ['a full send', 'Send', fungible('1000'), [], '1000'],
  [
    'the first recipient of a batch',
    'Send',
    fungible('100'),
    [fungible('850')],
    '100',
  ],
  [
    'the second recipient of a batch',
    'Send',
    fungible('50'),
    [fungible('850')],
    '50',
  ],
  ['a partial burn', 'Burn', fungible('1200'), [fungible('3800')], '1200'],
  ['a full burn', 'Burn', fungible('5000'), [], '5000'],
  [
    'an inflation of one amount',
    'Inflation',
    fungible('200'),
    [inflationRight('300'), fungible('200')],
    '200',
  ],
  ...['199', '42'].map((amount) => [
    `the ${amount} of an inflation of two amounts`,
    'Inflation',
    fungible(amount),
    [inflationRight('59'), fungible('199'), fungible('42')],
    amount,
  ]),
  ['a mint', 'Mint', fungible('77'), [], '77'],
  ['a link', 'Link', unit('LinkRight'), [], undefined],
  ['a sent mint right', 'Send', unit('MintRight'), [], undefined],
  [
    'an inflation right sent along with an amount',
    'Send',
    inflationRight('30'),
    [fungible('934'), inflationRight('70')],
    undefined,
  ],
  [
    'a send above the safe integers',
    'Send',
    fungible('9007199254740993'),
    [fungible('7')],
    '9007199254740993',
  ],
  ['a send without a request', 'Send', null, [fungible('7')], undefined],
  // Incoming: what arrived, or the invoice amount while nothing has.
  ...['ReceiveBlind', 'ReceiveWitness'].flatMap((kind) => [
    [`a pending ${kind} of any amount`, kind, unit('Any'), [], undefined],
    [`a pending ${kind}`, kind, fungible('100'), [], '100'],
    [
      `a ${kind} of any amount`,
      kind,
      unit('Any'),
      [fungible('60'), fungible('40')],
      '100',
    ],
    [
      `a ${kind} that differs from the invoice`,
      kind,
      fungible('100'),
      [fungible('90')],
      '90',
    ],
  ]),
  [
    'an issuance',
    'Issuance',
    null,
    [fungible('500'), fungible('1000')],
    '1500',
  ],
];
for (const [name, kind, requested, assignments, amount] of HISTORY_AMOUNTS)
  test(`history amount of ${name}`, () => {
    const transfer = map.transfer({
      idx: 1,
      batchTransferIdx: 1,
      createdAt: '100',
      updatedAt: '101',
      status: 'Settled',
      requestedAssignment: requested,
      assignments,
      kind,
      txid: null,
      recipientId: null,
      receiveUtxo: null,
      changeUtxos: [],
      expiration: null,
      transportEndpoints: [],
      invoiceString: null,
      consignmentPath: null,
    });
    assert.equal(
      transfer.amount,
      amount === undefined ? undefined : BigInt(amount)
    );
    assert.equal('amountBaseUnits' in transfer, false);
    // The fields of rgb-lib stay as they are.
    assert.deepEqual(
      transfer.requestedAssignment,
      requested ? map.assignment(requested) : undefined
    );
    assert.deepEqual(transfer.assignments, assignments.map(map.assignment));
  });
test('history maps link transfers and link rights', () => {
  const transfer = map.transfer({
    idx: 5,
    batchTransferIdx: 20,
    createdAt: '100',
    updatedAt: '101',
    status: 'Settled',
    requestedAssignment: null,
    assignments: [{ type: 'LinkRight', amount: null }],
    kind: 'Link',
    txid: 'txid',
    recipientId: null,
    receiveUtxo: null,
    changeUtxos: [],
    expiration: null,
    transportEndpoints: [],
    invoiceString: null,
    consignmentPath: null,
  });
  assert.equal(transfer.kind, 'Link');
  assert.deepEqual(transfer.assignments, [{ type: 'LinkRight' }]);
  assert.equal(transfer.amount, undefined);
});
test('history keeps every change output and the first one as the deprecated changeUtxo', () => {
  const change = [
    { txid: 'a', vout: 1 },
    { txid: 'b', vout: 0 },
  ];
  const transfer = map.transfer({
    idx: 6,
    batchTransferIdx: 21,
    createdAt: '100',
    updatedAt: '101',
    status: 'Settled',
    requestedAssignment: null,
    assignments: [],
    kind: 'Send',
    txid: 'txid',
    recipientId: null,
    receiveUtxo: null,
    changeUtxos: change,
    expiration: null,
    transportEndpoints: [],
    invoiceString: null,
    consignmentPath: null,
  });
  assert.deepEqual(transfer.changeUtxos, change);
  assert.deepEqual(transfer.changeUtxo, change[0]);
  const none = map.transfer({
    ...transfer,
    createdAt: '100',
    updatedAt: '101',
    status: 'Settled',
    kind: 'Send',
    assignments: [],
    requestedAssignment: null,
    txid: null,
    recipientId: null,
    receiveUtxo: null,
    changeUtxos: [],
    expiration: null,
    invoiceString: null,
    consignmentPath: null,
  });
  assert.deepEqual(none.changeUtxos, []);
  assert.equal(none.changeUtxo, undefined);
});
test('BFA assets report the known circulating supply', () => {
  const listed = map.assets([
    {
      schema: 'Bfa',
      assetId: 'bfa-id',
      ticker: 'BFA',
      name: 'Bridged',
      details: null,
      precision: 0,
      issuedSupply: null,
      initialSupply: '1000',
      maxSupply: null,
      knownCirculatingSupply: '750',
      timestamp: '1',
      addedAt: '2',
      balance: { settled: '0', future: '0', spendable: '0' },
      media: null,
      token: null,
      rejectListUrl: null,
    },
  ]);
  assert.equal(listed.bfa[0].knownCirculatingSupply, 750n);
  assert.equal(listed.bfa[0].initialSupply, 1000n);
  assert.deepEqual(listed.bfa[0].balance, {
    settled: 0n,
    future: 0n,
    spendable: 0n,
  });
});
test('EVM mint lock bounds default per chain and reach native in order', async () => {
  const evmRpcUrls = {
    1: 'https://eth.example',
    137: 'http://polygon.example',
  };
  const evmMintLockBlocks = { 137: { min: 5, max: 5 } };
  assert.deepEqual(DEFAULT_EVM_MINT_LOCK_BLOCKS, { min: 1200, max: 28800 });
  const resolved = resolveRgbLibConfig({
    ...config,
    evmRpcUrls,
    evmMintLockBlocks,
  });
  assert.deepEqual(resolved.evmRpcUrls, evmRpcUrls);
  // Chain 1 has no entry, so it takes the default bounds.
  assert.deepEqual(resolved.evmMintLockBlocks, {
    1: { min: 1200, max: 28800 },
    137: { min: 5, max: 5 },
  });
  assert.ok(
    configEquals(
      resolved,
      resolveRgbLibConfig({ ...config, evmRpcUrls, evmMintLockBlocks })
    )
  );
  assert.ok(!configEquals(resolved, resolveRgbLibConfig(config)));
  assert.ok(
    !configEquals(resolved, resolveRgbLibConfig({ ...config, evmRpcUrls }))
  );
  const bad =
    (bounds, urls = { 1: 'https://eth.example' }) =>
    () =>
      resolveRgbLibConfig({
        ...config,
        evmRpcUrls: urls,
        evmMintLockBlocks: bounds,
      });
  assert.throws(bad({ 1: { min: 3, max: 2 } }), code('INVALID_CONFIG'));
  assert.throws(bad({ 1: { min: 1 } }), code('INVALID_CONFIG'));
  assert.throws(bad({ 1: { min: -1, max: 2 } }), code('INVALID_CONFIG'));
  assert.throws(bad({ 1: { min: 1.5, max: 2 } }), code('INVALID_CONFIG'));
  assert.throws(
    bad({ 1: { min: 0, max: Number.MAX_SAFE_INTEGER + 1 } }),
    code('INVALID_CONFIG')
  );
  assert.throws(bad({ 1: '1200' }), code('INVALID_CONFIG'));
  // Bounds for a chain without an RPC URL are a mistake, not ignored.
  assert.throws(bad({ 2: { min: 1, max: 2 } }), code('INVALID_CONFIG'));
  assert.throws(bad({}, { 1: 'wss://eth.example' }), code('INVALID_CONFIG'));
  assert.throws(bad({}, { 0: 'https://eth.example' }), code('INVALID_CONFIG'));

  const { wallet, calls } = fixture();
  await wallet.init();
  await wallet.goOnline({ ...config, evmRpcUrls, evmMintLockBlocks });
  const online = calls.filter((c) => Array.isArray(c) && c[0] === 'online');
  assert.equal(online.length, 1);
  // goOnline(handle, kind, url, user, password, cookie, ids, rpcUrls, minLocks, maxLocks, proxies, keys)
  assert.deepEqual(online[0].slice(7), [
    ['1', '137'],
    ['https://eth.example', 'http://polygon.example'],
    ['1200', '5'],
    ['28800', '5'],
    [],
    [],
  ]);
  await wallet.dispose();
});
test('configuration normalizes transport URLs and compares auth independently of property order', () => {
  const a = resolveRgbLibConfig({
    ...config,
    indexerUrl: undefined,
    indexer: {
      type: 'bitcoind',
      url: 'http://localhost',
      auth: { username: 'user', password: 'pass' },
    },
  });
  const b = resolveRgbLibConfig({
    ...config,
    indexerUrl: undefined,
    indexer: {
      auth: { password: 'pass', username: 'user' },
      url: 'http://localhost',
      type: 'bitcoind',
    },
  });
  assert.ok(configEquals(a, b));
  assert.equal(a.proxyEndpoint, 'rpc://localhost:3001/json-rpc');
  assert.throws(
    () =>
      resolveRgbLibConfig({
        ...config,
        indexer: { type: 'electrum', url: 'ssl://host:50002' },
      }),
    code('INVALID_CONFIG')
  );
});
test('transport validation works without a browser URL implementation on React Native', () => {
  const original = globalThis.URL;
  try {
    globalThis.URL = class {
      constructor() {
        throw new Error('No WHATWG URL polyfill');
      }
    };
    const value = resolveRgbLibConfig({
      indexerUrl: 'ssl://[::1]:50002',
      proxyEndpoint: 'rpcs://proxy.example/json-rpc',
    });
    assert.equal(value.indexer.type, 'electrum');
    assert.equal(value.proxyEndpoint, 'rpcs://proxy.example/json-rpc');
    assert.throws(
      () => resolveRgbLibConfig({ ...config, indexerUrl: 'tcp://host:70000' }),
      code('INVALID_CONFIG')
    );
  } finally {
    globalThis.URL = original;
  }
});
// WebRGB (now in @utexo/rgb-sdk/webrgb) advertises burnAsset and
// getConsignment from these flags.
test('a signing wallet reports burn and consignment in its BFA capabilities', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  const caps = await wallet.getBfaCapabilities();
  assert.equal(caps.burn, true);
  assert.equal(caps.consignment, true);
  assert.equal(
    calls.some((c) => Array.isArray(c) && c[0] === 'burn'),
    false
  );
  await wallet.dispose();
});
test('issuance takes exact amounts up to u64::MAX and rejects larger totals before any native call', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  const max = '18446744073709551615';
  const issued = () =>
    calls.filter((c) => Array.isArray(c) && c[0].startsWith('issue'));
  for (const params of [
    { amounts: [max, 1] },
    { amounts: [18446744073709551615n, 1n] },
    { amounts: [0] },
    { amounts: [1.5] },
    { amounts: ['1e3'] },
  ])
    await assert.rejects(
      wallet.issueAssetNia({
        ticker: 'T',
        name: 'Token',
        precision: 0,
        ...params,
      }),
      code('INVALID_AMOUNT')
    );
  await assert.rejects(
    wallet.issueAssetIfa({
      ticker: 'T',
      name: 'Token',
      precision: 0,
      amounts: [1],
      inflationAmounts: [max],
      rejectListUrl: null,
    }),
    code('INVALID_AMOUNT')
  );
  assert.deepEqual(issued(), []);
  // Above 2^53 is fine: the bridge gets the exact decimal strings.
  await assert.rejects(
    wallet.issueAssetNia({
      ticker: 'T',
      name: 'Token',
      precision: 0,
      amounts: [9007199254740993n, '10000000000000000000', 1],
    }),
    code('NATIVE_ERROR')
  );
  assert.deepEqual(issued()[0][5], [
    '9007199254740993',
    '10000000000000000000',
    '1',
  ]);
  assert.deepEqual(amounts.issuanceAmounts([max.slice(0, -1) + '4'], [1]), {
    amounts: ['18446744073709551614'],
    inflationAmounts: ['1'],
  });
  await wallet.dispose();
});
const assetId = 'rgb:asset-id';
const txid = 'a'.repeat(64);
const burnParams = {
  assetId,
  amount: '18446744073709551615',
  burnRecipient: 'b'.repeat(64),
  feeRate: 3,
  minConfirmations: 1,
};
test('burn validates input and maps burnRecipient before a single native call', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  await wallet.unlock(config);
  const burns = () => calls.filter((c) => Array.isArray(c) && c[0] === 'burn');
  for (const invalid of [
    { amount: '1.5' },
    { amount: -1 },
    { amount: 2 ** 53 },
    { amount: '0' },
    { amount: 0n },
    { amount: '18446744073709551616' },
    { feeRate: 1.5 },
    { burnRecipient: '0x' + 'b'.repeat(64) },
    { assetId: 'asset' },
    { minConfirmations: 0 },
  ]) {
    await assert.rejects(wallet.burn({ ...burnParams, ...invalid }));
  }
  assert.equal(burns().length, 0);
  assert.deepEqual(await wallet.burn(burnParams), {
    txid: BURN_TXID,
    batchTransferIdx: 21,
    entropy: 3n,
  });
  assert.deepEqual(burns()[0], [
    'burn',
    'handle-1',
    assetId,
    '18446744073709551615',
    'b'.repeat(64),
    '3',
    1,
  ]);
  const unaddressed = { ...burnParams };
  delete unaddressed.burnRecipient;
  await wallet.burn(unaddressed);
  assert.equal(burns()[1][4], null);
  // Core AmountInput: a safe-integer number and a bigint are exact too.
  await wallet.burn({ ...burnParams, amount: 10 });
  await wallet.burn({ ...burnParams, amount: 9007199254740993n });
  assert.deepEqual(
    burns()
      .slice(2)
      .map((c) => c[3]),
    ['10', '9007199254740993']
  );
  await wallet.dispose();
});
test('burn is rejected when the runtime lacks the capability and is never retried', async () => {
  const unsupported = fixture({
    async getRuntimeInfo() {
      return { ...runtime, burn: false };
    },
  });
  await unsupported.wallet.init();
  await unsupported.wallet.unlock(config);
  assert.equal((await unsupported.wallet.getBfaCapabilities()).burn, false);
  await assert.rejects(
    unsupported.wallet.burn(burnParams),
    code('UNSUPPORTED_CAPABILITY')
  );
  assert.ok(
    !unsupported.calls.some((c) => Array.isArray(c) && c[0] === 'burn')
  );
  let attempts = 0;
  const failing = fixture({
    async burn() {
      attempts++;
      throw new Error('ambiguous broadcast');
    },
  });
  await failing.wallet.init();
  await failing.wallet.unlock(config);
  await assert.rejects(failing.wallet.burn(burnParams), /ambiguous broadcast/);
  assert.equal(attempts, 1);
  assert.equal(await failing.wallet.getAddress(), 'address');
});
test('inflate converts inputs exactly and returns only the public result', async () => {
  const { wallet, calls } = fixture({
    async inflate(...args) {
      calls.push(['inflate', ...args]);
      return { txid, batchTransferIdx: 4, entropy: '1' };
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const request = { assetId, inflationAmounts: ['18446744073709551613', 2n] };
  for (const invalid of [
    { inflationAmounts: [Number.MAX_SAFE_INTEGER + 1] },
    { inflationAmounts: ['18446744073709551616'] },
    // The new allocations together cannot pass u64::MAX either.
    { inflationAmounts: ['18446744073709551615', 1] },
    { inflationAmounts: [0] },
    { minConfirmations: 0 },
    { feeRate: 1.5 },
  ]) {
    await assert.rejects(wallet.inflate({ ...request, ...invalid }));
  }
  assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'inflate'));
  assert.deepEqual(await wallet.inflate({ ...request, feeRate: 5 }), {
    txid,
    batchTransferIdx: 4,
    entropy: 1n,
  });
  assert.deepEqual(calls.at(-1), [
    'inflate',
    'handle-1',
    assetId,
    ['18446744073709551613', '2'],
    '5',
    1,
  ]);
  const malformed = fixture({
    async inflate() {
      return { txid: 'x', batchTransferIdx: 4 };
    },
  });
  await malformed.wallet.init();
  await malformed.wallet.unlock(config);
  await assert.rejects(
    malformed.wallet.inflate(request),
    code('INVALID_NATIVE_RESPONSE')
  );
  await wallet.dispose();
  await malformed.wallet.dispose();
});
test('consignment lookups validate assetId and txid before reaching native', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  for (const [a, t] of [
    ['asset', txid],
    [assetId, 'z'.repeat(64)],
    [assetId, 'a'.repeat(63)],
  ]) {
    await assert.rejects(wallet.getConsignment(a, t), /Invalid assetId/);
    await assert.rejects(wallet.getConsignmentPath(a, t), /Invalid assetId/);
  }
  assert.ok(
    !calls.some((c) => Array.isArray(c) && c[0].startsWith('consignment'))
  );
  assert.equal(await wallet.getConsignment(assetId, txid), 'consignment-bytes');
  assert.equal(
    await wallet.getConsignmentPath(assetId, txid),
    '/wallets/consignment.rgb'
  );
  assert.deepEqual(
    calls.find((c) => Array.isArray(c) && c[0] === 'consignment'),
    ['consignment', 'handle-1', assetId, txid]
  );
  await wallet.dispose();
});
test('createBackup requires an absolute path and nonempty password', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  for (const invalid of [
    { backupPath: 'relative/backup', password: 'pw' },
    { backupPath: '/backup', password: '' },
    { backupPath: '/backup' },
  ]) {
    await assert.rejects(wallet.createBackup(invalid), code('INVALID_CONFIG'));
  }
  assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'backup'));
  assert.deepEqual(
    await wallet.createBackup({ backupPath: '/backups/w.rgb', password: 'pw' }),
    { message: 'Backup created successfully', backupPath: '/backups/w.rgb' }
  );
  assert.deepEqual(
    calls.find((c) => Array.isArray(c) && c[0] === 'backup'),
    ['backup', 'handle-1', '/backups/w.rgb', 'pw']
  );
  await wallet.dispose();
});
test('exportBackupToFile requires an absolute filePath and nonempty password', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  for (const invalid of [
    { filePath: 'relative/backup', password: 'pw' },
    { filePath: '/backup', password: '' },
    { filePath: '/backup' },
    // The deprecated field name is not read by the new method.
    { backupPath: '/backup', password: 'pw' },
  ]) {
    await assert.rejects(
      wallet.exportBackupToFile(invalid),
      (e) => e.code === 'INVALID_CONFIG' && e.operation === 'exportBackupToFile'
    );
  }
  assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'backup'));
  assert.deepEqual(
    await wallet.exportBackupToFile({
      filePath: '/backups/w.rgb',
      password: 'pw',
    }),
    { message: 'Backup created successfully', backupPath: '/backups/w.rgb' }
  );
  assert.deepEqual(
    calls.find((c) => Array.isArray(c) && c[0] === 'backup'),
    ['backup', 'handle-1', '/backups/w.rgb', 'pw']
  );
  // The deprecated name reports its own operation.
  await assert.rejects(
    wallet.createBackup({ backupPath: 'relative', password: 'pw' }),
    (e) => e.code === 'INVALID_CONFIG' && e.operation === 'createBackup'
  );
  await wallet.dispose();
});
test('exportBackup returns the native backup as bytes, offline', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  const bytes = await wallet.exportBackup({ password: 'pw' });
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [0, 1, 2, 255]);
  assert.deepEqual(
    calls.find((c) => Array.isArray(c) && c[0] === 'exportBackup'),
    ['exportBackup', 'handle-1', 'pw']
  );
  assert.equal(onlineCalls(calls).length, 0);
  await wallet.dispose();
});
test('exportBackup requires a nonempty password and checks the native bytes', async () => {
  const { wallet, calls } = fixture({
    async exportBackup() {
      return 'not base64!';
    },
  });
  await wallet.init();
  for (const invalid of [{}, { password: '' }, { password: 1 }])
    await assert.rejects(
      wallet.exportBackup(invalid),
      (e) => e.code === 'INVALID_CONFIG' && e.operation === 'exportBackup'
    );
  assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'exportBackup'));
  await assert.rejects(
    wallet.exportBackup({ password: 'pw' }),
    (e) =>
      e.code === 'INVALID_NATIVE_RESPONSE' && e.operation === 'exportBackup'
  );
  await wallet.dispose();
});
test('native base64 decodes strictly', () => {
  for (let length = 0; length < 12; length++) {
    const bytes = Uint8Array.from({ length }, (_, i) => (i * 97 + 13) & 0xff);
    const encoded = Buffer.from(bytes).toString('base64');
    assert.deepEqual(decodeNativeBase64(encoded, 'backup'), bytes);
  }
  for (const invalid of [
    null,
    'AAE',
    'AA=A',
    'AAE=\n',
    'A===',
    'AAF=',
    'AB==',
    '-_==',
  ]) {
    assert.throws(
      () => decodeNativeBase64(invalid, 'backup'),
      (e) => e.code === 'INVALID_NATIVE_RESPONSE'
    );
  }
});
test('restoreBackupFromFile takes filePath and reports its own name', async () => {
  const valid = {
    filePath: '/backups/w.rgb',
    password: 'pw',
    dataDir: '/wallets/restored',
  };
  for (const invalid of [
    { filePath: 'backups/w.rgb' },
    { filePath: undefined, backupFilePath: '/backups/w.rgb' },
    { dataDir: 'wallets/restored' },
    { password: '' },
    { filePath: '/backups/w\0.rgb' },
  ]) {
    const { native, calls } = fixture();
    await assert.rejects(
      restoreBackupFromFileWith({ ...valid, ...invalid }, () => native),
      (e) =>
        e.code === 'INVALID_CONFIG' &&
        e.operation === 'restoreBackupFromFile' &&
        /filePath/.test(e.message)
    );
    assert.deepEqual(calls, []);
  }
  for (const missing of [null, undefined]) {
    await assert.rejects(
      restoreBackupFromFile(missing),
      (e) =>
        e.code === 'INVALID_CONFIG' && e.operation === 'restoreBackupFromFile'
    );
  }
  const nativeError = Object.assign(new Error('bad pw'), {
    code: 'RGB_LIB_WrongPassword',
  });
  {
    const { native } = fixture({
      async restoreBackup() {
        throw nativeError;
      },
    });
    await assert.rejects(
      restoreBackupFromFileWith(valid, () => native),
      (e) =>
        e.code === 'NATIVE_ERROR' &&
        e.operation === 'restoreBackupFromFile' &&
        e.cause === nativeError
    );
  }
  const { native, calls } = fixture();
  assert.deepEqual(await restoreBackupFromFileWith(valid, () => native), {
    message: 'Wallet restored successfully',
  });
  assert.deepEqual(calls.at(-1), [
    'restore',
    valid.filePath,
    valid.password,
    valid.dataDir,
  ]);
});
test('restoreFromBackup validates paths and runtime version before restoring', async () => {
  const valid = {
    backupFilePath: '/backups/w.rgb',
    password: 'pw',
    dataDir: '/wallets/restored',
  };
  for (const invalid of [
    { backupFilePath: 'backups/w.rgb' },
    { dataDir: 'wallets/restored' },
    { password: '' },
    { backupFilePath: '/backups/w\0.rgb' },
    { dataDir: '/wallets/\0restored' },
  ]) {
    const { native, calls } = fixture();
    await assert.rejects(
      restoreFromBackupWith({ ...valid, ...invalid }, () => native),
      (e) =>
        e.code === 'INVALID_CONFIG' &&
        e.operation === 'restoreFromBackup' &&
        e.protocol === 'RGB_L1'
    );
    assert.deepEqual(calls, []);
  }
  // The public entry point validates before it even loads the native module.
  for (const missing of [null, undefined]) {
    await assert.rejects(restoreFromBackup(missing), code('INVALID_CONFIG'));
  }
  await assert.rejects(
    restoreFromBackup({ ...valid, backupFilePath: 'relative' }),
    code('INVALID_CONFIG')
  );
  for (const mismatch of [
    { version: '0.0.0' },
    { sourceRevision: 'other' },
    { bridgeVersion: -1 },
  ]) {
    const { native, calls } = fixture({
      async getRuntimeInfo() {
        return { ...runtime, ...mismatch };
      },
    });
    await assert.rejects(
      restoreFromBackupWith(valid, () => native),
      (e) =>
        e.code === 'NATIVE_VERSION_MISMATCH' &&
        e.operation === 'restoreFromBackup'
    );
    assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'restore'));
  }
  // A native rejection names the public operation, not the bridge method.
  {
    const nativeError = Object.assign(new Error('bad pw'), {
      code: 'RGB_LIB_WrongPassword',
    });
    const { native } = fixture({
      async restoreBackup() {
        throw nativeError;
      },
    });
    await assert.rejects(
      restoreFromBackupWith(valid, () => native),
      (e) =>
        e.code === 'NATIVE_ERROR' &&
        e.operation === 'restoreFromBackup' &&
        e.protocol === 'RGB_L1' &&
        e.cause === nativeError
    );
  }
  // A missing native module is reported the same way.
  await assert.rejects(
    restoreFromBackupWith(valid, () => {
      throw Object.assign(new Error('no module'), {
        code: 'NATIVE_BACKEND_UNAVAILABLE',
      });
    }),
    (e) =>
      e.code === 'NATIVE_BACKEND_UNAVAILABLE' &&
      e.operation === 'restoreFromBackup'
  );
  // Each parameter is read once: a throwing getter is an INVALID_CONFIG with
  // the original as cause, and a changing one cannot slip past validation.
  {
    const boom = new Error('getter failed');
    const { native, calls } = fixture();
    await assert.rejects(
      restoreFromBackupWith(
        {
          backupFilePath: valid.backupFilePath,
          dataDir: valid.dataDir,
          get password() {
            throw boom;
          },
        },
        () => native
      ),
      (e) =>
        e.code === 'INVALID_CONFIG' &&
        e.operation === 'restoreFromBackup' &&
        e.protocol === 'RGB_L1' &&
        e.cause === boom
    );
    let dataDirReads = 0;
    await restoreFromBackupWith(
      {
        backupFilePath: valid.backupFilePath,
        password: valid.password,
        get dataDir() {
          return dataDirReads++ === 0 ? '/validated' : 'relative-unvalidated';
        },
      },
      () => native
    );
    assert.equal(dataDirReads, 1);
    assert.deepEqual(calls.at(-1), [
      'restore',
      valid.backupFilePath,
      valid.password,
      '/validated',
    ]);
  }
  const { native, calls } = fixture();
  assert.deepEqual(await restoreFromBackupWith(valid, () => native), {
    message: 'Wallet restored successfully',
  });
  assert.deepEqual(calls.at(-1), [
    'restore',
    valid.backupFilePath,
    valid.password,
    valid.dataDir,
  ]);
});

const nativeAsset = (schema, extra = {}) => ({
  schema,
  assetId: `rgb:${schema.toLowerCase()}`,
  ticker: null,
  name: schema,
  details: null,
  precision: 0,
  issuedSupply: null,
  initialSupply: null,
  maxSupply: null,
  knownCirculatingSupply: null,
  timestamp: '1700000000',
  addedAt: '1700000001',
  balance: { settled: '10', future: '10', spendable: '10' },
  media: null,
  token: null,
  rejectListUrl: null,
  ...extra,
});

test('rgb-lib exposes native read options, issuance, metadata and maintenance through the facade', async () => {
  const seen = [];
  const record =
    (name, value) =>
    async (...args) => {
      seen.push([name, ...args]);
      return typeof value === 'function' ? value(...args) : value;
    };
  const zero = { settled: '0', future: '0', spendable: '0' };
  const { wallet } = publicWalletFixture({
    listAssets: record('listAssets', []),
    getBtcBalance: record('getBtcBalance', { vanilla: zero, colored: zero }),
    listUnspents: record('listUnspents', []),
    listTransactions: record('listTransactions', []),
    getAssetMetadata: record('getAssetMetadata', {
      assetSchema: 'Ifa',
      initialSupply: '18446744073709551615',
      maxSupply: '18446744073709551615',
      knownCirculatingSupply: '5',
      timestamp: '1700000000',
      name: 'Inflatable',
      precision: 2,
      ticker: 'IFA',
      details: null,
      rejectListUrl: 'https://reject.example',
      linkedFromContract: 'rgb:linked-from',
      linkedToContract: null,
    }),
    issueAssetCfa: record(
      'issueAssetCfa',
      nativeAsset('Cfa', { issuedSupply: '10' })
    ),
    issueAssetUda: record(
      'issueAssetUda',
      nativeAsset('Uda', { ticker: 'UDA' })
    ),
    checkIndexerUrl: record('checkIndexerUrl', 'electrum'),
    deleteTransfers: record('deleteTransfers', true),
  });
  await wallet.init();
  await wallet.unlock(config);

  await wallet.listAssets({ filterAssetSchemas: ['Cfa', 'Uda'] });
  await wallet.listAssets();
  await wallet.getBtcBalance({ skipSync: true });
  await wallet.listUnspents({ skipSync: true });
  await wallet.listTransactions({ skipSync: true });
  const metadata = await wallet.getAssetMetadata('rgb:ifa');
  assert.deepEqual(metadata, {
    assetSchema: 'Ifa',
    name: 'Inflatable',
    precision: 2,
    ticker: 'IFA',
    details: undefined,
    timestamp: 1700000000,
    initialSupply: 18446744073709551615n,
    maxSupply: 18446744073709551615n,
    knownCirculatingSupply: 5n,
    rejectListUrl: 'https://reject.example',
    linkedFromContract: 'rgb:linked-from',
    linkedToContract: undefined,
  });
  const cfa = await wallet.issueAssetCfa({
    name: 'Cfa',
    precision: 0,
    amounts: [10],
    filePath: 'file:///media/my%20logo.png',
  });
  assert.equal(cfa.issuedSupply, 10n);
  const uda = await wallet.issueAssetUda({
    ticker: 'UDA',
    name: 'Uda',
    precision: 0,
    attachmentsFilePaths: ['file://localhost/media/a.png'],
  });
  assert.equal(uda.ticker, 'UDA');
  assert.deepEqual(await wallet.checkIndexerUrl('tcp://localhost:50001'), {
    indexerProtocol: 'electrum',
  });
  assert.equal(await wallet.deleteTransfers({ batchTransferIdx: 4 }), true);

  const args = (name) =>
    seen.filter(([n]) => n === name).map(([, ...rest]) => rest);
  assert.deepEqual(args('listAssets'), [
    ['handle-1', ['Cfa', 'Uda']],
    ['handle-1', []],
  ]);
  assert.deepEqual(args('getBtcBalance'), [['handle-1', true]]);
  assert.deepEqual(args('listUnspents'), [['handle-1', true]]);
  assert.deepEqual(args('listTransactions'), [['handle-1', true]]);
  assert.deepEqual(args('issueAssetCfa'), [
    ['handle-1', 'Cfa', null, 0, ['10'], '/media/my logo.png'],
  ]);
  assert.deepEqual(args('issueAssetUda'), [
    ['handle-1', 'UDA', 'Uda', null, 0, null, ['/media/a.png']],
  ]);
  assert.deepEqual(args('deleteTransfers'), [['handle-1', 4, false]]);
});

test('rgb-lib rejects invalid schema filters and receive assignments before native', async () => {
  const seen = [];
  const { wallet } = publicWalletFixture({
    async listAssets(...args) {
      seen.push(args);
      return [];
    },
    async receive(...args) {
      seen.push(args);
      throw new Error('unexpected receive');
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  await assert.rejects(
    wallet.listAssets({ filterAssetSchemas: ['Rgb20'] }),
    /Unknown asset schema/
  );
  await assert.rejects(
    wallet.blindReceive({ assignmentKind: 'Fungible' }),
    /requires amount/
  );
  await assert.rejects(
    wallet.witnessReceive({ assignmentKind: 'NonFungible', amount: 1 }),
    /takes no amount/
  );
  for (const assignmentKind of ['toString', '__proto__', 'constructor'])
    await assert.rejects(
      wallet.blindReceive({ assignmentKind, amount: 1 }),
      /Unknown assignmentKind/
    );
  assert.equal(seen.length, 0);
});

test('rgb-lib issuance rejects non-file URIs and relative paths before native', async () => {
  const seen = [];
  const { wallet } = publicWalletFixture({
    async issueAssetCfa(...args) {
      seen.push(args);
      throw new Error('unexpected issueAssetCfa');
    },
    async issueAssetUda(...args) {
      seen.push(args);
      throw new Error('unexpected issueAssetUda');
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  for (const filePath of [
    'content://media/1',
    'media/logo.png',
    'file://host/x',
  ])
    await assert.rejects(
      wallet.issueAssetCfa({ name: 'C', precision: 0, amounts: [1], filePath }),
      /filePath must be an absolute path or a file:\/\/ URI/
    );
  await assert.rejects(
    wallet.issueAssetUda({
      ticker: 'U',
      name: 'U',
      precision: 0,
      attachmentsFilePaths: ['/ok.png', 'https://x/y.png'],
    }),
    /attachmentsFilePaths/
  );
  assert.deepEqual(seen, []);
});

test('RGB_L1 fills a missing indexer and proxy from the network defaults', () => {
  for (const network of ['utexo', 'signet', 'mainnet', 'regtest']) {
    const resolved = resolveRgbLibConfig({}, network);
    assert.equal(resolved.indexer.url, DEFAULT_INDEXER_URLS[network]);
    assert.equal(resolved.proxyEndpoint, DEFAULT_TRANSPORT_ENDPOINTS[network]);
    assert.deepEqual(getNetworkDefaults(network), {
      indexerUrl: DEFAULT_INDEXER_URLS[network],
      proxyEndpoint: DEFAULT_TRANSPORT_ENDPOINTS[network],
    });
  }
  assert.equal(
    DEFAULT_INDEXER_URLS.utexo,
    'https://dev.esplora-01.mint.utexo.com'
  );
  assert.equal(
    DEFAULT_TRANSPORT_ENDPOINTS.utexo,
    'rpcs://dev.rgb-proxy.utexo.com/json-rpc'
  );
  assert.equal(
    DEFAULT_INDEXER_URLS.signet,
    'https://sandbox.esplora-01.mint.utexo.com'
  );
  assert.equal(
    DEFAULT_TRANSPORT_ENDPOINTS.signet,
    'rpcs://sandbox.rgb-proxy.utexo.com/json-rpc'
  );
  assert.equal(resolveRgbLibConfig({}, 'signet').indexer.type, 'esplora');
  assert.equal(
    DEFAULT_INDEXER_URLS.mainnet,
    'ssl://electrum.iriswallet.com:50003'
  );
  assert.equal(
    DEFAULT_TRANSPORT_ENDPOINTS.mainnet,
    'rpcs://rgb-proxy.utexo.com/json-rpc'
  );
  assert.equal(resolveRgbLibConfig({}, 'mainnet').indexer.type, 'electrum');
  assert.equal(resolveRgbLibConfig({}, 'utexo').indexer.type, 'esplora');
  assert.equal(getNetworkDefaults('toString'), undefined);
});

test('RGB_L1 explicit endpoints override the defaults; without a network they stay required', () => {
  const resolved = resolveRgbLibConfig(config, 'utexo');
  assert.equal(resolved.indexer.url, 'http://localhost:3000');
  assert.equal(resolved.proxyEndpoint, 'rpc://localhost:3001/json-rpc');
  const proxyOnly = resolveRgbLibConfig(
    { proxyEndpoint: 'rpcs://p.example/json-rpc' },
    'utexo'
  );
  assert.equal(proxyOnly.indexer.url, DEFAULT_INDEXER_URLS.utexo);
  assert.equal(proxyOnly.proxyEndpoint, 'rpcs://p.example/json-rpc');
  assert.throws(() => resolveRgbLibConfig({}), code('INVALID_CONFIG'));
  assert.throws(
    () => resolveRgbLibConfig({ indexerUrl: 'http://localhost:3000' }),
    code('INVALID_CONFIG')
  );
});

// ── keys forms ───────────────────────────────────────────────────────────────

// Real account keys: the SDK decodes them fully before native sees them.
const TESTNET_VERSIONS = { private: 0x04358394, public: 0x043587cf };
const MAINNET_VERSIONS = { private: 0x0488ade4, public: 0x0488b21e };
const testKey = (byte, versions = TESTNET_VERSIONS) =>
  HDKey.fromMasterSeed(new Uint8Array(32).fill(byte), versions);
const TPUB_VANILLA = testKey(1).publicExtendedKey;
const TPUB_COLORED = testKey(2).publicExtendedKey;
const PUBLIC_KEYS = {
  accountXpubVanilla: TPUB_VANILLA,
  accountXpubColored: TPUB_COLORED,
  masterFingerprint: 'ABCDEF12',
};

/** Opens a wallet with `keys` and returns the mnemonic and public keys sent to native. */
async function openWith(keys) {
  const { native, calls } = fixture();
  const wallet = new RgbLibRn(params, keys, () => native);
  await wallet.init();
  const open = calls.find((c) => Array.isArray(c) && c[0] === 'open');
  await wallet.dispose();
  return open.slice(3, 7);
}

test('keys accepts a mnemonic string, a sync or async function, and a provider object', async () => {
  const fromMnemonic = ['words', null, null, null];
  assert.deepEqual(await openWith('words'), fromMnemonic);
  assert.deepEqual(await openWith(() => 'words'), fromMnemonic);
  assert.deepEqual(await openWith(async () => 'words'), fromMnemonic);
  assert.deepEqual(await openWith({ mnemonic: 'words' }), fromMnemonic);
  class KeychainService {
    constructor() {
      this.secret = 'words';
    }
    async getMnemonic() {
      return this.secret;
    }
  }
  assert.deepEqual(await openWith(new KeychainService()), fromMnemonic);
});

test('keys with a mnemonic and public keys send both; public keys alone open watch-only', async () => {
  const sent = [TPUB_VANILLA, TPUB_COLORED, 'abcdef12'];
  assert.deepEqual(await openWith({ mnemonic: 'words', ...PUBLIC_KEYS }), [
    'words',
    ...sent,
  ]);
  assert.deepEqual(
    await openWith({ getMnemonic: () => 'words', ...PUBLIC_KEYS }),
    ['words', ...sent]
  );
  assert.deepEqual(await openWith(PUBLIC_KEYS), [null, ...sent]);
});

test('the mnemonic reader is called on each native session and never cached', async () => {
  let reads = 0;
  const { native } = fixture();
  const wallet = new RgbLibRn(
    params,
    () => {
      reads += 1;
      return 'words';
    },
    () => native
  );
  await wallet.init();
  await wallet.shutdown();
  await wallet.reinit();
  assert.equal(reads, 2);
  await wallet.dispose();
});

test('a reader with no mnemonic or a failing reader rejects init with KEYS_UNAVAILABLE', async () => {
  for (const value of [null, undefined, '', '   ']) {
    await assert.rejects(
      openWith(() => value),
      code('KEYS_UNAVAILABLE')
    );
  }
  const keychain = new Error('keychain locked');
  for (const reader of [
    () => {
      throw keychain;
    },
    async () => {
      throw keychain;
    },
  ]) {
    await assert.rejects(openWith(reader), (error) => {
      assert.equal(error.code, 'KEYS_UNAVAILABLE');
      assert.equal(error.cause, keychain);
      assert.doesNotMatch(error.message, /keychain locked/);
      return true;
    });
  }
  // A reader that is called but does not return text is a programming error.
  await assert.rejects(
    openWith(() => 42),
    code('INVALID_CONFIG')
  );
});

test('a mismatch reported by native keeps its own code after the mnemonic is read', async () => {
  const { native } = fixture({
    async openWallet() {
      throw Object.assign(
        new Error('Storage belongs to a different wallet profile'),
        {
          code: 'WALLET_PROFILE_MISMATCH',
        }
      );
    },
  });
  const wallet = new RgbLibRn(params, 'words', () => native);
  await assert.rejects(wallet.init(), code('WALLET_PROFILE_MISMATCH'));
});

test('invalid keys are rejected at construction with INVALID_CONFIG', () => {
  const { native } = fixture();
  const reject = (keys, message) =>
    assert.throws(
      () => new RgbLibRn(params, keys, () => native),
      (error) => {
        assert.equal(error.code, 'INVALID_CONFIG');
        assert.equal(error.protocol, 'RGB_L1');
        if (message) assert.match(error.message, message);
        return true;
      }
    );
  reject(undefined);
  reject(42);
  reject('  ', /must not be empty/);
  reject({}, /need a mnemonic/);
  reject({ getMnemonic: 'words' }, /getMnemonic must be a function/);
  reject({ mnemonic: 'a', getMnemonic: () => 'b' }, /not both/);
  reject(
    { accountXpubVanilla: TPUB_VANILLA },
    /missing accountXpubColored, masterFingerprint/
  );
  reject({ mnemonic: 'words', masterFingerprint: 'abcdef12' }, /incomplete/);
  reject({ ...PUBLIC_KEYS, masterFingerprint: 'xyz' }, /8 hex characters/);
  reject(
    { ...PUBLIC_KEYS, accountXpubColored: 'xpubColored' },
    /must be a tpub for network regtest/
  );
  // Native writes the wallet profile before rgb-lib checks the keys, so any
  // key that does not decode must stop here.
  const tpub = TPUB_COLORED;
  const broken = tpub.slice(0, -1) + (tpub.endsWith('a') ? 'b' : 'a');
  for (const bad of ['tpubNotAValidKey', broken]) {
    reject(
      { ...PUBLIC_KEYS, accountXpubColored: bad },
      /accountXpubColored is not a valid tpub/
    );
  }
  assert.throws(
    () =>
      new RgbLibRn(
        { ...params, network: 'mainnet' },
        { ...PUBLIC_KEYS, accountXpubVanilla: 'xpubNotAValidKey' },
        () => native
      ),
    /accountXpubVanilla is not a valid xpub/
  );
  // A real mainnet xpub is accepted on mainnet.
  new RgbLibRn(
    { ...params, network: 'mainnet' },
    {
      accountXpubVanilla: testKey(1, MAINNET_VERSIONS).publicExtendedKey,
      accountXpubColored: testKey(2, MAINNET_VERSIONS).publicExtendedKey,
      masterFingerprint: 'abcdef12',
    },
    () => native
  );
});

test('a watch-only wallet reports burn unavailable and refuses it before native', async () => {
  const { native, calls } = fixture();
  const wallet = new RgbLibRn(params, PUBLIC_KEYS, () => native);
  await wallet.init();
  await wallet.unlock(config);
  const caps = await wallet.getBfaCapabilities();
  assert.equal(caps.burn, false);
  assert.equal(caps.consignment, true);
  await assert.rejects(wallet.burn(burnParams), code('UNSUPPORTED_CAPABILITY'));
  assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'burn'));
  // The same wallet with a mnemonic can burn.
  const signing = new RgbLibRn(
    params,
    { mnemonic: 'words', ...PUBLIC_KEYS },
    () => fixture().native
  );
  await signing.init();
  assert.equal((await signing.getBfaCapabilities()).burn, true);
  await signing.dispose();
  await wallet.dispose();
});

test('watch-only signing failures map to UNSUPPORTED_CAPABILITY', () => {
  const error = toBackendError(
    Object.assign(new Error('Invalid operation for a watch only wallet'), {
      code: 'RGB_LIB_WatchOnly',
    }),
    'sendBtc'
  );
  assert.equal(error.code, 'UNSUPPORTED_CAPABILITY');
  assert.equal(error.operation, 'sendBtc');
  assert.match(error.message, /watch-only/);
});

// Review follow-ups (docs/01-contract-rgb-lib.md §11).
const calledNames = (calls) => calls.map((c) => (Array.isArray(c) ? c[0] : c));

test('work accepted during an init whose cleanup fails never uses the retained handle', async () => {
  let closes = 0;
  const { wallet, calls } = utexoFixture({
    async getWalletIdentity() {
      // Wrong network: identity validation fails after the open.
      return {
        id: 'identity',
        network: 'regtest',
        masterFingerprint: 'f',
        reuseAddresses: false,
        reuseColoredAddresses: false,
      };
    },
    async closeWallet(h) {
      calls.push(['close', h]);
      if (++closes === 1) throw new Error('close failed');
    },
  });
  const init = wallet.init();
  const send = wallet.sendBtc({ address: 'btc', amount: 1 });
  // The cleanup failure is what init reports; the handle stays owned.
  await assert.rejects(init, /close failed/);
  await assert.rejects(send, (error) => {
    assert.equal(error.code, 'WALLET_STOPPING');
    assert.equal(error.operation, 'sendBtc');
    return true;
  });
  assert.ok(!calledNames(calls).includes('online'));
  assert.ok(!calledNames(calls).includes('btc'));
  // Cleanup can still be retried, and it clears the failed state.
  await wallet.shutdown();
  assert.equal(closes, 2);
  await assert.rejects(wallet.init(), code('WALLET_CONFIG_MISMATCH'));
});

test('shutdown in the same turn as reinit(config) waits for the whole restart', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  await wallet.shutdown();
  calls.length = 0;
  const restart = wallet.reinit(config);
  const close = wallet.shutdown();
  await restart;
  await close;
  const names = calledNames(calls);
  for (const name of ['open', 'online', 'close'])
    assert.equal(names.filter((n) => n === name).length, 1, name);
  assert.ok(names.indexOf('open') < names.indexOf('online'));
  assert.ok(names.indexOf('online') < names.indexOf('close'));
  assert.equal(wallet.isDisposed(), false);
});

test('malformed arguments reject as INVALID_PARAMS and never throw synchronously', async () => {
  const { wallet, calls } = fixture();
  await wallet.init();
  await wallet.unlock(config);
  const before = calls.length;
  const getterError = new Error('getter failed');
  const throwing = {
    get address() {
      throw getterError;
    },
    amount: 1,
  };
  for (const [operation, call] of [
    ['decodeRGBInvoice', () => wallet.decodeRGBInvoice(null)],
    ['onchainReceive', () => wallet.onchainReceive(null)],
    ['sendBtc', () => wallet.sendBtc(null)],
    ['sendBtc', () => wallet.sendBtc(throwing)],
  ]) {
    let pending;
    assert.doesNotThrow(() => {
      pending = call();
    }, operation);
    assert.ok(pending instanceof Promise, operation);
    await assert.rejects(pending, publicError('INVALID_PARAMS', operation));
  }
  await assert.rejects(wallet.sendBtc(throwing), (error) => {
    assert.equal(error.cause, getterError);
    return true;
  });
  assert.equal(calls.length, before);
  await wallet.dispose();
});

test('aliases normalize once under their own name and keep the native cause', async () => {
  const cause = Object.assign(new Error('Invalid asset'), {
    code: 'RGB_LIB_InvalidAssetId',
  });
  const { wallet } = fixture({
    async listTransfers() {
      throw cause;
    },
    async refresh() {
      throw cause;
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  for (const [operation, call] of [
    ['listOnchainTransfers', () => wallet.listOnchainTransfers()],
    ['listTransfers', () => wallet.listTransfers()],
    ['refreshWallet', () => wallet.refreshWallet()],
    ['refresh', () => wallet.refresh()],
  ]) {
    await assert.rejects(call(), (error) => {
      publicError('INVALID_PARAMS', operation)(error);
      assert.equal(error.cause, cause);
      return true;
    });
  }
  await wallet.dispose();
});

test('a foreign error renamed to the public operation is kept whole as the cause', async () => {
  const inner = new Error('inner');
  const foreign = Object.assign(new Error('from another copy'), {
    code: 'UNSUPPORTED_CAPABILITY',
    operation: 'bridgeGetAddress',
    protocol: 'RGB_L1',
    cause: inner,
    detail: 'extra',
  });
  const { wallet } = fixture({
    async getAddress() {
      throw foreign;
    },
  });
  await wallet.init();
  await assert.rejects(wallet.getAddress(), (error) => {
    publicError('UNSUPPORTED_CAPABILITY', 'getAddress')(error);
    assert.equal(error.cause, foreign);
    assert.equal(error.cause.detail, 'extra');
    assert.equal(foreign.operation, 'bridgeGetAddress');
    return true;
  });
  await wallet.dispose();
});

test('a key source rejecting with a non-Error value keeps it as the cause', async () => {
  const rejection = { reason: 'locked' };
  const wallet = new RgbLibRn(
    params,
    {
      async getMnemonic() {
        throw rejection;
      },
    },
    () => fixture().native
  );
  await assert.rejects(wallet.init(), (error) => {
    publicError('KEYS_UNAVAILABLE', 'init')(error);
    assert.equal(error.cause.rejection, rejection);
    return true;
  });
});

test('consignment lookup reports the argument that is invalid', async () => {
  // The engine uses core's check; this pins the engine's dependency on it.
  const { validateConsignmentLookup } = await import('@utexo/rgb-sdk-core');
  const assetId = 'rgb:asset';
  const txid = 'a'.repeat(64);
  for (const [args, field] of [
    [['bad', txid], 'assetId'],
    [[assetId, 'bad'], 'txid'],
  ]) {
    assert.throws(
      () => validateConsignmentLookup(...args),
      (error) => {
        assert.equal(error.code, 'VALIDATION_ERROR');
        assert.equal(error.field, field);
        return true;
      }
    );
  }
});

// Second review round (docs §12).
test('a config getter that calls shutdown() cannot slip between admission and tracking', async () => {
  const reentrant = (wallet) => {
    let fired = false;
    return {
      ...config,
      get indexerUrl() {
        if (!fired) {
          fired = true;
          void wallet.shutdown();
        }
        return config.indexerUrl;
      },
    };
  };
  {
    const { wallet, calls } = fixture();
    await wallet.init();
    await assert.rejects(
      wallet.unlock(reentrant(wallet)),
      publicError('WALLET_STOPPING', 'unlock')
    );
    assert.ok(!calledNames(calls).includes('online'));
  }
  {
    const { wallet, calls } = fixture();
    await wallet.init();
    await wallet.shutdown();
    calls.length = 0;
    await assert.rejects(
      wallet.reinit(reentrant(wallet)),
      publicError('WALLET_STOPPING', 'reinit')
    );
    assert.ok(!calledNames(calls).includes('open'));
  }
});

test('throwing config and option getters are INVALID_PARAMS and run before any connect', async () => {
  const getterError = new Error('getter failed');
  const throwingConfig = {
    ...config,
    get indexerUrl() {
      throw getterError;
    },
  };
  const { wallet, calls } = fixture();
  await wallet.init();
  for (const [operation, call] of [
    ['unlock', () => wallet.unlock(throwingConfig)],
    ['reinit', () => wallet.reinit(throwingConfig)],
  ]) {
    await assert.rejects(call(), (error) => {
      publicError('INVALID_PARAMS', operation)(error);
      assert.equal(error.cause, getterError);
      return true;
    });
  }
  await wallet.dispose();
  // An offline wallet that would connect lazily rejects before connecting.
  const offline = utexoFixture();
  await offline.wallet.init();
  await assert.rejects(
    offline.wallet.getBtcBalance({
      get skipSync() {
        throw getterError;
      },
    }),
    (error) => {
      publicError('INVALID_PARAMS', 'getBtcBalance')(error);
      assert.equal(error.cause, getterError);
      return true;
    }
  );
  assert.equal(onlineCalls(offline.calls).length, 0);
  // null still means "no options".
  await offline.wallet.listAssets(null);
  await offline.wallet.dispose();
  assert.ok(!calledNames(calls).includes('online'));
});

test('a foreign error with another protocol is rewrapped as RGB_L1', async () => {
  const foreign = Object.freeze(
    Object.assign(new Error('lightning'), {
      code: 'NATIVE_ERROR',
      operation: 'getAddress',
      protocol: 'RGB_LN',
    })
  );
  const { wallet } = fixture({
    async getAddress() {
      throw foreign;
    },
  });
  await wallet.init();
  await assert.rejects(wallet.getAddress(), (error) => {
    assert.notEqual(error, foreign);
    publicError('NATIVE_ERROR', 'getAddress')(error);
    assert.equal(error.cause, foreign);
    return true;
  });
  await wallet.dispose();
});

// Small fixes (docs §13).
const utexoParams = { ...params, network: 'utexo' };
const signetIdentity = {
  async getWalletIdentity() {
    return {
      id: 'identity',
      network: 'signet',
      masterFingerprint: 'f',
      reuseAddresses: false,
      reuseColoredAddresses: false,
    };
  },
  // A utexo wallet's invoices are signet ones (see toNativeNetwork).
  async decodeInvoice() {
    return {
      ...nativeInvoice('signet'),
      assetId: 'rgb:asset',
      assetSchema: 'Nia',
      transportEndpoints: ['rpc://proxy'],
    };
  },
};

test('the facade has no messageSigning carrier and reports canSignTransactions', () => {
  const signing = fixture().wallet;
  assert.equal('messageSigning' in signing, false);
  assert.equal(signing.capabilities.canSignTransactions, true);
  const watchOnly = new RgbLibRn(params, PUBLIC_KEYS, () => fixture().native);
  assert.equal(watchOnly.capabilities.canSignTransactions, false);
});

test('reinit on an active session rejects with WALLET_INVALID_STATE', async () => {
  const { wallet } = fixture();
  await wallet.init();
  await assert.rejects(
    wallet.reinit(config),
    publicError('WALLET_INVALID_STATE', 'reinit')
  );
  await wallet.dispose();
});

test('onchainSend refuses skipSync: true before connecting and passes false otherwise', async () => {
  const { native, calls } = fixture(signetIdentity);
  const wallet = new RgbLibRn(utexoParams, fixture().keys, () => native);
  await wallet.init();
  const send = { invoice: 'rgb:invoice', amount: 1, feeRate: 1 };
  await assert.rejects(
    wallet.onchainSend({ ...send, skipSync: true }),
    publicError('UNSUPPORTED_CAPABILITY', 'onchainSend')
  );
  assert.equal(onlineCalls(calls).length, 0);
  await wallet.onchainSend({ ...send, skipSync: false });
  const sent = calls.find((c) => Array.isArray(c) && c[0] === 'send');
  assert.equal(sent[10], false);
  await wallet.dispose();
});

test('a watch-only wallet refuses signing operations before connecting or calling native', async () => {
  const { native, calls } = fixture({
    ...signetIdentity,
    async getBtcBalance() {
      const zero = { settled: '0', future: '0', spendable: '0' };
      return { vanilla: zero, colored: zero };
    },
  });
  const wallet = new RgbLibRn(utexoParams, PUBLIC_KEYS, () => native);
  await wallet.init();
  const before = calls.length;
  for (const [operation, call] of [
    ['sendBtc', () => wallet.sendBtc({ address: 'btc', amount: 1 })],
    ['createUtxos', () => wallet.createUtxos({})],
    ['onchainSend', () => wallet.onchainSend({ invoice: 'rgb:invoice' })],
    [
      'drainTo',
      () => wallet.drainTo({ address: 'btc', feeRate: 1, destroyAssets: true }),
    ],
    [
      'inflate',
      () => wallet.inflate({ assetId, inflationAmounts: [1], feeRate: 1 }),
    ],
    ['burn', () => wallet.burn(burnParams)],
  ]) {
    await assert.rejects(
      call(),
      publicError('UNSUPPORTED_CAPABILITY', operation)
    );
  }
  assert.equal(calls.length, before);
  // Reads still work and connect lazily as before.
  await wallet.getBtcBalance();
  assert.equal(onlineCalls(calls).length, 1);
  await wallet.dispose();
});

test('receive and send arguments are validated before the lazy connect', async () => {
  const { native, calls } = fixture(signetIdentity);
  const wallet = new RgbLibRn(utexoParams, fixture().keys, () => native);
  await wallet.init();
  for (const [operation, call] of [
    ['blindReceive', () => wallet.blindReceive({ assignmentKind: 'Nope' })],
    ['witnessReceive', () => wallet.witnessReceive({ durationSeconds: 0 })],
    ['sendBtc', () => wallet.sendBtc({ address: 'btc', amount: -1 })],
    [
      'onchainSend',
      () => wallet.onchainSend({ invoice: 'rgb:invoice', minConfirmations: 0 }),
    ],
    ['failTransfers', () => wallet.failTransfers({ batchTransferIdx: 0 })],
  ]) {
    await assert.rejects(call(), (error) => {
      assert.equal(error.operation, operation);
      assert.ok(
        [
          'INVALID_PARAMS',
          // integer() reports out-of-range numbers as INVALID_CONFIG.
          'INVALID_CONFIG',
          'INVALID_AMOUNT',
        ].includes(error.code),
        `${operation}: ${error.code}`
      );
      return true;
    });
  }
  assert.equal(onlineCalls(calls).length, 0);
  await wallet.dispose();
});

// Cleanup states (docs §5 #7, §14).
const failingClose = (failures, calls) => {
  let attempts = 0;
  return {
    get attempts() {
      return attempts;
    },
    async closeWallet(h) {
      calls?.push(['close', h]);
      if (++attempts <= failures) throw new Error(`close failed ${attempts}`);
    },
  };
};
const wrongNetwork = {
  async getWalletIdentity() {
    return {
      id: 'identity',
      network: 'signet',
      masterFingerprint: 'f',
      reuseAddresses: false,
      reuseColoredAddresses: false,
    };
  },
};

test('failed init with failed cleanup keeps both errors; destroy() retries and finishes', async () => {
  const close = failingClose(1);
  const { wallet } = fixture({
    ...wrongNetwork,
    closeWallet: (h) => close.closeWallet(h),
  });
  await assert.rejects(wallet.init(), (error) => {
    publicError('WALLET_STOPPING', 'init')(error);
    assert.match(error.message, /does not match the profile/);
    assert.match(error.message, /close failed 1/);
    assert.equal(error.cause.error.code, 'WALLET_CONFIG_MISMATCH');
    assert.equal(error.cause.cleanupError.message, 'close failed 1');
    return true;
  });
  assert.equal(wallet.isDisposed(), false);
  await assert.rejects(wallet.getAddress(), code('WALLET_STOPPING'));
  await assert.rejects(wallet.init(), code('WALLET_STOPPING'));
  await wallet.destroy();
  assert.equal(close.attempts, 2);
  assert.equal(wallet.isDisposed(), true);
  await assert.rejects(wallet.init(), code('WALLET_DISPOSED'));
});

test('failed init with successful cleanup can be retried at once', async () => {
  let mismatch = true;
  const { wallet, calls } = fixture({
    async getWalletIdentity() {
      return {
        id: 'identity',
        network: mismatch ? 'signet' : 'regtest',
        masterFingerprint: 'f',
        reuseAddresses: false,
        reuseColoredAddresses: false,
      };
    },
  });
  await assert.rejects(wallet.init(), code('WALLET_CONFIG_MISMATCH'));
  assert.equal(wallet.isDisposed(), false);
  mismatch = false;
  await wallet.init();
  assert.equal(await wallet.getAddress(), 'address');
  assert.equal(calledNames(calls).filter((n) => n === 'open').length, 2);
  assert.equal(calledNames(calls).filter((n) => n === 'close').length, 1);
  await wallet.dispose();
});

test('a failed destroy reports WALLET_DISPOSED for new work and can be retried', async () => {
  const close = failingClose(1);
  const { wallet } = fixture({ closeWallet: (h) => close.closeWallet(h) });
  await wallet.init();
  await assert.rejects(wallet.destroy(), /close failed 1/);
  assert.equal(wallet.isDisposed(), false);
  await assert.rejects(wallet.getAddress(), code('WALLET_DISPOSED'));
  // A shutdown after a failed destroy keeps the terminal intent.
  await wallet.shutdown();
  assert.equal(close.attempts, 2);
  assert.equal(wallet.isDisposed(), true);
  await assert.rejects(wallet.reinit(), code('WALLET_DISPOSED'));
});

test('a failed shutdown keeps WALLET_STOPPING until a retry succeeds, then reopens', async () => {
  const close = failingClose(2);
  const { wallet } = fixture({ closeWallet: (h) => close.closeWallet(h) });
  await wallet.init();
  await assert.rejects(wallet.shutdown(), /close failed 1/);
  await assert.rejects(wallet.shutdown(), /close failed 2/);
  await assert.rejects(wallet.getAddress(), code('WALLET_STOPPING'));
  await wallet.shutdown();
  assert.equal(close.attempts, 3);
  assert.equal(wallet.isDisposed(), false);
  await wallet.reinit();
  assert.equal(await wallet.getAddress(), 'address');
  await wallet.dispose();
});

test('rgb-lib getReceivedMint maps the checked mint and refreshes incoming only on request', async () => {
  const seen = [];
  const mint = {
    assetId: 'rgb:bfa',
    opid: 'a'.repeat(64),
    lockId: 'b'.repeat(64),
    amount: '18446744073709551615',
    beforeBlock: '9007199254740993',
    evmChainId: '9007199254740993',
    bridgeContract: `0x${'c'.repeat(40)}`,
  };
  let result = mint;
  const { wallet } = publicWalletFixture({
    getReceivedMint: async (...args) => {
      seen.push(args.slice(1));
      return result;
    },
  });
  await wallet.init();
  await wallet.unlock(config);

  assert.deepEqual(await wallet.getReceivedMint('bcrt:utxob:rid'), {
    ...mint,
    amount: 18446744073709551615n,
  });
  result = null;
  assert.equal(
    await wallet.getReceivedMint('bcrt:utxob:rid', { refreshIncoming: true }),
    undefined
  );
  result = undefined;
  assert.equal(await wallet.getReceivedMint('bcrt:utxob:rid'), undefined);
  assert.deepEqual(seen, [
    ['bcrt:utxob:rid', false],
    ['bcrt:utxob:rid', true],
    ['bcrt:utxob:rid', false],
  ]);
  await assert.rejects(wallet.getReceivedMint(''), /recipientId/);
  result = { ...mint, amount: '18446744073709551616' };
  await assert.rejects(
    wallet.getReceivedMint('bcrt:utxob:rid'),
    code('INVALID_NATIVE_RESPONSE')
  );
  assert.equal(seen.length, 4);
});

// ── prepare, approve, submit ────────────────────────────────────────────────

/** A PSBT with one input of `inputSat` paying to `script`, one output of `outputSat`. */
function buildPsbt({ inputSat = 10_000n, outputSat = 9_000n, script } = {}) {
  const u64le = (n) => {
    const out = Buffer.alloc(8);
    out.writeBigUInt64LE(n);
    return out;
  };
  const taproot = Buffer.concat([
    Buffer.from([0x51, 0x20]),
    Buffer.alloc(32, 7),
  ]);
  const spk = script ?? taproot;
  const outScript = Buffer.concat([Buffer.from([spk.length]), spk]);
  const tx = Buffer.concat([
    Buffer.from([2, 0, 0, 0, 1]),
    Buffer.alloc(36, 9),
    Buffer.from([0, 0xff, 0xff, 0xff, 0xff, 1]),
    u64le(outputSat),
    outScript,
    Buffer.alloc(4),
  ]);
  const utxo = Buffer.concat([u64le(inputSat), outScript]);
  const psbt = Buffer.concat([
    Buffer.from([0x70, 0x73, 0x62, 0x74, 0xff, 1, 0]),
    tx.length < 0xfd
      ? Buffer.from([tx.length])
      : Buffer.from([0xfd, tx.length & 0xff, tx.length >> 8]),
    tx,
    Buffer.from([0, 1, 1, utxo.length]),
    utxo,
    Buffer.from([0, 0]),
  ]).toString('base64');
  const hash = (data) => createHash('sha256').update(data).digest();
  return {
    psbt,
    txid: hash(hash(tx)).reverse().toString('hex'),
    size: tx.length,
  };
}
const BUILT = buildPsbt();
const nativeTransfer = (overrides = {}) => ({
  idx: 1,
  batchTransferIdx: 21,
  createdAt: '1',
  updatedAt: '2',
  status: 'WaitingConfirmations',
  requestedAssignment: null,
  assignments: [],
  kind: 'Burn',
  txid: BUILT.txid,
  recipientId: null,
  receiveUtxo: null,
  changeUtxos: [],
  expiration: null,
  transportEndpoints: [],
  invoiceString: null,
  consignmentPath: null,
  ...overrides,
});
const cannotEnd = () =>
  Object.assign(new Error('Transfer cannot be ended'), {
    code: 'RGB_LIB_CannotEndTransfer',
  });

async function beginEndWallet(overrides = {}) {
  const f = fixture({
    async burnBegin(...args) {
      f.calls.push(['burnBegin', ...args]);
      return { psbt: BUILT.psbt, batchTransferIdx: 21 };
    },
    async burnEnd(...args) {
      f.calls.push(['burnEnd', ...args]);
      return { txid: BUILT.txid, batchTransferIdx: 21, entropy: '1' };
    },
    async listTransfers() {
      return [nativeTransfer()];
    },
    ...overrides,
  });
  await f.wallet.init();
  await f.wallet.goOnline(config);
  return f;
}

test('both carriers are present on a signing wallet; a watch-only wallet can only prepare and submit', async () => {
  const { wallet, native } = fixture();
  assert.deepEqual(
    {
      psbt: wallet.capabilities.psbtSigning,
      flows: wallet.capabilities.beginEndFlows,
    },
    { psbt: true, flows: true }
  );
  const watchOnly = new RgbLibRn(params, PUBLIC_KEYS, () => native);
  assert.equal(watchOnly.psbt, undefined);
  assert.equal(watchOnly.capabilities.psbtSigning, false);
  assert.equal(watchOnly.capabilities.beginEndFlows, true);
  assert.equal(typeof watchOnly.beginEnd.burnBegin, 'function');
});

test('burnBegin returns the PSBT, txid, exact fee and batch; the atomic burn stays separate', async () => {
  const { wallet, calls } = await beginEndWallet();
  const begun = await wallet.beginEnd.burnBegin(burnParams);
  const vbytes = Math.ceil((BUILT.size * 4 + 2 + 66) / 4);
  assert.deepEqual(begun, {
    psbt: BUILT.psbt,
    batchTransferIdx: 21,
    txid: BUILT.txid,
    fee: 1000,
    vbytes,
    feeRate: 1000 / vbytes,
  });
  assert.deepEqual(
    calls.find((c) => c[0] === 'burnBegin'),
    [
      'burnBegin',
      'handle-1',
      assetId,
      burnParams.amount,
      burnParams.burnRecipient,
      '3',
      1,
    ]
  );
  assert.ok(!calls.some((c) => c[0] === 'burn'));
  await wallet.burn(burnParams);
  assert.ok(calls.some((c) => c[0] === 'burn'));
  await wallet.dispose();
});

test('burnBegin refuses a native result without a batch', async () => {
  const { wallet } = await beginEndWallet({
    async burnBegin() {
      return { psbt: BUILT.psbt, batchTransferIdx: null };
    },
  });
  await assert.rejects(
    wallet.beginEnd.burnBegin(burnParams),
    code('INVALID_NATIVE_RESPONSE')
  );
  await wallet.dispose();
});

test('burnEnd returns the native entropy as a bigint', async () => {
  const { wallet } = await beginEndWallet();
  assert.deepEqual(await wallet.beginEnd.burnEnd({ signedPsbt: BUILT.psbt }), {
    txid: BUILT.txid,
    batchTransferIdx: 21,
    entropy: 1n,
  });
  await wallet.dispose();
});

for (const status of [
  'WaitingCounterparty',
  'WaitingBroadcast',
  'WaitingConfirmations',
  'Settled',
]) {
  test(`a repeated end resolves when history shows the same burn as ${status}`, async () => {
    const { wallet } = await beginEndWallet({
      async burnEnd() {
        throw cannotEnd();
      },
      async listTransfers(handle, assetFilter, txid) {
        assert.deepEqual(
          [handle, assetFilter, txid],
          ['handle-1', null, BUILT.txid]
        );
        return [nativeTransfer({ status })];
      },
    });
    assert.deepEqual(
      await wallet.beginEnd.burnEnd({ signedPsbt: BUILT.psbt }),
      {
        txid: BUILT.txid,
        batchTransferIdx: 21,
      }
    );
    await wallet.dispose();
  });
}

for (const [name, transfer] of [
  ['failed', { status: 'Failed' }],
  ['still initiated', { status: 'Initiated' }],
  ['of another kind', { kind: 'Send' }],
  ['of another txid', { txid: 'c'.repeat(64) }],
]) {
  test(`a repeated end keeps the error when the transfer is ${name}`, async () => {
    const failure = cannotEnd();
    const { wallet } = await beginEndWallet({
      async burnEnd() {
        throw failure;
      },
      async listTransfers() {
        return [nativeTransfer(transfer)];
      },
    });
    await assert.rejects(
      wallet.beginEnd.burnEnd({ signedPsbt: BUILT.psbt }),
      (error) => error.cause === failure && error.operation === 'burnEnd'
    );
    await wallet.dispose();
  });
}

for (const [name, transfers, failed, expected] of [
  [
    'releases its inputs',
    [
      nativeTransfer({
        kind: 'Send',
        status: 'Initiated',
        batchTransferIdx: 5,
      }),
    ],
    true,
    /its inputs were released/,
  ],
  [
    'says to call failTransfers when nothing was released',
    [
      nativeTransfer({
        kind: 'Send',
        status: 'Initiated',
        batchTransferIdx: 5,
      }),
    ],
    false,
    /failTransfers\(\{ batchTransferIdx: 5 \}\)/,
  ],
  [
    'reports nothing reserved',
    [nativeTransfer({ kind: 'Send', status: 'Failed', batchTransferIdx: 5 })],
    undefined,
    /nothing was reserved/,
  ],
]) {
  test(`a cancelled send end is SEND_CANCELLED and ${name}`, async () => {
    const failure = Object.assign(new Error('Send cancelled'), {
      code: 'RGB_LIB_SendCancelled',
    });
    const failCalls = [];
    const { wallet } = await beginEndWallet({
      async sendEnd() {
        throw failure;
      },
      async listTransfers() {
        return transfers;
      },
      async failTransfers(...args) {
        failCalls.push(args);
        return failed;
      },
    });
    await assert.rejects(
      wallet.beginEnd.onchainSendEnd({ signedPsbt: BUILT.psbt }),
      (error) =>
        error.code === 'SEND_CANCELLED' &&
        error.operation === 'onchainSendEnd' &&
        error.cause?.cause === failure &&
        expected.test(error.message)
    );
    assert.deepEqual(
      failCalls,
      failed === undefined ? [] : [['handle-1', 5, false, true]]
    );
    await wallet.dispose();
  });
}

test('only CannotEndTransfer looks at the history', async () => {
  let listed = 0;
  const { wallet } = await beginEndWallet({
    async burnEnd() {
      throw Object.assign(new Error('offline'), { code: 'RGB_LIB_Network' });
    },
    async listTransfers() {
      listed += 1;
      return [nativeTransfer()];
    },
  });
  await assert.rejects(
    wallet.beginEnd.burnEnd({ signedPsbt: BUILT.psbt }),
    /offline/
  );
  assert.equal(listed, 0);
  await wallet.dispose();
});

test('send and inflate recover under their own transfer kinds', async () => {
  const { wallet } = await beginEndWallet({
    async sendEnd() {
      throw cannotEnd();
    },
    async inflateEnd() {
      throw cannotEnd();
    },
    async listTransfers() {
      return [
        nativeTransfer({ kind: 'Send', batchTransferIdx: 5 }),
        nativeTransfer({ kind: 'Inflation', batchTransferIdx: 6 }),
      ];
    },
  });
  const signed = { signedPsbt: BUILT.psbt };
  assert.equal(
    (await wallet.beginEnd.onchainSendEnd(signed)).batchTransferIdx,
    5
  );
  assert.equal((await wallet.beginEnd.inflateEnd(signed)).batchTransferIdx, 6);
  await wallet.dispose();
});

test('begin steps send their positional arguments and never a dry run', async () => {
  const seen = {};
  const record = (name, result) =>
    async function (...args) {
      seen[name] = args;
      return result;
    };
  const { wallet } = await beginEndWallet({
    createUtxosBegin: record('createUtxosBegin', 'p1'),
    createUtxosEnd: record('createUtxosEnd', 4),
    sendBtcBegin: record('sendBtcBegin', 'p2'),
    sendBtcEnd: record('sendBtcEnd', 'txid'),
    sendBegin: record('sendBegin', { psbt: 'p3', batchTransferIdx: 3 }),
    inflateBegin: record('inflateBegin', 'p4'),
    async decodeInvoice() {
      return {
        ...nativeInvoice('regtest'),
        assetId,
        assetSchema: 'Nia',
        transportEndpoints: ['rpc://proxy'],
      };
    },
  });
  const flows = wallet.beginEnd;
  assert.equal(
    await flows.createUtxosBegin({
      upTo: false,
      num: 2,
      size: 1000,
      feeRate: 3,
    }),
    'p1'
  );
  assert.deepEqual(seen.createUtxosBegin, [
    'handle-1',
    false,
    2,
    1000,
    '3',
    false,
  ]);
  assert.equal(await flows.createUtxosEnd({ signedPsbt: BUILT.psbt }), 4);
  assert.deepEqual(seen.createUtxosEnd, ['handle-1', BUILT.psbt]);
  assert.equal(
    await flows.sendBtcBegin({
      address: 'addr',
      amount: 7,
      feeRate: 2,
      skipSync: true,
    }),
    'p2'
  );
  assert.deepEqual(seen.sendBtcBegin, ['handle-1', 'addr', '7', '2', true]);
  assert.equal(await flows.sendBtcEnd({ signedPsbt: BUILT.psbt }), 'txid');
  assert.deepEqual(
    await flows.onchainSendBegin({
      invoice: 'inv',
      assetId,
      amount: 9,
      feeRate: 2,
    }),
    { psbt: 'p3', batchTransferIdx: 3 }
  );
  assert.deepEqual(seen.sendBegin, [
    'handle-1',
    'inv',
    assetId,
    '9',
    null,
    null,
    false,
    '2',
    1,
    'rpc://localhost:3001/json-rpc',
  ]);
  assert.equal(
    await flows.inflateBegin({ assetId, inflationAmounts: [5], feeRate: 2 }),
    'p4'
  );
  assert.deepEqual(seen.inflateBegin, ['handle-1', assetId, ['5'], '2', 1]);
  await wallet.dispose();
});

const PENDING_TXID = 'ab'.repeat(32);

test('pending vanilla transactions are listed and aborted offline, watch-only too', async () => {
  const seen = [];
  const overrides = {
    async listPendingVanillaTxs(...args) {
      seen.push(['list', ...args]);
      return ['CreateUtxos', 'SendBtc', 'Drain'].map((type) => ({
        txid: PENDING_TXID,
        type,
      }));
    },
    async abortPendingVanillaTx(...args) {
      seen.push(['abort', ...args]);
      return null;
    },
  };
  for (const watchOnly of [false, true]) {
    seen.length = 0;
    const { wallet: signing, native, calls } = fixture(overrides);
    const wallet = watchOnly
      ? new RgbLibRn(params, PUBLIC_KEYS, () => native)
      : signing;
    await wallet.init();
    assert.deepEqual(await wallet.beginEnd.listPendingVanillaTxs(), [
      { txid: PENDING_TXID, type: 'CreateUtxos' },
      { txid: PENDING_TXID, type: 'SendBtc' },
      { txid: PENDING_TXID, type: 'Drain' },
    ]);
    assert.equal(
      await wallet.beginEnd.abortPendingVanillaTx(PENDING_TXID.toUpperCase()),
      undefined
    );
    assert.deepEqual(seen, [
      ['list', 'handle-1'],
      ['abort', 'handle-1', PENDING_TXID],
    ]);
    assert.ok(!calls.some((c) => c[0] === 'goOnline'));
    await wallet.dispose();
  }
});

test('abortPendingVanillaTx refuses a bad txid before native and keeps the rgb-lib error', async () => {
  let aborts = 0;
  const { wallet } = fixture({
    async abortPendingVanillaTx() {
      aborts += 1;
      throw Object.assign(new Error('Pending vanilla TX cannot be aborted'), {
        code: 'RGB_LIB_CannotAbortPendingVanillaTx',
      });
    },
    async listPendingVanillaTxs() {
      return [{ txid: PENDING_TXID, type: 'Unknown' }];
    },
  });
  await assert.rejects(
    wallet.beginEnd.abortPendingVanillaTx(PENDING_TXID),
    code('WALLET_NOT_INITIALIZED')
  );
  await wallet.init();
  for (const txid of [undefined, null, 1, '', 'ab', `${PENDING_TXID}0`])
    await assert.rejects(
      wallet.beginEnd.abortPendingVanillaTx(txid),
      code('INVALID_PARAMS')
    );
  assert.equal(aborts, 0);
  await assert.rejects(
    wallet.beginEnd.abortPendingVanillaTx(PENDING_TXID),
    (error) => {
      assert.equal(error.code, 'NATIVE_ERROR');
      assert.equal(error.operation, 'abortPendingVanillaTx');
      assert.equal(error.cause.code, 'RGB_LIB_CannotAbortPendingVanillaTx');
      return true;
    }
  );
  assert.equal(aborts, 1);
  await assert.rejects(
    wallet.beginEnd.listPendingVanillaTxs(),
    code('INVALID_NATIVE_RESPONSE')
  );
  await wallet.dispose();
});

test('skipSync: true is refused where rgb-lib cannot honor it, before native', async () => {
  const { wallet, calls } = await beginEndWallet();
  const before = calls.length;
  const signed = { signedPsbt: BUILT.psbt, skipSync: true };
  for (const call of [
    () => wallet.beginEnd.createUtxosEnd(signed),
    () => wallet.beginEnd.sendBtcEnd(signed),
    () => wallet.beginEnd.onchainSendEnd(signed),
    () => wallet.beginEnd.onchainSendBegin({ invoice: 'inv', skipSync: true }),
  ])
    await assert.rejects(call(), code('UNSUPPORTED_CAPABILITY'));
  assert.equal(calls.length, before);
  await wallet.dispose();
});

test('a malformed signed PSBT is refused before any end step reaches native', async () => {
  const { wallet, calls } = await beginEndWallet();
  for (const signedPsbt of [undefined, '', 'not base64!', 'AAAA'])
    await assert.rejects(
      wallet.beginEnd.burnEnd({ signedPsbt }),
      code('INVALID_PARAMS')
    );
  assert.ok(!calls.some((c) => c[0] === 'burnEnd'));
  await wallet.dispose();
});

test('signPsbt signs with the wallet keys and never echoes a mnemonic argument', async () => {
  const secret = 'abandon abandon abandon';
  const seen = [];
  const { wallet } = await beginEndWallet({
    async signPsbt(...args) {
      seen.push(args);
      return BUILT.psbt;
    },
  });
  assert.equal(await wallet.psbt.signPsbt(BUILT.psbt), BUILT.psbt);
  assert.deepEqual(seen, [['handle-1', BUILT.psbt]]);
  await assert.rejects(wallet.psbt.signPsbt(BUILT.psbt, secret), (error) => {
    assert.equal(error.code, 'INVALID_PARAMS');
    assert.ok(!error.message.includes(secret));
    return true;
  });
  await assert.rejects(wallet.psbt.signPsbt('AAAA'), code('INVALID_PARAMS'));
  assert.equal(seen.length, 1);
  await wallet.dispose();
});

test('estimateFee reads Taproot and P2WPKH inputs and refuses others', async () => {
  const { wallet } = fixture();
  const taproot = await wallet.psbt.estimateFee(BUILT.psbt);
  assert.equal(taproot.fee, 1000);
  const p2wpkh = buildPsbt({
    script: Buffer.concat([Buffer.from([0x00, 0x14]), Buffer.alloc(20, 3)]),
  });
  assert.deepEqual(await wallet.psbt.estimateFee(p2wpkh.psbt), {
    fee: 1000,
    vbytes: Math.ceil((p2wpkh.size * 4 + 2 + 108) / 4),
    feeRate: 1000 / Math.ceil((p2wpkh.size * 4 + 2 + 108) / 4),
  });
  const p2sh = buildPsbt({
    script: Buffer.concat([
      Buffer.from([0xa9, 0x14]),
      Buffer.alloc(20),
      Buffer.from([0x87]),
    ]),
  });
  await assert.rejects(wallet.psbt.estimateFee(p2sh.psbt), (error) => {
    assert.equal(error.code, 'INVALID_PARAMS');
    assert.equal(error.operation, 'estimateFee');
    return true;
  });
  await assert.rejects(
    wallet.psbt.estimateFee(buildPsbt({ outputSat: 20_000n }).psbt),
    /outputs exceed/
  );
});

// ── allowRecklessSchemas on mainnet ─────────────────────────────────────────

/** A wallet on `network` whose native identity matches it. */
function networkFixture(network, walletParams = {}, overrides = {}) {
  return publicWalletFixture(
    {
      async getWalletIdentity() {
        return {
          id: 'identity',
          network: network === 'utexo' ? 'signet' : network,
          masterFingerprint: 'abc12345',
          reuseAddresses: false,
          reuseColoredAddresses: false,
        };
      },
      ...overrides,
    },
    { ...params, network, ...walletParams }
  );
}
const openArgs = (calls) => {
  const open = calls.find((c) => Array.isArray(c) && c[0] === 'open');
  return { schemas: open[10], reckless: open[11] };
};
const recklessOperations = (wallet) => ({
  issueAssetIfa: () =>
    wallet.issueAssetIfa({
      ticker: 'T',
      name: 'Token',
      precision: 0,
      amounts: ['1'],
      inflationAmounts: ['1'],
      rejectListUrl: null,
    }),
  inflate: () => wallet.inflate({ assetId, inflationAmounts: ['1'] }),
  inflateBegin: () =>
    wallet.beginEnd.inflateBegin({ assetId, inflationAmounts: ['1'] }),
  inflateEnd: () => wallet.beginEnd.inflateEnd({ signedPsbt: BUILT.psbt }),
  burn: () => wallet.burn(burnParams),
  burnBegin: () => wallet.beginEnd.burnBegin(burnParams),
  burnEnd: () => wallet.beginEnd.burnEnd({ signedPsbt: BUILT.psbt }),
  getConsignment: () => wallet.getConsignment(assetId, txid),
  getConsignmentPath: () => wallet.getConsignmentPath(assetId, txid),
  getReceivedMint: () =>
    wallet.getReceivedMint('rid', { refreshIncoming: true }),
});

test('the test native refuses what rgb-lib refuses on mainnet', () => {
  assert.throws(
    () => rgbLibOpenCheck('mainnet'),
    code('RGB_LIB_CannotUseSchemaOnMainnet')
  );
  assert.throws(
    () => rgbLibOpenCheck('mainnet', ['Nia', 'Bfa'], false),
    /Cannot use Bfa schema on mainnet/
  );
  assert.throws(
    () => rgbLibOpenCheck('regtest', [], false),
    code('RGB_LIB_NoSupportedSchemas')
  );
  rgbLibOpenCheck('mainnet', MAINNET_SCHEMAS, false);
  rgbLibOpenCheck('mainnet', ALL_SCHEMAS, true);
  rgbLibOpenCheck('regtest', ALL_SCHEMAS, false);
});

test('allowRecklessSchemas: a mainnet wallet opens with the mainnet schemas by default', async () => {
  for (const flag of [undefined, false]) {
    const { wallet, calls } = networkFixture('mainnet', {
      allowRecklessSchemas: flag,
    });
    await wallet.init();
    assert.deepEqual(openArgs(calls), {
      schemas: MAINNET_SCHEMAS,
      reckless: false,
    });
    assert.equal(await wallet.getAddress(), 'address');
    assert.deepEqual(await wallet.getBfaCapabilities(), {
      burn: false,
      consignment: false,
      bfa: false,
    });
    await wallet.dispose();
  }
});

test('allowRecklessSchemas: mainnet IFA and BFA operations reject before any native call', async () => {
  const { wallet, calls } = networkFixture('mainnet');
  await wallet.init();
  for (const [operation, call] of Object.entries(recklessOperations(wallet))) {
    const before = calls.length;
    await assert.rejects(call(), (error) => {
      assert.ok(error instanceof WalletBackendError);
      assert.equal(error.code, 'UNSUPPORTED_CAPABILITY');
      assert.equal(error.operation, operation);
      assert.equal(error.protocol, 'RGB_L1');
      assert.match(
        error.message,
        /needs IFA or BFA, which rgb-lib refuses on mainnet unless allowRecklessSchemas is true/
      );
      return true;
    });
    // No lazy connect and no native call.
    assert.deepEqual(calls.slice(before), [], operation);
  }
  // A watch-only mainnet wallet gets the same refusal, not the watch-only one.
  const watchOnly = new RgbLibRn(
    { ...params, network: 'mainnet' },
    {
      accountXpubVanilla: testKey(1, MAINNET_VERSIONS).publicExtendedKey,
      accountXpubColored: testKey(2, MAINNET_VERSIONS).publicExtendedKey,
      masterFingerprint: 'abcdef12',
    },
    () => fixture().native
  );
  await assert.rejects(watchOnly.burn(burnParams), /allowRecklessSchemas/);
  await watchOnly.dispose();
  await wallet.dispose();
});

test('allowRecklessSchemas: true opens a mainnet wallet with every schema', async () => {
  const { wallet, calls } = networkFixture('mainnet', {
    allowRecklessSchemas: true,
  });
  await wallet.init();
  assert.deepEqual(openArgs(calls), { schemas: ALL_SCHEMAS, reckless: true });
  assert.deepEqual(await wallet.getBfaCapabilities(), {
    burn: true,
    consignment: true,
    bfa: true,
  });
  assert.equal(await wallet.getConsignment(assetId, txid), 'consignment-bytes');
  await assert.rejects(
    recklessOperations(wallet).issueAssetIfa(),
    /unexpected issuance/
  );
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'issueIfa'));
  await wallet.dispose();
});

test('allowRecklessSchemas: other networks always open with every schema', async () => {
  for (const network of [
    'regtest',
    'testnet',
    'testnet4',
    'signet',
    'signet_custom',
    'utexo',
  ])
    for (const flag of [undefined, false, true]) {
      const { wallet, calls } = networkFixture(network, {
        allowRecklessSchemas: flag,
      });
      await wallet.init();
      assert.deepEqual(openArgs(calls), {
        schemas: ALL_SCHEMAS,
        reckless: flag ?? false,
      });
      assert.equal((await wallet.getBfaCapabilities()).bfa, true);
      assert.equal(
        await wallet.getConsignment(assetId, txid),
        'consignment-bytes'
      );
      await wallet.dispose();
    }
});

test('allowRecklessSchemas must be a boolean', () => {
  for (const bad of ['true', 1, null, {}])
    assert.throws(
      () =>
        new RgbLibRn(
          { ...params, network: 'mainnet', allowRecklessSchemas: bad },
          'words',
          () => fixture().native
        ),
      (error) => {
        assert.equal(error.code, 'INVALID_CONFIG');
        assert.match(error.message, /allowRecklessSchemas must be a boolean/);
        return true;
      }
    );
});

// ── rgb-lib 0.3.0-beta.8 methods of rgb-sdk-web ─────────────────────────────

const receiveResult = {
  invoice: 'rgb:invoice',
  recipientId: 'recipient',
  expirationTimestamp: '1700000000',
  batchTransferIdx: 1,
  publicKey: 'pk',
  address: null,
};

test('an out-of-band receive needs no connection and sends no endpoint', async () => {
  const received = [];
  const { wallet, calls } = fixture({
    async receive(...args) {
      received.push(args);
      return receiveResult;
    },
  });
  await wallet.init();
  // Regtest without online settings: any connecting call would reject.
  await wallet.blindReceive({ outOfBand: true });
  assert.deepEqual(received[0][5], []);
  assert.ok(!calls.some((c) => Array.isArray(c) && c[0] === 'online'));
  await assert.rejects(wallet.blindReceive({}), code('WALLET_OFFLINE'));
  await assert.rejects(
    wallet.witnessReceive({ outOfBand: true, quota: 2 }),
    code('INVALID_PARAMS')
  );
  await assert.rejects(
    wallet.witnessReceive({ outOfBand: true, address: 'bcrt1qaddress' }),
    code('INVALID_PARAMS')
  );
  await assert.rejects(
    wallet.blindReceive({ outOfBand: 'yes' }),
    code('INVALID_PARAMS')
  );
  assert.equal(received.length, 1);
});

test('a send to an invoice without endpoint needs outOfBand: true', async () => {
  let endpoints = [];
  const { wallet, calls } = fixture({
    async decodeInvoice() {
      return {
        ...nativeInvoice('regtest'),
        assetId: 'rgb:asset',
        assetSchema: 'Nia',
        transportEndpoints: endpoints,
      };
    },
    async sendBegin(...args) {
      calls.push(['sendBegin', ...args]);
      return { psbt: 'psbt', batchTransferIdx: 4 };
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const sends = () =>
    calls.filter((c) => c[0] === 'send' || c[0] === 'sendBegin');
  await assert.rejects(
    wallet.onchainSend({ invoice: 'rgb:x', amount: 1 }),
    publicError('UNSUPPORTED_CAPABILITY', 'onchainSend')
  );
  await assert.rejects(
    wallet.beginEnd.onchainSendBegin({ invoice: 'rgb:x', amount: 1 }),
    publicError('UNSUPPORTED_CAPABILITY', 'onchainSendBegin')
  );
  assert.equal(sends().length, 0);
  await wallet.onchainSend({ invoice: 'rgb:x', amount: 1, outOfBand: true });
  assert.deepEqual(
    await wallet.beginEnd.onchainSendBegin({
      invoice: 'rgb:x',
      amount: 1,
      outOfBand: true,
    }),
    { psbt: 'psbt', batchTransferIdx: 4 }
  );
  assert.equal(sends().length, 2);
  endpoints = ['rpc://proxy'];
  await assert.rejects(
    wallet.onchainSend({ invoice: 'rgb:x', amount: 1, outOfBand: true }),
    publicError('INVALID_PARAMS', 'onchainSend')
  );
  assert.equal(sends().length, 2);
  await wallet.dispose();
});

test('out-of-band ACK and consignment reach rgb-lib and map their results', async () => {
  const args = [];
  let ack = null;
  const { wallet } = fixture({
    async provideOutOfBandAck(...a) {
      args.push(['ack', ...a]);
      return ack;
    },
    async provideOutOfBandConsignment(...a) {
      args.push(['consignment', ...a]);
      return [{ batchTransferIdx: 3, updatedStatus: 'Settled', failure: null }];
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  assert.equal(await wallet.provideOutOfBandAck('recipient'), undefined);
  ack = { txid: 'a'.repeat(64), batchTransferIdx: 4, entropy: '1' };
  assert.deepEqual(await wallet.provideOutOfBandAck('recipient'), {
    txid: 'a'.repeat(64),
    batchTransferIdx: 4,
    entropy: 1n,
  });
  assert.deepEqual(
    await wallet.provideOutOfBandConsignment(new Uint8Array([1, 2, 3]), {
      media: [new Uint8Array([4, 5])],
    }),
    { transfers: { 3: { updatedStatus: 'Settled', failure: undefined } } }
  );
  assert.deepEqual(args, [
    ['ack', 'handle-1', 'recipient'],
    ['ack', 'handle-1', 'recipient'],
    ['consignment', 'handle-1', 'AQID', ['BAU=']],
  ]);
  await assert.rejects(wallet.provideOutOfBandAck(''), code('INVALID_PARAMS'));
  await assert.rejects(
    wallet.provideOutOfBandConsignment('not base64!'),
    code('INVALID_PARAMS')
  );
  await wallet.dispose();
});

test('issueAssetBfa keeps the chain ID exact and maps the BFA', async () => {
  const args = [];
  const { wallet } = fixture({
    async issueAssetBfa(...a) {
      args.push(a);
      return {
        schema: 'Bfa',
        assetId: 'rgb:bfa',
        ticker: 'BFA',
        name: 'Bridged',
        details: null,
        precision: 2,
        issuedSupply: null,
        initialSupply: null,
        maxSupply: null,
        knownCirculatingSupply: '0',
        timestamp: '1700000000',
        addedAt: '1700000000',
        balance: { settled: '0', future: '0', spendable: '0' },
        media: null,
        token: null,
        rejectListUrl: null,
      };
    },
  });
  await wallet.init();
  const asset = await wallet.issueAssetBfa({
    ticker: 'BFA',
    name: 'Bridged',
    precision: 2,
    mintRights: 3,
    chainId: 18446744073709551615n,
    contractAddress: '0xaa',
  });
  assert.equal(asset.assetId, 'rgb:bfa');
  assert.equal(asset.knownCirculatingSupply, 0n);
  assert.deepEqual(args, [
    [
      'handle-1',
      'BFA',
      'Bridged',
      2,
      3,
      '18446744073709551615',
      '0xaa',
      null,
      false,
      null,
      false,
    ],
  ]);
  for (const bad of [{ mintRights: 0 }, { chainId: 0 }, { linkRight: 'no' }])
    await assert.rejects(
      wallet.issueAssetBfa({
        ticker: 'BFA',
        name: 'Bridged',
        precision: 2,
        mintRights: 1,
        chainId: 1,
        contractAddress: '0xaa',
        ...bad,
      })
    );
  assert.equal(args.length, 1);
});

test('drainTo, drainToBegin and drainToEnd are rgb-lib drainTo and need destroyAssets: true first', async () => {
  const calls = [];
  const { wallet } = fixture({
    async drainTo(...a) {
      calls.push(['drainTo', ...a]);
      return 'f'.repeat(64);
    },
    async drainToBegin(...a) {
      calls.push(['drainToBegin', ...a]);
      return 'cHNidP8=';
    },
    async drainToEnd(...a) {
      calls.push(['drainToEnd', ...a]);
      return 'e'.repeat(64);
    },
    async inspectPsbt(...a) {
      calls.push(['inspectPsbt', ...a]);
      return {
        txid: 'd'.repeat(64),
        inputs: [
          {
            outpoint: { txid: 'c'.repeat(64), vout: 1 },
            amountSat: '1000',
            isMine: true,
          },
        ],
        outputs: [
          {
            address: null,
            scriptPubkeyHex: '6a',
            amountSat: '0',
            isOpReturn: true,
            isMine: false,
          },
        ],
        totalInputSat: '1000',
        totalOutputSat: '691',
        feeSat: '309',
        signatureCount: 0,
        sizeVbytes: '137',
      };
    },
  });
  // The consent comes before anything else: no init, no connection.
  for (const params of [
    { address: 'bcrt1q' },
    { address: 'bcrt1q', destroyAssets: 'yes' },
    { address: 'bcrt1q', destroyAssets: false },
    undefined,
  ]) {
    await assert.rejects(
      wallet.drainTo(params),
      publicError('INVALID_PARAMS', 'drainTo')
    );
    await assert.rejects(
      wallet.beginEnd.drainToBegin(params),
      publicError('INVALID_PARAMS', 'drainToBegin')
    );
  }
  await wallet.init();
  await assert.rejects(
    wallet.drainTo({ address: '', destroyAssets: true }),
    code('INVALID_PARAMS')
  );
  assert.equal(calls.length, 0);
  await wallet.unlock(config);
  assert.equal(
    await wallet.drainTo({ address: 'bcrt1q', destroyAssets: true }),
    'f'.repeat(64)
  );
  assert.equal(
    await wallet.beginEnd.drainToBegin({
      address: 'bcrt1q',
      feeRate: 7,
      destroyAssets: true,
    }),
    'cHNidP8='
  );
  assert.equal(
    await wallet.beginEnd.drainToEnd({ signedPsbt: BUILT.psbt }),
    'e'.repeat(64)
  );
  assert.deepEqual(calls, [
    ['drainTo', 'handle-1', 'bcrt1q', '2'],
    ['drainToBegin', 'handle-1', 'bcrt1q', '7'],
    ['drainToEnd', 'handle-1', BUILT.psbt],
  ]);
  assert.equal('drainWalletTo' in wallet, false);
  assert.equal('deleteFailedTransfers' in wallet, false);
  assert.deepEqual(await wallet.inspectPsbt('cHNidP8='), {
    txid: 'd'.repeat(64),
    inputs: [
      {
        outpoint: { txid: 'c'.repeat(64), vout: 1 },
        amountSat: 1000,
        isMine: true,
      },
    ],
    outputs: [
      {
        address: undefined,
        scriptPubkeyHex: '6a',
        amountSat: 0,
        isOpReturn: true,
        isMine: false,
      },
    ],
    totalInputSat: 1000,
    totalOutputSat: 691,
    feeSat: 309,
    signatureCount: 0,
    sizeVbytes: 137,
  });
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['drainTo', 'drainToBegin', 'drainToEnd', 'inspectPsbt']
  );
  await wallet.dispose();
});

test('link, linkBegin and linkEnd pass their arguments and map results', async () => {
  const calls = [];
  const operation = { txid: 'b'.repeat(64), batchTransferIdx: 5, entropy: '2' };
  const { wallet } = fixture({
    async link(...a) {
      calls.push(['link', ...a]);
      return operation;
    },
    async linkBegin(...a) {
      calls.push(['linkBegin', ...a]);
      return { psbt: 'cHNidP8=', batchTransferIdx: 6 };
    },
    async linkEnd(...a) {
      calls.push(['linkEnd', ...a]);
      return operation;
    },
    async inspectPsbt() {
      return {
        txid: 'a'.repeat(64),
        inputs: [],
        outputs: [],
        totalInputSat: '0',
        totalOutputSat: '0',
        feeSat: '0',
        signatureCount: 0,
        sizeVbytes: '0',
      };
    },
    async getDescriptors() {
      return { colored: 'tr(colored)', vanilla: 'tr(vanilla)' };
    },
    async deleteTransfers(...a) {
      calls.push(['deleteTransfers', ...a]);
      return true;
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const link = {
    assetId: 'rgb:ifa',
    linkedToContract: 'rgb:other',
    feeRate: 2,
  };
  assert.deepEqual(await wallet.link(link), {
    txid: 'b'.repeat(64),
    batchTransferIdx: 5,
    entropy: 2n,
  });
  assert.deepEqual(
    await wallet.linkBegin({ ...link, skipContractChecks: true }),
    {
      psbt: 'cHNidP8=',
      txid: 'a'.repeat(64),
      batchTransferIdx: 6,
    }
  );
  await wallet.linkEnd({ signedPsbt: BUILT.psbt });
  assert.deepEqual(await wallet.getDescriptors(), {
    colored: 'tr(colored)',
    vanilla: 'tr(vanilla)',
  });
  assert.equal(await wallet.deleteTransfers({ batchTransferIdx: 2 }), true);
  // From 0, as on rgb-sdk-web.
  await wallet.deleteTransfers({ batchTransferIdx: 0 });
  await assert.rejects(
    wallet.deleteTransfers({ batchTransferIdx: -1 }),
    code('INVALID_PARAMS')
  );
  assert.deepEqual(calls, [
    ['link', 'handle-1', 'rgb:ifa', 'rgb:other', '2', 1, false],
    ['linkBegin', 'handle-1', 'rgb:ifa', 'rgb:other', '2', 1, true],
    ['linkEnd', 'handle-1', BUILT.psbt],
    ['deleteTransfers', 'handle-1', 2, false],
    ['deleteTransfers', 'handle-1', 0, false],
  ]);
  await assert.rejects(
    wallet.link({ ...link, linkedToContract: '' }),
    code('INVALID_PARAMS')
  );
  await wallet.dispose();
});

const nativeOutput = {
  txid: null,
  vout: null,
  blinding: null,
  assignment: { type: 'Fungible', amount: '5' },
  isConcealed: true,
  recipientId: 'utxob:recipient',
  isTerminal: true,
};
const nativeInspection = {
  consignmentId: 'consignment',
  version: 1,
  isTransfer: true,
  assetId: 'rgb:bfa',
  assetSchema: 'Bfa',
  genesis: {
    chainNet: 'bcrt',
    timestamp: '1700000000',
    issuer: 'issuer',
    name: 'Bridged',
    ticker: 'BFA',
    details: null,
    precision: 2,
    issuedSupply: null,
    maxSupply: null,
    linkedFromContract: null,
    bridgeLocation: {
      type: 'Evm',
      url: null,
      contract: { chainId: '18446744073709551615', address: '0xaa' },
    },
    rejectList: { type: 'Url', url: 'https://reject', contract: null },
    media: [{ digest: 'ab', mime: 'image/png' }],
    outputs: [],
  },
  witnesses: [
    {
      txid: 'c'.repeat(64),
      closeMethod: 'OpretFirst',
      commitmentHex: '00',
      operations: [
        {
          assetId: 'rgb:bfa',
          committedTransitionCount: 1,
          committedInputCount: 1,
          transitions: [
            {
              type: 'Mint',
              opid: 'opid',
              inputs: [
                {
                  opout: {
                    opid: 'genesis',
                    assignmentType: 'MintRight',
                    index: 0,
                  },
                  vin: null,
                  assignment: null,
                },
              ],
              outputs: [nativeOutput],
              globals: [
                { type: 'IssuedSupply', value: '18446744073709551615' },
              ],
              metadata: [{ type: 'BeforeBlock', value: '900' }],
            },
          ],
        },
      ],
    },
  ],
};
const staticBinding = (overrides) => () => ({
  async getRuntimeInfo() {
    return runtime;
  },
  ...overrides,
});

test('inspectConsignment maps the inspection exactly, without a wallet', async () => {
  const args = [];
  const binding = staticBinding({
    async inspectConsignment(...a) {
      args.push(a);
      return nativeInspection;
    },
  });
  const result = await inspectConsignmentWith(
    new Uint8Array([1, 2, 3]),
    undefined,
    binding
  );
  await inspectConsignmentWith(
    'AQID',
    { bundleFilter: { witness: 'C'.repeat(64) } },
    binding
  );
  await inspectConsignmentWith('AQID', { bundleFilter: 'all' }, binding);
  assert.deepEqual(args, [
    ['AQID', 'Terminals', null],
    ['AQID', 'Witness', 'c'.repeat(64)],
    ['AQID', 'All', null],
  ]);
  assert.deepEqual(result.genesis.bridgeLocation, {
    type: 'Evm',
    contract: { chainId: '18446744073709551615', address: '0xaa' },
  });
  assert.deepEqual(result.genesis.rejectList, {
    type: 'Url',
    url: 'https://reject',
  });
  assert.equal(result.genesis.timestamp, 1700000000);
  const transition = result.witnesses[0].operations[0].transitions[0];
  assert.deepEqual(transition.globals, [
    { type: 'IssuedSupply', value: '18446744073709551615' },
  ]);
  assert.deepEqual(transition.inputs, [
    {
      opout: { opid: 'genesis', assignmentType: 'MintRight', index: 0 },
      vin: undefined,
      assignment: undefined,
    },
  ]);
  assert.equal(transition.outputs[0].recipientId, 'utxob:recipient');
  assert.equal(transition.outputs[0].txid, undefined);
  for (const [data, options] of [
    [new Uint8Array(), undefined],
    ['AQID', { bundleFilter: 'some' }],
    ['AQID', { bundleFilter: { witness: 'x' } }],
  ])
    await assert.rejects(
      inspectConsignmentWith(data, options, binding),
      publicError('INVALID_PARAMS', 'inspectConsignment')
    );
  assert.equal(args.length, 3);
  await assert.rejects(
    inspectConsignmentWith(
      'AQID',
      undefined,
      staticBinding({
        async inspectConsignment() {
          throw Object.assign(new Error('InvalidConsignment'), {
            code: 'RGB_LIB_InvalidConsignment',
          });
        },
      })
    ),
    publicError('INVALID_PARAMS', 'inspectConsignment')
  );
});

test('validateConsignment resolves invalid consignments as valid: false', async () => {
  const args = [];
  let failure = null;
  const binding = staticBinding({
    async validateConsignment(...a) {
      args.push(a);
      if (failure)
        throw Object.assign(new Error('expected rgb:a, got rgb:b'), {
          code: failure,
        });
      return {
        consignmentId: 'consignment',
        isTransfer: true,
        assetId: 'rgb:bfa',
        assetSchema: 'Bfa',
        safeHeight: 100,
        witnesses: [
          {
            txid: 'c'.repeat(64),
            status: {
              type: 'Mined',
              height: 90,
              timestamp: '1700000000',
              blockHash: null,
            },
            fromConsignment: false,
          },
          {
            txid: 'd'.repeat(64),
            status: {
              type: 'Tentative',
              height: null,
              timestamp: null,
              blockHash: null,
            },
            fromConsignment: true,
          },
        ],
        warnings: [
          {
            type: 'UnsafeHistory',
            txids: ['d'.repeat(64)],
            bundleId: null,
            txid: null,
            details: null,
          },
          {
            type: 'Other',
            txids: [],
            bundleId: null,
            txid: null,
            details: 'note',
          },
        ],
        inspection: nativeInspection,
      };
    },
  });
  const valid = await validateConsignmentWith(
    'AQID',
    {
      network: 'signet',
      evmRpcUrls: { 1: 'https://evm' },
      minConfirmations: 6,
      txid: 'D'.repeat(64),
      expectedAssetId: 'rgb:bfa',
      inspect: 'all',
    },
    binding
  );
  assert.equal(valid.valid, true);
  assert.deepEqual(
    valid.witnesses.map((w) => w.status),
    [
      {
        type: 'mined',
        height: 90,
        timestamp: 1700000000,
        blockHash: undefined,
      },
      { type: 'tentative' },
    ]
  );
  assert.deepEqual(valid.warnings, [
    { type: 'unsafeHistory', txids: ['d'.repeat(64)] },
    { type: 'other', details: 'note' },
  ]);
  assert.equal(valid.inspection.assetId, 'rgb:bfa');
  const signetIndexer = getNetworkDefaults('signet').indexerUrl;
  assert.deepEqual(args[0], [
    'AQID',
    'signet',
    /^(ssl|tcp):/.test(signetIndexer) ? 'electrum' : 'esplora',
    signetIndexer,
    null,
    null,
    null,
    ['1'],
    ['https://evm'],
    6,
    'd'.repeat(64),
    'rgb:bfa',
    'All',
    null,
  ]);
  for (const [code_, error] of [
    ['RGB_LIB_AssetIdMismatch', 'asset_mismatch'],
    ['RGB_LIB_ConsignmentValidationFailed', 'invalid'],
    ['RGB_LIB_ConsignmentRejected', 'rejected'],
    ['RGB_LIB_MintLockNotFound', 'mint_unconfirmed'],
    ['RGB_LIB_OffchainTxidNotFound', 'txid_not_found'],
  ]) {
    failure = code_;
    assert.deepEqual(
      await validateConsignmentWith('AQID', { network: 'signet' }, binding),
      { valid: false, error, details: 'expected rgb:a, got rgb:b' }
    );
  }
  failure = 'RGB_LIB_InvalidIndexer';
  await assert.rejects(
    validateConsignmentWith('AQID', { network: 'signet' }, binding),
    publicError('INVALID_PARAMS', 'validateConsignment')
  );
  const before = args.length;
  for (const p of [
    { network: 'regtest' },
    { network: 'signet', evmRpcUrls: { 0: 'https://evm' } },
    { network: 'signet', minConfirmations: 256 },
    { network: 'signet', txid: 'x' },
  ])
    await assert.rejects(validateConsignmentWith('AQID', p, binding));
  await validateConsignmentWith(
    'AQID',
    { network: 'regtest', indexerUrl: 'tcp://localhost:50001' },
    binding
  ).catch(() => undefined);
  assert.equal(args.length, before + 1);
  assert.deepEqual(args.at(-1).slice(1, 4), [
    'regtest',
    'electrum',
    'tcp://localhost:50001',
  ]);
});

test('fillSpvProofs returns the rewritten consignment only when one was added', async () => {
  let rewritten = null;
  const binding = staticBinding({
    async fillSpvProofs(...a) {
      assert.deepEqual(a, [
        'AQID',
        'esplora',
        'http://localhost:3000',
        null,
        null,
        null,
      ]);
      return {
        consignment: rewritten,
        withoutProof: [{ txid: 'a'.repeat(64), details: 'none' }],
      };
    },
  });
  const p = { network: 'regtest', indexerUrl: 'http://localhost:3000' };
  assert.deepEqual(await fillSpvProofsWith('AQID', p, binding), {
    withoutProof: [{ txid: 'a'.repeat(64), details: 'none' }],
    consignment: undefined,
  });
  rewritten = 'BAU=';
  assert.deepEqual(
    (await fillSpvProofsWith('AQID', p, binding)).consignment,
    new Uint8Array([4, 5])
  );
});

test('checkProxyUrl asks server.info and checks the protocol version', async () => {
  const requests = [];
  let reply;
  const fetchImpl = async (url, init) => {
    requests.push([url, JSON.parse(init.body)]);
    if (reply instanceof Error) throw reply;
    return { json: async () => reply };
  };
  reply = { jsonrpc: '2.0', id: null, result: { protocol_version: '1.0' } };
  await checkProxyUrlWith('rpcs://proxy.example/json-rpc', fetchImpl);
  assert.deepEqual(requests[0], [
    'https://proxy.example/json-rpc',
    { method: 'server.info', jsonrpc: '2.0', id: null },
  ]);
  reply = { jsonrpc: '2.0', id: null, result: { protocol_version: '0.2' } };
  await assert.rejects(
    checkProxyUrlWith('http://proxy.example', fetchImpl),
    publicError('INVALID_PARAMS', 'checkProxyUrl')
  );
  reply = { jsonrpc: '2.0', id: null, error: { code: -1, message: 'down' } };
  await assert.rejects(
    checkProxyUrlWith('http://proxy.example', fetchImpl),
    publicError('NATIVE_ERROR', 'checkProxyUrl')
  );
  reply = new Error('offline');
  await assert.rejects(
    checkProxyUrlWith('http://proxy.example', fetchImpl),
    publicError('NATIVE_ERROR', 'checkProxyUrl')
  );
  await assert.rejects(
    checkProxyUrlWith('ftp://proxy.example', fetchImpl),
    publicError('INVALID_CONFIG', 'checkProxyUrl')
  );
  assert.equal(requests.length, 4);
});

// ── core contract v2 (rgb-lib beta.8 alignment) ─────────────────────────────

/** `config.proxyEndpoint` as the SDK normalizes it. */
const PROXY = 'rpc://localhost:3001/json-rpc';

test('reuse flags: omitted adopts the wallet value, given is strict (core U1)', async () => {
  // The wallet as native created it; native adopts it for a null flag.
  const opened = async (extra, stored = [false, false]) => {
    const { native, calls, keys } = fixture({
      async getWalletIdentity() {
        const open = calls.find((c) => Array.isArray(c) && c[0] === 'open');
        return {
          id: 'identity',
          network: 'regtest',
          masterFingerprint: 'abc12345',
          reuseAddresses: open[9] ?? stored[0],
          reuseColoredAddresses: open[12] ?? stored[1],
        };
      },
    });
    const wallet = new RgbLibRn({ ...params, ...extra }, keys, () => native);
    await wallet.init();
    const open = calls.find((c) => Array.isArray(c) && c[0] === 'open');
    return { wallet, calls, reuse: [open[9], open[12]] };
  };
  // Omitted: native gets null and opens with the wallet's own value.
  const plain = await opened({});
  assert.deepEqual(plain.reuse, [null, null]);
  // Without reuse rgb-lib gives a new address each call: no SDK cache.
  await plain.wallet.getAddress();
  await plain.wallet.getAddress();
  assert.equal(await plain.wallet.rotateVanillaAddress(), 'address');
  assert.equal(plain.calls.filter((c) => c === 'address').length, 3);
  await plain.wallet.dispose();

  // A wallet created with vanilla reuse, opened without the option: it
  // reuses its address, so rotation is refused as for an explicit true.
  const adopted = await opened({}, [true, false]);
  await assert.rejects(
    adopted.wallet.rotateVanillaAddress(),
    publicError('UNSUPPORTED_CAPABILITY', 'rotateVanillaAddress')
  );
  assert.equal(adopted.calls.filter((c) => c === 'address').length, 0);
  await adopted.wallet.dispose();

  const reusing = await opened({
    reuseAddresses: true,
    reuseColoredAddresses: true,
  });
  assert.deepEqual(reusing.reuse, [true, true]);
  await assert.rejects(
    reusing.wallet.rotateVanillaAddress(),
    publicError('UNSUPPORTED_CAPABILITY', 'rotateVanillaAddress')
  );
  await reusing.wallet.dispose();
  const off = await opened({ reuseAddresses: false });
  assert.deepEqual(off.reuse, [false, null]);
  await off.wallet.dispose();

  assert.throws(
    () => new RgbLibRn({ ...params, reuseColoredAddresses: 'yes' }, 'm'),
    code('INVALID_CONFIG')
  );
});

test('rgb-lib WalletSettingMismatch is WALLET_SETTING_MISMATCH with the engine option name (core U3)', async () => {
  const { wallet } = fixture({
    async openWallet() {
      throw Object.assign(
        new Error(
          JSON.stringify({
            setting: 'address_reuse_vanilla',
            expected: 'false',
            provided: 'true',
          })
        ),
        { code: 'RGB_LIB_WalletSettingMismatch' }
      );
    },
  });
  const error = await wallet.init().then(
    () => assert.fail('init opened a mismatching wallet'),
    (e) => e
  );
  publicError('WALLET_SETTING_MISMATCH', 'init')(error);
  assert.equal(error.setting, 'reuseAddresses');
  assert.equal(error.expected, 'false');
  assert.equal(error.provided, 'true');
  assert.match(error.message, /omit reuseAddresses/);
  assert.equal(findWalletSettingMismatch(error), error);
  // Another rgb-lib setting keeps rgb-lib's name and has no option to omit.
  const other = fixture({
    async openWallet() {
      throw Object.assign(
        new Error(
          JSON.stringify({
            setting: 'witness_version',
            expected: 'Taproot',
            provided: 'SegwitV0',
          })
        ),
        { code: 'RGB_LIB_WalletSettingMismatch' }
      );
    },
  });
  const otherError = await other.wallet.init().catch((e) => e);
  assert.equal(otherError.code, 'WALLET_SETTING_MISMATCH');
  assert.equal(otherError.setting, 'witness_version');
  assert.doesNotMatch(otherError.message, /omit/);
});

test('refresh passes assetId and the filter by direction; a bad filter is refused before connecting', async () => {
  const seen = [];
  const { wallet, calls } = fixture({
    async refresh(...args) {
      seen.push(args.slice(1));
      return [];
    },
  });
  await wallet.init();
  for (const options of [
    { filter: [{ status: 'Settled', incoming: true }] },
    { filter: [{ status: 'WaitingCounterparty' }] },
    { filter: 'WaitingCounterparty' },
    { assetId: '' },
  ])
    await assert.rejects(wallet.refresh(options), (error) => {
      publicError('INVALID_PARAMS', 'refresh')(error);
      // One field for every filter error, as on rgb-sdk-web.
      if (options.filter !== undefined)
        assert.equal(error.cause.field, 'filter');
      return true;
    });
  assert.deepEqual(onlineCalls(calls), []);
  await wallet.unlock(config);
  assert.deepEqual(
    await wallet.refresh({
      skipSync: true,
      assetId: 'rgb:asset',
      filter: [
        { status: 'WaitingCounterparty', incoming: true },
        { status: 'WaitingConfirmations', incoming: false },
        { status: 'WaitingConfirmations', incoming: true },
      ],
    }),
    { transfers: {} }
  );
  // All four rgb-lib refresh statuses (core U4).
  const all = [
    'WaitingCounterparty',
    'WaitingSafeHeight',
    'WaitingBroadcast',
    'WaitingConfirmations',
  ];
  await wallet.refresh({
    filter: all.map((status) => ({ status, incoming: false })),
  });
  assert.deepEqual(seen.pop(), [false, null, [], all]);
  await wallet.refresh();
  await wallet.refresh({ filter: [] });
  await wallet.refreshWallet();
  assert.deepEqual(seen, [
    [
      true,
      'rgb:asset',
      ['WaitingCounterparty', 'WaitingConfirmations'],
      ['WaitingConfirmations'],
    ],
    [false, null, [], []],
    [false, null, [], []],
    [false, null, [], []],
  ]);
  await wallet.dispose();
});

test('receive takes an absolute expirationTimestamp and its own transportEndpoints', async () => {
  const receives = [];
  const { wallet } = fixture({
    async receive(...args) {
      receives.push(args);
      return {
        invoice: 'rgb:invoice',
        recipientId: 'recipient',
        expirationTimestamp: args[4],
        batchTransferIdx: 1,
        address: null,
      };
    },
  });
  await wallet.init();
  await wallet.unlock(config);
  const at = Math.floor(Date.now() / 1000) + 7200;
  const result = await wallet.blindReceive({
    expirationTimestamp: at,
    // Ignored when expirationTimestamp is set.
    durationSeconds: 60,
    transportEndpoints: ['rpcs://a.example/json-rpc'],
  });
  assert.equal(result.expirationTimestamp, at);
  assert.equal(receives[0][4], String(at));
  assert.deepEqual(receives[0][5], ['rpcs://a.example/json-rpc']);
  // Without them: the duration from now and the connected proxy.
  await wallet.witnessReceive({ durationSeconds: 60 });
  const now = Math.floor(Date.now() / 1000);
  assert.ok(Math.abs(Number(receives[1][4]) - (now + 60)) <= 2);
  assert.deepEqual(receives[1][5], [PROXY]);
  // rgb-lib's bounds and its one endpoint, refused with INVALID_PARAMS (as
  // rgb-sdk-web) before any native call. Other per-call integers too.
  for (const invalid of [
    { expirationTimestamp: now - 60 },
    { expirationTimestamp: now + 11 * 365 * 86400 },
    { expirationTimestamp: 1.5 },
    { expirationTimestamp: '1' },
    { transportEndpoints: [] },
    { transportEndpoints: [''] },
    { transportEndpoints: 'rpcs://a.example/json-rpc' },
    {
      transportEndpoints: [
        'rpcs://a.example/json-rpc',
        'rpcs://b.example/json-rpc',
      ],
    },
    { outOfBand: true, transportEndpoints: ['rpcs://a.example/json-rpc'] },
    { durationSeconds: 0 },
    { minConfirmations: 256 },
    { quota: 0 },
  ])
    await assert.rejects(
      wallet.blindReceive(invalid),
      publicError('INVALID_PARAMS', 'blindReceive')
    );
  assert.equal(receives.length, 2);
  // Amounts: core AmountInput, exact as a decimal string.
  await wallet.blindReceive({ amount: 9007199254740993n });
  await wallet.blindReceive({ amount: '18446744073709551615' });
  assert.deepEqual(
    receives.slice(2).map((r) => r[3]),
    ['9007199254740993', '18446744073709551615']
  );
  await assert.rejects(
    wallet.blindReceive({ amount: 0 }),
    code('INVALID_AMOUNT')
  );
  await wallet.dispose();
});

test('issueAssetIfa passes the link parameters, default false / none / false', async () => {
  const issued = [];
  const { wallet } = fixture({
    async issueAssetIfa(...args) {
      issued.push(args.slice(7));
      return {
        schema: 'Ifa',
        assetId: 'rgb:ifa',
        ticker: 'IFA',
        name: 'Ifa',
        details: null,
        precision: 0,
        issuedSupply: null,
        initialSupply: '10',
        maxSupply: '30',
        knownCirculatingSupply: '10',
        timestamp: '1',
        addedAt: '2',
        balance: { settled: '10', future: '10', spendable: '10' },
        media: null,
        token: null,
        rejectListUrl: null,
      };
    },
  });
  await wallet.init();
  const base = {
    ticker: 'IFA',
    name: 'Ifa',
    precision: 0,
    amounts: [10],
    inflationAmounts: [20n],
    rejectListUrl: null,
  };
  const asset = await wallet.issueAssetIfa(base);
  assert.equal(asset.maxSupply, 30n);
  await wallet.issueAssetIfa({
    ...base,
    linkRight: true,
    linkedFromContract: 'rgb:from',
    skipContractChecks: true,
  });
  assert.deepEqual(issued, [
    [false, null, false],
    [true, 'rgb:from', true],
  ]);
  for (const invalid of [
    { linkRight: 'yes' },
    { linkedFromContract: '' },
    { skipContractChecks: 1 },
  ])
    await assert.rejects(
      wallet.issueAssetIfa({ ...base, ...invalid }),
      publicError('INVALID_PARAMS', 'issueAssetIfa')
    );
  assert.equal(issued.length, 2);
  await wallet.dispose();
});

test('onchainSendBatch checks every recipient before connecting, then sends one recipient map', async () => {
  const now = Math.floor(Date.now() / 1000);
  const fungible = (amount) => ({ type: 'Fungible', amount });
  const invoices = {
    'rgb:a': { recipientId: 'ra', assetId: 'rgb:x', assetSchema: 'Nia' },
    'rgb:b': { recipientId: 'rb', assetId: null },
    'rgb:c': {
      recipientId: 'rc',
      assetId: 'rgb:y',
      assignment: fungible('10'),
    },
    'rgb:dup': { recipientId: 'ra', assetId: 'rgb:x' },
    'rgb:oob': { recipientId: 'ro', assetId: 'rgb:x', transportEndpoints: [] },
    'rgb:signet': { recipientId: 'rs', assetId: 'rgb:x', network: 'signet' },
    // A blank invoice of a UDA the wallet holds: the schema comes from it.
    'rgb:uda': { recipientId: 'ru', assetId: 'rgb:u' },
    'rgb:soon': {
      recipientId: 'r-soon',
      assetId: 'rgb:x',
      expirationTimestamp: String(now + 800),
    },
    'rgb:hour': {
      recipientId: 'r-hour',
      assetId: 'rgb:x',
      expirationTimestamp: String(now + 3600),
    },
  };
  const sent = [];
  const { native, calls, keys } = fixture({
    async getAssetMetadata(handle, assetId) {
      if (assetId !== 'rgb:u')
        throw Object.assign(new Error('not found'), {
          code: 'RGB_LIB_AssetNotFound',
        });
      return { assetSchema: 'Uda' };
    },
    async decodeInvoice(handle, invoice) {
      const known = invoices[invoice];
      if (!known)
        throw Object.assign(new Error('bad invoice'), {
          code: 'RGB_LIB_InvalidInvoice',
        });
      return {
        ...nativeInvoice('regtest'),
        transportEndpoints: ['rpc://proxy'],
        ...known,
      };
    },
    async sendBatch(...args) {
      sent.push(['sendBatch', ...args]);
      return { txid: 'f'.repeat(64), batchTransferIdx: 9, entropy: '1' };
    },
    async sendBatchBegin(...args) {
      sent.push(['sendBatchBegin', ...args]);
      return { psbt: 'cHNidP8=', batchTransferIdx: 10 };
    },
  });
  // Connection settings in the constructor: a lazy connect is possible.
  const wallet = new RgbLibRn({ ...params, ...config }, keys, () => native);
  await wallet.init();
  const send = (recipients, extra = {}) =>
    wallet.onchainSendBatch({ recipients, ...extra });
  for (const [recipients, expected, extra] of [
    [[], 'INVALID_PARAMS'],
    [undefined, 'INVALID_PARAMS'],
    [[{ invoice: '' }], 'INVALID_PARAMS'],
    [[{ invoice: 'rgb:a', amount: -1 }], 'INVALID_AMOUNT'],
    [[{ invoice: 'rgb:a', amount: 0 }], 'INVALID_AMOUNT'],
    [[{ invoice: 'rgb:a' }, { invoice: 'rgb:dup' }], 'INVALID_PARAMS'],
    [[{ invoice: 'rgb:b' }], 'INVALID_PARAMS'],
    [[{ invoice: 'rgb:a', assetId: 'rgb:y' }], 'INVALID_PARAMS'],
    [[{ invoice: 'rgb:nope' }], 'INVALID_PARAMS'],
    [[{ invoice: 'rgb:oob' }], 'UNSUPPORTED_CAPABILITY'],
    [[{ invoice: 'rgb:a' }], 'UNSUPPORTED_CAPABILITY', { skipSync: true }],
    [
      [{ invoice: 'rgb:a', amount: 1 }],
      'INVALID_PARAMS',
      { expirationTimestamp: 1 },
    ],
    // What rgb-lib or the bridge would refuse only after connecting:
    // another network, a UDA sent in part, a blank invoice without amount,
    // an expiry rgb-lib refuses.
    [[{ invoice: 'rgb:signet', amount: 1 }], 'INVALID_PARAMS'],
    [[{ invoice: 'rgb:uda', amount: 2 }], 'INVALID_PARAMS'],
    [[{ invoice: 'rgb:a' }], 'INVALID_PARAMS'],
    [[{ invoice: 'rgb:soon', amount: 1 }], 'INVALID_PARAMS'],
    [
      [{ invoice: 'rgb:a', amount: 1 }],
      'INVALID_PARAMS',
      { expirationTimestamp: now + 100 },
    ],
    [
      [{ invoice: 'rgb:hour', amount: 1 }],
      'INVALID_PARAMS',
      { expirationTimestamp: now + 3300 },
    ],
  ])
    await assert.rejects(
      send(recipients, extra),
      publicError(expected, 'onchainSendBatch')
    );
  assert.deepEqual(onlineCalls(calls), []);
  assert.deepEqual(sent, []);
  // A donation is not bound by the invoice's expiry; a UDA goes whole.
  await send([{ invoice: 'rgb:hour', amount: 1 }], {
    donation: true,
    expirationTimestamp: now + 3300,
  });
  await send([{ invoice: 'rgb:uda' }, { invoice: 'rgb:c', amount: 10 }]);
  // As rgb-lib: a fungible invoice is paid the given amount, or its own.
  await send([{ invoice: 'rgb:c', amount: 11 }]);
  await send([{ invoice: 'rgb:c', amount: 9 }]);
  await send([{ invoice: 'rgb:c' }]);
  assert.deepEqual(
    sent.map((s) => s[4]),
    [['1'], ['', '10'], ['11'], ['9'], ['']]
  );
  sent.length = 0;

  const at = Math.floor(Date.now() / 1000) + 3600;
  assert.deepEqual(
    await send(
      [
        { invoice: 'rgb:a', amount: 9007199254740993n },
        { invoice: 'rgb:b', assetId: 'rgb:x', amount: '5' },
        {
          invoice: 'rgb:c',
          witnessData: { amountSat: 1000, blinding: 7 },
        },
      ],
      {
        feeRate: 3,
        minConfirmations: 2,
        donation: true,
        expirationTimestamp: at,
      }
    ),
    { txid: 'f'.repeat(64), batchTransferIdx: 9, entropy: 1n }
  );
  assert.equal(onlineCalls(calls).length, 1);
  assert.deepEqual(sent[0], [
    'sendBatch',
    'handle-1',
    ['rgb:a', 'rgb:b', 'rgb:c'],
    ['', 'rgb:x', ''],
    ['9007199254740993', '5', ''],
    ['', '', '1000'],
    ['', '', '7'],
    true,
    '3',
    2,
    String(at),
    PROXY,
  ]);
  // Two steps: the batch begins here and ends with onchainSendEnd.
  assert.deepEqual(
    await wallet.beginEnd.onchainSendBatchBegin({
      recipients: [{ invoice: 'rgb:a', amount: 1 }],
    }),
    { psbt: 'cHNidP8=', batchTransferIdx: 10 }
  );
  assert.deepEqual(sent[1].slice(2, 12), [
    ['rgb:a'],
    [''],
    ['1'],
    [''],
    [''],
    false,
    '2',
    1,
    '',
    PROXY,
  ]);
  await assert.rejects(
    wallet.beginEnd.onchainSendBatchBegin({ recipients: [] }),
    publicError('INVALID_PARAMS', 'onchainSendBatchBegin')
  );
  await wallet.dispose();
});

test('a single send checks its invoice before connecting, as the batch does', async () => {
  let decoded = {
    network: 'signet',
    assignment: { type: 'Any', amount: null },
  };
  const { native, calls, keys } = fixture({
    async decodeInvoice() {
      return {
        ...nativeInvoice('regtest'),
        assetId: 'rgb:asset',
        assetSchema: 'Nia',
        transportEndpoints: ['rpc://proxy'],
        ...decoded,
      };
    },
  });
  const wallet = new RgbLibRn({ ...params, ...config }, keys, () => native);
  await wallet.init();
  const now = Math.floor(Date.now() / 1000);
  for (const [invoice, request] of [
    // another network
    [{ network: 'signet' }, { amount: 1 }],
    // a blank invoice needs one
    [{}, {}],
    // a UDA is sent whole
    [{ assetSchema: 'Uda' }, { amount: 2 }],
    // expires before rgb-lib's margins
    [{ expirationTimestamp: String(now + 600) }, { amount: 1 }],
  ]) {
    decoded = { network: 'regtest', ...invoice };
    for (const send of [
      () => wallet.onchainSend({ invoice: 'rgb:x', ...request }),
      () => wallet.beginEnd.onchainSendBegin({ invoice: 'rgb:x', ...request }),
    ])
      await assert.rejects(send(), code('INVALID_PARAMS'));
  }
  assert.deepEqual(onlineCalls(calls), []);
  assert.equal(calls.filter((c) => c[0] === 'send').length, 0);
  decoded = { network: 'regtest', assetSchema: 'Uda' };
  await wallet.onchainSend({ invoice: 'rgb:x' });
  decoded = {
    network: 'regtest',
    assignment: { type: 'Fungible', amount: '5' },
  };
  await wallet.onchainSend({ invoice: 'rgb:x', amount: 5 });
  // As rgb-lib: another amount is sent as given, a missing one as the invoice's.
  await wallet.onchainSend({ invoice: 'rgb:x', amount: 6 });
  await wallet.onchainSend({ invoice: 'rgb:x', amount: 4 });
  await wallet.onchainSend({ invoice: 'rgb:x' });
  const sends = calls.filter((c) => c[0] === 'send');
  assert.equal(sends.length, 5);
  // The amount argument of the native send.
  assert.deepEqual(
    sends.slice(1).map((c) => c[4]),
    ['5', '6', '4', null]
  );
  await wallet.dispose();
});

test('RGB amounts are bigint, sats stay numbers', async () => {
  const big = '18446744073709551615';
  const { wallet } = fixture({
    async getAssetBalance() {
      return { settled: big, future: '9007199254740993', spendable: '1' };
    },
    async getBtcBalance() {
      const sats = { settled: '2100000000000000', future: '1', spendable: '0' };
      return { vanilla: sats, colored: sats };
    },
    async listUnspents() {
      return [
        {
          utxo: {
            outpoint: { txid: 'a'.repeat(64), vout: 0 },
            btcAmount: '1000',
            colorable: true,
            exists: true,
          },
          rgbAllocations: [
            {
              assetId: 'rgb:x',
              assignment: { type: 'Fungible', amount: big },
              settled: true,
            },
          ],
          pendingBlinded: 0,
        },
      ];
    },
  });
  await wallet.init();
  assert.deepEqual(await wallet.getAssetBalance('rgb:x'), {
    settled: 18446744073709551615n,
    future: 9007199254740993n,
    spendable: 1n,
  });
  assert.deepEqual((await wallet.getBtcBalance({ skipSync: true })).vanilla, {
    settled: 2100000000000000,
    future: 1,
    spendable: 0,
  });
  const [unspent] = await wallet.listUnspents({ skipSync: true });
  assert.equal(unspent.utxo.btcAmount, 1000);
  assert.deepEqual(unspent.rgbAllocations[0].assignment, {
    type: 'Fungible',
    amount: 18446744073709551615n,
  });
  await wallet.dispose();
});

// ── rgb-lib 0.3.0-beta.9 ────────────────────────────────────────────────────
const beta9Asset = (schema, fields = {}) => ({
  schema,
  assetId: `rgb:${schema.toLowerCase()}`,
  ticker: null,
  name: schema,
  details: null,
  precision: 0,
  issuedSupply: null,
  initialSupply: schema === 'Ifa' ? '10' : null,
  maxSupply: schema === 'Ifa' ? '30' : null,
  knownCirculatingSupply: '10',
  timestamp: '1',
  addedAt: '2',
  balance: { settled: '10', future: '10', spendable: '10' },
  media: null,
  token: null,
  rejectListUrl: null,
  ...fields,
});
test('beta.9: IFA and BFA are issued without a ticker as null, a given one passes as is', async () => {
  const issued = [];
  const { wallet } = fixture({
    async issueAssetIfa(...args) {
      issued.push(['ifa', args[1]]);
      return beta9Asset('Ifa', { ticker: args[1] });
    },
    async issueAssetBfa(...args) {
      issued.push(['bfa', args[1]]);
      return beta9Asset('Bfa', { ticker: args[1] });
    },
  });
  await wallet.init();
  const ifa = {
    name: 'Ifa',
    precision: 0,
    amounts: [10],
    inflationAmounts: [20n],
    rejectListUrl: null,
  };
  const bfa = {
    name: 'Bfa',
    precision: 0,
    mintRights: 1,
    chainId: 1,
    contractAddress: '0xaa',
  };
  assert.equal((await wallet.issueAssetIfa(ifa)).ticker, null);
  assert.equal(
    (await wallet.issueAssetIfa({ ...ifa, ticker: null })).ticker,
    null
  );
  // Any case and Unicode: rgb-lib checks the ticker (1 to 16 characters).
  assert.equal(
    (await wallet.issueAssetIfa({ ...ifa, ticker: 'ifa€' })).ticker,
    'ifa€'
  );
  assert.equal((await wallet.issueAssetBfa(bfa)).ticker, null);
  assert.equal(
    (await wallet.issueAssetBfa({ ...bfa, ticker: 'B' })).ticker,
    'B'
  );
  assert.deepEqual(issued, [
    ['ifa', null],
    ['ifa', null],
    ['ifa', 'ifa€'],
    ['bfa', null],
    ['bfa', 'B'],
  ]);
  for (const ticker of ['', 7]) {
    await assert.rejects(
      wallet.issueAssetIfa({ ...ifa, ticker }),
      publicError('INVALID_PARAMS', 'issueAssetIfa')
    );
    await assert.rejects(
      wallet.issueAssetBfa({ ...bfa, ticker }),
      publicError('INVALID_PARAMS', 'issueAssetBfa')
    );
  }
  assert.equal(issued.length, 5);
  await wallet.dispose();
});
test('beta.9: listed IFA and BFA keep a null ticker; NIA and UDA still need one', () => {
  const listed = map.assets([beta9Asset('Ifa'), beta9Asset('Bfa')]);
  assert.equal(listed.ifa[0].ticker, null);
  assert.equal(listed.bfa[0].ticker, null);
  assert.ok('ticker' in listed.ifa[0] && 'ticker' in listed.bfa[0]);
  // The iOS bridge may drop a null field: it still reads as null.
  const noTicker = beta9Asset('Ifa');
  delete noTicker.ticker;
  assert.equal(map.ifa(noTicker).ticker, null);
  for (const schema of ['Nia', 'Uda'])
    assert.throws(
      () => map.assets([beta9Asset(schema, { issuedSupply: '10' })]),
      (error) => error.code === 'INVALID_NATIVE_RESPONSE'
    );
});
test('beta.9: asset metadata always has a ticker, null without one', () => {
  const metadata = (fields) =>
    map.assetMetadata({
      assetSchema: 'Cfa',
      initialSupply: '10',
      maxSupply: '10',
      knownCirculatingSupply: '10',
      timestamp: '1700000000',
      name: 'Collectible',
      precision: 0,
      ticker: null,
      details: null,
      rejectListUrl: null,
      linkedFromContract: null,
      linkedToContract: null,
      ...fields,
    });
  const cfa = metadata({});
  assert.ok('ticker' in cfa);
  assert.equal(cfa.ticker, null);
  assert.equal(metadata({ assetSchema: 'Ifa' }).ticker, null);
  assert.equal(metadata({ assetSchema: 'Bfa', ticker: 'BFA' }).ticker, 'BFA');
  // The iOS bridge may drop a null field: it still reads as null.
  const missing = metadata({ assetSchema: 'Ifa', ticker: undefined });
  assert.ok('ticker' in missing);
  assert.equal(missing.ticker, null);
  // Both bridges send the metadata ticker as null, not a missing key.
  const source = (file) =>
    fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const body = (text, start) => {
    const from = text.indexOf(start);
    assert.ok(from >= 0, start);
    return text.slice(from, text.indexOf('\n}', from));
  };
  assert.ok(
    body(
      source('android/src/main/java/com/utexo/rgblibrn/RgbLibDtos.kt'),
      'internal fun rgbDto(v: Metadata)'
    ).includes('"ticker" to v.ticker?.let { it },')
  );
  assert.ok(
    body(
      source('ios/RgbLibDtos.swift'),
      'func rgbDto(_ v: RGBLib.Metadata)'
    ).includes('"ticker": v.ticker.map { $0 as Any } ?? NSNull(),')
  );
});
test('beta.9: inspectPsbt gives feeSat null when the outputs exceed the inputs', async () => {
  const inspection = (feeSat) => ({
    txid: 'a'.repeat(64),
    inputs: [],
    outputs: [],
    totalInputSat: '1',
    totalOutputSat: '2',
    feeSat,
    signatureCount: 0,
    sizeVbytes: '10',
  });
  let feeSat = null;
  const { wallet } = fixture({
    async inspectPsbt() {
      return inspection(feeSat);
    },
  });
  await wallet.init();
  const none = await wallet.inspectPsbt('cHNidP8=');
  assert.ok('feeSat' in none);
  assert.equal(none.feeSat, null);
  // The iOS bridge may drop a null field: it still reads as null.
  feeSat = undefined;
  assert.equal((await wallet.inspectPsbt('cHNidP8=')).feeSat, null);
  feeSat = '5';
  assert.equal((await wallet.inspectPsbt('cHNidP8=')).feeSat, 5);
  await wallet.dispose();
});
test('beta.9: rgb-lib errors of dry runs, ends and IFA/BFA map to stable codes', () => {
  const mapped = (code) =>
    toBackendError(Object.assign(new Error(code), { code }), 'op');
  for (const [variant, expected] of [
    ['InvalidTicker', 'INVALID_PARAMS'],
    // The bridges report rgb-lib's own names.
    ['RecipientIDDuplicated', 'INVALID_PARAMS'],
    ['InvalidRecipientID', 'INVALID_PARAMS'],
    ['Offline', 'WALLET_OFFLINE'],
    ['UnknownTransfer', 'NATIVE_ERROR'],
    ['CannotEndTransfer', 'NATIVE_ERROR'],
    ['UnknownRgbSchema', 'NATIVE_ERROR'],
  ]) {
    const error = mapped(`RGB_LIB_${variant}`);
    assert.equal(error.code, expected, variant);
    // The variant stays readable on the cause.
    assert.equal(error.cause.code, `RGB_LIB_${variant}`);
  }
});
test('beta.9: native bridges pass an optional IFA/BFA ticker and a nullable fee', () => {
  const source = (file) =>
    fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const kotlin = source(
    'android/src/main/java/com/utexo/rgblibrn/RgbLibSessionStore.kt'
  );
  const swift = source('ios/RgbLibSwiftHelper.swift');
  for (const method of ['issueAssetIfa', 'issueAssetBfa']) {
    assert.ok(kotlin.includes(`w.${method}(optional(p,"ticker"),`), method);
    assert.ok(
      swift.includes(`w.${method}(ticker: p.optional("ticker"),`),
      method
    );
  }
  // NIA and UDA still require a ticker.
  assert.ok(kotlin.includes('w.issueAssetNia(p.getString("ticker"),'));
  assert.ok(swift.includes('w.issueAssetNia(ticker: p.string("ticker"),'));
  assert.ok(
    source('android/src/main/java/com/utexo/rgblibrn/RgbLibDtos.kt').includes(
      '"feeSat" to v.feeSat?.let { it.toString() },'
    )
  );
  assert.ok(
    source('ios/RgbLibDtos.swift').includes(
      '"feeSat": v.feeSat.map { String($0) as Any } ?? NSNull(),'
    )
  );
  // Every begin reserves: no dry run reaches native (its end would reject
  // with UnknownTransfer since rgb-lib 0.3.0-beta.9).
  const begins = [
    'sendBegin',
    'createUtxosBegin',
    'sendBtcBegin',
    'inflateBegin',
    'burnBegin',
    'drainToBegin',
    'linkBegin',
  ];
  assert.doesNotMatch(swift, /dryRun: true/);
  for (const begin of begins) {
    // Swift names the argument; Kotlin passes it last, positionally.
    assert.match(
      swift,
      new RegExp(`\\.${begin}\\([^\\n]*dryRun: false\\)`),
      begin
    );
    const calls = kotlin.match(
      new RegExp(`\\.${begin}\\(online\\(s\\)[^\\n]*`, 'g')
    );
    assert.ok(calls?.length, begin);
    for (const call of calls) assert.match(call, /,false\)/, begin);
  }
  assert.equal(swift.match(/dryRun: /g).length, begins.length);
});
test('beta.9: a send ended again while it waits for its counterparty returns its result', async () => {
  // rgb-lib 0.3.0-beta.9 ends a send only while it is Initiated: a retry
  // after a lost response gets CannotEndTransfer for a send it already ended.
  const { wallet } = await beginEndWallet({
    async sendEnd() {
      throw cannotEnd();
    },
    async listTransfers() {
      return [
        nativeTransfer({
          kind: 'Send',
          status: 'WaitingCounterparty',
          batchTransferIdx: 5,
        }),
      ];
    },
  });
  assert.deepEqual(
    await wallet.beginEnd.onchainSendEnd({ signedPsbt: BUILT.psbt }),
    { txid: BUILT.txid, batchTransferIdx: 5 }
  );
  await wallet.dispose();
});
test('entropy: a first end returns it exactly, an end repeated after a lost response has none', async () => {
  const entropy = '18446744073709551615';
  let lost = false;
  const ended = (kind) => async () => {
    if (lost) throw cannotEnd();
    return { txid: BUILT.txid, batchTransferIdx: kind, entropy };
  };
  const { wallet } = await beginEndWallet({
    sendEnd: ended(5),
    inflateEnd: ended(6),
    burnEnd: ended(21),
    async listTransfers() {
      return [
        nativeTransfer({ kind: 'Send', batchTransferIdx: 5 }),
        nativeTransfer({ kind: 'Inflation', batchTransferIdx: 6 }),
        nativeTransfer({ kind: 'Burn', batchTransferIdx: 21 }),
      ];
    },
  });
  const signed = { signedPsbt: BUILT.psbt };
  const ends = () => [
    wallet.beginEnd.onchainSendEnd(signed),
    wallet.beginEnd.inflateEnd(signed),
    wallet.beginEnd.burnEnd(signed),
  ];
  assert.deepEqual(await Promise.all(ends()), [
    { txid: BUILT.txid, batchTransferIdx: 5, entropy: 18446744073709551615n },
    { txid: BUILT.txid, batchTransferIdx: 6, entropy: 18446744073709551615n },
    { txid: BUILT.txid, batchTransferIdx: 21, entropy: 18446744073709551615n },
  ]);
  lost = true;
  const repeated = await Promise.all(ends());
  assert.deepEqual(repeated, [
    { txid: BUILT.txid, batchTransferIdx: 5 },
    { txid: BUILT.txid, batchTransferIdx: 6 },
    { txid: BUILT.txid, batchTransferIdx: 21 },
  ]);
  for (const result of repeated) assert.equal('entropy' in result, false);
  await wallet.dispose();
});
test('entropy: a native entropy that is not a u64 decimal is refused', async () => {
  for (const entropy of [null, 7, '-1', '18446744073709551616', '1e3']) {
    const { wallet } = await beginEndWallet({
      async burnEnd() {
        return { txid: BUILT.txid, batchTransferIdx: 21, entropy };
      },
    });
    await assert.rejects(
      wallet.beginEnd.burnEnd({ signedPsbt: BUILT.psbt }),
      code('INVALID_NATIVE_RESPONSE')
    );
    await wallet.dispose();
  }
});
test('the bridges report rgb-lib error names: the table covers every UniFFI variant', async (t) => {
  const { rustVariants, uniffiVariants, errorNames } =
    await import('../scripts/generate-rgb-lib-error-names.mjs');
  const json = JSON.parse(
    fs.readFileSync(
      new URL('../src/bindings/rgb-lib/error-names.json', import.meta.url),
      'utf8'
    )
  );
  assert.equal(json.sourceRevision, RGB_LIB_REVISION);
  assert.equal(json.sourceRevision, RGB_LIB_ANDROID_REVISION);
  // UniFFI's UpperCamelCase hides rgb-lib's capitals; the values are rgb-lib's.
  assert.equal(json.names.RecipientIdDuplicated, 'RecipientIDDuplicated');
  assert.equal(json.names.Io, 'IO');
  assert.equal(json.names.UnknownRgbSchema, 'UnknownRgbSchema');
  for (const [uniffi, rust] of Object.entries(json.names))
    assert.equal(uniffi.toLowerCase(), rust.toLowerCase());
  // The generator fails on a UniFFI variant that rgb-lib does not have.
  const rust = rustVariants(
    '#[derive(Debug)]\npub enum Error {\n    /// doc\n    RecipientIDDuplicated,\n    IO {\n        details: String,\n    },\n}\n'
  );
  assert.deepEqual(rust, ['RecipientIDDuplicated', 'IO']);
  assert.deepEqual(errorNames(rust, ['RecipientIdDuplicated', 'Io']), {
    RecipientIdDuplicated: 'RecipientIDDuplicated',
    Io: 'IO',
  });
  assert.throws(() => errorNames(rust, ['NewVariant']), /NewVariant/);
  // Both bridges translate through the generated table.
  const source = (file) =>
    fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  assert.match(
    source('android/src/main/java/com/utexo/rgblibrn/RgbLibSessionStore.kt'),
    /"RGB_LIB_" \+ rgbLibErrorName\(error\.javaClass\.simpleName\)/
  );
  assert.match(
    source('ios/RgbLibSwiftHelper.swift'),
    /"RGB_LIB_" \+ rgbLibErrorName\(/
  );
  // The installed iOS bindings (`npm run bindings:rgb-lib`, macOS) have no
  // variant the table lacks.
  const file = new URL(
    '../ios/RgbLibBindings/RGBLib.xcframework/ios-arm64_x86_64-simulator/RGBLib.framework/Modules/RGBLib.swiftmodule/x86_64-apple-ios-simulator.swiftinterface',
    import.meta.url
  );
  if (!fs.existsSync(file)) return t.skip('iOS bindings not installed');
  assert.deepEqual(
    uniffiVariants(fs.readFileSync(file, 'utf8')).sort(),
    Object.keys(json.names).sort()
  );
});
