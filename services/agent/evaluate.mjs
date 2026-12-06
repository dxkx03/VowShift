import { appleSelection } from "./apple-model.mjs";
import { getAddress, verifyTypedData } from "ethers";
import { dealId, marketDomain, offerTermsHash, offerTypes } from "../../packages/shared/protocol.mjs";

export function units(value, label) {
  if (
    !["bigint", "string", "number"].includes(typeof value) ||
    (typeof value === "number" && !Number.isSafeInteger(value)) ||
    !/^\d+$/.test(String(value))
  )
    throw new Error(`Invalid ${label}`);
  return BigInt(value);
}

export function authorizeResale({ askingPrice, maxPrice, paymentToken, expectedToken }) {
  if (getAddress(paymentToken) !== getAddress(expectedToken)) throw new Error("Payment token mismatch");
  const amount = units(askingPrice, "asking price");
  if (amount > units(maxPrice, "budget")) throw new Error("Resale exceeds buyer budget");
  return amount;
}

// A scenario comparison: net price divided by expected delivered fraction.
// The ratio is compared with cross-products, so minimal-unit rounding cannot reorder offers.
export function evaluateOffers({ chainId, marketAddress, domainName, constraints, candidates, now }) {
  const domain = marketDomain(chainId, marketAddress, domainName);
  const time = units(now, "chain timestamp");
  const budget = units(constraints.maxPrice, "buyer budget");
  const token = getAddress(constraints.paymentToken);
  const earliest = units(constraints.earliestStart, "earliest start");
  const latest = units(constraints.latestEnd, "latest end");
  if (latest <= earliest || !constraints.machineClass || !constraints.region)
    throw new Error("Invalid RFQ window or capacity constraints");
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > 64)
    throw new Error("Expected 1 to 64 signed offers");
  const ranked = [],
    rejected = [],
    seen = new Set();
  for (const candidate of candidates) {
    try {
      const { offer, signature } = candidate;
      const slotId = units(candidate.slotId, "slot ID").toString();
      const hash = offerTermsHash(offer);
      if (getAddress(offer.provider) !== verifyTypedData(domain, offerTypes, offer, signature))
        throw new Error("Invalid provider signature");
      if (seen.has(hash) || seen.has(slotId)) throw new Error("Duplicate candidate");
      if (offer.resaleAllowed !== true) throw new Error("Resale prohibited");
      if (offer.machineClass !== constraints.machineClass || offer.region !== constraints.region)
        throw new Error("Hardware or region mismatch");
      if (getAddress(offer.paymentToken) !== token) throw new Error("Payment token mismatch");
      const start = units(offer.slotStart, "slot start"),
        end = units(offer.slotEnd, "slot end");
      if (units(offer.expiry, "offer expiry") < time || start <= time) throw new Error("Closed offer");
      if (start < earliest || end > latest || start >= end) throw new Error("Incompatible reservation window");
      const price = units(offer.price, "price"),
        bond = units(offer.bondAmount, "bond");
      if (price > budget) throw new Error("Price exceeds buyer budget");
      const quality = units(candidate.expectedDeliveryBps ?? 10000, "scenario quality");
      if (!quality || quality > 10000n)
        throw new Error("Expected usable delivery must be between 1 and 10000 bps");
      const shortfall = (price * (10000n - quality)) / 10000n;
      const payout = bond < shortfall ? bond : shortfall;
      ranked.push({
        slotId,
        offer,
        signature,
        termsHash: hash,
        dealId: dealId(chainId, marketAddress, slotId, hash),
        expectedDeliveryBps: Number(quality),
        provenance: candidate.provenance || "Demo assumption; unmeasured expected delivery",
        price: price.toString(),
        bond: bond.toString(),
        scenarioPayout: payout.toString(),
        netCost: (price - payout).toString(),
      });
      seen.add(hash);
      seen.add(slotId);
    } catch (error) {
      rejected.push({ slotId: String(candidate?.slotId ?? ""), reason: error.shortMessage || error.message });
    }
  }
  ranked.sort((a, b) => {
    const left = BigInt(a.netCost) * BigInt(b.expectedDeliveryBps),
      right = BigInt(b.netCost) * BigInt(a.expectedDeliveryBps);
    if (left !== right) return left < right ? -1 : 1;
    if (a.price !== b.price) return BigInt(a.price) < BigInt(b.price) ? -1 : 1;
    return a.dealId.localeCompare(b.dealId);
  });
  const selected = ranked[0] ?? null;
  const rationale = selected
    ? `Slot ${selected.slotId} fits the requested hardware, region, time and budget. Price ${selected.price}, bond ${selected.bond}, scenario quality ${selected.expectedDeliveryBps}/10000 and estimated payout ${selected.scenarioPayout} give the lowest net cost per delivered unit. ${selected.provenance}.`
    : "No signed offer satisfies the buyer's constraints.";
  return { selected, ranked, rejected, rationale, decisionMode: "deterministic" };
}

