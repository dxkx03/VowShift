import assert from 'node:assert/strict';
import test from 'node:test';
import { Wallet, ZeroHash, id } from 'ethers';
import { publicEvidence } from '../apps/hosted/schema.mjs';
import { marketDomain, reportTypes } from '../packages/shared/protocol.mjs';
import { checkStoredReport } from '../scripts/recover.mjs';

test('recovered report binds original raw bytes, signer, market, slot and samples',async()=>{
  const key = Wallet.createRandom(), market = Wallet.createRandom().address;
  const run = {chainId:'11155111',slotId:'1',contracts:{market}};
  const offer = {slotStart:100,slotEnd:101,benchmarkSpecHash:id('recovery-test'),providerEndpoint:'https://example.com/provider',verifier:key.address};
  const artifact = {marketAddress:market,chainId:run.chainId,slotId:'1',providerEndpoint:offer.providerEndpoint,
    verifier:key.address,samples:[{index:0,status:'ok',elapsedMs:100}]};
  const rawArtifact = JSON.stringify(artifact), reportHash = id(rawArtifact);
  const report = {slotId:'1',windowStart:'100',windowEnd:'101',benchmarkSpecHash:offer.benchmarkSpecHash,
    nonce:'1',expiry:'120',measuredAvailability:10000,measuredThroughput:10,reportHash};
  const signature = await key.signTypedData(marketDomain(run.chainId,market,'CapacityRights'),reportTypes,report);
  const original = {report,signature,artifact,rawArtifact,reportHash};
  assert.deepEqual(checkStoredReport(original,run,offer),original);
  for (const patch of [{rawArtifact:rawArtifact+' '},{artifact:{...artifact,samples:[]}},
    {report:{...report,slotId:'2'}},{report:{...report,measuredAvailability:0}}]) {
    assert.throws(()=>checkStoredReport({...original,...patch},run,offer));
  }
  assert.throws(()=>checkStoredReport(original,run,{...offer,verifier:Wallet.createRandom().address}));
});

test('public timeout evidence requires an onchain timeout event for this slot',()=>{
  const beneficiary = Wallet.createRandom().address, tx = id('test settlement');
  const run = {id:'1234567890000-1234ffff',network:'Local EVM',slotId:'2',dealId:id('test deal'),
    status:'settled',createdAt:new Date().toISOString(),offers:[],
    settlement:{beneficiary,missingReport:true,refund:'0',reportHash:ZeroHash},
    events:[{tx,logs:[{name:'Settled',args:{slotId:'2',missingReport:true,reportHash:ZeroHash}}]}]};
  assert.deepEqual(publicEvidence('runs',run,run.id),run);
  for (const changed of [{...run,events:[{tx}]},{...run,slotId:'1'},
    {...run,settlement:{...run.settlement,missingReport:false}},{...run,settlement:{...run.settlement,refund:'1'}}]) {
    assert.throws(()=>publicEvidence('runs',changed,run.id));
  }
});
