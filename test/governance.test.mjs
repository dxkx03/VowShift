import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Contract } from 'ethers';
import { connectGovernedLocal, reopenGovernedLocal } from '../services/governance/network.mjs';
import { runProof } from '../services/governance/proof.mjs';

test('official governed Account funds an escrow slot and the allowlist rejects a second target onchain', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vowshift-governance-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const connection = await connectGovernedLocal(dir);
  let result;
  try {
    result = await runProof(connection.governanceNetwork);
  } finally {
    await connection.close();
  }
  assert.equal(result.local, true);
  assert.equal(result.chainId, 31338);
  assert.equal(result.bondAmount, '8000000');
  assert.equal(result.rejection, 'TargetNotWhitelisted');
  assert.notEqual(result.allowed, result.rejected);
  assert.notEqual(result.account, result.implementation);
  assert.equal(result.receipts.find(receipt => receipt.transactionHash === result.allowed).status, 'success');
  assert.equal(result.receipts.find(receipt => receipt.transactionHash === result.rejected).status, 'reverted');
  assert.ok(result.transactions.every(tx => tx.explorer === null));
  const replay = await reopenGovernedLocal(dir);
  try {
    const receipt = await replay.rpc.getTransactionReceipt(result.allowed);
    assert.equal(receipt.status, 1);
    assert.equal((await replay.rpc.getTransactionReceipt(result.rejected)).status, 0);
    const token = new Contract(result.token, ['function balanceOf(address) view returns (uint256)'], replay.rpc);
    assert.equal(await token.balanceOf(result.escrow, { blockTag: receipt.blockNumber - 1 }), 0n);
    assert.equal(await token.balanceOf(result.escrow, { blockTag: receipt.blockNumber }), 8_000_000n);
  } finally {
    await replay.close();
  }
});
