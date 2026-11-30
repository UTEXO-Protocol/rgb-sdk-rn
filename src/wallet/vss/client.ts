/**
 * VSS backup client, with the storage model of `rgb-lib-wasm` (`wallet/vss.rs`
 * `VssStore`, `wallet/backup_store.rs`): the whole backup is one value (see
 * `blob.ts`) under `backup/wallet/<fingerprint>/<network>`.
 *
 * `write` takes the version the caller knows, so the server refuses to
 * replace any other one. `state.ts` keeps that version with the wallet.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { buildAuthToken, vssPublicKey } from './auth';
import { backupBlobId, decodeBackupBlob, MAX_BACKUP_SIZE } from './blob';
import { randomBytes, toHex } from './crypto';
import { VssFailure } from './failure';
import {
  decodeErrorResponse,
  decodeGetObjectResponse,
  decodePutObjectResponse,
  encodeGetObjectRequest,
  encodePutObjectRequest,
  ProtobufError,
  VssErrorCode,
  type KeyValue,
} from './protobuf';

/**
 * A request carries the whole backup, and mobile links are slow: an upload
 * gets a minute plus its time at 64 KiB/s. A download's size is not known.
 */
const BASE_TIMEOUT_MS = 60_000;
const MIN_UPLOAD_BYTES_PER_MS = 64;
const READ_TIMEOUT_MS = 5 * 60_000;
/** Room for the protobuf framing around a value, and for error responses. */
const RESPONSE_OVERHEAD = 64 * 1024;

export interface VssHttpResponse {
  status: number;
  body: Uint8Array;
}

