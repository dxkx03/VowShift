import { projectSetting } from "../../packages/shared/config.mjs";
import express from "express";
import { Contract, getAddress, JsonRpcProvider, Wallet } from "ethers";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fetchLedger, journalReceipts } from "./ledger.mjs";
import { pathToFileURL } from "node:url";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import { offerTermsHash, offerTypes } from "../../packages/shared/protocol.mjs";
import { chooseOffer, evaluateOffers, units } from "./evaluate.mjs";
import { ensClient, discoverOffers } from "./discovery.mjs";
import { hederaPayments } from "./payments.mjs";
import { orderService, json } from "./orders.mjs";

export function applyPaidInput(catalog, constraints, input) {
  const values = input.data.expectedDeliveryBpsByTermsHash;
  if (!values || !input.data.source || typeof input.data.source !== "string")
    throw new Error("Missing source or quality values in paid input");
  const candidates = catalog.candidates.map((c) => {
    const quality = values[offerTermsHash(c.offer)];
    if (quality === undefined || units(quality, "paid expected quality") > 10000n)
      throw new Error("Missing or invalid paid quality for a candidate");
    return {
      ...c,
      expectedDeliveryBps: quality,
      provenance: `Supplier estimate from ${input.data.source}, Hedera transaction ${input.transaction}`,
    };
  });
  return { ...evaluateOffers({ ...catalog, candidates, constraints }), identities: catalog.identities };
}

