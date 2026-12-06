import { publicEvidence, publicRunId } from "./schema.mjs";
import { studioNetwork } from "./studio-network.mjs";
import { handleSponsorRequest } from "./sponsor-actions.mjs";
import { assetTypes, pageAsset } from "../site-assets.mjs";
import { judgeFilm, playHostedFilm, uploadJudgeFilm } from "./judge-film.mjs";
import { authorizedUpload } from "./upload-auth.mjs";
const prefix = "capacity-rights/v1/";
const maxBytes = 4 * 1024 * 1024;
const safeHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'none'",
};
function send(body, status = 200, type = "application/json", extra = {}) {
  const data = type === "application/json" ? JSON.stringify(body) : body;
  return new Response(data, { status, headers: { ...safeHeaders, "content-type": type, ...extra } });
}
const failure = (status, msg) => send({ error: msg }, status);
const summary = ({ id, network, status, createdAt, dealId }) => ({ id, network, status, createdAt, dealId });

async function boundedJson(req) {
  if (!req.body || Number(req.headers.get("content-length") || 0) > maxBytes) throw Error("size");
  const reader = req.body.getReader(),
    decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0,
    output = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      throw Error("size");
    }
    output += decoder.decode(value, { stream: true });
  }
  return JSON.parse(output + decoder.decode());
}