/** A response over the request's `maxResponseBytes`. */
export class VssResponseTooLarge extends Error {
  constructor() {
    super('VSS response is too large');
    this.name = 'VssResponseTooLarge';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * One POST with a binary body. Rejects when no response arrives, and with
 * `VssResponseTooLarge` when the body exceeds `maxResponseBytes` (stopping
 * the download where the transport can).
 */
export type VssTransport = (request: {
  url: string;
  body: Uint8Array;
  headers: Record<string, string>;
  timeoutMs: number;
  maxResponseBytes: number;
}) => Promise<VssHttpResponse>;

/**
 * XMLHttpRequest with `arraybuffer` responses (React Native handles binary
 * bodies reliably this way), or `fetch` where there is no XMLHttpRequest.
 */
export const defaultVssTransport: VssTransport = (request) => {
  const XHR = (globalThis as { XMLHttpRequest?: typeof XMLHttpRequest })
    .XMLHttpRequest;
  // An exact copy: the body may be a view into a larger buffer.
  const body = request.body.slice().buffer;
  if (XHR) {
    return new Promise((resolve, reject) => {
      const xhr = new XHR();
      xhr.open('POST', request.url);
      xhr.responseType = 'arraybuffer';
      xhr.timeout = request.timeoutMs;
      for (const [name, value] of Object.entries(request.headers))
        xhr.setRequestHeader(name, value);
      let tooLarge = false;
      xhr.onprogress = (event) => {
        if (event.loaded > request.maxResponseBytes && !tooLarge) {
          tooLarge = true;
          xhr.abort();
          reject(new VssResponseTooLarge());
        }
      };
      xhr.onload = () => {
        const response = (xhr.response as ArrayBuffer | null) ?? undefined;
        if ((response?.byteLength ?? 0) > request.maxResponseBytes)
          return reject(new VssResponseTooLarge());
        resolve({ status: xhr.status, body: new Uint8Array(response ?? []) });
      };
      xhr.onerror = () => reject(new Error('VSS request failed'));
      xhr.ontimeout = () => reject(new Error('VSS request timed out'));
      xhr.send(body);
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), request.timeoutMs);
  return fetch(request.url, {
    method: 'POST',
    headers: request.headers,
    body,
    signal: controller.signal,
  })
    .then(async (response) => {
      const declared = Number(response.headers?.get?.('content-length'));
      if (declared > request.maxResponseBytes) {
        controller.abort();
        throw new VssResponseTooLarge();
      }
      const body = new Uint8Array(await response.arrayBuffer());
      if (body.length > request.maxResponseBytes)
        throw new VssResponseTooLarge();
      return { status: response.status, body };
    })
    .finally(() => clearTimeout(timer));
};

export interface VssClientConfig {
  serverUrl: string;
  storeId: string;
  /** 32-byte secret key. */
  signingKey: Uint8Array;
  /** Master fingerprint of the wallet. */
  fingerprint: string;
  network: string;
}

/** Low-level VSS calls: getObject, putObjects. */
class VssHttpClient {
  constructor(
    private readonly baseUrl: string,
    private readonly signingKey: Uint8Array,
    private readonly transport: VssTransport,
    private readonly now: () => number
  ) {}

  private async post(
    endpoint: string,
    body: Uint8Array,
    timeoutMs: number,
    maxValueBytes = 0
  ): Promise<Uint8Array> {
    let response: VssHttpResponse;
    try {
      response = await this.transport({
        url: `${this.baseUrl}/${endpoint}`,
        body,
        headers: {
          'content-type': 'application/octet-stream',
          'Authorization': buildAuthToken(this.signingKey, this.now()),
        },
        timeoutMs,
        maxResponseBytes: maxValueBytes + RESPONSE_OVERHEAD,
      });
    } catch (error) {
      if (error instanceof VssResponseTooLarge)
        throw new VssFailure('invalidResponse', error.message, error);
      throw new VssFailure(
        'network',
        `VSS server unreachable: ${error instanceof Error ? error.message : String(error)}`,
        error
      );
    }
    if (response.status === 200) return response.body;
    let decoded: { errorCode: number; message: string };
    try {
      decoded = decodeErrorResponse(response.body);
    } catch {
      throw new VssFailure(
        response.status === 401 || response.status === 403 ? 'auth' : 'server',
        `VSS server returned HTTP ${response.status}`
      );
    }
    const message = decoded.message || `HTTP ${response.status}`;
    switch (decoded.errorCode) {
      case VssErrorCode.NoSuchKey:
        throw new VssFailure('notFound', `VSS key not found: ${message}`);
      case VssErrorCode.Conflict:
        throw new VssFailure('conflict', `VSS version conflict: ${message}`);
      case VssErrorCode.Auth:
        throw new VssFailure('auth', `VSS authentication failed: ${message}`);
      case VssErrorCode.InvalidRequest:
        throw new VssFailure(
          'invalidRequest',
          `VSS invalid request: ${message}`
        );
      default:
        throw new VssFailure('server', `VSS server error: ${message}`);
    }
  }

  /** `maxValueBytes`: the largest value accepted for this key. */
  async getObject(
    storeId: string,
    key: string,
    maxValueBytes: number
  ): Promise<KeyValue | undefined> {
    let body: Uint8Array;
    try {
      body = await this.post(
        'getObject',
        encodeGetObjectRequest({ storeId, key }),
        READ_TIMEOUT_MS,
        maxValueBytes
      );
    } catch (error) {
      if (error instanceof VssFailure && error.kind === 'notFound')
        return undefined;
      throw error;
    }
    let value: KeyValue | undefined;
    try {
      value = decodeGetObjectResponse(body).value;
    } catch (error) {
      throw invalidResponse(error);
    }
    if (value && value.value.length > maxValueBytes)
      throw new VssFailure('invalidResponse', 'VSS value is too large');
    return value;
  }

  async putObject(storeId: string, item: KeyValue): Promise<void> {
    const body = await this.post(
      'putObjects',
      encodePutObjectRequest({
        storeId,
        transactionItems: [item],
        deleteItems: [],
      }),
      BASE_TIMEOUT_MS + Math.ceil(item.value.length / MIN_UPLOAD_BYTES_PER_MS)
    );
    try {
      decodePutObjectResponse(body);
    } catch (error) {
      throw invalidResponse(error);
    }
  }
}

function invalidResponse(error: unknown): VssFailure {
  return new VssFailure(
    'invalidResponse',
    `Invalid VSS response: ${error instanceof ProtobufError ? error.message : String(error)}`,
    error
  );
}

export interface VssClientOptions {
  transport?: VssTransport;
  /** Unix seconds, for the auth token. */
  now?: () => number;
  random?: (length: number) => Uint8Array;
}

export interface StoredBackup {
  version: number;
  /** See `BackupBlob.id`; `undefined` for a value in another format. */
  id: string | undefined;
  blob: Uint8Array;
}

export class VssBackupClient {
  readonly fingerprint: string;
  readonly signingKey: Uint8Array;
  readonly random: (length: number) => Uint8Array;
  /**
   * Names what a known version belongs to. A hash: the state it is kept in
   * is part of local backups, and the server URL may hold credentials.
   */
  readonly target: string;
  private readonly http: VssHttpClient;
  private readonly storeId: string;
  private readonly key: string;

  constructor(config: VssClientConfig, options: VssClientOptions = {}) {
    const serverUrl = config.serverUrl.replace(/\/+$/, '');
    this.storeId = config.storeId;
    this.signingKey = config.signingKey;
    this.fingerprint = config.fingerprint;
    this.random = options.random ?? randomBytes;
    this.key = `backup/wallet/${config.fingerprint}/${config.network}`;
    this.target = toHex(
      sha256(
        new TextEncoder().encode(
          JSON.stringify([
            serverUrl,
            config.storeId,
            toHex(vssPublicKey(config.signingKey)),
            this.key,
          ])
        )
      )
    );
    this.http = new VssHttpClient(
      serverUrl,
      config.signingKey,
      options.transport ?? defaultVssTransport,
      options.now ?? (() => Math.floor(Date.now() / 1000))
    );
  }

  /** The stored backup, not decrypted, or `undefined` when there is none. */
  async read(): Promise<StoredBackup | undefined> {
    const kv = await this.http.getObject(
      this.storeId,
      this.key,
      MAX_BACKUP_SIZE
    );
    if (!kv) return undefined;
    if (kv.key !== this.key || kv.version < 1)
      throw new VssFailure('invalidResponse', 'VSS returned an invalid object');
    return {
      version: kv.version,
      id: backupBlobId(kv.value),
      blob: kv.value,
    };
  }

  /**
   * Replaces version `expected` of the backup, or creates it when `expected`
   * is `undefined`. Any other stored version is a `conflict`. Returns the
   * new version (the server adds one; its response does not carry it).
   */
  async write(blob: Uint8Array, expected: number | undefined): Promise<number> {
    const version = expected ?? 0;
    await this.http.putObject(this.storeId, {
      key: this.key,
      version,
      value: blob,
    });
    return version + 1;
  }

  /** Downloads, decrypts and checks this wallet's backup. */
  async download(): Promise<{ archive: Uint8Array; version: number }> {
    const stored = await this.read();
    if (!stored)
      throw new VssFailure('notFound', 'No VSS backup for this wallet');
    return {
      archive: decodeBackupBlob(stored.blob, this.fingerprint, this.signingKey),
      version: stored.version,
    };
  }

  /** The server version of the backup, or `undefined` when there is none. */
  async version(): Promise<number | undefined> {
    return (await this.read())?.version;
  }
}
