import { readFile, writeFile, mkdir, rename, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import { offerTermsHash } from "../../packages/shared/protocol.mjs";
import { stateRoot } from "../../scripts/evidence.mjs";
import { prepareAccounts, mirrorAccount, mirror } from "./demo-accounts.mjs";
import { demoWallets } from "./demo-wallets.mjs";
import { hederaSeller } from "./payments.mjs";
import { createAgentApp } from "./server.mjs";
import { purchaseRfq } from "./buyer.mjs";
import { fetchLedger, journalReceipts, txId } from "./ledger.mjs";

const network = "hedera:testnet",
  facility = "https://api.testnet.blocky402.com";
const fee = "1000000",
  inputCost = "300000";
const listen = (app, port) =>
  new Promise((resolve, reject) => {
    const server = app.listen(port, "127.0.0.1", () => resolve(server));
    server.on("error", reject);
  });
async function save(file, data) {
  const temp = file + "." + randomUUID() + ".tmp";
  await writeFile(temp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await rename(temp, file);
}
export function scenarioFor(run) {
  if (Number(run.chainId) !== 11155111 || !run.contracts?.market || !run.offers?.length)
    throw new Error("The trade requires signed offers from a recorded Ethereum Sepolia run");
  const listed = run.events.filter((e) => e.title === "Signed slot listed" && e.receipt?.status === 1);
  if (listed.length !== run.offers.length) throw new Error("Missing confirmed listing receipt");
  const blockNumber = Math.max(...listed.map((e) => e.receipt.blockNumber));
  const first = run.offers[0].offer;
  const constraints = {
    machineClass: first.machineClass,
    region: first.region,
    maxPrice: "15000000",
    paymentToken: first.paymentToken,
    earliestStart: first.slotStart,
    latestEnd: first.slotEnd,
  };
  return {
    blockNumber,
    constraints,
    input: {
      source:
        "Team planning scenario of 90% expected delivery, applied to historical signed Sepolia offers at block " +
        blockNumber,
      expectedDeliveryBpsByTermsHash: Object.fromEntries(
        run.offers.map((c) => [offerTermsHash(c.offer), 9000]),
      ),
    },
  };
}
async function inputService(accounts, config, input, journal) {
  const seller = await hederaSeller({
    ...config,
    account: accounts.supplier,
    price: inputCost,
    description: "Team reservation quality scenario",
  });
  const db = new DatabaseSync(journal);
  db.exec("CREATE TABLE IF NOT EXISTS inputs (id TEXT PRIMARY KEY, response TEXT NOT NULL)");
  const app = express();
  app.get("/input", async (req, res) => {
    try {
      const header = req.get("PAYMENT-SIGNATURE");
      if (!header) {
        const q = await seller.quoted();
        return res.status(402).set("PAYMENT-REQUIRED", encodePaymentRequiredHeader(q)).json(q);
      }
      const payload = decodePaymentSignatureHeader(header),
        id = seller.identify(payload);
      let receipt;
      const existing = db.prepare("SELECT response FROM inputs WHERE id=?").get(id);
      if (existing) {
        const saved = JSON.parse(existing.response);
        if (saved.proof !== payload.payload.transaction) throw new Error("Signed payment mismatch");
        receipt = saved.receipt;
      } else {
        const verified = await seller.verify(payload);
        if (verified.payer !== accounts.agent) throw new Error("Expected a payment from the demo agent");
        receipt = await seller.collect(payload, verified.requirements, verified.payer);
        db.prepare("INSERT INTO inputs VALUES(?,?)").run(
          id,
          JSON.stringify({ proof: payload.payload.transaction, receipt }),
        );
      }
      return res.set("PAYMENT-RESPONSE", encodePaymentResponseHeader(receipt)).json(input);
    } catch (e) {
      console.error("Testnet supplier", String(e.message).slice(0, 130));
      res.status(503).json({ error: "Testnet settlement pending" });
    }
  });
  return { app, close: () => db.close() };
}
export async function runTeamTrade() {
  if (!process.env.SEPOLIA_RPC_URL) throw new Error("Load a read-only Sepolia RPC URL");
  const dir = join(stateRoot, "team-trade");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "trade.json"),
    resultFile = join(dir, "verified-result.json");
  const wallets = demoWallets(),
    accounts = await prepareAccounts();
  let trade;
  if (existsSync(file)) trade = JSON.parse(await readFile(file, "utf8"));
  else {
    const ids = (await readdir(join(stateRoot, "runs"))).sort().reverse();
    let run;
    for (const id of ids) {
      const r = JSON.parse(await readFile(join(stateRoot, "runs", id, "run.json"), "utf8"));
      if (Number(r.chainId) === 11155111 && r.offers?.length >= 2) {
        run = r;
        break;
      }
    }
    if (!run) throw new Error("A recorded Sepolia inventory is required");
    trade = {
      runId: run.id,
      requestId: "team-testnet-rfq-" + randomUUID(),
      from: Math.floor(Date.now() / 1000) - 1,
    };
    await save(file, trade);
  }
  const run = JSON.parse(await readFile(join(stateRoot, "runs", trade.runId, "run.json"), "utf8"));
  const scenario = scenarioFor(run),
    journal = join(dir, "orders.sqlite");
  let result;
  if (!existsSync(resultFile)) {
    const common = { network, teamTestnetDemo: true, facilitator: facility };
    const supplierUrl = "http://127.0.0.1:19421/input",
      publicUrl = "http://127.0.0.1:19422/rfq/evaluate";
    const supplier = await inputService(
      accounts,
      { ...common, publicUrl: supplierUrl },
      scenario.input,
      join(dir, "supplier.sqlite"),
    );
    let inputHttp, rfq, rfqHttp;
    try {
      inputHttp = await listen(supplier.app, 19421);
      rfq = await createAgentApp(
        {
          ...common,
          paymentMode: "hedera",
          publicUrl,
          supplierUrl,
          journal,
          ensRpc: process.env.SEPOLIA_RPC_URL,
          evmRpc: process.env.SEPOLIA_RPC_URL,
          chainId: "11155111",
          marketAddress: run.contracts.market,
          account: accounts.agent,
          supplier: accounts.supplier,
          price: fee,
          maxInput: inputCost,
          budget: inputCost,
          receiptKey: wallets.agent.privateKey,
          key: wallets.agent.privateKey,
        },
        {
          archivedScenario: {
            blockNumber: scenario.blockNumber,
            candidates: run.offers,
            identities: { source: "Archived Sepolia listing receipts", blockNumber: scenario.blockNumber },
          },
        },
      );
      rfqHttp = await listen(rfq.app, 19422);
      result = await purchaseRfq(
        {
          ...common,
          url: publicUrl,
          account: accounts.buyer,
          serviceAccount: accounts.agent,
          maxFee: fee,
          expectedReceiptSigner: wallets.agent.address,
          request: { requestId: trade.requestId, constraints: scenario.constraints },
        },
        join(dir, "buyer-authorization.json"),
        wallets.buyer.privateKey,
      );
      await save(resultFile, result);
    } finally {
      if (rfqHttp) await new Promise((done) => rfqHttp.close(done));
      rfq?.close();
      if (inputHttp) await new Promise((done) => inputHttp.close(done));
      supplier.close();
    }
  } else result = JSON.parse(await readFile(resultFile, "utf8"));
  for (const p of result.receipt.payments) console.log(p.kind, txId(p.transaction));
  const receipts = journalReceipts(journal);
  const timestamps = [];
  for (const payment of receipts) {
    const id = txId(payment.transaction);
    for (let i = 0; i < 40; i++) {
      const r = await fetch(mirror + "/api/v1/transactions/" + id, { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const data = await r.json(),
          confirmed = data.transactions.find(
            (t) => t.result === "SUCCESS" && !t.nonce && t.name === "CRYPTOTRANSFER",
          );
        if (confirmed) {
          timestamps.push(confirmed.consensus_timestamp);
          break;
        }
      }
      await pause(1500);
    }
  }
  if (timestamps.length !== 2) throw new Error("Waiting for confirmed mirror transactions");
  const through = timestamps.sort().at(-1),
    from = String(trade.from) + ".000000000";
  const ledger = await fetchLedger({
    network: "testnet",
    agent: accounts.agent,
    independentAccounts: [],
    teamAccounts: [accounts.buyer, accounts.supplier],
    from,
    through,
    receipts,
  });
  if (
    ledger.unmatchedReceiptIds.length ||
    ledger.externalRevenue !== "0" ||
    ledger.inputCost !== inputCost ||
    !ledger.rows.some((r) => r.kind === "Team buyer evaluation payment" && r.accountDelta === fee)
  )
    throw new Error("Pending exact reconciliation of both team payments");
  // Cross-check the independently replayed period against the public mirror balance.
  const account = await mirrorAccount(accounts.agent);
  if (account.balance.timestamp <= through && String(account.balance.balance) !== ledger.closingBalance)
    throw new Error("Mirror closing balance does not match replay");
  await save(join(stateRoot, "ledger.json"), ledger);
  console.log(
    "Hedera testnet team trade reconciled",
    ledger.externalRevenue,
    "independent revenue,",
    ledger.inputCost,
    "tinybars team supplier expense",
  );
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    await runTeamTrade();
  } catch (e) {
    console.error((e.shortMessage || e.message).slice(0, 360));
    process.exitCode = 1;
  }
}
