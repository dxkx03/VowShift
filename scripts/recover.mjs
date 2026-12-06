import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Contract, JsonRpcProvider, Wallet, ZeroHash, formatUnits, getAddress, id, verifyTypedData } from 'ethers';
import { compileContracts } from '../contracts/compile.mjs';
import { marketDomain, offerTermsHash, reportTypes } from '../packages/shared/protocol.mjs';
import { summarizeSamples } from '../services/verifier/index.mjs';
import { json, readRun, stateRoot } from './evidence.mjs';

// Recovery is authorized only for this original Sepolia reservation.
const target = {runId:'1796556732533-dfb89aa4',chainId:11155111n,slotId:'1',
  market:'0xe628462e6e9344E69A30e6Be1E0Bed740EdE75d3',escrow:'0x304eFEEb9F90cb82B15F4eE96109AEB586CcEB17',
  buyerB:'0x7a35C819e7EB36f8568B99A7Af65078051Bdced7'};

export function checkStoredReport(measurement, run, offer) {
  const { report, rawArtifact, signature } = measurement;
  assert.equal(report.reportHash,id(rawArtifact));
  assert.equal(measurement.reportHash,report.reportHash);
  const artifact = JSON.parse(rawArtifact);
  assert.deepEqual(measurement.artifact,artifact);
  assert.equal(artifact.marketAddress,getAddress(run.contracts.market));
  assert.equal(String(artifact.chainId),run.chainId);
  assert.equal(String(artifact.slotId),run.slotId);
  assert.equal(String(report.slotId),run.slotId);
  assert.equal(String(report.windowStart),String(offer.slotStart));
  assert.equal(String(report.windowEnd),String(offer.slotEnd));
  assert.equal(report.benchmarkSpecHash,offer.benchmarkSpecHash);
  assert.equal(artifact.providerEndpoint,offer.providerEndpoint);
  assert.equal(artifact.verifier,offer.verifier);
  assert.equal(verifyTypedData(marketDomain(run.chainId,run.contracts.market,'CapacityRights'),reportTypes,report,signature),offer.verifier);
  for (const [key,value] of Object.entries(summarizeSamples(artifact.samples))) assert.equal(value,Number(report[key]));
  return measurement;
}

