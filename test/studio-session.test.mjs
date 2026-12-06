import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  createMemoryStudioBucket,
  handleStudioRequest,
} from "../apps/hosted/studio-session.mjs";

const url = "https://capacity.example/api/studio/session";
const token = "12".repeat(32);
function visitor(env = { BUCKET: createMemoryStudioBucket() }, options = {}) {
  const call = (
    suffix = "",
    body,
    bearer = token,
    origin = "https://capacity.example",
  ) =>
    handleStudioRequest(
      new Request(url + suffix, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: "Bearer " + bearer,
          "content-type": "application/json",
          origin,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
      options,
    );
  return call;
}
async function expectJson(call, status = 200) {
  const response = await call;
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body).slice(0, 500));
  return body;
}
function timedVisitor(workMs) {
  let now = 10000;
  return visitor(undefined, {
    now: () => now,
    wait: async (ms) => {
      now += ms;
    },
    render: async ({ seed }) => {
      now += workMs;
      return new Uint8Array([137, 80, 78, 71, seed & 255]);
    },
  });
}

test("a live studio reservation moves credits and rendering access together and settles once", async () => {
  const call = timedVisitor(40);
  const { session: a } = await expectJson(
    call("", { scene: "orbit", seed: 1 }),
    201,
  );
  assert.deepEqual(a.balances, { A: 12, B: 24, provider: 12, escrow: 8 });
  assert.deepEqual(
    [a.targetFrameMs, a.targetFps, a.deadlineMs, a.queueDelayMs],
    [4000, 0.25, 4000, 4500],
  );
  assert.equal(
    (await expectJson(call("", { scene: "orbit", seed: 1 }))).session.id,
    a.id,
  );
  const preview = await expectJson(
    call("/render", { credential: a.credentials.A, index: 0 }),
  );
  assert.equal(preview.frame.index, 0);
  assert.equal(preview.session.frames.length, 0);
  await expectJson(call("/settle", {}), 409);
  const { session: b } = await expectJson(call("/transfer", {}));
  assert.deepEqual(b.balances, { A: 22, B: 14, provider: 12, escrow: 8 });
  assert.equal(
    (await expectJson(call("/transfer", {}))).session.credentials.B,
    b.credentials.B,
  );
  await expectJson(
    call("/render", { credential: a.credentials.A, index: 0 }),
    403,
  );
  await expectJson(
    call("/render", { credential: b.credentials.B, index: 2 }),
    409,
  );
  for (let index = 0; index < 4; index++) {
    const input = {
      credential: b.credentials.B,
      index,
      ...(index === 0 ? { profile: "congested" } : {}),
    };
    const { frame, session } = await expectJson(call("/render", input));
    assert.equal(frame.elapsedMs, index % 2 === 0 ? 40 : 4540);
    assert.equal(frame.onTime, index % 2 === 0);
    assert.equal(session.frames.length, index + 1);
    assert.deepEqual((await expectJson(call("/render", input))).frame, frame);
  }
  await expectJson(
    call("/render", { credential: b.credentials.A, index: 1 }),
    403,
  );
  await expectJson(
    call("/render", {
      credential: b.credentials.B,
      index: 0,
      profile: "standard",
    }),
    409,
  );
  const { session } = await expectJson(call("/settle", {}));
  assert.equal(session.phase, "settled");
  assert.deepEqual(session.balances, { A: 22, B: 20, provider: 14, escrow: 0 });
  assert.equal(session.settlement.payout, 6);
  assert.equal(session.settlement.refund, 2);
  assert.equal(session.settlement.qualityBps, 5000);
  assert.deepEqual((await expectJson(call("/settle", {}))).session, session);
  assert.deepEqual((await expectJson(call())).session, session);
});

test("default renderer returns a real PNG and preserves the exact original through a renderer change", async () => {
  const env = { BUCKET: createMemoryStudioBucket() };
  const call = visitor(env);
  await expectJson(call("", { scene: "prism", seed: 123 }), 201);
  const { session } = await expectJson(call("/transfer", {}));
  const { frame } = await expectJson(
    call("/render", { credential: session.credentials.B, index: 0 }),
  );
  const png = Buffer.from(frame.image.split(",")[1], "base64");
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 512);
  assert.equal(png.readUInt32BE(20), 320);
  assert.equal(createHash("sha256").update(png).digest("hex"), frame.sha256);
  const reopened = visitor(env, {
    render: () => {
      throw Error("A download must use the completed frame");
    },
  });
  const replay = await expectJson(
    reopened("/render", { credential: session.credentials.B, index: 0 }),
  );
  assert.deepEqual(replay.frame, frame);
  const retrieved = await reopened("/frame/0");
  assert.equal(retrieved.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await retrieved.arrayBuffer()), png);
  assert.equal(
    (await call("/frame/0", undefined, "88".repeat(32))).status,
    404,
  );
});

