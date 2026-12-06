import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Wallet, id, verifyTypedData } from 'ethers';
import { originalStudioOrigin, publicStudioOrigin } from '../packages/shared/config.mjs';
import { marketDomain, reportTypes } from '../packages/shared/protocol.mjs';
import { createProvider, createProviderServer } from '../services/provider/index.mjs';
import { sampleDomain, sampleTypes } from '../services/provider/benchmark.mjs';
import { benchmarkSpecHash, createHttpSampler, createVerifier, measureSlot, summarizeSamples } from '../services/verifier/index.mjs';

const chainId = 31337;
const marketAddress = Wallet.createRandom().address;
const providerAddress = Wallet.createRandom().address;
const a = Wallet.createRandom();
const b = Wallet.createRandom();
const signer = Wallet.createRandom();

function setup() {
  const slot = {
    owner: a.address, provider: providerAddress, ownershipVersion: 1n, verifier: signer.address, benchmarkSpecHash,
    slotStart: 200, slotEnd: 202, reportDeadline: 212,
  };
  let now = 195_000;
  const clock = () => now;
  const readSlot = async key => key === '1' ? { ...slot } : null;
  const advance = ms => { now += ms; };
  const opts = { chainId, marketAddress, providerAddress, readSlot, clock, throttleMs: 0 };
  return { slot, opts, service: createProvider(opts), advance, sleep: async ms => advance(ms) };
}

async function requestCredential(service, wallet) {
  const request = { slotId: '1', wallet: wallet.address };
  const challenge = await service.challenge(request);
  const input = { ...request, challengeId: challenge.challengeId, signature: await wallet.signMessage(challenge.message) };
  return { ...(await service.activate(input)), input };
}

test('provider binds a challenge to the current holder, slot and ownership version', async () => {
  const { slot, service, advance } = setup();
  slot.provider = b.address;
  await assert.rejects(service.challenge({ slotId: 1, wallet: a.address }), /different provider/);
  slot.provider = providerAddress;
  await assert.rejects(service.challenge({ slotId: 1, wallet: b.address }), /holder/);
  const request = { slotId: 1, wallet: a.address };
  const challenge = await service.challenge(request);
  const invalid = { ...request, challengeId: challenge.challengeId, signature: await b.signMessage(challenge.message) };
  await assert.rejects(service.activate(invalid), /Wrong challenge signer/);
  const { credential, input } = await requestCredential(service, a);
  await assert.rejects(service.activate(input), /Invalid or expired challenge/);
  await assert.rejects(service.run({ slotId: 2, credential }), /credential/);
  await assert.rejects(service.run({ slotId: 1, credential }), /outside/);
  slot.owner = b.address;
  slot.ownershipVersion++;
  // Ownership is checked even before the slot begins, for visible resale evidence.
  await assert.rejects(service.run({ slotId: 1, credential }), /authorized slot holder/);
  const validB = await requestCredential(service, b);
  advance(5000);
  assert.match((await service.run({ slotId: 1, credential: validB.credential })).resultHash, /^0x[0-9a-f]{64}$/);
  slot.owner = a.address;
  slot.ownershipVersion++;
  await assert.rejects(service.run({ slotId: 1, credential }), /authorized slot holder/);
  advance(2000);
  await assert.rejects(service.run({ slotId: 1, credential: validB.credential }), /credential/);
});

test('verifier-only sample tokens are bound to the market, interval and nonce', async () => {
  const { opts, service, advance } = setup();
  advance(5000);
  const request = { slotId: '1', sampleIndex: 0, issuedAt: opts.clock(), nonce: id('sample') };
  const valid = await signer.signTypedData(sampleDomain(chainId, marketAddress), sampleTypes, request);
  const wrong = await a.signTypedData(sampleDomain(chainId, marketAddress), sampleTypes, request);
  await assert.rejects(service.sample({ ...request, signature: wrong }), /measurement operator/);
  const legacy = await signer.signTypedData(sampleDomain(chainId, marketAddress, 'CapacityRights'), sampleTypes, request);
  await service.sample({ ...request, signature: legacy });
  await assert.rejects(service.sample({ ...request, signature: valid }), /already used/);
  advance(1000);
  await assert.rejects(service.sample({ ...request, signature: valid }), /scheduled interval/);
});

