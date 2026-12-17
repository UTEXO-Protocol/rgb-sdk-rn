import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  decryptData,
  encryptData,
  fromHex,
  toHex,
} from '../lib/module/wallet/vss/crypto.js';
import { buildAuthToken } from '../lib/module/wallet/vss/auth.js';
import { VssBackupClient } from '../lib/module/wallet/vss/client.js';
import {
  decodeBackupBlob,
  encodeBackupBlob,
} from '../lib/module/wallet/vss/blob.js';
import {
  parseVssState,
  restoredVssState,
  serializeVssState,
  uploadBackup,
} from '../lib/module/wallet/vss/state.js';
import {
  deriveLegacyVssBackupPassword,
  deriveVssSecrets,
  legacyVssSecrets,
  rnVssStoreId,
  vssSecretsFromMnemonic,
} from '../lib/module/wallet/vss/keys.js';
import { encodeBase64 } from '../lib/module/wallet/rgb-lib/base64.js';
import { RgbLibRn } from '../lib/module/wallet/rgb-lib/rgb-lib-rn.js';
import {
  RGB_LIB_VERSION,
  RGB_LIB_REVISION,
  RGB_LIB_BRIDGE_VERSION,
  resolveVss,
} from '../lib/module/wallet/rgb-lib/config.js';
import {
  deriveVssSigningKeyFromMnemonic,
  findWalletSettingMismatch,
} from '@utexo/rgb-sdk-core';
import { createHmac, pbkdf2Sync } from 'node:crypto';
import { HDKey } from '@scure/bip32';

const TESTNET = { private: 0x04358394, public: 0x043587cf };

/** Made by tests/fixtures/vss-vectors (rgb-lib-wasm's own code, in Rust). */
const vectors = JSON.parse(
  fs.readFileSync(new URL('./fixtures/vss-vectors.json', import.meta.url))
);
const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const FINGERPRINT = '73c5da0a';
const code = (expected) => (error) => {
  assert.equal(error.code, expected);
  return true;
};
const vectorData = (length) =>
  Uint8Array.from({ length }, (_, j) => (j * 7) % 251);

// ── Protobuf, decoded independently of src/wallet/vss/protobuf.ts ──────────

function readFields(bytes) {
  const out = [];
  let pos = 0;
  const varint = () => {
    let result = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const b = bytes[pos++];
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return result;
    }
  };
  while (pos < bytes.length) {
    const tag = Number(varint());
    const field = tag >> 3;
    if ((tag & 7) === 0) out.push([field, BigInt.asIntN(64, varint())]);
    else {
      const len = Number(varint());
      out.push([field, bytes.subarray(pos, pos + len)]);
      pos += len;
    }
  }
  return out;
}
const text = (b) => new TextDecoder().decode(b);
function keyValue(bytes) {
  const kv = { key: '', version: 0, value: new Uint8Array(0) };
  for (const [f, v] of readFields(bytes)) {
    if (f === 1) kv.key = text(v);
    if (f === 2) kv.version = Number(v);
    if (f === 3) kv.value = v.slice();
  }
  return kv;
}
function varintBytes(n) {
  const out = [];
  let v = BigInt.asUintN(64, BigInt(n));
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}
const lenField = (field, bytes) => [
  ...varintBytes((field << 3) | 2),
  ...varintBytes(bytes.length),
  ...bytes,
];
const intField = (field, n) => [...varintBytes(field << 3), ...varintBytes(n)];

/**
 * In-memory vss-server: a new key is written at version 0 and stored at 1,
 * every write and delete must name the current version, and a putObjects
 * call applies all of its items or none. Checks the SigsAuth token.
 */
function vssServer({ perUser = false } = {}) {
  const stores = new Map();
  const requests = [];
  const server = {
    stores,
    requests,
    /** Runs before a putObjects call is applied; may throw or write. */
    beforePut: undefined,
    pubkeys: new Set(),
    store(id) {
      if (!stores.has(id)) stores.set(id, new Map());
      return stores.get(id);
    },
    error(errorCode, message) {
      return {
        status: errorCode === 4 ? 404 : errorCode === 5 ? 401 : 409,
        body: Uint8Array.from([
          ...intField(1, errorCode),
          ...lenField(2, new TextEncoder().encode(message)),
        ]),
      };
    },
    async handle({ url, body, headers }) {
      const token = headers.Authorization;
      const pubkey = fromHex(token.slice(0, 66));
      const signature = fromHex(token.slice(66, 194));
      const timestamp = token.slice(194);
      const message = new Uint8Array([
        ...new TextEncoder().encode(
          'VSS Signature Authorizer Signing Salt Constant..................'
        ),
        ...pubkey,
        ...new TextEncoder().encode(timestamp),
      ]);
      if (!secp.verify(signature, sha256(message), pubkey, { prehash: false }))
        return server.error(5, 'bad signature');
      server.pubkeys.add(toHex(pubkey));
      const endpoint = url.split('/').pop();
      requests.push(endpoint);
      const fields = readFields(body);
      const storeId = text(fields.find(([f]) => f === 1)[1]);
      // vss-server keeps each signing key's data apart.
      const name = perUser ? `${toHex(pubkey)}:${storeId}` : storeId;
      if (endpoint === 'getObject') {
        const key = text(fields.find(([f]) => f === 2)[1]);
        const kv = stores.get(name)?.get(key);
        if (!kv) return server.error(4, `no key ${key}`);
        return {
          status: 200,
          body: Uint8Array.from(
            lenField(
              2,
              Uint8Array.from([
                ...lenField(1, new TextEncoder().encode(key)),
                ...intField(2, kv.version),
                ...lenField(3, kv.value),
              ])
            )
          ),
        };
      }
      const store = server.store(name);
      if (endpoint === 'putObjects') {
        if (server.beforePut) await server.beforePut(storeId, fields);
        const puts = fields
          .filter(([f]) => f === 3)
          .map(([, v]) => keyValue(v));
        const deletes = fields
          .filter(([f]) => f === 4)
          .map(([, v]) => keyValue(v));
        for (const kv of [...puts, ...deletes]) {
          const current = store.get(kv.key)?.version ?? 0;
          if (kv.version !== -1 && kv.version !== current)
            return server.error(1, `version conflict on ${kv.key}`);
        }
        for (const kv of puts)
          store.set(kv.key, {
            version: (store.get(kv.key)?.version ?? 0) + 1,
            value: kv.value,
          });
        for (const kv of deletes) store.delete(kv.key);
        return { status: 200, body: new Uint8Array(0) };
      }
      return server.error(2, 'unknown endpoint');
    },
  };
  server.transport = (request) => server.handle(request);
  return server;
}

const signingKey = fromHex(vectors.signingKey);
const client = (server, config = {}) =>
  new VssBackupClient(
    {
      serverUrl: 'http://vss.test/vss',
      storeId: 'store',
      signingKey,
      fingerprint: FINGERPRINT,
      network: 'regtest',
      ...config,
    },
    { transport: server.transport }
  );
const KEY = `backup/wallet/${FINGERPRINT}/regtest`;

/** One install: its client and the state native would keep on its disk. */
function install(server, config) {
  const i = {
    client: client(server, config),
    disk: null,
    async upload(payload) {
      const save = async (state) => {
        i.disk = serializeVssState(state);
      };
      const result = await uploadBackup(
        i.client,
        payload,
        parseVssState(i.disk),
        save
      );
      if (!i.killed) await save(result.state);
      return result.version;
    },
    async restore() {
      const { archive, version } = await i.client.download();
      i.disk = serializeVssState(restoredVssState(i.client.target, version));
      return archive;
    },
  };
  return i;
}
const kind = (expected) => (error) => {
  assert.equal(error.kind, expected);
  return true;
};
/** The server handles the next putObjects call, but its response is lost. */
function loseNextResponse(server) {
  return {
    transport: async (request) => {
      const response = await server.transport(request);
      if (request.url.endsWith('putObjects') && !server.lost) {
        server.lost = true;
        throw new Error('connection lost');
      }
      return response;
    },
  };
}

