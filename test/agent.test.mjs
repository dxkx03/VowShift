import test from "node:test";
import assert from "node:assert/strict";
import { Wallet, id } from "ethers";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { originalStudioOrigin, publicStudioOrigin } from "../packages/shared/config.mjs";
import { marketDomain, offerTermsHash, offerTypes } from "../packages/shared/protocol.mjs";
import { evaluateOffers, authorizeResale } from "../services/agent/evaluate.mjs";
import { discoverOffers, recordKeys, resolveAgent } from "../services/agent/discovery.mjs";
import { reconcile, fetchLedger } from "../services/agent/ledger.mjs";
import { orderService } from "../services/agent/orders.mjs";
import { applyPaidInput } from "../services/agent/server.mjs";

const provider = Wallet.createRandom(),
  verifier = Wallet.createRandom(),
  token = Wallet.createRandom().address;
const marketAddress = Wallet.createRandom().address,
  chainId = 1337,
  domain = marketDomain(chainId, marketAddress);
const base = {
  provider: provider.address,
  providerName: "provider.example.eth",
  verifier: verifier.address,
  region: "test region",
  machineClass: "test CPU",
  providerEndpoint: "https://provider.invalid",
  benchmarkSpecHash: id("test"),
  slotStart: 1100,
  slotEnd: 1200,
  price: 1200,
  bondAmount: 800,
  throughputThreshold: 100,
  availabilityThreshold: 9800,
  paymentToken: token,
  resaleAllowed: true,
  expiry: 1080,
  offerNonce: 1,
  reportDeadline: 1350,
};
const constraints = {
  region: base.region,
  machineClass: base.machineClass,
  paymentToken: token,
  earliestStart: 1000,
  latestEnd: 1300,
  maxPrice: 1300,
};
async function sign(slotId, changes = {}) {
  const offer = { ...base, offerNonce: slotId, ...changes };
  return { offer, signature: await provider.signTypedData(domain, offerTypes, offer), slotId };
}
test("RFQ ranks authentic offers by capped compensation and expected delivery and enforces both budgets", async () => {
  const a = { ...(await sign(1)), expectedDeliveryBps: 5000 },
    b = { ...(await sign(2, { price: 1050, bondAmount: 1 })), expectedDeliveryBps: 5000 };
  const c = await sign(3, { price: 1400 }),
    d = { ...(await sign(4)), offer: { ...base, price: 1 } },
    e = await sign(5, { region: "elsewhere" });
  const result = evaluateOffers({
    chainId,
    marketAddress,
    now: 1000,
    constraints,
    candidates: [b, c, a, d, e],
  });
  assert.equal(result.selected.slotId, "1");
  assert.equal(result.selected.scenarioPayout, "600");
  assert.equal(result.rejected.length, 3);
  assert.match(result.rationale, /unmeasured/);
  assert.equal(
    evaluateOffers({ chainId: 1, marketAddress, now: 1000, constraints, candidates: [a] }).selected,
    null,
  );
  assert.equal(
    evaluateOffers({ chainId, marketAddress, now: 1100, constraints, candidates: [a] }).selected,
    null,
  );
  assert.equal(
    authorizeResale({ askingPrice: 90, maxPrice: 100, paymentToken: token, expectedToken: token }),
    90n,
  );
  assert.throws(
    () => authorizeResale({ askingPrice: 101, maxPrice: 100, paymentToken: token, expectedToken: token }),
    /budget/,
  );
  assert.throws(
    () =>
      authorizeResale({ askingPrice: 1, maxPrice: 2, paymentToken: provider.address, expectedToken: token }),
    /token/,
  );
});
test("ENS discovery fetches changed records and protects the signed booking's terms", async () => {
  const providerName = base.providerName,
    verifierName = "verifier.example.eth";
  let endpoint = base.providerEndpoint,
    block = 100n;
  const mock = {
    getChainId: async () => 11155111,
    getBlockNumber: async () => block,
    getEnsAddress: async ({ name }) => (name === providerName ? provider.address : verifier.address),
    getEnsText: async ({ name, key }) =>
      key === recordKeys.role
        ? name === providerName
          ? "provider"
          : "verifier"
        : key === recordKeys.endpoint
          ? name === providerName
            ? endpoint
            : "https://verifier.invalid"
          : null,
  };
  const signed = await sign(1),
    fetched = [];
  let candidates = [null, { offer: { provider: "malformed" } }, signed];
  const fetchImpl = async (url) => {
    fetched.push(String(url));
    return Response.json({ candidates });
  };
  assert.equal(
    (await discoverOffers({ client: mock, providerName, verifierName, fetchImpl })).candidates.length,
    1,
  );
  endpoint = "https://other.invalid";
  block++;
  const updated = await discoverOffers({ client: mock, providerName, verifierName, fetchImpl });
  assert.deepEqual(fetched, ["https://provider.invalid/offers", "https://other.invalid/offers"]);
  assert.equal(updated.candidates.length, 0);
  assert.equal(signed.offer.providerEndpoint, base.providerEndpoint);

  const legacy = await sign(2, { providerEndpoint: originalStudioOrigin + "/provider" });
  candidates = [legacy, await sign(3, { providerEndpoint: originalStudioOrigin + "/provider-v2" })];
  for (const origin of [originalStudioOrigin, publicStudioOrigin]) {
    endpoint = origin + "/provider";
    const result = await discoverOffers({ client: mock, providerName, verifierName, fetchImpl });
    assert.equal(fetched.at(-1), publicStudioOrigin + "/provider/offers");
    assert.equal(result.identities.provider.records.endpoint, endpoint);
    assert.deepEqual(result.candidates, [legacy]);
  }
});
test("ENS reads originally published role keys and prefers a complete Vowshift namespace", async () => {
  const text = { "org.capacityrights.role": "provider", "org.capacityrights.hedera": "0.0.123", url: "https://provider.invalid" };
  const client = {
    getChainId: async () => 11155111, getBlockNumber: async () => 100n,
    getEnsAddress: async () => provider.address, getEnsText: async ({key}) => text[key] ?? null,
  };
  const lookup = () => resolveAgent(client, "provider.example.eth", "provider");
  assert.equal((await lookup()).records.hederaAccount, "0.0.123");
  text["org.vowshift.role"] = "provider";
  assert.equal((await lookup()).records.hederaAccount, null);
});

