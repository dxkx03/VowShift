import { getAddress, verifyMessage, verifyTypedData } from 'ethers';
import { benchmarkManifest, benchmarkSpecHash, sampleDomain, sampleTypes } from './benchmark.mjs';
import { normalizeSlotId, ServiceError } from './errors.mjs';
import { runFixedJob } from './workload.mjs';

const challengeTTL = 60_000;
const credentialTTL = 300_000;
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');

function address(value) {
  try { return getAddress(value); }
  catch { throw new ServiceError(400, 'Invalid wallet address'); }
}

function recover(authorize) {
  try { return getAddress(authorize()); }
  catch { throw new ServiceError(403, 'Invalid signature'); }
}

export function memoryAccessStore(clock) {
  const records = new Map();
  function prune() {
    for (const [key, record] of records) if (record.expiresAt <= clock()) records.delete(key);
  }
  return {
    get: (kind, key) => records.get(kind + '/' + key),
    put: (kind, key, value) => { prune(); records.set(kind + '/' + key, value); },
    consume: (key, expected) => records.get('challenge/' + key) === expected && records.delete('challenge/' + key),
    reserve: (key, value) => {
      prune();
      if (records.has('sample/' + key)) return false;
      records.set('sample/' + key, value);
      return true;
    },
  };
}

export function createProvider({ chainId, marketAddress, providerAddress, readSlot, clock = Date.now,
  throttleMs = 160, store = memoryAccessStore(clock) }) {
  const market = address(marketAddress);
  const provider = address(providerAddress);
  if (!Number.isFinite(throttleMs) || throttleMs < 0) throw new Error('Invalid workload throttle');

  async function lookup(id) {
    let slot;
    try {
      slot = await readSlot(id);
    } catch (error) {
      if (error.code === 'CALL_EXCEPTION' && error.reason === 'unknown slot') throw new ServiceError(404, 'Unknown slot');
      if (error.code === 'CALL_EXCEPTION' && error.revert?.name === 'ERC721NonexistentToken') throw new ServiceError(403, 'Slot has no buyer');
      throw error;
    }
    if (!slot) throw new ServiceError(404, 'Unknown slot');
    if (!slot.provider || getAddress(slot.provider) !== provider) throw new ServiceError(403, 'Slot was issued by a different provider');
    if (slot.ownershipVersion == null) throw new Error('readSlot must include ownershipVersion');
    if (clock() >= Number(slot.slotEnd) * 1000) throw new ServiceError(403, 'Slot has ended');
    return slot;
  }

  function holder(slot, wallet, version) {
    if (!slot.owner || getAddress(slot.owner) !== wallet ||
        (version !== undefined && String(slot.ownershipVersion) !== version)) {
      throw new ServiceError(403, 'Wallet is no longer the authorized slot holder');
    }
  }

  function inWindow(slot) {
    if (clock() < Number(slot.slotStart) * 1000 || clock() >= Number(slot.slotEnd) * 1000) {
      throw new ServiceError(403, 'Workload is outside its slot window');
    }
  }

  async function execute(signal) {
    if (throttleMs > 0) await new Promise(resolve => setTimeout(resolve, throttleMs));
    signal?.throwIfAborted();
    return { resultHash: runFixedJob() };
  }

  async function challenge({ slotId, wallet }) {
    const id = normalizeSlotId(slotId);
    const account = address(wallet);
    const slot = await lookup(id);
    holder(slot, account);
    const challengeId = token();
    const expiresAt = Math.min(clock() + challengeTTL, Number(slot.slotEnd) * 1000);
    const message = [
      'Authorize Vowshift workload access', 'Chain: ' + chainId, 'Market: ' + market,
      'Slot: ' + id, 'Wallet: ' + account, 'Ownership version: ' + slot.ownershipVersion,
      'Nonce: ' + challengeId, 'Expires (Unix ms): ' + expiresAt,
    ].join('\n');
    await store.put('challenge', challengeId, { id, account, message, expiresAt, version: String(slot.ownershipVersion) });
    return { challengeId, message, expiresAt };
  }

  async function activate({ slotId, wallet, challengeId, signature }) {
    const id = normalizeSlotId(slotId);
    const account = address(wallet);
    const record = await store.get('challenge', challengeId);
    if (!record || record.used || clock() >= record.expiresAt || record.id !== id || record.account !== account) throw new ServiceError(403, 'Invalid or expired challenge');
    if (recover(() => verifyMessage(record.message, signature)) !== account) throw new ServiceError(403, 'Wrong challenge signer');
    // Consume before awaiting chain I/O so concurrent activations cannot issue two credentials.
    if (!await store.consume(challengeId, record)) throw new ServiceError(403, 'Challenge already used');
    const slot = await lookup(id);
    holder(slot, account, record.version);
    if (clock() >= record.expiresAt) throw new ServiceError(403, 'Challenge expired');
    const credential = token();
    const expiresAt = Math.min(clock() + credentialTTL, Number(slot.slotEnd) * 1000);
    await store.put('credential', credential, { id, account, version: record.version, expiresAt });
    return { credential, expiresAt };
  }

  async function run({ slotId, credential }) {
    const id = normalizeSlotId(slotId);
    const record = await store.get('credential', credential);
    if (!record || clock() >= record.expiresAt || record.id !== id) throw new ServiceError(403, 'Invalid or expired workload credential');
    const slot = await lookup(id);
    holder(slot, record.account, record.version);
    if (clock() >= record.expiresAt) throw new ServiceError(403, 'Workload credential expired');
    inWindow(slot);
    return execute();
  }

  async function sample({ slotId, sampleIndex, issuedAt, nonce, signature }, { signal } = {}) {
    const id = normalizeSlotId(slotId);
    const slot = await lookup(id);
    inWindow(slot);
    if (slot.benchmarkSpecHash?.toLowerCase() !== benchmarkSpecHash) throw new ServiceError(409, 'Benchmark hash mismatch');
    const index = Number(sampleIndex);
    const time = Number(issuedAt);
    const start = Number(slot.slotStart) * 1000 + index * benchmarkManifest.samplingIntervalMs;
    if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(time) ||
        time < start || time >= start + benchmarkManifest.samplingIntervalMs ||
        time > clock() || clock() >= start + benchmarkManifest.samplingIntervalMs) {
      throw new ServiceError(403, 'Sample request is outside its scheduled interval');
    }
    const signed = { slotId: id, sampleIndex: index, issuedAt: time, nonce };
    // Previously deployed verifier services sign the original domain. Both share the same nonce store.
    const verified = ['Vowshift', 'CapacityRights'].some(name =>
      recover(() => verifyTypedData(sampleDomain(chainId, market, name), sampleTypes, signed, signature)) === getAddress(slot.verifier));
    if (!verified) throw new ServiceError(403, 'Invalid measurement operator');
    const nonceKey = nonce.toLowerCase();
    if (!await store.reserve(nonceKey, { expiresAt: start + benchmarkManifest.samplingIntervalMs })) {
      throw new ServiceError(403, 'Sample request already used');
    }
    return execute(signal);
  }

  return { challenge, activate, run, sample };
}

