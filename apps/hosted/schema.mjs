// Public evidence wire formats. Unknown fields are rejected at every depth.
const fields = (names, type) => Object.fromEntries(names.split(" ").map((k) => [k, type]));
const addr = /^0x[0-9a-f]{40}$/i,
  hash = /^0x[0-9a-f]{64}$/i,
  sig = /^0x[0-9a-f]{130}$/i;
const hex = /^0x(?:[0-9a-f]{2})*$/i,
  uint = /^\d{1,78}$/,
  number = /^-?\d{1,78}(\.\d+)?$/;
const ts = /^\d{1,13}(?:\.\d{1,9})?$/,
  runId = /^\d{13}-[a-f0-9]{8}$/,
  hedera = /^\d+\.\d+\.\d+$/;
const text = "text",
  bool = "boolean",
  url = "url",
  iso = "iso";
const array = (of, max = 1000) => ({ of, max });
const endpoints = { role: text, endpoint: url, capabilities: text, payment: text, hederaAccount: text };
const identity = { name: text, address: addr, records: endpoints, chainId: uint, blockNumber: uint };
const identityPair = { provider: identity, verifier: identity };
const offer = {
  ...fields("provider verifier paymentToken", addr),
  ...fields("providerName machineClass region", text),
  ...fields(
    "slotStart slotEnd price bondAmount availabilityThreshold throughputThreshold expiry offerNonce reportDeadline",
    uint,
  ),
  benchmarkSpecHash: hash,
  providerEndpoint: url,
  resaleAllowed: bool,
};
const candidate = {
  offer,
  signature: sig,
  slotId: uint,
  termsHash: hash,
  dealId: hash,
  expectedDeliveryBps: uint,
  provenance: text,
  ...fields("price bond scenarioPayout netCost", uint),
};
const sample = {
  ...fields("index scheduledAt issuedAt", uint),
  elapsedMs: number,
  resultHash: hash,
  status: text,
};
const manifest = {
  ...fields("version batchSize warmupJobs samplingIntervalMs sampleTimeoutMs maxSchedulingDelayMs", uint),
  ...fields("duration model throughput availability workload clock", text),
  scriptHash: hash,
  inputSetHash: hash,
};
const artifact = {
  version: uint,
  benchmarkManifest: manifest,
  benchmarkSpecHash: hash,
  providerEndpoint: url,
  chainId: uint,
  marketAddress: addr,
  slotId: uint,
  verifier: addr,
  windowStart: uint,
  windowEnd: uint,
  samples: array(sample, 5000),
};
const report = {
  ...fields("slotId windowStart windowEnd measuredAvailability measuredThroughput nonce expiry", uint),
  benchmarkSpecHash: hash,
  reportHash: hash,
};
const rawLog = {
  _type: text,
  address: addr,
  blockHash: hash,
  blockNumber: uint,
  data: hex,
  index: uint,
  topics: array(hash, 8),
  transactionHash: hash,
  transactionIndex: uint,
};
const receipt = {
  _type: text,
  blockHash: hash,
  blockNumber: uint,
  contractAddress: addr,
  ...fields("cumulativeGasUsed gasPrice blobGasUsed blobGasPrice gasUsed index status", uint),
  from: addr,
  to: addr,
  hash,
  logs: array(rawLog, 512),
  logsBloom: hex,
};
const decoded = {
  name: text,
  address: addr,
  args: {
    ...fields("amount slotId qualityBps price tokenId value payout refund", uint),
    ...fields("beneficiary buyer from funder owner provider seller spender to", addr),
    ...fields("dealId reportHash termsHash", hash),
    missingReport: bool,
  },
};
const events = array(
  { title: text, detail: text, time: iso, kind: text, tx: hash, hash, receipt, logs: array(decoded, 512) },
  512,
);
const balances = { holder: uint, funder: uint, escrow: uint };
const runSchema = {
  id: runId,
  network: text,
  status: /^(running|settled|failed)$/,
  createdAt: iso,
  events,
  offers: array(candidate, 64),
  chainId: uint,
  explorer: url,
  actors: fields("provider buyerA buyerB verifier", addr),
  contracts: fields("token market escrow", addr),
  identities: identityPair,
  selection: {
    selected: candidate,
    ranked: array(candidate, 64),
    rejected: array({ slotId: uint, reason: text }, 64),
    ...fields("rationale decisionMode model modelStatus modelRequested", text),
    identities: identityPair,
  },
  dealId: hash,
  slotId: uint,
  holder: addr,
  error: text,
  recovery: {
    initialError: text,
    transaction: hash,
    previousTransaction: hash,
    relayer: addr,
    outcome: /^(original-signed-report|missing-report)$/,
  },
  measurement: { report, signature: sig, artifact, rawArtifact: "raw", reportHash: hash },
  settlement: {
    ...fields("slotId payout refund qualityBps", uint),
    ...fields("beneficiary funder", addr),
    reportHash: hash,
    missingReport: bool,
    before: balances,
    after: balances,
    payoutDisplay: number,
    refundDisplay: number,
  },
};
const governanceSchema = {
  network: text,
  chainId: uint,
  local: bool,
  createdAt: iso,
  ...fields(
    "factory implementation account owner broadcaster recovery token market escrow provider rejectedTarget",
    addr,
  ),
  aggregateBondAmount: uint,
  offer,
  signature: sig,
  listings: array(
    { hash, slotId: uint, bondAmount: uint, termsHash: hash, dealId: hash, offer, signature: sig },
    64,
  ),
  receipts: array(
    {
      ...receipt,
      type: text,
      status: /^(success|reverted)$/,
      transactionHash: hash,
      transactionIndex: uint,
      effectiveGasPrice: uint,
      blockTimestamp: uint,
      logs: array({ ...rawLog, blockTimestamp: uint, logIndex: uint, removed: bool }, 512),
    },
    512,
  ),
  slotId: uint,
  bondAmount: uint,
  allowed: hash,
  rejected: hash,
  rejection: text,
  selector: /^0x[0-9a-f]{8}$/i,
  transactions: array(
    { label: text, hash, status: text, blockNumber: uint, blockHash: hash, gasUsed: uint, explorer: url },
    512,
  ),
};
runSchema.governance = governanceSchema;
const rfqObservation = { endpoint: url, resolverBlock: uint, slotId: uint, dealId: hash, termsHash: hash, price: uint, bond: uint };
const discoveryProof = {
  runId, namespace: text, market: addr,
  before: rfqObservation, after: rfqObservation, restored: rfqObservation,
  changeTransaction: hash, restoreTransaction: hash,
};
const ledgerSchema = {
  network: /^(testnet|mainnet)$/,
  agent: hedera,
  openingSnapshotTime: ts,
  fromExclusive: ts,
  throughInclusive: ts,
  unit: /^tinybar$/,
  ...fields(
    "openingBalance closingBalance externalRevenue inputCost agentFees net otherBalanceChanges",
    number,
  ),
  rows: array(
    {
      transactionId: text,
      consensusTimestamp: ts,
      kind: text,
      dealId: hash,
      accountDelta: number,
      agentFee: uint,
      hashScan: url,
    },
    6000,
  ),
  unmatchedReceiptIds: array(text),
  independenceBasis: text,
};
const secret =
  /BEGIN [A-Z ]*PRIVATE KEY|(?:sk-[A-Za-z0-9_-]{28,}|gh[pousr]_[A-Za-z0-9]{25,}|AKIA[0-9A-Z]{16})|(?:^|[^\w])(?:bearer\s+[A-Za-z0-9_.=-]+|(?:mnemonic|seed phrase|private[_ -]?key|password|api[_ -]?key|access[_ -]?token|secret)\s*[:=]\s*\S+)/i;
