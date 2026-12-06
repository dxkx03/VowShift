import assert from "node:assert/strict";
import test from "node:test";
import { verifyMessage } from "ethers";
import { checkHedera } from "../apps/hosted/sponsor-hedera.mjs";

const agent = "0.0.11761653";
const facilitator = "0.0.7162784";
const invoiceId = facilitator + "-1796557259-993809470";
const inputId = facilitator + "-1796557259-739031261";
const timestamp = "1796557270.379003104";
const base = "https://testnet.mirrornode.hedera.com/api/v1";

function fixture() {
  const account = {
    account: agent, evm_address: "0xca85526f730c0777f382c161cd54a70fcbd65aed",
    key: { _type: "ECDSA_SECP256K1", key: "02211ba632c93e20f6ae8acb3041d6a98ee1fe715a0f98d1fea9e9afe33c701b8e" },
  };
  const transfer = (id, counterparty, amount, consensus_timestamp) => ({
    transaction_id: id, nonce: 0, scheduled: false, name: "CRYPTOTRANSFER",
    result: "SUCCESS", charged_tx_fee: 406668, consensus_timestamp, transfers: [
      { account: agent, amount }, { account: counterparty, amount: -amount },
      { account: facilitator, amount: -406668 }, { account: "0.0.802", amount: 406668 },
    ],
  });
  const invoice = transfer(invoiceId, "0.0.11761627", 1000000, timestamp);
  const input = transfer(inputId, "0.0.11761654", -300000, "1796557268.819517104");
  const items = new Map([
    [base + "/accounts/" + agent + "?transactions=false&timestamp=" + timestamp, account],
    [base + "/transactions/" + invoiceId, { transactions: [invoice] }],
    [base + "/transactions/" + inputId, { transactions: [input] }],
  ]);
  const requests = [];
  async function fetchImpl(url, init) {
    assert.ok(items.has(url), "allowlisted fixed Mirror Node endpoint");
    assert.equal(init.redirect, "manual");
    requests.push(url);
    return Response.json(items.get(url));
  }
  return { account, invoice, input, requests, fetchImpl };
}

test("Hedera check ties native balance changes to the signed Sepolia deal", async () => {
  const f = fixture();
  const r = await checkHedera({}, f);
  assert.equal(f.requests.length, 3);
  assert.deepEqual(r.flow.map(x => x.value), ["0.010 HBAR", "0.003 HBAR", "0.007 HBAR"]);
  assert.ok(r.facts.some(x => x.label === "Independent customer revenue" && x.value === "0 HBAR"));
  assert.deepEqual(r.evidence.reconstructedPaymentRequirements, {
    scheme: "exact", network: "hedera:testnet", asset: "0.0.0", amount: "1000000",
    payTo: agent, maxTimeoutSeconds: 300, extra: { feePayer: facilitator },
  });
  assert.equal(r.evidence.facilitatorFeesTinybars, "813336");
  assert.equal(r.evidence.netExternalEarningsTinybars, "-300000");
  assert.equal(verifyMessage(JSON.stringify(r.evidence.receipt), r.evidence.signature), r.evidence.signer);
  assert.equal(r.evidence.receipt.dealId, "0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c");
  assert.ok(r.links.some(x => x.url.endsWith(invoiceId)));
  assert.ok(r.links.some(x => x.url.endsWith(inputId)));
});

test("Hedera check rejects a failed or substituted transfer, fee or signer", async () => {
  const edits = [
    f => { f.invoice.result = "INSUFFICIENT_ACCOUNT_BALANCE"; },
    f => { f.invoice.transaction_id = inputId; },
    f => { f.input.nonce = 1; },
    f => { f.input.transfers[0].amount = -1; },
    f => { f.invoice.transfers[1].account = "0.0.123"; },
    f => { f.invoice.transfers[2].amount = 0; },
    f => { f.invoice.consensus_timestamp = "1796557270.000000000"; },
    f => { f.account.key.key = "02" + "11".repeat(32); },
    f => { f.account.evm_address = "0x" + "aa".repeat(20); },
  ];
  for (const edit of edits) {
    const f = fixture();
    edit(f);
    await assert.rejects(checkHedera({}, f));
  }
});

test("a missing Mirror Node record fails and a temporary error has at most one retry", async () => {
  for (const [status, expectedCalls] of [[404, 1], [503, 2]]) {
    let calls = 0;
    const f = fixture();
    const fetchImpl = (url, init) => {
      if (!url.endsWith(inputId)) return f.fetchImpl(url, init);
      calls++;
      return new Response(null, { status });
    };
    await assert.rejects(checkHedera({}, { fetchImpl }), { status: 502 });
    assert.equal(calls, expectedCalls);
  }
});