test("paid input impacts ranking and requires identified source and coverage", async () => {
  const a = await sign(1),
    b = await sign(2, { price: 1000, bondAmount: 1 });
  const catalog = { chainId, marketAddress, now: 1000, candidates: [a, b] };
  const input = {
    transaction: "local-test-only",
    data: {
      source: "test supplier",
      expectedDeliveryBpsByTermsHash: {
        [offerTermsHash(a.offer)]: 10000,
        [offerTermsHash(b.offer)]: 2000,
      },
    },
  };
  assert.equal(applyPaidInput(catalog, constraints, input).selected.slotId, "1");
  delete input.data.expectedDeliveryBpsByTermsHash[offerTermsHash(a.offer)];
  assert.throws(() => applyPaidInput(catalog, constraints, input), /Missing/);
});
test("order retries reuse one payment authorization, bind the order and enforce a cumulative input budget", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vowshift-rfq-"));
  let created = 0,
    bought = 0,
    collected = 0,
    evaluated = 0,
    fault = true;
  const config = {
    account: "0.0.100",
    supplier: "0.0.200",
    maxInput: "4",
    budget: "4",
    price: "10",
    network: "hedera:testnet",
  };
  const fixture = {
    filename: join(dir, "journal.sqlite"),
    config,
    payments: {
      identify: (p) => p.payload.transaction,
      verify: async () => ({ payer: "0.0.300", requirements: { amount: "10" } }),
      authorizeInput: async () => ({ testAuthorization: ++created }),
      buyInput: async (auth) => {
        assert.equal(auth.testAuthorization, 1);
        if (fault) {
          fault = false;
          throw Error("lost response");
        }
        bought++;
        return { amount: "3", transaction: "input fixture" };
      },
      collect: async () => {
        collected++;
        return { transaction: "sale fixture" };
      },
    },
    loadCandidates: async () => ({ candidates: [{}] }),
    evaluate: async () => {
      evaluated++;
      return { selected: { dealId: "fixture" } };
    },
    signReceipt: async () => ({ signature: "fixture" }),
  };
  let orders = orderService(fixture);
  try {
    const request = {
      requestId: "idempotent-fixture-1",
      constraints: { maxPrice: "1400" },
      payload: { payload: { transaction: "fixture-one" } },
    };
    await assert.rejects(orders.fulfill(request), /lost response/);
    orders.close();
    orders = orderService(fixture);
    const result = await orders.fulfill(request);
    assert.equal(result.receipt.payments[0].amount, "3");
    assert.deepEqual(await orders.fulfill(request), result);
    await assert.rejects(orders.fulfill({ ...request, constraints: {} }), /bound/);
    await assert.rejects(
      orders.fulfill({
        ...request,
        requestId: "idempotent-fixture-2",
        payload: { payload: { transaction: "fixture-two" } },
      }),
      /budget/,
    );
    assert.deepEqual([created, bought, collected, evaluated], [1, 1, 1, 1]);
  } finally {
    orders.close();
    await rm(dir, { force: true, recursive: true });
  }
});
test("ledger matches actual mirror amounts, debits only fees paid by agent and excludes team and unrelated transfers", async () => {
  const agent = "0.0.10",
    buyer = "0.0.20",
    supplier = "0.0.30",
    team = "0.0.40";
  function tx(seq, payer, amounts, fee = 2) {
    return {
      transaction_id: payer + "-" + seq + "-000000000",
      consensus_timestamp: seq + ".000000001",
      result: "SUCCESS",
      nonce: 0,
      name: "CRYPTOTRANSFER",
      charged_tx_fee: fee,
      transfers: amounts.map(([account, amount]) => ({ account, amount })),
    };
  }
  const txs = [
    tx(5, buyer, [
      [buyer, -12],
      [agent, 10],
    ]),
    tx(6, agent, [
      [agent, -5],
      [supplier, 3],
    ]),
    tx(7, team, [
      [team, -52],
      [agent, 50],
    ]),
    tx(8, team, [
      [team, -12],
      [agent, 10],
    ]),
  ];
  const receipt = (index, kind, counterparty, amount) => ({
    transaction: txs[index].transaction_id,
    kind,
    counterparty,
    amount,
    network: "hedera:testnet",
  });
  const args = {
    network: "testnet",
    agent,
    independentAccounts: [buyer, supplier],
    openingBalance: "100",
    from: "4",
    through: "9",
    transactions: [...txs, txs[1]],
    receipts: [
      receipt(0, "evaluation", buyer, "10"),
      receipt(1, "input", supplier, "3"),
      receipt(2, "evaluation", team, "50"),
      receipt(3, "evaluation", buyer, "1000"),
    ],
  };
  const ledger = reconcile(args);
  assert.equal(ledger.externalRevenue, "10");
  assert.equal(ledger.inputCost, "3");
  assert.equal(ledger.agentFees, "2");
  assert.equal(ledger.net, "5");
  assert.equal(ledger.otherBalanceChanges, "60");
  assert.equal(ledger.closingBalance, "165");
  assert.equal(ledger.unmatchedReceiptIds.length, 1);
  assert.equal(ledger.rows.length, 4);
  assert.throws(() => reconcile({ ...args, receipts: [args.receipts[0], args.receipts[0]] }), /Duplicate/);
  const fetchImpl = async (url) =>
    url.pathname.endsWith("/balances")
      ? Response.json({ timestamp: "2", balances: [{ account: agent, balance: 99 }] })
      : Response.json({ transactions: [tx(3, team, [[agent, 1]]), ...txs], links: { next: null } });
  const actual = await fetchLedger({ ...args, fetchImpl });
  assert.equal(actual.openingBalance, "100");
  assert.equal(actual.closingBalance, "165");
});

