import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const networks = new Set(["testnet", "mainnet"]);
const accountPattern = /^\d+\.\d+\.\d+$/;
export function txId(id) {
  const match = /^(\d+\.\d+\.\d+)[@-](\d+)[.-](\d{1,9})$/.exec(id);
  if (!match) throw new Error("Invalid Hedera transaction ID");
  return match[1] + "-" + match[2] + "-" + match[3].padStart(9, "0");
}
function stamp(s) {
  if (!/^\d+(\.\d{1,9})?$/.test(s)) throw new Error("Use a Hedera consensus timestamp");
  const [sec, nano = ""] = String(s).split(".");
  return BigInt(sec) * 1000000000n + BigInt(nano.padEnd(9, "0"));
}
export function reconcile({
  network,
  agent,
  independentAccounts,
  teamAccounts = [],
  openingBalance,
  transactions,
  receipts,
  from,
  through,
}) {
  if (!networks.has(network) || !accountPattern.test(agent) || stamp(from) >= stamp(through))
    throw new Error("Invalid ledger period or account");
  const records = new Map();
  for (const r of receipts) {
    const id = txId(r.transaction);
    if (records.has(id)) throw new Error("Duplicate service receipt");
    if (
      r.network !== "hedera:" + network ||
      !["evaluation", "input"].includes(r.kind) ||
      !accountPattern.test(r.counterparty) ||
      r.counterparty === agent ||
      !/^\d+$/.test(r.amount) ||
      BigInt(r.amount) <= 0n
    )
      throw new Error("Invalid service receipt");
    records.set(id, r);
  }
  let balance = BigInt(openingBalance),
    revenue = 0n,
    cost = 0n,
    fees = 0n,
    other = 0n;
  const rows = [],
    seen = new Set(),
    matched = new Set();
  const independent = new Set(independentAccounts);
  const team = new Set(teamAccounts);
  if ([...team].some((a) => independent.has(a)))
    throw new Error("Team-controlled addresses cannot qualify as independent");
  const sumFor = (tx, account) =>
    tx.transfers.filter((t) => t.account === account).reduce((sum, t) => sum + BigInt(t.amount), 0n);
  for (const tx of transactions) {
    const t = stamp(tx.consensus_timestamp);
    if (t <= stamp(from) || t > stamp(through) || seen.has(tx.consensus_timestamp)) continue;
    seen.add(tx.consensus_timestamp);
    const id = txId(tx.transaction_id),
      receipt = records.get(id),
      payer = id.split("-")[0];
    const fee = payer === agent ? BigInt(tx.charged_tx_fee) : 0n,
      delta = sumFor(tx, agent);
    const gross = delta + fee;
    let kind = "other",
      amount = 0n;
    if (receipt && tx.result === "SUCCESS" && tx.name === "CRYPTOTRANSFER" && !tx.nonce && !matched.has(id)) {
      const value = BigInt(receipt.amount),
        sign = receipt.kind === "evaluation" ? 1n : -1n;
      const cpGross =
        sumFor(tx, receipt.counterparty) + (payer === receipt.counterparty ? BigInt(tx.charged_tx_fee) : 0n);
      if (gross === sign * value && cpGross === -sign * value) {
        matched.add(id);
        if (receipt.kind === "input") {
          amount = gross;
          cost += value;
          kind = team.has(receipt.counterparty)
            ? "Team supplier input purchase"
            : independent.has(receipt.counterparty)
              ? "input"
              : "input from an unverified counterparty";
        } else if (independent.has(receipt.counterparty)) {
          kind = "evaluation";
          amount = gross;
          revenue += value;
        } else
          kind = team.has(receipt.counterparty)
            ? "Team buyer evaluation payment"
            : "team or unverified counterparty";
      }
    }
    balance += delta;
    fees += fee;
    other += gross - amount;
    rows.push({
      transactionId: id,
      consensusTimestamp: tx.consensus_timestamp,
      kind,
      dealId: matched.has(id) ? receipt?.dealId : undefined,
      accountDelta: delta.toString(),
      agentFee: fee.toString(),
      hashScan: `https://hashscan.io/${network}/transaction/${id}`,
    });
  }
  return {
    network,
    agent,
    fromExclusive: from,
    throughInclusive: through,
    unit: "tinybar",
    openingBalance: String(openingBalance),
    closingBalance: balance.toString(),
    externalRevenue: revenue.toString(),
    inputCost: cost.toString(),
    agentFees: fees.toString(),
    net: (revenue - cost - fees).toString(),
    otherBalanceChanges: other.toString(),
    rows,
    unmatchedReceiptIds: [...records.keys()].filter((id) => !matched.has(id)),
    independenceBasis:
      team.size && !independent.size
        ? "Buyer and input supplier are team-controlled testnet accounts. Independent evaluation revenue and qualifying independent input purchases are both zero."
        : "Operator-confirmed independent account list",
  };
}
export async function fetchLedger({
  network = "testnet",
  agent,
  independentAccounts,
  teamAccounts = [],
  from,
  through,
  receipts,
  fetchImpl = fetch,
}) {
  if (!networks.has(network) || !accountPattern.test(agent) || stamp(from) >= stamp(through))
    throw new Error("Invalid mirror query");
  const base = `https://${network}.mirrornode.hedera.com`;
  async function read(path) {
    const url = new URL(path, base);
    if (url.origin !== base) throw new Error("Unexpected mirror pagination origin");
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(12000), redirect: "error" });
    if (!response.ok) throw new Error("Mirror Node returned HTTP " + response.status);
    return JSON.parse(await response.text(), (key, val, ctx) => {
      if (typeof val === "number" && !Number.isSafeInteger(val)) {
        if (ctx?.source && /^-?\d+$/.test(ctx.source)) return ctx.source;
        throw new Error("Unsafe integer in mirror response");
      }
      return val;
    });
  }
  const snapshot = await read(`/api/v1/balances?account.id=${agent}&timestamp=lte:${from}&limit=1`);
  let snapshotTime = snapshot.timestamp,
    opening;
  if (snapshot.balances?.[0]?.account === agent && stamp(snapshotTime) <= stamp(from)) {
    opening = BigInt(snapshot.balances[0].balance);
  } else {
    const account = await read("/api/v1/accounts/" + agent + "?transactions=false");
    if (
      account.account !== agent ||
      !account.created_timestamp ||
      (snapshot.timestamp && stamp(account.created_timestamp) <= stamp(snapshot.timestamp))
    )
      throw new Error("Opening mirror balance snapshot unavailable");
    // Before this account was created its balance was zero. Replay every later transfer.
    snapshotTime = (BigInt(account.created_timestamp.split(".")[0]) - 1n).toString() + ".000000000";
    if (stamp(from) < stamp(snapshotTime)) snapshotTime = from;
    opening = 0n;
  }
  let path = `/api/v1/transactions?account.id=${agent}&order=asc&limit=100&timestamp=gt:${snapshotTime}&timestamp=lte:${through}`;
  const txs = [],
    seen = new Set();
  while (path) {
    const page = await read(path);
    for (const tx of page.transactions) {
      if (seen.has(tx.consensus_timestamp)) continue;
      seen.add(tx.consensus_timestamp);
      if (stamp(tx.consensus_timestamp) <= stamp(from)) {
        opening += tx.transfers.filter((t) => t.account === agent).reduce((v, t) => v + BigInt(t.amount), 0n);
      } else txs.push(tx);
    }
    path = page.links?.next;
  }
  return {
    openingSnapshotTime: snapshotTime,
    ...reconcile({
      network,
      agent,
      independentAccounts,
      teamAccounts,
      from,
      through,
      openingBalance: opening,
      transactions: txs,
      receipts,
    }),
  };
}

export function journalReceipts(filename) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT purchased, settlement, decision, result, payer, requirements, authorization FROM orders")
      .all();
    return rows.flatMap((row) => {
      if (row.result) return JSON.parse(row.result).receipt.payments;
      const requirements = JSON.parse(row.requirements),
        input = JSON.parse(row.purchased),
        auth = JSON.parse(row.authorization);
      const decision = JSON.parse(row.decision),
        settlement = JSON.parse(row.settlement),
        dealId = decision?.selected?.dealId ?? null;
      const receipts = [];
      if (input || auth)
        receipts.push({
          kind: "input",
          network: requirements.network,
          counterparty: auth.payload.accepted.payTo,
          amount: auth.amount,
          transaction: input?.transaction ?? auth.transaction,
          dealId,
        });
      if (settlement)
        receipts.push({
          kind: "evaluation",
          network: requirements.network,
          counterparty: row.payer,
          amount: requirements.amount,
          transaction: settlement.transaction,
          dealId,
        });
      return receipts;
    });
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(await readFile(process.argv[2], "utf8"));
  console.log(
    JSON.stringify(
      await fetchLedger({
        ...config,
        receipts: config.journal ? journalReceipts(config.journal) : config.receipts,
      }),
      null,
      2,
    ),
  );
}
