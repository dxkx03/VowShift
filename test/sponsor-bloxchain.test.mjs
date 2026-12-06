import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder, Interface, ZeroAddress, ZeroHash, toQuantity } from 'ethers';
import guardAbi from '@bloxchain/sdk/abi/GuardController.abi.json' with { type: 'json' };
import factoryAbi from '@bloxchain/sdk/abi/BasicFactory.abi.json' with { type: 'json' };
import engineAbi from '@bloxchain/sdk/abi/EngineBlox.abi.json' with { type: 'json' };
import { checkBloxchain } from '../apps/hosted/sponsor-bloxchain.mjs';

const account = '0x27E80FE1d6fE8bA779B05fCe50440167969E33cC';
const escrow = '0x88421618560E24311500a630C95B9aA5F4aE0B25';
const token = '0x4ff8070F0543e92860FAF94417E7059c74Bb545d';
const fn = '0x735b22a1';
const abi = new Interface([
  ...guardAbi.filter(x => ['executeGuardConfigBatch', 'ComponentEvent', 'requestAndApproveExecution'].includes(x.name)),
  ...factoryAbi.filter(x => x.name === 'isClone'),
  ...engineAbi.filter(x => ['TransactionEvent', 'TargetNotWhitelisted'].includes(x.name)),
  'event BondLocked(uint256 indexed slotId,address indexed funder,uint256 amount)',
]);
const coder = AbiCoder.defaultAbiCoder();
const log = (address, name, args) => ({ address, ...abi.encodeEventLog(name, args) });

function network({ choice = 'fund', archive = true, changed = false, bondAmount = 8_000_000n, wrongReason = false, otherChain = false } = {}) {
  const funding = choice === 'fund', destination = funding ? escrow : token;
  const block = toQuantity(funding ? 12282107 : 12282111);
  const transaction = abi.getFunction('requestAndApproveExecution');
  const args = structuredClone(coder.getDefaultValue(transaction.inputs));
  const meta = args[0];
  meta[1][0] = 11155111n; // MetaTxParams.chainId and handlerContract
  meta[1][2] = account;
  meta[0][3][1] = destination; // TxRecord.params.target and executionSelector
  meta[0][3][5] = fn;
  const input = abi.encodeFunctionData(transaction, args);
  const batchSelector = abi.getFunction('executeGuardConfigBatch').selector;
  const settings = [ [2, ZeroAddress], [0, escrow] ];
  if (changed) settings.push([0, token]);
  const configuration = settings.map(([action, target], i) => ({
    ...log(account, 'ComponentEvent', [batchSelector, coder.encode(['uint8', 'bytes4', 'address'], [action, fn, target])]),
    blockNumber: toQuantity(12282101), logIndex: toQuantity(i), removed: false,
  }));
  const logs = funding ? [
    log(account, 'TransactionEvent', [6, fn, 5, account, escrow, ZeroHash, ZeroHash]),
    log(escrow, 'BondLocked', [1, account, bondAmount]),
  ] : [];
  return async (_endpoint, { body }) => {
    const replies = JSON.parse(body).map(({ method, params, id }) => {
      let result;
      if (method === 'eth_chainId') result = otherChain ? '0x1' : '0xaa36a7';
      else if (method === 'eth_getBlockByNumber') result = { number: block, hash: ZeroHash };
      else if (method === 'eth_getLogs') result = configuration;
      else if (method === 'eth_getTransactionByHash') result = { to: account, from: account, hash: params[0], input, gas: '0x10000', blockHash: ZeroHash, blockNumber: block };
      else if (method === 'eth_getTransactionReceipt') result = { to: account, transactionHash: params[0], blockHash: ZeroHash, blockNumber: block, status: funding ? '0x1' : '0x0', logs };
      else if (method === 'eth_call' && params[1] === 'latest') result = abi.encodeFunctionResult('isClone', [true]);
      else if (method === 'eth_call') {
        assert.equal(params[0].data, input);
        assert.equal(params[1], toQuantity(BigInt(block) - 1n));
        if (!archive) return { id, error: { code: -32602, message: 'Archive access unavailable' } };
        if (!funding) return { id, error: { code: 3, data: abi.encodeErrorResult('TargetNotWhitelisted', [wrongReason ? escrow : token, fn]) } };
        result = abi.encodeFunctionResult(transaction, [6n]);
      } else assert.fail('Unexpected RPC method ' + method);
      return { id, result };
    });
    return Response.json(replies.reverse());
  };
}

test('verifies the official Account, guard events, funding receipt and historical execution', async () => {
  const result = await checkBloxchain({}, 'fund', { fetch: network() });
  assert.equal(result.allowed, true);
  assert.equal(result.verification, 'historical-execution');
  assert.equal(result.flow[2].value, '8 TCR locked');
  await assert.rejects(checkBloxchain({}, 'fund', { fetch: network({ bondAmount: 7_000_000n }) }), /inconsistent/);
});

test('checks the decoded guard error exactly and labels verification when archive execution is unavailable', async () => {
  for (const archive of [true, false]) {
    const result = await checkBloxchain({}, 'blocked', { fetch: network({ choice: 'blocked', archive }) });
    assert.equal(result.allowed, false);
    assert.equal(result.target, token);
    assert.equal(result.verification, archive ? 'historical-execution' : 'receipt-and-policy');
    assert.equal(result.flow[2].value, 'Transfer blocked');
  }
  await assert.rejects(checkBloxchain({}, 'blocked', { fetch: network({ choice: 'blocked', wrongReason: true }) }), /inconsistent/);
});

test('an unapproved choice, mismatched network or changed guard rule cannot produce a verified result', async () => {
  await assert.rejects(checkBloxchain({}, 'random', { fetch: () => assert.fail('unexpected fetch') }), error => error.status === 400);
  await assert.rejects(checkBloxchain({}, 'fund', { fetch: network({ otherChain: true }) }), /inconsistent/);
  await assert.rejects(checkBloxchain({}, 'blocked', { fetch: network({ choice: 'blocked', changed: true }) }), /inconsistent/);
});
