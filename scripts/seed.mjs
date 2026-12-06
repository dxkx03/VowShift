import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Wallet, verifyTypedData } from 'ethers';
import { currentStudioUrl } from '../packages/shared/config.mjs';
import { marketDomain, offerTypes, offerTermsHash } from '../packages/shared/protocol.mjs';
import { batchIdPattern, confirmedSlot, inventoryContext, newBatch, saveRecord } from './inventory.mjs';

const args=process.argv.slice(2);
const resumeAt=args.indexOf('--resume'),resume=resumeAt===-1?null:args[resumeAt+1];
if(resumeAt!==-1 && !batchIdPattern.test(resume || '')) throw new Error('Use --resume <batch UUID>.');
if(resumeAt!==-1) args.splice(resumeAt,2);
const leadAt = args.indexOf('--lead-seconds');
const leadSeconds = leadAt < 0 ? 480 : Number(args[leadAt + 1]);
if (!Number.isSafeInteger(leadSeconds) || leadSeconds <= 0) throw Error('Use a positive integer for --lead-seconds.');
if (leadAt >= 0) args.splice(leadAt, 2);
if(args.some(a=>!['--hour-slots','--prepare-only'].includes(a))) throw new Error('Use --hour-slots, --lead-seconds N, --prepare-only, or --resume <batch UUID>.');
const ctx=await inventoryContext();
try {
  const signer=new Wallet(process.env.PROVIDER_PRIVATE_KEY || process.env.TESTNET_DEPLOYER_KEY,ctx.rpc);
  if(signer.address!==ctx.providerAddress) throw new Error('Provider key differs from configured provider address.');
  const id=resume || await newBatch(ctx,signer,{leadSeconds,duration:args.includes('--hour-slots')?3600:120,
    providerName:process.env.ENS_PROVIDER_NAME || process.env.PROVIDER_ENS_NAME || ctx.previous?.offers?.[0]?.offer.providerName || 'Vowshift Lab'});
  const dir=join(ctx.directory,id);
  console.log('Batch',id,'· signed offers at',dir);
  const files=(await readdir(dir)).filter(f=>/^slot-[1-4]\.json$/.test(f)).sort();
  if(files.length!==4) throw new Error('Incomplete batch. Create a fresh four-slot batch.');
  if(!args.includes('--prepare-only')) {
    const missing=[], block=await ctx.rpc.getBlock('latest');
    for(const file of files) {
      const path=join(dir,file),record=JSON.parse(await readFile(path,'utf8'));
      if(record.market!==ctx.marketAddress || record.chainId!==String(ctx.chainId) || currentStudioUrl(record.offer.providerEndpoint)!==ctx.endpoint ||
          verifyTypedData(marketDomain(ctx.chainId,ctx.marketAddress,ctx.domainName),offerTypes,record.offer,record.signature)!==signer.address) {
        throw new Error('Seed file differs from this provider, endpoint or market.');
      }
      const already=await confirmedSlot(ctx,record,block);
      if(already!=null) {
        const saved=await ctx.market.getOffer(already);
        if(offerTermsHash(saved.toObject())!==offerTermsHash(record.offer)) throw new Error('Existing slot does not match signed seed.');
        if(!record.slotId) await saveRecord(path,{...record,slotId:String(already)});
      } else {
        if(block.timestamp>=Number(record.offer.slotStart) || block.timestamp>Number(record.offer.expiry)) throw new Error('Offer expired. Create a fresh batch.');
        missing.push({path,record});
      }
    }
    const total=missing.reduce((sum,x)=>sum+BigInt(x.record.offer.bondAmount),0n);
    const token=ctx.token.connect(signer),market=ctx.market.connect(signer);
    if(total>await token.balanceOf(signer.address)) throw new Error('Provider needs sufficient TCR test credits for the outstanding bonds.');
    if(total>await token.allowance(signer.address,ctx.escrow.target)) await (await token.approve(ctx.escrow.target,total)).wait();
    for(const {path,record} of missing) {
      const tx=await market.listSignedOffer(record.offer,record.signature);
      const receipt=await tx.wait();
      const listed=receipt.logs.filter(log=>log.address.toLowerCase()===ctx.marketAddress.toLowerCase())
        .map(log=>market.interface.parseLog(log)).find(e=>e?.name==='OfferListed');
      if(!listed || listed.args.termsHash!==offerTermsHash(record.offer)) throw new Error('Missing confirmed offer event.');
      await saveRecord(path,{...record,slotId:String(listed.args.slotId),tx:receipt.hash});
      console.log('Listed slot',String(listed.args.slotId),receipt.hash);
    }
  }
} finally {ctx.rpc.destroy();}
