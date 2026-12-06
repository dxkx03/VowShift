import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserProvider, Contract, JsonRpcProvider, ZeroHash, getAddress, id, verifyTypedData } from 'ethers';
import { compileContracts } from '../contracts/compile.mjs';
import { dealId, marketDomain, offerTermsHash, offerTypes, reportTypes } from '../packages/shared/protocol.mjs';
import { summarizeSamples } from '../services/verifier/index.mjs';
import { stateRoot, listRuns, readRun } from './evidence.mjs';

export async function verifyRun(runId) {
  const run = readRun(runId);
  if (!run || run.status !== 'settled') throw new Error('Choose a completed run.');
  let rpc, node, governedLocal;
  try {
    if (run.chainId === '31337') {
      const {default:ganache} = await import('ganache');
      node = ganache.provider({database:{dbPath:join(stateRoot,'runs',runId,'chain')},
        chain:{chainId:31337,hardfork:'shanghai'}, logging:{quiet:true}});
      rpc = new BrowserProvider(node);
    } else if (run.chainId === '31338') {
      const {reopenGovernedLocal} = await import('../services/governance/network.mjs');
      governedLocal = await reopenGovernedLocal(join(stateRoot,'runs',runId));
      rpc = governedLocal.rpc;
    } else {
      if (!process.env.SEPOLIA_RPC_URL) throw new Error('Set SEPOLIA_RPC_URL for the recorded chain.');
      rpc = new JsonRpcProvider(process.env.SEPOLIA_RPC_URL);
    }
    assert.equal((await rpc.getNetwork()).chainId,BigInt(run.chainId));
    const artifacts = compileContracts();
    const market = new Contract(run.contracts.market,artifacts.ReservationMarket.abi,rpc);
    const escrow = new Contract(await market.escrow(),artifacts.BondEscrow.abi,rpc);
    const token = new Contract(await market.token(),artifacts.TestPaymentToken.abi,rpc);
    assert.equal(getAddress(escrow.target),getAddress(run.contracts.escrow));
    assert.equal(getAddress(token.target),getAddress(run.contracts.token));
    const domain = marketDomain(run.chainId,market.target,(await market.eip712Domain()).name);
    const selected = run.offers.find(c => c.slotId === run.slotId);
    for (const candidate of run.offers) {
      const onChain = (await market.getOffer(candidate.slotId)).toObject();
      const termsHash = offerTermsHash(onChain);
      assert.equal(offerTermsHash(candidate.offer),termsHash);
      assert.equal(verifyTypedData(domain,offerTypes,onChain,candidate.signature),onChain.provider);
      assert.equal(dealId(run.chainId,market.target,candidate.slotId,termsHash),candidate.dealId);
    }
    assert.equal(selected.dealId,run.dealId);
    const chainEvents = [];
    for (const entry of run.events.filter(e=>e.tx)) {
      const receipt = await rpc.getTransactionReceipt(entry.tx);
      assert.ok(receipt && receipt.blockHash === entry.receipt.blockHash);
      assert.equal(receipt.status,entry.tx === run.governance?.rejected ? 0 : 1);
      for (const log of receipt.logs) {
        const contract = [market,escrow].find(c=> c.target.toLowerCase() === log.address.toLowerCase());
        if (!contract) continue;
        const decoded = contract.interface.parseLog(log);
        if (String(decoded?.args.slotId) === run.slotId) chainEvents.push({name:decoded.name,args:decoded.args,block:receipt.blockNumber});
      }
    }
    assert.ok(chainEvents.find(e=>e.name === 'Purchased' && e.args.buyer===run.actors.buyerA));
    assert.ok(chainEvents.find(e=>e.name === 'Resold' && e.args.seller===run.actors.buyerA && e.args.buyer===run.actors.buyerB));
    const settled = chainEvents.find(e=>e.name==='Settled');
    assert.ok(settled,'Expected an onchain settlement event for this slot.');
    assert.equal(settled.args.beneficiary,run.actors.buyerB);
    for (const key of ['slotId','beneficiary','funder','payout','refund','qualityBps','reportHash']) {
      assert.equal(String(run.settlement[key]),String(settled.args[key]));
    }
    const offer = selected.offer, cap = BigInt(offer.bondAmount);
    assert.equal(settled.args.missingReport,run.settlement.missingReport);
    let sampleCount = 0;
    if (settled.args.missingReport) {
      assert.equal(settled.args.reportHash,ZeroHash);
      assert.equal(settled.args.payout,cap);
      assert.equal(settled.args.refund,0n);
      assert.equal(settled.args.qualityBps,0n);
      assert.ok((await rpc.getBlock(settled.block)).timestamp > Number(offer.reportDeadline));
    } else {
      const {report,rawArtifact,signature} = run.measurement;
      assert.equal(id(rawArtifact),report.reportHash);
      const {samples} = JSON.parse(rawArtifact);
      sampleCount = samples.length;
      const observed = summarizeSamples(samples);
      for (const [key,value] of Object.entries(observed)) assert.equal(value,Number(report[key]));
      assert.equal(verifyTypedData(domain,reportTypes,report,signature),offer.verifier);
      assert.equal(settled.args.reportHash,report.reportHash);
      const p=BigInt(offer.price), t=BigInt(offer.throughputThreshold);
      const m=BigInt(observed.measuredThroughput), availability=BigInt(observed.measuredAvailability);
      const calculated = p*(t*10000n-(m<t?m:t)*availability)/(t*10000n);
      assert.equal(settled.args.payout,calculated<cap?calculated:cap);
    }
    assert.equal(settled.args.payout+settled.args.refund,cap);
    const balanceAt = (account,blockTag) => token.balanceOf(account,{blockTag});
    for (const [role,account,delta] of [['holder',settled.args.beneficiary,settled.args.payout],
      ['funder',settled.args.funder,settled.args.refund],['escrow',escrow.target,-cap]]) {
      const [before,after] = await Promise.all([balanceAt(account,settled.block-1),balanceAt(account,settled.block)]);
      assert.equal(after-before,delta);
      assert.equal(String(before),run.settlement.before[role]);
      assert.equal(String(after),run.settlement.after[role]);
    }
    assert.equal(await market.ownerOf(run.slotId),settled.args.beneficiary);
    assert.equal((await escrow.bonds(run.slotId)).closed,true);
    return {network:run.network,slotId:run.slotId,transactions:run.events.filter(e=>e.tx).length,
      outcome:settled.args.missingReport?'missing-report':'signed-report',samples:sampleCount,buyer:run.actors.buyerB,payout:String(settled.args.payout),refund:String(settled.args.refund)};
  } finally {if(governedLocal)await governedLocal.close();else if(rpc)rpc.destroy();if(node)await node.disconnect();}
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const id = process.argv[2] || listRuns().find(r=>r.status==='settled')?.id;
  if (!id) {console.error('Run npm run demo first.');process.exitCode=1;}
  else try {console.log(JSON.stringify(await verifyRun(id),null,2));}
  catch(error) {console.error(error.shortMessage || error.message);process.exitCode=1;}
}
