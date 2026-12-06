import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserProvider, Contract, ContractFactory, Wallet } from 'ethers';
import ganache from 'ganache';
import { compileContracts } from '../contracts/compile.mjs';
import { availableOffers, confirmedSlot, newBatch, readServiceSlot, recordFiles, saveRecord } from '../scripts/inventory.mjs';

test('live service discovers newly funded signed slots, follows resale and drops sold or expired inventory',async()=>{
  const chain=ganache.provider({logging:{quiet:true},miner:{timestampIncrement:0}, wallet:{totalAccounts:4}});
  const rpc=new BrowserProvider(chain,undefined,{cacheTimeout:-1,pollingInterval:10});
  const dir=await mkdtemp(join(tmpdir(),'vowshift-inventory-'));
  try {
    const [provider,a,b,v]=await rpc.listAccounts();
    const key=new Wallet(chain.getInitialAccounts()[provider.address.toLowerCase()].secretKey);
    const artifacts=compileContracts();
    const deploy=async(name,...args)=>{
      const f=new ContractFactory(artifacts[name].abi,artifacts[name].bytecode,provider);
      return (await f.deploy(...args)).waitForDeployment();
    };
    const token=await deploy('TestPaymentToken');
    const market=await deploy('ReservationMarket',token.target);
    const escrow=new Contract(await market.escrow(),artifacts.BondEscrow.abi,rpc);
    const ctx={directory:dir,chainId:(await rpc.getNetwork()).chainId,endpoint:'https://provider.example',
      providerAddress:provider.address,verifierAddress:v.address,market,marketAddress:market.target,rpc,token,escrow};
    assert.deepEqual(await availableOffers(ctx),[]);
    const batch=await newBatch(ctx,key,{leadSeconds:30});
    const files=await recordFiles(dir);
    assert.equal(files.length,4);
    assert.ok(files.every(p=>p.includes(batch)));
    const [one,two]=await Promise.all(files.slice(0,2).map(async p=>JSON.parse(await readFile(p,'utf8'))));
    const units=1_000_000n;
    await(await token.mint(provider.address,16n*units)).wait();
    await(await token.approve(escrow.target,16n*units)).wait();
    assert.deepEqual(await availableOffers(ctx),[],'signed offers require onchain funding');
    await(await market.listSignedOffer(one.offer,one.signature)).wait();
    const slotId=await confirmedSlot(ctx,one,await rpc.getBlock('latest'));
    assert.equal(slotId,1n,'freshly governed or interrupted listing recovered from logs');
    const ready=await availableOffers(ctx);
    assert.deepEqual(ready.map(r=>r.slotId),['1']);
    assert.equal(await readServiceSlot(ctx,slotId),null,'unsold slot cannot issue credentials');
    await(await market.listSignedOffer(two.offer,two.signature)).wait();
    await saveRecord(files[1],{...two,slotId:'2'});
    assert.equal((await availableOffers(ctx)).length,2,'provider rereads inventory without restart');
    assert.deepEqual(await availableOffers({...ctx,endpoint:'https://other.example'}),[]);
    await(await token.mint(a.address,12n*units)).wait();
    await(await token.connect(a).approve(market.target,12n*units)).wait();
    await(await market.connect(a).buy(1)).wait();
    assert.deepEqual((await availableOffers(ctx)).map(r=>r.slotId),['2']);
    assert.equal((await readServiceSlot(ctx,'1')).owner,a.address);
    await(await market.connect(a).transferFrom(a.address,b.address,1)).wait();
    const changed=await readServiceSlot(ctx,'1');
    assert.equal(changed.owner,b.address);
    assert.equal(changed.ownershipVersion,2n);
    assert.equal(await readServiceSlot({...ctx,endpoint:'https://other.example'},'1'),null);
    await chain.request({method:'evm_setTime',params:[Number(two.offer.slotStart)*1000]});
    await chain.request({method:'evm_mine',params:[]});
    assert.deepEqual(await availableOffers(ctx),[]);
  } finally {
    await rpc.destroy(); await chain.disconnect(); await rm(dir,{recursive:true,force:true});
  }
});
