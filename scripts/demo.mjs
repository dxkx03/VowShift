import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Contract, ContractFactory, formatUnits, id, parseUnits, verifyTypedData } from 'ethers';
import { compileContracts } from '../contracts/compile.mjs';
import { marketDomain, offerTermsHash, offerTypes, reportTypes } from '../packages/shared/protocol.mjs';
import { createProvider, createProviderServer } from '../services/provider/index.mjs';
import { benchmarkSpecHash, createHttpSampler, createVerifier } from '../services/verifier/index.mjs';
import { evaluateOffers, chooseOffer, authorizeResale } from '../services/agent/evaluate.mjs';
import { connectChain, provisionTestGas, readSlot } from './chain.mjs';
import { ensClient, resolveAgent, discoverOffers } from '../services/agent/discovery.mjs';
import { connectGovernedLocal, publicNetwork } from '../services/governance/network.mjs';
import { runProof } from '../services/governance/proof.mjs';
import { currentStudioUrl, projectSetting } from '../packages/shared/config.mjs';
import { createRun, json, stateRoot } from './evidence.mjs';
import { hostedClient } from './hosted-client.mjs';

const units = v => parseUnits(String(v), 6);
const display = v => formatUnits(v, 6);
const waitUntil = ms => sleep(Math.max(0, ms - Date.now()));
async function listen(server, port = 0) {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return 'http://127.0.0.1:' + server.address().port;
}
async function post(origin, path, body) {
  const response = await fetch(origin.replace(/\/$/, '') + path, { method:'POST', redirect:'error', signal:AbortSignal.timeout(15000), headers:{'content-type':'application/json'}, body:json(body) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || 'Service request failed'), {status: response.status});
  return result;
}
async function activate(origin, slotId, signer) {
  const wallet = signer.address;
  const challenge = await post(origin, '/access/challenge', {slotId,wallet});
  const signature = await signer.signMessage(challenge.message);
  return post(origin, '/access/activate', {slotId,wallet,challengeId:challenge.challengeId,signature});
}
// The hosted service can read a different RPC tip immediately after a mined transfer.
async function afterHolderConfirmation(action, hosted) {
  const deadline = Date.now() + (hosted ? 30000 : 0);
  for (;;) {
    try { return await action(); }
    catch (error) {
      if (![403,404,409,429,503].includes(error.status) || Date.now() >= deadline) throw error;
      await sleep(1000);
    }
  }
}
function decoded(receipt, contracts) {
  return receipt.logs.flatMap(log => {
    const contract = contracts.find(c => c.target.toLowerCase() === log.address.toLowerCase());
    if (!contract) return [];
    const event = contract.interface.parseLog(log);
    return event ? [{ name:event.name,address:log.address,args:event.args.toObject() }] : [];
  });
}

function receiptEvidence(receipt) {
  return {
    hash:receipt.transactionHash, blockHash:receipt.blockHash, blockNumber:receipt.blockNumber,
    status:receipt.status==='success'?1:0, from:receipt.from, to:receipt.to, index:receipt.transactionIndex,
    gasUsed:receipt.gasUsed, gasPrice:receipt.effectiveGasPrice, cumulativeGasUsed:receipt.cumulativeGasUsed,
    logsBloom:receipt.logsBloom, contractAddress:receipt.contractAddress,
    logs:receipt.logs.map(({address,blockHash,blockNumber,data,logIndex,topics,transactionHash,transactionIndex})=>
      ({address,blockHash,blockNumber,data,index:logIndex,topics,transactionHash,transactionIndex})),
  };
}

