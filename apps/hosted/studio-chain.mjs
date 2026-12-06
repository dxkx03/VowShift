import {
  AbiCoder,
  Interface,
  Transaction,
  Wallet,
  computeAddress,
  computeHmac,
  formatUnits,
  getAddress,
  isHexString,
  keccak256,
  toQuantity,
} from 'ethers';
import { ServiceError } from '../../services/provider/errors.mjs';
import { authorizeStudioFunding, governedAbi, governedCall, guardedRequest, studioFactory, validateTreasury, verifyFundingLogs } from './studio-governed.mjs';
import { assertStudioQuote } from './studio-quote.mjs';

const chainId = 11155111;
const abi = new Interface([
  'function relayer() view returns(address)',
  'function verifier() view returns(address)',
  'function provider() view returns(address)',
  'function token() view returns(address)',
  'function actionBlock(bytes32 slotKey,uint8 action) view returns(uint64)',
  'function slots(bytes32 slotKey) view returns(address buyerA,address holder,uint64 expiresAt,uint8 phase,bytes32 artifactHash,uint64 payout,uint64 refund)',
  'function reserve(bytes32 slotKey,address buyerA)',
  'function resell(bytes32 slotKey,address buyerB)',
  'function settle(bytes32 slotKey,uint32[4] elapsedMs,bytes32 artifactHash,bytes signature)',
  'function balanceOf(address holder) view returns(uint256)',
  'function ownerOf(uint256 tokenId) view returns(address)',
  'event Reserved(bytes32 indexed slotKey,address indexed buyerA,uint256 price,uint256 bond)',
  'event Resold(bytes32 indexed slotKey,address indexed seller,address indexed buyer,uint256 price)',
  'event Settled(bytes32 indexed slotKey,address indexed beneficiary,bytes32 indexed artifactHash,uint256 payout,uint256 refund,uint256 qualityBps)',
]);
const stages = { reserve: [1, 'Reserved'], resell: [2, 'Resold'], settle: [3, 'Settled'] };
const reportTypes = {
  StudioReport: [
    { name: 'slotKey', type: 'bytes32' },
    { name: 'holder', type: 'address' },
    { name: 'elapsedMs', type: 'uint32[4]' },
    { name: 'artifactHash', type: 'bytes32' },
  ],
};
const coder = AbiCoder.defaultAbiCoder();
const maxFee = 2_000_000_000n;
const maxPriority = 100_000_000n;
const minPriority = 1_000_000n;
const maxGas = 1_500_000n;
const replacementMs = 90_000;
const small = (a, b) => (a < b ? a : b);
const large = (a, b) => (a > b ? a : b);
const credits = (v) => Number(formatUnits(v, 6));
const requireChain = (ok, message, status = 503) => {
  if (!ok) throw new ServiceError(status, message);
};
const eq = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const isHash = (v) => typeof v === 'string' && isHexString(v, 32);
const optionalHash = (v) => (isHash(v) ? v : null);

export class StudioChainPending extends ServiceError {
  constructor(hash = null, message = 'Waiting for the Sepolia transaction to confirm.') {
    super(202, message);
    this.hash = optionalHash(hash);
    this.retryAfter = 4;
  }
}

function call(to, name, args = [], tag = 'latest') {
  return ['eth_call', [{ to, data: abi.encodeFunctionData(name, args) }, tag]];
}
const decoded = (name, data) => abi.decodeFunctionResult(name, data);
function one(name, data) {
  return decoded(name, data)[0];
}

export function studioArtifactCommitment(slotKey, frames) {
  requireChain(
    isHash(slotKey) && Array.isArray(frames) && frames.length === 4,
    'Four delivered studio frames are required.',
    409,
  );
  const elapsedMs = [],
    digests = [];
  for (const [index, f] of frames.entries()) {
    const hash = typeof f.sha256 === 'string' && !f.sha256.startsWith('0x') ? '0x' + f.sha256 : f.sha256;
    requireChain(
      f.index === index &&
        isHash(hash) &&
        Number.isSafeInteger(f.elapsedMs) &&
        f.elapsedMs > 0 &&
        f.elapsedMs <= 0xffffffff,
      'Invalid stored studio frame observation.',
      409,
    );
    elapsedMs.push(f.elapsedMs);
    digests.push(hash);
  }
  const artifactHash = keccak256(
    coder.encode(['bytes32', 'uint32[4]', 'bytes32[4]'], [slotKey, elapsedMs, digests]),
  );
  return { elapsedMs, artifactHash };
}

