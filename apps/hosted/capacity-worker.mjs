import { getAddress, id, verifyTypedData } from 'ethers';
import { dealId, marketDomain, offerTermsHash, offerTypes, reportTypes } from '../../packages/shared/protocol.mjs';
import { currentStudioUrl } from '../../packages/shared/config.mjs';
import { createProvider } from '../../services/provider/access.mjs';
import { benchmarkManifest, benchmarkSpecHash, summarizeSamples } from '../../services/provider/benchmark.mjs';
import { normalizeSlotId, ServiceError } from '../../services/provider/errors.mjs';
import { runFixedJob } from '../../services/provider/workload.mjs';
import { capacityChain } from './capacity-chain.mjs';
import { authorizedUpload } from './upload-auth.mjs';

const prefix = 'capacity-rights/runtime/v1/';
// After a sold slot starts, transfers are frozen and escrow cannot close until its
// end. The verifier can reuse these immutable terms during its one-second samples.
// Holder access requests always read fresh chain state.
const activeMeasurements = new Map();
const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v);
const send = (data, status = 200) => new Response(json(data), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
});
function check(ok, status, message) { if (!ok) throw new ServiceError(status, message); }
function diagnostic(error, stage) {
  const cause = error?.cause ?? error;
  const message = String(cause?.message ?? '');
  const kinds = ['TypeError','SyntaxError','ReferenceError','RangeError','AbortError','TimeoutError','NotSupportedError','Error'];
  const kind = kinds.includes(cause?.name) ? cause.name : 'RuntimeError';
  const reasons = [
    [/illegal invocation|incompatible receiver/i, 'invalid-receiver'],
    [/not implemented|not supported|not a function/i, 'unsupported-operation'],
    [/blocked|forbidden|denied|not allowed/i, 'operation-denied'],
    [/dns|resolve host/i, 'dns'],
    [/certificate|tls/i, 'tls'],
    [/timeout|timed out/i, 'timeout'],
    [/internal error/i, 'runtime-internal'],
  ];
  return { stage, kind, reason: reasons.find(([pattern]) => pattern.test(message))?.[1] ?? 'unspecified' };
}
function safeAddress(value) {
  try { return getAddress(value); } catch { throw new ServiceError(400, 'Invalid capacity address'); }
}
function same(a, b) { return safeAddress(a) === safeAddress(b); }
function name(value) {
  check(typeof value === 'string' && value.length > 0 && value.length < 256 && !/[\u0000-\u001f]/.test(value), 400, 'Invalid identity name');
  return value;
}
function requireFields(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), 400, 'Unexpected capacity record fields');
}
function scope(config) { return prefix + config.chainId + '/' + config.market.toLowerCase() + '/'; }
const keyForReport = (cfg, slot) => scope(cfg) + 'reports/' + normalizeSlotId(slot) + '.json';
const createCondition = { onlyIf: { etagDoesNotMatch: '*' } };
const updateCondition = object => object ? { onlyIf: { etagMatches: object.etag } } : createCondition;
async function object(bucket, key) {
  const obj = await bucket.get(key);
  return obj ? { data: await obj.json(), etag: obj.etag } : null;
}
async function body(req, limit) {
  check(req.headers.get('content-type')?.split(';')[0] === 'application/json', 415, 'Use application/json');
  check(req.body && Number(req.headers.get('content-length') || 0) <= limit, 413, 'Request body too large');
  const reader = req.body.getReader(), decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '';
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.byteLength;
    if (bytes > limit) { await reader.cancel(); throw new ServiceError(413, 'Request body too large'); }
    text += decoder.decode(part.value, { stream: true });
  }
  try {
    const result = JSON.parse(text + decoder.decode());
    check(result && typeof result === 'object' && !Array.isArray(result), 400, 'Expected a JSON object');
    return result;
  } catch { throw new ServiceError(400, 'Invalid JSON object'); }
}

export function r2AccessStore(bucket, root) {
  const path = (kind, key) => root + 'private/' + kind + '/' + id(String(key));
  return {
    async get(kind, key) {
      const obj = await object(bucket, path(kind, key));
      return obj && { ...obj.data, etag: obj.etag };
    },
    async put(kind, key, record) {
      check(await bucket.put(path(kind, key), json(record), createCondition), 503, 'Could not allocate access record');
    },
    async consume(key, record) {
      return !!await bucket.put(path('challenge', key), json({ used: true, expiresAt: record.expiresAt }),
        { onlyIf: { etagMatches: record.etag } });
    },
    async reserve(key, record) { return !!await bucket.put(path('sample', key), json(record), createCondition); },
  };
}

