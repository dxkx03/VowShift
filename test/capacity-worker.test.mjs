import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ganache from 'ganache';
import { BrowserProvider, Contract, ContractFactory, Wallet, keccak256 } from 'ethers';
import { compileContracts } from '../contracts/compile.mjs';
import { marketDomain, offerTypes } from '../packages/shared/protocol.mjs';
import { handleCapacityRequest } from '../apps/hosted/capacity-worker.mjs';
import { runFixedJob } from '../services/provider/workload.mjs';
import { benchmarkManifest, benchmarkSpecHash, measureSlot } from '../services/verifier/index.mjs';

function memoryR2() {
  const records = new Map();
  let serial = 0;
  return {
    get: async key => records.get(key) ?? null,
    async put(key, data, { onlyIf } = {}) {
      const old = records.get(key);
      if (onlyIf?.etagDoesNotMatch === '*' && old) return null;
      if (onlyIf?.etagMatches && old?.etag !== onlyIf.etagMatches) return null;
      const value = { etag: String(++serial), json: async () => JSON.parse(data) };
      records.set(key, value);
      return value;
    },
  };
}

test('Node and worker use the committed source and match the reference SHA-256 batch', async () => {
  const source = await readFile(new URL('../services/provider/workload.mjs', import.meta.url));
  assert.equal(keccak256(source), benchmarkManifest.scriptHash);
  let result = Buffer.from('capacity-rights-controlled-compute-v1');
  for (let i = 0; i < 512; i++) result = createHash('sha256').update(result).digest();
  assert.equal(runFixedJob(), '0x' + result.toString('hex'));
});

test('authenticated operator receives a safe stage when hosted RPC fetch fails', async () => {
  const provider = Wallet.createRandom().address, verifier = Wallet.createRandom().address;
  const config = { chainId: '11155111', market: provider, provider, verifier, providerName: 'provider.eth', verifierName: 'verifier.eth' };
  const env = { BUCKET: memoryR2(), INGEST_TOKEN: 'private-test-operator-token', VOWSHIFT_INGEST_TOKEN:'vowshift-operator-test-token' };
  const call = token => handleCapacityRequest(new Request('https://capacity.example/ingest/capacity/config', {
    method: 'PUT', body: JSON.stringify(config),
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
  }), env, { rpcFetch: async () => { throw new TypeError('Illegal invocation with private URL and token ' + env.INGEST_TOKEN); } });
  assert.deepEqual(await (await call('invalid')).json(), { error: 'Operator authorization required' });
  const response = await call(env.INGEST_TOKEN);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: 'Capacity RPC connection failed',
    diagnostic: { stage: 'rpc-head', kind: 'TypeError', reason: 'invalid-receiver' },
  });
  assert.equal((await call(env.VOWSHIFT_INGEST_TOKEN)).status,503);
});

