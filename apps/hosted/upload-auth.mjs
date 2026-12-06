// Compare fixed-size digests for every configured upload credential.
export async function authorizedUpload(req, ...tokens) {
  const header = req.headers.get("authorization") || "";
  const configured = tokens.filter(token => typeof token === "string" && token.length >= 20);
  if (!configured.length || !header.startsWith("Bearer ") || header.length > 2048) return false;
  const hash = async value => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [supplied, ...expected] = await Promise.all([header.slice(7), ...configured].map(hash));
  let match = 0;
  for (const bytes of expected) {
    let different = 0;
    for (const [i, byte] of supplied.entries()) different |= byte ^ bytes[i];
    match |= Number(different === 0);
  }
  return Boolean(match);
}
