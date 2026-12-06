import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { Wallet } from "ethers";
import { PrivateKey, Transaction, TransferTransaction, inspectHederaTransaction } from "@x402/hedera";
import { createMemoryStudioBucket } from "../apps/hosted/studio-session.mjs";
import { ensureStudioQuote, assertStudioQuote, verifyStudioQuoteOnMirror } from "../apps/hosted/studio-quote.mjs";

const payer="0.0.777", payee="0.0.11761653", facilitator="0.0.7162784";
const sec=1796562500;
const request={
  slotKey:"0x"+"ab".repeat(32),market:"0x"+"12".repeat(20),scene:"prism",seed:23,
  providerIdentity:{name:"provider.example.eth",address:"0x"+"aa".repeat(20),blockNumber:21},
};

function fixture() {
  const wallet=Wallet.createRandom(), env={BUCKET:createMemoryStudioBucket(),STUDIO_HEDERA_BUYER:payer,
    STUDIO_HEDERA_BUYER_KEY:Wallet.createRandom().privateKey,STUDIO_VERIFIER_KEY:wallet.privateKey};
  const state={submitted:[], next:0, time:sec*1000, head:(sec+60)+".000000000", entries:new Map()};
  const prepare=async()=>{
    const id=facilitator+"-"+Math.floor(state.time/1000)+"-"+String(++state.next).padStart(9,"0");
    return {transactionId:id,payload:{payload:{transaction:"private-authorization-fixture"}},requirements:{}};
  };
  function tx(transactionId) {
    return {transaction_id:transactionId,nonce:0,scheduled:false,result:"SUCCESS",name:"CRYPTOTRANSFER",
      memo_base64:btoa("Vowshift "+request.slotKey),consensus_timestamp:(sec+3)+".000000001",
      transfers:[{account:payer,amount:-1_000_000},{account:payee,amount:1_000_000},{account:facilitator,amount:-200}],
      charged_tx_fee:200};
  }
  const options={ now:()=>state.time,prepare,submit:async saved=>{state.submitted.push(saved.transactionId);},
    fetchImpl:async url=>{
      const path=new URL(url).pathname;
      if(path.endsWith("blocks")) return Response.json({blocks:[{timestamp:{to:state.head}}]});
      const row=state.entries.get(path.split("/").at(-1));
      return row ? Response.json({transactions:[row]}) : new Response(null,{status:404});
    }};
  const ensure=(params=request)=>ensureStudioQuote(env,params,options);
  return {state,options,ensure,tx,wallet,env};
}
const pending=p=>assert.rejects(p,e=>e.status===202);
test("native HAPI quote authorization is accepted by the official SDK and signs all node-specific transfers",async()=>{
  const buyer=Wallet.createRandom(), signer=Wallet.createRandom();
  let stored;
  const env={STUDIO_HEDERA_BUYER:payer,STUDIO_HEDERA_BUYER_KEY:buyer.privateKey,STUDIO_VERIFIER_KEY:signer.privateKey,
    BUCKET:{get:async()=>null,put:async(_,s)=>{stored=JSON.parse(s);return true;}}};
  const fetchImpl=async()=>Response.json({kinds:[{x402Version:2,scheme:"exact",network:"hedera:testnet",
    extra:{feePayer:facilitator,assetTransferMethods:["cryptoTransfer"]}}]});
  await pending(ensureStudioQuote(env,request,{fetchImpl}));
  const encoded=stored.payload.payload.transaction,tx=Transaction.fromBytes(Buffer.from(encoded,"base64"));
  assert.ok(tx instanceof TransferTransaction);
  assert.equal(stored.terms.protocol,"vowshift/paid-render-quote/1");
  assert.equal(tx.transactionMemo,"Vowshift "+request.slotKey);
  assert.deepEqual(tx.nodeAccountIds.map(n=>n.toString()),["0.0.3","0.0.4","0.0.5"]);
  assert.equal(PrivateKey.fromStringECDSA(buyer.privateKey).publicKey.verifyTransaction(tx),true);
  const info=inspectHederaTransaction(encoded);
  assert.equal(info.transactionIdAccountId,facilitator);
  assert.deepEqual(info.hbarTransfers,[{accountId:payer,amount:"-1000000"},{accountId:payee,amount:"1000000"}]);
});
test("an existing quote authorization completes with its original memo and the filmed receipt still verifies",async()=>{
  const filmed=JSON.parse(await readFile(new URL("../demo/Reservation-receipt.json",import.meta.url),"utf8"));
  assert.equal(assertStudioQuote(filmed.chain.quote),filmed.chain.quote.commitment);
  const {state,options,ensure,tx,env}=fixture();
  await pending(ensure());
  const key="capacity-rights/studio-quotes/v1/"+request.market+"/"+request.slotKey+".json";
  const prepared=await (await env.BUCKET.get(key)).json();
  prepared.terms.protocol="capacity-rights/paid-render-quote/1";
  await env.BUCKET.put(key,JSON.stringify(prepared));
  const payment=tx(prepared.transactionId);
  payment.memo_base64=btoa("Capacity Rights "+request.slotKey);
  state.entries.set(prepared.transactionId,payment);
  const receipt=await ensure();
  assert.equal(receipt.quote.protocol,prepared.terms.protocol);
  assert.equal(await verifyStudioQuoteOnMirror(receipt,{fetchImpl:options.fetchImpl}),true);
  assert.equal(state.next,1);
  assert.deepEqual(state.submitted,[]);
});
test("a paid render quote recovers a lost settlement response and commits to the same slot and PNG terms",async()=>{
  const {state,ensure,tx,options,wallet}=fixture();
  await Promise.all([pending(ensure()),pending(ensure())]);
  await Promise.all([pending(ensure()),pending(ensure())]);
  assert.equal(state.submitted.length,1);
  const id=state.submitted[0]; state.entries.set(id,tx(id));
  const receipt=await ensure();
  assert.equal(receipt.transactionId,id);
  assert.equal(receipt.amountTinybar,"1000000");
  assert.ok(!JSON.stringify(receipt).includes("private-authorization"));
  assert.equal(assertStudioQuote(receipt,{market:request.market,slotKey:request.slotKey,expectedSigner:wallet.address}),receipt.commitment);
  assert.equal(await verifyStudioQuoteOnMirror(receipt,{fetchImpl:options.fetchImpl,expectedSigner:wallet.address}),true);
  assert.throws(()=>assertStudioQuote({...receipt,quote:{...receipt.quote,seed:2}}),/signature/);
  assert.throws(()=>assertStudioQuote(receipt,{slotKey:"0x"+"cd".repeat(32)}),/different|differ/);
  assert.deepEqual(await ensure(),receipt);
  assert.equal(state.submitted.length,1);
});
test("mirror reconciliation rejects the wrong slot memo or beneficiary amount",async()=>{
  const {state,ensure,tx}=fixture();
  await pending(ensure());await pending(ensure());
  const id=state.submitted[0],wrong=tx(id);
  wrong.memo_base64=btoa("other slot"); state.entries.set(id,wrong);
  await assert.rejects(ensure(),/identify this slot/);
  const skim=tx(id);skim.transfers[1].amount--;state.entries.set(id,skim);
  await assert.rejects(ensure(),/do not match/);
  await assert.rejects(ensure({...request,scene:"dune"}),/different quote terms/);
});
test("a quote binds the reserved view and neutral views preserve the original format",async()=>{
  const view = { yaw:270, pitch:45 };
  for (const selection of [undefined, view]) {
    const {state,ensure,tx}=fixture();
    const terms={ ...request, view:selection };
    await pending(ensure(terms));
    await pending(ensure({ ...terms,view:selection ? { pitch:45,yaw:270 } : { yaw:0,pitch:0 } }));
    const id=state.submitted[0];
    state.entries.set(id,tx(id));
    const paid=await ensure(terms);
    assert.deepEqual(paid.quote.view,selection);
    assert.equal(Object.hasOwn(paid.quote,"view"), Boolean(selection));
    assert.equal(assertStudioQuote(paid),paid.commitment);
    const other=selection ? undefined : view;
    await assert.rejects(ensure({ ...terms,view:other }),/different quote terms/);
    const modified={...paid.quote,view:other};
    if (!other) delete modified.view;
    assert.throws(()=>assertStudioQuote({...paid,quote:modified}),/signature/);
  }
});
test("retry issues a replacement only after the mirror advances beyond the expired authorization",async()=>{
  const {state,ensure}=fixture();
  await pending(ensure());await pending(ensure());state.time+=200_000;
  await pending(ensure());assert.equal(state.next,1);
  state.head=(sec+190)+".000000000";
  await pending(ensure());assert.equal(state.next,2);
  await pending(ensure());assert.equal(state.submitted.length,2);
  assert.notEqual(state.submitted[0],state.submitted[1]);
});