export async function runDemo({ publicTestnet = false, governed = false, hosted = false, hourSlots = false, onStart = () => {} } = {}) {
  if (publicTestnet && (!process.env.SEPOLIA_RPC_URL || !process.env.TESTNET_DEPLOYER_KEY)) {
    throw new Error('Set SEPOLIA_RPC_URL and TESTNET_DEPLOYER_KEY in .env to run the Sepolia deployment.');
  }
  if (hosted && !publicTestnet) throw new Error('--hosted requires --testnet.');
  if (hosted && (!process.env.ENS_PROVIDER_NAME || !process.env.ENS_VERIFIER_NAME)) {
    throw new Error('Set ENS_PROVIDER_NAME and ENS_VERIFIER_NAME to the registered Sepolia names.');
  }
  const modelBackend = projectSetting('MODEL');
  const hostedSite = hosted ? hostedClient({siteUrl:projectSetting('SITE_URL'),token:process.env.VOWSHIFT_INGEST_TOKEN || process.env.INGEST_TOKEN}) : null;
  const run = createRun(publicTestnet ? 'Sepolia testnet' : governed ? 'Local Anvil' : 'Local EVM');
  onStart(run.id);
  const { data, event, save } = run;
  const servers = [];
  let chain;
  try {
    const artifacts = await compileContracts();
    chain = governed && !publicTestnet ? await connectGovernedLocal(run.dir) : await connectChain(publicTestnet, run.dir);
    const { rpc, signers:[provider, buyerA, buyerB, verifierKey] } = chain;
    const chainId = (await rpc.getNetwork()).chainId;
    data.chainId = String(chainId);
    if (publicTestnet) data.network = chainId === 84532n ? 'Base Sepolia' : 'Ethereum Sepolia';
    data.explorer = {11155111:'https://sepolia.etherscan.io',84532:'https://sepolia.basescan.org'}[chainId] || null;
    data.actors = {provider:provider.address,buyerA:buyerA.address,buyerB:buyerB.address,verifier:verifierKey.address};
    save();
    const ensNames = publicTestnet && (process.env.ENS_PROVIDER_NAME || process.env.ENS_VERIFIER_NAME)
      ? { providerName:process.env.ENS_PROVIDER_NAME,verifierName:process.env.ENS_VERIFIER_NAME } : null;
    let resolver;
    if (ensNames) {
      if (!ensNames.providerName || !ensNames.verifierName) throw new Error('Set both provider and verifier ENS names.');
      resolver = ensClient(process.env.ENS_SEPOLIA_RPC_URL);
      const [providerIdentity,verifierIdentity] = await Promise.all([
        resolveAgent(resolver,ensNames.providerName,'provider'),resolveAgent(resolver,ensNames.verifierName,'verifier')]);
      assert.equal(providerIdentity.address,provider.address,'ENS provider key mismatch');
      assert.equal(verifierIdentity.address,verifierKey.address,'ENS verifier key mismatch');
      data.identities = {provider:providerIdentity,verifier:verifierIdentity};
      if (hostedSite) await hostedSite.prepare(data.identities);
      save();
    }
    if (publicTestnet) {
      const gasWallets = [buyerA,buyerB];
      if (governed) {
        chain.governanceNetwork = await publicNetwork();
        gasWallets.push({address:chain.governanceNetwork.broadcasterWallet.account.address});
      }
      await provisionTestGas(rpc,provider,gasWallets);
    }
    const deploy = async (name, args = []) => {
      const factory = new ContractFactory(artifacts[name].abi, artifacts[name].bytecode, provider);
      const instance = await factory.deploy(...args);
      await instance.waitForDeployment();
      const receipt = await instance.deploymentTransaction().wait();
      event(name + ' deployed', instance.target, {kind:'setup',tx:receipt.hash,receipt:receipt.toJSON()});
      return instance;
    };
    const token = await deploy('TestPaymentToken');
    const market = await deploy('ReservationMarket', [token.target]);
    const escrow = new Contract(await market.escrow(),artifacts.BondEscrow.abi,provider);
    const contracts = [token, market, escrow];
    const transact = async (promise, title, detail, kind = 'transaction') => {
      const receipt = await (await promise).wait();
      const logs = decoded(receipt, contracts);
      event(title, detail, {kind,tx:receipt.hash,receipt:receipt.toJSON(),logs});
      return logs;
    };
    data.contracts = {token:token.target,market:market.target,escrow:escrow.target};
    const common = { chainId,marketAddress:market.target,providerAddress:provider.address,readSlot:slotId => readSlot(market,slotId) };
    let providerOrigin;
    if (hostedSite) {
      await hostedSite.configure(chainId,market.target,data.identities);
      event('Hosted agents discovered','Verified the ENS provider benchmark and the hosted verifier identity.',{kind:'discovery'});
    } else {
      const providerServer = createProviderServer(createProvider(common), {getOffers:async () => data.offers});
      servers.push(providerServer);
      providerOrigin = await listen(providerServer, publicTestnet ? Number(process.env.PROVIDER_PORT || 0) : 0);
    }
    const resolvedEndpoint = data.identities?.provider.records.endpoint ||
      (publicTestnet && process.env.PROVIDER_PUBLIC_URL ? process.env.PROVIDER_PUBLIC_URL.replace(/\/$/,'') : providerOrigin);
    const signedEndpoint = currentStudioUrl(resolvedEndpoint);
    const verifier = createVerifier({...common,signer:verifierKey,sample:createHttpSampler(signedEndpoint),artifactDir:join(run.dir,'measurements')});
    for (const wallet of [provider,buyerA,buyerB]) await transact(token.mint(wallet.address,units(100)), 'Test credits issued', wallet.address, 'setup');
    if (!governed) await transact(token.approve(escrow.target, units(32)), 'Bond allowance set','Four bonds of 8 test credits', 'setup');
    await transact(token.connect(buyerA).approve(market.target, units(16)), 'Buyer A budget set','16 test credits', 'setup');
    await transact(token.connect(buyerB).approve(market.target, units(11)), 'Buyer B budget set','11 test credits', 'setup');
    const domain = marketDomain(chainId,market.target);
    const now = Math.max(Math.floor(Date.now()/1000), (await rpc.getBlock('latest')).timestamp);
    const start = now + (publicTestnet ? (governed ? 720 : 360) : (governed || modelBackend === 'apple' || process.env.OLLAMA_MODEL ? 45 : 15));
    const duration = hourSlots ? 3600 : publicTestnet ? 120 : 6;
    const fixture = { provider:provider.address,providerName:data.identities?.provider.name || 'Vowshift Lab',machineClass:'Controlled CPU worker',region:'local-lab',
      providerEndpoint:signedEndpoint,benchmarkSpecHash,bondAmount:units(8),availabilityThreshold:9900,throughputThreshold:9,
      paymentToken:token.target,resaleAllowed:true,verifier:verifierKey.address };
    const signed = [];
    for (let i = 0; i < 4; i++) {
      // The final two hosted offers remain bookable for the next day's judges.
      // A changed ENS endpoint discovers its own independently funded signed slot.
      const slotStart = hosted && i >= 2 ? start + 86400 : start + (i < 2 ? 0 : (i-1)*duration);
      let endpoint = signedEndpoint;
      if (hosted && i === 3) {
        const alternate = new URL(signedEndpoint);
        alternate.pathname = alternate.pathname.replace(/\/$/,'') === '/provider' ? '/provider-v2' : '/provider';
        endpoint = alternate.href;
      }
      const offer = {...fixture,providerEndpoint:endpoint,slotStart,slotEnd:slotStart+duration,price:units([12,14,12,13][i]),
        expiry:slotStart-1,offerNonce:i+1,reportDeadline:slotStart+duration+300};
      const signature = await provider.signTypedData(domain,offerTypes,offer);
      signed.push({market:market.target,offer,signature});
    }
    const recordListing = (offer, signature, listing) => {
      assert.equal(listing.termsHash,offerTermsHash(offer));
      data.offers.push({offer,signature,slotId:String(listing.slotId),dealId:listing.dealId,termsHash:listing.termsHash,
        expectedDeliveryBps:9000,provenance:'Demo assumption of 90% delivery'});
      save();
    };
    if (governed) {
      const terms = new Map(signed.map(item=>[offerTermsHash(item.offer),item]));
      data.governance = await runProof(chain.governanceNetwork,signed,(step,rawReceipt)=>{
        const receipt = receiptEvidence(rawReceipt), logs = decoded(receipt,contracts);
        const listing = logs.find(l=>l.name==='OfferListed');
        event(listing ? 'Signed slot listed' : step.label, listing ? 'Funded by the governed Account.' :
          (step.status==='reverted' ? 'The governed call reverted onchain.' : 'Confirmed on the governed Account.'),
          {kind:listing?'listing':'governance',tx:step.hash,receipt,logs});
        if (listing) {
          const item=terms.get(listing.args.termsHash);
          assert.ok(item,'Unexpected governed listing');
          recordListing(item.offer,item.signature,listing.args);
        }
      });
      save();
    } else {
      for (const {offer,signature} of signed) {
        const logs = await transact(market.listSignedOffer(offer,signature),'Signed slot listed','Full bond locked for one reservation','listing');
        recordListing(offer,signature,logs.find(log=>log.name==='OfferListed').args);
      }
    }
    if (hostedSite) await hostedSite.publishOffers(data.offers);
    const constraints = {machineClass:fixture.machineClass,region:fixture.region,earliestStart:start,latestEnd:start+duration,
      maxPrice:units(16),paymentToken:token.target};
    let catalog;
    if (resolver) {
      catalog = await discoverOffers({client:resolver,...ensNames});
      for (const role of ['provider','verifier']) {
        assert.equal(catalog.identities[role].address,data.identities[role].address,'Agent signer changed before booking');
        assert.equal(catalog.identities[role].records.endpoint,data.identities[role].records.endpoint,'Agent endpoint changed before booking');
      }
    } else {
      const offersResponse = await fetch(signedEndpoint.replace(/\/$/,'') + '/offers',{redirect:'error',signal:AbortSignal.timeout(15000)});
      if (!offersResponse.ok) throw new Error('Provider catalog unavailable');
      catalog = await offersResponse.json();
    }
    const context = {chainId,marketAddress:market.target,constraints,now:(await rpc.getBlock('latest')).timestamp};
    const decision = await chooseOffer(evaluateOffers({...context,candidates:catalog.candidates}),
      (modelBackend === 'apple' || process.env.OLLAMA_MODEL) ? {backend:modelBackend,model:process.env.OLLAMA_MODEL,baseUrl:process.env.OLLAMA_BASE_URL || 'http://localhost:11434',context,getNow:async()=>(await rpc.getBlock('latest')).timestamp} : {});
    assert.ok(decision.selected, 'No valid offer found for buyer A');
    const {slotId,offer} = decision.selected;
    const onchain = await market.getOffer(slotId);
    assert.equal(offerTermsHash(onchain.toObject()),decision.selected.termsHash);
    assert.equal(await market.state(slotId),1n);
    assert.equal((await escrow.bonds(slotId)).amount,BigInt(offer.bondAmount));
    data.selection = decision; data.dealId = decision.selected.dealId; data.slotId = slotId;
    event('Procurement decision','Selected slot ' + slotId + ' from ' + decision.ranked.length + ' matching signed offers.',{kind:'decision',hash:decision.selected.termsHash});
    const providerBeforeSale = await token.balanceOf(provider.address);
    await transact(market.connect(buyerA).buy(slotId),'Buyer A purchased','Primary price paid to the provider.');
    assert.equal((await token.balanceOf(provider.address))-providerBeforeSale,BigInt(offer.price));
    const credentialA = await afterHolderConfirmation(()=>activate(signedEndpoint,slotId,buyerA),hosted);
    event('Buyer A authenticated','Provider checked the onchain owner and the signed challenge.',{kind:'access'});
    const ask = units(10);
    await transact(market.connect(buyerA).postAsk(slotId,ask),'Resale ask posted','Buyer A offered the slot for 10 test credits.');
    const approvedPrice = authorizeResale({askingPrice:await market.asks(slotId),maxPrice:units(11),paymentToken:offer.paymentToken,expectedToken:token.target});
    const aBeforeResale = await token.balanceOf(buyerA.address);
    await transact(market.connect(buyerB).acceptAsk(slotId,buyerA.address,approvedPrice),'Reservation transferred','Buyer B paid buyer A atomically. The slot retained its bond.');
    assert.equal(await market.ownerOf(slotId),buyerB.address);
    assert.equal((await token.balanceOf(buyerA.address))-aBeforeResale,ask);
    if (hosted) {
      await afterHolderConfirmation(()=>post(signedEndpoint,'/access/challenge',{slotId,wallet:buyerB.address}),true);
    }
    await assert.rejects(post(signedEndpoint,'/workloads/run',{slotId,credential:credentialA.credential}),
      err => err.status === 403 && /no longer/.test(err.message));
    event('Buyer A access revoked','HTTP 403 on the previously valid credential after resale.',{kind:'access'});
    data.holder = buyerB.address;
    // Start the private verifier shortly before its window. Only individual signed
    // samples cross the network, including for a full one-hour reservation.
    await waitUntil(Number(offer.slotStart)*1000 - (publicTestnet ? 20_000 : 2_500));
    const measurement = verifier.measure({slotId});
    measurement.catch(() => {});
    const credentialB = await activate(signedEndpoint,slotId,buyerB);
    await waitUntil(Number(offer.slotStart)*1000+50);
    const workload = await post(signedEndpoint,'/workloads/run',{slotId,credential:credentialB.credential});
    event('Buyer B ran the workload','The controlled endpoint accepted B inside the slot window.',{kind:'access',hash:workload.resultHash});
    const measured = await measurement;
    assert.equal(id(measured.rawArtifact), measured.report.reportHash);
    assert.equal(verifyTypedData(domain,reportTypes,measured.report,measured.signature),verifierKey.address);
    data.measurement = measured;
    event('Verifier report signed','Raw samples committed to the signed report.',{kind:'measurement',hash:measured.reportHash});
    if (publicTestnet) {
      while ((await rpc.getBlock('latest')).timestamp < Number(offer.slotEnd)) await sleep(2500);
    } else {
      // Ganache mines on demand. Mine a block at the current wall clock after observation.
      await rpc.send('evm_mine', []);
    }
    const balances = async () => ({holder:await token.balanceOf(buyerB.address),funder:await token.balanceOf(data.governance?.account || provider.address),escrow:await token.balanceOf(escrow.target)});
    const before = await balances();
    const settlement = await transact(escrow.settle(measured.report,measured.signature),'Bond settled','Escrow distributed the funded bond.');
    const settled = settlement.find(l => l.name === 'Settled').args;
    const after = await balances();
    assert.equal(settled.beneficiary,buyerB.address);
    assert.equal(after.holder-before.holder,settled.payout);
    assert.equal(after.funder-before.funder,settled.refund);
    assert.equal(before.escrow-after.escrow,BigInt(offer.bondAmount));
    assert.equal(settled.payout+settled.refund,BigInt(offer.bondAmount));
    assert.ok(settled.payout>0n,'Expected the measured controlled shortfall to pay buyer B');
    data.settlement = {...settled,before,after,payoutDisplay:display(settled.payout),refundDisplay:display(settled.refund)};
    data.status = 'settled'; save();
    if (hostedSite) {
      await hostedSite.publishReport(slotId,measured);
      event('Verifier evidence published','The ENS-resolved verifier serves the signed report and measured artifact.',{kind:'measurement',hash:measured.reportHash});
    }
    return data;
  } catch (error) {
    if (!data.settlement) data.status = 'failed';
    data.error = String(error.shortMessage || error.message).replace(/https?:\/\/[^\s]+/g,'[endpoint]').slice(0,350);
    save();
    throw error;
  } finally {
    for (const server of servers) if (server.listening) { server.closeAllConnections(); await new Promise(done => server.close(done)); }
    if (chain) await chain.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = await runDemo({ publicTestnet:process.argv.includes('--testnet'),governed:process.argv.includes('--governed'),hosted:process.argv.includes('--hosted'),hourSlots:process.argv.includes('--hour-slots'),
      onStart: id => console.log('Recording run ' + id) });
    console.log(result.network + ' · slot ' + result.slotId + ' · buyer B received ' + result.settlement.payoutDisplay +
      ' test credits · refund ' + result.settlement.refundDisplay + '\nEvidence: ' + join(stateRoot, 'runs', result.id, 'run.json'));
  } catch (error) { console.error(error.shortMessage || error.message); process.exitCode = 1; }
}
