/**
 * Consignments without a wallet, as in rgb-sdk-web: `RgbLibRn.inspectConsignment()`,
 * `RgbLibRn.validateConsignment()`, `RgbLibRn.fillSpvProofs()` and
 * `RgbLibRn.checkProxyUrl()`. None opens a wallet or needs keys. The
 * inspection needs no network; the validation and the SPV proofs use an
 * indexer (and BFA mints EVM RPC). Native calls run on the module's shared
 * queue, as `restoreBackupFromFile` does.
 *
 * Also the public types and the mapping of the native inspection and
 * validation DTOs, shared with the wallet methods.
 */
import type { Network } from '@utexo/rgb-sdk-core';
import { ValidationError } from '@utexo/rgb-sdk-core';
import type {
  NativeConsignmentInspection,
  NativeConsignmentValidation,
  NativeContractLocation,
  NativeRgbOutput,
  NativeRgbWitness,
  NativeTaggedValue,
  Spec,
} from '../../native/NativeRgbLib';
import { toNativeNetwork } from '../../native/network-name';
import type { WalletAssignment } from '../wallet-api';
import { asCause, WalletBackendError } from '../wallet-errors';
import { safeNumber } from './amounts';
import { decodeNativeBase64, encodeBase64 } from './base64';
import {
  evmRpcUrl,
  invalidConfig,
  proxyHttpUrl,
  resolveIndexer,
} from './config';
import type { RgbLibRnIndexer } from './config';
import { param } from '../operations/validation';
import { guardNative, nativeRejectionCode, toPublicError } from './errors';
import * as map from './mappers';
import { assertRuntime, getRgbLibBinding } from './native';

// ── public types (the names and shapes of rgb-sdk-web) ──────────────────────

/** The consignment bytes, or the base64 string `getConsignment()` returns. */
export type ConsignmentData = Uint8Array | string;

/**
 * Which bundles to inspect: all of them, the ones holding a terminal
 * operation (one nothing in the consignment builds on, such as the last
 * transfer), or the one of a witness transaction.
 */
export type ConsignmentBundleFilter = 'all' | 'terminals' | { witness: string };

export interface InspectConsignmentOptions {
  /** Default `'terminals'`: what the consignment proves, without its history. */
  bundleFilter?: ConsignmentBundleFilter;
}

/** The indexer of a wallet-less call: as in the wallet's `online` settings. */
export type ConsignmentIndexerParams =
  | { indexer: RgbLibRnIndexer; indexerUrl?: never }
  /** Electrum (`ssl://`, `tcp://`) or Esplora (`https://`, `http://`); default: the network's. */
  | { indexerUrl?: string; indexer?: never };

export type ValidateConsignmentParams = ConsignmentIndexerParams & {
  /** The network the consignment is for. */
  network: Network;
  /**
   * EVM JSON-RPC endpoints, keyed by EVM chain ID (decimal), for the mints of
   * a BFA consignment.
   */
  evmRpcUrls?: Readonly<Record<string, string>>;
  /**
   * With a value, a witness mined fewer than `minConfirmations` blocks deep
   * (or not mined) gives an `unsafeHistory` warning and `safeHeight` is set.
   * An integer from 0 to 255.
   */
  minConfirmations?: number;
  /**
   * The witness transaction of the transfer when it may not be broadcast
   * yet: it is taken from the consignment, without a chain check
   * (`fromConsignment: true`).
   */
  txid?: string;
  /** The asset the consignment must be for; another is `asset_mismatch`. */
  expectedAssetId?: string;
  /** Inspect the validated consignment too; the result has `inspection`. */
  inspect?: ConsignmentBundleFilter;
};

export type FillSpvProofsParams = ConsignmentIndexerParams & {
  /** The network of the consignment, for the default indexer. */
  network: Network;
};

