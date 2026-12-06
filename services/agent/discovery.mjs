import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { getAddress, ZeroAddress } from "ethers";

export const recordKeys = {
  role: "org.capacityrights.role",
  endpoint: "url",
  capabilities: "description",
  payment: "org.capacityrights.payment",
  hederaAccount: "org.capacityrights.hedera",
};

export function ensClient(rpcUrl) {
  if (!rpcUrl) throw new Error("ENS Sepolia RPC URL required");
  return createPublicClient({ chain: sepolia, transport: http(rpcUrl), cacheTime: 0 });
}

export async function resolveAgent(client, inputName, role) {
  const name = normalize(inputName);
  if ((await client.getChainId()) !== sepolia.id) throw new Error("ENS discovery requires Ethereum Sepolia");
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
  const params = { name, blockNumber };
  const [address, entries] = await Promise.all([
    client.getEnsAddress(params),
    Promise.all(
      Object.entries(recordKeys).map(async ([key, textKey]) => [
        key,
        await client.getEnsText({ ...params, key: textKey }),
      ]),
    ),
  ]);
  const records = Object.fromEntries(entries);
  if (!address || address === ZeroAddress || records.role !== role || !records.endpoint)
    throw new Error(`Incomplete ${role} identity for ${name}`);
  const endpoint = new URL(records.endpoint);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password)
    throw new Error("Agent endpoint must use HTTPS");
  return {
    name,
    address: getAddress(address),
    records,
    chainId: sepolia.id,
    blockNumber: blockNumber.toString(),
  };
}

// Only call with operator-configured ENS names. Each request performs new resolution.
export async function discoverOffers({ client, providerName, verifierName, fetchImpl = fetch }) {
  const [provider, verifier] = await Promise.all([
    resolveAgent(client, providerName, "provider"),
    resolveAgent(client, verifierName, "verifier"),
  ]);
  const catalog = new URL(provider.records.endpoint.replace(/\/$/, "") + "/offers");
  const response = await fetchImpl(catalog, { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Provider catalog returned HTTP ${response.status}`);
  const { candidates } = await response.json();
  if (!Array.isArray(candidates) || candidates.length > 64) throw new Error("Invalid provider catalog");
  const bound = candidates.filter((candidate) => {
    try {
      const offer = candidate.offer;
      return (
        getAddress(offer.provider) === provider.address &&
        getAddress(offer.verifier) === verifier.address &&
        normalize(offer.providerName) === provider.name &&
        offer.providerEndpoint === provider.records.endpoint
      );
    } catch {
      return false;
    }
  });
  return { identities: { provider, verifier }, candidates: bound };
}
