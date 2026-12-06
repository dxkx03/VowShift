import { id } from 'ethers';
import { benchmarkInput, rounds } from './workload.mjs';

export const benchmarkManifest = Object.freeze({
  version: 1,
  workload: 'Controlled CPU SHA-256 chain',
  scriptHash: '0x83945af4768bada03fa180c31f22a9b16514220737b66104c872f3659929f30e',
  inputSetHash: id(benchmarkInput),
  batchSize: rounds,
  model: 'none',
  duration: 'entire signed slot',
  warmupJobs: 0,
  samplingIntervalMs: 1000,
  sampleTimeoutMs: 850,
  maxSchedulingDelayMs: 120,
  clock: 'UTC Unix wall clock for scheduling, monotonic verifier clock for elapsed time',
  throughput: 'floor(1000 * successful jobs / sum of successful round-trip milliseconds)',
  availability: 'floor(10000 * correct jobs returned on time / scheduled jobs)',
});
export const benchmarkSpecHash = id(JSON.stringify(benchmarkManifest));

export const sampleTypes = {
  Sample: [
    { name: 'slotId', type: 'uint256' },
    { name: 'sampleIndex', type: 'uint256' },
    { name: 'issuedAt', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
};

export function sampleDomain(chainId, marketAddress, marketName) {
  const name = marketName === 'CapacityRights' ? 'Capacity Rights measurement access' : 'Vowshift measurement access';
  return { name, version: '1', chainId, verifyingContract: marketAddress };
}

export function summarizeSamples(samples) {
  if (!samples.length) throw new Error('Benchmark requires at least one observation');
  const successful = samples.filter(sample => sample.status === 'ok');
  const elapsedMs = successful.reduce((sum, sample) => sum + sample.elapsedMs, 0);
  return {
    measuredAvailability: Math.floor(10_000 * successful.length / samples.length),
    measuredThroughput: elapsedMs ? Math.floor(1000 * successful.length / elapsedMs) : 0,
  };
}

