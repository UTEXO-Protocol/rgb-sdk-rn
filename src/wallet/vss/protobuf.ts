/**
 * The VSS messages this package sends and reads, in protobuf wire format.
 * Field numbers match vss-server's proto (and `rgb-lib-wasm` `wallet/vss.rs`).
 * Only what the backup needs is here: no general protobuf support.
 */

export interface KeyValue {
  key: string;
  /** Expected current version on writes; the stored version on reads. */
  version: number;
  value: Uint8Array;
}

export interface PutObjectRequest {
  storeId: string;
  globalVersion?: number;
  transactionItems: KeyValue[];
  deleteItems: KeyValue[];
}

export interface GetObjectRequest {
  storeId: string;
  key: string;
}

export interface GetObjectResponse {
  value?: KeyValue;
}

/** vss-server `ErrorCode`. */
export const VssErrorCode = {
  Unknown: 0,
  Conflict: 1,
  InvalidRequest: 2,
  InternalServer: 3,
  NoSuchKey: 4,
  Auth: 5,
} as const;

export interface ErrorResponse {
  errorCode: number;
  message: string;
}

const VARINT = 0;
const FIXED64 = 1;
const LENGTH_DELIMITED = 2;
const FIXED32 = 5;

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder('utf-8', { fatal: true });

export class ProtobufError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProtobufError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

class Writer {
  private readonly parts: Uint8Array[] = [];
  private length = 0;

  private push(part: Uint8Array): void {
    this.parts.push(part);
    this.length += part.length;
  }

  varint(value: bigint): void {
    // int64 is encoded as its 64-bit two's complement, as prost does.
    let v = BigInt.asUintN(64, value);
    const out: number[] = [];
    while (v >= 0x80n) {
      out.push(Number(v & 0x7fn) | 0x80);
      v >>= 7n;
    }
    out.push(Number(v));
    this.push(Uint8Array.from(out));
  }

  tag(field: number, wireType: number): void {
    this.varint(BigInt((field << 3) | wireType));
  }

  bytes(field: number, value: Uint8Array): void {
    this.tag(field, LENGTH_DELIMITED);
    this.varint(BigInt(value.length));
    this.push(value);
  }

  /** proto3 scalars at their default value are not written, as in prost. */
  string(field: number, value: string): void {
    if (value.length) this.bytes(field, utf8.encode(value));
  }

  int64(field: number, value: number, always = false): void {
    if (!always && value === 0) return;
    this.tag(field, VARINT);
    this.varint(BigInt(value));
  }

  finish(): Uint8Array {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

function encodeKeyValue(kv: KeyValue): Uint8Array {
  const w = new Writer();
  w.string(1, kv.key);
  w.int64(2, kv.version);
  if (kv.value.length) w.bytes(3, kv.value);
  return w.finish();
}

export function encodeGetObjectRequest(request: GetObjectRequest): Uint8Array {
  const w = new Writer();
  w.string(1, request.storeId);
  w.string(2, request.key);
  return w.finish();
}

export function encodePutObjectRequest(request: PutObjectRequest): Uint8Array {
  const w = new Writer();
  w.string(1, request.storeId);
  // An optional field: written whenever it is set, 0 included.
  if (request.globalVersion !== undefined)
    w.int64(2, request.globalVersion, true);
  for (const item of request.transactionItems) w.bytes(3, encodeKeyValue(item));
  for (const item of request.deleteItems) w.bytes(4, encodeKeyValue(item));
  return w.finish();
}

type Field =
  | { field: number; wireType: typeof VARINT; value: bigint }
  | { field: number; wireType: typeof LENGTH_DELIMITED; value: Uint8Array }
  | { field: number; wireType: typeof FIXED64 | typeof FIXED32 };

function* fields(bytes: Uint8Array): Generator<Field> {
  let pos = 0;
  const varint = (): bigint => {
    let result = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      if (pos >= bytes.length) throw new ProtobufError('Truncated varint');
      const b = bytes[pos++]!;
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return BigInt.asUintN(64, result);
    }
    throw new ProtobufError('Varint too long');
  };
  while (pos < bytes.length) {
    const tag = varint();
    const field = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (field === 0) throw new ProtobufError('Invalid field number');
    switch (wireType) {
      case VARINT:
        yield { field, wireType, value: varint() };
        break;
      case LENGTH_DELIMITED: {
        const length = varint();
        if (length > BigInt(bytes.length - pos))
          throw new ProtobufError('Truncated field');
        const end = pos + Number(length);
        yield { field, wireType, value: bytes.subarray(pos, end) };
        pos = end;
        break;
      }
      case FIXED64:
      case FIXED32: {
        const size = wireType === FIXED64 ? 8 : 4;
        if (pos + size > bytes.length)
          throw new ProtobufError('Truncated field');
        pos += size;
        yield { field, wireType };
        break;
      }
      default:
        throw new ProtobufError(`Unsupported wire type ${wireType}`);
    }
  }
}

function int64(value: bigint): number {
  const signed = BigInt.asIntN(64, value);
  if (
    signed > BigInt(Number.MAX_SAFE_INTEGER) ||
    signed < BigInt(Number.MIN_SAFE_INTEGER)
  )
    throw new ProtobufError('Version out of range');
  return Number(signed);
}

function text(value: Uint8Array): string {
  try {
    return fromUtf8.decode(value);
  } catch {
    throw new ProtobufError('Invalid UTF-8 string');
  }
}

function decodeKeyValue(bytes: Uint8Array): KeyValue {
  const kv: KeyValue = { key: '', version: 0, value: new Uint8Array(0) };
  for (const f of fields(bytes)) {
    if (f.field === 1 && f.wireType === LENGTH_DELIMITED)
      kv.key = text(f.value);
    else if (f.field === 2 && f.wireType === VARINT)
      kv.version = int64(f.value);
    // A copy: the response buffer is not kept alive by the value.
    else if (f.field === 3 && f.wireType === LENGTH_DELIMITED)
      kv.value = f.value.slice();
  }
  return kv;
}

export function decodeGetObjectResponse(bytes: Uint8Array): GetObjectResponse {
  const response: GetObjectResponse = {};
  for (const f of fields(bytes)) {
    if (f.field === 2 && f.wireType === LENGTH_DELIMITED)
      response.value = decodeKeyValue(f.value);
  }
  return response;
}

/** `PutObjectResponse` is empty; this only checks that the body is valid. */
export function decodePutObjectResponse(bytes: Uint8Array): void {
  // Reads every field (unknown ones are skipped) to check the encoding.
  const reader = fields(bytes);
  while (!reader.next().done);
}

export function decodeErrorResponse(bytes: Uint8Array): ErrorResponse {
  const response: ErrorResponse = { errorCode: 0, message: '' };
  for (const f of fields(bytes)) {
    if (f.field === 1 && f.wireType === VARINT)
      response.errorCode = int64(f.value);
    else if (f.field === 2 && f.wireType === LENGTH_DELIMITED)
      response.message = text(f.value);
  }
  return response;
}