function parseConfig(value) {
  requireFields(value, ['chainId','market','provider','verifier','providerName','verifierName']);
  const chainId = String(value.chainId);
  check(['11155111','84532'].includes(chainId), 400, 'Expected Ethereum Sepolia or Base Sepolia');
  const config = { chainId, market: safeAddress(value.market), provider: safeAddress(value.provider),
    verifier: safeAddress(value.verifier), providerName: name(value.providerName), verifierName: name(value.verifierName) };
  check(config.provider !== config.verifier, 400, 'Provider and verifier must use distinct addresses');
  return config;
}
function serviceEndpointMatches(endpoint, origin, path) {
  // Offers signed before the Site rename retain their exact original service URL.
  return endpoint === origin + path || currentStudioUrl(endpoint) === origin + path;
}
function termsMatch(config, terms, origin) {
  const endpoint = terms.providerEndpoint;
  return same(terms.provider, config.provider) && same(terms.verifier, config.verifier) &&
    same(terms.paymentToken, config.token) && terms.providerName === config.providerName &&
    terms.resaleAllowed === true && terms.benchmarkSpecHash === benchmarkSpecHash &&
    ['/provider', '/provider-v2'].some(path => serviceEndpointMatches(endpoint, origin, path));
}
function validatedCandidate(config, origin, candidate) {
  const { offer, signature } = candidate;
  requireFields(offer, offerTypes.Offer.map(f => f.name));
  check(termsMatch(config, offer, origin), 409, 'Signed terms differ from the configured service');
  const domain = marketDomain(config.chainId, config.market, config.domainName ?? 'CapacityRights');
  let signer;
  try { signer = verifyTypedData(domain, offerTypes, offer, signature); } catch { /* invalid typed data */ }
  check(signer === config.provider, 400, 'Provider offer signature invalid');
  const slotId = normalizeSlotId(candidate.slotId);
  const termsHash = offerTermsHash(offer);
  const expectation = Number(candidate.expectedDeliveryBps ?? 9000);
  check(Number.isInteger(expectation) && expectation >= 0 && expectation <= 10000, 400, 'Invalid assumed delivery estimate');
  return { slotId, offer, signature, termsHash, dealId: dealId(config.chainId, config.market, slotId, termsHash),
    expectedDeliveryBps: expectation, provenance: 'Demo assumption of ' + (expectation / 100) + '% delivery' };
}
function fullyBonded(terms, bond) { return !bond.closed && bond.amount > 0n && bond.amount === BigInt(terms.bondAmount); }
async function available(config, chain, origin, candidates, path) {
  const block = await chain.head();
  const usable = candidates.filter(c => (!path || serviceEndpointMatches(c.offer.providerEndpoint, origin, path)) &&
    BigInt(c.offer.slotStart) > BigInt(block.timestamp) && BigInt(c.offer.expiry) >= BigInt(block.timestamp));
  const rows = await chain.listings(config, usable, block);
  return rows.filter(({ candidate, terms, bond }) =>
    termsMatch(config, terms, origin) && offerTermsHash(terms) === candidate.termsHash && fullyBonded(terms, bond))
    .map(row => row.candidate);
}
async function uploadOffers(bucket, config, chain, origin, input) {
  check(Array.isArray(input.candidates) && input.candidates.length > 0 && input.candidates.length <= 64, 400, 'Supply 1–64 signed slots');
  const additions = input.candidates.map(c => validatedCandidate(config, origin, c));
  const fresh = await available(config, chain, origin, additions);
  check(fresh.length === additions.length, 409, 'Every uploaded slot must be available and fully bonded onchain');
  const key = scope(config) + 'offers.json';
  const old = await object(bucket, key);
  const retained = await available(config, chain, origin, old?.data.candidates ?? []);
  const merged = [...new Map([...retained, ...fresh].map(c => [c.slotId, c])).values()];
  check(merged.length <= 64, 409, 'Active catalog capacity is 64 slots');
  check(await bucket.put(key, json({ candidates: merged }), updateCondition(old)), 409, 'Catalog changed; retry upload');
  return { ok: true, count: merged.length };
}