export async function createAgentApp(config, { archivedScenario } = {}) {
  const ens = ensClient(config.ensRpc),
    provider = new JsonRpcProvider(config.evmRpc);
  const chainId = (await provider.getNetwork()).chainId.toString(),
    marketAddress = getAddress(config.marketAddress);
  if (chainId !== String(config.chainId)) throw new Error("Reservation market RPC chain mismatch");
  if (
    archivedScenario &&
    !(
      config.teamTestnetDemo === true &&
      chainId === "11155111" &&
      config.network === "hedera:testnet" &&
      Number.isSafeInteger(archivedScenario.blockNumber)
    )
  )
    throw new Error("Archived scenarios require both testnets");
  const tuple = offerTypes.Offer.map(({ type, name }) => type + " " + name).join(",");
  const market = new Contract(
    marketAddress,
    [
      `function getOffer(uint256) view returns(tuple(${tuple}))`,
      "function state(uint256) view returns(uint8)",
      "function escrow() view returns(address)",
      "function eip712Domain() view returns(bytes1 fields,string name,string version,uint256 chainId,address verifyingContract,bytes32 salt,uint256[] extensions)",
    ],
    provider,
  );
  const escrow = new Contract(
    await market.escrow(),
    ["function bonds(uint256) view returns(address funder,uint256 amount,bool closed)"],
    provider,
  );
  const discover = () =>
    discoverOffers({ client: ens, providerName: config.providerName, verifierName: config.verifierName });
  async function loadCandidates(constraints) {
    const { candidates, identities } = archivedScenario || (await discover());
    const block = await provider.getBlock(archivedScenario?.blockNumber ?? "latest");
    const domainName = (await market.eip712Domain({ blockTag: block.number })).name;
    const offerSet = { chainId, marketAddress, domainName, now: block.timestamp };
    const preliminary = evaluateOffers({ ...offerSet, constraints, candidates });
    const checks = await Promise.all(
      preliminary.ranked.map(async (c) => {
        const at = { blockTag: block.number };
        const state = await market.state(c.slotId, at);
        if (state !== 1n) return null;
        const [terms, bond] = await Promise.all([market.getOffer(c.slotId, at), escrow.bonds(c.slotId, at)]);
        return offerTermsHash(terms.toObject()) === c.termsHash &&
          !bond.closed &&
          bond.amount === BigInt(c.offer.bondAmount)
          ? c
          : null;
      }),
    );
    return { ...offerSet, identities, candidates: checks.filter(Boolean) };
  }
  const select = (decision, catalog, constraints) =>
    chooseOffer(decision, {
      model: config.model,
      backend: config.backend || projectSetting("MODEL"),
      baseUrl: config.ollamaUrl,
      context: { ...catalog, constraints },
      getNow: async () => (await provider.getBlock(archivedScenario?.blockNumber ?? "latest")).timestamp,
    });
  const app = express().use(express.json({ limit: "64kb" }));
  app.get("/discovery", async (_req, res) => {
    try {
      res.set("Cache-Control", "no-store").json(await discover());
    } catch {
      res.status(503).json({ error: "Live Sepolia discovery or provider catalog unavailable" });
    }
  });
  if (config.paymentMode === "free") {
    app.post("/rfq/evaluate", async (req, res) => {
      try {
        const catalog = await loadCandidates(req.body.constraints);
        res
          .set("Cache-Control", "no-store")
          .type("json")
          .send(
            json({
              paymentMode: "free",
              identities: catalog.identities,
              ...(await select(
                evaluateOffers({ ...catalog, constraints: req.body.constraints }),
                catalog,
                req.body.constraints,
              )),
            }),
          );
      } catch {
        res.status(400).json({ error: "Check RFQ constraints and availability of live discovery" });
      }
    });
    return { app, close: () => provider.destroy() };
  }
  if (config.paymentMode !== "hedera") throw new Error("Choose paymentMode free or hedera explicitly");
  for (const field of ["price", "maxInput", "budget"]) {
    if (units(config[field], field) === 0n) throw new Error("Expected positive " + field);
    config[field] = String(config[field]);
  }
  const payments = await hederaPayments(config);
  const signingWallet = new Wallet(config.receiptKey);
  await mkdir(dirname(config.journal), { recursive: true, mode: 0o700 });
  const orders = orderService({
    filename: config.journal,
    payments,
    config,
    loadCandidates,
    evaluate: (catalog, constraints, input) =>
      select(applyPaidInput(catalog, constraints, input), catalog, constraints),
    async signReceipt(message) {
      return { signer: signingWallet.address, signature: await signingWallet.signMessage(message) };
    },
  });
  if (config.ledgerPeriod)
    app.get("/ledger", async (_req, res) => {
      try {
        const ledger = await fetchLedger({
          network: config.network.split(":")[1],
          agent: config.account,
          independentAccounts: config.independentAccounts ?? [],
          ...config.ledgerPeriod,
          receipts: journalReceipts(config.journal),
        });
        res.json(ledger);
      } catch {
        res.status(503).json({ error: "Historical Hedera ledger unavailable" });
      }
    });
  app.post("/rfq/evaluate", async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      if (!req.body?.constraints || !/^[A-Za-z0-9_-]{16,100}$/.test(req.body.requestId))
        return res.status(400).json({ error: "Expected requestId and constraints" });
      const header = req.get("PAYMENT-SIGNATURE");
      if (!header) {
        const quote = await payments.quoted();
        return res.status(402).set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(quote)).json(quote);
      }
      const result = await orders.fulfill({ ...req.body, payload: decodePaymentSignatureHeader(header) });
      return res
        .set("PAYMENT-RESPONSE", encodePaymentResponseHeader(result.settlement))
        .type("json")
        .send(json(result));
    } catch (error) {
      // Keep facilitator and upstream exceptions (which can include raw RPC data) server-side.
      const publicFailure =
        /Invalid |Expected |No eligible|bound to|processing|budget exhausted|match RFQ|failed verification|different terms/.test(
          error.message,
        );
      return res.status(publicFailure ? 400 : 503).json({
        error: publicFailure
          ? error.message
          : "Evaluation pending or upstream unavailable. Retry the same request ID and signed payment.",
      });
    }
  });
  return {
    app,
    close: () => {
      orders.close();
      provider.destroy();
    },
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  const { app } = await createAgentApp({
    ...config,
    key: process.env.HEDERA_PRIVATE_KEY,
    receiptKey: process.env.RFQ_RECEIPT_PRIVATE_KEY,
  });
  app.listen(config.port ?? 4021, config.bind ?? "127.0.0.1", () =>
    console.log("RFQ service listening in", config.paymentMode, "mode"),
  );
}