test("official x402 Hedera SDK prepares a 402 quote and a bounded native input transfer offline", async (t) => {
  const { hederaPayments, authorizedTransferId } = await import("../services/agent/payments.mjs");
  const { PrivateKey, inspectHederaTransaction } = await import("@x402/hedera");
  const { encodePaymentRequiredHeader } = await import("@x402/core/http");
  const account = "0.0.1001",
    supplier = "0.0.1002",
    feePayer = "0.0.1003",
    network = "hedera:testnet";
  const options = { x402Version: 2, scheme: "exact", network, extra: { feePayer } };
  const caps = { kinds: [options], extensions: [], signers: { "hedera:*": [feePayer] } };
  let inputPrice = "2";
  t.mock.method(globalThis, "fetch", async (url) => {
    if (String(url).endsWith("/supported")) return Response.json(caps);
    assert.equal(String(url), "https://supplier.invalid/test");
    const quote = {
      x402Version: 2,
      resource: { url: String(url) },
      accepts: [
        {
          scheme: "exact",
          network,
          payTo: supplier,
          asset: "0.0.0",
          amount: inputPrice,
          maxTimeoutSeconds: 60,
          extra: { feePayer },
        },
      ],
    };
    return new Response(null, {
      status: 402,
      headers: { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(quote) },
    });
  });
  const payments = await hederaPayments({
    network,
    account,
    supplier,
    maxInput: "3",
    price: "10",
    facilitator: "https://facilitator.invalid",
    supplierUrl: "https://supplier.invalid/test",
    publicUrl: "https://service.invalid/rfq/evaluate",
    key: PrivateKey.generateECDSA().toStringRaw(),
  });
  const quote = await payments.quoted();
  assert.equal(quote.accepts[0].amount, "10");
  const signed = await payments.authorizeInput(),
    tx = inspectHederaTransaction(signed.payload.payload.transaction);
  assert.equal(signed.amount, "2");
  assert.equal(authorizedTransferId(signed.payload, account, supplier, "3"), signed.transaction);
  assert.throws(() => authorizedTransferId(signed.payload, account, feePayer, "3"), /unexpected transfers/);
  assert.ok(tx.hbarTransfers.some((t) => t.accountId === supplier && t.amount === "2"));
  assert.ok(tx.hbarTransfers.some((t) => t.accountId === account && t.amount === "-2"));
  assert.equal(tx.transactionIdAccountId, feePayer);
  inputPrice = "4";
  await assert.rejects(payments.authorizeInput());
});