class RpcError extends ServiceError {
  constructor(method, serverMessage) {
    super(503, 'Sepolia RPC could not complete ' + method + '. Retry shortly.');
    this.alreadyKnown =
      /already known|already imported|already in (?:the )?pool|nonce too low|underpriced|transaction already exists/i.test(
        serverMessage,
      );
    this.insufficient = /insufficient funds/i.test(serverMessage);
    this.reverted = /revert/i.test(serverMessage);
  }
}

function rpcClient(endpoint, fetcher) {
  async function batch(calls) {
    const requests = calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: i + 1, method, params }));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8500);
    try {
      const init = {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(requests),
        redirect: 'manual',
        signal: controller.signal,
      };
      const response = fetcher ? await fetcher(endpoint, init) : await globalThis.fetch(endpoint, init);
      requireChain(response.ok, 'Sepolia RPC is temporarily unavailable. Retry shortly.');
      const results = await response.json();
      requireChain(Array.isArray(results), 'Sepolia RPC returned an invalid batch.');
      return requests.map(({ id, method }) => {
        const row = results.find((a) => a.id === id);
        if (!row || row.error || !Object.hasOwn(row, 'result'))
          throw new RpcError(method, String(row?.error?.message || ''));
        return row.result;
      });
    } catch (error) {
      if (error instanceof ServiceError) throw error;
      throw new ServiceError(503, 'The Sepolia RPC connection was interrupted. Retry this action.');
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    batch,
    async read(method, params) {
      return (await batch([[method, params]]))[0];
    },
  };
}