function validateSamples(rawArtifact, config, terms, slotId) {
  let raw;
  try { raw = JSON.parse(rawArtifact); } catch { throw new ServiceError(400, 'Invalid raw measurement'); }
  requireFields(raw, ['version','benchmarkManifest','benchmarkSpecHash','providerEndpoint','chainId','marketAddress',
    'slotId','verifier','windowStart','windowEnd','samples']);
  check(raw.version === 1 && json(raw.benchmarkManifest) === json(benchmarkManifest) && raw.benchmarkSpecHash === benchmarkSpecHash &&
    raw.providerEndpoint === terms.providerEndpoint && String(raw.chainId) === config.chainId &&
    same(raw.marketAddress, config.market) && String(raw.slotId) === slotId && same(raw.verifier, config.verifier) &&
    BigInt(raw.windowStart) === terms.slotStart && BigInt(raw.windowEnd) === terms.slotEnd, 409, 'Artifact differs from signed terms');
  check(Array.isArray(raw.samples) && raw.samples.length === Number(terms.slotEnd - terms.slotStart) && raw.samples.length <= 5000,
    400, 'Artifact must cover the entire signed window');
  const expected = runFixedJob();
  raw.samples.forEach((sample, i) => {
    requireFields(sample, ['index','scheduledAt','issuedAt','elapsedMs','resultHash','status']);
    const scheduled = Number(terms.slotStart) * 1000 + i * benchmarkManifest.samplingIntervalMs;
    check(sample.index === i && sample.scheduledAt === scheduled && Number.isSafeInteger(sample.issuedAt) &&
      sample.issuedAt >= scheduled && sample.issuedAt <= scheduled + benchmarkManifest.maxSchedulingDelayMs &&
      Number.isFinite(sample.elapsedMs) && sample.elapsedMs >= 0 && ['ok','failed','wrong-output','timeout'].includes(sample.status) &&
      (sample.resultHash === null || sample.resultHash === expected) &&
      (sample.status !== 'ok' || (sample.resultHash === expected && sample.elapsedMs <= benchmarkManifest.sampleTimeoutMs)),
      400, 'Invalid benchmark sample');
  });
  return raw;
}
async function acceptReport(bucket, config, chain, origin, slotId, input) {
  requireFields(input, ['report','signature','artifact','rawArtifact','reportHash']);
  const { report, signature, rawArtifact } = input;
  requireFields(report, reportTypes.Report.map(f => f.name));
  check(typeof rawArtifact === 'string' && json(input.artifact) === rawArtifact && id(rawArtifact) === report.reportHash &&
    report.reportHash === input.reportHash && String(report.slotId) === slotId, 400, 'Report hash or slot mismatch');
  let signer;
  try { signer = verifyTypedData(marketDomain(config.chainId, config.market, config.domainName ?? 'CapacityRights'), reportTypes, report, signature); } catch { /* invalid typed data */ }
  check(signer === config.verifier, 403, 'Invalid verifier signature');
  const block = await chain.head();
  const { terms } = await chain.offerAndBond(config, slotId, block, true);
  check(termsMatch(config, terms, origin) && BigInt(report.windowStart) === terms.slotStart &&
    BigInt(report.windowEnd) === terms.slotEnd && BigInt(block.timestamp) >= terms.slotEnd &&
    report.benchmarkSpecHash === benchmarkSpecHash && BigInt(report.expiry) === terms.reportDeadline, 409, 'Report does not match sold slot');
  const raw = validateSamples(rawArtifact, config, terms, slotId);
  const metrics = summarizeSamples(raw.samples);
  check(BigInt(metrics.measuredAvailability) === BigInt(report.measuredAvailability) &&
    BigInt(metrics.measuredThroughput) === BigInt(report.measuredThroughput), 409, 'Readings differ from raw samples');
  const key = keyForReport(config, slotId);
  if (!await bucket.put(key, json(input), createCondition)) {
    const prior = await object(bucket, key);
    check(prior?.data.reportHash === input.reportHash && prior.data.signature === signature, 409, 'A different signed report already exists');
  }
  return { ok: true, reportHash: report.reportHash };
}