export function createHostedWorker({ assets = {}, seed = {}, resolveIdentities, capacityHandler, studioHandler } = {}) {
  return {
    async fetch(req, env = {}) {
      try {
        const path = new URL(req.url).pathname;
        if (path === judgeFilm.path) return await playHostedFilm(req, env.BUCKET);
        if (path === judgeFilm.uploadPath) {
          if (req.method !== "PUT") return failure(405, "Use PUT for film ingestion");
          if (!(await authorizedUpload(req, env.STUDIO_FILM_UPLOAD_TOKEN))) return failure(401, "Upload authorization required");
          return await uploadJudgeFilm(req, env.BUCKET);
        }
        if (path.startsWith("/api/sponsors/")) return handleSponsorRequest(req, env);
        if (path === "/api/studio/network" && req.method === "GET") return send(studioNetwork(env));
        if (studioHandler && path.startsWith("/api/studio/")) {
          const response = await studioHandler(req, env);
          return response || failure(404, "Studio route unavailable");
        }
        if (capacityHandler && /^\/(?:provider(?:-v2)?|verifier|ingest\/capacity)(?:\/|$)/.test(path)) {
          const result = await capacityHandler(req,env);
          if (result) return result;
        }
        if (path.startsWith("/ingest/")) {
          if (req.method !== "PUT") return failure(405, "Use PUT for evidence ingestion");
          if (!(await authorizedUpload(req, env.VOWSHIFT_INGEST_TOKEN, env.INGEST_TOKEN))) return failure(401, "Upload authorization required");
          if (!env.BUCKET) return failure(503, "Evidence storage unavailable");
          const match = /^\/ingest\/(runs\/([0-9]{13}-[a-f0-9]{8})|governance|ledger|discovery)$/.exec(path);
          if (!match) return failure(404, "Unknown upload route");
          if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
            return failure(415, "Use application/json");
          const id = match[2],
            type = id ? "runs" : match[1];
          let data;
          try {
            data = publicEvidence(type, await boundedJson(req), id);
          } catch (err) {
            return failure(
              err.message === "size" ? 413 : 400,
              "Evidence exceeds limits or contains invalid fields",
            );
          }
          const key = prefix + match[1] + ".json",
            options = { httpMetadata: { contentType: "application/json" } };
          if (id) {
            const old = await env.BUCKET.get(key);
            if (old) {
              const prev = await old.json();
              if (JSON.stringify(prev) === JSON.stringify(data)) return send({ stored: true, id });
              if (
                prev.status !== "running" ||
                data.events.length < prev.events.length ||
                !prev.events.every((e, i) => JSON.stringify(e) === JSON.stringify(data.events[i]))
              )
                return failure(409, "Snapshot conflicts with existing run");
            }
            options.onlyIf = old ? { etagMatches: old.etag } : new Headers({ "If-None-Match": "*" });
            options.customMetadata = { summary: JSON.stringify(summary(data)) };
          }
          if (!(await env.BUCKET.put(key, JSON.stringify(data), options)))
            return failure(409, "Concurrent evidence update; retry");
          return send({ stored: true, id: id ?? type }, 201);
        }
        if (req.method !== "GET") return failure(405, "Hosted viewer is read-only");
        async function record(key) {
          const obj = env.BUCKET && (await env.BUCKET.get(prefix + key + ".json"));
          return obj
            ? { value: await obj.json(), source: "uploaded snapshot" }
            : { value: seed[key] ?? null, source: "recorded build snapshot" };
        }
        if (path === "/api/status") {
          const [gov, ledger, discovery] = await Promise.all([record("governance"), record("ledger"), record("discovery")]);
          return send({
            canRun: false,
            activeRun: null,
            governance: gov.value,
            ledger: ledger.value,
            discovery: discovery.value,
            mode: "hosted read-only",
            evidenceSources: { governance: gov.value && gov.source, ledger: ledger.value && ledger.source },
          });
        }
        if (path === "/api/runs") {
          const list = new Map(
            Object.entries(seed)
              .filter(([k]) => k.startsWith("runs/"))
              .map(([, v]) => [v.id, { ...summary(v), evidenceSource: "recorded build snapshot" }]),
          );
          if (env.BUCKET) {
            let cursor;
            do {
              const page = await env.BUCKET.list({
                prefix: prefix + "runs/",
                include: ["customMetadata"],
                cursor,
              });
              for (const obj of page.objects) {
                const row = JSON.parse(obj.customMetadata.summary);
                list.set(row.id, { ...row, evidenceSource: "uploaded snapshot" });
              }
              cursor = page.truncated ? page.cursor : undefined;
            } while (cursor);
          }
          return send([...list.values()].sort((a, b) => b.id.localeCompare(a.id)));
        }
        const parts = path.split("/");
        if (parts[1] === "api" && parts[2] === "runs" && publicRunId(parts[3])) {
          const { value: run, source } = await record("runs/" + parts[3]);
          if (!run) return failure(404, "Run not found");
          if (parts.length === 4) return send({ ...run, evidenceSource: source });
          if (parts.length === 5 && parts[4] === "artifact" && run.measurement?.rawArtifact)
            return send(run.measurement.rawArtifact, 200, "application/json; charset=utf-8");
          if (parts.length === 6 && parts[4] === "receipt") {
            const entry = run.events.find((e) => e.tx?.toLowerCase() === parts[5].toLowerCase());
            if (entry)
              return send({
                network: run.network,
                chainId: run.chainId,
                receipt: entry.receipt,
                events: entry.logs,
              });
          }
          if (parts.length === 5 && parts[4] === "identities" && run.identities && resolveIdentities) {
            return send(publicEvidence("identities", await resolveIdentities(run.identities,env)));
          }
          if (parts.length === 5 && parts[4] === "identities" && run.identities && env.AGENT_DISCOVERY_URL) {
            const endpoint = new URL(env.AGENT_DISCOVERY_URL);
            if (endpoint.protocol !== "https:") return failure(503, "Discovery endpoint configuration invalid");
            const upstream = await fetch(endpoint, {
              redirect: "manual",
              signal: AbortSignal.timeout(8000),
              headers: { accept: "application/json" },
            });
            if (!upstream.ok) return failure(503, "Live ENS discovery unavailable");
            const live = publicEvidence("identities", (await boundedJson(upstream)).identities);
            if (
              ["provider", "verifier"].some(
                (role) =>
                  live[role].name !== run.identities[role].name || String(live[role].chainId) !== "11155111",
              )
            )
              return failure(409, "The live identities do not match this booking");
            return send(live);
          }
          return failure(404, "Evidence unavailable");
        }
        const key = pageAsset(path);
        if (key && Object.hasOwn(assets, key)) {
          const asset = assets[key],
            ext = key.split(".").at(-1);
          return send(
            asset.binary ? Uint8Array.from(atob(asset.data), (c) => c.charCodeAt(0)) : asset.data,
            200,
            assetTypes[ext],
          );
        }
        return failure(404, "Not found");
      } catch {
        return failure(503, "Evidence service unavailable");
      }
    },
  };
}