// ── Crypto and auth, against rgb-lib-wasm ──────────────────────────────────

test('encryptData matches rgb-lib-wasm byte for byte', () => {
  const metadata = { salt: vectors.salt, nonce: vectors.nonce, version: 1 };
  for (const v of vectors.encrypt) {
    const data = vectorData(v.length);
    assert.equal(
      toHex(encryptData(data, signingKey, metadata)),
      v.ciphertext,
      `length ${v.length}`
    );
    assert.deepEqual(
      decryptData(fromHex(v.ciphertext), signingKey, metadata),
      data
    );
  }
});

test('decryptData refuses truncated, extended and tampered payloads', () => {
  const metadata = { salt: vectors.salt, nonce: vectors.nonce, version: 1 };
  const sealed = fromHex(
    vectors.encrypt.find((v) => v.length === 600).ciphertext
  );
  // Cut at a block boundary: rgb-lib-wasm accepts this, the SDK does not.
  assert.throws(() =>
    decryptData(sealed.subarray(0, 255), signingKey, metadata)
  );
  assert.throws(() =>
    decryptData(sealed.subarray(0, 300), signingKey, metadata)
  );
  const tampered = sealed.slice();
  tampered[10] ^= 1;
  assert.throws(() => decryptData(tampered, signingKey, metadata));
  const otherKey = signingKey.slice();
  otherKey[0] ^= 1;
  assert.throws(() => decryptData(sealed, otherKey, metadata));
});

test('the SigsAuth token matches rgb-lib-wasm', () => {
  assert.equal(
    buildAuthToken(signingKey, vectors.authToken.now),
    vectors.authToken.token
  );
});

test('derived secrets: store id, a backup password apart from the signing key', () => {
  assert.equal(
    rnVssStoreId(FINGERPRINT, 'utexo', 'taproot'),
    `wallet_${FINGERPRINT}_utexo_taproot_rn`
  );
  // One mnemonic, one fingerprint: each network and witness gets its own store.
  assert.notEqual(
    rnVssStoreId(FINGERPRINT, 'mainnet', 'taproot'),
    rnVssStoreId(FINGERPRINT, 'signet', 'taproot')
  );
  assert.notEqual(
    rnVssStoreId(FINGERPRINT, 'mainnet', 'taproot'),
    rnVssStoreId(FINGERPRINT, 'mainnet', 'segwit-v0')
  );
  const password = deriveLegacyVssBackupPassword(MNEMONIC);
  assert.match(password, /^[0-9a-f]{64}$/);
  assert.notEqual(password, deriveVssSigningKeyFromMnemonic(MNEMONIC));
  assert.equal(deriveLegacyVssBackupPassword(` ${MNEMONIC} `), password);
  assert.throws(() => deriveLegacyVssBackupPassword('not a mnemonic'));
});

test('VSS secrets come from the BIP-39 seed, with the domains of wdk-wallet-rgb', () => {
  // Computed here with node:crypto, independently of the SDK's code.
  const seed = pbkdf2Sync(MNEMONIC, 'mnemonic', 2048, 64, 'sha512');
  const hmacHex = (domain) =>
    createHmac('sha256', domain).update(seed).digest('hex');
  const secrets = vssSecretsFromMnemonic(MNEMONIC);
  assert.equal(toHex(secrets.signingKey), hmacHex('utexo-vss-signing-key-v1'));
  assert.equal(secrets.password, hmacHex('utexo-vss-backup-password-v1'));
  assert.deepEqual(deriveVssSecrets(new Uint8Array(seed)), secrets);
  assert.deepEqual(vssSecretsFromMnemonic(` ${MNEMONIC} `), secrets);
  assert.throws(() => deriveVssSecrets(new Uint8Array(32)));
  assert.throws(() => vssSecretsFromMnemonic('not a mnemonic'));
  // The earlier secrets, from the phrase text, are another identity.
  const legacy = legacyVssSecrets(MNEMONIC);
  assert.equal(
    toHex(legacy.signingKey),
    deriveVssSigningKeyFromMnemonic(MNEMONIC)
  );
  assert.equal(legacy.password, deriveLegacyVssBackupPassword(MNEMONIC));
  assert.notEqual(toHex(legacy.signingKey), toHex(secrets.signingKey));
  assert.notEqual(legacy.password, secrets.password);
});

test('encodeBase64 matches Buffer for every length mod 3', () => {
  for (const length of [0, 1, 2, 3, 4, 5, 12287, 12288, 12289, 40000]) {
    const bytes = vectorData(length);
    assert.equal(encodeBase64(bytes), Buffer.from(bytes).toString('base64'));
  }
});

// ── Client against the in-memory server ────────────────────────────────────

test('a backup is one blob under backup/wallet/<fingerprint>/<network>', async () => {
  const server = vssServer();
  const a = install(server);
  const payload = vectorData(5000);
  assert.equal(await a.client.version(), undefined);
  assert.equal(await a.upload(payload), 1);
  const store = server.stores.get('store');
  assert.deepEqual([...store.keys()], [KEY]);
  // version ‖ salt ‖ nonce ‖ ciphertext of (length ‖ fingerprint ‖ payload),
  // read here with the primitives the Rust vectors check.
  const blob = store.get(KEY).value;
  assert.equal(blob[0], 1);
  const plain = decryptData(blob.subarray(52), signingKey, {
    salt: toHex(blob.subarray(1, 33)),
    nonce: toHex(blob.subarray(33, 52)),
    version: 1,
  });
  assert.equal(plain[0], FINGERPRINT.length);
  assert.equal(text(plain.subarray(1, 9)), FINGERPRINT);
  assert.deepEqual(plain.slice(9), payload);

  assert.deepEqual(await a.client.download(), { archive: payload, version: 1 });
  assert.equal(await a.upload(vectorData(10)), 2);
  assert.equal(await a.client.version(), 2);
  // A new salt and nonce for every backup.
  assert.notDeepEqual(
    store.get(KEY).value.subarray(1, 52),
    blob.subarray(1, 52)
  );
  assert.deepEqual(
    [...server.pubkeys],
    [toHex(secp.getPublicKey(signingKey, true))]
  );
});

test('a new install cannot replace a backup it has not restored', async () => {
  const server = vssServer();
  const a = install(server);
  const b = install(server);
  await a.upload(vectorData(10));
  // Asking for the version, or trying again, never allows the overwrite.
  assert.equal(await b.client.version(), 1);
  await assert.rejects(b.upload(new Uint8Array(0)), kind('conflict'));
  await assert.rejects(b.upload(new Uint8Array(0)), kind('conflict'));
  assert.deepEqual((await a.client.download()).archive, vectorData(10));
  assert.deepEqual(await b.restore(), vectorData(10));
  assert.equal(await b.upload(vectorData(20)), 2);
});

test('an install behind the server conflicts until it restores', async () => {
  const server = vssServer();
  const a = install(server);
  const b = install(server);
  await a.upload(vectorData(10));
  await b.restore();
  await b.upload(vectorData(20));
  for (let i = 0; i < 3; i++)
    await assert.rejects(a.upload(vectorData(30)), kind('conflict'));
  assert.deepEqual((await b.client.download()).archive, vectorData(20));
  await a.restore();
  assert.equal(await a.upload(vectorData(30)), 3);
});

