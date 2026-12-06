import { createServer } from 'node:http';

import { ServiceError } from './errors.mjs';
export { normalizeSlotId, ServiceError } from './errors.mjs';

function respond(res, status, payload) {
  const json = JSON.stringify(payload, (_, value) => typeof value === 'bigint' ? value.toString() : value);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(json);
}

export function createApiServer(routes) {
  return createServer(async (req, res) => {
    try {
      const route = routes[req.method + ' ' + req.url.split('?')[0]];
      if (!route) throw new ServiceError(404, 'Unknown route');
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 16_384) throw new ServiceError(413, 'Request body is too large');
        chunks.push(chunk);
      }
      let body = {};
      if (chunks.length) {
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { throw new ServiceError(400, 'Invalid JSON body'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ServiceError(400, 'Expected a JSON object');
      }
      respond(res, 200, await route(body));
    } catch (error) {
      respond(res, error.status ?? 500, { error: error.status ? error.message : 'Service unavailable' });
    }
  });
}

