import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createPublicClient, custom } from 'viem';
import { sepolia } from 'viem/chains';
import {
  AbiCoder,
  Contract,
  Interface,
  JsonRpcProvider,
  TypedDataEncoder,
  ZeroAddress,
  ZeroHash,
  getAddress,
  getCreateAddress,
  isHexString,
  keccak256,
  verifyTypedData,
} from 'ethers';
import { projectSetting, publicStudioOrigin } from '../packages/shared/config.mjs';
import { compileContracts } from '../contracts/compile.mjs';
import { stateRoot } from './evidence.mjs';
import { governedAbi, guardedRequest, studioFactory, verifyFundingLogs } from '../apps/hosted/studio-governed.mjs';
import { verifyStudioQuoteOnMirror } from '../apps/hosted/studio-quote.mjs';

const chainId = 11155111;
const unit = 1_000_000n;
const tokenAbi = [
  'function balanceOf(address) view returns(uint256)',
  'function studio() view returns(address)',
  'function decimals() view returns(uint8)',
  'function symbol() view returns(string)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
];
const tokenInterface = new Interface(tokenAbi);
const reportTypes = {
  StudioReport: [
    { name: 'slotKey', type: 'bytes32' },
    { name: 'holder', type: 'address' },
    { name: 'elapsedMs', type: 'uint32[4]' },
    { name: 'artifactHash', type: 'bytes32' },
  ],
};
const names = ['Missing', 'Reserved', 'Resold', 'Settled', 'Expired'];
const explorer = (hash) => 'https://sepolia.etherscan.io/tx/' + hash;
const check = (condition, message) => assert.ok(condition, message);
const json = (object) =>
  JSON.stringify(object, (_, value) => (typeof value === 'bigint' ? value.toString() : value), 2);
const transfer = (from, to, amount) => ({ from, to, amount });

// Sepolia deployments built from commit e805daa, before the Vowshift contract metadata.
const historicalStudios = {
  '0x5599F890375313957565D65C78acE3F95A88aD03': {
    fromBlock: 12282438, creationCodeHash: '0x4e55ecbd4623a96b36f1870112a53703b8114795b66ccbc60dcfc55c905742e7',
  },
  '0x93Cc4D45F83C9c50dBB730994994108a9b2bb8f6': {
    fromBlock: 12282306, creationCodeHash: '0x415ee3998ff96d556425d9acf8140ba256b4922a2b93f206253eb124dde95ebb',
  },
};

