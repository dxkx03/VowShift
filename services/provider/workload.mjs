import { sha256, toUtf8Bytes } from 'ethers';

// A fixed CPU stand-in for the contracted workload. One job is the entire batch.
export const benchmarkInput = 'capacity-rights-controlled-compute-v1';
export const rounds = 512;

export function runFixedJob() {
  let block = toUtf8Bytes(benchmarkInput);
  for (let index = 0; index < rounds; index += 1) {
    block = sha256(block);
  }
  return block;
}
