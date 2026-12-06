import {
  renderStudioFrame,
  STUDIO_SCENES,
} from "../../services/provider/studio-render.mjs";
import { ServiceError } from "../../services/provider/errors.mjs";
import { resolveStudioProvider } from "./sponsor-ens.mjs";
import { currentStudioDeployment, studioDeploymentEnv } from "./studio-network.mjs";
import { normalizeStudioView, sameStudioView } from "./studio-view.mjs";

const prefix = "/api/studio/session";
const lifetimeMs = 45 * 60 * 1000;
const totalFrames = 4;
const deliveryTerms = Object.freeze({
  deadlineMs: 4000,
  targetFrameMs: 4000,
  targetFps: 0.25,
  queueDelayMs: 4500,
});
const dimensions = { width: 512, height: 320 };
const profiles = ["standard", "congested"];
const tokenPattern = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();
const headers = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};
const send = (data, status = 200) => Response.json(data, { status, headers });

function requireValue(condition, status, message) {
  if (!condition) throw new ServiceError(status, message);
}
function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function digest(bytes) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}
function secret() {
  return hex(crypto.getRandomValues(new Uint8Array(24)));
}
function sameKeys(object, allowed) {
  requireValue(
    Object.keys(object).every((field) => allowed.includes(field)),
    400,
    "Unrecognized studio request field.",
  );
}
async function readBody(request) {
  requireValue(
    request.headers.get("content-type")?.split(";")[0] === "application/json",
    415,
    "Send a JSON studio request.",
  );
  const reader = request.body?.getReader();
  requireValue(reader, 400, "Send a JSON object.");
  const chunks = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 1024) {
      await reader.cancel();
      throw new ServiceError(413, "Studio request exceeds 1 KB.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  try {
    const result = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );
    if (result && typeof result === "object" && !Array.isArray(result))
      return result;
  } catch {
    /* Report malformed payloads in the public API format. */
  }
  throw new ServiceError(400, "Send a valid JSON object.");
}
function renderSettings(input) {
  sameKeys(input, ["scene", "seed", "profile", "network", "view"]);
  const {
    scene = "orbit",
    seed = 1,
    profile = "standard",
    network = "studio",
  } = input;
  requireValue(
    ["studio", "sepolia"].includes(network),
    400,
    "Choose studio credits or Ethereum Sepolia.",
  );
  requireValue(
    STUDIO_SCENES.includes(scene) && profiles.includes(profile),
    400,
    "Choose a supported scene and delivery profile.",
  );
  requireValue(
    Number.isInteger(seed) && seed >= 0 && seed <= 65535,
    400,
    "Use a scene seed from 0 to 65535.",
  );
  const view = normalizeStudioView(input.view);
  return { scene, seed, profile, network, ...(view && { view }) };
}
function createSession(settings, now) {
  return {
    id: crypto.randomUUID(),
    ...settings,
    phase: "reserved",
    holder: "A",
    createdAt: now,
    expiresAt: now + lifetimeMs,
    unit: settings.network === "sepolia" ? "RSC" : "studio credits",
    price: 12,
    resalePrice: 10,
    bond: 8,
    ...deliveryTerms,
    totalFrames,
    balances:
      settings.network === "sepolia"
        ? null
        : { A: 12, B: 24, provider: 12, escrow: 8 },
    credentials: { A: secret() },
    frames: [],
    preview: null,
    settlement: null,
  };
}

function transferToBuyer(session) {
  session.holder = "B";
  session.phase = "transferred";
  session.credentials.B = secret();
  if (session.network !== "sepolia") {
    session.balances.A += session.resalePrice;
    session.balances.B -= session.resalePrice;
  }
}

