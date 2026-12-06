import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHostedWorker } from "../apps/hosted/worker.mjs";
import { judgeFilm } from "../apps/hosted/judge-film.mjs";

test("only the approved film can be published, streamed and sought", async () => {
  const film = await readFile(new URL("../demo/" + judgeFilm.file, import.meta.url));
  const token = "film-publisher-test-token";
  const worker = createHostedWorker();
  const objects = new Map();
  const env = { STUDIO_FILM_UPLOAD_TOKEN: token, BUCKET: {
    async put(key, data) { objects.set(key, data); return { size: data.length }; },
    async head(key) { return objects.has(key) ? { size: objects.get(key).length } : null; },
    async get(key, { range } = {}) {
      const data = objects.get(key);
      if (!data) return null;
      return { size: data.length, body: range ? data.subarray(range.offset, range.offset + range.length) : data };
    },
  } };
  const fetch = (path, init = {}) => worker.fetch(new Request("https://studio.example" + path, init), env);
  const upload = (body, bearer = token) => fetch(judgeFilm.uploadPath, {
    method: "PUT", body, headers: { authorization: "Bearer " + bearer, "content-type": "video/mp4" },
  });
  const get = (headers = {}, method = "GET") => fetch(judgeFilm.path, { method, headers });
  assert.equal((await get()).status, 404);
  assert.equal((await upload(film, "wrong")).status, 401);
  assert.equal((await upload("short")).status, 400);
  assert.equal((await upload(Buffer.alloc(film.length))).status, 422);
  assert.equal(objects.size, 0);
  assert.equal((await upload(film)).status, 200);
  const full = await get();
  const tag = full.headers.get("etag");
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-type"), "video/mp4");
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), film);
  const head = await get({}, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.equal(Number(head.headers.get("content-length")), film.length);
  for (const [range, start, length] of [["bytes=0-1", 0, 2], ["bytes=1024-1039", 1024, 16],
    ["bytes=-16", film.length - 16, 16], ["bytes=" + (film.length - 8) + "-", film.length - 8, 8]]) {
    const piece = await get({ range });
    assert.equal(piece.status, 206);
    assert.equal(piece.headers.get("content-range"), `bytes ${start}-${start + length - 1}/${film.length}`);
    assert.equal(Number(piece.headers.get("content-length")), length);
    assert.deepEqual(Buffer.from(await piece.arrayBuffer()), film.subarray(start, start + length));
  }
  assert.equal((await get({ range: "bytes=" + film.length + "-" })).status, 416);
  assert.equal((await get({ "if-none-match": "W/" + tag })).status, 304);
  assert.equal((await get({ "if-range": tag, range: "bytes=0-1" })).status, 206);
  assert.equal((await get({ "if-range": '"old"', range: "bytes=0-1" })).status, 200);
  assert.equal((await fetch("/media/other.mp4")).status, 404);
});
