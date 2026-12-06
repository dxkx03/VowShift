import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Contract, JsonRpcProvider, Wallet, getAddress, verifyTypedData } from 'ethers';
import { currentStudioUrl, projectSetting } from '../packages/shared/config.mjs';
import { compileContracts } from '../contracts/compile.mjs';
import { dealId, marketDomain, offerTermsHash, offerTypes } from '../packages/shared/protocol.mjs';
import { benchmarkSpecHash } from '../services/provider/benchmark.mjs';
import { listRuns, readRun, stateRoot, json } from './evidence.mjs';

const amount = value => BigInt(value);
export const batchIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export async function inventoryContext(env=process.env) {
  if (!env.SEPOLIA_RPC_URL) throw new Error('SEPOLIA_RPC_URL is required.');
  const rpc = new JsonRpcProvider(env.SEPOLIA_RPC_URL, undefined, { cacheTimeout: -1 });
  try {
    const chainId = (await rpc.getNetwork()).chainId;
    if (![11155111n,84532n].includes(chainId)) throw new Error('A Sepolia or Base Sepolia RPC is required.');
    let previous;
    const runId = projectSetting('RUN_ID', env);
    if (runId) {
      previous = readRun(runId);
      if (!previous?.contracts || BigInt(previous.chainId)!==chainId) throw new Error('VOWSHIFT_RUN_ID does not match this deployed network.');
    } else if (!env.MARKET_ADDRESS) {
      previous = listRuns().map(r=>readRun(r.id)).find(r=>r?.contracts?.market && String(r.chainId)===String(chainId));
    }
    const marketAddress=getAddress(env.MARKET_ADDRESS || previous?.contracts?.market || '');
    if (previous && marketAddress!==getAddress(previous.contracts.market)) throw new Error('Run and configured market differ.');
    const providerAddress=getAddress(env.PROVIDER_ADDRESS || previous?.actors?.provider || '');
    const verifierAddress=getAddress(env.VERIFIER_ADDRESS || previous?.actors?.verifier || '');
    const url=new URL(env.PROVIDER_PUBLIC_URL || '');
    if(url.protocol!=='https:' || url.username || url.password || url.hash || url.search) throw new Error('Use an HTTPS PROVIDER_PUBLIC_URL with no credentials, query or fragment.');
    const endpoint=currentStudioUrl(url.href).replace(/\/$/,'');
    const {ReservationMarket,BondEscrow,TestPaymentToken}=compileContracts();
    const market=new Contract(marketAddress,ReservationMarket.abi,rpc);
    const escrow=new Contract(await market.escrow(),BondEscrow.abi,rpc);
    const token=new Contract(await market.token(),TestPaymentToken.abi,rpc);
    if(await token.symbol()!=='TCR' || await token.decimals()!==6n || getAddress(await escrow.market())!==marketAddress) throw new Error('Expected a Vowshift market backed by its test credit escrow.');
    const domainName = (await market.eip712Domain()).name;
    const directory=join(stateRoot,'inventory',String(chainId),marketAddress);
    return {rpc,chainId,market,marketAddress,domainName,providerAddress,verifierAddress,endpoint,escrow,token,directory,previous};
  } catch(error) { rpc.destroy(); throw error; }
}

export async function verifierWallet(ctx,env=process.env) {
  let key=env.VERIFIER_PRIVATE_KEY;
  if(!key) {
    const file=join(stateRoot,'keys',ctx.chainId+'-'+ctx.providerAddress+'.json');
    const keys=JSON.parse(await readFile(file,'utf8'));
    key=keys[2];
  }
  const wallet=new Wallet(key);
  if(wallet.address!==ctx.verifierAddress) throw new Error('Verifier key differs from the configured verifier address.');
  return wallet;
}

export async function saveRecord(path,record) {
  const temp=path+'.'+randomUUID()+'.tmp';
  await writeFile(temp,json(record),{flag:'wx',mode:0o600});
  await rename(temp,path);
}

export async function recordFiles(directory) {
  let batches;
  try {batches=await readdir(directory,{withFileTypes:true});}
  catch(error) {if(error.code==='ENOENT') return [];throw error;}
  const lists=await Promise.all(batches.filter(b=>b.isDirectory() && batchIdPattern.test(b.name)).map(async b=>{
    const path=join(directory,b.name);
    return (await readdir(path)).filter(f=>/^slot-[1-4]\.json$/.test(f)).sort().map(f=>join(path,f));
  }));
  return lists.flat();
}