// A shared offer grants its reader the right to accept once. Only the accepting browser
// knows the new buyer bearer. A session view never exposes the other browser's credential.
function sessionView(record, buyer) {
  const { session, buyerFingerprint, invitation } = record;
  const role = !buyerFingerprint ? "operator" : buyer ? "buyer" : "seller";
  const credentials =
    role === "operator"
      ? session.credentials
      : buyer
        ? { B: session.credentials.B }
        : { A: session.credentials.A };
  return {
    ...session,
    credentials,
    role,
    handoff: buyerFingerprint ? "accepted" : invitation ? "invited" : "none",
  };
}
function invitationOffer(session) {
  const identity = session.chain?.providerIdentity;
  const {
    id,
    scene,
    seed,
    profile,
    price,
    resalePrice,
    bond,
    expiresAt,
    holder,
    targetFrameMs,
    targetFps,
    deadlineMs,
    queueDelayMs,
  } = session;
  return {
    id,
    scene,
    seed,
    view: session.view,
    totalFrames: session.totalFrames,
    ...(identity && { providerIdentity: { name: identity.name, address: identity.address, blockNumber: identity.blockNumber } }),
    profile,
    price,
    resalePrice,
    bond,
    expiresAt,
    targetFrameMs,
    targetFps,
    deadlineMs,
    queueDelayMs,
    available: holder === "A",
    network: session.network ?? "studio",
  };
}

// The exact rational form keeps the final credit amount consistent with the escrow's floor and cap.
function settle(session, receipt) {
  const onTime = session.frames.filter((frame) => frame.onTime).length;
  const elapsedMs = session.frames.reduce(
    (sum, frame) => sum + frame.elapsedMs,
    0,
  );
  session.phase = "settled";
  session.settlement = {
    onTime,
    totalFrames: session.totalFrames,
    elapsedMs,
    measuredFps:
      Math.round((session.frames.length * 1_000_000) / elapsedMs) / 1000,
  };
  if (receipt) {
    const { payout, refund, qualityBps, artifactCommitment } = receipt;
    requireValue(
      [payout, refund, qualityBps].every(Number.isFinite) &&
        /^0x[\da-f]{64}$/i.test(artifactCommitment),
      503,
      "The Sepolia settlement amounts are unavailable.",
    );
    Object.assign(session.settlement, {
      payout,
      refund,
      qualityBps,
      artifactCommitment,
    });
    return;
  }
  const maximum = BigInt(elapsedMs);
  const jobs = BigInt(session.frames.length);
  const completed = jobs * BigInt(session.targetFrameMs);
  const delivered =
    (completed < maximum ? completed : maximum) * BigInt(onTime);
  const denominator = maximum * jobs;
  const amount =
    (BigInt(session.price * 1_000_000) * (denominator - delivered)) /
    denominator;
  const payout = Math.min(Number(amount) / 1_000_000, session.bond);
  const refund = Math.round((session.bond - payout) * 1_000_000) / 1_000_000;
  session.balances.B =
    Math.round((session.balances.B + payout) * 1_000_000) / 1_000_000;
  session.balances.provider =
    Math.round((session.balances.provider + refund) * 1_000_000) / 1_000_000;
  session.balances.escrow = 0;
  Object.assign(session.settlement, {
    payout,
    refund,
    qualityBps: Number((delivered * 10000n) / denominator),
  });
}

function pendingState({ intent, session }, canResume) {
  return {
    network: "sepolia",
    pending: {
      action: intent.action,
      hash: intent.hash ?? null,
      retryAfter: intent.retryAfter ?? 4,
      resumePath: canResume ? intent.path : null,
      ...(session.chain?.version === 2 && intent.action === "reserve"
        ? { stage: intent.stage, chain: session.chain }
        : {}),
    },
  };
}

// An intent is recorded before broadcasting. Both a retry of the original action and
// an authenticated reload can recover the very same receipt, even on another Worker.
async function executeIntent(gateway, record) {
  const { session, intent } = record;
  const slot = session.chain.slotKey;
  if (intent.action === "reserve") return gateway.reserve(slot, session.chain.quote);
  if (intent.action === "resell")
    return gateway.resell(slot, intent.buyerFingerprint ?? "solo");
  return gateway.settle(
    slot,
    session.frames,
    record.buyerFingerprint ?? "solo",
  );
}

