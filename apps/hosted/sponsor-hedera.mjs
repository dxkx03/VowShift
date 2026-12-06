import { computeAddress, formatUnits, getAddress, verifyMessage } from "ethers";
import { ServiceError } from "../../services/provider/errors.mjs";

const mirror = "https://testnet.mirrornode.hedera.com/api/v1";
const explorer = "https://hashscan.io/testnet";
const evaluator = "0.0.11761653";
const facilitator = "0.0.7162784";
const signer = "0xca85526F730c0777F382c161Cd54A70FCBD65aeD";
const dealId = "0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c";
const network = "hedera:testnet";
const feeConsensusTime = "1796557270.379003104";

// Original UTF-8 field order from the team's published RFQ envelope in DEPLOYMENTS.md.
// This signature attests to an evaluation and its two transaction IDs. It cannot authorize spending.
const receipt = {
  requestId: "team-testnet-rfq-1bc1d378-3a03-49af-96b6-4089b5ce276c",
  dealId,
  evaluationHash: "0x1a3a4d3515e1713dd7ceeb64acccbd34ae95969745e11f62c1689380e7c39e46",
  network,
  payments: [
    { kind: "input", network, counterparty: "0.0.11761654", amount: "300000", transaction: "0.0.7162784@1796557259.739031261", dealId },
    { kind: "evaluation", network, counterparty: "0.0.11761627", amount: "1000000", transaction: "0.0.7162784@1796557259.993809470", dealId },
  ],
};
const signature = "0x35dc7b3f4c80562947852be89deaa693aaccc60b0d913e856d638ee6621f52cb42a7995611f5527d59633a0251947c0466b32a6958b4f65b66bfe24e359910f41b";

function verify(condition, message) {
  if (!condition) throw new ServiceError(502, message);
}

async function readMirror(path, fetchImpl) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchImpl(mirror + path, {
        headers: { accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      if (attempt === 0 && (response.status === 429 || response.status >= 500)) continue;
      verify(response.ok, "Hedera Mirror Node could not supply the recorded RFQ evidence.");
      return await response.json();
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      if (attempt === 1) throw new ServiceError(502, "Hedera Mirror Node is unavailable. Retry the check.");
    }
  }
}

function transactionId(signedId) {
  const [payer, time] = signedId.split("@");
  return payer + "-" + time.replace(".", "-");
}

async function verifyPayment(payment, fetchImpl) {
  const id = transactionId(payment.transaction);
  const data = await readMirror("/transactions/" + id, fetchImpl);
  const matches = data.transactions?.filter(
    t => t.transaction_id === id && t.nonce === 0 && t.scheduled === false && t.name === "CRYPTOTRANSFER" && t.result === "SUCCESS"
  );
  verify(matches?.length === 1, "A successful parent HBAR transfer could not be verified.");
  const tx = matches[0];
  verify(Array.isArray(tx.transfers) && tx.transfers.every(t => Number.isSafeInteger(t.amount)),
    "Mirror Node returned invalid HBAR transfer amounts.");
  const delta = account => tx.transfers.filter(t => t.account === account).reduce((sum, t) => sum + BigInt(t.amount), 0n);
  const evaluation = payment.kind === "evaluation";
  const agentDelta = delta(evaluator);
  const amount = BigInt(payment.amount);
  verify(agentDelta === (evaluation ? amount : -amount) && delta(payment.counterparty) === -agentDelta,
    "The HBAR amount or counterparty differs from the signed RFQ.");
  verify(Number.isSafeInteger(tx.charged_tx_fee) && tx.charged_tx_fee > 0 &&
    id.startsWith(facilitator + "-") && delta(facilitator) === -BigInt(tx.charged_tx_fee),
    "The facilitator fee could not be reconciled.");
  return { transactionId: id, consensusTimestamp: tx.consensus_timestamp, agentDelta, facilitatorFee: tx.charged_tx_fee };
}

