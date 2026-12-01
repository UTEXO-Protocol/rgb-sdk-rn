/**
 * Network names accepted at the **native rgb-lib boundary**.
 *
 * The same names as core's `BitcoinNetwork` (the SDK-level set). Naming it
 * `NetworkName` keeps one identifier from meaning two things in this package:
 * the native module's own `utexo` is rgb-lib's `SignetCustom`, so the SDK's
 * `utexo` never reaches it (see `toNativeNetwork`).
 */
export type NetworkName =
  | 'mainnet'
  | 'testnet'
  | 'testnet4'
  | 'regtest'
  | 'signet'
  | 'signet_custom'
  | 'utexo';

export const NetworkName = {
  MAINNET: 'mainnet' as const,
  TESTNET: 'testnet' as const,
  TESTNET4: 'testnet4' as const,
  REGTEST: 'regtest' as const,
  SIGNET: 'signet' as const,
  SIGNET_CUSTOM: 'signet_custom' as const,
  UTEXO: 'utexo' as const,
} as const;

/**
 * Maps SDK network names to the names understood by the native rgb-lib module.
 * `utexo` is a UTEXO Protocol-specific network that rgb-lib treats as signet;
 * `signet_custom` is rgb-lib's `SignetCustom`.
 *
 * Stays RN-local: this is a uniffi-boundary concern, like the binding
 * interfaces themselves.
 */
export type NativeBitcoinNetwork = Exclude<NetworkName, 'utexo'>;

export function toNativeNetwork(network: NetworkName): NativeBitcoinNetwork {
  if (network === 'utexo') return 'signet';
  if (network === 'signet_custom') return 'signet_custom';
  return network;
}
