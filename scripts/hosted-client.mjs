import { currentStudioUrl } from '../packages/shared/config.mjs';
import { getAddress } from 'ethers';
import { benchmarkSpecHash } from '../services/verifier/index.mjs';
import { json } from './evidence.mjs';

export function hostedClient({ siteUrl, token, fetchImpl = fetch }) {
  const site = new URL(currentStudioUrl(siteUrl));
  if (site.protocol !== 'https:' || site.username || site.password || site.search || site.hash || site.pathname !== '/') {
    throw new Error('VOWSHIFT_SITE_URL must be the HTTPS origin of the operator-controlled Vowshift site.');
  }
  if (!token || token.length < 20) throw new Error('Set the hosted site VOWSHIFT_INGEST_TOKEN in the private environment.');

  async function request(url, payload) {
    const publishing = payload !== undefined;
    if (publishing && url.origin !== site.origin) throw new Error('Unexpected ingestion origin.');
    const options = {
      method: publishing ? 'PUT' : 'GET', redirect: 'error', cache: 'no-store',
      headers: publishing ? { authorization: 'Bearer ' + token, 'content-type': 'application/json' } : { accept: 'application/json' },
      signal: AbortSignal.timeout(25_000),
    };
    if (publishing) options.body = json(payload);
    const response = await fetchImpl(url, options);
    if (!response.ok) throw new Error('Hosted service ' + url.pathname + ' returned HTTP ' + response.status);
    return response.json();
  }
  const publish = (path, payload) => request(new URL('/ingest/capacity/' + path, site), payload);
  async function prepare(identities) {
    const provider = new URL(currentStudioUrl(identities.provider.records.endpoint)), verifier = new URL(currentStudioUrl(identities.verifier.records.endpoint));
    if ([provider, verifier].some(url => url.origin !== site.origin || url.search || url.hash || url.username || url.password)) {
      throw new Error('Resolved agent endpoints must belong to the configured hosted Vowshift origin.');
    }
    const base = provider.pathname.replace(/\/$/, '');
    if (!['/provider', '/provider-v2'].includes(base) || verifier.pathname.replace(/\/$/, '') !== '/verifier') {
      throw new Error('ENS records must identify the deployed provider and verifier routes.');
    }
    const benchmark = await request(new URL(base + '/benchmark', site));
    if (benchmark.benchmarkSpecHash !== benchmarkSpecHash) throw new Error('Hosted workload differs from the local verifier manifest.');
  }
  async function configure(chainId, market, identities) {
    const { provider, verifier } = identities;
    const configured = await publish('config', {chainId: String(chainId), market, provider: provider.address, verifier: verifier.address,
      providerName: provider.name, verifierName: verifier.name});
    if (!configured.ok) throw new Error('Hosted provider configuration was not accepted.');
    const identity = await request(new URL('/verifier/identity', site));
    if (identity.role !== 'verifier' || identity.name !== verifier.name || getAddress(identity.address) !== verifier.address ||
        getAddress(identity.market) !== getAddress(market) || String(identity.chainId) !== String(chainId) ||
        currentStudioUrl(identity.endpoint).replace(/\/$/, '') !== currentStudioUrl(verifier.records.endpoint).replace(/\/$/, '')) {
      throw new Error('Hosted verifier identity differs from this market and its resolved ENS records.');
    }
  }
  async function publishOffers(offers) {
    const candidates = offers.map(({slotId, offer, signature, expectedDeliveryBps, provenance}) =>
      ({slotId, offer, signature, expectedDeliveryBps, provenance}));
    const stored = await publish('offers', { candidates });
    if (!stored.ok || !Number.isSafeInteger(stored.count) || stored.count < offers.length) throw new Error('Hosted provider did not accept every signed listing.');
  }
  async function publishReport(slotId, measured) {
    const stored = await publish('reports/' + slotId, measured);
    if (!stored.ok || stored.reportHash !== measured.reportHash) throw new Error('Hosted verifier did not store the signed report.');
    const served = await request(new URL('/verifier/reports/' + slotId, site));
    if (served.reportHash !== measured.reportHash || served.signature !== measured.signature || served.rawArtifact !== measured.rawArtifact) {
      throw new Error('Hosted verifier evidence differs from the signed observation.');
    }
  }
  return { prepare, configure, publishOffers, publishReport };
}