test('a verifier signs actual samples, preserves identical receipts across restarts, and accounts for an unavailable interval', async t => {
  const { service, opts, sleep } = setup();
  const artifactDir = await mkdtemp(join(tmpdir(), 'vowshift-measurements-'));
  t.after(() => rm(artifactDir, { force: true, recursive: true }));
  let calls = 0;
  const sample = async request => {
    calls++;
    if (request.sampleIndex === 1) throw new Error('Input service unavailable');
    return service.sample(request);
  };
  const options = { ...opts, signer, sample, sleep, artifactDir };
  const verifier = createVerifier(options);
  const [result, duplicate] = await Promise.all([verifier.measure({ slotId: 1 }), verifier.measure({ slotId: 1 })]);
  assert.deepEqual(duplicate, result);
  assert.deepEqual(await createVerifier(options).measure({ slotId: 1 }), result);
  assert.equal(calls, 2);
  assert.equal(result.report.reportHash, id(result.rawArtifact));
  assert.deepEqual(JSON.parse(result.rawArtifact), result.artifact);
  assert.equal(result.report.measuredAvailability, 5000);
  assert.deepEqual(summarizeSamples(result.artifact.samples), {
    measuredAvailability: result.report.measuredAvailability, measuredThroughput: result.report.measuredThroughput,
  });
  assert.equal(result.artifact.samples[0].status, 'ok');
  assert.equal(result.artifact.samples[1].status, 'failed');
  assert.equal(verifyTypedData(marketDomain(chainId, marketAddress), reportTypes, result.report, result.signature), signer.address);
});

test('verifier refuses a changed benchmark, unexpected signer, or missed beginning', async () => {
  const { slot, service, opts, sleep, advance } = setup();
  const args = { ...opts, slotId: '1', signer, sample: service.sample, sleep };
  await assert.rejects(measureSlot({ ...args, signer: b }), /Verifier differs/);
  slot.benchmarkSpecHash = id('changed');
  await assert.rejects(measureSlot(args), /Benchmark hash mismatch/);
  slot.benchmarkSpecHash = benchmarkSpecHash;
  advance(6200);
  await assert.rejects(measureSlot(args), /missed its sampling window/);
});

test('provider HTTP routes serve offers, authorized work, and verifier sampling', async t => {
  const { service, slot, opts, sleep } = setup();
  const server = createProviderServer(service, { getOffers: async () => [{ slotId: 1n }] });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port;
  slot.providerEndpoint = endpoint;
  assert.equal((await (await fetch(endpoint + '/benchmark')).json()).benchmarkSpecHash, benchmarkSpecHash);
  assert.deepEqual((await (await fetch(endpoint + '/offers')).json()).candidates, [{ slotId: '1' }]);
  const denied = await fetch(endpoint + '/workloads/run', { method: 'POST', body: JSON.stringify({ slotId: 1, credential: 'unknown' }) });
  assert.equal(denied.status, 403);
  const request = { slotId: 1, wallet: a.address };
  const challenge = await (await fetch(endpoint + '/access/challenge', { method: 'POST', body: JSON.stringify(request) })).json();
  const activated = await (await fetch(endpoint + '/access/activate', {
    method: 'POST', body: JSON.stringify({ ...request, challengeId: challenge.challengeId, signature: await a.signMessage(challenge.message) }),
  })).json();
  assert.ok(activated.credential);
  const result = await measureSlot({ ...opts, slotId: 1, signer, sleep, sample: createHttpSampler(endpoint) });
  assert.equal(result.report.measuredAvailability, 10_000);
});


test('verifier measures the renamed service while committing to the original signed endpoint', async t => {
  const { slot, opts, service, sleep } = setup();
  slot.providerEndpoint = originalStudioOrigin + '/provider';
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(String(url));
    return Response.json(await service.sample(JSON.parse(options.body)));
  });
  const measure = endpoint => measureSlot({ ...opts, slotId: 1, signer, sleep, sample: createHttpSampler(endpoint) });
  await assert.rejects(measure(publicStudioOrigin + '/provider-v2'), /differs from signed/);
  const result = await measure(slot.providerEndpoint);
  assert.deepEqual(calls, Array(2).fill(publicStudioOrigin + '/provider/measurements/sample'));
  assert.equal(result.artifact.providerEndpoint, slot.providerEndpoint);
  assert.equal(result.report.measuredAvailability, 10000);
});