test('a lost response is not a conflict with our own upload', async () => {
  for (const first of [true, false]) {
    const server = vssServer();
    const a = install(server);
    if (!first) await a.upload(vectorData(5));
    a.client = client(loseNextResponse(server));
    await assert.rejects(a.upload(vectorData(10)), kind('network'));
    // Stored, but this install does not know it yet.
    assert.equal(await a.client.version(), first ? 1 : 2);
    assert.equal(parseVssState(a.disk).pending, true);
    assert.equal(await a.upload(vectorData(20)), first ? 2 : 3);
    assert.deepEqual((await a.client.download()).archive, vectorData(20));
    assert.equal(parseVssState(a.disk).pending, false);
    assert.deepEqual(
      parseVssState(a.disk).targets[a.client.target].attempts,
      []
    );
  }
});

test('killed after the upload and before saving the version: the next upload recovers', async () => {
  const server = vssServer();
  const a = install(server);
  a.killed = true;
  await a.upload(vectorData(10));
  a.killed = false;
  assert.equal(await a.upload(vectorData(20)), 2);
});

test('a lost response followed by another install: a conflict', async () => {
  const server = vssServer();
  const a = install(server);
  a.client = client(loseNextResponse(server));
  await assert.rejects(a.upload(vectorData(10)), kind('network'));
  const b = install(server);
  await b.restore();
  await b.upload(vectorData(20));
  await assert.rejects(a.upload(vectorData(30)), kind('conflict'));
  assert.deepEqual((await b.client.download()).archive, vectorData(20));
});

test('a request the HTTP stack sent twice is one upload', async () => {
  const server = vssServer();
  const a = install({
    transport: async (request) => {
      if (request.url.endsWith('putObjects')) await server.transport(request);
      return server.transport(request);
    },
  });
  assert.equal(await a.upload(vectorData(10)), 1);
  assert.equal(await a.upload(vectorData(20)), 2);
});

test('an earlier upload that arrives late does not block the next one', async () => {
  const server = vssServer();
  let late;
  const a = install({
    transport: async (request) => {
      if (request.url.endsWith('putObjects')) {
        if (!late) {
          late = request;
          throw new Error('timed out');
        }
        if (late !== true) {
          // The first request reaches the server just before the second.
          const delayed = late;
          late = true;
          await server.transport(delayed);
        }
      }
      return server.transport(request);
    },
  });
  await assert.rejects(a.upload(vectorData(10)), kind('network'));
  assert.equal(await a.upload(vectorData(20)), 2);
  assert.deepEqual((await a.client.download()).archive, vectorData(20));
});

test('offline retries do not push out the id of a stored upload', async () => {
  const server = vssServer();
  const a = install(server);
  a.client = client(loseNextResponse(server));
  await assert.rejects(a.upload(vectorData(10)), kind('network'));
  const online = a.client;
  a.client = client({
    transport: async () => {
      throw new Error('offline');
    },
  });
  for (let i = 0; i < 20; i++)
    await assert.rejects(a.upload(vectorData(11)), kind('network'));
  a.client = online;
  assert.equal(await a.upload(vectorData(20)), 2);
});

test('a backup the server lost is created again', async () => {
  const server = vssServer();
  const a = install(server);
  await a.upload(vectorData(10));
  await a.upload(vectorData(10));
  server.stores.get('store').clear();
  assert.equal(await a.upload(vectorData(20)), 1);
  assert.equal(await a.upload(vectorData(30)), 2);
});

test('the upload is not sent unless its state was saved', async () => {
  const server = vssServer();
  await assert.rejects(
    uploadBackup(
      client(server),
      vectorData(10),
      parseVssState(null),
      async () => {
        throw new Error('disk full');
      }
    ),
    /disk full/
  );
  assert.equal(server.requests.includes('putObjects'), false);
});

test('a known version belongs to one server, store, key and network', async () => {
  const server = vssServer();
  const base = client(server).target;
  // A trailing slash is the same server.
  assert.equal(
    client(server, { serverUrl: 'http://vss.test/vss/' }).target,
    base
  );
  for (const config of [
    { serverUrl: 'http://other.test/vss' },
    { storeId: 'other' },
    { signingKey: new Uint8Array(32).fill(7) },
    { network: 'signet' },
    { fingerprint: 'ffffffff' },
  ])
    assert.notEqual(client(server, config).target, base);
  assert.match(base, /^[0-9a-f]{64}$/);

  // The version known for one store does not apply to another.
  const a = install(server);
  await a.upload(vectorData(10));
  const other = install(server, { storeId: 'other' });
  await other.upload(vectorData(20));
  a.client = client(server, { storeId: 'other' });
  await assert.rejects(a.upload(vectorData(30)), kind('conflict'));
  // And the first one is still known.
  a.client = client(server);
  assert.equal(await a.upload(vectorData(30)), 2);
});

test('a damaged state knows no version and reads as a backup due', async () => {
  const target = 'ab'.repeat(32);
  for (const damaged of [
    '',
    '{',
    'null',
    '[]',
    '{"pending":true}',
    JSON.stringify({ pending: false, targets: { x: { attempts: [] } } }),
    ...[0, -1, 1.5, '1', null].map((version) =>
      JSON.stringify({
        pending: false,
        targets: { [target]: { version, attempts: [] } },
      })
    ),
    JSON.stringify({ pending: false, targets: { [target]: null } }),
    JSON.stringify({
      pending: false,
      targets: { [target]: { version: 1, attempts: ['x'] } },
    }),
  ])
    assert.deepEqual(parseVssState(damaged), {
      pending: true,
      revision: 0,
      lastError: null,
      targets: {},
    });
  for (const damaged of [
    JSON.stringify({ pending: false, revision: -1, targets: {} }),
    JSON.stringify({ pending: false, revision: 1.5, targets: {} }),
    JSON.stringify({ pending: false, lastError: 3, targets: {} }),
  ])
    assert.equal(parseVssState(damaged).pending, true);
  assert.deepEqual(parseVssState(null), {
    pending: false,
    revision: 0,
    lastError: null,
    targets: {},
  });
  // A state written up to 1.0.0-beta.45 has no revision and no error.
  assert.deepEqual(
    parseVssState(
      JSON.stringify({
        pending: false,
        targets: { [target]: { version: 2, attempts: [] } },
      })
    ),
    {
      pending: false,
      revision: 0,
      lastError: null,
      targets: { [target]: { version: 2, attempts: [] } },
    }
  );
  const full = {
    pending: true,
    revision: 4,
    lastError: 'disk full',
    targets: { [target]: { version: 2, attempts: [] } },
  };
  assert.deepEqual(parseVssState(serializeVssState(full)), full);
  const good = restoredVssState(target, 3);
  assert.deepEqual(parseVssState(serializeVssState(good)), good);

  const server = vssServer();
  const a = install(server);
  await a.upload(vectorData(10));
  a.disk = '{';
  await assert.rejects(a.upload(vectorData(20)), kind('conflict'));
});