test("concurrent claims and renders commit a single shared outcome", async () => {
  const call = timedVisitor(20);
  const reserves = await Promise.all([call("", {}), call("", {})]);
  assert.deepEqual(reserves.map((r) => r.status).sort(), [200, 201]);
  const [a, b] = await Promise.all([
    expectJson(call("/transfer", {})),
    expectJson(call("/transfer", {})),
  ]);
  assert.deepEqual(a, b);
  const args = { credential: a.session.credentials.B, index: 0 };
  const [x, y] = await Promise.all([
    expectJson(call("/render", args)),
    expectJson(call("/render", args)),
  ]);
  assert.deepEqual(x, y);
  assert.equal(x.session.frames.length, 1);
});

test("validation, expiry and separate visitor access survive retries", async () => {
  let now = 0;
  const call = visitor(undefined, { now: () => now });
  await expectJson(call("", { scene: "other" }), 400);
  await expectJson(call("", { seed: 10000000 }), 400);
  await expectJson(call("", {}, "short"), 401);
  await expectJson(call("", {}, token, "https://unrelated.example"), 403);
  await expectJson(call("", { unexpected: "x".repeat(5000) }), 413);
  const { session } = await expectJson(call("", {}), 201);
  await expectJson(call("", { scene: "prism" }), 409);
  await expectJson(call("/render", { index: 0, credential: "other" }), 403);
  await expectJson(call("/frame/1"), 404);
  now = session.expiresAt;
  await expectJson(call(), 410);
});

test("high and low measured service yield the exact bond cap and the full refund", async () => {
  for (const [ms, payout, refund] of [
    [10, 0, 8],
    [4500, 8, 0],
  ]) {
    const call = timedVisitor(ms);
    await expectJson(call("", {}), 201);
    const { session } = await expectJson(call("/transfer", {}));
    for (let index = 0; index < 4; index++)
      await expectJson(
        call("/render", { credential: session.credentials.B, index }),
      );
    const result = (await expectJson(call("/settle", {}))).session.settlement;
    assert.equal(result.payout, payout);
    assert.equal(result.refund, refund);
  }
});

test("frame observations include artifact persistence and expose only the selected image to the visitor", async () => {
  let now = 1000;
  const backing = createMemoryStudioBucket();
  const env = {
    BUCKET: {
      get: (key) => backing.get(key),
      put: async (key, value, condition) => {
        if (key.endsWith("/frame-0")) now += 4050;
        return backing.put(key, value, condition);
      },
    },
  };
  const call = visitor(env, {
    now: () => now,
    render: async () => new Uint8Array([10, 20, 30]),
  });
  await expectJson(call("", {}), 201);
  const { session } = await expectJson(call("/transfer", {}));
  const { frame } = await expectJson(
    call("/render", { credential: session.credentials.B, index: 0 }),
  );
  assert.equal(frame.elapsedMs, 4050);
  assert.equal(frame.onTime, false);
  const restored = (await expectJson(call())).session;
  assert.equal(restored.frames[0].image, undefined);
  assert.equal(restored.frames[0].sha256, frame.sha256);
});

