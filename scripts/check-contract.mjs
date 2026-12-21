#!/usr/bin/env node
/**
 * Runtime contract conformance for @utexo/rgb-sdk-rn.
 *
 * Runs core's engine suite (`runEngineConformanceChecks` from
 * `@utexo/rgb-sdk-core/conformance`) on `RgbLibRn` with a minimal runner
 * supplied here, so this package needs no test toolchain.
 *
 * What it proves that TypeScript cannot: at runtime the engine has every base
 * method and every method of the extensions it declares, has no method of an
 * undeclared extension (where always-throwing stubs would hide), embeds the
 * contract version it claims, and reports capabilities that match its
 * carriers. With `createEngine` (a ready engine over a fake native module)
 * it also calls the engine: the refusals core requires before any side
 * effect, `refresh` options, and `bigint` RGB amounts. The legacy
 * IUTEXOProtocol suite is RLN-shaped and is not run here.
 *
 * Usage:
 *   npm run build && npm run check:contract
 *
 * Exit 0 when every check passes, 1 otherwise.
 */

import assert from 'node:assert/strict';
import { HDKey } from '@scure/bip32';
import { assertEngineContract, isEngineError } from '@utexo/rgb-sdk-core';
import { runEngineConformanceChecks } from '@utexo/rgb-sdk-core/conformance';
import { RgbLibRn } from '../lib/module/wallet/rgb-lib/rgb-lib-rn.js';
import {
  RGB_LIB_BRIDGE_VERSION,
  RGB_LIB_REVISION,
  RGB_LIB_VERSION,
} from '../lib/module/wallet/rgb-lib/config.js';

// ── Minimal describe/it/expect ───────────────────────────────────────────────

let passed = 0;
const failures = [];
const stack = [];
const pending = [];

const describe = (name, fn) => {
  stack.push(name);
  fn();
  stack.pop();
};

const it = (name, fn) => {
  const title = [...stack, name].join(' › ');
  pending.push(async () => {
    try {
      await fn();
      passed += 1;
    } catch (e) {
      failures.push({
        title,
        message: e instanceof Error ? e.message : String(e),
      });
    }
  });
};

