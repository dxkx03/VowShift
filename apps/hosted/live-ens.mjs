import { ensClient, resolveAgent } from '../../services/agent/discovery.mjs';

export async function resolveBookingIdentities(identities, env) {
  const client = ensClient(env.ENS_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com');
  const [provider,verifier] = await Promise.all(['provider','verifier'].map(role =>
    resolveAgent(client,identities[role].name,role)));
  return {provider,verifier};
}