/** How a witness of a validated consignment stands on chain. */
export type ConsignmentWitnessStatus =
  | {
      type: 'mined';
      height: number;
      /** Unix seconds. */
      timestamp: number;
      /** Hash of the block the SPV proof proves the witness in, when known. */
      blockHash?: string;
    }
  /** Not mined (in the mempool, or the `txid` taken from the consignment). */
  | { type: 'tentative' }
  | { type: 'ignored' }
  | { type: 'archived' };

export interface ConsignmentValidatedWitness {
  txid: string;
  status: ConsignmentWitnessStatus;
  /** The `txid` witness, taken from the consignment without a chain check. */
  fromConsignment: boolean;
}

export type ConsignmentValidationWarning =
  /** Witnesses unmined or mined above `safeHeight`. */
  | { type: 'unsafeHistory'; txids: string[] }
  | { type: 'invalidSpvProof'; bundleId: string; txid: string }
  | { type: 'other'; details: string };

export type ConsignmentAssetSchema = 'Nia' | 'Uda' | 'Cfa' | 'Ifa' | 'Bfa';

/** rgb-lib's `ConsignmentValidation`: the consignment is valid. */
export interface ValidatedConsignment {
  valid: true;
  consignmentId: string;
  /** `false` for a contract consignment. */
  isTransfer: boolean;
  assetId: string;
  assetSchema: ConsignmentAssetSchema;
  /** With `minConfirmations`: the highest block a witness is safe in. */
  safeHeight?: number;
  /** The witness transactions, by txid. */
  witnesses: ConsignmentValidatedWitness[];
  warnings: ConsignmentValidationWarning[];
  /** With `inspect`: the inspection of the validated consignment. */
  inspection?: ConsignmentInspection;
}

/**
 * The consignment is not valid, or not the one asked for:
 * - `invalid`: it breaks an RGB rule or a witness does not resolve as it
 *   claims (rgb-lib `ConsignmentValidationFailed`);
 * - `rejected`: an allocation it reveals is on the asset's reject list
 *   (`ConsignmentRejected`);
 * - `mint_unconfirmed`: a BFA mint has no final lock on its EVM chain
 *   (`MintLockNotFound`);
 * - `asset_mismatch`: it is for another asset than `expectedAssetId`
 *   (`AssetIdMismatch`);
 * - `txid_not_found`: it has no witness `txid` (`OffchainTxidNotFound`).
 */
export interface ConsignmentValidationFailure {
  valid: false;
  error:
    | 'invalid'
    | 'rejected'
    | 'mint_unconfirmed'
    | 'asset_mismatch'
    | 'txid_not_found';
  details: string;
}

export type ConsignmentValidationResult =
  | ValidatedConsignment
  | ConsignmentValidationFailure;

/** A contract on an EVM chain; `chainId` is an exact decimal string. */
export interface ConsignmentEvmContract {
  chainId: string;
  address: string;
}

export type ConsignmentBridgeLocation = {
  type: 'Evm';
  contract: ConsignmentEvmContract;
};

export type ConsignmentRejectList =
  | { type: 'Url'; url: string }
  | { type: 'Evm'; contract: ConsignmentEvmContract };

/** The output an input spends: `<opid>/<assignment type>/<index>`. */
export interface ConsignmentOpout {
  opid: string;
  assignmentType: 'Asset' | 'InflationRight' | 'LinkRight' | 'MintRight';
  index: number;
}

export interface ConsignmentInput {
  opout: ConsignmentOpout;
  /** The transaction input spending it, when known. */
  vin?: number;
  /** The state it spends, when the consignment history has it. */
  assignment?: WalletAssignment;
}

export interface ConsignmentOutput {
  /** With `vout` and `blinding`, only when the seal is revealed. */
  txid?: string;
  vout?: number;
  /** Tells apart allocations on the same output; exact decimal string. */
  blinding?: string;
  assignment: WalletAssignment;
  /** The output goes to a concealed (blinded) seal. */
  isConcealed: boolean;
  /** The blinded receive it goes to, for a concealed seal. */
  recipientId?: string;
  /** Part of a terminal operation: what the consignment proves. */
  isTerminal?: boolean;
}

