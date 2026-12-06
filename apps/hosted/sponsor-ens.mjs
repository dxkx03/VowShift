import { getAddress, verifyTypedData, ZeroAddress } from 'ethers';
import { createPublicClient, http } from 'viem';
import { sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';
import { marketDomain, offerTypes } from '../../packages/shared/protocol.mjs';
import { currentStudioUrl, publicStudioOrigin } from '../../packages/shared/config.mjs';
import { resolveAgent } from '../../services/agent/discovery.mjs';
import { ServiceError } from '../../services/provider/errors.mjs';
import { originalStudioProviderName as providerName } from './studio-network.mjs';

const verifierName = 'verifier.capacity-rights-4a1a.eth';
const studioMarket = '0x93Cc4D45F83C9c50dBB730994994108a9b2bb8f6';
const governedMarket = '0x8AbBefc33c30A094C2AB5662e8be7a9368994C2d';
const runUrl = '/api/runs/1796557701571-cf954228';
// Public slot #1 signature from the governed run. Its offer fields are read from the market on each check.
const offerSignature = '0x9ad7387a3d2f6ad7425196c8f3e77e6ac7e98075bf5b8f4566da10217b23d64b1cd0d96912a03b59638396d50f7e79d45f362ffa664e20fe8ab97a6ab8415f5b1c';
const view = (name, inputs, outputs) => ({ type: 'function', name, stateMutability: 'view', inputs, outputs });
const studioAbi = [view('provider', [], [{ type: 'address' }])];
const offerAbi = [view('getOffer', [{ type: 'uint256' }], [{ type: 'tuple', components: offerTypes.Offer }])];

function publicClient() {
  // Only this RPC receives network traffic. Onchain names cannot redirect the Worker to a CCIP gateway.
  return createPublicClient({
    chain: sepolia,
    ccipRead: false,
    cacheTime: 0,
    transport: http('https://ethereum-sepolia-rpc.publicnode.com', {
      batch: { batchSize: 8 }, retryCount: 0, timeout: 8000, fetchOptions: { redirect: 'manual' },
      fetchFn: (url, init) => globalThis.fetch(url, init),
    }),
  });
}

async function pinnedBlock(client) {
  const [chainId, number] = await Promise.all([client.getChainId(), client.getBlockNumber({ cacheTime: 0 })]);
  if (chainId !== sepolia.id || number <= 0n || !Number.isSafeInteger(Number(number))) {
    throw new ServiceError(503, 'The ENS check needs a current Ethereum Sepolia block.');
  }
  return number;
}

function verifyProvider(resolved, onchain, expected) {
  if (!resolved || getAddress(resolved) === ZeroAddress || getAddress(resolved) !== getAddress(onchain) ||
      (expected && getAddress(onchain) !== getAddress(expected))) {
    throw new ServiceError(409, 'The ENS provider and the studio’s bond provider do not match.');
  }
  return getAddress(resolved);
}

const readProvider = (client, market, blockNumber) => client.readContract({
  address: getAddress(market), abi: studioAbi, functionName: 'provider', blockNumber,
});

function safeError(error) {
  return error instanceof ServiceError ? error : new ServiceError(503, 'Could not verify the ENS records on Sepolia. Retry the lookup.');
}

// The reservation path only needs the named signer and the immutable bond-provider address.
export async function resolveStudioProvider(env, { market, provider }, { client = publicClient() } = {}) {
  try {
    const name = normalize(env.ENS_PROVIDER_NAME || providerName);
    if (!provider) throw new ServiceError(503, 'The studio bond provider is missing from the deployment.');
    const blockNumber = await pinnedBlock(client);
    const [resolved, onchain] = await Promise.all([
      client.getEnsAddress({ name, blockNumber, strict: true }), readProvider(client, market, blockNumber),
    ]);
    return { name, address: verifyProvider(resolved, onchain, provider), blockNumber: Number(blockNumber) };
  } catch (error) { throw safeError(error); }
}

export async function checkEns(env = {}, { client = publicClient() } = {}) {
  try {
    const blockNumber = await pinnedBlock(client);
    // resolveAgent validates the same role/text/address records used by the procurement agent.
    const pinned = {
      getChainId: async () => sepolia.id, getBlockNumber: async () => blockNumber,
      getEnsAddress: params => client.getEnsAddress({ ...params, strict: true }),
      getEnsText: params => client.getEnsText({ ...params, strict: true }),
    };
    const liveConfig = env.STUDIO_VOWSHIFT_CONFIG || env.STUDIO_GOVERNED_CONFIG || env.STUDIO_CHAIN_CONFIG;
    const studio = liveConfig ? JSON.parse(liveConfig) : { market: studioMarket };
    const [provider, verifier, offer, bondProvider] = await Promise.all([
      resolveAgent(pinned, env.ENS_PROVIDER_NAME || providerName, 'provider'),
      resolveAgent(pinned, env.ENS_VERIFIER_NAME || verifierName, 'verifier'),
      client.readContract({ address: governedMarket, abi: offerAbi, functionName: 'getOffer', args: [1n], blockNumber }),
      readProvider(client, studio.market, blockNumber),
    ]);
    verifyProvider(provider.address, bondProvider, studio.provider);
    const recovered = verifyTypedData(marketDomain(sepolia.id, governedMarket, 'CapacityRights'), offerTypes, offer, offerSignature);
    if (getAddress(offer.provider) !== recovered || recovered !== provider.address ||
        offer.providerName !== providerName || getAddress(offer.verifier) !== verifier.address) {
      throw new ServiceError(409, 'Current ENS identities differ from the governed slot’s signed terms.');
    }
    const endpoint = provider.records.endpoint;
    if (![publicStudioOrigin + '/provider', publicStudioOrigin + '/provider-v2'].includes(currentStudioUrl(endpoint)) ||
        currentStudioUrl(verifier.records.endpoint) !== publicStudioOrigin + '/verifier') {
      throw new ServiceError(409, 'The ENS names now point outside the registered project services.');
    }
    return {
      title: 'Provider and verifier resolved',
      summary: 'The ENS wallet matches the current render provider. The same provider and verifier addresses backed the original governed market’s slot #1.',
      blockNumber: Number(blockNumber),
      studioMarket: getAddress(studio.market),
      provider: { name: provider.name, address: provider.address, endpoint },
      verifier: { name: verifier.name, address: verifier.address, endpoint: verifier.records.endpoint },
      flow: [
        { label: 'ENS provider', value: provider.name },
        { label: 'Resolved wallet', value: provider.address.slice(0, 8) + '…' + provider.address.slice(-6) },
        { label: 'Studio provider', value: 'Matched at block ' + blockNumber.toLocaleString('en-US') },
      ],
      facts: [
        { label: 'Bond provider', value: provider.name },
        { label: 'Resolved wallet', value: provider.address },
        { label: 'Provider service', value: endpoint },
        { label: 'Current verifier', value: verifier.name },
        { label: 'Verifier wallet', value: verifier.address },
        { label: 'Original slot #1 provider name', value: offer.providerName },
        { label: 'Original slot #1 market', value: governedMarket },
        { label: 'Sepolia resolution block', value: blockNumber.toString() },
      ],
      links: [
        { label: 'Open provider inventory', url: currentStudioUrl(endpoint) + '/offers' },
        { label: 'Open verifier identity', url: publicStudioOrigin + '/verifier/identity' },
        { label: 'View original slot #1 offer', url: runUrl },
        { label: 'View resolution block', url: 'https://sepolia.etherscan.io/block/' + blockNumber },
      ],
    };
  } catch (error) { throw safeError(error); }
}