const problem = () => {
  throw new Error("Invalid or private evidence field");
};

const nullable = new Set([
  "contractAddress",
  "blobGasPrice",
  "blobGasUsed",
  "to",
  "explorer",
  "resultHash",
  "selected",
  "dealId",
  "payment",
  "hederaAccount",
  "capabilities",
]);
function validate(value, schema, field) {
  if (value === null) {
    if (!nullable.has(field)) problem();
    return null;
  }
  if (schema === "raw") {
    if (typeof value !== "string" || value.length > 1600000) problem();
    validate(JSON.parse(value), artifact);
    return value; // retain the exact bytes covered by the verifier signature
  }
  if (schema instanceof RegExp) {
    if (!["number", "string"].includes(typeof value) || String(value).length > 24576 || !schema.test(value))
      problem();
    return value;
  }
  if (schema === bool) {
    if (typeof value !== "boolean") problem();
    return value;
  }
  if (typeof schema === "string") {
    if (
      typeof value !== "string" ||
      value.length > 2400 ||
      secret.test(value) ||
      /[\u0000-\u0008\u000b-\u001f]/u.test(value)
    )
      problem();
    if (schema === iso && !Number.isFinite(Date.parse(value))) problem();
    if (schema === url && !["urn:vowshift:governance-only","urn:capacity-rights:governance-only"].includes(value)) {
      const u = new URL(value);
      if (!["http:", "https:"].includes(u.protocol) || u.username || u.password || u.search || u.hash)
        problem();
    }
    return value;
  }
  if (schema.of) {
    if (!Array.isArray(value) || value.length > schema.max) problem();
    return value.map((v) => validate(v, schema.of));
  }
  if (typeof value !== "object" || Array.isArray(value)) problem();
  const output = {};
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(schema, key)) problem();
    output[key] = validate(v, schema[key], key);
  }
  return output;
}

