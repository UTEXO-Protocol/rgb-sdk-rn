import type { BitcoinNetwork, VssBackupConfig } from '@utexo/rgb-sdk-core';
import {
  DEFAULT_VSS_SERVER_URL,
  getNetworkDefaults,
} from '../network-endpoints';
import { WalletBackendError } from '../wallet-errors';

/**
 * The iOS pin: the upstream rgb-lib-swift release and the rgb-lib commit it
 * is built from. The installer writes them into the framework; the bridge
 * reports them.
 */
export const RGB_LIB_VERSION = '0.3.0-beta.8';
export const RGB_LIB_REVISION = '5006b038f5b3872c3cc21ce18b873bec99d85abc';
/**
 * The Android pin (`android` in the manifest): upstream rgb-lib-kotlin and
 * the rgb-lib commit it is built from. The bridge reports it from BuildConfig.
 */
export const RGB_LIB_ANDROID_VERSION = '0.3.0-beta.8.1';
export const RGB_LIB_ANDROID_REVISION =
  '5006b038f5b3872c3cc21ce18b873bec99d85abc';
export const RGB_LIB_BRIDGE_VERSION = 12;

/** Settings fixed for the wallet's lifetime. */
export interface RgbLibRnOptions {
  network: BitcoinNetwork;
  /** Dedicated to this profile; never point this at another wallet's directory (RLN included). */
  storageDirPath: string;
  witnessVersion?: 'taproot' | 'segwit-v0';
  maxAllocationsPerUtxo?: number;
  /**
   * rgb-lib's `addressReuseVanilla`, default `false`. With `false`,
   * `getAddress()` gives a new vanilla address each call; with `true`,
   * always the same one, and `rotateVanillaAddress()` rejects with
   * `UNSUPPORTED_CAPABILITY`. rgb-lib records it when it creates the wallet:
   * a wallet opened later with another value fails with its
   * `WalletSettingMismatch` (`NATIVE_ERROR`). Wallets created by SDK
   * 1.0.0-beta.45 and earlier have `false`.
   */
  reuseAddresses?: boolean;
  /**
   * rgb-lib's `addressReuseColoredAuto`, default `false`: whether rgb-lib
   * reuses colored addresses for witness receives by itself. Recorded at
   * wallet creation, as `reuseAddresses`; wallets created by SDK
   * 1.0.0-beta.45 and earlier have `false`.
   */
  reuseColoredAddresses?: boolean;
  /**
   * rgb-lib's `allowRecklessSchemas`, default `false`. rgb-lib refuses to
   * open a mainnet wallet that supports IFA or BFA unless it is `true`. With
   * `false`, a mainnet wallet opens with NIA, UDA and CFA only, and the IFA
   * and BFA operations reject with `UNSUPPORTED_CAPABILITY`. With `true`, it
   * opens with every schema and rgb-lib logs a warning. Other networks always
   * have every schema.
   */
  allowRecklessSchemas?: boolean;
  /**
   * VSS server of `backupToVss()` / `restoreFromVss()`. Default: UTEXO's dev
   * server (mainnet included, until there is a production one), except on
   * regtest and signet_custom, where VSS is off unless this or `vss` is set;
   * `null` turns VSS off. The store is
   * `wallet_<masterFingerprint>_<network>_<witnessVersion>_rn`, and the
   * signing key and backup password come from the BIP-39 seed of the
   * mnemonic. Construction and `init()` make no VSS call.
   */
  vssUrl?: string | null;
  /**
   * An explicit VSS identity instead of the seed-derived one; not with
   * `vssUrl`. The backup password stays derived from the mnemonic text, and
   * the app must keep the signing key: such a backup does not restore from
   * the mnemonic alone.
   */
  vss?: VssBackupConfig;
}

/** Every schema this rgb-lib has, by the bridge's names. */
const ALL_SCHEMAS = ['Nia', 'Uda', 'Cfa', 'Ifa', 'Bfa'] as const;
/** The schemas rgb-lib allows on mainnet without `allowRecklessSchemas`. */
const MAINNET_SCHEMAS = ['Nia', 'Uda', 'Cfa'] as const;