function applyReceipt(record, receipt) {
  const { session, intent } = record;
  requireValue(
    receipt?.state === "confirmed" &&
      receipt.action === intent.action &&
      receipt.chainId === 11155111 &&
      receipt.slotKey === session.chain.slotKey &&
      /^0x[\da-f]{64}$/i.test(receipt.hash) &&
      /^0x[\da-f]{64}$/i.test(receipt.blockHash) &&
      Number.isSafeInteger(receipt.blockNumber) &&
      receipt.blockNumber > 0 &&
      ["A", "B", "provider", "escrow"].every((role) =>
        Number.isFinite(receipt.balances?.[role]),
      ),
    503,
    "The Sepolia receipt has not been verified. Retry this operation.",
  );
  if (intent.action === "resell") {
    transferToBuyer(session);
    if (intent.buyerFingerprint)
      record.buyerFingerprint = intent.buyerFingerprint;
    else delete record.invitation;
  } else if (intent.action === "settle") {
    settle(session, receipt);
  } else if (session.chain.version === 2) {
    const governed = receipt.governance;
    requireValue(governed && governed.hash === receipt.hash && governed.amount === 8 &&
      governed.account.toLowerCase() === session.chain.treasury.toLowerCase() &&
      governed.quoteCommitment === session.chain.quote.commitment, 503,
      "The reservation is awaiting verification of its treasury funding and paid quote.");
    session.chain.governance = governed;
  }
  if (Number.isSafeInteger(receipt.expiresAt))
    session.expiresAt = receipt.expiresAt;
  const tx = {
    hash: receipt.hash,
    blockNumber: receipt.blockNumber,
    blockHash: receipt.blockHash,
  };
  for (const key of [
    "market",
    "token",
    "relayer",
    "verifier",
    "provider",
    "buyerA",
    "buyerB",
    "holder",
    "marketTokenBalance",
  ]) {
    if (receipt[key] !== undefined) session.chain[key] = receipt[key];
  }
  session.chain.transactions[intent.action] = tx;
  session.balances = receipt.balances;
  delete record.intent;
}
function decodeBase64(value) {
  return Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0));
}
function base64(bytes) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 8192)
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return btoa(binary);
}

// This adapter is used by the local server. The hosted API uses the same compare-and-swap operations on R2.
export function createMemoryStudioBucket() {
  const items = new Map();
  return {
    async get(key) {
      return items.get(key) ?? null;
    },
    async put(key, value, { onlyIf } = {}) {
      const prior = items.get(key);
      if (
        (onlyIf?.etagDoesNotMatch === "*" && prior) ||
        (onlyIf?.etagMatches && prior?.etag !== onlyIf.etagMatches)
      )
        return null;
      const item = {
        etag: crypto.randomUUID(),
        json: async () => JSON.parse(value),
      };
      items.set(key, item);
      return item;
    },
  };
}

