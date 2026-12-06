import { mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { parseArgs } from "node:util";
import { publicEvidence, publicRunId } from "../apps/hosted/schema.mjs";
import { listRuns, readRun, stateRoot } from "./evidence.mjs";
import { assetTypes } from "../apps/site-assets.mjs";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: "dist/server/index.js" },
    "seed-run": { type: "string" },
    "seed-governance": { type: "boolean" },
    "seed-ledger": { type: "boolean" },
  },
});
const seed = {},
  assets = {};
if (values["seed-run"]) {
  const id =
    values["seed-run"] === "latest" ? listRuns().find((r) => r.status === "settled")?.id : values["seed-run"];
  if (!id || !publicRunId(id)) throw Error("No settled run available for requested seed");
  const data = readRun(id);
  if (data?.status !== "settled")
    throw Error("Only settled executions can be pinned as a recorded build snapshot");
  seed["runs/" + id] = publicEvidence("runs", data, id);
}
for (const type of ["governance", "ledger"]) {
  if (values["seed-" + type])
    seed[type] = publicEvidence(type, JSON.parse(await readFile(join(stateRoot, type + ".json"), "utf8")));
}
const web = fileURLToPath(new URL("../apps/web/", import.meta.url));
for (const name of await readdir(web)) {
  if (!/^[\w-]+\.\w+$/.test(name) || !Object.hasOwn(assetTypes,name.split(".").at(-1))) continue;
  const binary = /\.(ico|woff2|png)$/.test(name);
  assets[name] = { binary, data: (await readFile(join(web, name))).toString(binary ? "base64" : "utf8") };
}
if (!assets["index.html"] || !assets["studio.html"]) throw Error("Studio or evidence page missing");
assets["studio-render.mjs"] = { data: await readFile(new URL("../services/provider/studio-render.mjs", import.meta.url), "utf8") };
const out = resolve(values.out);
await mkdir(dirname(out), { recursive: true });
const entry = [
  'import { createHostedWorker } from "./apps/hosted/worker.mjs";',
  'import { resolveBookingIdentities } from "./apps/hosted/live-ens.mjs";',
  'import { handleCapacityRequest } from "./apps/hosted/capacity-worker.mjs";',
  'import { handleStudioRequest } from "./apps/hosted/studio-session.mjs";',
  'export default createHostedWorker({assets:' + JSON.stringify(assets) + ',seed:' + JSON.stringify(seed) +
    ',resolveIdentities:resolveBookingIdentities,capacityHandler:handleCapacityRequest,studioHandler:handleStudioRequest});',
].join('\n');
await build({
  stdin:{contents:entry,resolveDir:fileURLToPath(new URL('../',import.meta.url)),loader:'js'},
  outfile:out,bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof',
});
console.log(
  "Built",
  out,
  "with",
  Object.keys(assets).length,
  "web assets and",
  Object.keys(seed).length,
  "recorded evidence snapshots.",
);