// Return null for paths owned by the evidence viewer. The Worker holds no signing key.
export async function handleCapacityRequest(req, env = {}, options = {}) {
  const url = new URL(req.url), path = url.pathname, origin = url.origin;
  const ingest = path.startsWith('/ingest/capacity/');
  const agentPath = /^\/(provider(?:-v2)?|verifier)(?:\/|$)/.exec(path);
  if (!ingest && !agentPath) return null;
  let stage = 'route', operatorAuthorized = false;
  const step = value => { stage = value; };
  try {
    const route = agentPath ? path.slice(agentPath[0].endsWith('/') ? agentPath[0].length - 1 : agentPath[0].length) : '';
    const provider = agentPath && agentPath[1] !== 'verifier';
    if (provider && route === '/benchmark' && req.method === 'GET') return send({ benchmarkManifest, benchmarkSpecHash });
    const bucket = env.BUCKET;
    check(bucket, 503, 'Private capacity storage unavailable');
    if (ingest) {
      check(req.method === 'PUT', 405, 'Use PUT for capacity ingestion');
      check(await authorizedUpload(req, env.VOWSHIFT_INGEST_TOKEN, env.INGEST_TOKEN), 401, 'Operator authorization required');
      operatorAuthorized = true;
    }
    if (ingest && path === '/ingest/capacity/config') {
      step('config-body');
      const input = await body(req, 16_384);
      step('config-validation');
      const next = parseConfig(input);
      const chain = capacityChain(next.chainId, env, options.rpcFetch);
      Object.assign(next, await chain.verifyMarket(next.market, step));
      step('config-storage-read');
      const key = scope(next) + 'config.json', old = await object(bucket, key);
      step('config-storage-create');
      if (old) check(json({ ...old.data, domainName: old.data.domainName ?? 'CapacityRights' }) === json(next), 409, 'Market is already bound to different role metadata');
      else check(await bucket.put(key, json(next), createCondition), 409, 'Role configuration changed; retry');
      step('config-storage-current');
      await bucket.put(prefix + 'current.json', json(next));
      return send({ ok: true, chainId: next.chainId, market: next.market });
    }
    // Archived markets remain reachable with ?chainId=...&market=..., including before an old slot ends.
    let configKey = prefix + 'current.json';
    if (url.searchParams.has('market') || url.searchParams.has('chainId')) {
      const market = safeAddress(url.searchParams.get('market')), chainId = url.searchParams.get('chainId');
      check(['11155111','84532'].includes(chainId), 400, 'Unknown historical market chain');
      configKey = scope({ market, chainId }) + 'config.json';
    }
    const config = (await object(bucket, configKey))?.data;
    check(config, 503, 'Capacity market has not been configured');
    const chain = capacityChain(config.chainId, env, options.rpcFetch);
    if (ingest) {
      if (path === '/ingest/capacity/offers') return send(await uploadOffers(bucket, config, chain, origin, await body(req, 300_000)));
      const match = /^\/ingest\/capacity\/reports\/(\d+)$/.exec(path);
      if (match) return send(await acceptReport(bucket, config, chain, origin, normalizeSlotId(match[1]), await body(req, 3_600_000)));
      throw new ServiceError(404, 'Unknown capacity upload route');
    }
    if (route === '/identity' && req.method === 'GET') {
      const block = await chain.head(), role = provider ? 'provider' : 'verifier';
      return send({ role, name: config[role + 'Name'], address: config[role], chainId: config.chainId, market: config.market,
        endpoint: origin + '/' + agentPath[1], blockNumber: block.number, benchmarkSpecHash });
    }
    if (!provider) {
      const match = /^\/reports\/(\d+)$/.exec(route);
      check(match && req.method === 'GET', 404, 'Unknown verifier evidence route');
      const result = await object(bucket, keyForReport(config, match[1]));
      check(result, 404, 'No signed report published');
      return send(result.data);
    }
    const base = '/' + agentPath[1];
    if (route === '/offers' && req.method === 'GET') {
      const stored = await object(bucket, scope(config) + 'offers.json');
      return send({ candidates: await available(config, chain, origin, stored?.data.candidates ?? [], base) });
    }
    const methods = { '/access/challenge': 'challenge', '/access/activate': 'activate', '/workloads/run': 'run', '/measurements/sample': 'sample' };
    const method = methods[route];
    check(method && req.method === 'POST', 404, 'Unknown provider operation');
    const service = createProvider({
      chainId: config.chainId, marketAddress: config.market, providerAddress: config.provider,
      store: r2AccessStore(bucket, scope(config) + agentPath[1] + '/'), clock: options.clock,
      throttleMs: options.throttleMs ?? 160,
      readSlot: async slotId => {
        const cacheKey = origin + base + '/' + config.chainId + '/' + config.market + '/' + slotId;
        const now = (options.clock ?? Date.now)();
        if (method === 'sample') {
          const cached = activeMeasurements.get(cacheKey);
          if (cached && cached.expires > now) return cached.slot;
        }
        const block = await chain.head(), row = await chain.offerAndBond(config, slotId, block, true);
        check(termsMatch(config, row.terms, origin) && serviceEndpointMatches(row.terms.providerEndpoint, origin, base) &&
          fullyBonded(row.terms, row.bond), 403, 'Slot is outside this funded provider service');
        const slot = { ...row.terms, owner: row.owner, ownershipVersion: row.ownershipVersion };
        if (BigInt(block.timestamp) >= slot.slotStart && BigInt(block.timestamp) < slot.slotEnd) {
          for (const [key, cached] of activeMeasurements) if (cached.expires <= now) activeMeasurements.delete(key);
          if (activeMeasurements.size < 128) activeMeasurements.set(cacheKey, { slot, expires: Number(slot.slotEnd) * 1000 });
        }
        return slot;
      },
    });
    return send(await service[method](await body(req, 16_384)));
  } catch (error) {
    const trusted = error instanceof ServiceError;
    const status = trusted ? error.status : 503;
    const data = { error: trusted ? error.message : 'Capacity service unavailable' };
    if (operatorAuthorized && status >= 500) data.diagnostic = diagnostic(error, stage);
    return send(data, status);
  }
}
