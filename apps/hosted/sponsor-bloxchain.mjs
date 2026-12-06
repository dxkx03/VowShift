import { Interface, getAddress, toQuantity } from 'ethers';
import guardAbi from '@bloxchain/sdk/abi/GuardController.abi.json' with { type: 'json' };
import engineAbi from '@bloxchain/sdk/abi/EngineBlox.abi.json' with { type: 'json' };
import factoryAbi from '@bloxchain/sdk/abi/BasicFactory.abi.json' with { type: 'json' };
import { ServiceError } from '../../services/provider/errors.mjs';

// These fixed public records belong to the governed TCR reservation on Ethereum Sepolia.
const account = '0x27E80FE1d6fE8bA779B05fCe50440167969E33cC';
const factory = '0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8';
const escrow = '0x88421618560E24311500a630C95B9aA5F4aE0B25';
const token = '0x4ff8070F0543e92860FAF94417E7059c74Bb545d';
const selector = '0x735b22a1';
const accountCreated = 12282100;
const cases = {
  fund: { hash: '0xe46100e000cd29b76f65b93fb652652c31f25cd62748786fd6a0860ec2992318', block: 12282107, target: escrow },
  blocked: { hash: '0x8f1628a06df575e928aefd5c29e9798d685960f1727784c60ce4391814bc1d20', block: 12282111, target: token },
};
const abi = new Interface([
  ...guardAbi.filter(entry => ['executeGuardConfigBatch', 'requestAndApproveExecution', 'ComponentEvent'].includes(entry.name)),
  ...engineAbi.filter(entry => ['TransactionEvent', 'TargetNotWhitelisted'].includes(entry.name)),
  ...factoryAbi.filter(entry => entry.name === 'isClone'),
  'event BondLocked(uint256 indexed slotId,address indexed funder,uint256 amount)',
]);
const explorer = 'https://sepolia.etherscan.io';
const configurationTopics = abi.encodeFilterTopics('ComponentEvent', [abi.getFunction('executeGuardConfigBatch').selector]);

function verify(condition) {
  if (!condition) throw new ServiceError(502, 'Sepolia returned inconsistent Bloxchain policy evidence. Please retry.');
}

async function batch(endpoint, calls, fetcher) {
  const requests = calls.map(([method, params], id) => ({ jsonrpc: '2.0', id: id + 1, method, params }));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);
  try {
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(requests), redirect: 'manual', signal: controller.signal };
    const response = fetcher ? await fetcher(endpoint, init) : await globalThis.fetch(endpoint, init);
    if (!response.ok) throw new ServiceError(503, 'The Sepolia RPC could not be reached. Please retry.');
    const replies = await response.json();
    verify(Array.isArray(replies) && replies.length === requests.length);
    return requests.map(({ id }) => {
      const reply = replies.find(item => item.id === id);
      verify(reply);
      return reply;
    });
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError(503, 'The Sepolia RPC could not be reached. Please retry.');
  } finally { clearTimeout(timeout); }
}

// The GuardController emits the action, selector and destination for each policy change.
// Rebuild the rule from public logs starting at the Account mint and ending before the decision.
function fundingTargets(logs, endBlock) {
  const targets = new Set();
  let registered = false;
  const ordered = [...logs].sort((a, b) => Number(a.blockNumber) - Number(b.blockNumber) || Number(a.logIndex) - Number(b.logIndex));
  for (const log of ordered) {
    verify(!log.removed && getAddress(log.address) === account && Number(log.blockNumber) >= accountCreated && Number(log.blockNumber) <= endBlock);
    const [batchSelector, bytes] = abi.decodeEventLog('ComponentEvent', log.data, log.topics);
    verify(batchSelector === abi.getFunction('executeGuardConfigBatch').selector);
    const [action, fn, destination] = abi.getAbiCoder().decode(['uint8', 'bytes4', 'address'], bytes);
    if (fn !== selector) continue;
    // IGuardController.GuardConfigActionType: add, remove, register, unregister.
    if (action === 0n) targets.add(destination);
    if (action === 1n) targets.delete(destination);
    if (action === 2n) registered = true;
    if (action === 3n) { registered = false; targets.clear(); }
  }
  verify(registered && targets.size === 1 && targets.has(escrow));
  return targets;
}

function eventLogs(receipt, address, name) {
  const topic = abi.getEvent(name).topicHash;
  return receipt.logs.filter(log => getAddress(log.address) === address && log.topics[0] === topic)
    .map(log => abi.decodeEventLog(name, log.data, log.topics));
}