test('Worker validates actual EVM listings, switches holder access, and serves only signed verifier reports', async t => {
  // Local EVM with the testnet chain ID to exercise the same worker configuration and typed-data domains.
  const chainId = 11155111;
  const node = ganache.provider({ chain: { chainId, hardfork: 'shanghai' }, logging: { quiet: true } });
  const rpc = new BrowserProvider(node, undefined, { cacheTimeout: -1, pollingInterval: 20 });
  t.after(async () => { rpc.destroy(); await node.disconnect(); });
  const [issuer, buyerA, buyerB, verifier] = Object.values(node.getInitialAccounts()).map(k => new Wallet(k.secretKey, rpc));
  const artifacts = compileContracts();
  const deploy = async (name, ...args) => {
    const a = artifacts[name];
    const contract = await new ContractFactory(a.abi, a.bytecode, issuer).deploy(...args);
    return contract.waitForDeployment();
  };
  const token = await deploy('TestPaymentToken');
  const market = await deploy('ReservationMarket', token.target);
  const escrow = new Contract(await market.escrow(), artifacts.BondEscrow.abi, issuer);
  for (const wallet of [issuer, buyerA, buyerB]) await (await token.mint(wallet.address, 100_000_000)).wait();
  await (await token.approve(escrow.target, 16_000_000)).wait();
  await (await token.connect(buyerA).approve(market.target, 12_000_000)).wait();
  await (await token.connect(buyerB).approve(market.target, 9_000_000)).wait();
  const start = (await rpc.getBlock('latest')).timestamp + 60;
  let now = (start - 30) * 1000;
  const url = 'https://vowshift.cherryhen515.chatgpt.site';
  const domain = marketDomain(chainId, market.target);
  const offer = {
    provider: issuer.address, providerName: 'provider.capacity.eth', machineClass: 'Controlled CPU', region: 'local',
    providerEndpoint: url + '/provider', benchmarkSpecHash, slotStart: start, slotEnd: start + 2, price: 12_000_000,
    bondAmount: 8_000_000, availabilityThreshold: 9900, throughputThreshold: 9, paymentToken: token.target, resaleAllowed: true,
    verifier: verifier.address, expiry: start - 1, offerNonce: 1, reportDeadline: start + 120,
  };
  // This listing preserves the service URL signed before the Site hostname changed.
  const alt = { ...offer, offerNonce: 2, providerEndpoint: 'https://capacity-rights-deal-room.cherryhen515.chatgpt.site/provider-v2' };
  const candidates = [];
  for (const o of [offer, alt]) {
    const signature = await issuer.signTypedData(domain, offerTypes, o);
    await (await market.listSignedOffer(o, signature)).wait();
    candidates.push({ slotId: String(o.offerNonce), offer: o, signature });
  }
  const env = { BUCKET: memoryR2(), INGEST_TOKEN: 'test-case-operator-capability' };
  const rpcFetch = async (_, options) => {
    assert.equal(options.redirect, 'manual');
    const requests = JSON.parse(options.body);
    const replies = await Promise.all(requests.map(async ({ id, method, params }) => {
      try { return { jsonrpc: '2.0', id, result: await node.request({ method, params }) }; }
      catch (error) { return { jsonrpc: '2.0', id, error: { code: 3, message: error.message } }; }
    }));
    return Response.json(replies);
  };
  const call = (path, method = 'GET', data, authenticated = false) => handleCapacityRequest(new Request(url + path, {
    method, headers: { 'content-type': 'application/json', ...(authenticated ? { authorization: 'Bearer ' + env.INGEST_TOKEN } : {}) },
    ...(data ? { body: JSON.stringify(data) } : {}),
  }), env, { rpcFetch, clock: () => now, throttleMs: 0 });
  const request = async (...args) => {
    const response = await call(...args);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  assert.equal(await call('/api/status'), null);
  assert.equal((await request('/provider/benchmark')).benchmarkSpecHash, benchmarkSpecHash);
  const config = { chainId, market: market.target, provider: issuer.address, verifier: verifier.address,
    providerName: offer.providerName, verifierName: 'verifier.capacity.eth' };
  assert.equal((await call('/ingest/capacity/config', 'PUT', config)).status, 401);
  await request('/ingest/capacity/config', 'PUT', config, true);
  assert.equal((await request('/verifier/identity')).address, verifier.address);
  assert.equal((await call('/verifier/measurements', 'POST', { slotId: 1 })).status, 404);
  assert.equal((await call('/ingest/capacity/offers', 'PUT', {
    candidates: [{ ...candidates[0], signature: candidates[1].signature }],
  }, true)).status, 400);
  await request('/ingest/capacity/offers', 'PUT', { candidates }, true);
  assert.deepEqual((await request('/provider/offers')).candidates.map(c => c.slotId), ['1']);
  assert.deepEqual((await request('/provider-v2/offers')).candidates.map(c => c.slotId), ['2']);

  await (await market.connect(buyerA).buy(1)).wait();
  assert.deepEqual((await request('/provider/offers')).candidates, []);
  async function activate(wallet) {
    const args = { slotId: 1, wallet: wallet.address };
    const challenge = await request('/provider/access/challenge','POST',args);
    const signature = await wallet.signMessage(challenge.message);
    const pending = { ...args, signature, challengeId: challenge.challengeId };
    const responses = await Promise.all([call('/provider/access/activate','POST',pending),call('/provider/access/activate','POST',pending)]);
    assert.deepEqual(responses.map(r=>r.status).sort(), [200,403]);
    return (await responses.find(r=>r.status===200).json()).credential;
  }
  const a = await activate(buyerA);
  await (await market.connect(buyerA).postAsk(1,9_000_000)).wait();
  await (await market.connect(buyerB).acceptAsk(1,buyerA.address,9_000_000)).wait();
  assert.equal((await call('/provider/workloads/run','POST',{slotId:1,credential:a})).status,403);
  const b = await activate(buyerB);
  now = start * 1000;
  assert.equal((await request('/provider/workloads/run','POST',{slotId:1,credential:b})).resultHash,runFixedJob());
  assert.equal((await call('/provider-v2/workloads/run','POST',{slotId:1,credential:b})).status,403);
  const observation = await measureSlot({ chainId, marketAddress: market.target, slotId: 1, signer: verifier,
    readSlot: async () => offer, clock: () => now, sleep: async ms => { now += ms; },
    sample: args => request('/provider/measurements/sample','POST',args) });
  assert.equal(observation.report.measuredAvailability,10000);
  await node.request({ method: 'evm_increaseTime', params: [65] });
  await node.request({ method: 'evm_mine', params: [] });
  assert.equal((await call('/verifier/reports/1')).status,404);
  await request('/ingest/capacity/reports/1','PUT',observation,true);
  const replay = await request('/verifier/reports/1');
  assert.equal(replay.reportHash,observation.reportHash);
  assert.equal(replay.signature,observation.signature);
});
