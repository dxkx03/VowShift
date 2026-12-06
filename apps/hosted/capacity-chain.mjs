import { Interface, getAddress } from 'ethers';
import { offerTypes } from '../../packages/shared/protocol.mjs';
import { ServiceError } from '../../services/provider/errors.mjs';

const tuple = offerTypes.Offer.map(field => field.type + ' ' + field.name).join(',');
const abi = new Interface([
  'function escrow() view returns(address)', 'function token() view returns(address)',
  'function market() view returns(address)', 'function symbol() view returns(string)',
  'function decimals() view returns(uint8)', 'function state(uint256) view returns(uint8)',
  'function eip712Domain() view returns(bytes1 fields,string name,string version,uint256 chainId,address verifyingContract,bytes32 salt,uint256[] extensions)',
  'function bonds(uint256) view returns(address funder,uint256 amount,bool closed)',
  'function ownerOf(uint256) view returns(address)', 'function ownershipVersion(uint256) view returns(uint256)',
  'function getOffer(uint256) view returns(tuple(' + tuple + '))',
]);
const publicRpcs = {
  '11155111': 'https://ethereum-sepolia-rpc.publicnode.com',
  '84532': 'https://sepolia.base.org',
};

// Each request reads all of its contract state at the same numbered block.
export function capacityChain(chainId, env, fetcher) {
  const endpoint = env.VOWSHIFT_RPC_URL || env.CAPACITY_RPC_URL || env.SEPOLIA_RPC_URL || publicRpcs[chainId];
  if (!publicRpcs[chainId] || !endpoint) throw new ServiceError(503, 'Capacity RPC not configured for this testnet');
  async function rpc(calls) {
    const requests = calls.map(([method, params], index) => ({ jsonrpc: '2.0', id: index + 1, method, params }));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    let result;
    try {
      // Older Worker compatibility dates support manual and follow. Reject 3xx below.
      const init = { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(requests), signal: controller.signal, redirect: 'manual' };
      // Call the native fetch as a global method. Some Worker runtimes require its receiver.
      const response = fetcher ? await fetcher(endpoint, init) : await globalThis.fetch(endpoint, init);
      if (!response.ok) throw new ServiceError(503, 'Capacity RPC returned HTTP ' + response.status);
      try { result = await response.json(); }
      catch { throw new ServiceError(503, 'Capacity RPC returned an invalid JSON response'); }
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      const failure = new ServiceError(503, controller.signal.aborted ? 'Capacity RPC timed out' : 'Capacity RPC connection failed');
      failure.cause = error;
      throw failure;
    } finally { clearTimeout(timeout); }
    if (!Array.isArray(result)) throw new ServiceError(503, 'Capacity RPC did not accept a batch read');
    return requests.map(request => {
      const item = result.find(reply => reply.id === request.id);
      if (item?.error && (item.error.code === 3 || /execution reverted/i.test(item.error.message))) {
        throw new ServiceError(403, 'The requested slot or holder is unavailable');
      }
      if (!item || item.error || item.result == null) throw new ServiceError(503, 'Capacity RPC read failed');
      return item.result;
    });
  }
  async function head() {
    const [actual, block] = await rpc([['eth_chainId', []], ['eth_getBlockByNumber', ['latest', false]]]);
    if (BigInt(actual).toString() !== String(chainId) || !block?.number || !block.timestamp) throw new ServiceError(503, 'Wrong capacity chain');
    return { tag: block.number, number: Number(BigInt(block.number)), timestamp: Number(BigInt(block.timestamp)) };
  }
  async function reads(block, calls) {
    if (!calls.length) return [];
    if (calls.length > 16) {
      const chunks = [];
      for (let i = 0; i < calls.length; i += 16) chunks.push(reads(block, calls.slice(i, i + 16)));
      return (await Promise.all(chunks)).flat();
    }
    const requests = calls.map(([to, name, args]) => [
      'eth_call', [{ to, data: abi.encodeFunctionData(name, args || []) }, block.tag],
    ]);
    const values = await rpc(requests);
    return values.map((data, i) => {
      let outputs;
      try { outputs = abi.decodeFunctionResult(calls[i][1], data); }
      catch { throw new ServiceError(503, 'Capacity RPC returned invalid contract data for ' + calls[i][1]); }
      return outputs.length === 1 ? outputs[0] : outputs;
    });
  }
  async function verifyMarket(market, step = () => {}) {
    step('rpc-head');
    const block = await head();
    step('rpc-market-addresses');
    const [escrow, token, domain] = await reads(block, [[market, 'escrow'], [market, 'token'], [market, 'eip712Domain']]);
    if (domain.fields !== '0x0f' || !['Vowshift', 'CapacityRights'].includes(domain.name) || domain.version !== '1' ||
        domain.chainId !== BigInt(chainId) || getAddress(domain.verifyingContract) !== market || domain.extensions.length) {
      throw new ServiceError(409, 'Unrecognized reservation market signing domain');
    }
    step('rpc-escrow-token');
    const [bound, escrowToken, symbol, decimals] = await reads(block,
      [[escrow, 'market'], [escrow, 'token'], [token, 'symbol'], [token, 'decimals']]);
    if (getAddress(bound) !== market || getAddress(escrowToken) !== getAddress(token) || symbol !== 'TCR' || decimals !== 6n) {
      throw new ServiceError(409, 'Market, escrow, and TCR test token do not match');
    }
    return { escrow, token, domainName: domain.name };
  }
  async function state(config, slotId, block) {
    return Number((await reads(block, [[config.market, 'state', [slotId]]]))[0]);
  }
  async function offerAndBond(config, slotId, block, owner = false) {
    const args = [slotId];
    const calls = [[config.market, 'getOffer', args], [config.escrow, 'bonds', args]];
    if (owner) calls.push([config.market, 'ownerOf', args], [config.market, 'ownershipVersion', args]);
    const [terms, bond, holder, version] = await reads(block, calls);
    return { terms: terms.toObject(), bond, owner: holder, ownershipVersion: version };
  }
  async function listings(config, candidates, block) {
    const states = await reads(block, candidates.map(c => [config.market, 'state', [c.slotId]]));
    const listed = candidates.filter((_, i) => states[i] === 1n);
    const values = await reads(block, listed.flatMap(c => [[config.market, 'getOffer', [c.slotId]], [config.escrow, 'bonds', [c.slotId]]]));
    return listed.map((candidate, i) => ({ candidate, terms: values[i * 2].toObject(), bond: values[i * 2 + 1] }));
  }
  return { head, verifyMarket, state, offerAndBond, listings };
}