test('download refuses another wallet, an unknown version and bad data', async () => {
  const server = vssServer();
  const a = install(server);
  await assert.rejects(a.client.download(), kind('notFound'));
  await a.upload(vectorData(500));
  const store = server.stores.get('store');
  const good = store.get(KEY);
  const stored = async (value, expected) => {
    store.set(KEY, { version: 1, value });
    await assert.rejects(a.client.download(), kind(expected));
  };
  const flip = (index) => {
    const out = good.value.slice();
    out[index] ^= 1;
    return out;
  };
  // The fingerprint is inside the ciphertext.
  await stored(
    encodeBackupBlob(vectorData(5), 'ffffffff', signingKey).bytes,
    'fingerprintMismatch'
  );
  await stored(
    Uint8Array.from([2, ...good.value.subarray(1)]),
    'unsupportedVersion'
  );
  for (const index of [1, 33, 52, good.value.length - 1])
    await stored(flip(index), 'invalidBackup');
  await stored(good.value.subarray(0, 40), 'invalidBackup');
  await stored(good.value.subarray(0, 52), 'invalidBackup');
  await stored(good.value.subarray(0, 52 + 255), 'invalidBackup');
  await stored(new Uint8Array(0), 'invalidBackup');
  assert.throws(
    () => decodeBackupBlob(good.value, FINGERPRINT, new Uint8Array(32).fill(7)),
    kind('invalidBackup')
  );
  store.set(KEY, good);
  assert.deepEqual((await a.client.download()).archive, vectorData(500));
});

test('a response over the size limit is refused before its body is read', async () => {
  const limit = 256 * 1024 * 1024 + 64 * 1024;
  let bodyRead = false;
  const respond = (length) => async () => ({
    status: 200,
    headers: { get: () => String(length) },
    arrayBuffer: async () => {
      bodyRead = true;
      return new ArrayBuffer(0);
    },
  });
  const saved = globalThis.fetch;
  try {
    // The engine's own transport.
    const c = client({});
    globalThis.fetch = respond(limit + 1);
    await assert.rejects(c.version(), (e) => {
      assert.equal(e.kind, 'invalidResponse');
      assert.match(e.message, /too large/);
      return true;
    });
    assert.equal(bodyRead, false);
    globalThis.fetch = respond(limit);
    assert.equal(await c.version(), undefined);
    assert.equal(bodyRead, true);
  } finally {
    globalThis.fetch = saved;
  }
});

test('a larger upload gets more time', async () => {
  const server = vssServer();
  const timeouts = [];
  const a = install({
    transport: (request) => {
      if (request.url.endsWith('putObjects')) timeouts.push(request.timeoutMs);
      return server.transport(request);
    },
  });
  await a.upload(vectorData(100));
  await a.upload(vectorData(200_000));
  assert.ok(timeouts[0] >= 60_000 && timeouts[1] >= timeouts[0] + 3000);
});

test('server errors map to failure kinds', async () => {
  const cases = [
    [{ status: 401, body: Uint8Array.from([...intField(1, 5)]) }, 'auth'],
    [
      { status: 400, body: Uint8Array.from([...intField(1, 2)]) },
      'invalidRequest',
    ],
    [{ status: 500, body: Uint8Array.from([...intField(1, 3)]) }, 'server'],
    [{ status: 502, body: new TextEncoder().encode('<html>') }, 'server'],
    [
      { status: 200, body: Uint8Array.from([0x12, 0x05, 0x01]) },
      'invalidResponse',
    ],
  ];
  for (const [response, kind] of cases) {
    const c = client({ transport: async () => response });
    await assert.rejects(c.version(), (e) => {
      assert.equal(e.kind, kind);
      return true;
    });
  }
  const offline = client({
    transport: async () => {
      throw new Error('timeout');
    },
  });
  await assert.rejects(offline.version(), (e) => e.kind === 'network');
});

// ── RgbLibRn engine ────────────────────────────────────────────────────────

/** As vss-server: each signing key's data apart (stores named `<pubkey>:<id>`). */
const engineServer = () => vssServer({ perUser: true });
const storeNames = (server) =>
  [...server.stores.keys()].map((name) => name.split(':')[1]);

const runtime = {
  version: RGB_LIB_VERSION,
  sourceRevision: RGB_LIB_REVISION,
  bridgeVersion: RGB_LIB_BRIDGE_VERSION,
  burn: true,
  consignment: true,
  bfa: true,
};
const STORAGE = '/wallets/rgb-lib/vss';
const online = {
  indexerUrl: 'http://localhost:3000',
  proxyEndpoint: 'http://localhost:3001/json-rpc',
};

/** A native wallet whose whole state is one string; its backup is that string. */
function nativeWallet() {
  const n = {
    state: '',
    calls: [],
    changed: true,
    /** The file in the wallet directory: it outlives every backend. */
    vssState: null,
    /** What a replacing restore set aside until the next open. */
    previous: undefined,
    restoreError: undefined,
    /** Rejections of the next openWallet calls, in order. */
    openErrors: [],
    handles: 0,
    async getRuntimeInfo() {
      return runtime;
    },
    async openWallet(...args) {
      n.calls.push(['open', args[0]]);
      const error = n.openErrors.shift();
      if (error) {
        // As native: the wallet and its VSS state come back together.
        if (error.code === 'RESTORE_ROLLED_BACK' && n.previous)
          Object.assign(n, n.previous);
        n.previous = undefined;
        throw error;
      }
      n.previous = undefined;
      return `handle-${++n.handles}`;
    },
    async closeWallet(h) {
      n.calls.push(['close', h]);
    },
    async getWalletIdentity() {
      return {
        id: 'identity',
        network: 'regtest',
        masterFingerprint: FINGERPRINT,
        reuseAddresses: false,
        reuseColoredAddresses: false,
      };
    },
    async goOnline() {
      n.calls.push(['online']);
    },
    async exportBackup(handle, password) {
      n.calls.push(['exportBackup', handle, password]);
      n.changed = false;
      return Buffer.from(`archive:${n.state}`).toString('base64');
    },
    /** A file backup: rgb-lib clears its flag as for any backup. */
    async backup(handle, path, password) {
      n.calls.push(['backup', handle, path, password]);
      n.changed = false;
    },
    async backupInfo() {
      return { required: n.changed, vssState: n.vssState };
    },
    async setVssState(handle, state) {
      n.vssState = state;
    },
    async restoreBackupBytes(
      backup,
      password,
      dataDir,
      fingerprint,
      vssState,
      keepReplaced
    ) {
      n.calls.push([
        'restoreBackupBytes',
        password,
        dataDir,
        fingerprint,
        keepReplaced,
      ]);
      if (n.restoreError) throw n.restoreError;
      n.previous = { state: n.state, vssState: n.vssState };
      n.vssState = vssState;
      n.state = Buffer.from(backup, 'base64')
        .toString()
        .replace(/^archive:/, '');
    },
    async listAssets() {
      return n.state ? [{}] : [];
    },
    async listTransfers() {
      return [];
    },
    async listUnspents() {
      return [];
    },
    async listTransactions() {
      return [];
    },
  };
  return n;
}

function setup({
  params = {},
  keys = MNEMONIC,
  server = engineServer(),
  native = nativeWallet(),
} = {}) {
  const wallet = new RgbLibRn(
    {
      network: 'regtest',
      storageDirPath: STORAGE,
      vssUrl: 'http://vss.test/vss',
      ...online,
      ...params,
    },
    keys,
    () => native
  );
  return { wallet, native, server };
}

/** The engine's default transport uses fetch where there is no XMLHttpRequest. */
async function withServer(server, run) {
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const response = await server.handle({
      url,
      body: new Uint8Array(init.body),
      headers: init.headers,
    });
    return new Response(response.body, { status: response.status });
  };
  try {
    return await run();
  } finally {
    globalThis.fetch = saved;
  }
}

