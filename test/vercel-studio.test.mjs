import test from 'node:test';
import assert from 'node:assert/strict';
import studio from '../api/studio-session.mjs';
import { publicStudioOrigin } from '../packages/shared/config.mjs';

const origin = 'https://studio.example';
const endpoint = origin + '/api/studio-session';
const capability = 'Bearer session-test-only';
const privateCache = 'private, no-store';

test('a studio POST forwards its session and JSON, preserving pending and rejected responses', async t => {
  const upstream = t.mock.method(globalThis, 'fetch');
  const input = JSON.stringify({ scene: 'dune', seed: 42, network: 'studio' });
  for (const [operation, status, body] of [
    ['', 202, { pending: { action: 'reserve' } }],
    ['render', 403, { error: 'The old pass was rejected.' }],
  ]) {
    upstream.mock.mockImplementation(async () => Response.json(body, {
      status, headers: { 'set-cookie': 'private-cookie=value' },
    }));
    const url = new URL(endpoint);
    if (operation) url.searchParams.set('operation', operation);
    const response = await studio.fetch(new Request(url, {
      method: 'POST', body: input,
      headers: { origin, authorization: capability, 'content-type': 'application/json', cookie: 'browser-cookie=value' },
    }));
    const [destination, request] = upstream.mock.calls.at(-1).arguments;
    assert.equal(destination.href, publicStudioOrigin + '/api/studio/session' + (operation ? '/' + operation : ''));
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.deepEqual(Object.fromEntries(request.headers), {
      authorization: capability, 'content-type': 'application/json', origin: publicStudioOrigin,
    });
    assert.equal(await new Response(request.body).text(), input);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), privateCache);
    assert.equal(response.headers.has('set-cookie'), false);
    assert.deepEqual(await response.json(), body);
  }
});

test('the holder can read a saved PNG with the same capability on the Vercel origin', async t => {
  const pngHeader = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const upstream = t.mock.method(globalThis, 'fetch', async () =>
    new Response(pngHeader, { headers: { 'content-type': 'image/png' } }));
  const request = new Request(endpoint + '?operation=frame%2F3', { headers: { authorization: capability } });
  const response = await studio.fetch(request);
  const [destination, options] = upstream.mock.calls[0].arguments;
  assert.equal(destination.href, publicStudioOrigin + '/api/studio/session/frame/3');
  assert.equal(options.method, 'GET');
  assert.equal(options.body, null);
  assert.equal(options.headers.get('authorization'), capability);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('cache-control'), privateCache);
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), pngHeader);
});

test('the Vercel adapter declines foreign origins, cross-site requests and unsupported operations locally', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response());
  for (const [url, init, status] of [
    [endpoint, { method: 'POST', headers: { origin: 'https://foreign.example' } }, 403],
    [endpoint, { headers: { 'sec-fetch-site': 'cross-site' } }, 403],
    [endpoint + '?operation=missing', {}, 404],
    [endpoint, { method: 'DELETE' }, 405],
  ]) {
    const response = await studio.fetch(new Request(url, init));
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), privateCache);
  }
  assert.equal(upstream.mock.callCount(), 0);
});
