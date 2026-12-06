import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { id } from "ethers";

export const json = (value) => JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
const digest = (value) => createHash("sha256").update(json(value)).digest("hex");

// One process owns this journal. Durable authorizations allow safe retry using the
// same Hedera transaction when a peer or the local process loses its response.
export function orderService({ filename, payments, loadCandidates, evaluate, signReceipt, config }) {
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS orders(
      request TEXT PRIMARY KEY, payment TEXT NOT NULL UNIQUE, proof TEXT NOT NULL, body TEXT NOT NULL,
      payer TEXT NOT NULL, requirements TEXT NOT NULL, catalog TEXT NOT NULL,
      reserved TEXT NOT NULL, authorization TEXT, purchased TEXT, decision TEXT, settlement TEXT, result TEXT
    );`);
  const active = new Set();
  const find = (id) => db.prepare("SELECT * FROM orders WHERE request = ?").get(id);
  const columns = new Set(["authorization", "purchased", "decision", "settlement", "result"]);
  const put = (id, col, value) => {
    if (!columns.has(col)) throw new Error("Invalid order state");
    db.prepare(`UPDATE orders SET ${col} = ? WHERE request = ?`).run(json(value), id);
  };
  async function fulfill({ requestId, constraints, payload }) {
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(requestId))
      throw new Error("Use a unique 16 to 100 character requestId");
    const proof = digest(payload.payload.transaction),
      body = digest(constraints);
    const payment = payments.identify(payload);
    if (active.has(requestId)) throw new Error("Evaluation is processing; retry the same request");
    active.add(requestId);
    try {
      let order = find(requestId);
      if (!order) {
        const { payer, requirements } = await payments.verify(payload);
        if (payer === config.account || payer === config.supplier)
          throw new Error("Invalid service counterparty");
        const catalog = await loadCandidates(constraints);
        if (!catalog.candidates.length) throw new Error("No eligible bonded offers for this RFQ");
        // There is no asynchronous work between reservation and insertion.
        db.exec("BEGIN IMMEDIATE");
        try {
          const reserved = db
            .prepare("SELECT reserved FROM orders")
            .all()
            .reduce((total, row) => total + BigInt(row.reserved), 0n);
          if (reserved + BigInt(config.maxInput) > BigInt(config.budget))
            throw new Error("Agent input budget exhausted");
          db.prepare(
            "INSERT INTO orders(request,payment,proof,body,payer,requirements,catalog,reserved) VALUES(?,?,?,?,?,?,?,?)",
          ).run(requestId, payment, proof, body, payer, json(requirements), json(catalog), config.maxInput);
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
        order = find(requestId);
      }
      if (order.payment !== payment || order.proof !== proof || order.body !== body)
        throw new Error("Request already bound to different terms or payment");
      if (order.result) return JSON.parse(order.result);
      let input = JSON.parse(order.purchased),
        decision = JSON.parse(order.decision);
      if (!input) {
        let authorization = JSON.parse(order.authorization);
        if (!authorization) {
          authorization = await payments.authorizeInput();
          db.prepare("UPDATE orders SET authorization=? WHERE request=? AND authorization IS NULL").run(
            json(authorization),
            requestId,
          );
          authorization = JSON.parse(find(requestId).authorization);
        }
        input = await payments.buyInput(authorization);
        put(requestId, "purchased", input);
      }
      if (!decision) {
        decision = await evaluate(JSON.parse(order.catalog), constraints, input);
        put(requestId, "decision", decision);
      }
      // Retrying settle reuses the same signed transfer. Preserve the receipt
      // before signing the final response so a subsequent retry can finish.
      let settlement = JSON.parse(order.settlement);
      if (!settlement) {
        settlement = await payments.collect(payload, JSON.parse(order.requirements), order.payer);
        put(requestId, "settlement", settlement);
      }
      const deal = decision.selected?.dealId ?? null;
      const receipt = {
        requestId,
        dealId: deal,
        evaluationHash: id(json(decision)),
        network: config.network,
        payments: [
          {
            kind: "input",
            network: config.network,
            counterparty: config.supplier,
            amount: input.amount,
            transaction: input.transaction,
            dealId: deal,
          },
          {
            kind: "evaluation",
            network: config.network,
            counterparty: order.payer,
            amount: JSON.parse(order.requirements).amount,
            transaction: settlement.transaction,
            dealId: deal,
          },
        ],
      };
      const result = { decision, receipt, ...(await signReceipt(json(receipt))), settlement };
      put(requestId, "result", result);
      return result;
    } finally {
      active.delete(requestId);
    }
  }
  return { fulfill, close: () => db.close() };
}
