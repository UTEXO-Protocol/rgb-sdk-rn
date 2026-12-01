/**
 * VSS SigsAuth token, as `rgb-lib-wasm` `build_auth_token` (which matches
 * vss-client-ng `sigs_auth.rs`):
 *
 *   hex(compressed pubkey) ‖ hex(compact ECDSA signature) ‖ timestamp
 *
 * signed over SHA-256(SIGNING_CONSTANT ‖ pubkey ‖ decimal unix seconds). The
 * nonce is RFC 6979 deterministic, as libsecp256k1, so the same key and time
 * give the same token.
 */

import * as secp from '@noble/secp256k1';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { toHex } from './crypto';

const SIGNING_CONSTANT = new TextEncoder().encode(
  'VSS Signature Authorizer Signing Salt Constant..................'
);

// Sync signing needs these; setting them to the same functions is harmless
// when another copy (core) has set them already.
secp.hashes.sha256 ??= sha256;
secp.hashes.hmacSha256 ??= (key, message) => hmac(sha256, key, message);

export function vssPublicKey(signingKey: Uint8Array): Uint8Array {
  return secp.getPublicKey(signingKey, true);
}

export function buildAuthToken(
  signingKey: Uint8Array,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): string {
  const pubkey = vssPublicKey(signingKey);
  const timestamp = String(nowSeconds);
  const message = new Uint8Array(
    SIGNING_CONSTANT.length + pubkey.length + timestamp.length
  );
  message.set(SIGNING_CONSTANT, 0);
  message.set(pubkey, SIGNING_CONSTANT.length);
  message.set(
    new TextEncoder().encode(timestamp),
    SIGNING_CONSTANT.length + pubkey.length
  );
  const signature = secp.sign(sha256(message), signingKey, {
    prehash: false,
    lowS: true,
    extraEntropy: false,
    format: 'compact',
  });
  return toHex(pubkey) + toHex(signature) + timestamp;
}
