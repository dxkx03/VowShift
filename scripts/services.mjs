import { join } from 'node:path';
import { createProvider, createProviderServer } from '../services/provider/index.mjs';
import { createHttpSampler, createVerifier, createVerifierServer } from '../services/verifier/index.mjs';
import { availableOffers, inventoryContext, readServiceSlot, verifierWallet } from './inventory.mjs';

const mode=process.argv[2];
if(process.argv.length!==3 || !['provider','verifier'].includes(mode)) throw new Error('Use services.mjs provider or services.mjs verifier.');
const ctx=await inventoryContext();
let server;
try {
  const common={chainId:ctx.chainId,domainName:ctx.domainName,marketAddress:ctx.marketAddress,providerAddress:ctx.providerAddress,readSlot:id=>readServiceSlot(ctx,id)};
  if(mode==='provider') {
    server=createProviderServer(createProvider(common),{getOffers:()=>availableOffers(ctx)});
  } else {
    server=createVerifierServer(createVerifier({...common,signer:await verifierWallet(ctx),
      sample:createHttpSampler(ctx.endpoint),artifactDir:join(ctx.directory,'measurements')}));
  }
  const host=process.env.SERVICE_HOST || '127.0.0.1';
  const port=Number(mode==='provider'?(process.env.PROVIDER_PORT || 4181):(process.env.VERIFIER_PORT || 4182));
  if(!Number.isInteger(port) || port<1 || port>65535) throw new Error('Use a port between 1 and 65535.');
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
  console.log(mode+' listening on '+host+':'+port+' for market '+ctx.marketAddress+' (chain '+ctx.chainId+').');
  await new Promise(resolve=>{
    const close=()=>{server.close(resolve);server.closeAllConnections();};
    process.once('SIGTERM',close);process.once('SIGINT',close);
  });
} finally {ctx.rpc.destroy();}