async function recover() {
  const run=readRun(target.runId);
  assert.equal(run.slotId,target.slotId);
  assert.equal(run.contracts.market,target.market);
  assert.equal(run.contracts.escrow,target.escrow);
  assert.equal(run.actors.buyerB,target.buyerB);
  assert.equal(BigInt(run.chainId),target.chainId);
  if (run.status==='settled') return run.settlement;
  const dir=join(stateRoot,'runs',run.id);
  const save=()=>{
    writeFileSync(join(dir,'recovery.tmp'),json(run),{mode:0o600});
    renameSync(join(dir,'recovery.tmp'),join(dir,'run.json'));
  };
  const rpc=new JsonRpcProvider(process.env.SEPOLIA_RPC_URL,undefined,{cacheTimeout:-1,pollingInterval:1200});
  try {
    assert.equal((await rpc.getNetwork()).chainId,target.chainId);
    const keys=JSON.parse(readFileSync(join(stateRoot,'keys',run.chainId+'-'+run.actors.provider+'.json'),'utf8'));
    const buyerB=new Wallet(keys[1],rpc);
    assert.equal(buyerB.address,target.buyerB);
    const compiled=compileContracts();
    const market=new Contract(target.market,compiled.ReservationMarket.abi,rpc);
    const escrow=new Contract(target.escrow,compiled.BondEscrow.abi,buyerB);
    assert.equal(await market.escrow(),escrow.target);
    assert.equal(await market.ownerOf(run.slotId),buyerB.address);
    const token=new Contract(await market.token(),compiled.TestPaymentToken.abi,rpc);
    assert.equal(token.target,run.contracts.token);
    const offer=(await market.getOffer(run.slotId)).toObject();
    assert.equal(offerTermsHash(offer),run.selection.selected.termsHash);
    const reportPath=join(dir,'measurements',run.chainId,market.target,run.slotId+'.json');
    let measurement;
    const eventQuery=escrow.filters.Settled(run.slotId);
    let receipt;
    const lastTx=run.events.filter(e=>e.tx).at(-1);
    const expiryMs=Number(offer.reportDeadline)*1000;
    const stopAt=Math.max(Date.now(),expiryMs)+75000;
    while (!receipt && Date.now()<stopAt) {
      const bond=await escrow.bonds(run.slotId);
      if (bond.closed) {
        const events=await escrow.queryFilter(eventQuery,lastTx.receipt.blockNumber);
        assert.equal(events.length,1);
        receipt=await rpc.getTransactionReceipt(events[0].transactionHash);
        break;
      }
      if (run.recovery?.transaction) {
        receipt=await rpc.getTransactionReceipt(run.recovery.transaction);
        if (!receipt) {await sleep(2000); continue;}
        if (receipt.status===1) break;
        run.recovery.previousTransaction=run.recovery.transaction;
        delete run.recovery.transaction;
        save();
      }
      const now=(await rpc.getBlock('latest')).timestamp;
      if (existsSync(reportPath)) measurement=checkStoredReport(JSON.parse(readFileSync(reportPath,'utf8')),run,offer);
      const timedOut=now>Number(offer.reportDeadline);
      if (!timedOut && (!measurement || now<Number(offer.slotEnd) || now>Number(measurement.report.expiry))) {
        await sleep(2000);continue;
      }
      const tx=timedOut ? await escrow.settleMissingReport(run.slotId) : await escrow.settle(measurement.report,measurement.signature);
      run.recovery={...run.recovery,initialError:run.error,transaction:tx.hash,relayer:buyerB.address};
      save();
      console.log('Submitted original slot settlement '+tx.hash);
      await sleep(1500);
    }
    if (!receipt || receipt.status!==1) throw new Error('Confirmation pending. Resume recovery using the same run.');
    const logs=receipt.logs.flatMap(log=>{
      const contract=[market,escrow,token].find(c=>c.target===getAddress(log.address));
      if (!contract) return [];
      const event=contract.interface.parseLog(log);
      return event?[{name:event.name,address:log.address,args:event.args.toObject()}]:[];
    });
    const settled=logs.find(l=>l.name==='Settled').args;
    assert.equal(String(settled.slotId),run.slotId);
    assert.equal(settled.beneficiary,buyerB.address);
    if (!settled.missingReport) {
      measurement??=checkStoredReport(JSON.parse(readFileSync(reportPath,'utf8')),run,offer);
      assert.equal(measurement.reportHash,settled.reportHash);
      run.measurement=measurement;
      if (!run.events.some(e=>e.hash===measurement.reportHash)) run.events.push({kind:'measurement',title:'Signed verifier report recovered',
        detail:'The original verifier persisted this signed measurement after the client disconnected.',hash:measurement.reportHash,time:new Date().toISOString()});
    } else {
      assert.equal(settled.reportHash,ZeroHash);
      assert.equal(settled.payout,offer.bondAmount);
      assert.equal(settled.refund,0n);
    }
    const balances=async blockTag=>Object.fromEntries(await Promise.all(Object.entries({holder:buyerB.address,funder:settled.funder,escrow:escrow.target})
      .map(async ([key,address])=>[key,await token.balanceOf(address,{blockTag})])));
    const [before,after]=await Promise.all([balances(receipt.blockNumber-1),balances(receipt.blockNumber)]);
    assert.equal(after.holder-before.holder,settled.payout);
    assert.equal(after.funder-before.funder,settled.refund);
    assert.equal(before.escrow-after.escrow,offer.bondAmount);
    const block=await rpc.getBlock(receipt.blockNumber);
    if (!run.events.some(e=>e.tx===receipt.hash)) run.events.push({kind:'transaction',time:new Date(block.timestamp*1000).toISOString(),
      title:settled.missingReport?'Reporting deadline settled':'Recovered bond settlement',
      detail:settled.missingReport?'The full bond was paid to Buyer B after the reporting deadline.':'Buyer B relayed the original signed measurement to escrow.',
      tx:receipt.hash,receipt:receipt.toJSON(),logs});
    run.recovery={...run.recovery,initialError:run.recovery?.initialError || run.error,transaction:receipt.hash,relayer:receipt.from,
      outcome:settled.missingReport?'missing-report':'original-signed-report'};
    run.settlement={...settled,before,after,payoutDisplay:formatUnits(settled.payout,6),refundDisplay:formatUnits(settled.refund,6)};
    run.holder=buyerB.address;
    run.status='settled';
    delete run.error;
    save();
    return run.settlement;
  } finally {rpc.destroy();}
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {console.log(json(await recover()));} catch(error) {console.error(error.shortMessage || error.message);process.exitCode=1;}
}
