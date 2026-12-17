import {
  DEFAULT_INDEXER_URLS as CORE_DEFAULT_INDEXER_URLS,
  DEFAULT_TRANSPORT_ENDPOINTS as CORE_DEFAULT_TRANSPORT_ENDPOINTS,
} from '@utexo/rgb-sdk-core';
import type { DefaultEndpointNetwork } from '@utexo/rgb-sdk-core';

export interface NetworkEndpoints {
  indexerUrl: string;
  proxyEndpoint: string;
}

/**
 * Default indexer URLs for this SDK, used by both RGB_LN and RGB_L1.
 * Differs from rgb-sdk-core for `mainnet`, `utexo` and `signet`. The public
 * entry point exports this table, not core's.
 */
export const DEFAULT_INDEXER_URLS: Readonly<
  Record<DefaultEndpointNetwork, string>
> = Object.freeze({
  ...CORE_DEFAULT_INDEXER_URLS,
  mainnet: 'ssl://electrum.iriswallet.com:50003',
  utexo: 'https://dev.esplora-01.mint.utexo.com',
  signet: 'ssl://stage.electrs-signet.mint.utexo.com:60602',
});

/**
 * Default RGB proxy endpoints for this SDK, used by both RGB_LN and RGB_L1.
 * Differs from rgb-sdk-core for `mainnet`, `utexo` and `signet`, which use
 * protocol 1.0 proxies. The public entry point exports this table, not core's.
 */
export const DEFAULT_TRANSPORT_ENDPOINTS: Readonly<
  Record<DefaultEndpointNetwork, string>
> = Object.freeze({
  ...CORE_DEFAULT_TRANSPORT_ENDPOINTS,
  mainnet: 'rpcs://rgb-proxy.utexo.com/json-rpc',
  utexo: 'rpcs://dev.rgb-proxy.utexo.com/json-rpc',
  signet: 'rpcs://sandbox.rgb-proxy.utexo.com/json-rpc',
});

/**
 * Default VSS server, instead of rgb-sdk-core's, which does not resolve. It is
 * UTEXO's dev server on every network with a default, mainnet included, until
 * there is a production one.
 */
export const DEFAULT_VSS_SERVER_URL =
  'https://dev.vss-server.mint.utexo.com/vss';

export function getNetworkDefaults(
  network: string
): NetworkEndpoints | undefined {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_INDEXER_URLS, network))
    return undefined;
  const indexerUrl = DEFAULT_INDEXER_URLS[network as DefaultEndpointNetwork];
  const proxyEndpoint =
    DEFAULT_TRANSPORT_ENDPOINTS[network as DefaultEndpointNetwork];
  if (!indexerUrl || !proxyEndpoint) return undefined;
  return { indexerUrl, proxyEndpoint };
}
