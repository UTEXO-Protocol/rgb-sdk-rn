import { Platform } from 'react-native';
import NativeRgbLib from '../../native/NativeRgbLib';
import type { Spec, NativeRuntimeInfo } from '../../native/NativeRgbLib';
import { WalletBackendError } from '../wallet-errors';
import {
  RGB_LIB_VERSION,
  RGB_LIB_REVISION,
  RGB_LIB_ANDROID_VERSION,
  RGB_LIB_ANDROID_REVISION,
  RGB_LIB_BRIDGE_VERSION,
} from './config';

/**
 * Session creation and archive restore must accept exactly the same runtime:
 * the platform's own pin (Android and iOS may pin different rgb-lib builds).
 */
export function assertRuntime(
  runtime: NativeRuntimeInfo,
  platform: string = Platform.OS
): void {
  const [version, revision] =
    platform === 'android'
      ? [RGB_LIB_ANDROID_VERSION, RGB_LIB_ANDROID_REVISION]
      : [RGB_LIB_VERSION, RGB_LIB_REVISION];
  if (
    runtime.version !== version ||
    runtime.sourceRevision !== revision ||
    runtime.bridgeVersion !== RGB_LIB_BRIDGE_VERSION
  ) {
    throw new WalletBackendError(
      'NATIVE_VERSION_MISMATCH',
      'RGB Lib native artifacts do not match this SDK',
      undefined,
      'RGB_L1'
    );
  }
}

/** Native transport. Session ownership and serialization live in the backend. */
export function getRgbLibBinding(): Spec {
  if (!NativeRgbLib) {
    throw new WalletBackendError(
      'NATIVE_BACKEND_UNAVAILABLE',
      'RGB Lib native module is not linked. On iOS run `npm run bindings:rgb-lib` in the SDK package, then rebuild the app.',
      undefined,
      'RGB_L1'
    );
  }
  return NativeRgbLib;
}