async function deploymentConfig(options, rpc, slotKey) {
  if (options.config && options.market) throw Error('Choose --config or --market.');
  const hasReservation = async address => {
    const probe = new Contract(address, ['function actionBlock(bytes32,uint8) view returns(uint64)'], rpc);
    return Boolean(await probe.actionBlock(slotKey, 1));
  };
  let data;
  if (options.market) {
    data = { market: options.market };
  } else if (options.config) {
    data = JSON.parse(await readFile(options.config, 'utf8'));
  } else {
    let exportMarket;
    if (options.frames || options.quote) {
      const input = JSON.parse(await readFile(options.quote ?? options.frames,'utf8'));
      exportMarket = input.chain?.market ?? input.session?.chain?.market ?? input.market ?? input.quote?.market;
      if (exportMarket) exportMarket = getAddress(exportMarket);
    }
    for (const dir of ['studio-integrated','studio-sepolia']) {
      let manifest;
      try { manifest = JSON.parse(await readFile(join(stateRoot, dir, 'deployment.json'), 'utf8')); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      if (exportMarket && getAddress(manifest.config.market) !== exportMarket) continue;
      if (await hasReservation(manifest.config.market)) { data = manifest; break; }
    }
    if (!data && exportMarket) data = { market: exportMarket };
    if (!data) {
      const res = await fetch(
        new URL('/api/studio/network', projectSetting('SITE_URL') || publicStudioOrigin),
        {
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!res.ok) throw Error('The published Sepolia deployment is unavailable. Supply --market.');
      data = await res.json();
      check(data.available, 'The hosted studio has no active Sepolia deployment. Supply --market.');
      if (!await hasReservation(data.market)) {
        let found;
        for (const address of Object.keys(historicalStudios)) {
          if (getAddress(data.market) !== address && await hasReservation(address)) { found = address; break; }
        }
        check(found, 'Reservation not found in a published Sepolia studio. Supply --market.');
        data = { market: found };
      }
    }
  }
  if (data.chainId != null) assert.equal(Number(data.chainId), chainId, 'Deployment network');
  const config = data.config ?? data;
  const market = getAddress(config.market);
  const fromBlock = Number(options['from-block'] ?? config.fromBlock ?? historicalStudios[market]?.fromBlock ?? 0);
  check(Number.isSafeInteger(fromBlock) && fromBlock >= 0, 'Invalid deployment block');
  return { ...config, market, fromBlock, creation: data.creation ?? config.creation };
}

async function verifyDeployment(rpc, market, config, artifact, roles) {
  if (!config.creation && !config.fromBlock) return undefined;
  let transaction;
  if (config.creation) {
    check(isHexString(config.creation, 32), 'Invalid creation transaction hash');
    transaction = await rpc.getTransaction(config.creation);
  } else {
    const block = await rpc.getBlock(config.fromBlock, true);
    check(block, 'Deployment block is missing');
    transaction = block.prefetchedTransactions.find(
      (tx) => tx.to === null && getCreateAddress({ from: tx.from, nonce: tx.nonce }) === market.target,
    );
  }
  check(transaction && !transaction.to, 'No studio creation at the recorded deployment block');
  const receipt = await rpc.getTransactionReceipt(transaction.hash);
  check(receipt?.status === 1 && receipt.contractAddress === market.target, 'Deployment receipt mismatch');
  if (config.fromBlock) assert.equal(receipt.blockNumber, config.fromBlock, 'Deployment block mismatch');
  assert.equal(transaction.chainId, BigInt(chainId));
  const args = market.interface.encodeDeploy([roles.relayer, roles.verifier, roles.provider, ...(roles.treasury ? [roles.treasury] : [])]);
  check(transaction.data.endsWith(args.slice(2)), 'Deployed constructor arguments differ from the verified roles');
  const creationCode = transaction.data.slice(0, -(args.length - 2));
  assert.equal(keccak256(creationCode), historicalStudios[market.target]?.creationCodeHash ?? keccak256(artifact.bytecode),
    'Deployment bytecode differs from its verified source revision');
  return {
    creation: transaction.hash,
    blockNumber: receipt.blockNumber,
    explorer: explorer(transaction.hash),
  };
}

function decodedTransfers(receipt, emitting, abi, field) {
  return receipt.logs
    .filter((log) => log.address === emitting && log.topics[0] === abi.getEvent('Transfer').topicHash)
    .map((log) => {
      const { args } = abi.parseLog(log);
      return transfer(args.from, args.to, args[field]);
    });
}

// Other slots can settle in the same block. Validate its complete transfer totals against balances
// and show this slot's transfers separately from activity in other transactions.
async function settlementBalances(rpc, token, accounts, receipt) {
  const blockNumber = receipt.blockNumber;
  const logs = await rpc.getLogs({
    fromBlock: blockNumber,
    toBlock: blockNumber,
    address: token.target,
    topics: [tokenInterface.getEvent('Transfer').topicHash],
  });
  const changes = logs.map((log) => {
    assert.equal(log.blockHash, receipt.blockHash);
    return { hash: log.transactionHash, ...tokenInterface.parseLog(log).args.toObject() };
  });
  const delta = (activity, address) =>
    activity.reduce(
      (n, row) => n + (row.to === address ? row.value : 0n) - (row.from === address ? row.value : 0n),
      0n,
    );
  const entries = await Promise.all(
    Object.entries(accounts).map(async ([role, address]) => {
      const [before, after] = await Promise.all(
        [blockNumber - 1, blockNumber].map((blockTag) => token.balanceOf(address, { blockTag })),
      );
      assert.equal(
        after - before,
        delta(changes, address),
        role + ' archive balances and token events differ',
      );
      const slotDelta = delta(
        changes.filter((change) => change.hash === receipt.hash),
        address,
      );
      return [
        role,
        {
          address,
          previousBlock: before,
          endOfBlock: after,
          slotTransactionDelta: slotDelta,
          otherBlockDelta: after - before - slotDelta,
        },
      ];
    }),
  );
  return Object.fromEntries(entries);
}

async function confirmAction(rpc, market, slotKey, phase, config, relayer, phaseNumber, treasury) {
  const name = names[phase];
  const blockNumber = Number(await market.actionBlock(slotKey, phase, { blockTag: phaseNumber }));
  check(
    blockNumber > 0 && blockNumber >= (config.fromBlock ?? 0) && blockNumber <= phaseNumber,
    'Unexpected ' + name + ' block',
  );
  const entries = await market.queryFilter(market.filters[name](slotKey), blockNumber, blockNumber);
  assert.equal(entries.length, 1, 'Expected exactly one ' + name + ' event for this slot');
  const log = entries[0];
  const [receipt, block, tx] = await Promise.all([
    log.getTransactionReceipt(),
    rpc.getBlock(blockNumber),
    log.getTransaction(),
  ]);
  check(receipt && block && tx, 'Missing ' + name + ' transaction data');
  assert.equal(receipt.status, 1);
  assert.equal(receipt.blockHash, block.hash);
  assert.equal(log.blockHash, block.hash);
  assert.equal(tx.blockHash, block.hash);
  const governed = phase === 1 && treasury;
  assert.equal(receipt.to, governed || market.target);
  assert.equal(tx.chainId, BigInt(chainId));
  if (phase !== 4) assert.equal(receipt.from, relayer);
  check(
    receipt.logs.some(
      (item) =>
        item.index === log.index &&
        item.address === market.target &&
        item.data === log.data &&
        item.topics.join() === log.topics.join(),
    ),
    'Event missing from receipt',
  );
  let data = tx.data, fundingSigner;
  if (governed) {
    const [meta] = governedAbi.decodeFunctionData('requestAndApproveExecution',tx.data);
    fundingSigner = meta.params.signer;
    if (config.fundingSigner) assert.equal(fundingSigner,getAddress(config.fundingSigner));
    data = guardedRequest(tx.data,treasury,market.target,fundingSigner);
  }
  const call = market.interface.parseTransaction({ data, value: tx.value });
  assert.equal(call?.name, governed ? 'fundAndReserve' : ['', 'reserve', 'resell', 'settle', 'expire'][phase]);
  assert.equal(call.args.slotKey, slotKey);
  const canonical = {
    action: name,
    hash: receipt.hash,
    blockNumber,
    blockHash: block.hash,
    timestamp: block.timestamp,
    sender: receipt.from,
    explorer: explorer(receipt.hash),
  };
  return { args: log.args, call: call.args, receipt, canonical, fundingSigner };
}

async function verifyImages(options, slotKey, elapsedMs, commitment) {
  let digests;
  if (options.frames && options.png) throw Error('Choose --frames or four ordered --png files.');
  if (options.frames) {
    const body = JSON.parse(await readFile(options.frames, 'utf8'));
    if (body.session?.chain?.slotKey) assert.equal(body.session.chain.slotKey, slotKey, 'Session slot key');
    const frames = body.session?.frames ?? body.frames ?? body;
    check(Array.isArray(frames) && frames.length === 4, 'Expected four frames in the studio record');
    digests = frames.map((frame, index) => {
      assert.equal(frame.index, index, 'Frame order');
      assert.equal(BigInt(frame.elapsedMs), elapsedMs[index], 'Stored frame time');
      const hash = String(frame.sha256).replace(/^0x/, '');
      check(/^[0-9a-f]{64}$/i.test(hash), 'Invalid SHA-256 image digest');
      return '0x' + hash;
    });
  } else if (options.png) {
    assert.equal(options.png.length, 4, 'Supply --png four times, in delivery order');
    digests = await Promise.all(
      options.png.map(
        async (file) =>
          '0x' +
          createHash('sha256')
            .update(await readFile(file))
            .digest('hex'),
      ),
    );
  } else return undefined;
  const computed = keccak256(
    AbiCoder.defaultAbiCoder().encode(['bytes32', 'uint32[4]', 'bytes32[4]'], [slotKey, elapsedMs, digests]),
  );
  assert.equal(computed, commitment, 'Frame hash commitment');
  return digests;
}

export async function verifyStudio(rpc, slotKey, config, options = {}) {
  check(isHexString(slotKey, 32) && slotKey !== ZeroHash, 'Expected a nonzero bytes32 slot key');
  slotKey = slotKey.toLowerCase();
  assert.equal((await rpc.getNetwork()).chainId, BigInt(chainId), 'Use Ethereum Sepolia');
  const head = await rpc.getBlock('latest');
  const at = { blockTag: head.number };
  let treasury;
  try {
    treasury = await new Contract(config.market,['function treasury() view returns(address)'],rpc).treasury(at);
  } catch(error) {
    if (config.version === 2 || !(error.code === 'CALL_EXCEPTION' || error.code === 'BAD_DATA')) throw error;
  }
  const compiled = compileContracts();
  const artifact = treasury ? compiled.GovernedRenderStudio : compiled.RenderStudio;
  const market = new Contract(getAddress(config.market), artifact.abi, rpc);
  const [address, relayer, verifier, provider, marketCode, slot, symbol] = await Promise.all([
    market.token(at),
    market.relayer(at),
    market.verifier(at),
    market.provider(at),
    rpc.getCode(market.target, head.number),
    market.slots(slotKey, at),
    market.symbol(at),
  ]);
  const token = new Contract(address, tokenAbi, rpc);
  const [tokenCode, tokenStudio, tokenDecimals, tokenSymbol, terms] = await Promise.all([
    rpc.getCode(address, head.number),
    token.studio(at),
    token.decimals(at),
    token.symbol(at),
    Promise.all(['PRIMARY_PRICE', 'RESALE_PRICE', 'BOND', 'FRAME_TARGET_MS'].map((k) => market[k](at))),
  ]);
  assert.equal(symbol, 'RSL');
  assert.equal(tokenSymbol, 'RSC');
  assert.equal(tokenDecimals, 6n);
  assert.equal(tokenStudio, market.target);
  assert.deepEqual(terms, [12n * unit, 10n * unit, 8n * unit, 4000n]);
  check(marketCode !== '0x' && tokenCode !== '0x', 'Contract code missing');
  const roles = { token: address, relayer, verifier, provider };
  assert.equal(
    new Set([market.target, ...Object.values(roles), ZeroAddress]).size,
    6,
    'Deployment roles must be distinct',
  );
  if (treasury) {
    check(!Object.values(roles).includes(treasury) && treasury !== ZeroAddress,'Invalid governed treasury');
    roles.treasury = treasury;
    const factory = new Contract(studioFactory,governedAbi,rpc);
    check(await factory.isClone(treasury,at), 'Treasury was not minted by the official Bloxchain factory');
  }
  for (const [field, value] of Object.entries(roles))
    if (config[field]) assert.equal(getAddress(config[field]), value, field + ' deployment address');
  for (const [field, code] of [
    ['marketCodeHash', marketCode],
    ['tokenCodeHash', tokenCode],
  ]) {
    if (config[field]) assert.equal(keccak256(code), config[field].toLowerCase(), field);
  }
  const deployment = await verifyDeployment(rpc, market, config, artifact, roles);
  const phase = Number(slot.phase);
  check(phase >= 1 && phase <= 4, 'This slot is missing');
  if (options.frames || options.png) assert.equal(phase, 3, 'Frame verification requires a settled slot');
  assert.equal(await market.ownerOf(BigInt(slotKey), at), slot.holder);
  const reserve = await confirmAction(rpc, market, slotKey, 1, config, relayer, head.number, treasury);
  const capital = treasury ?? provider;
  let governance, paidQuote;
  if (treasury) {
    const commitment = await market.quoteCommitments(slotKey,at);
    assert.equal(commitment,reserve.call.quoteCommitment);
    assert.notEqual(commitment,ZeroHash);
    governance = verifyFundingLogs(reserve.receipt,{ treasury,market:market.target,token:address,signer:reserve.fundingSigner,slotKey,commitment });
    const account = new Contract(treasury,governedAbi,rpc);
    const targets = await account.getFunctionWhitelistTargets(governedAbi.getFunction('fundAndReserve').selector,
      {from:reserve.fundingSigner,blockTag:reserve.receipt.blockNumber});
    assert.deepEqual(Array.from(targets),[market.target], 'The funding policy did not restrict this function to the studio');
    if (options.quote || options.frames) {
      const document = JSON.parse(await readFile(options.quote ?? options.frames,'utf8'));
      const quote = document.session?.chain?.quote ?? document.chain?.quote ?? (document.state === 'confirmed' ? document : undefined);
      if (options.quote) check(quote,'Could not find the signed Hedera quote in this file');
      if (quote) {
        await verifyStudioQuoteOnMirror(quote,{ expectedSigner:verifier, market:market.target,slotKey });
        assert.equal(commitment,quote.commitment,'The onchain quote commitment differs from the Hedera receipt');
        assert.equal(getAddress(quote.quote.provider),provider);
        check(quote.quote.resolutionBlock <= reserve.receipt.blockNumber,'Invalid ENS resolution block');
        const ens = createPublicClient({chain:sepolia,ccipRead:false,transport:custom({request:({method,params}) => rpc.send(method,params ?? [])})});
        const resolved = await ens.getEnsAddress({name:quote.quote.providerName,blockNumber:BigInt(quote.quote.resolutionBlock),strict:true});
        assert.equal(getAddress(resolved),provider,'ENS did not identify the advertised bond provider at the quoted block');
        paidQuote = {transactionId:quote.transactionId, commitment,consensusTimestamp:quote.consensusTimestamp, amountTinybar:quote.amountTinybar,
          payer:quote.payer,payee:quote.payee, signer:quote.signer,ensName:quote.quote.providerName,ensBlock:quote.quote.resolutionBlock};
      }
    }
  }
  const buyerA = reserve.args.buyerA;
  assert.equal(buyerA, slot.buyerA);
  assert.equal(buyerA, reserve.call.buyerA);
  assert.equal(reserve.args.price, terms[0]);
  assert.equal(reserve.args.bond, terms[2]);
  assert.equal(slot.expiresAt, BigInt(reserve.canonical.timestamp) + 2700n);
  function validateTransfers(action, expectedPayments, expectedNfts) {
    const paymentTransfers = decodedTransfers(action.receipt, address, tokenInterface, 'value');
    const ownershipTransfers = decodedTransfers(action.receipt, market.target, market.interface, 'tokenId');
    assert.deepEqual(paymentTransfers, expectedPayments);
    assert.deepEqual(ownershipTransfers, expectedNfts);
    return {
      ...action.canonical,
      paymentTransfers,
      ownershipTransfers: ownershipTransfers.map(({ from, to, amount }) => ({ from, to, tokenId: amount })),
    };
  }
  const actions = [
    validateTransfers(
      reserve,
      [
        transfer(ZeroAddress, buyerA, 24n * unit),
        transfer(capital, market.target, terms[2]),
        transfer(buyerA, capital, terms[0]),
      ],
      [transfer(ZeroAddress, buyerA, BigInt(slotKey))],
    ),
  ];
  const resold = Boolean(await market.actionBlock(slotKey, 2, at));
  if (phase !== 4) assert.equal(resold, phase !== 1, 'Resale event and slot phase differ');
  let buyerB;
  if (resold) {
    const sale = await confirmAction(rpc, market, slotKey, 2, config, relayer, head.number);
    buyerB = sale.args.buyer;
    assert.equal(sale.call.buyerB, buyerB);
    assert.equal(sale.args.seller, buyerA);
    assert.equal(sale.args.price, terms[1]);
    actions.push(
      validateTransfers(
        sale,
        [transfer(ZeroAddress, buyerB, 24n * unit), transfer(buyerB, buyerA, terms[1])],
        [transfer(buyerA, buyerB, BigInt(slotKey))],
      ),
    );
  }
  assert.equal(slot.holder, buyerB ?? buyerA);
  let settlement, balances;
  if (phase === 3) {
    const closing = await confirmAction(rpc, market, slotKey, 3, config, relayer, head.number);
    const elapsedMs = Array.from(closing.call.elapsedMs);
    check(
      elapsedMs.every((ms) => ms > 0n),
      'Invalid signed frame time',
    );
    const artifactHash = closing.call.artifactHash;
    assert.notEqual(artifactHash, ZeroHash);
    assert.equal(artifactHash, slot.artifactHash);
    assert.equal(closing.args.artifactHash, artifactHash);
    assert.equal(closing.args.beneficiary, slot.holder);
    const domain = {
      name: (await market.eip712Domain(at)).name,
      version: '1',
      chainId,
      verifyingContract: market.target,
    };
    const report = { slotKey, holder: slot.holder, elapsedMs, artifactHash };
    const digest = TypedDataEncoder.hash(domain, reportTypes, report);
    assert.equal(await market.reportDigest(slotKey, slot.holder, elapsedMs, artifactHash, at), digest);
    assert.equal(verifyTypedData(domain, reportTypes, report, closing.call.signature), verifier);
    const total = elapsedMs.reduce((sum, value) => sum + value, 0n),
      onTime = BigInt(elapsedMs.filter((ms) => ms <= terms[3]).length);
    const jobs = BigInt(elapsedMs.length),
      target = terms[3] * jobs,
      denominator = total * jobs;
    const delivered = (total < target ? total : target) * onTime;
    const shortfall = (terms[0] * (denominator - delivered)) / denominator;
    const payout = shortfall < terms[2] ? shortfall : terms[2],
      refund = terms[2] - payout;
    const qualityBps = (10_000n * delivered) / denominator;
    assert.equal(slot.payout, payout);
    assert.equal(slot.refund, refund);
    assert.equal(closing.args.payout, payout);
    assert.equal(closing.args.refund, refund);
    assert.equal(closing.args.qualityBps, qualityBps);
    const payments = [
      transfer(market.target, buyerB, payout),
      transfer(market.target, capital, refund),
    ].filter((t) => t.amount);
    actions.push(validateTransfers(closing, payments, []));
    balances = await settlementBalances(
      rpc,
      token,
      { buyerA, buyerB, ...(treasury ? {treasury} : {provider}), escrow: market.target },
      closing.receipt,
    );
    settlement = {
      elapsedMs,
      onTime: Number(onTime),
      qualityBps,
      payout,
      refund,
      artifactHash,
      reportDigest: digest,
      verifier,
      signature: closing.call.signature,
      frameSha256: await verifyImages(options, slotKey, elapsedMs, artifactHash),
    };
  } else if (phase === 4) {
    const expired = await confirmAction(rpc, market, slotKey, 4, config, relayer, head.number);
    check(BigInt(expired.canonical.timestamp) > slot.expiresAt, 'Expiry before deadline');
    assert.equal(expired.args.beneficiary, slot.holder);
    assert.equal(expired.args.payout, terms[2]);
    assert.equal(slot.payout, terms[2]);
    assert.equal(slot.refund, 0n);
    actions.push(validateTransfers(expired, [transfer(market.target, slot.holder, terms[2])], []));
    balances = await settlementBalances(
      rpc,
      token,
      { buyerA, ...(buyerB ? { buyerB } : {}), ...(treasury ? {treasury} : {provider}), escrow: market.target },
      expired.receipt,
    );
    settlement = { reason: 'missing report', payout: terms[2], refund: 0n };
  }
  return {
    chainId,
    deployment,
    verifiedThrough: head.number,
    slotKey,
    status: names[phase],
    market: market.target,
    ...roles,
    ...(governance ? {governance,paidQuote} : {}),
    unit: 'micro-RSC',
    buyerA,
    buyerB,
    holder: slot.holder,
    expiresAt: slot.expiresAt,
    actions,
    settlement,
    settlementBlockBalances: balances,
  };
}

// Public RPCs may prune account state even while they retain the transaction and its logs.
// Only historical reads that explicitly fail for missing state are sent to the archive.
class StudioVerificationRpc extends JsonRpcProvider {
  constructor(endpoint, archiveEndpoint) {
    super(endpoint, undefined, { batchMaxCount: 8 });
    this.archive = endpoint === archiveEndpoint ? null : new JsonRpcProvider(archiveEndpoint, chainId, { batchMaxCount: 1 });
  }
  async send(method, params) {
    try {
      return await super.send(method, params);
    } catch (error) {
      const reason = error.info?.error?.message ?? error.error?.message ?? error.message;
      if (!this.archive || !['eth_call', 'eth_getBalance', 'eth_getCode'].includes(method) ||
          !/^0x[0-9a-f]+$/i.test(params[1]) || !/historical state|missing trie node|state.*pruned|archive requests require/i.test(reason)) throw error;
      this.archiveNetwork ??= this.archive.getNetwork();
      assert.equal((await this.archiveNetwork).chainId, BigInt(chainId), 'Archive must serve Ethereum Sepolia');
      return this.archive.send(method, params);
    }
  }
  destroy() { this.archive?.destroy(); super.destroy(); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let rpc;
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        market: { type: 'string' },
        'from-block': { type: 'string' },
        config: { type: 'string' },
        frames: { type: 'string' },
        quote: { type: 'string' },
        png: { type: 'string', multiple: true },
      },
    });
    check(
      positionals.length === 1,
      'Usage: node scripts/verify-studio.mjs <slotKey> [--config file | --market address --from-block n] [--quote public-receipt.json] [--frames file | --png image1 …]',
    );
    rpc = new StudioVerificationRpc(
      process.env.STUDIO_SEPOLIA_RPC_URL || process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com',
      process.env.STUDIO_ARCHIVE_RPC_URL || 'https://sepolia.gateway.tenderly.co',
    );
    const config = await deploymentConfig(values,rpc,positionals[0]);
    console.log(json(await verifyStudio(rpc, positionals[0], config, values)));
  } catch (error) {
    console.error(error.shortMessage || error.message);
    process.exitCode = 1;
  } finally {
    rpc?.destroy();
  }
}