test('backupToVss uploads the archive under wallet_<fingerprint>_<network>_<witness>_rn with the seed-derived secrets', async () => {
  const { wallet, native, server } = setup();
  await withServer(server, async () => {
    await wallet.init();
    native.state = 'v1';
    assert.equal(await wallet.backupToVss(), 1);
    const { password, signingKey: seedKey } = vssSecretsFromMnemonic(MNEMONIC);
    assert.deepEqual(
      native.calls.find((c) => c[0] === 'exportBackup'),
      ['exportBackup', 'handle-1', password]
    );
    // Only the seed key's data: the legacy key was only read.
    assert.deepEqual(
      [...server.stores.keys()],
      [
        `${toHex(secp.getPublicKey(seedKey, true))}:wallet_${FINGERPRINT}_regtest_taproot_rn`,
      ]
    );
    assert.equal(await wallet.backupToVss(), 2);
    assert.deepEqual(await wallet.getVssBackupInfo(), {
      backupExists: true,
      serverVersion: 2,
      knownVersion: 2,
      backupRequired: false,
      lastBackupError: null,
      legacyBackup: false,
    });
    native.changed = true;
    assert.equal((await wallet.getVssBackupInfo()).backupRequired, true);
  });
});

test('a failed upload keeps backupRequired and reports lastBackupError', async () => {
  const { wallet, native, server } = setup();
  await withServer(server, async () => {
    await wallet.init();
    const saved = server.handle;
    server.handle = async (request) =>
      request.url.endsWith('putObjects')
        ? server.error(3, 'disk full')
        : saved(request);
    await assert.rejects(wallet.backupToVss(), code('VSS_ERROR'));
    assert.equal(native.changed, false);
    server.handle = saved;
    const info = await wallet.getVssBackupInfo();
    assert.equal(info.backupExists, false);
    assert.equal(info.serverVersion, null);
    assert.equal(info.backupRequired, true);
    assert.match(info.lastBackupError, /disk full/);
    await wallet.backupToVss();
    const after = await wallet.getVssBackupInfo();
    assert.equal(after.backupRequired, false);
    assert.equal(after.lastBackupError, null);
  });
});

test('a failed upload is still due after a restart', async () => {
  const server = engineServer();
  const first = setup({ server });
  await withServer(server, async () => {
    await first.wallet.init();
    const saved = server.handle;
    server.handle = async (request) =>
      request.url.endsWith('putObjects')
        ? server.error(3, 'disk full')
        : saved(request);
    await assert.rejects(first.wallet.backupToVss(), code('VSS_ERROR'));
    server.handle = saved;
    // rgb-lib's own flag was reset by the export; the mark on disk was not.
    assert.equal(first.native.changed, false);
    await first.wallet.dispose();

    const restarted = setup({ server, native: first.native });
    await restarted.wallet.init();
    const info = await restarted.wallet.getVssBackupInfo();
    assert.equal(info.backupRequired, true);
    // The error is kept with the wallet, across restarts.
    assert.match(info.lastBackupError, /disk full/);
    await restarted.wallet.backupToVss();
    assert.equal(
      (await restarted.wallet.getVssBackupInfo()).lastBackupError,
      null
    );
    assert.equal(parseVssState(first.native.vssState).pending, false);
    assert.equal(
      (await restarted.wallet.getVssBackupInfo()).backupRequired,
      false
    );
  });
});

test('a restored wallet that does not open keeps the previous wallet: INVALID_BACKUP', async () => {
  const server = engineServer();
  const { wallet, native } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    native.state = 'backed up';
    await wallet.backupToVss();
    const before = native.vssState;
    // Another install moves the server on; the restore of it is rolled back.
    const other = setup({ server });
    await other.wallet.init();
    await other.wallet.restoreFromVss();
    await other.wallet.backupToVss();
    native.openErrors.push(
      Object.assign(new Error('The restored wallet does not open'), {
        code: 'RESTORE_ROLLED_BACK',
      })
    );
    await assert.rejects(wallet.restoreFromVss({ overwrite: true }), (e) => {
      code('INVALID_BACKUP')(e);
      // The rollback stays in the cause chain (review R3).
      assert.equal(e.cause.cause.code, 'RESTORE_ROLLED_BACK');
      return true;
    });
    assert.deepEqual(
      native.calls.slice(-4).map((c) => c[0]),
      ['close', 'restoreBackupBytes', 'open', 'open']
    );
    // The previous wallet is open, with the version it knew: it still may
    // not replace the backup it failed to restore.
    assert.equal(native.vssState, before);
    assert.equal((await wallet.getVssBackupInfo()).serverVersion, 2);
    await assert.rejects(wallet.backupToVss(), code('VSS_VERSION_CONFLICT'));
  });
});

test('a restore whose wallet has other reuse settings is WALLET_SETTING_MISMATCH and keeps the previous wallet', async () => {
  const server = engineServer();
  const { wallet, native } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    native.state = 'backed up';
    await wallet.backupToVss();
    const before = native.vssState;
    // Native: the restored wallet refused the given flag, so it rolled back
    // and sent why (the rgb-lib error) with the rollback.
    native.openErrors.push(
      Object.assign(
        new Error(
          JSON.stringify({
            message:
              'The restored wallet does not open; the previous wallet was put back',
            cause: {
              code: 'RGB_LIB_WalletSettingMismatch',
              message: JSON.stringify({
                setting: 'address_reuse_colored_auto',
                expected: 'true',
                provided: 'false',
              }),
            },
          })
        ),
        { code: 'RESTORE_ROLLED_BACK' }
      )
    );
    const error = await wallet
      .restoreFromVss({ overwrite: true })
      .catch((e) => e);
    assert.equal(error.code, 'WALLET_SETTING_MISMATCH');
    assert.equal(error.operation, 'restoreFromVss');
    assert.equal(error.setting, 'reuseColoredAddresses');
    assert.equal(error.expected, 'true');
    assert.equal(error.provided, 'false');
    assert.match(error.message, /previous wallet was kept/);
    assert.equal(findWalletSettingMismatch(error), error);
    // The previous wallet is open again, with its own VSS state.
    assert.equal(native.vssState, before);
  });
});

test('init opens the previous wallet after a restore the app was killed in', async () => {
  const native = nativeWallet();
  native.openErrors.push(
    Object.assign(new Error('The restored wallet does not open'), {
      code: 'RESTORE_ROLLED_BACK',
    })
  );
  const { wallet } = setup({ native });
  await wallet.init();
  assert.deepEqual(
    native.calls.map((c) => c[0]),
    ['open', 'open']
  );
});

test('a new install without a restore cannot replace the backup', async () => {
  const server = engineServer();
  const deviceA = setup({ server });
  await withServer(server, async () => {
    await deviceA.wallet.init();
    deviceA.native.state = 'assets and transfers';
    await deviceA.wallet.backupToVss();

    const deviceB = setup({ server });
    await deviceB.wallet.init();
    assert.equal((await deviceB.wallet.getVssBackupInfo()).serverVersion, 1);
    for (let i = 0; i < 2; i++)
      await assert.rejects(deviceB.wallet.backupToVss(), (e) => {
        assert.equal(e.code, 'VSS_VERSION_CONFLICT');
        assert.match(e.message, /has not restored/);
        return true;
      });
    const info = await deviceB.wallet.getVssBackupInfo();
    assert.equal(info.serverVersion, 1);
    assert.equal(info.backupRequired, true);
    assert.match(info.lastBackupError, /has not restored/);
    await deviceB.wallet.restoreFromVss();
    assert.equal(deviceB.native.state, 'assets and transfers');
  });
});