/** A global state or metadata entry; amounts are exact decimal strings. */
export interface ConsignmentTaggedValue<T extends string> {
  type: T;
  value: string;
}

export interface ConsignmentTransition {
  type:
    | 'Inflate'
    | 'Transfer'
    | 'Burn'
    | 'Link'
    | 'Mint'
    | 'TransferInflation'
    | 'TransferLink'
    | 'Propagate';
  opid: string;
  inputs: ConsignmentInput[];
  outputs: ConsignmentOutput[];
  /** `BurnReason` is 32 hex bytes, `LinkedToContract` a contract ID. */
  globals: ConsignmentTaggedValue<
    | 'IssuedSupply'
    | 'BurnedAsset'
    | 'BurnedInflation'
    | 'BurnReason'
    | 'LinkedToContract'
  >[];
  metadata: ConsignmentTaggedValue<'AllowedInflation' | 'BeforeBlock'>[];
}

export interface ConsignmentOperation {
  assetId: string;
  /** Transitions the witness commits; more than `transitions` when some are concealed. */
  committedTransitionCount: number;
  committedInputCount: number;
  transitions: ConsignmentTransition[];
}

export interface ConsignmentWitness {
  txid: string;
  closeMethod: 'OpretFirst' | 'TapretFirst';
  commitmentHex: string;
  operations: ConsignmentOperation[];
}

export interface ConsignmentGenesis {
  /** As in RGB invoices: `bc`, `tb`, `bcrt`… */
  chainNet: string;
  /** Unix seconds. */
  timestamp: number;
  issuer: string;
  name: string;
  ticker?: string;
  details?: string;
  precision: number;
  /** Supply of the genesis itself (not BFA); exact decimal string. */
  issuedSupply?: string;
  /** IFA only; exact decimal string. */
  maxSupply?: string;
  linkedFromContract?: string;
  /** BFA only. */
  bridgeLocation?: ConsignmentBridgeLocation;
  rejectList?: ConsignmentRejectList;
  media: { digest: string; mime: string }[];
  outputs: ConsignmentOutput[];
}

/** rgb-lib's `ConsignmentInspection`. */
export interface ConsignmentInspection {
  consignmentId: string;
  version: number;
  /** `false` for a contract consignment. */
  isTransfer: boolean;
  assetId: string;
  assetSchema: ConsignmentAssetSchema;
  genesis: ConsignmentGenesis;
  /** The inspected witness transactions, in consignment order. */
  witnesses: ConsignmentWitness[];
}

/** `fillSpvProofs()` result. */
export interface SpvProofFill {
  /** Witnesses the indexer gave no proof for. */
  withoutProof: { txid: string; details: string }[];
  /** The consignment with the added proofs; absent when none was added. */
  consignment?: Uint8Array;
}

// ── inputs ──────────────────────────────────────────────────────────────────

/** Bytes or base64 for the bridge; an empty value is refused. */
export function bytesInput(value: unknown, field: string): string {
  if (value instanceof Uint8Array) {
    if (value.length === 0)
      throw new ValidationError(`${field} must not be empty`, field);
    return encodeBase64(value);
  }
  if (typeof value === 'string' && value.length > 0) {
    try {
      decodeNativeBase64(value, field);
    } catch {
      throw new ValidationError(`${field} must be bytes or base64`, field);
    }
    return value;
  }
  throw new ValidationError(`${field} must be bytes or base64`, field);
}

/** A list of media as bytes, for the bridge. */
export function mediaInput(media: unknown): string[] {
  if (media !== undefined && !Array.isArray(media))
    throw new ValidationError('media must be an array of bytes', 'media');
  return (media ?? []).map((m: unknown) => {
    if (!(m instanceof Uint8Array) || m.length === 0)
      throw new ValidationError('media must be an array of bytes', 'media');
    return encodeBase64(m);
  });
}

const TXID = /^[0-9a-fA-F]{64}$/;

