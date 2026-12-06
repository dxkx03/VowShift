import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ServiceError } from "../services/provider/errors.mjs";
import test from "node:test";
import {
  createMemoryStudioBucket,
  handleStudioRequest,
} from "../apps/hosted/studio-session.mjs";

const url = "https://capacity.example/api/studio/session";
const token = "12".repeat(32);
const testProvider = { name: "provider.example.eth", address: "0x" + "3".repeat(40), blockNumber: 91 };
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

test("a reserved view stays fixed on the invitation, proof, and every resold frame", async () => {
  const rendered = [];
  const call = visitor(undefined, { render: async ({ seed, view }) => {
    rendered.push({ seed, view });
    return new Uint8Array([137, 80, 78, 71, seed & 255]);
  }});
  for (const view of [null, {}, { yaw:2 }, { yaw:-1, pitch:0 }, { yaw:359, pitch:360 },
    { yaw:0.5, pitch:0 }, { yaw:0, pitch:0, roll:0 }]) {
    await expectJson(call("", { view }), 400);
  }
  const view = { yaw:285, pitch:80 }, terms = { scene:"prism", seed:65534, view };
  const {session:a} = await expectJson(call("",terms),201);
  assert.deepEqual(a.view,view);
  await expectJson(call("",{ ...terms, view:undefined }),409);
  await expectJson(call("",{ ...terms, view:{ yaw:285,pitch:90 } }),409);
  await expectJson(call("",{ ...terms, view:{ pitch:80,yaw:285 } }));
  await expectJson(call("/render",{ credential:a.credentials.A,index:0 }));
  const {invitation} = await expectJson(call("/invite",{}));
  assert.deepEqual((await expectJson(call("/invite",undefined,invitation))).offer.view,view);
  const buyer = invitation.slice(0,5)+"22".repeat(32);
  const {session:b} = await expectJson(call("/accept",{ invitation },buyer));
  assert.deepEqual(b.view,view);
  for (let index=0;index<4;index++) {
    await expectJson(call("/render",{ credential:b.credentials.B,index },buyer));
  }
  assert.deepEqual(rendered, [65534,65534,65535,0,1].map(seed=>({seed,view})));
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
  assert.equal(info.totalFrames, a.totalFrames);
  assert.equal(info.providerIdentity, undefined);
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

// Model confirmed Sepolia receipts separately from R2 so the tests can interrupt
// the bridge after confirmation and independently count token-moving operations.
function receiptFixture(expiresAt = Date.now() + 45 * 60_000) {
  const chain = new Map(),
    ops = [],
    blocked = new Set(),
    holderChecks = [];
  const address = (c) => "0x" + c.repeat(40);
  const hash = (c) => "0x" + c.repeat(64);
  function submit(slotKey, action, tag, frames) {
    const receipts = chain.get(slotKey) ?? {};
    if (blocked.has(action)) {
      const err = new ServiceError(202, "Pending block");
      err.hash = hash("f");
      err.retryAfter = 4;
      throw err;
    }
    if (receipts[action]) return receipts[action];
    if (action === "resell") assert.ok(receipts.reserve);
    if (action === "settle") assert.ok(receipts.resell);
    ops.push({ action, tag, frames, slotKey });
    const receipt = {
      state: "confirmed",
      action,
      slotKey,
      chainId: 11155111,
      expiresAt,
      market: address("1"),
      token: address("2"),
      provider: address("3"),
      relayer: address("4"),
      verifier: address("5"),
      buyerA: address("a"),
      buyerB: address("b"),
      holder: address(action === "reserve" ? "a" : "b"),
      hash: hash(String(ops.length)),
      blockHash: hash("9"),
      blockNumber: 100 + ops.length,
      marketTokenBalance: 216,
      balances: { A: 12, B: 0, provider: 500, escrow: 8 },
    };
    if (action === "resell")
      receipt.balances = { A: 22, B: 14, provider: 500, escrow: 8 };
    if (action === "settle") {
      Object.assign(receipt, {
        qualityBps: 5000,
        payout: 6,
        refund: 2,
        artifactCommitment: hash("a"),
        balances: { A: 22, B: 20, provider: 502, escrow: 0 },
      });
    }
    receipts[action] = receipt;
    chain.set(slotKey, receipts);
    return receipt;
  }
  const gateway = {
    reserve: (slotKey) => submit(slotKey, "reserve"),
    resell: (slotKey, tag) => submit(slotKey, "resell", tag),
    settle: (slotKey, frames, tag) => submit(slotKey, "settle", tag, frames),
    assertHolder(slotKey, role, tag) {
      holderChecks.push({ slotKey, role, tag });
      const r = chain.get(slotKey);
      if (!r || r.settle || role !== (r.resell ? "B" : "A"))
        throw new ServiceError(403, "Sepolia rejected that holder.");
      return address(role === "B" ? "b" : "a");
    },
  };
  return { gateway, ops, blocked, holderChecks };
}

test("Sepolia waits for receipts, serializes competing buyers, checks the holder and settles persisted observations", async () => {
  let now = 1000;
  const minedExpiry = now + 2_714_000;
  const { gateway, ops, blocked, holderChecks } = receiptFixture(minedExpiry);
  const call = visitor(undefined, {
    chain: gateway,
    resolveProvider: async () => testProvider,
    now: () => now,
    wait: async (ms) => {
      now += ms;
    },
    render: async ({ seed }) => {
      now += 30;
      return new Uint8Array([10, seed & 255]);
    },
  });
  const settings = {
    network: "sepolia",
    scene: "orbit",
    seed: 45,
    profile: "congested",
  };
  blocked.add("reserve");
  const reserving = await expectJson(call("", settings), 202);
  assert.equal(reserving.session, undefined);
  assert.equal(reserving.pending.resumePath, "");
  assert.match(reserving.pending.hash, /^0x[\da-f]{64}$/);
  blocked.clear();
  const a = (await expectJson(call())).session;
  assert.equal(a.network, "sepolia");
  assert.equal(a.unit, "RSC");
  assert.equal(a.expiresAt, minedExpiry);
  assert.equal(a.chain.transactions.reserve.hash, "0x" + "1".repeat(64));
  assert.deepEqual(a.balances, { A: 12, B: 0, provider: 500, escrow: 8 });
  await expectJson(call("", { ...settings, network: "studio" }), 409);
  await expectJson(call("/render", { index: 0, credential: a.credentials.A }));
  const { invitation } = await expectJson(call("/invite", {}));
  const info = (await expectJson(call("/invite", undefined, invitation))).offer;
  assert.deepEqual(info.providerIdentity, a.chain.providerIdentity);
  assert.equal(info.providerIdentity.blockNumber, testProvider.blockNumber);
  assert.equal(info.totalFrames, a.totalFrames);
  assert.equal(info.credentials, undefined);
  const key = invitation.slice(0, 5) + "55".repeat(32),
    rival = invitation.slice(0, 5) + "66".repeat(32);
  blocked.add("resell");
  const accepting = await expectJson(call("/accept", { invitation }, key), 202);
  assert.equal(accepting.pending.resumePath, "/accept");
  await expectJson(call("/accept", { invitation }, rival), 409);
  await expectJson(call("/transfer", {}), 409);
  assert.equal((await expectJson(call(), 202)).pending.resumePath, null);
  blocked.clear();
  const b = (await expectJson(call("", undefined, key))).session;
  assert.equal(b.role, "buyer");
  assert.equal(b.credentials.A, undefined);
  assert.equal(b.chain.holder, b.chain.buyerB);
  await expectJson(
    call("/render", { credential: a.credentials.A, index: 0 }),
    403,
  );
  assert.equal(holderChecks.at(-1).role, "A");
  for (let i = 0; i < 4; i++)
    await expectJson(
      call("/render", { credential: b.credentials.B, index: i }, key),
    );
  assert.equal(holderChecks.filter((c) => c.role === "B").length, 4);
  blocked.add("settle");
  assert.equal(
    (await expectJson(call("/settle", {}, key), 202)).pending.action,
    "settle",
  );
  assert.equal((await expectJson(call(), 202)).pending.resumePath, null);
  blocked.clear();
  const paid = (await expectJson(call("/settle", {}, key))).session;
  assert.deepEqual(
    ops.map((o) => o.action),
    ["reserve", "resell", "settle"],
  );
  assert.equal(ops[1].tag, ops[2].tag);
  assert.deepEqual(
    ops[2].frames.map((f) => [f.elapsedMs, f.sha256]),
    paid.frames.map((f) => [f.elapsedMs, f.sha256]),
  );
  assert.deepEqual(paid.balances, { A: 22, B: 20, provider: 502, escrow: 0 });
  assert.equal(paid.settlement.payout, 6);
  assert.deepEqual(paid.chain.providerIdentity, testProvider);
  assert.equal(paid.settlement.refund, 2);
  assert.equal(paid.settlement.artifactCommitment, "0x" + "a".repeat(64));
  assert.deepEqual(Object.keys(paid.chain.transactions), [
    "reserve",
    "resell",
    "settle",
  ]);
  const replay = (await expectJson(call("/settle", {}, key))).session;
  assert.deepEqual(replay, paid);
  assert.equal(ops.length, 3);
});

test("a new reservation waits for a matching ENS provider before sending any transaction", async () => {
  const { gateway, ops } = receiptFixture();
  let matches = false, resolutions = 0;
  const call = visitor(undefined, {
    chain: gateway,
    resolveProvider: async () => {
      resolutions++;
      if (!matches) throw new ServiceError(409, "ENS provider mismatch");
      return testProvider;
    },
  });
  await expectJson(call("", {network:"sepolia"}), 409);
  assert.equal(ops.length, 0);
  matches = true;
  const reserved = await expectJson(call("", {network:"sepolia"}), 201);
  assert.deepEqual(reserved.session.chain.providerIdentity, testProvider);
  const restored = await expectJson(call());
  assert.deepEqual(restored.session.chain.providerIdentity, testProvider);
  assert.equal(ops.length, 1);
  assert.equal(resolutions, 2);
});

test("an integrated reservation pins one paid quote before requesting its governed bond", async () => {
  const { gateway, ops } = receiptFixture();
  const treasury = "0x" + "7".repeat(40), market = "0x" + "1".repeat(40);
  const env = { BUCKET:createMemoryStudioBucket(), STUDIO_GOVERNED_CONFIG:JSON.stringify({version:2,market,treasury}) };
  const commitment = "0x" + "8".repeat(64), view = { yaw:270, pitch:10 };
  let lookups = 0, payments = 0, unavailable = true, preflights = 0;
  const call = visitor(env, {
    chain: { ...gateway, preflightReserve:async () => { preflights++; }, reserve: async (slot, quote) => {
      assert.equal(quote.slotKey, slot);
      if (unavailable) throw new ServiceError(503, "Awaiting the treasury");
      const receipt = await gateway.reserve(slot);
      return { ...receipt, governance:{ account:treasury, hash:receipt.hash, blockNumber:receipt.blockNumber,
        quoteCommitment:commitment, amount:8 } };
    }},
    resolveProvider: async () => { lookups++; return testProvider; },
    ensureQuote: async (_env, request) => {
      payments++;
      assert.equal(request.scene, "dune"); assert.equal(request.market, market);
      assert.deepEqual(request.providerIdentity, testProvider);
      assert.deepEqual(request.view, view);
      return {state:"confirmed",slotKey:request.slotKey,commitment,transactionId:"0.0.1@3.000000001",amountTinybar:"1000000",
        quote:{scene:request.scene,seed:request.seed,view:request.view}};
    },
  });
  const body = { network:"sepolia", scene:"dune", seed:3, view };
  assert.equal((await expectJson(call("",body), 202)).pending.stage, "quote");
  assert.equal(payments, 0);
  await expectJson(call("",{ ...body, view:undefined }),409);
  const paid = await expectJson(call(), 202);
  assert.equal(paid.pending.stage, "bond");
  const failed = await expectJson(call("",body), 503);
  assert.deepEqual(failed.pending.chain.quote, paid.pending.chain.quote);
  unavailable = false;
  const result = (await expectJson(call("",body), 201)).session;
  assert.equal(result.chain.governance.quoteCommitment, result.chain.quote.commitment);
  assert.deepEqual((await expectJson(call())).session.chain, result.chain);
  assert.deepEqual([lookups,payments,preflights,ops.length], [1,1,1,1]);
});

test("Vowshift reservations and pre-existing slots each resume on their issuing market and signing accounts", async () => {
  const config = digit => ({market:"0x"+digit.repeat(40), treasury:"0x"+"9".repeat(40), version:2});
  const first = config("1"), governed = config("2"), vowshift = config("3");
  const env = {
    BUCKET:createMemoryStudioBucket(), STUDIO_CHAIN_CONFIG:JSON.stringify({...first, version:1}), STUDIO_RELAYER_KEY:"first",
    STUDIO_GOVERNED_RELAYER_KEY:"governed", STUDIO_FUNDING_KEY:"governed funding",
    STUDIO_VOWSHIFT_RELAYER_KEY:"vowshift", STUDIO_VOWSHIFT_FUNDING_KEY:"vowshift funding",
  };
  const body = {network:"sepolia",scene:"orbit",seed:0};
  const slots = new Map();
  const call = visitor(env,{
    resolveProvider:async () => testProvider,
    ensureQuote:async (_,r) => ({state:"confirmed",slotKey:r.slotKey,amountTinybar:"1000000",commitment:"0x"+"8".repeat(64),
      quote:{scene:r.scene,seed:r.seed}}),
    createChain(bindings) {
      const {market, treasury} = JSON.parse(bindings.STUDIO_CHAIN_CONFIG);
      const relayer = bindings.STUDIO_RELAYER_KEY;
      const expected = new Map([[first.market,"first"],[governed.market,"governed"],[vowshift.market,"vowshift"]]).get(market);
      assert.equal(relayer,expected);
      if (market !== first.market) assert.equal(bindings.STUDIO_FUNDING_KEY,expected+" funding");
      const receipt = (action,slotKey) => ({
        state:"confirmed",action,slotKey,chainId:11155111,market,hash:"0x"+"2".repeat(64),blockHash:"0x"+"3".repeat(64),
        blockNumber:100,balances:{A:12,B:0,provider:500,escrow:8},
      });
      return {
        preflightReserve:async () => {},
        reserve(slot,quote) {
          slots.set(slot,market);
          const result = receipt("reserve",slot);
          if (quote) result.governance = {account:treasury,hash:result.hash,amount:8,quoteCommitment:quote.commitment};
          return result;
        },
        resell(slot) {
          assert.equal(slots.get(slot),market);
          return receipt("resell",slot);
        },
      };
    },
  });
  const a="a1".repeat(32), b="b2".repeat(32), c="c3".repeat(32);
  await expectJson(call("",body,a),201);
  env.STUDIO_GOVERNED_CONFIG=JSON.stringify(governed);
  await expectJson(call("",body,b),202);
  // Reconfigure while the governed slot is still awaiting its quote.
  env.STUDIO_VOWSHIFT_CONFIG=JSON.stringify(vowshift);
  await expectJson(call("",body,c),202);
  for (const [buyer,market] of [[b,governed.market],[c,vowshift.market]]) {
    await expectJson(call("",undefined,buyer),202);
    assert.equal((await expectJson(call("",undefined,buyer))).session.chain.market,market);
  }
  for (const [buyer,market] of [[a,first.market],[b,governed.market],[c,vowshift.market]]) {
    const sold = await expectJson(call("/transfer",{},buyer));
    assert.equal(sold.session.chain.market,market);
    assert.equal(sold.session.holder,"B");
  }
});

test("a Sepolia transfer recovers its mined receipt when saving the confirmed session fails", async () => {
  const backing = createMemoryStudioBucket(),
    { gateway, ops } = receiptFixture();
  let interrupt = true;
  const env = {
    BUCKET: {
      get: (key) => backing.get(key),
      put: (key, value, condition) => {
        if (
          interrupt &&
          JSON.parse(value)?.session?.chain?.transactions?.resell
        ) {
          interrupt = false;
          throw new Error("Interrupted after mining");
        }
        return backing.put(key, value, condition);
      },
    },
  };
  const call = visitor(env, { chain: gateway, resolveProvider: async () => testProvider });
  await expectJson(call("", { network: "sepolia" }), 201);
  await expectJson(call("/transfer", {}), 503);
  assert.deepEqual(
    ops.map((o) => o.action),
    ["reserve", "resell"],
  );
  const result = (await expectJson(call("/transfer", {}))).session;
  assert.equal(result.holder, "B");
  assert.equal(result.chain.transactions.resell.blockNumber, 102);
  assert.deepEqual(
    ops.map((o) => o.action),
    ["reserve", "resell"],
  );
});
