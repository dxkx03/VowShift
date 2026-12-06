import test from "node:test";
import assert from "node:assert/strict";
import { createHostedWorker } from "../apps/hosted/worker.mjs";

const runId = "1796556185975-f1f1f1f1",
  url = "https://viewer.invalid",
  token = "private-test-capability-only";
const run = {
  id: runId,
  network: "Local test fixture",
  createdAt: "2026-12-06T10:00:00.000Z",
  status: "running",
  offers: [],
  events: [],
};
const call = (app, path, env, opts) => app.fetch(new Request(url + path, opts), env);
const upload = (data, authorized = true) => ({
  method: "PUT",
  headers: { "Content-Type": "application/json", ...(authorized ? { Authorization: "Bearer " + token } : {}) },
  body: JSON.stringify(data),
});
function memoryBucket() {
  const db = new Map();
  return {
    async list({ prefix }) {
      return {
        objects: [...db.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([key, v]) => ({ key, customMetadata: v.metadata })),
        truncated: false,
      };
    },
    async get(k) {
      const o = db.get(k);
      return o ? { etag: o.tag, json: async () => JSON.parse(o.data) } : null;
    },
    async put(key, data, options) {
      if (options.onlyIf instanceof Headers && db.has(key)) return null;
      if (options.onlyIf?.etagMatches && db.get(key)?.tag !== options.onlyIf.etagMatches) return null;
      db.set(key, { data, metadata: options.customMetadata, tag: crypto.randomUUID() });
      return { key };
    },
  };
}
test("hosted viewer serves static pages, read-only status and genuine build snapshots", async () => {
  const worker = createHostedWorker({
    assets: { "index.html": { data: "<main>evidence</main>" }, "studio.html": { data: "<main>studio</main>" } },
    seed: { ["runs/" + runId]: run },
  });
  for (const path of ["/", "/studio", "/studio/", "/index.html"]) assert.equal(await (await call(worker, path)).text(), "<main>studio</main>");
  for (const path of ["/evidence", "/deal/0x" + "5".repeat(64)]) assert.equal(await (await call(worker, path)).text(), "<main>evidence</main>");
  assert.equal((await (await call(worker, "/api/status")).json()).canRun, false);
  assert.equal((await (await call(worker, "/api/runs")).json())[0].evidenceSource, "recorded build snapshot");
  assert.equal((await call(worker, "/api/local-demo", {}, { method: "POST" })).status, 405);
  assert.equal((await call(worker, "/ingest/runs/" + runId, { INGEST_TOKEN: token }, upload(run))).status, 503);
  assert.equal((await call(worker, "/api/runs/" + runId + "/identities")).status, 404);
});
test("R2 snapshots require upload authorization and supersede bundled evidence; immutable receipts remain addressable", async () => {
  const seeded = { ...run, network: "Bundle fixture" },
    worker = createHostedWorker({ seed: { ["runs/" + runId]: seeded } });
  const env = { BUCKET: memoryBucket(), INGEST_TOKEN: token },
    path = "/ingest/runs/" + runId,
    api = "/api/runs/" + runId;
  assert.equal((await call(worker, path, env, upload(run, false))).status, 401);
  assert.equal((await call(worker, path, env, upload({ ...run, privateKey: "omitted" }))).status, 400);
  assert.equal(
    (await call(worker, path, env, upload({ ...run, network: "Bearer should-never-be-public" }))).status,
    400,
  );
  assert.equal(
    (
      await call(
        worker,
        path,
        env,
        upload({ ...run, contracts: { token: "0x" + "a".repeat(40), secret: "hidden" } }),
      )
    ).status,
    400,
  );
  assert.equal((await call(worker, path, env, upload({ ...run, id: "different" }))).status, 400);
  assert.equal((await call(worker, path, env, upload(run))).status, 201);
  assert.equal((await call(worker, path, env, upload(run))).status, 200);
  const tx = "0x" + "6".repeat(64),
    receipt = { hash: tx, status: 1, blockNumber: 9, logs: [] };
  const next = {
    ...run,
    events: [
      {
        title: "Fixture listing",
        detail: "Local test only",
        time: run.createdAt,
        kind: "transaction",
        tx,
        receipt,
        logs: [],
      },
    ],
  };
  assert.equal((await call(worker, path, env, upload(next))).status, 201);
  assert.equal((await call(worker, path, env, upload(run))).status, 409);
  const fetched = await (await call(worker, api, env)).json();
  assert.equal(fetched.evidenceSource, "uploaded snapshot");
  assert.equal(fetched.events.length, 1);
  assert.equal((await (await call(worker, api + "/receipt/" + tx, env)).json()).receipt.blockNumber, 9);
  assert.equal((await (await call(worker, "/api/runs", env)).json()).length, 1);
});
test("hosted ingestion size cap and raw artifact schema apply before persistence", async () => {
  const worker = createHostedWorker(),
    env = { BUCKET: memoryBucket(), INGEST_TOKEN: token },
    path = "/ingest/runs/" + runId;
  assert.equal(
    (await call(worker, path, env, upload({ ...run, network: "x".repeat(4 * 1024 * 1024) }))).status,
    413,
  );
  assert.equal(
    (
      await call(
        worker,
        path,
        env,
        upload({
          ...run,
          measurement: { rawArtifact: '{"version":1,"key":"oops"}', artifact: { version: 1 } },
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await call(
        worker,
        path,
        env,
        upload({
          ...run,
          measurement: { rawArtifact: '{"version":"private string","version":1}', artifact: { version: 1 } },
        }),
      )
    ).status,
    400,
  );
});

test("hosted discovery evidence preserves a changed RFQ and its restored selection", async () => {
  const worker = createHostedWorker(), env = { BUCKET: memoryBucket(), INGEST_TOKEN: token };
  const before = { endpoint: url + "/provider", resolverBlock: "100", slotId: "3", dealId: "0x" + "1".repeat(64),
    termsHash: "0x" + "2".repeat(64), price: "12000000", bond: "8000000" };
  const after = { ...before, endpoint: url + "/provider-v2", resolverBlock: "101", slotId: "4", dealId: "0x" + "3".repeat(64) };
  const proof = { runId, namespace: "test.eth", market: "0x" + "a".repeat(40), before, after,
    restored: { ...before, resolverBlock: "102" }, changeTransaction: "0x" + "4".repeat(64), restoreTransaction: "0x" + "5".repeat(64) };
  const path = "/ingest/discovery";
  assert.equal((await call(worker, path, env, upload(proof, false))).status, 401);
  assert.equal((await call(worker, path, env, upload({ ...proof, restored: after }))).status, 400);
  assert.equal((await call(worker, path, env, upload(proof))).status, 201);
  assert.deepEqual((await (await call(worker, "/api/status", env)).json()).discovery, proof);
});