/** The native bundle filter: `All`, `Terminals` or `Witness` with its txid. */
function bundleFilterInput(
  value: unknown,
  field: string
): [string, string | null] {
  if (value === 'all') return ['All', null];
  if (value === 'terminals') return ['Terminals', null];
  const witness =
    value !== null && typeof value === 'object'
      ? (value as { witness?: unknown }).witness
      : undefined;
  if (typeof witness === 'string' && TXID.test(witness))
    return ['Witness', witness.toLowerCase()];
  throw new ValidationError(
    `${field} must be 'all', 'terminals' or { witness: txid }`,
    field
  );
}

function optionalString(value: unknown, field: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length === 0)
    throw new ValidationError(`${field} must be a non-empty string`, field);
  return value;
}

function paramsObject<T>(params: T, operation: string): T {
  if (typeof params !== 'object' || params === null)
    throw new ValidationError(`${operation} needs a params object`, 'params');
  return params;
}

function indexerArgs(params: ConsignmentIndexerParams, network: unknown) {
  if (typeof network !== 'string')
    throw new ValidationError('network is required', 'network');
  // Regtest stacks differ per setup: only an explicit indexer is used there.
  if (
    network === 'regtest' &&
    params.indexer === undefined &&
    params.indexerUrl === undefined
  )
    invalidConfig('On regtest pass indexer or indexerUrl');
  const indexer = resolveIndexer(params, network);
  const auth = indexer.type === 'bitcoind' ? indexer.auth : undefined;
  return [
    indexer.type,
    indexer.url,
    auth?.username ?? null,
    auth?.password ?? null,
    auth?.cookieFile ?? null,
  ] as const;
}

// ── mapping ─────────────────────────────────────────────────────────────────

const SCHEMAS = ['Nia', 'Uda', 'Cfa', 'Ifa', 'Bfa'] as const;

function present<T>(value: T | null | undefined): T | undefined {
  return value === null ? undefined : value;
}

function contract(value: NativeContractLocation): ConsignmentEvmContract {
  if (!value.contract)
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      'Invalid native contract location',
      undefined,
      'RGB_L1'
    );
  return { chainId: value.contract.chainId, address: value.contract.address };
}

function bridgeLocation(
  value: NativeContractLocation
): ConsignmentBridgeLocation {
  map.known(value.type, ['Evm'] as const, 'bridge location');
  return { type: 'Evm', contract: contract(value) };
}

function rejectList(value: NativeContractLocation): ConsignmentRejectList {
  const type = map.known(value.type, ['Url', 'Evm'] as const, 'reject list');
  if (type === 'Evm') return { type, contract: contract(value) };
  if (typeof value.url !== 'string')
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      'Invalid native reject list',
      undefined,
      'RGB_L1'
    );
  return { type, url: value.url };
}

function tagged<T extends string>(
  value: NativeTaggedValue,
  types: readonly T[],
  field: string
): ConsignmentTaggedValue<T> {
  const type = map.known(value.type, types, field);
  if (typeof value.value !== 'string')
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      `Invalid native ${field}`,
      undefined,
      'RGB_L1'
    );
  return { type, value: value.value };
}

function output(value: NativeRgbOutput): ConsignmentOutput {
  return {
    txid: present(value.txid),
    vout: present(value.vout),
    blinding: present(value.blinding),
    assignment: map.assignment(value.assignment),
    isConcealed: value.isConcealed,
    recipientId: present(value.recipientId),
    isTerminal: present(value.isTerminal),
  };
}