export const publicRunId = (id) => runId.test(id);
export function publicEvidence(type, data, id) {
  const schemas = {
    runs: runSchema,
    governance: governanceSchema,
    ledger: ledgerSchema,
    identities: identityPair,
    discovery: discoveryProof,
  };
  if (!Object.hasOwn(schemas, type) || !data || typeof data !== "object") problem();
  const out = validate(data, schemas[type]);
  const required = {
    runs: ["id", "network", "status", "createdAt", "events", "offers"],
    governance: ["network", "chainId", "account", "allowed", "rejected", "transactions"],
    ledger: [
      "network",
      "agent",
      "fromExclusive",
      "throughInclusive",
      "externalRevenue",
      "inputCost",
      "agentFees",
      "net",
      "rows",
    ],
    identities: ["provider", "verifier"],
    discovery: Object.keys(discoveryProof),
  };
  if (required[type].some((k) => out[k] == null) || (type === "runs" && out.id !== id)) problem();
  if (type === "discovery") {
    if ([out.before, out.after, out.restored].some(row => Object.keys(rfqObservation).some(key => row[key] == null))) problem();
    if (out.before.endpoint === out.after.endpoint || out.before.endpoint !== out.restored.endpoint ||
        out.before.dealId === out.after.dealId || out.before.dealId !== out.restored.dealId ||
        BigInt(out.before.resolverBlock) >= BigInt(out.after.resolverBlock) ||
        BigInt(out.after.resolverBlock) >= BigInt(out.restored.resolverBlock)) problem();
  }
  if (
    type === "runs" &&
    out.status === "settled" &&
    (!out.dealId ||
      !out.settlement?.beneficiary ||
      (out.settlement.missingReport
        ? !/^0x0{64}$/.test(out.settlement.reportHash) ||
          String(out.settlement.refund) !== "0" ||
          !out.events.some((e) => e.tx && e.logs?.some((l) => l.name === "Settled" && l.args?.missingReport === true &&
            String(l.args.slotId) === String(out.slotId) && l.args.reportHash === out.settlement.reportHash))
        : !out.measurement?.reportHash || out.measurement.reportHash !== out.settlement.reportHash) ||
      !out.events.some((e) => e.tx))
  )
    problem();
  if (out.measurement?.rawArtifact && out.measurement.rawArtifact !== JSON.stringify(out.measurement.artifact))
    problem();
  return out;
}