export async function handleStudioRequest(request, env = {}, options = {}) {
  const url = new URL(request.url);
  if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/"))
    return null;
  const route = url.pathname.slice(prefix.length);
  const frameRead = /^\/frame\/(preview|[0-3])$/.exec(route);
  try {
    requireValue(
      !route ||
        frameRead ||
        ["/transfer", "/render", "/settle", "/invite", "/accept"].includes(
          route,
        ),
      404,
      "Unknown studio operation.",
    );
    const method = request.method;
    const readInvite = route === "/invite" && method === "GET";
    const accepting = route === "/accept";
    const creating = method === "POST" && !route;
    requireValue(
      frameRead
        ? method === "GET"
        : readInvite || !route
          ? ["POST", "GET"].includes(method)
          : method === "POST",
      405,
      "Unsupported studio method.",
    );
    const origin = request.headers.get("origin");
    requireValue(
      !origin || origin === url.origin,
      403,
      "Use the same origin as the studio.",
    );
    const token = request.headers
      .get("authorization")
      ?.match(/^Bearer (.+)$/)?.[1];
    const ownerKey = tokenPattern.test(token || "");
    const scoped = /^([a-f0-9]{4})\.([a-f0-9]{48}|[a-f0-9]{64})$/.exec(
      token || "",
    );
    const buyerKey = scoped?.[2].length === 64;
    const inviteKey = scoped?.[2].length === 48;
    const validKey = readInvite
      ? inviteKey
      : accepting
        ? buyerKey
        : creating
          ? ownerKey
          : ownerKey || buyerKey;
    requireValue(
      validKey,
      401,
      "A valid studio capability is required for this action.",
    );
    requireValue(
      env.BUCKET,
      503,
      "Session storage is temporarily unavailable.",
    );
    const fingerprint = await digest(encoder.encode(token));
    // A fixed key space recycles expired sessions, including sessions abandoned before transfer.
    // A collision with a live visitor cannot replace or disclose that visitor's state.
    const partition = scoped?.[1] ?? fingerprint.slice(0, 4);
    const key = "capacity-rights/studio/v1/" + partition + ".json";
    const input = method === "POST" ? await readBody(request) : null;
    if (accepting) {
      sameKeys(input, ["invitation"]);
      requireValue(
        typeof input.invitation === "string" &&
          /^[a-f0-9]{4}\.[a-f0-9]{48}$/.test(input.invitation) &&
          input.invitation.startsWith(partition + "."),
        400,
        "Invalid invitation.",
      );
    }
    const settings = creating ? renderSettings(input) : null;
    const now = options.now ?? Date.now;
    const render = options.render ?? renderStudioFrame;
    const wait =
      options.wait ??
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    let chainGateway = options.chain;
    async function gateway(session) {
      if (!chainGateway) {
        const createStudioChain = options.createChain ?? (await import("./studio-chain.mjs")).createStudioChain;
        const selected = studioDeploymentEnv(env, session.chain);
        const config = typeof selected.STUDIO_CHAIN_CONFIG === "string" ? JSON.parse(selected.STUDIO_CHAIN_CONFIG) : selected.STUDIO_CHAIN_CONFIG;
        requireValue(!session.chain.market || session.chain.market.toLowerCase() === config?.market?.toLowerCase(),
          503, "The original reservation market is temporarily unavailable.");
        chainGateway = await createStudioChain(selected);
      }
      return chainGateway;
    }
    // Each fixed session partition has one state record and up to five image objects.
    // An image is saved before its state reference. A failed state write can reuse the image on retry.
    let cachedArtifact;
    const imageKey = (label) => key + "/frame-" + label;
    async function storeImage(session, label, bytes) {
      requireValue(
        bytes instanceof Uint8Array && bytes.length <= 192 * 1024,
        503,
        "The renderer exceeded the frame size limit.",
      );
      const sha256 = await digest(bytes);
      const artifact = {
        sessionId: session.id,
        expiresAt: session.expiresAt,
        image: base64(bytes),
        sha256,
      };
      for (let attempt = 0; attempt < 4; attempt++) {
        const previous = await env.BUCKET.get(imageKey(label));
        const stored = previous && (await previous.json());
        if (stored?.sessionId === session.id) return stored;
        requireValue(
          !stored || stored.expiresAt <= now(),
          409,
          "The render slot changed. Refresh the session.",
        );
        requireValue(
          now() < session.expiresAt,
          410,
          "This session expired. Start a fresh reservation.",
        );
        const onlyIf = previous
          ? { etagMatches: previous.etag }
          : { etagDoesNotMatch: "*" };
        if (
          await env.BUCKET.put(imageKey(label), JSON.stringify(artifact), {
            onlyIf,
          })
        )
          return artifact;
      }
      throw new ServiceError(409, "The frame changed. Retry this request.");
    }
    async function imageResponse(record, buyer, meta, label) {
      const session = record.session;
      let artifact = cachedArtifact;
      if (
        artifact?.sessionId !== session.id ||
        artifact.sha256 !== meta.sha256
      ) {
        const object = await env.BUCKET.get(imageKey(label));
        artifact = object && (await object.json());
      }
      requireValue(
        artifact?.sessionId === session.id && artifact.sha256 === meta.sha256,
        503,
        "The saved frame is unavailable.",
      );
      const bytes = decodeBase64(artifact.image);
      requireValue(
        (await digest(bytes)) === meta.sha256,
        503,
        "The saved frame failed its integrity check.",
      );
      if (frameRead)
        return new Response(bytes, {
          headers: { ...headers, "content-type": "image/png" },
        });
      return send({
        session: sessionView(record, buyer),
        frame: { ...meta, image: "data:image/png;base64," + artifact.image },
      });
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const previous = await env.BUCKET.get(key);
      const current = previous && (await previous.json());
      if (current) {
        // Earlier studio reservations recorded a two-fps target and used a 650ms constrained delay.
        current.session.targetFrameMs ??= 1000 / current.session.targetFps;
        current.session.queueDelayMs ??= 650;
      }
      const recoveringPurchase = current?.session.chain?.version === 2 && current.intent?.action === "reserve";
      const active = current && (current.session.expiresAt > now() || recoveringPurchase);
      const owned = ownerKey && current?.fingerprint === fingerprint;
      const buyer = buyerKey && current?.buyerFingerprint === fingerprint;
      const invited =
        current?.invitation &&
        (readInvite
          ? token === current.invitation
          : accepting && input.invitation === current.invitation);
      const onlyIf = previous
        ? { etagMatches: previous.etag }
        : { etagDoesNotMatch: "*" };
      if (active && current.intent) {
        const intent = current.intent;
        const claiming = buyerKey && intent.buyerFingerprint === fingerprint;
        if (readInvite && invited) {
          const offer = invitationOffer(current.session);
          return send({ offer: { ...offer, available: false } });
        }
        requireValue(
          owned || buyer || claiming || (accepting && invited),
          creating ? 409 : 404,
          creating
            ? "Session slot already in use. Start with a fresh session key."
            : "Studio session not found.",
        );
        if (creating && owned) {
          requireValue(
            settings.network === "sepolia" &&
              settings.scene === current.session.scene &&
              settings.seed === current.session.seed &&
              sameStudioView(settings.view, current.session.view),
            409,
            "This key already has a different reservation.",
          );
        }
        const canResume = intent.buyerFingerprint
          ? claiming
          : intent.action === "settle" && current.buyerFingerprint
            ? buyer
            : owned;
        const issuerGet = canResume && method === "GET" && !route;
        const issuerPost =
          canResume &&
          method === "POST" &&
          route === intent.path &&
          (!accepting || invited);
        if (!issuerGet && !issuerPost) {
          if (accepting || route === "/transfer") {
            throw new ServiceError(
              409,
              "Another buyer or handoff is awaiting Sepolia confirmation.",
            );
          }
          return send(pendingState(current, canResume), 202);
        }
        try {
          const chain = current.session.chain;
          if (intent.action === "reserve" && chain.version === 2 && !chain.quote) {
            const getQuote = options.ensureQuote ?? (await import("./studio-quote.mjs")).ensureStudioQuote;
            const quote = await getQuote(env, {
              slotKey:chain.slotKey, market:chain.market, providerIdentity:chain.providerIdentity,
              scene:current.session.scene, seed:current.session.seed, view:current.session.view,
            });
            requireValue(quote?.state === "confirmed" && quote.slotKey === chain.slotKey &&
              /^0x[\da-f]{64}$/i.test(quote.commitment) && quote.amountTinybar === "1000000" &&
              quote.quote?.scene === current.session.scene && quote.quote.seed === current.session.seed &&
              sameStudioView(quote.quote.view, current.session.view),
              503, "The paid Hedera quote could not be verified for this reservation.");
            chain.quote = quote;
            intent.stage = "bond";
            if (!(await env.BUCKET.put(key, JSON.stringify(current), { onlyIf }))) continue;
            return send(pendingState(current, true), 202);
          }
          const receipt = await executeIntent(await gateway(current.session), current);
          applyReceipt(current, receipt);
        } catch (error) {
          if (error.status !== 202) {
            if (current.session.chain?.version === 2 && error instanceof ServiceError) {
              return send({ error:error.message, ...pendingState(current,true) }, error.status);
            }
            throw error;
          }
          const hash = error.hash ?? null;
          if (hash && hash !== intent.hash) {
            requireValue(
              /^0x[\da-f]{64}$/i.test(hash),
              503,
              "The Sepolia transaction is awaiting confirmation.",
            );
            intent.hash = hash;
            intent.retryAfter = error.retryAfter ?? 4;
            if (
              !(await env.BUCKET.put(key, JSON.stringify(current), { onlyIf }))
            )
              continue;
          }
          return send(pendingState(current, true), 202);
        }
        if (await env.BUCKET.put(key, JSON.stringify(current), { onlyIf })) {
          return send(
            { session: sessionView(current, buyer || claiming) },
            creating ? 201 : 200,
          );
        }
        continue;
      }
      let frame,
        label,
        record = current;
      if (!active) {
        if (!creating) {
          const known = owned || buyer || invited;
          throw new ServiceError(
            known ? 410 : 404,
            known
              ? "This session expired. Start a fresh reservation."
              : "Studio session not found.",
          );
        }
        requireValue(
          !(owned && current?.session.network === "sepolia"),
          410,
          "This Sepolia reservation expired. Start a new session to reserve another slot.",
        );
        record = { fingerprint, session: createSession(settings, now()) };
        if (settings.network === "sepolia") {
          const slotKey =
            "0x" +
            (await digest(
              encoder.encode(
                "Vowshift / Sepolia render studio / " +
                  record.session.id,
              ),
            ));
          record.session.chain = {
            chainId: 11155111,
            slotKey,
            transactions: {},
          };
          const deployment = currentStudioDeployment(env);
          const selectedEnv = studioDeploymentEnv(env, deployment);
          const config = typeof selectedEnv.STUDIO_CHAIN_CONFIG === "string"
            ? JSON.parse(selectedEnv.STUDIO_CHAIN_CONFIG) : selectedEnv.STUDIO_CHAIN_CONFIG ?? {};
          const resolveProvider = options.resolveProvider ?? resolveStudioProvider;
          record.session.chain.providerIdentity = await resolveProvider(selectedEnv, config);
          record.intent = { action: "reserve", path: "" };
          if (deployment.version === 2) {
            requireValue(config.version === 2 && /^0x[\da-f]{40}$/i.test(config.treasury), 503, "The governed studio deployment is unavailable.");
            Object.assign(record.session.chain, deployment, { market:config.market, treasury:config.treasury });
            await (await gateway(record.session)).preflightReserve();
            record.intent.stage = "quote";
          }
        }
      } else if (accepting) {
        requireValue(invited, 404, "Invitation unavailable.");
        if (buyer) return send({ session: sessionView(record, true) });
        requireValue(
          record.session.holder === "A",
          409,
          "Another buyer already accepted this offer.",
        );
        if (record.session.network === "sepolia") {
          record.intent = {
            action: "resell",
            path: "/accept",
            buyerFingerprint: fingerprint,
          };
        } else {
          transferToBuyer(record.session);
          record.buyerFingerprint = fingerprint;
        }
      } else if (readInvite) {
        requireValue(invited, 404, "Invitation unavailable.");
        return send({ offer: invitationOffer(record.session) });
      } else {
        requireValue(
          owned || buyer,
          creating ? 409 : 404,
          creating
            ? "Session slot already in use. Start with a fresh session key."
            : "Studio session not found.",
        );
        const session = record.session;
        if (creating) {
          requireValue(
            settings.scene === session.scene &&
              settings.seed === session.seed &&
              sameStudioView(settings.view, session.view) &&
              settings.network === (session.network ?? "studio"),
            409,
            "This key already has a different reservation.",
          );
          return send({ session: sessionView(record, buyer) });
        }
        if (frameRead) {
          frame =
            frameRead[1] === "preview"
              ? session.preview
              : session.frames[Number(frameRead[1])];
          requireValue(frame, 404, "This frame has not been rendered.");
          return await imageResponse(record, buyer, frame, frameRead[1]);
        }
        if (method === "GET")
          return send({ session: sessionView(record, buyer) });
        const staleLivePass =
          session.network === "sepolia" &&
          route === "/render" &&
          input.credential === session.credentials.A;
        requireValue(
          !record.buyerFingerprint || buyer || staleLivePass,
          403,
          "Credential denied. The new holder controls this reservation.",
        );
        if (route === "/invite") {
          sameKeys(input, []);
          requireValue(
            owned && session.holder === "A",
            409,
            "This slot has already transferred.",
          );
          if (record.invitation)
            return send({
              session: sessionView(record, buyer),
              invitation: record.invitation,
            });
          record.invitation = partition + "." + secret();
        } else if (route === "/transfer") {
          sameKeys(input, []);
          requireValue(
            owned,
            403,
            "Only the seller can transfer this reservation.",
          );
          if (session.holder === "B")
            return send({ session: sessionView(record, buyer) });
          if (session.network === "sepolia") {
            record.intent = { action: "resell", path: "/transfer" };
          } else {
            transferToBuyer(session);
            delete record.invitation;
          }
        } else if (route === "/settle") {
          sameKeys(input, []);
          if (session.settlement)
            return send({ session: sessionView(record, buyer) });
          requireValue(
            session.holder === "B" &&
              session.frames.length === session.totalFrames,
            409,
            "Render all four frames before settling this slot.",
          );
          if (session.network === "sepolia") {
            record.intent = { action: "settle", path: "/settle" };
          } else {
            settle(session);
          }
        } else {
          sameKeys(input, ["credential", "index", "profile"]);
          if (session.network === "sepolia") {
            const role =
              input.credential === session.credentials.A
                ? "A"
                : session.credentials.B &&
                    input.credential === session.credentials.B
                  ? "B"
                  : null;
            requireValue(
              role,
              403,
              "Credential denied. Provide the current holder's pass.",
            );
            await (
              await gateway(session)
            ).assertHolder(
              session.chain.slotKey,
              role,
              record.buyerFingerprint ?? "solo",
            );
          }
          requireValue(
            typeof input.credential === "string" &&
              input.credential === session.credentials[session.holder],
            403,
            "Credential denied. Only the current reservation holder can submit work.",
          );
          const preview = session.holder === "A";
          const index = input.index;
          requireValue(
            Number.isInteger(index) &&
              index >= 0 &&
              index < session.totalFrames,
            400,
            "Frame index must be from 0 to 3.",
          );
          requireValue(
            preview ? index === 0 : index <= session.frames.length,
            409,
            "Submit frames in sequence.",
          );
          if (input.profile !== undefined) {
            requireValue(
              profiles.includes(input.profile),
              400,
              "Unknown delivery profile.",
            );
            requireValue(
              !preview &&
                ((!session.frames.length && index === 0) ||
                  input.profile === session.profile),
              409,
              "The delivery profile is fixed once rendering begins.",
            );
            session.profile = input.profile;
          }
          label = preview ? "preview" : String(index);
          frame = preview ? session.preview : session.frames[index];
          if (frame) return await imageResponse(record, buyer, frame, label);
          const queueMs =
            !preview && session.profile === "congested" && index % 2 === 1
              ? session.queueDelayMs
              : 0;
          const start = now();
          if (queueMs) await wait(queueMs);
          const bytes = await render({
            scene: session.scene,
            seed: (session.seed + index) % 65536,
            view: session.view,
            ...dimensions,
          });
          cachedArtifact = await storeImage(session, label, bytes);
          const elapsedMs = Math.max(1, Math.ceil(now() - start));
          frame = {
            index,
            ...dimensions,
            sha256: cachedArtifact.sha256,
            elapsedMs,
            queueMs,
            onTime: elapsedMs <= session.deadlineMs,
          };
          if (preview) session.preview = frame;
          else {
            session.frames.push(frame);
            session.phase = "rendering";
          }
        }
      }
      requireValue(
        record.session.expiresAt > now(),
        410,
        "This session expired. Start a fresh reservation.",
      );
      const written = await env.BUCKET.put(key, JSON.stringify(record), {
        onlyIf,
      });
      if (written) {
        if (record.intent?.stage === "quote") return send(pendingState(record,true), 202);
        if (record.intent) continue;
        if (frame) return await imageResponse(record, buyer, frame, label);
        const session = sessionView(record, accepting || buyer);
        return send(
          route === "/invite"
            ? { session, invitation: record.invitation }
            : { session },
          creating ? 201 : 200,
        );
      }
    }
    throw new ServiceError(
      409,
      "The session changed. Refresh and retry this action.",
    );
  } catch (error) {
    return send(
      {
        error:
          error instanceof ServiceError
            ? error.message
            : "Studio service temporarily unavailable. Retry this action.",
      },
      error instanceof ServiceError ? error.status : 503,
    );
  }
}