function witness(value: NativeRgbWitness): ConsignmentWitness {
  return {
    txid: value.txid,
    closeMethod: map.known(
      value.closeMethod,
      ['OpretFirst', 'TapretFirst'] as const,
      'close method'
    ),
    commitmentHex: value.commitmentHex,
    operations: value.operations.map((op) => ({
      assetId: op.assetId,
      committedTransitionCount: op.committedTransitionCount,
      committedInputCount: op.committedInputCount,
      transitions: op.transitions.map((t) => ({
        type: map.known(
          t.type,
          [
            'Inflate',
            'Transfer',
            'Burn',
            'Link',
            'Mint',
            'TransferInflation',
            'TransferLink',
            'Propagate',
          ] as const,
          'transition type'
        ),
        opid: t.opid,
        inputs: t.inputs.map((i) => ({
          opout: {
            opid: i.opout.opid,
            assignmentType: map.known(
              i.opout.assignmentType,
              ['Asset', 'InflationRight', 'LinkRight', 'MintRight'] as const,
              'assignment type'
            ),
            index: i.opout.index,
          },
          vin: present(i.vin),
          assignment:
            i.assignment === null ? undefined : map.assignment(i.assignment),
        })),
        outputs: t.outputs.map(output),
        globals: t.globals.map((g) =>
          tagged(
            g,
            [
              'IssuedSupply',
              'BurnedAsset',
              'BurnedInflation',
              'BurnReason',
              'LinkedToContract',
            ] as const,
            'transition global'
          )
        ),
        metadata: t.metadata.map((m) =>
          tagged(
            m,
            ['AllowedInflation', 'BeforeBlock'] as const,
            'transition metadata'
          )
        ),
      })),
    })),
  };
}

export function inspection(
  value: NativeConsignmentInspection
): ConsignmentInspection {
  const g = value.genesis;
  return {
    consignmentId: value.consignmentId,
    version: value.version,
    isTransfer: value.isTransfer,
    assetId: value.assetId,
    assetSchema: map.known(value.assetSchema, SCHEMAS, 'asset schema'),
    genesis: {
      chainNet: g.chainNet,
      timestamp: safeNumber(g.timestamp, 'timestamp'),
      issuer: g.issuer,
      name: g.name,
      ticker: present(g.ticker),
      details: present(g.details),
      precision: g.precision,
      issuedSupply: present(g.issuedSupply),
      maxSupply: present(g.maxSupply),
      linkedFromContract: present(g.linkedFromContract),
      bridgeLocation:
        g.bridgeLocation === null
          ? undefined
          : bridgeLocation(g.bridgeLocation),
      rejectList: g.rejectList === null ? undefined : rejectList(g.rejectList),
      media: g.media.map((m) => ({ digest: m.digest, mime: m.mime })),
      outputs: g.outputs.map(output),
    },
    witnesses: value.witnesses.map(witness),
  };
}

function witnessStatus(
  value: NativeConsignmentValidation['witnesses'][number]['status']
): ConsignmentWitnessStatus {
  const type = map.known(
    value.type,
    ['Mined', 'Tentative', 'Ignored', 'Archived'] as const,
    'witness status'
  );
  if (type !== 'Mined')
    return {
      type:
        type === 'Tentative'
          ? 'tentative'
          : type === 'Ignored'
            ? 'ignored'
            : 'archived',
    };
  if (value.height === null || value.timestamp === null)
    throw new WalletBackendError(
      'INVALID_NATIVE_RESPONSE',
      'Invalid native witness status',
      undefined,
      'RGB_L1'
    );
  return {
    type: 'mined',
    height: value.height,
    timestamp: safeNumber(value.timestamp, 'timestamp'),
    blockHash: present(value.blockHash),
  };
}

function warning(
  value: NativeConsignmentValidation['warnings'][number]
): ConsignmentValidationWarning {
  const type = map.known(
    value.type,
    ['UnsafeHistory', 'InvalidSpvProof', 'Other'] as const,
    'validation warning'
  );
  if (type === 'UnsafeHistory')
    return { type: 'unsafeHistory', txids: [...value.txids] };
  if (
    type === 'InvalidSpvProof' &&
    value.bundleId !== null &&
    value.txid !== null
  )
    return {
      type: 'invalidSpvProof',
      bundleId: value.bundleId,
      txid: value.txid,
    };
  if (type === 'Other' && value.details !== null)
    return { type: 'other', details: value.details };
  throw new WalletBackendError(
    'INVALID_NATIVE_RESPONSE',
    'Invalid native validation warning',
    undefined,
    'RGB_L1'
  );
}