test("Ollama selection is bounded to revalidated signed offers and records a deterministic fallback", async () => {
  const { chooseOffer } = await import("../services/agent/evaluate.mjs");
  const candidates = [await sign(1), await sign(2, { price: 1000 })];
  const context = { chainId, marketAddress, now: 1000, constraints };
  const decision = evaluateOffers({ ...context, candidates });
  assert.equal((await chooseOffer(decision)).decisionMode, "deterministic");
  const chosen = decision.ranked[1];
  const reply = (choice) => async (url, opts) => {
    assert.equal(String(url), "http://127.0.0.1:11434/api/chat");
    assert.doesNotMatch(opts.body, /signature|privateKey|providerEndpoint/i);
    return Response.json({ done: true, message: { content: JSON.stringify(choice) } });
  };
  const result = await chooseOffer(decision, {
    model: "fixture-model",
    context,
    fetchImpl: reply({ dealId: chosen.dealId, reason: "The larger bond covers a wider shortfall." }),
  });
  assert.equal(result.decisionMode, "ollama");
  assert.equal(result.selected.dealId, chosen.dealId);
  const invalid = await chooseOffer(decision, {
    model: "fixture-model",
    context,
    fetchImpl: reply({ dealId: "invented", reason: "x" }),
  });
  assert.equal(invalid.decisionMode, "deterministic-fallback");
  assert.equal(invalid.selected.dealId, decision.selected.dealId);
  let time = 990;
  const expired = await chooseOffer(decision, {
    model: "fixture-model",
    context,
    fetchImpl: reply({ dealId: chosen.dealId, reason: "x" }),
    getNow: async () => (time += 50),
  });
  assert.equal(expired.selected, null);
});

test("Apple selection receives only indexed public terms and rechecks eligibility after inference", async () => {
  const { chooseOffer } = await import("../services/agent/evaluate.mjs");
  const context = { chainId, marketAddress, now: 1000, constraints };
  const decision = evaluateOffers({ ...context, candidates: [await sign(1), await sign(2, { price: 1000 })] });
  const appleInfer = async (rows) => {
    assert.deepEqual(
      rows.map((row) => row.index),
      [1, 2],
    );
    assert.deepEqual(
      Object.keys(rows[0]).sort(),
      ["index", "price", "bond", "expectedDeliveryBps", "netCost", "scenarioPayout"].sort(),
    );
    return { index: 2, reason: "The funded bond covers the expected shortfall." };
  };
  const options = { backend: "apple", context, appleInfer };
  const valid = await chooseOffer(decision, options);
  assert.equal(valid.decisionMode, "apple");
  assert.equal(valid.model, "Apple Foundation Models");
  assert.equal(valid.rationale, "The funded bond covers the expected shortfall.");
  assert.equal(valid.selected.price, String(valid.selected.offer.price));
  assert.equal(valid.selected.bond, String(valid.selected.offer.bondAmount));
  assert.equal(
    BigInt(valid.selected.netCost),
    BigInt(valid.selected.price) - BigInt(valid.selected.scenarioPayout),
  );
  assert.equal(valid.selected.dealId, decision.ranked[1].dealId);
  for (const appleInfer of [
    async () => ({ index: 9, reason: "outside" }),
    async () => {
      throw Error("unavailable");
    },
  ]) {
    const failed = await chooseOffer(decision, { ...options, appleInfer });
    assert.equal(failed.decisionMode, "deterministic-fallback");
    assert.equal(failed.selected.dealId, decision.selected.dealId);
  }
  let now = 990;
  const expired = await chooseOffer(decision, { ...options, getNow: async () => (now += 50) });
  assert.equal(expired.selected, null);
});

