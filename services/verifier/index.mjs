import { currentStudioUrl } from '../../packages/shared/config.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, link, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { getAddress, id } from 'ethers';
import { marketDomain, reportTypes } from '../../packages/shared/protocol.mjs';
import { benchmarkManifest, benchmarkSpecHash, sampleDomain, sampleTypes, summarizeSamples } from '../provider/benchmark.mjs';
import { createApiServer, normalizeSlotId, ServiceError } from '../provider/http.mjs';
import { runFixedJob } from '../provider/workload.mjs';

export { benchmarkManifest, benchmarkSpecHash, summarizeSamples };
const expectedResult = runFixedJob();

export function createHttpSampler(providerEndpoint) {
  const currentEndpoint = currentStudioUrl(providerEndpoint);
  const endpoint = new URL(currentEndpoint.replace(/\/?$/, '/') + 'measurements/sample');
  const sample = async (request, { signal } = {}) => {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request), signal, redirect: 'error',
    });
    if (!response.ok) throw new Error('Provider rejected sample (' + response.status + ')');
    return response.json();
  };
  sample.providerEndpoint = new URL(currentEndpoint).href.replace(/\/$/, '');
  return sample;
}

async function takeSample(sample, request, budgetMs) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Sample timed out'));
    }, budgetMs);
  });
  const start = performance.now();
  try {
    const result = await Promise.race([sample(request, { signal: controller.signal }), deadline]);
    const elapsedMs = performance.now() - start;
    return {
      elapsedMs, resultHash: result?.resultHash === expectedResult ? expectedResult : null,
      status: elapsedMs > budgetMs ? 'timeout' : result?.resultHash === expectedResult ? 'ok' : 'wrong-output',
    };
  } catch {
    return { elapsedMs: performance.now() - start, resultHash: null, status: controller.signal.aborted ? 'timeout' : 'failed' };
  } finally {
    clearTimeout(timer);
  }
}

// Call at or before the slot start. The verifier waits for real observation times.
export async function measureSlot({ slotId, readSlot, chainId, marketAddress, domainName, signer, sample, clock = Date.now, sleep = delay }) {
  const idString = normalizeSlotId(slotId);
  const slot = await readSlot(idString);
  if (!slot) throw new ServiceError(404, 'Unknown slot');
  const verifier = getAddress(await signer.getAddress());
  if (verifier !== getAddress(slot.verifier)) throw new ServiceError(403, 'Verifier differs from the signed terms');
  if (slot.benchmarkSpecHash?.toLowerCase() !== benchmarkSpecHash) throw new ServiceError(409, 'Benchmark hash mismatch');
  if (sample.providerEndpoint && (!slot.providerEndpoint ||
      new URL(currentStudioUrl(slot.providerEndpoint)).href.replace(/\/$/, '') !== sample.providerEndpoint)) {
    throw new ServiceError(409, 'Measurement endpoint differs from signed provider endpoint');
  }
  const start = Number(slot.slotStart) * 1000;
  const end = Number(slot.slotEnd) * 1000;
  const reportDeadline = Number(slot.reportDeadline) * 1000;
  if (![start, end, reportDeadline].every(Number.isSafeInteger) || end <= start || reportDeadline <= end) {
    throw new ServiceError(409, 'Invalid signed slot window');
  }
  const { samplingIntervalMs, sampleTimeoutMs, maxSchedulingDelayMs } = benchmarkManifest;
  const observationCount = (end - start) / samplingIntervalMs;
  const samples = [];
  for (let index = 0; index < observationCount; index++) {
    const scheduledAt = start + index * samplingIntervalMs;
    while (clock() < scheduledAt) await sleep(scheduledAt - clock());
    const issuedAt = clock();
    if (issuedAt - scheduledAt > maxSchedulingDelayMs) {
      throw new ServiceError(409, 'Verifier missed its sampling window and cannot attest to full-slot delivery');
    }
    const request = {
      slotId: idString, sampleIndex: index, issuedAt,
      nonce: '0x' + randomBytes(32).toString('hex'),
    };
    request.signature = await signer.signTypedData(sampleDomain(chainId, marketAddress, domainName), sampleTypes, request);
    const budget = Math.min(sampleTimeoutMs, scheduledAt + samplingIntervalMs - clock());
    if (budget <= 0) throw new ServiceError(409, 'Verifier authorization missed its sampling window');
    const result = await takeSample(sample, request, budget);
    samples.push({ index, scheduledAt, issuedAt, ...result });
  }
  while (clock() < end) await sleep(end - clock());
  if (clock() >= reportDeadline + 1000) throw new ServiceError(409, 'Reporting deadline has passed');
  const artifact = {
    version: 1, benchmarkManifest, benchmarkSpecHash, providerEndpoint: slot.providerEndpoint ?? null,
    chainId: String(chainId), marketAddress: getAddress(marketAddress), slotId: idString, verifier,
    windowStart: String(slot.slotStart), windowEnd: String(slot.slotEnd), samples,
  };
  const rawArtifact = JSON.stringify(artifact);
  const reportHash = id(rawArtifact);
  const report = {
    slotId: idString, benchmarkSpecHash, windowStart: artifact.windowStart, windowEnd: artifact.windowEnd,
    ...summarizeSamples(samples), reportHash, nonce: idString, expiry: String(slot.reportDeadline),
  };
  const signature = await signer.signTypedData(marketDomain(chainId, marketAddress, domainName), reportTypes, report);
  return { report, signature, artifact, rawArtifact, reportHash };
}

async function readRecord(filename) {
  try { return JSON.parse(await readFile(filename, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// The live service returns the same report to duplicate and concurrent callers.
// Supplying artifactDir also preserves signed observations across restarts.
export function createVerifier(options) {
  const pending = new Map();
  const market = getAddress(options.marketAddress);
  const directory = options.artifactDir && join(options.artifactDir, String(BigInt(options.chainId)), market);

  async function run(slotId) {
    if (!directory) return measureSlot({ ...options, slotId });
    const filename = join(directory, slotId + '.json');
    const saved = await readRecord(filename);
    if (saved) return saved;
    const record = await measureSlot({ ...options, slotId });
    await mkdir(directory, { recursive: true });
    const temporary = join(directory, '.' + randomUUID() + '.tmp');
    await writeFile(temporary, JSON.stringify(record), { flag: 'wx' });
    try {
      await link(temporary, filename);
      return record;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return readRecord(filename);
    } finally {
      await unlink(temporary);
    }
  }

  function measure({ slotId }) {
    const key = normalizeSlotId(slotId);
    if (!pending.has(key)) {
      pending.set(key, run(key).catch(error => {
        pending.delete(key);
        throw error;
      }));
    }
    return pending.get(key);
  }
  return { measure };
}

export function createVerifierServer(verifier) {
  return createApiServer({ 'POST /measurements': verifier.measure });
}
