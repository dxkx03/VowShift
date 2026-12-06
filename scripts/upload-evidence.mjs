import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { publicEvidence, publicRunId } from "../apps/hosted/schema.mjs";
import { projectSetting } from "../packages/shared/config.mjs";
import { listRuns, readRun, stateRoot } from "./evidence.mjs";
const { values } = parseArgs({
  options: { run: { type: "string" }, governance: { type: "boolean" }, ledger: { type: "boolean" }, discovery: { type: "boolean" } },
});
const base = new URL(projectSetting("SITE_URL"));
if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash)
  throw Error("VOWSHIFT_SITE_URL must be a public HTTPS origin");
const token = process.env.VOWSHIFT_INGEST_TOKEN || process.env.INGEST_TOKEN;
if (!token || token.length < 20) throw Error("Set VOWSHIFT_INGEST_TOKEN in the private environment");
const jobs = [];
if (values.run) {
  const id = values.run === "latest" ? listRuns().find((r) => r.status === "settled")?.id : values.run;
  if (!id || !publicRunId(id)) throw Error("Invalid or missing run ID");
  jobs.push(["runs/" + id, publicEvidence("runs", readRun(id), id)]);
}
for (const type of ["governance", "ledger", "discovery"])
  if (values[type])
    jobs.push([
      type,
      publicEvidence(type, JSON.parse(await readFile(join(stateRoot, type + ".json"), "utf8"))),
    ]);
if (!jobs.length) throw Error("Specify --run <id|latest>, --governance, --ledger or --discovery");
for (const [route, record] of jobs) {
  const res = await fetch(new URL("/ingest/" + route, base), {
    method: "PUT",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(record),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw Error("Evidence upload " + route + " returned HTTP " + res.status);
  console.log("Uploaded", route);
}