test('the known version survives a restart', async () => {
  const server = engineServer();
  const first = setup({ server });
  await withServer(server, async () => {
    await first.wallet.init();
    await first.wallet.backupToVss();
    await first.wallet.dispose();
    const restarted = setup({ server, native: first.native });
    await restarted.wallet.init();
    assert.equal(await restarted.wallet.backupToVss(), 2);
  });
});

test('a wallet restored from a local file has no known version: it conflicts', async () => {
  const server = engineServer();
  const deviceA = setup({ server });
  await withServer(server, async () => {
    await deviceA.wallet.init();
    deviceA.native.state = 'newer';
    await deviceA.wallet.backupToVss();
    // Native drops the state in the file (checked by the native tests).
    const fromFile = setup({ server });
    fromFile.native.state = 'older';
    await fromFile.wallet.init();
    await assert.rejects(
      fromFile.wallet.backupToVss(),
      code('VSS_VERSION_CONFLICT')
    );
  });
});

test('a wallet closed right after the upload recognizes it later', async () => {
  const server = engineServer();
  const { wallet, native } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    const save = native.setVssState;
    let saves = 0;
    native.setVssState = async (...args) => {
      // Started, then the attempt, then the result.
      if (++saves === 3) throw new Error('closed');
      return save(...args);
    };
    assert.equal(await wallet.backupToVss(), 1);
    assert.equal((await wallet.getVssBackupInfo()).backupRequired, true);
    assert.equal(await wallet.backupToVss(), 2);
    assert.equal((await wallet.getVssBackupInfo()).backupRequired, false);
  });
});

test('restoreFromVss on a fresh install restores the backup and reopens the wallet', async () => {
  const server = engineServer();
  const deviceA = setup({ server });
  await withServer(server, async () => {
    await deviceA.wallet.init();
    deviceA.native.state = 'assets and transfers';
    await deviceA.wallet.backupToVss();

    const deviceB = setup({ server });
    await deviceB.wallet.init();
    await deviceB.wallet.restoreFromVss();
    assert.equal(deviceB.native.state, 'assets and transfers');
    const calls = deviceB.native.calls.map((c) => c[0]);
    assert.deepEqual(calls, ['open', 'close', 'restoreBackupBytes', 'open']);
    assert.deepEqual(
      deviceB.native.calls.find((c) => c[0] === 'restoreBackupBytes'),
      [
        'restoreBackupBytes',
        vssSecretsFromMnemonic(MNEMONIC).password,
        STORAGE,
        FINGERPRINT,
        // The empty wallet of a new device is not kept.
        false,
      ]
    );
    // The reopened wallet works, connects, and may replace the backup.
    await deviceB.wallet.goOnline();
    assert.equal((await deviceB.wallet.getVssBackupInfo()).serverVersion, 1);
    assert.equal(await deviceB.wallet.backupToVss(), 2);
    // Now device A is the one behind.
    await assert.rejects(
      deviceA.wallet.backupToVss(),
      code('VSS_VERSION_CONFLICT')
    );
  });
});

test('restoreFromVss refuses local data without overwrite, and replaces it with it', async () => {
  const server = engineServer();
  const { wallet, native } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    native.state = 'backed up';
    await wallet.backupToVss();
    native.state = 'newer local state';
    await assert.rejects(wallet.restoreFromVss(), code('WALLET_INVALID_STATE'));
    await assert.rejects(
      wallet.restoreFromVss({ overwrite: 'yes' }),
      code('INVALID_PARAMS')
    );
    assert.equal(native.state, 'newer local state');
    await wallet.restoreFromVss({ overwrite: true });
    assert.equal(native.state, 'backed up');
    // The replaced wallet had data: native keeps it aside.
    assert.equal(
      native.calls.findLast((c) => c[0] === 'restoreBackupBytes')[4],
      true
    );
  });
});

test('restoreFromVss runs only before the wallet connects', async () => {
  const server = engineServer();
  const { wallet } = setup({ server });
  await withServer(server, async () => {
    await assert.rejects(
      wallet.restoreFromVss(),
      code('WALLET_NOT_INITIALIZED')
    );
    await wallet.init();
    await wallet.goOnline();
    await assert.rejects(wallet.restoreFromVss(), code('WALLET_INVALID_STATE'));
  });
});

test('a failed native restore reopens the previous wallet and reports INVALID_BACKUP', async () => {
  const server = engineServer();
  const { wallet, native } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    await wallet.backupToVss();
    native.restoreError = Object.assign(new Error('Wrong password'), {
      code: 'RGB_LIB_WrongPassword',
    });
    await assert.rejects(
      wallet.restoreFromVss({ overwrite: true }),
      code('INVALID_BACKUP')
    );
    assert.deepEqual(
      native.calls.slice(-3).map((c) => c[0]),
      ['close', 'restoreBackupBytes', 'open']
    );
    assert.equal(
      typeof (await wallet.getVssBackupInfo()).serverVersion,
      'number'
    );
  });
});

test('VSS errors are public engine errors', async () => {
  const server = engineServer();
  const { wallet } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    await assert.rejects(wallet.restoreFromVss(), code('VSS_BACKUP_NOT_FOUND'));
    // Another wallet's backup in this store.
    const other = new VssBackupClient(
      {
        serverUrl: 'http://vss.test/vss',
        storeId: `wallet_${FINGERPRINT}_regtest_taproot_rn`,
        signingKey: vssSecretsFromMnemonic(MNEMONIC).signingKey,
        fingerprint: FINGERPRINT,
        network: 'regtest',
      },
      { transport: server.transport }
    );
    await other.write(
      encodeBackupBlob(vectorData(10), 'ffffffff', other.signingKey).bytes,
      undefined
    );
    await assert.rejects(wallet.restoreFromVss(), (e) => {
      assert.equal(e.code, 'INVALID_BACKUP');
      assert.equal(e.operation, 'restoreFromVss');
      assert.equal(e.protocol, 'RGB_L1');
      return true;
    });
  });
  await withServer(
    {
      handle: async () => {
        throw new Error('offline');
      },
    },
    async () => {
      await assert.rejects(wallet.backupToVss(), code('VSS_NETWORK'));
    }
  );
});

test('VSS is off on regtest and signet_custom without vssUrl, and with vssUrl: null', async () => {
  for (const [network, vssUrl] of [
    ['regtest', undefined],
    ['signet_custom', undefined],
    ['regtest', null],
  ]) {
    const native = nativeWallet();
    const identity = await native.getWalletIdentity();
    native.getWalletIdentity = async () => ({ ...identity, network });
    const wallet = new RgbLibRn(
      {
        network,
        storageDirPath: STORAGE,
        ...online,
        ...(vssUrl === null ? { vssUrl } : {}),
      },
      MNEMONIC,
      () => native
    );
    await wallet.init();
    for (const call of [
      () => wallet.backupToVss(),
      () => wallet.restoreFromVss(),
      () => wallet.getVssBackupInfo(),
    ])
      await assert.rejects(call(), (e) => {
        assert.equal(e.code, 'INVALID_CONFIG');
        assert.match(e.message, /VSS backup is off/);
        assert.match(
          e.message,
          vssUrl === null
            ? /vssUrl: null/
            : new RegExp(`${network} without vssUrl`)
        );
        return true;
      });
  }
});

test('signet_custom uses the VSS server the app sets', () => {
  const params = { network: 'signet_custom', storageDirPath: STORAGE };
  const vssUrl = 'http://vss.test/vss';
  assert.deepEqual(resolveVss({ ...params, vssUrl }), {
    kind: 'derived',
    serverUrl: vssUrl,
  });
  const vss = { serverUrl: vssUrl, storeId: 's', signingKey: 'ab'.repeat(32) };
  assert.deepEqual(resolveVss({ ...params, vss }), {
    kind: 'explicit',
    config: vss,
  });
});

