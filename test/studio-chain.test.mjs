import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import ganache from 'ganache';
import { BrowserProvider, ContractFactory, Transaction, Wallet, id, keccak256 } from 'ethers';
import { studioFactory } from '../apps/hosted/studio-governed.mjs';
import { compileContracts } from '../contracts/compile.mjs';
import { createMemoryStudioBucket } from '../apps/hosted/studio-session.mjs';
import {
  createStudioChain,
  StudioChainPending,
  studioArtifactCommitment,
} from '../apps/hosted/studio-chain.mjs';

const slotKey = id('A studio reservation with four measured frames');
const frames = [1000, 5000, 2000, 6000].map((elapsedMs, index) => ({
  index,
  elapsedMs,
  sha256: id('png-' + index).slice(2),
}));

describe('the funded Sepolia gateway on an isolated chain with the real studio contract', () => {
  let chain, provider, env, options, gateway, account, baseConfig, checkpoint;
  let suppressBroadcast, loseAcknowledgment, estimate, now, submitted;
  async function forward(_url, init) {
    assert.equal(init.redirect, 'manual');
    const batch = JSON.parse(init.body);
    const replies = await Promise.all(
      batch.map(async ({ id: requestId, method, params }) => {
        try {
          let result;
          if (method === 'eth_sendRawTransaction') {
            submitted.push(params[0]);
            result = suppressBroadcast ? keccak256(params[0]) : await chain.request({ method, params });
          } else if (method === 'eth_estimateGas' && estimate) result = '0x' + estimate.toString(16);
          else result = await chain.request({ method, params });
          return { jsonrpc: '2.0', id: requestId, result };
        } catch (e) {
          return { jsonrpc: '2.0', id: requestId, error: { code: e.code, message: e.message } };
        }
      }),
    );
    if (loseAcknowledgment && batch.some((req) => req.method === 'eth_sendRawTransaction')) {
      loseAcknowledgment = false;
      throw Error('lost simulated response after submit');
    }
    return Response.json(replies);
  }
  async function send(action) {
    try {
      return await action();
    } catch (e) {
      if (!(e instanceof StudioChainPending)) throw e;
    }
    return action();
  }
  before(async () => {
    chain = ganache.provider({
      chain: { chainId: 11155111, hardfork: 'shanghai' },
      logging: { quiet: true },
      miner: { timestampIncrement: 1 },
    });
    provider = new BrowserProvider(chain, undefined, { pollingInterval: 30, cacheTimeout: -1 });
    const [deployer, relay, verifier] = await provider.listAccounts();
    account = chain.getInitialAccounts();
    const a = compileContracts().RenderStudio;
    const market = await new ContractFactory(a.abi, a.bytecode, deployer).deploy(
      relay.address,
      verifier.address,
      deployer.address,
    );
    await market.waitForDeployment();
    const token = await market.token();
    baseConfig = {
      market: market.target,
      token,
      reportDomainName: (await market.eip712Domain()).name,
      provider: deployer.address,
      fromBlock: 1,
      marketCodeHash: keccak256(await provider.getCode(market.target)),
      tokenCodeHash: keccak256(await provider.getCode(token)),
    };
    env = {
      STUDIO_RELAYER_KEY: account[relay.address.toLowerCase()].secretKey,
      STUDIO_VERIFIER_KEY: account[verifier.address.toLowerCase()].secretKey,
    };
    checkpoint = await chain.request({ method: 'evm_snapshot', params: [] });
  });
  beforeEach(async () => {
    await chain.request({ method: 'evm_revert', params: [checkpoint] });
    checkpoint = await chain.request({ method: 'evm_snapshot', params: [] });
    env = { ...env, STUDIO_CHAIN_CONFIG: JSON.stringify(baseConfig), BUCKET: createMemoryStudioBucket() };
    now = 0;
    submitted = [];
    suppressBroadcast = false;
    loseAcknowledgment = false;
    estimate = null;
    options = { fetch: forward, now: () => now };
    gateway = createStudioChain(env, options);
  });
  after(async () => {
    provider?.destroy();
    await chain?.disconnect();
  });

  it('recovers a lost acknowledgment, moves the real ERC721, and checks the signed report and token distribution', async () => {
    loseAcknowledgment = true;
    await assert.rejects(gateway.reserve(slotKey), (e) => e.status === 503);
    const reserve = await gateway.reserve(slotKey);
    assert.equal(reserve.hash, keccak256(submitted[0]));
    assert.equal(reserve.chainId, 11155111);
    assert.deepEqual(reserve.balances, { A: 12, B: 0, provider: 1028, escrow: 8 });
    assert.equal(await gateway.assertHolder(slotKey, 'A'), reserve.buyerA);
    const sale = await send(() => gateway.resell(slotKey, 'second browser'));
    assert.equal(sale.balances.A, 22);
    assert.equal(sale.balances.B, 14);
    assert.equal(await gateway.assertHolder(slotKey, 'B', 'second browser'), sale.buyerB);
    await assert.rejects(gateway.assertHolder(slotKey, 'A'), (e) => e.status === 403);
    await assert.rejects(gateway.resell(slotKey, 'a competing browser'), (e) => e.status === 409);
    const settlement = await send(() => gateway.settle(slotKey, frames, 'second browser'));
    assert.equal(settlement.artifactCommitment, studioArtifactCommitment(slotKey, frames).artifactHash);
    assert.equal(settlement.qualityBps, 5000);
    assert.equal(settlement.payout, 6);
    assert.equal(settlement.refund, 2);
    assert.equal(settlement.balances.B, 20);
    assert.equal(settlement.balances.escrow, 0);
    assert.equal(settlement.marketTokenBalance, 0);
    assert.equal(submitted.length, 3);
    assert.equal((await createStudioChain(env, options).reserve(slotKey)).hash, reserve.hash);
    assert.deepEqual(await gateway.settle(slotKey, frames, 'second browser'), settlement);
    await assert.rejects(
      gateway.settle(
        slotKey,
        frames.map((f) => ({ ...f, elapsedMs: f.elapsedMs + 1 })),
        'second browser',
      ),
      (e) => e.status === 409,
    );
    assert.equal(submitted.length, 3);
  });

  it('only broadcasts a signed nonce after winning the R2 condition, and replaces a dropped packet with identical calldata', async () => {
    suppressBroadcast = true;
    const other = id('second concurrent reservation');
    const collide = await Promise.allSettled([
      gateway.reserve(slotKey),
      createStudioChain(env, options).reserve(other),
    ]);
    assert.ok(collide.every((r) => r.reason instanceof StudioChainPending));
    assert.equal(new Set(submitted).size, 1);
    const first = Transaction.from(submitted[0]);
    const winner = collide[0].reason.hash ? slotKey : other;
    const loser = winner === slotKey ? other : slotKey;
    assert.equal(collide.find((r) => r.reason.hash)?.reason.hash, first.hash);
    await assert.rejects(gateway.reserve(loser), (e) => e instanceof StudioChainPending && e.hash === null);
    now = 120000;
    suppressBroadcast = false;
    await assert.rejects(
      gateway.reserve(winner),
      (e) => e instanceof StudioChainPending && e.hash !== first.hash,
    );
    const replacement = Transaction.from(submitted.at(-1));
    assert.equal(replacement.nonce, first.nonce);
    assert.equal(replacement.data, first.data);
    assert.ok(replacement.maxFeePerGas > first.maxFeePerGas);
    assert.equal((await gateway.reserve(winner)).hash, replacement.hash);
    await send(() => gateway.reserve(loser));
    assert.equal(Transaction.from(submitted.at(-1)).nonce, replacement.nonce + 1);
  });
  it('fails closed for a mismatched deployment before any transaction is signed or sent', async () => {
    const wrong = createStudioChain(
      { ...env, STUDIO_CHAIN_CONFIG: JSON.stringify({ ...baseConfig, marketCodeHash: id('wrong code') }) },
      options,
    );
    await assert.rejects(wrong.reserve(slotKey), /code does not match/);
    const swapped = createStudioChain(
      { ...env, STUDIO_RELAYER_KEY: env.STUDIO_VERIFIER_KEY, STUDIO_VERIFIER_KEY: env.STUDIO_RELAYER_KEY },
      options,
    );
    await assert.rejects(swapped.reserve(slotKey), /roles or token/);
    assert.equal(submitted.length, 0);
  });

  it('requires a signed, confirmed payment bound to the governed reservation before broadcasting', async () => {
    const funding = Wallet.createRandom();
    const cfg = { ...baseConfig, version:2, treasury:Wallet.createRandom().address, fundingSigner:funding.address, factory:studioFactory };
    const governed = createStudioChain({...env,STUDIO_CHAIN_CONFIG:cfg, STUDIO_FUNDING_KEY:funding.privateKey},options);
    const incomplete = {state:'confirmed',slotKey,commitment:id('forged commitment')};
    await assert.rejects(governed.reserve(slotKey),/confirmed Hedera quote/i);
    await assert.rejects(governed.reserve(id('different slot'),incomplete),/confirmed Hedera quote/i);
    await assert.rejects(governed.reserve(slotKey,incomplete),/Invalid Hedera render quote receipt/);
    assert.equal(submitted.length,0);
  });

  it('covers Sepolia reservation gas and rejects estimates above the sponsor limit before signing', async () => {
    estimate = 1_500_000;
    await assert.rejects(gateway.reserve(slotKey), /gas estimate exceeds/);
    assert.equal(submitted.length, 0);
    estimate = 948_962; // Observed on Sepolia for the first sponsored reservation.
    await send(() => gateway.reserve(slotKey));
    const tx = Transaction.from(submitted[0]);
    assert.equal(tx.gasLimit, 1_196_202n);
    assert.ok(tx.gasLimit * tx.maxFeePerGas <= 3_000_000_000_000_000n);
  });
});
