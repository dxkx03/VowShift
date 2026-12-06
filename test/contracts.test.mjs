import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ganache from 'ganache';
import { BrowserProvider, Contract, ContractFactory, Wallet, ZeroHash, id } from 'ethers';
import { compileContracts } from '../contracts/compile.mjs';
import { dealId, marketDomain, offerTermsHash, offerTypes, reportTypes } from '../packages/shared/protocol.mjs';

const credits = value => BigInt(value) * 1_000_000n;

describe('reservation market and escrow on a local EVM', () => {
  let chain, rpc, issuer, provider, buyerA, buyerB, funder, verifier;
  let providerKey, verifierKey, token, market, escrow, domain, offer, report, snapshot;

  async function deploy(artifact, ...args) {
    const contract = await new ContractFactory(artifact.abi, artifact.bytecode, issuer).deploy(...args);
    return contract.waitForDeployment();
  }

  async function mined(tx) { return (await tx).wait(); }
  async function at(seconds) {
    await chain.request({ method: 'evm_setTime', params: [Number(seconds) * 1000] });
    await chain.request({ method: 'evm_mine', params: [] });
  }
  function signature(terms) { return providerKey.signTypedData(domain, offerTypes, terms); }
  function attest(measurement, key = verifierKey, reportDomain = domain) {
    return key.signTypedData(reportDomain, reportTypes, measurement);
  }
  async function list(terms = offer) {
    return mined(market.connect(provider).listSignedOffer(terms, await signature(terms)));
  }
  async function buyThenResell() {
    await list();
    await mined(market.connect(buyerA).buy(1));
    await mined(market.connect(buyerA).postAsk(1, credits(5)));
    await mined(market.connect(buyerB).acceptAsk(1, buyerA.address, credits(5)));
  }
  function findEvent(receipt, contract, name) {
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== contract.target.toLowerCase()) continue;
      const event = contract.interface.parseLog(log);
      if (event?.name === name) return event.args;
    }
    assert.fail('missing event ' + name);
  }

  before(async () => {
    const artifacts = compileContracts();
    chain = ganache.provider({
      logging: { quiet: true }, chain: { chainId: 31337, hardfork: 'shanghai' },
      miner: { timestampIncrement: 0 }, wallet: { totalAccounts: 6 },
    });
    rpc = new BrowserProvider(chain, undefined, { cacheTimeout: -1, pollingInterval: 10 });
    [issuer, provider, buyerA, buyerB, funder, verifier] = await rpc.listAccounts();
    const keys = chain.getInitialAccounts();
    providerKey = new Wallet(keys[provider.address.toLowerCase()].secretKey);
    verifierKey = new Wallet(keys[verifier.address.toLowerCase()].secretKey);
    token = await deploy(artifacts.TestPaymentToken);
    market = await deploy(artifacts.ReservationMarket, token.target);
    escrow = new Contract(await market.escrow(), artifacts.BondEscrow.abi, issuer);
    domain = marketDomain(31337, market.target);
    assert.equal((await market.eip712Domain()).name, domain.name);
    assert.equal(await market.name(), 'Vowshift Reservation');
    assert.equal(await token.name(), 'Vowshift Test Credit');
    for (const account of [provider, buyerA, buyerB, funder]) {
      await mined(token.mint(account.address, credits(100)));
      const spender = [provider, funder].includes(account) ? escrow.target : market.target;
      await mined(token.connect(account).approve(spender, credits(100)));
    }
    const now = (await rpc.getBlock('latest')).timestamp;
    offer = {
      provider: provider.address, providerName: 'controlled-provider', machineClass: 'controlled-cpu',
      region: 'local', providerEndpoint: 'http://localhost', benchmarkSpecHash: id('contract-test-workload'),
      slotStart: now + 120, slotEnd: now + 240, price: credits(12), bondAmount: credits(8),
      availabilityThreshold: 9500, throughputThreshold: 100, paymentToken: token.target,
      resaleAllowed: true, verifier: verifier.address, expiry: now + 100, offerNonce: 31, reportDeadline: now + 540,
    };
    report = {
      slotId: 1, benchmarkSpecHash: offer.benchmarkSpecHash, windowStart: offer.slotStart,
      windowEnd: offer.slotEnd, measuredThroughput: 70, measuredAvailability: 10000,
      reportHash: id('unit-test-measurement'), nonce: 1, expiry: offer.reportDeadline,
    };
  });

  beforeEach(async () => { snapshot = await chain.request({ method: 'evm_snapshot', params: [] }); });
  afterEach(async () => { await chain.request({ method: 'evm_revert', params: [snapshot] }); });
  after(async () => { if (rpc) await rpc.destroy(); if (chain) await chain.disconnect(); });

  it('locks exactly one signed bond and derives the same deal ID as the agent', async () => {
    const receipt = await list();
    const event = findEvent(receipt, market, 'OfferListed');
    assert.equal(event.slotId, 1n);
    assert.equal(event.termsHash, offerTermsHash(offer));
    assert.equal(event.dealId, dealId(31337, market.target, 1, event.termsHash));
    assert.equal(await token.balanceOf(escrow.target), credits(8));
    assert.equal((await market.getOffer(1)).providerEndpoint, offer.providerEndpoint);
    await assert.rejects(market.connect(provider).listSignedOffer.staticCall(offer, await signature(offer)), /offer already used/);
    for (let i = 1; i < 4; i++) await list({ ...offer, offerNonce: offer.offerNonce + i });
    assert.equal(await market.slotCount(), 4n);
    assert.equal(await token.balanceOf(escrow.target), credits(32));
  });

  it('requires valid signer, fresh terms, resale consent and a full bond', async () => {
    const submit = async terms => market.connect(provider).listSignedOffer.staticCall(terms, await signature(terms));
    await assert.rejects(submit({ ...offer, resaleAllowed: false }), /incompatible offer/);
    await assert.rejects(submit({ ...offer, expiry: 1 }), /invalid offer window/);
    await assert.rejects(submit({ ...offer, throughputThreshold: 0 }), /invalid threshold/);
    await assert.rejects(submit({ ...offer, bondAmount: credits(101) }));
    await assert.rejects(market.connect(provider).listSignedOffer.staticCall(
      { ...offer, region: 'changed' }, await signature(offer)), /invalid offer signature/);
    assert.equal(await market.slotCount(), 0n);
  });

  it('accepts one of two competing purchases and sends only one primary payment', async () => {
    await list();
    const purchases = await Promise.allSettled([buyerA, buyerB].map(buyer =>
      mined(market.connect(buyer).buy(1, { gasLimit: 350_000 }))));
    assert.equal(purchases.filter(p => p.status === 'fulfilled').length, 1);
    assert.equal(await token.balanceOf(provider.address), credits(104));
    const winner = await market.ownerOf(1);
    assert.ok([buyerA.address, buyerB.address].includes(winner));
    assert.equal(await token.balanceOf(winner), credits(88));
  });

  it('makes resale payment atomic, checks the ask and invalidates it on every transfer', async () => {
    await list();
    await mined(market.connect(buyerA).buy(1));
    await mined(market.connect(buyerA).postAsk(1, credits(5)));
    await assert.rejects(market.connect(buyerB).acceptAsk.staticCall(1, buyerA.address, credits(4)), /ask mismatch/);
    await mined(token.connect(buyerB).approve(market.target, 0));
    await assert.rejects(mined(market.connect(buyerB).acceptAsk(1, buyerA.address, credits(5), { gasLimit: 400_000 })));
    assert.equal(await market.ownerOf(1), buyerA.address);
    assert.equal(await market.asks(1), credits(5));
    await mined(market.connect(buyerA).transferFrom(buyerA.address, buyerB.address, 1));
    assert.equal(await market.asks(1), 0n);
    assert.equal(await market.ownershipVersion(1), 2n);
    await mined(market.connect(buyerB).transferFrom(buyerB.address, buyerA.address, 1));
    assert.equal(await market.ownershipVersion(1), 3n);
  });

  it('pays the buyer at start, refunds the remainder, and closes the claim once', async () => {
    await buyThenResell();
    assert.equal(await token.balanceOf(buyerA.address), credits(93));
    assert.equal(await token.balanceOf(buyerB.address), credits(95));
    assert.equal(await market.ownerOf(1), buyerB.address);
    await assert.rejects(escrow.settle.staticCall(report, await attest(report)), /outside reporting window/);
    await mined(market.connect(buyerB).approve(funder.address, 1));
    await at(offer.slotStart);
    await assert.rejects(market.connect(funder).transferFrom.staticCall(buyerB.address, buyerA.address, 1), /transfer window closed/);
    await assert.rejects(market.connect(buyerB)['safeTransferFrom(address,address,uint256)'].staticCall(buyerB.address, buyerA.address, 1), /transfer window closed/);
    await at(offer.slotEnd);
    const event = findEvent(await mined(escrow.settle(report, await attest(report))), escrow, 'Settled');
    assert.equal(event.beneficiary, buyerB.address);
    assert.equal(await market.beneficiaryOf(1), buyerB.address);
    assert.equal(event.qualityBps, 7000n);
    assert.equal(event.payout, 3_600_000n);
    assert.equal(event.refund, 4_400_000n);
    assert.equal(await token.balanceOf(buyerB.address), 98_600_000n);
    assert.equal(await token.balanceOf(provider.address), 108_400_000n);
    assert.equal(await token.balanceOf(escrow.target), 0n);
    await assert.rejects(escrow.settle.staticCall(report, await attest(report)), /no open bond/);
    await at(offer.reportDeadline + 1);
    await assert.rejects(escrow.settleMissingReport.staticCall(1), /no open bond/);
  });

  it('rejects wrong signing roles, domains, slots, windows, benchmark hashes and expired reports', async () => {
    await buyThenResell();
    await list({ ...offer, offerNonce: 32 });
    await at(offer.slotEnd);
    async function rejectReport(value, message) {
      await assert.rejects(escrow.settle.staticCall(value, await attest(value)), message);
    }
    await rejectReport({ ...report, benchmarkSpecHash: id('unrelated') }, /wrong benchmark/);
    await rejectReport({ ...report, windowEnd: report.windowEnd + 1 }, /wrong window/);
    await rejectReport({ ...report, expiry: report.windowEnd - 1 }, /report expired/);
    await rejectReport({ ...report, measuredAvailability: 10001 }, /invalid availability/);
    await assert.rejects(escrow.settle.staticCall({ ...report, slotId: 2 }, await attest(report)), /invalid verifier/);
    await assert.rejects(escrow.settle.staticCall(report, await attest(report, providerKey)), /invalid verifier/);
    for (const wrong of [{ ...domain, chainId: 1 }, { ...domain, verifyingContract: token.target }]) {
      await assert.rejects(escrow.settle.staticCall(report, await attest(report, verifierKey, wrong)), /invalid verifier/);
    }
  });

  it('allows a report at the deadline, then pays the full timeout cap exactly once', async () => {
    await buyThenResell();
    await at(offer.reportDeadline);
    const signature = await attest(report);
    await escrow.settle.staticCall(report, signature);
    await assert.rejects(escrow.settleMissingReport.staticCall(1), /reporting window open/);
    await at(offer.reportDeadline + 1);
    await assert.rejects(escrow.settle.staticCall(report, signature), /outside reporting window/);
    const event = findEvent(await mined(escrow.settleMissingReport(1)), escrow, 'Settled');
    assert.equal(event.payout, credits(8));
    assert.equal(event.beneficiary, buyerB.address);
    assert.equal(event.missingReport, true);
    assert.equal(event.reportHash, ZeroHash);
    await assert.rejects(escrow.settle.staticCall(report, signature), /no open bond/);
    await assert.rejects(escrow.settleMissingReport.staticCall(1), /no open bond/);
  });

  it('returns an expired unsold allocation to its original funder and preserves active bonds', async () => {
    await list();
    await list({ ...offer, offerNonce: 32 });
    await mined(market.connect(buyerA).buy(1));
    await at(offer.expiry + 1);
    await assert.rejects(market.expireUnsold.staticCall(1), /slot unavailable/);
    await mined(market.expireUnsold(2));
    assert.equal(await token.balanceOf(escrow.target), credits(8));
    await assert.rejects(market.expireUnsold.staticCall(2), /slot unavailable/);
    await assert.rejects(market.connect(buyerA).buy.staticCall(2), /slot unavailable/);
  });

  it('binds a separate funding wallet to its provider and returns unused bond to that wallet', async () => {
    await mined(escrow.connect(funder).restrictFundingTo(provider.address));
    const other = { ...offer, provider: verifier.address, verifier: provider.address };
    await assert.rejects(escrow.connect(funder).fundOffer.staticCall(other, await verifierKey.signTypedData(domain, offerTypes, other)), /provider outside funding policy/);
    await mined(escrow.connect(funder).fundOffer(offer, await signature(offer)));
    await mined(market.connect(buyerA).buy(1));
    await at(offer.slotEnd);
    const perfect = { ...report, measuredThroughput: 200 };
    const event = findEvent(await mined(escrow.settle(perfect, await attest(perfect))), escrow, 'Settled');
    assert.equal(event.funder, funder.address);
    assert.equal(event.payout, 0n);
    assert.equal(event.refund, credits(8));
    assert.equal(await token.balanceOf(funder.address), credits(100));
    assert.equal(await token.balanceOf(provider.address), credits(112));
  });

  for (const [name, throughput, availability, expected] of [
    ['full outage', 0, 10000, 8_000_000n],
    ['partial availability at full throughput', 3, 7500, 3_000_000n],
    ['fractional throughput with exact rounding', 1, 10000, 8_000_000n],
    ['partial quality before rounding', 2, 10000, 4_000_000n],
  ]) {
    it('computes ' + name, async () => {
      await list({ ...offer, throughputThreshold: 3 });
      await mined(market.connect(buyerB).buy(1));
      await at(offer.slotEnd);
      const measured = { ...report, measuredThroughput: throughput, measuredAvailability: availability };
      const event = findEvent(await mined(escrow.settle(measured, await attest(measured))), escrow, 'Settled');
      assert.equal(event.payout, expected);
      assert.equal(event.payout + event.refund, credits(8));
    });
  }
});