test('VSS uses the dev server by default on every network with a default', () => {
  for (const network of ['mainnet', 'testnet', 'testnet4', 'signet', 'utexo'])
    assert.deepEqual(resolveVss({ network, storageDirPath: STORAGE }), {
      kind: 'derived',
      serverUrl: 'https://dev.vss-server.mint.utexo.com/vss',
    });
});

test('VSS options are checked at construction, without secrets in messages', () => {
  const make = (extra) => () =>
    new RgbLibRn(
      { network: 'regtest', storageDirPath: STORAGE, ...extra },
      MNEMONIC,
      () => {
        throw new Error('no native');
      }
    );
  const secret = 'ab'.repeat(31) + 'zz';
  assert.throws(make({ vssUrl: 'ftp://vss' }), code('INVALID_CONFIG'));
  assert.throws(
    make({
      vssUrl: 'http://vss',
      vss: {
        serverUrl: 'http://vss',
        storeId: 's',
        signingKey: 'ab'.repeat(32),
      },
    }),
    code('INVALID_CONFIG')
  );
  assert.throws(
    make({
      vss: {
        serverUrl: 'http://vss',
        storeId: '',
        signingKey: 'ab'.repeat(32),
      },
    }),
    code('INVALID_CONFIG')
  );
  assert.throws(
    make({
      vss: { serverUrl: 'http://vss', storeId: 's', signingKey: secret },
    }),
    (e) => {
      assert.equal(e.code, 'INVALID_CONFIG');
      assert.equal(e.message.includes(secret), false);
      return true;
    }
  );
  make({
    vss: {
      serverUrl: 'https://vss',
      storeId: 's',
      signingKey: 'ab'.repeat(32),
    },
  })();
});

test('an explicit vss config sets the server, store and signing key', async () => {
  const server = engineServer();
  const key = 'cd'.repeat(32);
  const { wallet, native } = setup({
    server,
    params: {
      vssUrl: undefined,
      vss: {
        serverUrl: 'http://vss.test/vss',
        storeId: 'custom',
        signingKey: key,
      },
    },
  });
  await withServer(server, async () => {
    await wallet.init();
    await wallet.backupToVss();
    assert.deepEqual(storeNames(server), ['custom']);
    assert.deepEqual(
      [...server.pubkeys],
      [toHex(secp.getPublicKey(fromHex(key), true))]
    );
    // The archive password stays the one of the mnemonic text, as before.
    assert.equal(
      native.calls.find((c) => c[0] === 'exportBackup')[2],
      deriveLegacyVssBackupPassword(MNEMONIC)
    );
  });
});

test('a watch-only wallet cannot back up or restore', async () => {
  const native = nativeWallet();
  const wallet = new RgbLibRn(
    {
      network: 'regtest',
      storageDirPath: STORAGE,
      vssUrl: 'http://vss.test/vss',
      ...online,
    },
    {
      accountXpubVanilla: HDKey.fromMasterSeed(
        new Uint8Array(32).fill(1),
        TESTNET
      ).publicExtendedKey,
      accountXpubColored: HDKey.fromMasterSeed(
        new Uint8Array(32).fill(2),
        TESTNET
      ).publicExtendedKey,
      masterFingerprint: FINGERPRINT,
    },
    () => native
  );
  await wallet.init();
  await assert.rejects(wallet.backupToVss(), code('UNSUPPORTED_CAPABILITY'));
  await assert.rejects(wallet.restoreFromVss(), code('UNSUPPORTED_CAPABILITY'));
});

test('backups of one wallet run one at a time', async () => {
  const server = engineServer();
  const { wallet } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    const versions = await Promise.all([
      wallet.backupToVss(),
      wallet.backupToVss(),
      wallet.backupToVss(),
    ]);
    assert.deepEqual(versions, [1, 2, 3]);
  });
});

// ── Alignment with wdk-wallet-rgb ──────────────────────────────────────────

const ENGINE_STORE = `wallet_${FINGERPRINT}_regtest_taproot_rn`;
/** A client of the engine's store, with the given signing key. */
const engineClient = (server, signingKey) =>
  new VssBackupClient(
    {
      serverUrl: 'http://vss.test/vss',
      storeId: ENGINE_STORE,
      signingKey,
      fingerprint: FINGERPRINT,
      network: 'regtest',
    },
    { transport: server.transport }
  );
/** A backup as up to 1.0.0-beta.45 made it: the key from the phrase text. */
async function writeLegacyBackup(server, state, expected) {
  const old = engineClient(server, legacyVssSecrets(MNEMONIC).signingKey);
  return old.write(
    encodeBackupBlob(
      new TextEncoder().encode(`archive:${state}`),
      FINGERPRINT,
      old.signingKey
    ).bytes,
    expected
  );
}

test('file backups mark the VSS upload due', async () => {
  for (const [name, backup] of [
    [
      'createBackup',
      (w) => w.createBackup({ backupPath: '/b', password: 'p' }),
    ],
    [
      'exportBackupToFile',
      (w) => w.exportBackupToFile({ filePath: '/b', password: 'p' }),
    ],
    ['exportBackup', (w) => w.exportBackup({ password: 'p' })],
  ]) {
    const { wallet, native, server } = setup();
    await withServer(server, async () => {
      await wallet.init();
      await wallet.backupToVss();
      const uploaded = parseVssState(native.vssState);
      // Nothing changed: the file backup leaves the state as it is.
      await backup(wallet);
      assert.equal(native.vssState, serializeVssState(uploaded), name);
      native.changed = true;
      await backup(wallet);
      // rgb-lib's flag is cleared, the mark is not.
      assert.equal(native.changed, false);
      const marked = parseVssState(native.vssState);
      assert.equal(marked.pending, true, name);
      assert.equal(marked.revision, uploaded.revision + 1, name);
      assert.equal((await wallet.getVssBackupInfo()).backupRequired, true);
      await wallet.backupToVss();
      assert.equal((await wallet.getVssBackupInfo()).backupRequired, false);
    });
  }
});

test('a file backup with VSS off writes no VSS state', async () => {
  const native = nativeWallet();
  const wallet = new RgbLibRn(
    { network: 'regtest', storageDirPath: STORAGE, ...online },
    MNEMONIC,
    () => native
  );
  await wallet.init();
  await wallet.exportBackup({ password: 'p' });
  assert.equal(native.vssState, null);
});

test('a file backup during an upload keeps the upload due', async () => {
  const { wallet, native, server } = setup();
  await withServer(server, async () => {
    await wallet.init();
    let once = true;
    server.beforePut = async () => {
      if (!once) return;
      once = false;
      native.changed = true;
      await wallet.exportBackup({ password: 'p' });
    };
    assert.equal(await wallet.backupToVss(), 1);
    const state = parseVssState(native.vssState);
    assert.equal(state.pending, true);
    assert.equal(native.changed, false);
    const info = await wallet.getVssBackupInfo();
    assert.equal(info.knownVersion, 1);
    assert.equal(info.backupRequired, true);
    assert.equal(await wallet.backupToVss(), 2);
    assert.equal((await wallet.getVssBackupInfo()).backupRequired, false);
  });
});