// Recreate the terms the buyer accepted. These public price and facilitator fields come
// from the RFQ's x402 requirements. Calling the server scheme never signs a transfer.
async function evaluationTerms() {
  const { ExactHederaScheme } = await import("@x402/hedera/exact/server");
  const scheme = new ExactHederaScheme();
  const price = await scheme.parsePrice({ asset: "0.0.0", amount: "1000000" }, network);
  return scheme.enhancePaymentRequirements(
    { scheme: scheme.scheme, network, ...price, payTo: evaluator, maxTimeoutSeconds: 300 },
    { x402Version: 2, scheme: "exact", network, extra: { feePayer: facilitator } },
    [],
  );
}

/** Read-only replay of the two settled Blocky402 payments. Every external destination is fixed by the recorded RFQ. */
export async function checkHedera(_env = {}, { fetchImpl = (url, init) => globalThis.fetch(url, init) } = {}) {
  const [input, evaluation, account, terms] = await Promise.all([
    ...receipt.payments.map(payment => verifyPayment(payment, fetchImpl)),
    readMirror("/accounts/" + evaluator + "?transactions=false&timestamp=" + feeConsensusTime, fetchImpl),
    evaluationTerms(),
  ]);
  verify(terms.scheme === "exact" && terms.network === network && terms.asset === "0.0.0" &&
    terms.payTo === account.account && BigInt(terms.amount) === evaluation.agentDelta &&
    evaluation.transactionId.startsWith(terms.extra.feePayer + "-"),
    "The x402 requirements do not match the settled Hedera evaluation.");
  verify(evaluation.consensusTimestamp === feeConsensusTime, "The RFQ payment consensus time differs from the recorded receipt.");
  verify(account?.account === evaluator && account.evm_address?.toLowerCase() === signer.toLowerCase() &&
    account.key?._type === "ECDSA_SECP256K1" && /^(02|03)[a-f0-9]{64}$/i.test(account.key.key),
    "The evaluator's Hedera account identity could not be verified.");
  const recovered = verifyMessage(JSON.stringify(receipt), signature);
  verify(recovered === getAddress(account.evm_address) && recovered === computeAddress("0x" + account.key.key),
    "The RFQ signature does not match the evaluator's Hedera account key.");
  const net = evaluation.agentDelta + input.agentDelta;
  function hbar(amount) {
    const [units, decimals] = formatUnits(amount, 8).split(".");
    return units + "." + decimals.padEnd(3, "0") + " HBAR";
  }
  return {
    title: "Both HBAR payments verified",
    summary: "The Hedera x402 SDK rebuilt the accepted payment terms. Mirror Node confirms the buyer’s payment and the agent’s input purchase. The evaluator’s signature links both transfers to the selected Sepolia deal.",
    flow: [
      { label: "Buyer paid", value: hbar(evaluation.agentDelta) },
      { label: "Supplier received", value: hbar(-input.agentDelta) },
      { label: "Agent kept", value: hbar(net) },
    ],
    facts: [
      { label: "Payment scheme", value: "@x402/hedera · exact HBAR" },
      { label: "Network fees paid by", value: "Blocky402 facilitator" },
      { label: "Buyer and supplier", value: "Team-controlled testnet accounts" },
      { label: "Independent customer revenue", value: "0 HBAR" },
    ],
    links: [
      { label: "Buyer payment", url: explorer + "/transaction/" + evaluation.transactionId },
      { label: "Supplier payment", url: explorer + "/transaction/" + input.transactionId },
      { label: "Selected Sepolia deal", url: "/deal/" + dealId + "#ledger" },
    ],
    evidence: {
      tool: "@x402/hedera · Blocky402", verifiedWith: "Hedera testnet Mirror Node", evaluator,
      receipt, signature, signer: recovered, facilitator, reconstructedPaymentRequirements: terms,
      evaluatorFeesTinybars: "0", facilitatorFeesTinybars: String(BigInt(input.facilitatorFee) + BigInt(evaluation.facilitatorFee)),
      teamCashChangeTinybars: net.toString(), externalRevenueTinybars: "0", netExternalEarningsTinybars: input.agentDelta.toString(),
    },
  };
}
