import { checkEns } from "./sponsor-ens.mjs";
import { checkBloxchain } from "./sponsor-bloxchain.mjs";
import { checkHedera } from "./sponsor-hedera.mjs";
import { ServiceError } from "../../services/provider/errors.mjs";

const checks = new Map([
  ["ens", checkEns],
  ["bloxchain/fund", env => checkBloxchain(env, "fund")],
  ["bloxchain/blocked", env => checkBloxchain(env, "blocked")],
  ["hedera", checkHedera],
]);
const respond = (body, status = 200) => Response.json(body, {
  status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
});

export async function handleSponsorRequest(req, env = {}) {
  const key = new URL(req.url).pathname.slice("/api/sponsors/".length);
  const check = checks.get(key);
  if (!check) return respond({ error: "Unknown sponsor check." }, 404);
  if (req.method !== "GET") return respond({ error: "Use GET to inspect the integration." }, 405);
  try {
    return respond(await check(env));
  } catch (err) {
    if (err instanceof ServiceError) return respond({ error: err.message }, err.status);
    return respond({ error: "The sponsor check could not be verified. Retry the check." }, 503);
  }
}