export function createStudioChain(env, options = {}) {
  let config, relayer, verifier, market, token, treasury, funder;
  try {
    config =
      typeof env.STUDIO_CHAIN_CONFIG === 'string'
        ? JSON.parse(env.STUDIO_CHAIN_CONFIG)
        : env.STUDIO_CHAIN_CONFIG;
    market = getAddress(config.market);
    token = getAddress(config.token);
    relayer = new Wallet(env.STUDIO_RELAYER_KEY);
    verifier = new Wallet(env.STUDIO_VERIFIER_KEY);
    if (config.version === 2) {
      treasury = getAddress(config.treasury);
      funder = new Wallet(env.STUDIO_FUNDING_KEY);
      if (funder.address !== getAddress(config.fundingSigner) || getAddress(config.factory) !== studioFactory)
        throw Error('Invalid funding role');
    }
  } catch {
    throw new ServiceError(503, 'The sponsored Sepolia studio is not configured.');
  }
  requireChain(
    env.BUCKET &&
      isHash(config.marketCodeHash) &&
      isHash(config.tokenCodeHash) &&
      relayer.address !== verifier.address,
    'Incomplete Sepolia deployment configuration.',
  );
  const endpoint = env.STUDIO_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  requireChain(new URL(endpoint).protocol === 'https:', 'A secure Sepolia RPC is required.');
  const rpc = rpcClient(endpoint, options.fetch);
  const journal =
    'capacity-rights/studio-chain/v1/' + chainId + '/' + relayer.address.toLowerCase() + '/active.json';
  const now = options.now || Date.now;
  // Original Sepolia manifests predate the reportDomainName field.
  const domain = { name: config.reportDomainName ?? 'Capacity Render Studio', version: '1', chainId, verifyingContract: market };
  let cachedProvider;
  function actor(slotKey, role, tag = 'solo') {
    // Custodied wallets derive from a secret seed and a domain-separated role; only addresses leave this module.
    const input = coder.encode(
      ['string', 'uint256', 'address', 'bytes32', 'string', 'string'],
      ['studio-custody-v1', chainId, market, slotKey, role, role === 'A' ? '' : tag],
    );
    return computeAddress(computeHmac('sha256', env.STUDIO_RELAYER_KEY, input));
  }
  async function verifiedBlock() {
    const [network, head] = await rpc.batch([
      ['eth_chainId', []],
      ['eth_getBlockByNumber', ['latest', false]],
    ]);
    requireChain(
      Number(BigInt(network)) === chainId && head?.number && head?.hash,
      'The studio requires Ethereum Sepolia.',
    );
    requireChain(
      Number(BigInt(head.number)) >= Number(config.fromBlock),
      'Sepolia RPC has not reached the studio deployment.',
    );
    if (!cachedProvider) {
      const [code, tokenCode, rawRelayer, rawVerifier, rawProvider, rawToken] = await rpc.batch([
        ['eth_getCode', [market, head.number]],
        ['eth_getCode', [token, head.number]],
        ...['relayer', 'verifier', 'provider', 'token'].map((name) => call(market, name, [], head.number)),
      ]);
      requireChain(
        keccak256(code) === config.marketCodeHash && keccak256(tokenCode) === config.tokenCodeHash,
        'The deployed Sepolia studio code does not match its manifest.',
      );
      requireChain(
        one('relayer', rawRelayer) === relayer.address &&
          one('verifier', rawVerifier) === verifier.address &&
          one('token', rawToken) === token,
        'The Sepolia studio roles or token do not match this deployment.',
      );
      const provider = one('provider', rawProvider);
      if (config.provider)
        requireChain(
          eq(config.provider, provider),
          'The Sepolia provider does not match this deployment.',
        );
      if (treasury) {
        const proof = await rpc.batch([
          governedCall(market, 'treasury', [], head.number),
          governedCall(studioFactory, 'isClone', [treasury], head.number),
          governedCall(treasury, 'getFunctionWhitelistTargets', [governedAbi.getFunction('fundAndReserve').selector], head.number, funder.address),
        ]);
        validateTreasury(config, ...proof);
      }
      cachedProvider = provider;
    }
    return head;
  }
  async function published(action, slotKey, tag, frames, atBlock, quote) {
    const [stage, eventName] = stages[action];
    const inclusion = one(
      'actionBlock',
      (await rpc.batch([call(market, 'actionBlock', [slotKey, stage], atBlock)]))[0],
    );
    if (!inclusion) return null;
    const block = toQuantity(inclusion),
      signature = abi.getEvent(eventName).topicHash;
    const [logs, rawSlot] = await rpc.batch([
      ['eth_getLogs', [{ fromBlock: block, toBlock: block, address: market, topics: [signature, slotKey] }]],
      call(market, 'slots', [slotKey], block),
    ]);
    requireChain(logs.length === 1 && !logs[0].removed, 'Awaiting a consistent Sepolia event and block.');
    const log = logs[0],
      args = abi.decodeEventLog(eventName, log.data, log.topics),
      slot = decoded('slots', rawSlot);
    const buyerA = actor(slotKey, 'A'),
      buyerB = actor(slotKey, 'B', tag);
    requireChain(slot.buyerA === buyerA, 'The Sepolia reservation identifies another buyer.', 409);
    if (action === 'reserve')
      requireChain(
        args.buyerA === buyerA && args.price === 12_000_000n && args.bond === 8_000_000n,
        'The reservation receipt does not match its terms.',
      );
    if (action === 'resell')
      requireChain(
        args.seller === buyerA && args.buyer === buyerB && args.price === 10_000_000n,
        'The Sepolia sale belongs to a different buyer.',
        409,
      );
    if (action === 'settle') {
      const { artifactHash } = studioArtifactCommitment(slotKey, frames);
      requireChain(
        args.beneficiary === buyerB &&
          args.artifactHash === artifactHash &&
          args.payout + args.refund === 8_000_000n,
        'The Sepolia settlement differs from the measured frames or holder.',
        409,
      );
    }
    const [receipt, canonical, balA, balB, balProvider, balMarket] = await rpc.batch([
      ['eth_getTransactionReceipt', [log.transactionHash]],
      ['eth_getBlockByNumber', [block, false]],
      ...[buyerA, buyerB, treasury ?? cachedProvider, market].map((addr) => call(token, 'balanceOf', [addr], block)),
    ]);
    requireChain(
      receipt &&
        BigInt(receipt.status) === 1n &&
        eq(receipt.from, relayer.address) &&
        eq(receipt.to, action === 'reserve' && treasury ? treasury : market) &&
        eq(receipt.blockHash, log.blockHash) &&
        eq(canonical?.hash, log.blockHash) &&
        receipt.logs.some(
          (l) =>
            eq(l.address, market) &&
            l.logIndex === log.logIndex &&
            eq(l.topics[0], signature) &&
            eq(l.topics[1], slotKey),
        ),
      'The Sepolia receipt is awaiting canonical confirmation.',
    );
    const balance = (raw) => credits(one('balanceOf', raw));
    let governance;
    if (action === 'reserve' && treasury) {
      governance = verifyFundingLogs(receipt, { treasury, market, token, signer:funder.address, slotKey, commitment:quote.commitment });
    }
    return {
      state: 'confirmed',
      action,
      hash: receipt.transactionHash,
      blockNumber: Number(inclusion),
      blockHash: receipt.blockHash,
      expiresAt: Number(slot.expiresAt) * 1000,
      slotKey,
      chainId,
      market,
      token,
      relayer: relayer.address,
      verifier: verifier.address,
      provider: cachedProvider,
      buyerA,
      buyerB,
      holder: action === 'reserve' ? buyerA : buyerB,
      balances: {
        A: balance(balA),
        B: balance(balB),
        provider: balance(balProvider),
        escrow: action === 'settle' ? 0 : 8,
      },
      marketTokenBalance: balance(balMarket),
      ...(treasury ? { treasury } : {}),
      ...(governance ? { governance } : {}),
      ...(action === 'settle'
        ? {
            payout: credits(args.payout),
            refund: credits(args.refund),
            payoutUnits: String(args.payout),
            refundUnits: String(args.refund),
            qualityBps: Number(args.qualityBps),
            artifactCommitment: args.artifactHash,
          }
        : {}),
    };
  }
  async function saveJournal(prior, value) {
    const onlyIf = prior ? { etagMatches: prior.etag } : { etagDoesNotMatch: '*' };
    return Boolean(await env.BUCKET.put(journal, JSON.stringify(value), { onlyIf }));
  }
  async function broadcast(entry) {
    try {
      const hash = await rpc.read('eth_sendRawTransaction', [entry.raw]);
      requireChain(eq(hash, entry.hash), 'The RPC returned an unexpected transaction hash.');
    } catch (error) {
      if (error.insufficient)
        throw new ServiceError(503, 'The dedicated Sepolia gas sponsor needs test ETH.');
      if (!error.alreadyKnown) throw error;
    }
  }
  async function signEntry(tx, op, deadline) {
    const raw = await relayer.signTransaction(tx);
    return { op, nonce: tx.nonce, raw, hash: keccak256(raw), signedAt: now(), ...(deadline ? { deadline } : {}) };
  }
  async function advance(entry, prior, head, requested) {
    const [receipt, used] = await rpc.batch([
      ['eth_getTransactionReceipt', [entry.hash]],
      ['eth_getTransactionCount', [relayer.address, head.number]],
    ]);
    if (receipt && BigInt(receipt.blockNumber) <= BigInt(head.number)) {
      if (
        eq(receipt.blockHash, (await rpc.read('eth_getBlockByNumber', [receipt.blockNumber, false]))?.hash)
      ) {
        if (entry.op === requested && !entry.deadline && BigInt(receipt.status) === 0n)
          throw new ServiceError(
            409,
            'The sponsored Sepolia transaction reverted. Check the reservation and bond availability.',
          );
        // A failed inner call consumes the relayer nonce but cannot have reserved a slot.
        // The caller first checks actionBlock on each pass. Regenerate the authorization
        // from the new Account nonce when its previous authorization expired.
        if (entry.op === requested && entry.deadline && Number(head.timestamp) > entry.deadline &&
            !receipt.logs.some(l => eq(l.address, market) && l.topics[0] === abi.getEvent('Reserved').topicHash))
          return 'consumed';
        if (entry.op === requested && entry.deadline &&
            (BigInt(receipt.status) === 0n || !receipt.logs.some(l => eq(l.address, market) && l.topics[0] === abi.getEvent('Reserved').topicHash))) {
          if (entry.failureReported) return 'consumed';
          await saveJournal(prior,{...entry,failureReported:true});
          throw new ServiceError(409,'The Bloxchain Account did not confirm the bond. Retry to recover this paid quote.');
        }
        return 'mined';
      }
    }
    // A replaced transaction can mine instead of our latest fee bump. The operation event is authoritative.
    if (BigInt(used) > BigInt(entry.nonce)) return 'consumed';
    let active = entry;
    if (now() - entry.signedAt >= replacementMs) {
      const old = Transaction.from(entry.raw);
      requireChain(
        old.chainId === BigInt(chainId) &&
          old.from === relayer.address &&
          (old.to === market || (treasury && old.to === treasury)) &&
          old.value === 0n,
        'The dedicated relayer journal belongs to a different deployment.',
      );
      const base = BigInt(head.baseFeePerGas);
      const priceCeiling = entry.deadline ? small(maxFee, 3_000_000_000_000_000n / old.gasLimit) : maxFee;
      const bumped = small(priceCeiling, large((old.maxFeePerGas * 5n + 3n) / 4n, base * 2n + minPriority));
      const tip = small(maxPriority, large(minPriority, (old.maxPriorityFeePerGas * 5n + 3n) / 4n));
      if (bumped > old.maxFeePerGas && tip > old.maxPriorityFeePerGas) {
        let data = old.data, deadline = entry.deadline;
        if (treasury && old.to === treasury && entry.deadline && Number(head.timestamp) + 30 >= entry.deadline) {
          const inner = guardedRequest(old.data, treasury, market, funder.address);
          const fresh = await authorizeStudioFunding({rpc,head,treasury,market,signer:funder,inner});
          data = fresh.data;
          deadline = fresh.deadline;
        }
        const replacement = await signEntry(
          {
            type: 2,
            chainId,
            nonce: old.nonce,
            to: old.to,
            data,
            value: 0n,
            gasLimit: old.gasLimit,
            maxFeePerGas: bumped,
            maxPriorityFeePerGas: tip,
          },
          entry.op, deadline,
        );
        if (await saveJournal(prior, replacement)) active = replacement;
        else throw new StudioChainPending();
      }
    }
    await broadcast(active);
    throw new StudioChainPending(
      entry.op === requested ? active.hash : null,
      entry.op === requested
        ? undefined
        : 'The studio gas sponsor is confirming another transaction. Retry shortly.',
    );
  }
  async function execute(action, slotKey, tag, frames, quote) {
    requireChain(
      isHash(slotKey) && typeof tag === 'string' && tag.length <= 128,
      'Invalid studio slot or buyer.',
      400,
    );
    const guarded = action === 'reserve' && Boolean(treasury);
    if (guarded) requireChain(quote?.state === 'confirmed' && quote.slotKey === slotKey && isHash(quote.commitment) && BigInt(quote.commitment) !== 0n,
      'A confirmed Hedera quote for this slot is required before the bond is funded.',409);
    if (guarded) assertStudioQuote(quote,{expectedSigner:verifier.address,slotKey,market});
    const head = await verifiedBlock();
    if (guarded) requireChain(eq(quote.quote.provider,cachedProvider),
      'The paid quote names a different bond provider.',409);
    const done = await published(action, slotKey, tag, frames, head.number, quote);
    if (done) return done;
    const a = actor(slotKey, 'A'),
      b = actor(slotKey, 'B', tag);
    let args;
    if (action === 'reserve') args = guarded ? [slotKey, a, quote.commitment] : [slotKey, a];
    else if (action === 'resell') args = [slotKey, b];
    else {
      const { elapsedMs, artifactHash } = studioArtifactCommitment(slotKey, frames);
      const signature = await verifier.signTypedData(domain, reportTypes, {
        slotKey,
        holder: b,
        elapsedMs,
        artifactHash,
      });
      args = [slotKey, elapsedMs, artifactHash, signature];
    }
    const inner = guarded ? governedAbi.encodeFunctionData('fundAndReserve', args) : abi.encodeFunctionData(action, args);
    const op = keccak256(inner);
    // Only the winner of the R2 conditional write may broadcast this nonce. A crashed request leaves
    // its signed packet recoverable, and another visitor can rebroadcast it without authorizing new calldata.
    const prior = await env.BUCKET.get(journal),
      entry = prior && (await prior.json());
    if (entry) {
      const progress = await advance(entry, prior, head, op);
      if (progress === 'mined' && entry.op === op) throw new StudioChainPending(entry.hash);
    }
    const authorized = guarded ? await authorizeStudioFunding({rpc,head,treasury,market,signer:funder,inner}) : {data:inner};
    const target = guarded ? treasury : market;
    const tx = { from: relayer.address, to: target, data:authorized.data, value: '0x0' };
    let gas, nonce, price, balance;
    try {
      [gas, nonce, price, balance] = await rpc.batch([
        ['eth_estimateGas', [tx]],
        ['eth_getTransactionCount', [relayer.address, 'pending']],
        ['eth_gasPrice', []],
        ['eth_getBalance', [relayer.address, 'latest']],
        ...(guarded ? [['eth_call',[{from:treasury,to:market,data:inner},head.number]]] : []),
      ]);
    } catch (error) {
      if (error.reverted)
        throw new ServiceError(
          409,
          'Sepolia rejected this action. The reservation may be expired, already transferred, or the provider bond unavailable.',
        );
      throw error;
    }
    // An Account can complete the outer transaction with a FAILED inner result.
    // Budget the full capped inner call in addition to the RPC's envelope estimate.
    const gasLimit = (BigInt(gas) * 125n) / 100n + 10_000n + (guarded ? 3_000_000n : 0n),
      base = BigInt(head.baseFeePerGas);
    const tip = small(maxPriority / 4n, large(minPriority, BigInt(price) - base)),
      fee = small(maxFee, base * 2n + tip);
    requireChain(gasLimit <= (guarded ? 30_000_000n : maxGas), 'The Sepolia gas estimate exceeds the studio transaction limit.');
    requireChain(base + tip <= maxFee, 'The Sepolia gas price exceeds the studio fee limit.');
    requireChain(!guarded || gasLimit * fee <= 3_000_000_000_000_000n, 'The governed transaction exceeds the dedicated gas budget.');
    requireChain(BigInt(balance) >= gasLimit * fee, 'The dedicated Sepolia gas sponsor needs test ETH.');
    const nextNonce = Number(large(BigInt(nonce), entry ? BigInt(entry.nonce) + 1n : 0n));
    const next = await signEntry(
      {
        type: 2,
        chainId,
        nonce: nextNonce,
        to: target,
        data:authorized.data,
        value: 0n,
        gasLimit,
        maxPriorityFeePerGas: tip,
        maxFeePerGas: fee,
      },
      op, authorized.deadline,
    );
    if (!(await saveJournal(prior, next)))
      throw new StudioChainPending(null, 'A studio transaction is being prepared. Retry shortly.');
    await broadcast(next);
    throw new StudioChainPending(next.hash);
  }
  return {
    async preflightReserve() {
      requireChain(treasury, 'A governed studio deployment is required.');
      const head = await verifiedBlock();
      const [tokens, gas] = await rpc.batch([call(token,'balanceOf',[treasury],head.number), ['eth_getBalance',[relayer.address,head.number]]]);
      requireChain(one('balanceOf',tokens) >= 8_000_000n, 'The Bloxchain treasury needs 8 RSC before the quote can be purchased.');
      requireChain(BigInt(head.baseFeePerGas) + minPriority <= maxFee && BigInt(gas) >= 3_000_000n * (BigInt(head.baseFeePerGas) * 2n + minPriority),
        'The dedicated gas sponsor is not ready to fund this reservation.');
      return { treasury, market, provider:cachedProvider, blockNumber:Number(head.number) };
    },
    reserve: (slotKey, quote) => execute('reserve', slotKey, 'solo', undefined, quote),
    resell: (slotKey, buyerTag = 'solo') => execute('resell', slotKey, buyerTag),
    settle: (slotKey, frames, buyerTag = 'solo') => execute('settle', slotKey, buyerTag, frames),
    async assertHolder(slotKey, role, buyerTag = 'solo') {
      requireChain(isHash(slotKey) && ['A', 'B'].includes(role), 'Invalid studio holder.', 400);
      const head = await verifiedBlock();
      let rawSlot, rawOwner;
      try {
        [rawSlot, rawOwner] = await rpc.batch([
          call(market, 'slots', [slotKey], head.number),
          call(market, 'ownerOf', [BigInt(slotKey)], head.number),
        ]);
      } catch (error) {
        if (error.reverted) throw new ServiceError(403, 'No live Sepolia reservation was found.');
        throw error;
      }
      const slot = decoded('slots', rawSlot);
      requireChain(
        slot.holder === actor(slotKey, role, buyerTag) &&
          one('ownerOf', rawOwner) === slot.holder &&
          slot.phase === (role === 'A' ? 1n : 2n) &&
          slot.expiresAt >= BigInt(head.timestamp),
        'The confirmed Sepolia holder is required for this render.',
        403,
      );
      return slot.holder;
    },
  };
}
