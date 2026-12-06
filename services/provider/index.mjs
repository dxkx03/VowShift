import { createApiServer } from './http.mjs';
import { benchmarkManifest, benchmarkSpecHash } from './benchmark.mjs';
export { createProvider } from './access.mjs';

export function createProviderServer(service, { getOffers = async () => [] } = {}) {
  return createApiServer({
    'GET /benchmark': () => ({ benchmarkManifest, benchmarkSpecHash }),
    'GET /offers': async () => ({ candidates: await getOffers() }),
    'POST /access/challenge': service.challenge,
    'POST /access/activate': service.activate,
    'POST /workloads/run': service.run,
    'POST /measurements/sample': service.sample,
  });
}