export function validation(
  value: NativeConsignmentValidation
): ValidatedConsignment {
  return {
    valid: true,
    consignmentId: value.consignmentId,
    isTransfer: value.isTransfer,
    assetId: value.assetId,
    assetSchema: map.known(value.assetSchema, SCHEMAS, 'asset schema'),
    safeHeight: present(value.safeHeight),
    witnesses: value.witnesses.map((w) => ({
      txid: w.txid,
      status: witnessStatus(w.status),
      fromConsignment: w.fromConsignment,
    })),
    warnings: value.warnings.map(warning),
    inspection:
      value.inspection === null ? undefined : inspection(value.inspection),
  };
}

/** rgb-lib errors that mean "not valid" rather than "could not validate". */
const VALIDATION_FAILURES: Readonly<
  Record<string, ConsignmentValidationFailure['error']>
> = {
  RGB_LIB_ConsignmentValidationFailed: 'invalid',
  RGB_LIB_ConsignmentRejected: 'rejected',
  RGB_LIB_MintLockNotFound: 'mint_unconfirmed',
  RGB_LIB_AssetIdMismatch: 'asset_mismatch',
  RGB_LIB_OffchainTxidNotFound: 'txid_not_found',
};

// ── operations ──────────────────────────────────────────────────────────────

/** A wallet-less native call: the runtime is checked as for a wallet. */
async function wallessCall<T>(
  operation: string,
  loadBinding: () => Spec,
  action: (native: Spec) => Promise<T>
): Promise<T> {
  try {
    const native = guardNative(loadBinding());
    assertRuntime(await native.getRuntimeInfo());
    return await action(native);
  } catch (error) {
    throw toPublicError(error, operation);
  }
}

/** Arguments are read before any native call; a bad one rejects. */
function prepared<T>(operation: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw toPublicError(error, operation);
  }
}

/** @internal Transport-injectable; `RgbLibRn.inspectConsignment` is the public entry. */
export async function inspectConsignmentWith(
  consignment: ConsignmentData,
  options: InspectConsignmentOptions | undefined,
  loadBinding: () => Spec = getRgbLibBinding
): Promise<ConsignmentInspection> {
  const operation = 'inspectConsignment';
  const v = prepared(operation, () => {
    if (
      options !== undefined &&
      (options === null || typeof options !== 'object')
    )
      throw new ValidationError('options must be an object', 'options');
    return {
      bytes: bytesInput(consignment, 'consignment'),
      filter: bundleFilterInput(
        options?.bundleFilter ?? 'terminals',
        'bundleFilter'
      ),
    };
  });
  return wallessCall(operation, loadBinding, async (native) =>
    inspection(
      await native.inspectConsignment(v.bytes, v.filter[0], v.filter[1])
    )
  );
}