export async function confirmedSlot(ctx,record,block) {
  if(record.slotId) return BigInt(record.slotId);
  if(!(await ctx.market.nonceUsed(record.offer.provider,record.offer.offerNonce,{blockTag:block.number}))) return null;
  const hash=offerTermsHash(record.offer), filter=ctx.market.filters.OfferListed(null,record.offer.provider);
  // A signed intent is durable before broadcast. Recover a receipt after a restart
  // or discover a slot funded externally through the official governed account.
  for(let n=Number(record.fromBlock);n<=block.number;n+=1500) {
    const logs=await ctx.market.queryFilter(filter,n,Math.min(n+1499,block.number));
    const listed=logs.find(l=>l.args?.termsHash===hash);
    if(listed) return listed.args.slotId;
  }
  return null;
}

function supported(ctx,o) {
  return getAddress(o.provider)===ctx.providerAddress && getAddress(o.verifier)===ctx.verifierAddress &&
    currentStudioUrl(o.providerEndpoint)===ctx.endpoint && o.benchmarkSpecHash===benchmarkSpecHash && getAddress(o.paymentToken)===getAddress(ctx.token.target);
}

export async function availableOffers(ctx) {
  const block=await ctx.rpc.getBlock('latest'), at={blockTag:block.number};
  const files=await recordFiles(ctx.directory);
  const records=[...(ctx.previous?.offers || [])];
  for(const file of files) records.push(JSON.parse(await readFile(file,'utf8')));
  const result=[], seen=new Set(), domain=marketDomain(ctx.chainId,ctx.marketAddress,ctx.domainName);
  for(const record of records) {
    const o=record.offer;
    if(!supported(ctx,o) || amount(o.slotStart)<=block.timestamp || amount(o.expiry)<block.timestamp || !o.resaleAllowed) continue;
    if(verifyTypedData(domain,offerTypes,o,record.signature)!==ctx.providerAddress) continue;
    const slotId=await confirmedSlot(ctx,record,block);
    if(slotId==null || seen.has(String(slotId)) || await ctx.market.state(slotId,at)!==1n) continue;
    const [terms,bond]=await Promise.all([ctx.market.getOffer(slotId,at),ctx.escrow.bonds(slotId,at)]);
    const termsHash=offerTermsHash(o);
    if(termsHash!==offerTermsHash(terms.toObject()) || bond.closed || bond.amount!==amount(o.bondAmount)) continue;
    seen.add(String(slotId));
    result.push({offer:o,signature:record.signature,slotId:String(slotId),termsHash,
      dealId:dealId(ctx.chainId,ctx.marketAddress,slotId,termsHash),expectedDeliveryBps:9000,provenance:'Demo assumption of 90% delivery'});
  }
  return result.sort((a,b)=>Number(a.offer.slotStart)-Number(b.offer.slotStart)).slice(0,64);
}

export async function readServiceSlot(ctx,id) {
  const block=await ctx.rpc.getBlock('latest'), at={blockTag:block.number};
  if(await ctx.market.state(id,at)!==2n) return null;
  const [offer,owner,ownershipVersion]=await Promise.all([ctx.market.getOffer(id,at),ctx.market.ownerOf(id,at),ctx.market.ownershipVersion(id,at)]);
  return supported(ctx,offer)?{...offer.toObject(),owner,ownershipVersion}:null;
}

export async function newBatch(ctx,signer,{duration=120,leadSeconds=480,providerName='Vowshift Lab'}={}) {
  const id=randomUUID(),dir=join(ctx.directory,id);
  if(signer.address!==ctx.providerAddress) throw new Error('Signer differs from the provider address.');
  const block=await ctx.rpc.getBlock('latest');
  const start=Math.max(block.timestamp,Math.floor(Date.now()/1000))+leadSeconds;
  const firstNonce=BigInt('0x'+id.replaceAll('-',''))*4n;
  await mkdir(dir,{recursive:true,mode:0o700});
  for(let i=0;i<4;i++){
    const slotStart=start+(i<2?0:(i-1)*duration);
    const offer={provider:ctx.providerAddress,providerName,machineClass:'Controlled CPU worker',region:'local-lab',providerEndpoint:ctx.endpoint,
      benchmarkSpecHash,slotStart,slotEnd:slotStart+duration,price:BigInt([12,14,12,13][i])*1_000_000n,bondAmount:8_000_000n,
      availabilityThreshold:9900,throughputThreshold:9,paymentToken:ctx.token.target,resaleAllowed:true,verifier:ctx.verifierAddress,
      expiry:slotStart-1,offerNonce:firstNonce+BigInt(i),reportDeadline:slotStart+duration+300};
    const signature=await signer.signTypedData(marketDomain(ctx.chainId,ctx.marketAddress,ctx.domainName),offerTypes,offer);
    await saveRecord(join(dir,'slot-'+(i+1)+'.json'),{market:ctx.marketAddress,chainId:String(ctx.chainId),fromBlock:block.number,offer,signature});
  }
  return id;
}