const expect = (actual) => ({
  toBe(expected) {
    if (!Object.is(actual, expected)) {
      throw new Error(
        `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      );
    }
  },
  toContain(expected) {
    if (!Array.isArray(actual) || !actual.includes(expected)) {
      throw new Error(
        `expected ${JSON.stringify(actual)} to contain ${JSON.stringify(expected)}`
      );
    }
  },
});

// ── Engine contract (SharedWalletApi), rgb-lib ───────────────────────────────

/** Any native call fails the check: construction and the contract check need none. */
let nativeLoads = 0;
const noNative = () => {
  nativeLoads += 1;
  throw new Error('Unexpected native binding load');
};
const createRgbLibSync = (keys = { mnemonic: 'test mnemonic' }) =>
  new RgbLibRn(
    { network: 'regtest', storageDirPath: '/tmp/rgb-lib-conformance' },
    keys,
    noNative
  );

/** Above 2^53: an amount a `number` cannot hold. */
const BIG = '18446744073709551615';
const nativeBalance = {
  settled: BIG,
  future: BIG,
  spendable: '9007199254740993',
};
/**
 * The native calls a ready engine needs for core's call checks. Every other
 * call fails the check: the refusals must come before any of them.
 */
const fakeNative = () => {
  const calls = [];
  const allowed = {
    getRuntimeInfo: async () => ({
      version: RGB_LIB_VERSION,
      sourceRevision: RGB_LIB_REVISION,
      bridgeVersion: RGB_LIB_BRIDGE_VERSION,
      burn: true,
      consignment: true,
      bfa: true,
    }),
    openWallet: async () => 'handle',
    getWalletIdentity: async () => ({
      id: 'identity',
      network: 'regtest',
      masterFingerprint: 'abcdef12',
      reuseAddresses: false,
      reuseColoredAddresses: false,
    }),
    goOnline: async () => undefined,
    closeWallet: async () => undefined,
    listAssets: async () => [
      {
        schema: 'Nia',
        assetId: 'rgb:nia',
        ticker: 'NIA',
        name: 'Nia',
        details: null,
        precision: 0,
        issuedSupply: BIG,
        initialSupply: null,
        maxSupply: null,
        knownCirculatingSupply: null,
        timestamp: '1',
        addedAt: '2',
        balance: nativeBalance,
        media: null,
        token: null,
        rejectListUrl: null,
      },
      // rgb-lib 0.3.0-beta.9: IFA and BFA issued without a ticker.
      ...['Ifa', 'Bfa'].map((schema) => ({
        schema,
        assetId: `rgb:${schema.toLowerCase()}`,
        ticker: null,
        name: schema,
        details: null,
        precision: 0,
        issuedSupply: null,
        initialSupply: BIG,
        maxSupply: schema === 'Ifa' ? BIG : null,
        knownCirculatingSupply: BIG,
        timestamp: '1',
        addedAt: '2',
        balance: nativeBalance,
        media: null,
        token: null,
        rejectListUrl: null,
      })),
    ],
    getAssetBalance: async () => nativeBalance,
    getBtcBalance: async () => ({
      vanilla: { settled: '1000', future: '1000', spendable: '1000' },
      colored: { settled: '0', future: '0', spendable: '0' },
    }),
    refresh: async () => [],
    // core's batch call check pays this invoice (amount 5) with amount 6:
    // the engine must refuse it from the decoded invoice, offline.
    receive: async () => ({
      invoice: 'rgb:invoice-5',
      recipientId: 'recipient-5',
      expirationTimestamp: String(Math.floor(Date.now() / 1000) + 86400),
      batchTransferIdx: 1,
      publicKey: 'key',
      address: null,
    }),
    decodeInvoice: async (_handle, invoice) => ({
      recipientId: `recipient-of-${invoice}`,
      assetSchema: 'Nia',
      assetId: 'rgb:nia',
      assignment: { type: 'Fungible', amount: '5' },
      assignmentName: null,
      network: 'regtest',
      expirationTimestamp: String(Math.floor(Date.now() / 1000) + 86400),
      transportEndpoints: ['rpc://localhost:3001/json-rpc'],
      publicKey: null,
      encryption: 'Required',
      unknownQueryParams: [],
    }),
  };
  const native = new Proxy(allowed, {
    get(target, key) {
      if (typeof key !== 'string') return undefined;
      return async (...args) => {
        calls.push(key);
        const call = target[key];
        if (!call) throw new Error(`Unexpected native call: ${key}`);
        return call(...args);
      };
    },
  });
  return { native, calls };
};
const createReadyEngine = async () => {
  const { native } = fakeNative();
  const wallet = new RgbLibRn(
    {
      network: 'regtest',
      storageDirPath: '/tmp/rgb-lib-conformance-ready',
      indexerUrl: 'http://localhost:3000',
      proxyEndpoint: 'rpc://localhost:3001/json-rpc',
    },
    { mnemonic: 'test mnemonic' },
    () => native
  );
  await wallet.init();
  await wallet.goOnline();
  return wallet;
};

runEngineConformanceChecks({
  name: 'rgb-sdk-rn RgbLibRn',
  engineClass: RgbLibRn,
  createEngineSync: createRgbLibSync,
  extensions: [
    'restartable',
    'fileBackup',
    'backupExport',
    'maintenance',
    'burn',
    'consignment',
    'consignmentFile',
    'indexerCheck',
    'assetMetadata',
    'receivedMint',
    'fileIssuance',
    'txidLookup',
    'addressRotation',
    'vssBackup',
    'vssRestore',
    'vssBackupInfo',
  ],
  createEngine: createReadyEngine,
  describe,
  it,
  expect,
});

describe('rgb-sdk-rn RgbLibRn — contract version', () => {
  it('rejects an unaccepted contract version before init, with no native call', () => {
    const wallet = createRgbLibSync();
    assert.throws(
      () => assertEngineContract(wallet, ['3']),
      (error) => isEngineError(error, 'ENGINE_CONTRACT_MISMATCH')
    );
    assert.equal(wallet.isDisposed(), false);
    assert.equal(nativeLoads, 0);
  });
});

/** A testnet account xpub, for a watch-only wallet. */
const tpub = (byte) =>
  HDKey.fromMasterSeed(new Uint8Array(32).fill(byte), {
    private: 0x04358394,
    public: 0x043587cf,
  }).publicExtendedKey;

describe('rgb-sdk-rn RgbLibRn — refusals before any native call', () => {
  it('drainTo without destroyAssets: true makes no call, even watch-only', async () => {
    const { native, calls } = fakeNative();
    const wallet = new RgbLibRn(
      { network: 'regtest', storageDirPath: '/tmp/rgb-lib-conformance-wo' },
      {
        accountXpubVanilla: tpub(1),
        accountXpubColored: tpub(2),
        masterFingerprint: 'abcdef12',
      },
      () => native
    );
    for (const call of [
      () => wallet.drainTo({ address: 'bcrt1q' }),
      () => wallet.beginEnd.drainToBegin({ address: 'bcrt1q' }),
    ])
      await assert.rejects(call(), (error) =>
        isEngineError(error, 'INVALID_PARAMS')
      );
    assert.deepEqual(calls, []);
  });
});

// ── Run ──────────────────────────────────────────────────────────────────────

for (const run of pending) await run();

if (failures.length > 0) {
  console.error(
    `\n✗ rgb-sdk-rn contract conformance — ${failures.length} failed, ${passed} passed\n`
  );
  for (const f of failures) console.error(`  ✗ ${f.title}\n      ${f.message}`);
  process.exit(1);
}

console.log(`✓ rgb-sdk-rn contract conformance — ${passed} checks passed`);
