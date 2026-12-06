import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEns, resolveStudioProvider } from '../apps/hosted/sponsor-ens.mjs';
import { recordKeys } from '../services/agent/discovery.mjs';

const provider = '0xB5d5f2c99411ff8a4d5C8338fb56331c80Dec60b';
const verifier = '0x37B5D012Fa97b90f25b2C9F3310070a9660B2398';
const market = '0x93Cc4D45F83C9c50dBB730994994108a9b2bb8f6';
const site = 'https://capacity-rights-deal-room.cherryhen515.chatgpt.site';
const name = 'provider.capacity-rights-4a1a.eth';
// Sepolia governed slot #1 from its published offer, including the signed price and service URL.
const bookedOffer = {
  provider, providerName: name, verifier, providerEndpoint: site + '/provider',
  machineClass: 'Controlled CPU worker', region: 'local-lab',
  benchmarkSpecHash: '0x207f75757f809d7f3b50ca0df42bc90b7b41fb24169b52f940b5c780c9ce661a',
  paymentToken: '0x4ff8070F0543e92860FAF94417E7059c74Bb545d',
  price: 12000000n, bondAmount: 8000000n, availabilityThreshold: 9900n, throughputThreshold: 9n,
  slotStart: 1796558569n, slotEnd: 1796558689n, expiry: 1796558568n, reportDeadline: 1796558989n,
  offerNonce: 1n, resaleAllowed: true,
};

function pinnedClient({ chainId = 11155111, endpoint = site + '/provider', treasury = provider, offer = bookedOffer } = {}) {
  const blockNumber = 12282386n;
  const reads = [];
  let heads = 0;
  return {
    reads, get heads() { return heads; },
    async getChainId() { return chainId; },
    async getBlockNumber() { ++heads; return blockNumber; },
    async getEnsAddress(params) {
      reads.push(params);
      return [name, 'provider.vowshift.eth'].includes(params.name) ? provider : verifier;
    },
    async getEnsText(params) {
      reads.push(params);
      const isProvider = [name, 'provider.vowshift.eth'].includes(params.name);
      if (params.key === recordKeys.endpoint) return isProvider ? endpoint : site + '/verifier';
      if (params.key === recordKeys.role) return isProvider ? 'provider' : 'verifier';
      return null;
    },
    async readContract(params) {
      reads.push(params);
      return params.functionName === 'provider' ? treasury : offer;
    },
  };
}

test('ENS discovery pins the registry and market reads to one block, resolves service URLs and validates the published signature', async () => {
  const client = pinnedClient({ endpoint: site + '/provider-v2' });
  const result = await checkEns({}, { client });
  assert.equal(client.heads, 1);
  assert.ok(client.reads.length >= 6 && client.reads.every(read => read.blockNumber === 12282386n));
  assert.equal(result.blockNumber, 12282386);
  assert.equal(result.provider.address, provider);
  assert.equal(result.verifier.address, verifier);
  assert.deepEqual(result.flow.map(row => row.value), [name, '0xB5d5f2…Dec60b', 'Matched at block 12,282,386']);
  assert.equal(result.links[0].url, 'https://vowshift.cherryhen515.chatgpt.site/provider-v2/offers');
  const renamed = await checkEns({ENS_PROVIDER_NAME:'provider.vowshift.eth', ENS_VERIFIER_NAME:'verifier.vowshift.eth'}, { client: pinnedClient() });
  assert.equal(renamed.provider.name,'provider.vowshift.eth');
  assert.equal(renamed.verifier.name,'verifier.vowshift.eth');
  assert.ok(renamed.facts.some(fact => fact.value === bookedOffer.providerName));
  const changed = pinnedClient({ offer: { ...bookedOffer, price: 1n } });
  await assert.rejects(checkEns({}, { client: changed }), /signed terms/);
});

test('ENS lookup rejects an unapproved service endpoint and fails closed when the network or studio provider changes', async () => {
  const spoofed = pinnedClient({ endpoint: 'https://unrelated.invalid/provider' });
  await assert.rejects(checkEns({}, { client: spoofed }), /outside the registered/);
  const wrongChain = pinnedClient({ chainId: 1 });
  await assert.rejects(checkEns({}, { client: wrongChain }), /Ethereum Sepolia/);
  assert.equal(wrongChain.reads.length, 0);
  const wrongTreasury = pinnedClient({ treasury: verifier });
  await assert.rejects(checkEns({}, { client: wrongTreasury }), /do not match/);
});

test('a reservation verifies the ENS signer against both the deployed market and configured bond provider', async () => {
  const client = pinnedClient();
  assert.deepEqual(await resolveStudioProvider({}, { market, provider }, { client }),
    { name, address: provider, blockNumber: 12282386 });
  assert.equal(client.heads, 1);
  assert.equal(client.reads.length, 2);
  assert.ok(client.reads.every(read => read.blockNumber === 12282386n));
  await assert.rejects(resolveStudioProvider({}, { market, provider: verifier }, { client }), /do not match/);
  await assert.rejects(resolveStudioProvider({}, { market }, { client }), /missing from the deployment/);
});
