import { after, before, beforeEach, afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ganache from 'ganache';
import { BrowserProvider, Contract, ContractFactory, Wallet, ZeroAddress, ZeroHash, id } from 'ethers';
import { compileContracts } from '../contracts/compile.mjs';

const unit = 1_000_000n;
const slotKey = id('render studio slot fixture');
const artifact = id('four stored PNGs in order');
const reportTypes = { StudioReport: [
  {name:'slotKey',type:'bytes32'}, {name:'holder',type:'address'},
  {name:'elapsedMs',type:'uint32[4]'}, {name:'artifactHash',type:'bytes32'},
] };

describe('Sepolia render studio economy on an isolated EVM', () => {
  let chain, rpc, market, token, provider, relayer, verifier, buyerA, buyerB, viewer, key, domain, snapshot;
  const mined = async tx => (await tx).wait();
  const reserve = () => mined(market.connect(relayer).reserve(slotKey,buyerA.address));
  const resell = () => mined(market.connect(relayer).resell(slotKey,buyerB.address));
  const balance = account => token.balanceOf(account);
  const balances = () => Promise.all([buyerA.address,buyerB.address,provider.address,market.target].map(balance));
  function sign(elapsedMs, overrides = {}, signingDomain = domain) {
    return key.signTypedData(signingDomain,reportTypes,{slotKey,holder:buyerB.address,elapsedMs,artifactHash:artifact,...overrides});
  }
  function studioEvent(receipt,name) {
    const found = receipt.logs.filter(log => log.address === market.target).map(log => market.interface.parseLog(log)).find(e=>e?.name === name);
    assert.ok(found, 'Expected '+name);
    return found.args;
  }
  async function moveTime(timestamp) {
    await chain.request({method:'evm_setTime',params:[Number(timestamp)*1000]});
    await chain.request({method:'evm_mine',params:[]});
  }

  before(async () => {
    chain = ganache.provider({chain:{chainId:31337,hardfork:'shanghai'},logging:{quiet:true},miner:{timestampIncrement:0}});
    rpc = new BrowserProvider(chain,undefined,{pollingInterval:10,cacheTimeout:-1});
    [provider, relayer, verifier, buyerA, buyerB, viewer] = await rpc.listAccounts();
    key = new Wallet(chain.getInitialAccounts()[verifier.address.toLowerCase()].secretKey);
    const compiled = compileContracts().RenderStudio;
    market = await new ContractFactory(compiled.abi,compiled.bytecode,provider).deploy(relayer.address,verifier.address,provider.address);
    await market.waitForDeployment();
    token = new Contract(await market.token(), [
      'function balanceOf(address) view returns(uint256)','function decimals() view returns(uint8)',
      'function name() view returns(string)','function symbol() view returns(string)','function transfer(address,uint256) returns(bool)',
      'function moveForStudio(address,address,uint256)','function grantStarter(address)',
    ],provider);
    domain = {name:'Vowshift Render Studio',version:'1',chainId:31337,verifyingContract:market.target};
  });
  after(async () => { rpc?.destroy(); await chain?.disconnect(); });
  beforeEach(async () => { snapshot = await chain.request({method:'evm_snapshot',params:[]}); });
  afterEach(async () => { await chain.request({method:'evm_revert',params:[snapshot]}); });

  it('limits new allocations to fresh studio identities and locks a previously funded bond', async () => {
    assert.equal((await market.eip712Domain()).name, domain.name);
    assert.equal(await market.name(), 'Vowshift Render Studio Slot');
    assert.equal(await token.name(), 'Vowshift Render Studio Credit');
    assert.equal(await token.decimals(),6n);
    assert.equal(await token.symbol(),'RSC');
    assert.deepEqual(await balances(), [0n,0n,1024n*unit,0n]);
    await assert.rejects(market.connect(viewer).reserve.staticCall(slotKey,buyerA.address),/relayer only/);
    await assert.rejects(market.connect(relayer).reserve.staticCall(ZeroHash,buyerA.address),/slot already used or empty/);
    for (const address of [ZeroAddress,provider.address,verifier.address,relayer.address,market.target,token.target]) {
      await assert.rejects(market.connect(relayer).reserve.staticCall(slotKey,address),/invalid participant/);
    }
    await assert.rejects(token.grantStarter.staticCall(viewer.address),/studio only/);
    await assert.rejects(token.moveForStudio.staticCall(buyerB.address,viewer.address,1),/studio only/);
    const receipt = await reserve();
    const state = await market.slots(slotKey);
    assert.equal(state.holder,buyerA.address);
    assert.equal(state.buyerA,buyerA.address);
    assert.equal(state.phase,1n);
    assert.equal(await market.ownerOf(BigInt(slotKey)),buyerA.address);
    assert.equal(studioEvent(receipt,'Reserved').bond,8n*unit);
    assert.equal(await market.actionBlock(slotKey,1),BigInt(receipt.blockNumber));
    assert.deepEqual(await balances(),[12n*unit,0n,1028n*unit,8n*unit]);
    await assert.rejects(market.connect(relayer).reserve.staticCall(slotKey,viewer.address),/slot already used/);
    await assert.rejects(market.connect(relayer).reserve.staticCall(id('another slot'),buyerA.address),/participant already used/);
  });

  it('rolls back the starter grant when the provider cannot cover the bond before the sale', async () => {
    await mined(token.transfer(viewer.address,1020n*unit));
    await assert.rejects(market.connect(relayer).reserve.staticCall(slotKey,buyerA.address));
    assert.equal(await market.usedParticipant(buyerA.address),false);
    assert.equal((await market.slots(slotKey)).phase,0n);
    assert.equal(await balance(buyerA.address),0n);
  });

  it('enforces paid resale and prevents direct NFT transfers from changing the beneficiary', async () => {
    await reserve();
    await assert.rejects(market.connect(relayer).resell.staticCall(slotKey,buyerA.address),/participant already used/);
    await assert.rejects(market.connect(buyerA).resell.staticCall(slotKey,buyerB.address),/relayer only/);
    await assert.rejects(market.connect(buyerA).transferFrom.staticCall(buyerA.address,buyerB.address,BigInt(slotKey)),/use studio resale/);
    await assert.rejects(market.connect(buyerA)['safeTransferFrom(address,address,uint256)'].staticCall(buyerA.address,buyerB.address,BigInt(slotKey)),/use studio resale/);
    const receipt = await resell();
    assert.equal(studioEvent(receipt,'Resold').price,10n*unit);
    assert.equal(await market.actionBlock(slotKey,2),BigInt(receipt.blockNumber));
    assert.equal((await market.slots(slotKey)).holder,buyerB.address);
    assert.equal(await market.ownerOf(BigInt(slotKey)),buyerB.address);
    assert.deepEqual(await balances(),[22n*unit,14n*unit,1028n*unit,8n*unit]);
    await assert.rejects(market.connect(relayer).resell.staticCall(slotKey,viewer.address),/slot not reserved/);
  });

  // 2 of 4 on time, total 17,001 ms: quality = (16,000 / 17,001) × 0.5.
  for (const [scenario,times,payout,qualityBps] of [
    ['full delivery',[4000,4000,4000,4000],0n,10000n],
    ['complete shortfall',[4501,4501,4501,4501],8n*unit,0n],
    ['partial delivery with fractional rounding',[2000,6500,2000,6501],12n*unit*(68004n-32000n)/68004n,32000n*10000n/68004n],
  ]) {
    it('records the signed report, exact payouts and ERC20 transfers for '+scenario, async () => {
      await reserve(); await resell();
      const signature = await sign(times);
      const receipt = await mined(market.connect(relayer).settle(slotKey,times,artifact,signature));
      const settled = studioEvent(receipt,'Settled');
      assert.equal(settled.beneficiary,buyerB.address);
      assert.equal(settled.artifactHash,artifact);
      assert.equal(settled.qualityBps,qualityBps);
      assert.equal(settled.payout,payout);
      assert.equal(settled.refund,8n*unit-payout);
      assert.equal(await market.actionBlock(slotKey,3),BigInt(receipt.blockNumber));
      const state = await market.slots(slotKey);
      assert.equal(state.phase,3n); assert.equal(state.artifactHash,artifact); assert.equal(state.payout,payout);
      assert.deepEqual(await balances(),[22n*unit,14n*unit+payout,1036n*unit-payout,0n]);
      await assert.rejects(market.connect(relayer).settle.staticCall(slotKey,times,artifact,signature),/slot not resold/);
      await assert.rejects(market.expire.staticCall(slotKey),/no open slot/);
    });
  }

  it('validates the designated verifier and binds every frame, slot, holder, domain and artifact', async () => {
    const ms = [2010,4200,2300,4700];
    const sig = await sign(ms);
    await reserve();
    await assert.rejects(market.connect(relayer).settle.staticCall(slotKey,ms,artifact,sig),/slot not resold/);
    await resell();
    const settle = (times,hash,s) => market.connect(relayer).settle.staticCall(slotKey,times,hash,s);
    for (const bad of [
      await sign(ms,{slotKey:id('wrong slot')}), await sign(ms,{holder:buyerA.address}),
      await sign(ms,{artifactHash:id('other bytes')}), await sign(ms,{}, {...domain,chainId:31338}),
      await sign(ms,{}, {...domain,verifyingContract:token.target}),
      await Wallet.createRandom().signTypedData(domain,reportTypes,{slotKey,holder:buyerB.address,elapsedMs:ms,artifactHash:artifact}),
    ]) await assert.rejects(settle(ms,artifact,bad),/invalid verifier/);
    await assert.rejects(settle([...ms].reverse(),artifact,sig),/invalid verifier/);
    await assert.rejects(settle(ms,ZeroHash,sig),/empty artifact/);
    const zeroTimes=[0,4000,4000,4000];
    await assert.rejects(settle(zeroTimes,artifact,await sign(zeroTimes)),/zero frame time/);
    await assert.rejects(market.connect(viewer).settle.staticCall(slotKey,ms,artifact,sig),/relayer only/);
  });

  for (const resold of [false,true]) {
    it('releases a missing report bond once to the '+(resold?'resale':'original')+' holder', async () => {
      await reserve();
      if (resold) await resell();
      const state=await market.slots(slotKey);
      await moveTime(state.expiresAt);
      await assert.rejects(market.connect(viewer).expire.staticCall(slotKey),/slot still open/);
      await moveTime(state.expiresAt+1n);
      const before=await balance(state.holder);
      const receipt=await mined(market.connect(viewer).expire(slotKey));
      assert.equal(studioEvent(receipt,'Expired').beneficiary,state.holder);
      assert.equal(await market.actionBlock(slotKey,4),BigInt(receipt.blockNumber));
      assert.equal((await market.slots(slotKey)).phase,4n);
      assert.equal(await balance(state.holder),before+8n*unit);
      assert.equal(await balance(market.target),0n);
      await assert.rejects(market.connect(viewer).expire.staticCall(slotKey),/no open slot/);
    });
  }
});
