import { projectSetting } from '../packages/shared/config.mjs';
import { parseArgs } from 'node:util';
import { availableOffers, inventoryContext } from './inventory.mjs';
import { readRun, validRunId, json } from './evidence.mjs';

const { values } = parseArgs({ options: { config: { type: 'boolean' }, inventory: { type: 'boolean' }, report: { type: 'string' } } });
if (!values.config && !values.inventory && !values.report) throw new Error('Choose --config, --inventory, or --report <run ID>');
const origin = new URL(projectSetting('SITE_URL'));
if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
  throw new Error('VOWSHIFT_SITE_URL must be the hosted HTTPS origin');
}
const secret = process.env.VOWSHIFT_INGEST_TOKEN || process.env.INGEST_TOKEN;
if (!secret || secret.length < 20) throw new Error('Private ingestion secret required');
async function upload(path, data, market) {
  const url = new URL('/ingest/capacity/' + path, origin);
  if (market) {
    url.searchParams.set('chainId', String(market.chainId));
    url.searchParams.set('market', market.marketAddress);
  }
  const res = await fetch(url, { method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret }, body: json(data) });
  if (!res.ok) throw new Error('Capacity upload ' + path + ' returned HTTP ' + res.status);
  console.log('Uploaded', path);
}

if (values.config || values.inventory) {
  const ctx = await inventoryContext();
  try {
    if (![origin.origin + '/provider', origin.origin + '/provider-v2'].includes(ctx.endpoint)) {
      throw new Error('PROVIDER_PUBLIC_URL must point to this capacity service');
    }
    if (values.config) {
      const providerName = process.env.ENS_PROVIDER_NAME || ctx.previous?.identities?.provider?.name;
      const verifierName = process.env.ENS_VERIFIER_NAME || ctx.previous?.identities?.verifier?.name;
      if (!providerName || !verifierName) throw new Error('Specify ENS_PROVIDER_NAME and ENS_VERIFIER_NAME');
      await upload('config', { chainId: String(ctx.chainId), market: ctx.marketAddress,
        provider: ctx.providerAddress, verifier: ctx.verifierAddress, providerName, verifierName });
    }
    if (values.inventory) {
      const candidates = await availableOffers(ctx);
      if (!candidates.length) throw new Error('No current signed and funded slots for this endpoint');
      await upload('offers', { candidates }, ctx);
    }
  } finally { ctx.rpc.destroy(); }
}
if (values.report) {
  if (!validRunId(values.report)) throw new Error('Invalid run ID');
  const run = readRun(values.report);
  if (!run?.measurement || !run.contracts?.market || !['11155111','84532'].includes(String(run.chainId))) {
    throw new Error('Select a public testnet run with a signed measurement');
  }
  await upload('reports/' + run.measurement.report.slotId, run.measurement,
    { chainId: run.chainId, marketAddress: run.contracts.market });
}