// Historical execution needs an archive RPC. The mined receipt and policy logs remain independently readable.
async function historicalReplay(endpoint, tx, priorBlock, expectedTarget, completedId, fetcher) {
  let reply;
  try {
    [reply] = await batch(endpoint, [['eth_call', [{ from: tx.from, to: tx.to, data: tx.input, gas: tx.gas }, toQuantity(priorBlock)]]], fetcher);
  } catch (error) {
    if (error.status === 503) return false;
    throw error;
  }
  if (reply.error) {
    const data = reply.error.data;
    if (typeof data !== 'string' || !/^0x[0-9a-f]{8,}$/i.test(data)) return false;
    const reason = abi.parseError(data);
    verify(expectedTarget === token && reason?.name === 'TargetNotWhitelisted' && reason.args[0] === token && reason.args[1] === selector);
    return true;
  }
  verify(expectedTarget === escrow && abi.decodeFunctionResult('requestAndApproveExecution', reply.result)[0] === completedId);
  return true;
}

export async function checkBloxchain(env, choice, { fetch: fetcher } = {}) {
  if (!Object.hasOwn(cases, choice)) throw new ServiceError(400, 'Choose the escrow or the unapproved destination.');
  const { hash, block, target } = cases[choice];
  const endpoint = env.STUDIO_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  const priorBlock = block - 1;
  const calls = [
    ['eth_chainId', []],
    ['eth_call', [{ to: factory, data: abi.encodeFunctionData('isClone', [account]) }, 'latest']],
    ['eth_getTransactionByHash', [hash]],
    ['eth_getTransactionReceipt', [hash]],
    ['eth_getLogs', [{ address: account, fromBlock: toQuantity(accountCreated), toBlock: toQuantity(priorBlock), topics: configurationTopics }]],
    ['eth_getBlockByNumber', [toQuantity(block), false]],
  ];
  const rows = await batch(endpoint, calls, fetcher);
  if (rows.some(row => row.error || row.result == null)) throw new ServiceError(503, 'The Sepolia policy records are unavailable. Please retry.');
  const [network, cloneResult, tx, receipt, logs, header] = rows.map(row => row.result);
  verify(Number(network) === 11155111 && abi.decodeFunctionResult('isClone', cloneResult)[0]);
  verify(tx.hash === hash && receipt.transactionHash === hash && Number(tx.blockNumber) === block && Number(receipt.blockNumber) === block &&
    receipt.blockHash === header.hash && tx.blockHash === header.hash && getAddress(tx.to) === account && getAddress(receipt.to) === account);
  const [signed] = abi.decodeFunctionData('requestAndApproveExecution', tx.input);
  const operation = signed.txRecord.params;
  verify(signed.params.chainId === 11155111n && signed.params.handlerContract === account && operation.target === target && operation.executionSelector === selector);
  const allowed = fundingTargets(logs, priorBlock).has(target);
  verify(allowed === (choice === 'fund') && Number(receipt.status) === Number(allowed));
  let completedId;
  if (allowed) {
    const completed = eventLogs(receipt, account, 'TransactionEvent').find(event => event.status === 5n && event.functionHash === selector && event.target === escrow);
    const lock = eventLogs(receipt, escrow, 'BondLocked');
    verify(completed && lock.length === 1 && lock[0].slotId === 1n && lock[0].funder === account && lock[0].amount === 8_000_000n);
    completedId = completed.txId;
  } else { verify(receipt.logs.length === 0); }
  const replayed = await historicalReplay(endpoint, tx, priorBlock, target, completedId, fetcher);
  return {
    title: allowed ? 'Bond funding allowed' : 'Destination blocked',
    summary: allowed ? 'The Account allowed fundOffer to reach the escrow. The escrow recorded an 8 TCR bond for slot 1.' :
      'The broadcaster sent fundOffer to the TCR token contract. The Account allowed that function only at the escrow address. The transaction reverted.',
    flow: [
      { label: 'From', value: 'Bloxchain Account' },
      { label: 'Destination', value: allowed ? 'Bond escrow' : 'TCR token contract' },
      { label: 'Outcome', value: allowed ? '8 TCR locked' : 'Transfer blocked' },
    ],
    facts: [
      { label: 'Sponsor tool', value: '@bloxchain/sdk · GuardController' },
      { label: 'Funding rule', value: 'fundOffer → bond escrow' },
      { label: 'Chosen destination', value: allowed ? 'Bond escrow' : 'TCR token contract' },
      { label: 'Mined result', value: (allowed ? '8 TCR locked' : 'Reverted') + ' · block ' + block.toLocaleString('en-US') },
      { label: 'Live check', value: replayed ? (allowed ? 'Original call replayed successfully' : 'Replay returned TargetNotWhitelisted') : 'Factory, policy events and receipt verified' },
    ],
    links: [{ label: 'Transaction receipt', url: explorer + '/tx/' + hash }, { label: 'Governed Account', url: explorer + '/address/' + account },
      { label: 'Guard configuration', url: explorer + '/tx/0x899ea4d6e9500d67be3ecb5b8d8c960853d1849dbf77bb21f09fd8f48feb2d27' }],
    scope: 'Governed TCR reservation on Ethereum Sepolia', verification: replayed ? 'historical-execution' : 'receipt-and-policy',
    block, target, account, allowed,
  };
}
