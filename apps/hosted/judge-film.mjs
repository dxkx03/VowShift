// Only the verified edit is published at this route. Never use request input as a storage key.
export const judgeFilm = Object.freeze({
  path: "/media/judge-demo.mp4",
  uploadPath: "/ingest/judge-demo",
  file: "Vowshift-Judge-Demo.mp4",
  size: 23_039_162,
  sha256: "5705a655e49523269eb77fc8b8ca22acd92911b8498d9d2dfaab5ffa277c2d9a",
});
const objectKey = "vowshift/media/" + judgeFilm.sha256 + ".mp4";
const etag = '"' + judgeFilm.sha256 + '"';

function problem(status, message, extra = {}) {
  return new Response(message, { status, headers: { "cache-control": "no-store", ...extra } });
}

function byteRange(header) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const size = judgeFilm.size;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return { offset: start, length: end - start + 1 };
}

/** open() returns metadata for HEAD/conditional requests and a stream for GET. */
export async function serveJudgeFilm(req, open) {
  if (!["HEAD", "GET"].includes(req.method)) return problem(405, null, { allow: "GET, HEAD" });
  const headers = {
    "accept-ranges": "bytes",
    "cache-control": "public, no-cache, no-transform",
    "content-type": "video/mp4",
    "x-content-type-options": "nosniff",
    etag,
  };
  const ifNoneMatch = req.headers.get("if-none-match")?.split(",").map(t => t.trim().replace(/^W\//, ""));
  const unchanged = ifNoneMatch?.includes("*") || ifNoneMatch?.includes(etag);
  const ifRange = req.headers.get("if-range");
  const range = req.method === "GET" && (!ifRange || ifRange === etag) ? byteRange(req.headers.get("range")) : null;
  const invalid = range && range.length <= 0;
  const headersOnly = req.method === "HEAD" || unchanged || invalid;
  const file = await open(headersOnly, headersOnly ? null : range);
  if (!file || file.size !== judgeFilm.size) return problem(404, null);
  if (unchanged) return new Response(null, { status: 304, headers });
  if (invalid) return problem(416, null, { "content-range": "bytes */" + judgeFilm.size, "accept-ranges": "bytes" });
  headers["content-length"] = String(range?.length ?? judgeFilm.size);
  if (range) headers["content-range"] = "bytes " + range.offset + "-" + (range.offset + range.length - 1) + "/" + judgeFilm.size;
  return new Response(headersOnly ? null : file.body, { status: range ? 206 : 200, headers });
}

export function playHostedFilm(req, bucket) {
  if (!bucket) return problem(503, null);
  return serveJudgeFilm(req, (head, range) => head
    ? bucket.head(objectKey)
    : bucket.get(objectKey, range ? { range } : undefined));
}

export async function uploadJudgeFilm(req, bucket) {
  if (!bucket) return problem(503, "Film storage is unavailable.");
  if (req.headers.get("content-type")?.split(";")[0] !== "video/mp4") return problem(415, "Use video/mp4.");
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) !== judgeFilm.size) return problem(400, "Unexpected film length.");
  if (!req.body) return problem(400, "Expected the judge film.");
  const bytes = new Uint8Array(judgeFilm.size);
  const reader = req.body.getReader();
  let offset = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      return problem(413, "Unexpected film length.");
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  if (offset !== bytes.length) return problem(400, "Unexpected film length.");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
  if (sha256 !== judgeFilm.sha256) return problem(422, "This film does not match the verified recording.");
  // The key is content-addressed and every accepted request contains identical bytes.
  await bucket.put(objectKey, bytes, { httpMetadata: { contentType: "video/mp4" } });
  return Response.json({ path: judgeFilm.path, size: offset, sha256 });
}