test("Hedera local service addresses require the explicit team-testnet mode", async () => {
  const { paymentEndpointAllowed } = await import("../services/agent/payments.mjs");
  const local = "http://127.0.0.1:19421/input";
  assert.equal(paymentEndpointAllowed(local, "hedera:testnet", true), true);
  assert.equal(paymentEndpointAllowed(local, "hedera:testnet"), false);
  assert.equal(paymentEndpointAllowed(local, "hedera:mainnet", true), false);
  assert.equal(paymentEndpointAllowed("http://example.org/input", "hedera:testnet", true), false);
  assert.equal(paymentEndpointAllowed("https://user:pass@example.org/input", "hedera:testnet", true), false);
});

test("new team accounts reconcile from creation when the mirror has no prior snapshot", async () => {
  const [agent, buyer, supplier, facilitator] = ["0.0.11", "0.0.12", "0.0.13", "0.0.14"];
  function transfer(sec, from, to, amount) {
    return {
      transaction_id: facilitator + "-" + sec + "-000000001",
      consensus_timestamp: sec + ".000000010",
      name: "CRYPTOTRANSFER",
      result: "SUCCESS",
      nonce: 0,
      charged_tx_fee: 1,
      transfers: [
        { account: from, amount: -amount },
        { account: to, amount },
      ],
    };
  }
  const txs = [transfer(4, buyer, agent, 100), transfer(8, agent, supplier, 3), transfer(9, buyer, agent, 10)];
  const receipts = [
    { index: 1, kind: "input", amount: "3", counterparty: supplier },
    { index: 2, kind: "evaluation", amount: "10", counterparty: buyer },
  ].map(({ index, ...r }) => ({ ...r, network: "hedera:testnet", transaction: txs[index].transaction_id }));
  const fetchImpl = async (url) => {
    if (url.pathname.endsWith("/balances")) return Response.json({ timestamp: null, balances: [] });
    if (url.pathname.includes("/accounts/"))
      return Response.json({ account: agent, created_timestamp: "4.000000009" });
    assert.deepEqual(url.searchParams.getAll("timestamp"), ["gt:3.000000000", "lte:10"]);
    return Response.json({ transactions: txs, links: { next: null } });
  };
  const ledger = await fetchLedger({
    network: "testnet",
    agent,
    from: "6",
    through: "10",
    teamAccounts: [buyer, supplier],
    independentAccounts: [],
    receipts,
    fetchImpl,
  });
  assert.equal(ledger.openingBalance, "100");
  assert.equal(ledger.closingBalance, "107");
  assert.equal(ledger.externalRevenue, "0");
  assert.equal(ledger.inputCost, "3");
  assert.deepEqual(
    ledger.rows.map((r) => [r.kind, r.accountDelta]),
    [
      ["Team supplier input purchase", "-3"],
      ["Team buyer evaluation payment", "10"],
    ],
  );
  assert.deepEqual(ledger.unmatchedReceiptIds, []);
});

test("ENS change uses the same affordable future window for both endpoint RFQs", async () => {
  const { sharedFutureRfq } = await import("../services/agent/ens-rfq.mjs");
  const { mkdir, writeFile } = await import("node:fs/promises");
  const root = await mkdtemp(join(tmpdir(), "ens-rfq-window-"));
  try {
    const runId = "1234-abcd",
      origin = "https://provider.test",
      endpoints = [origin + "/provider", origin + "/provider-v2"];
    const start = Math.floor(Date.now() / 1000) + 2000,
      first = { ...base, slotStart: start, slotEnd: start + 120, providerEndpoint: endpoints[0] };
    const dir = join(root, "runs", runId);
    await mkdir(dir, { recursive: true });
    const run = {
      chainId: "11155111",
      contracts: { market: marketAddress },
      offers: [{ offer: first }, { offer: { ...first, providerEndpoint: endpoints[1] } }],
    };
    const file = join(dir, "run.json");
    await writeFile(file, JSON.stringify(run));
    const scenario = await sharedFutureRfq(root, runId, endpoints);
    assert.equal(scenario.constraints.earliestStart, start);
    assert.equal(scenario.constraints.maxPrice, "15000000");
    run.offers[1].offer.slotStart = start + 180;
    await writeFile(file, JSON.stringify(run));
    await assert.rejects(sharedFutureRfq(root, runId, endpoints), /same future/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
