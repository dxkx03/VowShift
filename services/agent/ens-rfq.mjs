import { currentStudioUrl } from "../../packages/shared/config.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAddress } from "ethers";
import { createAgentApp } from "./server.mjs";

export async function sharedFutureRfq(base, runId, endpoints) {
  if (!/^[0-9]+-[0-9a-f]+$/.test(runId ?? ""))
    throw new Error("Set VOWSHIFT_RUN_ID to the hosted Sepolia run for a buyer comparison");
  const run = JSON.parse(await readFile(join(base, "runs", runId, "run.json"), "utf8"));
  if (String(run.chainId) !== "11155111") throw new Error("Expected a hosted Ethereum Sepolia market");
  const offers = run.offers.map((c) => c.offer).filter((o) => Number(o.slotStart) > Date.now() / 1000);
  const canonical = offers
    .filter((o) => currentStudioUrl(o.providerEndpoint) === currentStudioUrl(endpoints[0]))
    .sort((a, b) => Number(b.slotStart) - Number(a.slotStart));
  const first = canonical.find((o) =>
    offers.some(
      (other) =>
        currentStudioUrl(other.providerEndpoint) === currentStudioUrl(endpoints[1]) &&
        String(other.slotStart) === String(o.slotStart) &&
        String(other.slotEnd) === String(o.slotEnd) &&
        other.machineClass === o.machineClass &&
        other.region === o.region &&
        getAddress(other.paymentToken) === getAddress(o.paymentToken),
    ),
  );
  if (!first)
    throw new Error("Expected funded canonical and alternate offers covering the same future capacity window");
  return {
    marketAddress: getAddress(run.contracts.market),
    chainId: String(run.chainId),
    runId,
    constraints: {
      machineClass: first.machineClass,
      region: first.region,
      paymentToken: first.paymentToken,
      maxPrice: "15000000",
      earliestStart: first.slotStart,
      latestEnd: first.slotEnd,
    },
  };
}

export async function evaluateDiscoveredRfq(scenario, rpc, parent, expected) {
  const { app, close } = await createAgentApp({
    paymentMode: "free",
    backend: "deterministic",
    evmRpc: rpc,
    ensRpc: rpc,
    marketAddress: scenario.marketAddress,
    chainId: scenario.chainId,
    providerName: "provider." + parent,
    verifierName: "verifier." + parent,
  });
  let server;
  try {
    server = await new Promise((resolve, reject) => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
      listener.on("error", reject);
    });
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/rfq/evaluate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ constraints: scenario.constraints }),
      signal: AbortSignal.timeout(40000),
    });
    if (!response.ok) throw new Error("The RFQ service could not verify current offers");
    const decision = await response.json(),
      selected = decision.selected;
    if (
      !selected ||
      currentStudioUrl(selected.offer.providerEndpoint) !== currentStudioUrl(expected) ||
      decision.identities?.provider?.records?.endpoint !== expected
    )
      throw new Error("No eligible signed and bonded offer for the resolved endpoint");
    return {
      ...scenario,
      mode: decision.paymentMode,
      decisionMode: decision.decisionMode,
      providerName: decision.identities.provider.name,
      resolverBlock: decision.identities.provider.blockNumber,
      selected: {
        slotId: selected.slotId,
        dealId: selected.dealId,
        termsHash: selected.termsHash,
        price: selected.price,
        bond: selected.bond,
        offer: selected.offer,
        signature: selected.signature,
      },
      rationale: decision.rationale,
    };
  } finally {
    if (server) await new Promise((done) => server.close(done));
    close();
  }
}
