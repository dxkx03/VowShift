import { currentStudioUrl } from "../../packages/shared/config.mjs";
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { getAddress, ZeroAddress } from "ethers";

export const recordKeys = {
  role: "org.vowshift.role",
  endpoint: "url",
  capabilities: "description",
  payment: "org.vowshift.payment",
  hederaAccount: "org.vowshift.hedera",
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
  const readRecords = async (legacy = false) => Object.fromEntries(await Promise.all(
    Object.entries(recordKeys).map(async ([field, key]) => [
      field,
      await client.getEnsText({ ...params, key: legacy ? key.replace("org.vowshift.", "org.capacityrights.") : key }),
    ]),
  ));
  const [address, current] = await Promise.all([client.getEnsAddress(params), readRecords()]);
  // Select one record namespace as a set so a deliberately cleared field stays empty.
  const records = current.role ? current : await readRecords(true);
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
  const catalog = new URL(currentStudioUrl(provider.records.endpoint).replace(/\/$/, "") + "/offers");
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
        currentStudioUrl(offer.providerEndpoint) === currentStudioUrl(provider.records.endpoint)
      );
    } catch {
      return false;
    }
  });
  return { identities: { provider, verifier }, candidates: bound };
}