/**
 * The schemas a wallet opens with: rgb-lib refuses a mainnet wallet that
 * supports IFA or BFA unless `allowRecklessSchemas` is set, so without it a
 * mainnet wallet gets the mainnet schemas only.
 */
export function supportedSchemas(
  network: BitcoinNetwork,
  allowRecklessSchemas: boolean
): string[] {
  return [
    ...(network === 'mainnet' && !allowRecklessSchemas
      ? MAINNET_SCHEMAS
      : ALL_SCHEMAS),
  ];
}

/**
 * Wallet settings, plus the connection settings of `goOnline(params)`
 * (indexer, proxy, EVM). The wallet uses the connection settings when it
 * connects without explicit parameters: lazily on first use, or on
 * `goOnline()` with no argument. Missing ones use the network defaults.
 * Stored only: construction makes no network call. On regtest, which has no
 * defaults, they make `goOnline()` optional.
 */
export type RgbLibRnParams = RgbLibRnOptions & RgbLibRnUnlockParams;

const CONNECTION_KEYS = [
  'indexer',
  'indexerUrl',
  'proxyEndpoint',
  'evmRpcUrls',
  'evmMintLockBlocks',
  'proxyAuthKeys',
] as const;

/** Splits constructor params; `connection` is undefined when none is set. */
export function splitWalletParams(params: RgbLibRnParams): {
  options: RgbLibRnOptions;
  connection?: RgbLibRnUnlockParams;
} {
  const options: Record<string, unknown> = { ...params };
  const connection: Record<string, unknown> = {};
  for (const key of CONNECTION_KEYS) {
    if (options[key] !== undefined) connection[key] = options[key];
    delete options[key];
  }
  return {
    options: options as unknown as RgbLibRnOptions,
    connection: Object.keys(connection).length
      ? (connection as RgbLibRnUnlockParams)
      : undefined,
  };
}

export type RgbLibRnIndexer =
  | { type: 'electrum' | 'esplora'; url: string }
  | {
      type: 'bitcoind';
      url: string;
      auth:
        | { username: string; password: string; cookieFile?: never }
        | { cookieFile: string; username?: never; password?: never };
    };

type RgbLibOnlineConfig = {
  /**
   * Defaults to `DEFAULT_TRANSPORT_ENDPOINTS[network]`. This release needs a
   * protocol 1.0 proxy; older proxies may not support it.
   */
  proxyEndpoint?: string;
  /**
   * EVM JSON-RPC endpoints used to resolve BFA mint locks, keyed by EVM chain
   * ID (a positive decimal string).
   */
  evmRpcUrls?: Readonly<Record<string, string>>;
  /**
   * Mint lock window the wallet accepts, in blocks of each EVM chain, keyed
   * like `evmRpcUrls`. A chain without an entry uses
   * `DEFAULT_EVM_MINT_LOCK_BLOCKS`.
   */
  evmMintLockBlocks?: Readonly<Record<string, RgbLibRnMintLockBlocks>>;
  proxyAuthKeys?: Readonly<Record<string, string>>;
};

/** Mint lock bounds in blocks; `min` must not exceed `max`. */
export interface RgbLibRnMintLockBlocks {
  min: number;
  max: number;
}

/** Bounds used for an EVM chain that has no `evmMintLockBlocks` entry. */
export const DEFAULT_EVM_MINT_LOCK_BLOCKS: Readonly<RgbLibRnMintLockBlocks> =
  Object.freeze({ min: 1200, max: 28800 });

/** Omit both `indexer` and `indexerUrl` to use `DEFAULT_INDEXER_URLS[network]`. */
export type RgbLibRnUnlockParams = RgbLibOnlineConfig &
  (
    | { indexer: RgbLibRnIndexer; indexerUrl?: never }
    | { indexerUrl?: string; indexer?: never }
  );

