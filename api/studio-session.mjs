import { publicStudioOrigin } from '../packages/shared/config.mjs';

const sessionPath = '/api/studio/session';
const operations = new Set(['', 'transfer', 'render', 'settle', 'invite', 'accept', 'frame/preview', 'frame/0', 'frame/1', 'frame/2', 'frame/3']);
const privateHeaders = { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' };
const problem = (status, error) => Response.json({ error }, { status, headers: privateHeaders });

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const operation = url.searchParams.get('operation') || '';
    if (!operations.has(operation)) return problem(404, 'Unknown studio operation.');
    if (!['GET', 'POST'].includes(request.method)) return problem(405, 'Unsupported studio method.');
    const origin = request.headers.get('origin');
    if ((origin !== null && origin !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
      return problem(403, 'Use the same origin as the studio.');
    }

    // The capability authorizes this session. Browser cookies and hosting headers stay on this origin.
    const headers = new Headers({ origin: publicStudioOrigin });
    for (const key of ['authorization', 'content-type']) {
      if (request.headers.has(key)) headers.set(key, request.headers.get(key));
    }
    const path = operation ? sessionPath + '/' + operation : sessionPath;
    try {
      const response = await fetch(new URL(path, publicStudioOrigin), {
        method: request.method, headers, body: request.body, duplex: 'half', redirect: 'error',
        signal: AbortSignal.timeout(38_000),
      });
      return new Response(response.body, {
        status: response.status,
        headers: { ...privateHeaders, 'content-type': response.headers.get('content-type') || 'application/json' },
      });
    } catch {
      return problem(502, 'The render studio service could not be reached. Retry this action.');
    }
  },
};
