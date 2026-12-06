const address = /^0x[0-9a-f]{40}$/i;
const bytes32 = /^0x[0-9a-f]{64}$/i;
export const originalStudioProviderName = "provider.capacity-rights-4a1a.eth";

export function currentStudioDeployment(env) {
  if (env.STUDIO_VOWSHIFT_CONFIG) return { version: 2, deployment: "vowshift" };
  return { version: env.STUDIO_GOVERNED_CONFIG ? 2 : 1 };
}

// A saved reservation always uses the relayer, signer and market that issued it.
export function studioDeploymentEnv(env, { version, deployment }) {
  if (deployment === "vowshift") {
    return { ...env,
      STUDIO_CHAIN_CONFIG: env.STUDIO_VOWSHIFT_CONFIG,
      STUDIO_RELAYER_KEY: env.STUDIO_VOWSHIFT_RELAYER_KEY,
      STUDIO_FUNDING_KEY: env.STUDIO_VOWSHIFT_FUNDING_KEY,
      ENS_PROVIDER_NAME: env.ENS_PROVIDER_NAME || "provider.vowshift.eth",
    };
  }
  if (version !== 2) return env;
  return { ...env, STUDIO_CHAIN_CONFIG: env.STUDIO_GOVERNED_CONFIG, STUDIO_RELAYER_KEY: env.STUDIO_GOVERNED_RELAYER_KEY };
}

// The public manifest advertises the provider. A reservation later pins its ENS lookup.
export function studioNetwork(env) {
  try {
    const deployment = currentStudioDeployment(env);
    const governed = deployment.version === 2;
    const bindings = studioDeploymentEnv(env, deployment);
    const { market, token, provider, marketCodeHash, tokenCodeHash, fromBlock, version, treasury } = JSON.parse(bindings.STUDIO_CHAIN_CONFIG);
    const sponsorReady = !governed || (version === 2 && address.test(treasury) && bytes32.test(bindings.STUDIO_FUNDING_KEY)
      && env.STUDIO_HEDERA_BUYER_KEY && /^0\.0\.[1-9][0-9]*$/.test(env.STUDIO_HEDERA_BUYER));
    if (sponsorReady && env.BUCKET && [bindings.STUDIO_RELAYER_KEY, env.STUDIO_VERIFIER_KEY, marketCodeHash, tokenCodeHash].every(v => bytes32.test(v)) &&
        address.test(market) && address.test(token) && Number.isSafeInteger(fromBlock) && fromBlock > 0) {
      return { available: true, chainId: 11155111, market, token, fromBlock,
        ...(address.test(provider) && { providerIdentity: { name: bindings.ENS_PROVIDER_NAME || originalStudioProviderName, address: provider } }),
        ...(governed ? { version, treasury, quoteFeeTinybar: "1000000" } : {}) };
    }
  } catch { /* A fresh checkout can use the fast studio without a deployment. */ }
  return { available: false, chainId: 11155111 };
}