/** @internal Transport-injectable; `RgbLibRn.validateConsignment` is the public entry. */
export async function validateConsignmentWith(
  consignment: ConsignmentData,
  params: ValidateConsignmentParams,
  loadBinding: () => Spec = getRgbLibBinding
): Promise<ConsignmentValidationResult> {
  const operation = 'validateConsignment';
  const v = prepared(operation, () => {
    const p = paramsObject(params, operation);
    const evm = Object.entries(p.evmRpcUrls ?? {}).map(
      ([id, url]) => [id, evmRpcUrl(id, url)] as const
    );
    const txid = optionalString(p.txid, 'txid');
    if (txid !== null && !TXID.test(txid))
      throw new ValidationError('txid must be 64 hex characters', 'txid');
    return {
      bytes: bytesInput(consignment, 'consignment'),
      network: toNativeNetwork(p.network),
      indexer: indexerArgs(p, p.network),
      evmIds: evm.map(([id]) => id),
      evmUrls: evm.map(([, url]) => url),
      minConfirmations:
        p.minConfirmations === undefined
          ? null
          : param(p.minConfirmations, 'minConfirmations', 0, 255),
      txid: txid?.toLowerCase() ?? null,
      expectedAssetId: optionalString(p.expectedAssetId, 'expectedAssetId'),
      inspect:
        p.inspect === undefined
          ? ([null, null] as const)
          : bundleFilterInput(p.inspect, 'inspect'),
    };
  });
  return wallessCall(operation, loadBinding, async (native) => {
    try {
      return validation(
        await native.validateConsignment(
          v.bytes,
          v.network,
          ...v.indexer,
          v.evmIds,
          v.evmUrls,
          v.minConfirmations,
          v.txid,
          v.expectedAssetId,
          v.inspect[0],
          v.inspect[1]
        )
      );
    } catch (error) {
      const failure = VALIDATION_FAILURES[nativeRejectionCode(error) ?? ''];
      if (!failure) throw error;
      return {
        valid: false,
        error: failure,
        details: (error as Error).message,
      };
    }
  });
}

/** @internal Transport-injectable; `RgbLibRn.fillSpvProofs` is the public entry. */
export async function fillSpvProofsWith(
  consignment: ConsignmentData,
  params: FillSpvProofsParams,
  loadBinding: () => Spec = getRgbLibBinding
): Promise<SpvProofFill> {
  const operation = 'fillSpvProofs';
  const v = prepared(operation, () => {
    const p = paramsObject(params, operation);
    return {
      bytes: bytesInput(consignment, 'consignment'),
      indexer: indexerArgs(p, p.network),
    };
  });
  return wallessCall(operation, loadBinding, async (native) => {
    const fill = await native.fillSpvProofs(v.bytes, ...v.indexer);
    return {
      withoutProof: fill.withoutProof.map((w) => ({
        txid: w.txid,
        details: w.details,
      })),
      consignment:
        fill.consignment === null || fill.consignment === undefined
          ? undefined
          : decodeNativeBase64(fill.consignment, 'consignment'),
    };
  });
}

/** The proxy protocol version rgb-lib 0.3.0-beta.8 speaks. */
const PROXY_PROTOCOL_VERSION = '1.0';

/**
 * rgb-lib's `check_proxy_url`, which UniFFI does not export: asks the proxy
 * for `server.info` and checks its protocol version. A proxy of another
 * version is `INVALID_PARAMS` (rgb-lib `InvalidProxyProtocol`); one that does
 * not answer is `NATIVE_ERROR` (rgb-lib `Proxy`).
 */
export async function checkProxyUrlWith(
  proxyUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  const operation = 'checkProxyUrl';
  const url = prepared(operation, () => {
    if (typeof proxyUrl !== 'string')
      throw new ValidationError('proxyUrl must be a string', 'proxyUrl');
    return proxyHttpUrl(proxyUrl);
  });
  const proxyError = (details: string, cause?: unknown) =>
    new WalletBackendError(
      'NATIVE_ERROR',
      `Proxy error: ${details}`,
      operation,
      'RGB_L1',
      asCause(cause)
    );
  let body: unknown;
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'server.info', jsonrpc: '2.0', id: null }),
    });
    body = await response.json();
  } catch (error) {
    throw proxyError('the proxy did not answer server.info', error);
  }
  const reply = body as {
    result?: { protocol_version?: unknown } | null;
    error?: { message?: unknown } | null;
  } | null;
  const version = reply?.result?.protocol_version;
  if (reply?.result) {
    if (version === PROXY_PROTOCOL_VERSION) return;
    throw new WalletBackendError(
      'INVALID_PARAMS',
      `Proxy protocol version ${String(version)} is not supported`,
      operation,
      'RGB_L1'
    );
  }
  throw proxyError(
    typeof reply?.error?.message === 'string'
      ? reply.error.message
      : 'proxy response has neither result nor error'
  );
}