export interface ResolvedRgbLibConfig {
  indexer: RgbLibRnIndexer;
  proxyEndpoint: string;
  evmRpcUrls: Readonly<Record<string, string>>;
  /** One entry per `evmRpcUrls` chain, defaults applied. */
  evmMintLockBlocks: Readonly<Record<string, RgbLibRnMintLockBlocks>>;
  proxyAuthKeys: Readonly<Record<string, string>>;
}

const NETWORKS: readonly string[] = [
  'mainnet',
  'testnet',
  'testnet4',
  'regtest',
  'signet',
  'signet_custom',
  'utexo',
];

export function invalidConfig(message: string): never {
  throw new WalletBackendError('INVALID_CONFIG', message, undefined, 'RGB_L1');
}

export function integer(
  value: number,
  field: string,
  min: number,
  max: number
) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    invalidConfig(`${field} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function validateWalletParams(params: RgbLibRnParams) {
  if (!NETWORKS.includes(params.network)) invalidConfig('Unsupported network');
  if (
    typeof params.storageDirPath !== 'string' ||
    !params.storageDirPath.startsWith('/') ||
    params.storageDirPath.includes('\0')
  ) {
    invalidConfig('storageDirPath must be an absolute native filesystem path');
  }
  if (
    params.witnessVersion !== undefined &&
    !['taproot', 'segwit-v0'].includes(params.witnessVersion)
  ) {
    invalidConfig('Unsupported witnessVersion');
  }
  integer(
    params.maxAllocationsPerUtxo ?? 5,
    'maxAllocationsPerUtxo',
    1,
    0xffffffff
  );
  for (const field of ['reuseAddresses', 'reuseColoredAddresses'] as const)
    if (params[field] !== undefined && typeof params[field] !== 'boolean')
      invalidConfig(`${field} must be a boolean`);
  if (
    params.allowRecklessSchemas !== undefined &&
    typeof params.allowRecklessSchemas !== 'boolean'
  ) {
    invalidConfig('allowRecklessSchemas must be a boolean');
  }
}

/** How the wallet gets its VSS identity; resolved once, in the constructor. */
export type VssSetting =
  /** `reason` goes into the error of a VSS call on a wallet with VSS off. */
  | {
      kind: 'off';
      reason:
        | 'vssUrl: null'
        | 'regtest without vssUrl'
        | 'signet_custom without vssUrl';
    }
  | { kind: 'derived'; serverUrl: string }
  | { kind: 'explicit'; config: Readonly<VssBackupConfig> };

/**
 * Checks the VSS options, as `RgbLibWeb`. Messages never contain the signing
 * key: it is a secret and is named only by its field.
 */
export function resolveVss(params: RgbLibRnOptions): VssSetting {
  const { vssUrl, vss } = params;
  if (vss !== undefined && vssUrl !== undefined)
    invalidConfig('Pass either vss or vssUrl, not both');
  if (vss !== undefined) {
    if (!vss || typeof vss !== 'object')
      invalidConfig('vss must be { serverUrl, storeId, signingKey }');
    const { serverUrl, storeId, signingKey } = vss;
    url(serverUrl, ['https://', 'http://'], 'vss.serverUrl');
    if (typeof storeId !== 'string' || storeId.length === 0)
      invalidConfig('vss.storeId must be a non-empty string');
    if (typeof signingKey !== 'string' || !/^[0-9a-fA-F]{64}$/.test(signingKey))
      invalidConfig('vss.signingKey must be 64 hex characters (32 bytes)');
    return {
      kind: 'explicit',
      config: Object.freeze({ serverUrl, storeId, signingKey }),
    };
  }
  if (vssUrl === null) return { kind: 'off', reason: 'vssUrl: null' };
  if (vssUrl === undefined)
    // Regtest and custom signet wallets have no default server: off unless
    // the app names one.
    return params.network === 'regtest' || params.network === 'signet_custom'
      ? { kind: 'off', reason: `${params.network} without vssUrl` }
      : { kind: 'derived', serverUrl: DEFAULT_VSS_SERVER_URL };
  return {
    kind: 'derived',
    serverUrl: url(vssUrl, ['https://', 'http://'], 'vssUrl'),
  };
}

function url(value: string, protocols: readonly string[], field: string) {
  if (
    typeof value !== 'string' ||
    !protocols.some((p) => value.startsWith(p))
  ) {
    invalidConfig(`${field} has an unsupported URL scheme`);
  }
  // React Native's built-in URL parser only recognizes HTTP(S) hostnames.
  // Check the transport envelope here; the native indexer/proxy validates its URL.
  const parsed =
    /^[a-z]+:\/\/(?:[^/@\s?#\\]+@)?(\[[0-9a-fA-F:.]+\]|[^:/@\s?#\\]+)(?::(\d{1,5}))?(?:[/?][^\s#\\]*)?$/.exec(
      value
    );
  if (
    !parsed ||
    (parsed[2] !== undefined &&
      (Number(parsed[2]) < 1 || Number(parsed[2]) > 65535))
  ) {
    invalidConfig(`Invalid ${field}`);
  }
  return value;
}

function proxyEndpoint(value: string) {
  url(value, ['https://', 'http://', 'rpcs://', 'rpc://'], 'proxyEndpoint');
  return value.replace(/^https:/, 'rpcs:').replace(/^http:/, 'rpc:');
}

/**
 * The indexer of `params` (`indexer`, or `indexerUrl` with the protocol
 * read from its scheme), else the network's default.
 */
export function resolveIndexer(
  params: {
    indexer?: RgbLibRnIndexer;
    indexerUrl?: string;
  },
  network?: string
): RgbLibRnIndexer {
  if (
    !params ||
    (params.indexer !== undefined && params.indexerUrl !== undefined)
  ) {
    invalidConfig('Provide either indexer or indexerUrl');
  }
  const defaults =
    network === undefined ? undefined : getNetworkDefaults(network);
  let indexer = params.indexer;
  if (!indexer) {
    const endpoint = params.indexerUrl ?? defaults?.indexerUrl;
    if (!endpoint) invalidConfig('An indexer is required');
    indexer = {
      type: /^(ssl|tcp):\/\//.test(endpoint) ? 'electrum' : 'esplora',
      url: endpoint,
    };
  }
  if (!['electrum', 'esplora', 'bitcoind'].includes(indexer.type)) {
    invalidConfig('Unsupported indexer type');
  }
  url(
    indexer.url,
    indexer.type === 'electrum'
      ? ['ssl://', 'tcp://']
      : ['https://', 'http://'],
    'indexer'
  );
  if (indexer.type === 'bitcoind') {
    const auth = indexer.auth;
    if (
      !auth ||
      ('cookieFile' in auth && auth.cookieFile !== undefined
        ? typeof auth.cookieFile !== 'string' ||
          !auth.cookieFile.startsWith('/') ||
          auth.username !== undefined ||
          auth.password !== undefined
        : typeof auth.username !== 'string' ||
          typeof auth.password !== 'string')
    ) {
      invalidConfig(
        'Bitcoind requires user/password or an absolute cookieFile'
      );
    }
    indexer = { ...indexer, auth: { ...auth } };
  } else {
    indexer = { ...indexer };
  }
  return indexer;
}

/** One `evmRpcUrls` entry: a positive u64 decimal chain ID and an HTTP(S) URL. */
export function evmRpcUrl(chainId: string, endpoint: string): string {
  if (
    !/^[1-9]\d{0,19}$/.test(chainId) ||
    BigInt(chainId) > 0xffffffffffffffffn
  ) {
    invalidConfig('EVM chain IDs must be positive u64 decimal strings');
  }
  url(endpoint, ['https://', 'http://'], 'EVM RPC');
  return endpoint;
}

/** A proxy URL in either form, as the HTTP(S) URL its JSON-RPC answers on. */
export function proxyHttpUrl(value: string): string {
  return proxyEndpoint(value)
    .replace(/^rpcs:/, 'https:')
    .replace(/^rpc:/, 'http:');
}

/**
 * Validates online parameters. With `network`, a missing indexer or proxy
 * falls back to the same network defaults RGB_LN uses.
 */
export function resolveRgbLibConfig(
  params: RgbLibRnUnlockParams,
  network?: string
): ResolvedRgbLibConfig {
  const indexer = resolveIndexer(params, network);
  const defaults =
    network === undefined ? undefined : getNetworkDefaults(network);
  const requestedProxy = params.proxyEndpoint ?? defaults?.proxyEndpoint;
  if (!requestedProxy) invalidConfig('A proxy endpoint is required');
  const proxy = proxyEndpoint(requestedProxy);
  const evmRpcUrls: Record<string, string> = {};
  const evmMintLockBlocks: Record<string, RgbLibRnMintLockBlocks> = {};
  for (const [chainId, endpoint] of Object.entries(params.evmRpcUrls ?? {})) {
    evmRpcUrls[chainId] = evmRpcUrl(chainId, endpoint);
    const bounds =
      params.evmMintLockBlocks?.[chainId] ?? DEFAULT_EVM_MINT_LOCK_BLOCKS;
    if (!bounds || typeof bounds !== 'object') {
      invalidConfig(`EVM chain ${chainId}: mint lock bounds need min and max`);
    }
    const min = integer(
      bounds.min,
      `EVM chain ${chainId}: min mint lock blocks`,
      0,
      Number.MAX_SAFE_INTEGER
    );
    const max = integer(
      bounds.max,
      `EVM chain ${chainId}: max mint lock blocks`,
      0,
      Number.MAX_SAFE_INTEGER
    );
    if (min > max) {
      invalidConfig(
        `EVM chain ${chainId}: min mint lock blocks exceed max mint lock blocks`
      );
    }
    evmMintLockBlocks[chainId] = { min, max };
  }
  for (const chainId of Object.keys(params.evmMintLockBlocks ?? {})) {
    if (!Object.hasOwn(evmRpcUrls, chainId)) {
      invalidConfig(
        `EVM chain ${chainId}: mint lock bounds need a matching evmRpcUrls entry`
      );
    }
  }
  const proxyAuthKeys: Record<string, string> = {};
  for (const [endpoint, key] of Object.entries(params.proxyAuthKeys ?? {})) {
    const normalized = proxyEndpoint(endpoint);
    if (typeof key !== 'string' || !/^[a-fA-F0-9]{64}$/.test(key)) {
      invalidConfig('Proxy authentication keys must be 32-byte hex strings');
    }
    if (proxyAuthKeys[normalized] && proxyAuthKeys[normalized] !== key) {
      invalidConfig('Conflicting proxy authentication keys');
    }
    proxyAuthKeys[normalized] = key;
  }
  return {
    indexer,
    proxyEndpoint: proxy,
    evmRpcUrls,
    evmMintLockBlocks,
    proxyAuthKeys,
  };
}

export function configEquals(a: ResolvedRgbLibConfig, b: ResolvedRgbLibConfig) {
  const entries = (value: object) =>
    JSON.stringify(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([x], [y]) => x.localeCompare(y))
    );
  return (
    a.indexer.type === b.indexer.type &&
    a.indexer.url === b.indexer.url &&
    (a.indexer.type !== 'bitcoind' ||
      b.indexer.type !== 'bitcoind' ||
      entries(a.indexer.auth) === entries(b.indexer.auth)) &&
    a.proxyEndpoint === b.proxyEndpoint &&
    entries(a.evmRpcUrls) === entries(b.evmRpcUrls) &&
    entries(a.evmMintLockBlocks) === entries(b.evmMintLockBlocks) &&
    entries(a.proxyAuthKeys) === entries(b.proxyAuthKeys)
  );
}