test("two independent visitors can complete a private, single-sale handoff", async () => {
  const shared = { BUCKET: createMemoryStudioBucket() };
  const seller = visitor(shared),
    buyer = visitor(shared);
  const a = (await expectJson(seller("", { scene: "dune", seed: 243 }), 201))
    .session;
  const offer = await expectJson(seller("/invite", {}));
  assert.equal(offer.session.handoff, "invited");
  assert.equal(offer.session.role, "operator");
  const invitation = offer.invitation;
  assert.equal(
    (await expectJson(seller("/invite", {}))).invitation,
    invitation,
  );
  const info = (await expectJson(buyer("/invite", undefined, invitation)))
    .offer;
  assert.equal(info.id, a.id);
  assert.equal(info.available, true);
  assert.equal(info.resalePrice, 10);
  assert.equal(info.credentials, undefined);
  await expectJson(buyer("", undefined, invitation), 401);
  const buyerSecret = invitation.slice(0, 5) + "11".repeat(32);
  const rivalSecret = invitation.slice(0, 5) + "22".repeat(32);
  const attempts = await Promise.all([
    buyer("/accept", { invitation }, buyerSecret),
    buyer("/accept", { invitation }, rivalSecret),
  ]);
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 409]);
  const winner = attempts[0].status === 200 ? buyerSecret : rivalSecret;
  const loser = winner === buyerSecret ? rivalSecret : buyerSecret;
  const joined = (await expectJson(buyer("/accept", { invitation }, winner)))
    .session;
  assert.equal(joined.role, "buyer");
  assert.equal(joined.handoff, "accepted");
  assert.equal(joined.credentials.A, undefined);
  assert.ok(joined.credentials.B);
  assert.deepEqual(joined.balances, { A: 22, B: 14, provider: 12, escrow: 8 });
  await expectJson(buyer("", undefined, loser), 404);
  assert.equal(
    (await expectJson(buyer("/invite", undefined, invitation))).offer.available,
    false,
  );
  const sold = (await expectJson(seller())).session;
  assert.equal(sold.role, "seller");
  assert.deepEqual(sold.credentials, { A: a.credentials.A });
  assert.equal(
    (await expectJson(seller("", { scene: "dune", seed: 243 }))).session
      .credentials.B,
    undefined,
  );
  await expectJson(
    seller("/render", { credential: a.credentials.A, index: 0 }),
    403,
  );
  await expectJson(
    seller("/render", { credential: joined.credentials.B, index: 0 }),
    403,
  );
  await expectJson(seller("/transfer", {}), 403);
  await expectJson(seller("/settle", {}), 403);
  for (let index = 0; index < 4; index++) {
    const rendered = await expectJson(
      buyer("/render", { credential: joined.credentials.B, index }, winner),
    );
    assert.deepEqual(Object.keys(rendered.session.credentials), ["B"]);
    assert.ok(rendered.frame.image.startsWith("data:image/png;base64,"));
  }
  const paid = (await expectJson(buyer("/settle", {}, winner))).session;
  assert.equal(paid.phase, "settled");
  assert.equal(paid.settlement.payout + paid.settlement.refund, 8);
  assert.deepEqual(
    (await expectJson(seller())).session.settlement,
    paid.settlement,
  );
  assert.equal(
    (await seller("/frame/3")).headers.get("content-type"),
    "image/png",
  );
  await expectJson(seller("/settle", {}), 403);
});

test("a solo transfer cancels an unclaimed private offer", async () => {
  const call = visitor();
  await expectJson(call("", {}), 201);
  const { invitation } = await expectJson(call("/invite", {}));
  const { session } = await expectJson(call("/transfer", {}));
  assert.equal(session.role, "operator");
  assert.equal(session.handoff, "none");
  assert.ok(session.credentials.B);
  await expectJson(call("/invite", undefined, invitation), 404);
  await expectJson(
    call("/accept", { invitation }, invitation.slice(0, 5) + "12".repeat(32)),
    404,
  );
});

test("an existing 500ms reservation continues to use its original two-fps target and 650ms queue", async () => {
  const bucket = createMemoryStudioBucket();
  let now = 1000;
  const env = { BUCKET: bucket };
  const call = visitor(env, {
    now: () => now,
    wait: async (delay) => {
      now += delay;
    },
    render: async () => {
      now += 300;
      return new Uint8Array([12]);
    },
  });
  await expectJson(call("", { profile: "congested" }), 201);
  const key =
    "capacity-rights/studio/v1/" +
    createHash("sha256").update(token).digest("hex").slice(0, 4) +
    ".json";
  const record = await (await bucket.get(key)).json();
  record.session.targetFps = 2;
  record.session.deadlineMs = 500;
  delete record.session.targetFrameMs;
  delete record.session.queueDelayMs;
  await bucket.put(key, JSON.stringify(record));
  const { session } = await expectJson(call("/transfer", {}));
  assert.deepEqual(
    [
      session.deadlineMs,
      session.targetFrameMs,
      session.targetFps,
      session.queueDelayMs,
    ],
    [500, 500, 2, 650],
  );
  for (let index = 0; index < 4; index++) {
    const { frame } = await expectJson(
      call("/render", { credential: session.credentials.B, index }),
    );
    assert.equal(frame.elapsedMs, index % 2 === 0 ? 300 : 950);
    assert.equal(frame.onTime, index % 2 === 0);
  }
  const receipt = (await expectJson(call("/settle", {}))).session.settlement;
  assert.equal(receipt.qualityBps, 4000);
  assert.equal(receipt.payout, 7.2);
  assert.equal(receipt.refund, 0.8);
});
