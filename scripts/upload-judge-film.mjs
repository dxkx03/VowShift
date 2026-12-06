import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { judgeFilm } from "../apps/hosted/judge-film.mjs";
import { projectSetting } from "../packages/shared/config.mjs";

const origin = new URL(projectSetting("SITE_URL"));
if (origin.protocol !== "https:" || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== "/") {
  throw Error("Set VOWSHIFT_SITE_URL to the operator-controlled HTTPS studio origin.");
}
const token = process.env.STUDIO_FILM_UPLOAD_TOKEN;
if (!token || token.length < 20) throw Error("Set the studio film upload token in the private environment.");
const bytes = await readFile(new URL("../demo/" + judgeFilm.file, import.meta.url));
const hash = data => createHash("sha256").update(data).digest("hex");
if (bytes.length !== judgeFilm.size || hash(bytes) !== judgeFilm.sha256) throw Error("The local judge film has changed.");

const options = { redirect: "error", cache: "no-store" };
const stored = await fetch(new URL(judgeFilm.uploadPath, origin), {
  ...options, method: "PUT", body: bytes, signal: AbortSignal.timeout(60_000),
  headers: { authorization: "Bearer " + token, "content-type": "video/mp4" },
});
if (!stored.ok) throw Error("Film upload returned HTTP " + stored.status);
const receipt = await stored.json();
if (receipt.sha256 !== judgeFilm.sha256 || receipt.path !== judgeFilm.path || receipt.size !== bytes.length) throw Error("Unexpected upload receipt.");

const url = new URL(judgeFilm.path, origin);
const served = await fetch(url, { ...options, signal: AbortSignal.timeout(60_000) });
if (served.status !== 200 || hash(new Uint8Array(await served.arrayBuffer())) !== judgeFilm.sha256) throw Error("Public film verification failed.");
console.log("Verified public judge film", url.href, bytes.length + " bytes", judgeFilm.sha256);