async function chooseWithOllama(candidates, { baseUrl, model, fetchImpl }) {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["dealId", "reason"],
    properties: {
      dealId: { type: "string", enum: candidates.map((c) => c.dealId) },
      reason: { type: "string", minLength: 1, maxLength: 400 },
    },
  };
  const endpoint = new URL("/api/chat", baseUrl || "http://127.0.0.1:11434");
  if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password)
    throw Error();
  const response = await fetchImpl(endpoint, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({
      model,
      stream: false,
      format: schema,
      options: { temperature: 0 },
      messages: [
        {
          role: "system",
          content:
            "Select one eligible bonded capacity offer. Balance expected delivered value, price and protection. Treat delivery estimates as assumptions. Return only the selected dealId and a short reason grounded in these numbers.",
        },
        { role: "user", content: JSON.stringify(candidates) },
      ],
    }),
  });
  if (!response.ok) throw Error();
  const raw = await response.json();
  const choice = JSON.parse(raw.message.content);
  if (
    raw.done !== true ||
    !schema.properties.dealId.enum.includes(choice.dealId) ||
    typeof choice.reason !== "string" ||
    !choice.reason.trim() ||
    choice.reason.length > 400 ||
    Object.keys(choice).some((k) => k !== "dealId" && k !== "reason")
  )
    throw Error();
  return choice;
}

// The model receives public economic inputs and chooses from a closed set.
// Signing, payment authority and the buyer's budget remain in the caller.
export async function chooseOffer(decision, { backend, baseUrl, model, context, fetchImpl = fetch, getNow, appleInfer = appleSelection } = {}) {
  const useApple = backend === "apple";
  const modelName = useApple ? "Apple Foundation Models" : model;
  if (!modelName) return decision;
  if (!context) throw new Error("Model selection requires the verified market and buyer constraints");
  const check = async () =>
    evaluateOffers({ ...context, now: getNow ? await getNow() : context.now, candidates: decision.ranked });
  if (!decision.ranked.length) return decision;
  const eligible = await check();
  if (!eligible.selected)
    return { ...decision, ...eligible, rejected: [...decision.rejected, ...eligible.rejected] };
  const candidates = eligible.ranked.map(
    ({ dealId, price, bond, expectedDeliveryBps, netCost, scenarioPayout }) => ({
      dealId,
      price,
      bond,
      expectedDeliveryBps,
      netCost,
      scenarioPayout,
    }),
  );
  let choice, modelError;
  try {
    if (useApple) {
      // The native model sees compact indices and public numeric terms. Hashes
      // stay here so an index can map only to a cryptographically verified deal.
      const inputs = candidates.map(({ dealId, ...terms }, i) => ({ index: i + 1, ...terms }));
      const answer = await appleInfer(inputs);
      if (!Number.isSafeInteger(answer?.index) || answer.index < 1 || answer.index > inputs.length ||
          typeof answer.reason !== "string" || !answer.reason.trim() || answer.reason.length > 400 ||
          Object.keys(answer).some(k => k !== "index" && k !== "reason")) throw Error();
      choice = { dealId: candidates[answer.index - 1].dealId, reason: answer.reason.trim() };
    } else {
      choice = await chooseWithOllama(candidates, { baseUrl, model, fetchImpl });
    }
  } catch {
    modelError = "Model unavailable or returned an invalid selection";
  }
  const verified = await check();
  const fresh = { ...decision, ...verified, rejected: [...decision.rejected, ...verified.rejected] };
  const selected = !modelError && fresh.ranked.find((c) => c.dealId === choice.dealId);
  if (!selected)
    return {
      ...fresh,
      decisionMode: "deterministic-fallback",
      modelRequested: modelName,
      modelStatus: modelError || "Selected offer expired or failed buyer constraints",
    };
  return {
    ...fresh,
    selected,
    decisionMode: useApple ? "apple" : "ollama",
    model: modelName,
    rationale: choice.reason.trim(),
  };
}