test('getVssBackupInfo: backupRequired, knownVersion and offline', async () => {
  const server = engineServer();
  const { wallet, native } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    native.changed = false;
    // The server has no copy: due, whatever rgb-lib's flag says.
    assert.deepEqual(await wallet.getVssBackupInfo(), {
      backupExists: false,
      serverVersion: null,
      knownVersion: null,
      backupRequired: true,
      lastBackupError: null,
      legacyBackup: false,
    });
    await wallet.backupToVss();
    assert.equal((await wallet.getVssBackupInfo()).backupRequired, false);
    // Another install moves the server on: due, and it would conflict.
    const other = setup({ server });
    await other.wallet.init();
    await other.wallet.restoreFromVss();
    await other.wallet.backupToVss();
    const info = await wallet.getVssBackupInfo();
    assert.equal(info.serverVersion, 2);
    assert.equal(info.knownVersion, 1);
    assert.equal(info.backupRequired, true);
    // Offline: the local part only, without a request.
    const requests = server.requests.length;
    assert.deepEqual(await wallet.getVssBackupInfo({ offline: true }), {
      backupExists: null,
      serverVersion: null,
      knownVersion: 1,
      backupRequired: false,
      lastBackupError: null,
    });
    native.changed = true;
    assert.equal(
      (await wallet.getVssBackupInfo({ offline: true })).backupRequired,
      true
    );
    assert.equal(server.requests.length, requests);
    for (const options of [null, 1, { offline: 'yes' }])
      await assert.rejects(
        wallet.getVssBackupInfo(options),
        code('INVALID_PARAMS')
      );
  });
});

test('backupToVss({ replaceVersion }) replaces the server version the user chose', async () => {
  const server = engineServer();
  const deviceA = setup({ server });
  await withServer(server, async () => {
    await deviceA.wallet.init();
    deviceA.native.state = 'server state';
    await deviceA.wallet.backupToVss();
    await deviceA.wallet.backupToVss();
    // A wallet restored from a file: it knows no server version.
    const fromFile = setup({ server });
    fromFile.native.state = 'local state';
    await fromFile.wallet.init();
    const requests = server.requests.length;
    for (const replaceVersion of [0, -1, 1.5, '2', NaN, 2 ** 53, null])
      await assert.rejects(
        fromFile.wallet.backupToVss({ replaceVersion }),
        code('INVALID_PARAMS')
      );
    await assert.rejects(
      fromFile.wallet.backupToVss(5),
      code('INVALID_PARAMS')
    );
    assert.equal(server.requests.length, requests);
    await assert.rejects(
      fromFile.wallet.backupToVss(),
      code('VSS_VERSION_CONFLICT')
    );
    const { serverVersion } = await fromFile.wallet.getVssBackupInfo();
    assert.equal(serverVersion, 2);
    // Not the server's version: still a conflict, the server copy stays.
    await assert.rejects(
      fromFile.wallet.backupToVss({ replaceVersion: 1 }),
      code('VSS_VERSION_CONFLICT')
    );
    assert.equal(
      await fromFile.wallet.backupToVss({ replaceVersion: serverVersion }),
      3
    );
    const info = await fromFile.wallet.getVssBackupInfo();
    assert.equal(info.knownVersion, 3);
    assert.equal(info.backupRequired, false);
    assert.equal(info.lastBackupError, null);
    // The device it replaced is now the one behind.
    await assert.rejects(
      deviceA.wallet.backupToVss(),
      code('VSS_VERSION_CONFLICT')
    );
  });
});

test('a legacy (phrase-key) backup restores, then the wallet moves to the seed key', async () => {
  const server = engineServer();
  await writeLegacyBackup(server, 'old state', undefined);
  const { wallet, native } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    assert.deepEqual(await wallet.getVssBackupInfo(), {
      backupExists: true,
      serverVersion: 1,
      knownVersion: null,
      backupRequired: true,
      lastBackupError: null,
      legacyBackup: true,
    });
    // Held: a seed-key backup would hide the old one from restores.
    await assert.rejects(wallet.backupToVss(), (e) => {
      assert.equal(e.code, 'VSS_VERSION_CONFLICT');
      assert.match(e.message, /mnemonic-derived key/);
      return true;
    });
    assert.equal(server.stores.size, 1);
    assert.match(
      (await wallet.getVssBackupInfo()).lastBackupError,
      /mnemonic-derived key/
    );

    await wallet.restoreFromVss();
    assert.equal(native.state, 'old state');
    assert.equal(
      native.calls.find((c) => c[0] === 'restoreBackupBytes')[1],
      legacyVssSecrets(MNEMONIC).password
    );
    const restored = await wallet.getVssBackupInfo();
    assert.equal(restored.legacyBackup, true);
    assert.equal(restored.knownVersion, 1);
    assert.equal(restored.lastBackupError, null);

    native.state = 'new state';
    assert.equal(await wallet.backupToVss(), 1);
    assert.deepEqual(await wallet.getVssBackupInfo(), {
      backupExists: true,
      serverVersion: 1,
      knownVersion: 1,
      backupRequired: false,
      lastBackupError: null,
      legacyBackup: false,
    });

    // A new device restores the seed-key backup, not the old one.
    const deviceB = setup({ server });
    await deviceB.wallet.init();
    await deviceB.wallet.restoreFromVss();
    assert.equal(deviceB.native.state, 'new state');
    assert.equal(
      deviceB.native.calls.find((c) => c[0] === 'restoreBackupBytes')[1],
      vssSecretsFromMnemonic(MNEMONIC).password
    );
  });
});

test('a wallet that made the last legacy backup moves to the seed key at once', async () => {
  const server = engineServer();
  const version = await writeLegacyBackup(server, 'state', undefined);
  const legacyTarget = engineClient(
    server,
    legacyVssSecrets(MNEMONIC).signingKey
  ).target;
  const { wallet, native } = setup({ server });
  // As the state of a wallet that uploaded it with 1.0.0-beta.45.
  native.vssState = serializeVssState(restoredVssState(legacyTarget, version));
  await withServer(server, async () => {
    await wallet.init();
    assert.equal((await wallet.getVssBackupInfo()).knownVersion, version);
    assert.equal(await wallet.backupToVss(), 1);
  });
});

test('a legacy backup another install moved on holds the first seed-key upload', async () => {
  const server = engineServer();
  const version = await writeLegacyBackup(server, 'state', undefined);
  await writeLegacyBackup(server, 'newer', version);
  const legacyTarget = engineClient(
    server,
    legacyVssSecrets(MNEMONIC).signingKey
  ).target;
  const { wallet, native } = setup({ server });
  native.vssState = serializeVssState(restoredVssState(legacyTarget, version));
  await withServer(server, async () => {
    await wallet.init();
    await assert.rejects(wallet.backupToVss(), (e) => {
      assert.equal(e.code, 'VSS_VERSION_CONFLICT');
      assert.match(e.message, /mnemonic-derived key/);
      return true;
    });
    await wallet.restoreFromVss({ overwrite: true });
    assert.equal(native.state, 'newer');
    assert.equal(await wallet.backupToVss(), 1);
  });
});

test('replaceVersion releases the legacy hold, as the user decides', async () => {
  const server = engineServer();
  await writeLegacyBackup(server, 'old state', undefined);
  const { wallet } = setup({ server });
  await withServer(server, async () => {
    await wallet.init();
    const { serverVersion, legacyBackup } = await wallet.getVssBackupInfo();
    assert.equal(legacyBackup, true);
    assert.equal(
      await wallet.backupToVss({ replaceVersion: serverVersion }),
      1
    );
    const info = await wallet.getVssBackupInfo();
    assert.equal(info.legacyBackup, false);
    assert.equal(info.backupRequired, false);
  });
});
