import { concat, getAddress, getBytes, isHexString, keccak256, SigningKey, toUtf8Bytes, verifyMessage, Wallet } from "ethers";
import { ServiceError } from "../../services/provider/errors.mjs";
import { normalizeStudioView, sameStudioView } from "./studio-view.mjs";
import { publicStudioOrigin } from "../../packages/shared/config.mjs";

const network = "hedera:testnet";
const facilitator = "https://api.testnet.blocky402.com";
const feeAccount = "0.0.7162784";
const mirror = "https://testnet.mirrornode.hedera.com/api/v1";
const payee = "0.0.11761653";
const amountTinybar = "1000000";
const quoteProtocol = "vowshift/paid-render-quote/1";
const originalQuoteProtocol = "capacity-rights/paid-render-quote/1";
const memoFor = terms => (terms.protocol === originalQuoteProtocol ? "Capacity Rights " : "Vowshift ") + terms.slotKey;
const isId = value => /^0\.0\.[1-9]\d*$/.test(value);
const isTransaction = value => /^0\.0\.7162784-\d{10,}-\d{9}$/.test(value);
const timePattern = /^\d{10,}\.\d{9}$/;
const liveFetch = (url, opts) => globalThis.fetch(url, opts);
const demand = (ok, message, status = 503) => { if (!ok) throw new ServiceError(status, message); };
async function step(stage, fn) {
  try { return await fn(); }
  catch (error) {
    if (error instanceof ServiceError) throw error;
    // Only a closed set of diagnostic labels may leave the Worker. SDK errors
    // can include authorized envelopes and the endpoint must never echo them.
    const raw = String(error?.message || "");
    const kind = ["Buffer", "window", "process", "navigator", "global", "require"].find(
      name => raw.includes(name + " is not defined"),
    );
    const category = kind ? "missing "+kind : /maximum call stack|stack overflow|max depth/i.test(raw) ? "call stack limit" :
      /out of bounds|outside the bounds|offset is outside/i.test(raw) ? "out of bounds" :
      /array length|allocation|array buffer length/i.test(raw) ? "invalid size" :
      /timed? ?out|timeout|abort/i.test(raw) ? "timeout" :
      /fetch|network|connection/i.test(raw) ? "network" : /json|unexpected token/i.test(raw) ? "invalid JSON" :
      /string code generation|eval|wasm/i.test(raw) ? "unsupported code generation" :
      ["TypeError","ReferenceError","SyntaxError","RangeError"].includes(error?.name) ? error.name : "runtime error";
    throw new ServiceError(503, "Hedera quote " + stage + " failed (" + category + "). Retry this reservation.");
  }
}
const pending = () => {
  const error = new ServiceError(202, "Waiting for this slot’s Hedera quote payment to reach consensus.");
  error.stage = "hedera-quote";
  error.retryAfter = 4;
  return error;
};

function canonicalTerms(request, payer, protocol = quoteProtocol) {
  const { slotKey, scene, seed, providerIdentity, market } = request;
  const view = normalizeStudioView(request.view, 409);
  demand(isHexString(slotKey,32) && ["orbit","prism","dune"].includes(scene) &&
    Number.isInteger(seed) && seed >= 0 && seed <= 65535 && isId(payer) && payer !== payee &&
    typeof providerIdentity?.name === "string" && Number.isSafeInteger(providerIdentity.blockNumber) &&
    providerIdentity.blockNumber > 0, "Invalid render quote parameters.", 409);
  demand(protocol === quoteProtocol || protocol === originalQuoteProtocol, "Unknown render quote protocol.",409);
  return {
    protocol, chainId:11155111, market:getAddress(market),
    slotKey:slotKey.toLowerCase(), scene, seed, providerName:providerIdentity.name,
    provider:getAddress(providerIdentity.address), resolutionBlock:providerIdentity.blockNumber,
    priceRscUnits:"12000000", resaleRscUnits:"10000000", bondRscUnits:"8000000",
    frameCount:4, deadlineMs:4000, network, payer, payee, amountTinybar,
    ...(view && { view }),
  };
}

function sameTerms(expected, actual) {
  return actual && Object.keys(expected).length === Object.keys(actual).length &&
    Object.entries(expected).every(([k,v])=>k === "view" ? sameStudioView(v,actual.view) : actual[k] === v);
}

function signedCommitment(terms, transactionId, consensusTimestamp) {
  return keccak256(toUtf8Bytes(JSON.stringify([terms,transactionId,consensusTimestamp])));
}

/** Verify the immutable economic terms and signature independently, without a private key. */
export function assertStudioQuote(receipt, { expectedSigner, slotKey, market } = {}) {
  demand(receipt?.state === "confirmed" && receipt.quote && isTransaction(receipt.transactionId) &&
    timePattern.test(receipt.consensusTimestamp) && receipt.network === network &&
    receipt.amountTinybar === amountTinybar && receipt.payee === payee,
    "Invalid Hedera render quote receipt.",409);
  const q = receipt.quote;
  const terms = canonicalTerms({slotKey:q.slotKey,scene:q.scene,seed:q.seed,view:q.view,market:q.market,
    providerIdentity:{name:q.providerName,address:q.provider,blockNumber:q.resolutionBlock}}, receipt.payer, q.protocol);
  demand(sameTerms(terms,q) &&
    receipt.slotKey === terms.slotKey && (!slotKey || terms.slotKey === slotKey.toLowerCase()) &&
    (!market || terms.market === getAddress(market)), "Signed quote terms differ from this slot.",409);
  const commitment = signedCommitment(terms, receipt.transactionId, receipt.consensusTimestamp);
  const signer = verifyMessage(getBytes(commitment), receipt.signature);
  demand(commitment === receipt.commitment && signer === getAddress(receipt.signer) &&
    (!expectedSigner || signer === getAddress(expectedSigner)), "Invalid studio quote signature.",409);
  return commitment;
}

// This function deliberately fetches only from the fixed public testnet Mirror Node.
async function findPayment(txId, terms, fetcher) {
  demand(isTransaction(txId), "Invalid quote transaction identifier.",409);
  const response = await fetcher(mirror+"/transactions/"+txId, {
    redirect:"manual", signal:AbortSignal.timeout(6500), headers:{accept:"application/json"},
  });
  if (response.status === 404) return null;
  demand(response.ok, "Hedera Mirror Node is unavailable. Retry this reservation.");
  const { transactions } = await response.json();
  demand(Array.isArray(transactions), "Invalid Hedera mirror response.");
  const parents = transactions.filter(t=>t.transaction_id===txId && t.nonce===0 && !t.scheduled &&
    t.result !== "DUPLICATE_TRANSACTION");
  if (!parents.length) return null;
  demand(parents.length === 1, "The Hedera transaction has ambiguous consensus records.");
  const tx = parents[0];
  if (tx.result !== "SUCCESS") return {failed:true,result:tx.result};
  demand(tx.name === "CRYPTOTRANSFER" && tx.memo_base64 === btoa(memoFor(terms)) &&
    timePattern.test(tx.consensus_timestamp) && Array.isArray(tx.transfers) &&
    tx.transfers.every(t=>Number.isSafeInteger(t.amount)), "The Hedera transfer does not identify this slot.",409);
  const delta = id => tx.transfers.filter(t=>t.account===id).reduce((a,b)=>a+BigInt(b.amount),0n);
  demand(delta(terms.payer) === -BigInt(amountTinybar) && delta(payee) === BigInt(amountTinybar) &&
    Number.isSafeInteger(tx.charged_tx_fee) && tx.charged_tx_fee > 0 &&
    delta(feeAccount) === -BigInt(tx.charged_tx_fee), "The quote payment amounts do not match the render offer.",409);
  return {consensusTimestamp:tx.consensus_timestamp};
}

export async function verifyStudioQuoteOnMirror(receipt, options = {}) {
  assertStudioQuote(receipt,options);
  const found = await findPayment(receipt.transactionId,receipt.quote,options.fetchImpl ?? liveFetch);
  demand(found?.consensusTimestamp === receipt.consensusTimestamp,"Hedera consensus has not verified this quote.",409);
  return true;
}

async function preparePayment(env, terms, fetcher) {
  const [{ExactHederaScheme:Seller},{ExactHederaScheme:Buyer}] = await step("SDK initialization",()=>Promise.all([
    import("@x402/hedera/exact/server"),import("@x402/hedera/exact/client"),
  ]));
  const supported = await step("facilitator discovery",()=>fetcher(facilitator+"/supported",{redirect:"manual",signal:AbortSignal.timeout(5500)}));
  demand(supported.ok,"The Blocky402 testnet facilitator is unavailable.");
  const kind = (await step("facilitator metadata",()=>supported.json())).kinds?.find(k=>k.x402Version===2 && k.scheme==="exact" &&
    k.network===network && k.extra?.feePayer===feeAccount);
  demand(kind,"The facilitator has not offered the expected testnet HBAR payment rail.");
  const seller = new Seller();
  const price = await step("price calculation",()=>seller.parsePrice({asset:"0.0.0",amount:amountTinybar},network));
  const requirements = await step("x402 terms",()=>seller.enhancePaymentRequirements({scheme:"exact",network,...price,payTo:payee,maxTimeoutSeconds:120},kind,[]));
  const start = Date.now() - 5000;
  const seconds = Math.floor(start / 1000);
  const nanos = (start % 1000) * 1_000_000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000);
  const transactionId = feeAccount + "-" + seconds + "-" + String(nanos).padStart(9,"0");
  demand(isTransaction(transactionId),"Invalid facilitator payment ID.");
  // Construct the native HAPI transaction explicitly. The general SDK freeze path
  // exhausts the stack in the hosted isolate. Blocky402 adds its fee-payer signature
  // to one of these node-specific bodies when it submits the exact x402 transfer.
  const buyer = new Buyer({
    accountId:terms.payer,
    async createPartiallySignedTransferTransaction(req) {
      demand(req.scheme==="exact" && req.asset==="0.0.0" && req.amount===amountTinybar && req.network===network &&
        req.payTo===payee && req.extra?.feePayer===feeAccount,"Refused unexpected x402 payment terms.");
      const key = await step("buyer key derivation",()=>new SigningKey(env.STUDIO_HEDERA_BUYER_KEY));
      const pub = await step("buyer public key",()=>getBytes(key.compressedPublicKey));
      const transactions = [];
      for (const node of [3,4,5]) {
        const body = await step("native transfer body",()=>transferBody(node,seconds,nanos,terms));
        const digest = await step("transfer digest",()=>keccak256(body));
        const signature = await step("buyer secp256k1 signature",()=>key.sign(digest));
        const envelope = await step("signed node envelope",()=>{
          const sigPair = bytesField(1,pub).concat(bytesField(6,getBytes(concat([signature.r,signature.s]))));
          // SignatureMap.sigPair, SignedTransaction.bodyBytes/sigMap, Transaction.signedTransactionBytes.
          const signed = bytesField(1,body).concat(bytesField(2,bytesField(1,sigPair)));
          return bytesField(1,bytesField(5,signed)); // TransactionList.transactionList
        });
        transactions.push(envelope);
      }
      return step("signed envelope base64",()=>{
        let binary = "";
        for (const tx of transactions) for (const byte of tx) binary += String.fromCharCode(byte);
        return btoa(binary);
      });
    },
  });
  const part = await step("x402 authorization",()=>buyer.createPaymentPayload(2,requirements));
  const payload = { ...part, accepted:requirements, resource:{
    url:new URL("/studio", env.VOWSHIFT_SITE_URL || publicStudioOrigin).href,
    description:"Vowshift render quote "+terms.slotKey,mimeType:"application/json",
  }};
  return { transactionId, requirements, payload };
}

// Encode only the two protobuf wire types needed by a fixed HAPI CryptoTransfer.
// Each field number is from the public Hedera HAPI schema. Our independent test
// decodes these bodies and verifies their signatures with the official Hiero SDK.
function varint(value) {
  let n=BigInt(value);
  if (n<0n) throw new Error("An unsigned protobuf field was negative.");
  const result=[];
  while (n>=128n) { result.push(Number(n & 127n) | 128); n >>= 7n; }
  result.push(Number(n));
  return result;
}
const uintField = (number,value) => varint(number*8).concat(varint(value));
const bytesField = (number,bytes) => varint(number*8+2).concat(varint(bytes.length),Array.from(bytes));
const accountField = account => uintField(3,BigInt(account.split(".").at(-1)));
function transferBody(node,seconds,nanos,terms) {
  const stamp = uintField(1,seconds).concat(uintField(2,nanos));
  const txId = bytesField(1,stamp).concat(bytesField(2,accountField(feeAccount)));
  const amount = BigInt(amountTinybar);
  // HAPI AccountAmount.amount is a zigzag-encoded sint64.
  const debit = bytesField(1,accountField(terms.payer)).concat(uintField(2,2n*amount-1n));
  const credit = bytesField(1,accountField(payee)).concat(uintField(2,2n*amount));
  const amounts = bytesField(1,debit).concat(bytesField(1,credit));
  return Uint8Array.from(bytesField(1,txId).concat(
    bytesField(2,uintField(3,node)),uintField(3,100_000_000),bytesField(4,uintField(1,120)),
    bytesField(6,toUtf8Bytes(memoFor(terms))),bytesField(14,bytesField(1,amounts)),
  ));
}

async function submitPayment(prepared, fetcher) {
  const body = JSON.stringify({x402Version:2,paymentPayload:prepared.payload,paymentRequirements:prepared.requirements});
  const init = () => ({method:"POST",headers:{"content-type":"application/json"},body,redirect:"manual",signal:AbortSignal.timeout(11000)});
  const verified = await fetcher(facilitator+"/verify",init());
  demand(verified.ok,"Blocky402 could not verify the sponsored quote payment.");
  const result = await verified.json();
  demand(result.isValid && result.payer === prepared.terms.payer,
    "Blocky402 declined the sponsored quote payment. Check the buyer's test HBAR balance.");
  // A lost settlement response does not determine the payment result. Only the
  // corresponding Mirror Node SUCCESS can release the signed quote to the buyer.
  try { const settled=await fetcher(facilitator+"/settle",init()); await settled.arrayBuffer(); } catch {}
}

/** Durably prepare one signed authorization before any submission for this market/slot. */
export async function ensureStudioQuote(env, request, options = {}) {
  return step("journal or receipt",()=>advanceStudioQuote(env,request,options));
}

async function advanceStudioQuote(env, request, options) {
  const payer = env.STUDIO_HEDERA_BUYER;
  demand(env.BUCKET && isId(payer) && env.STUDIO_HEDERA_BUYER_KEY && env.STUDIO_VERIFIER_KEY,
    "The Hedera testnet quote sponsor is not configured.");
  const requestedTerms = canonicalTerms(request,payer);
  // The journal key cannot change: a retry must find the original signed payment authorization.
  const key = "capacity-rights/studio-quotes/v1/"+requestedTerms.market.toLowerCase()+"/"+requestedTerms.slotKey+".json";
  const now = options.now ?? Date.now, fetcher = options.fetchImpl ?? liveFetch;
  const record = await env.BUCKET.get(key);
  const stored = record && await record.json();
  const terms = stored ? canonicalTerms(request,payer,stored.terms.protocol) : requestedTerms;
  if (stored) {
    demand(sameTerms(terms,stored.terms),"The existing payment belongs to different quote terms.",409);
    if (stored.receipt) return stored.receipt;
  }
  if (!stored) {
    const prepared = await (options.prepare ?? preparePayment)(env,terms,fetcher);
    await env.BUCKET.put(key,JSON.stringify({...prepared,terms,submittedAt:0}),{onlyIf:{etagDoesNotMatch:"*"}});
    throw pending();
  }
  const seen = await step("mirror lookup",()=>findPayment(stored.transactionId,terms,fetcher));
  if (seen && !seen.failed) {
    const wallet = new Wallet(env.STUDIO_VERIFIER_KEY);
    const commitment = signedCommitment(terms,stored.transactionId,seen.consensusTimestamp);
    const receipt = {state:"confirmed",network,slotKey:terms.slotKey,quote:terms,transactionId:stored.transactionId,
      consensusTimestamp:seen.consensusTimestamp,amountTinybar,payer,payee,commitment,signer:wallet.address,
      signature:await wallet.signMessage(getBytes(commitment)),explorerUrl:"https://hashscan.io/testnet/transaction/"+stored.transactionId};
    const written = await env.BUCKET.put(key,JSON.stringify({terms,receipt}),{onlyIf:{etagMatches:record.etag}});
    if (!written) throw pending();
    return receipt;
  }
  // After expiry, a missing receipt alone is insufficient to issue another charge.
  // Wait for the mirror's consensus watermark to pass the validity window, then
  // re-read this exact ID before replacing a provably unused authorization.
  const expires = (Number(stored.transactionId.split("-")[1])+120)*1000;
  if (seen?.failed || now() > expires+30000) {
    if (!seen?.failed) {
      const head = await fetcher(mirror+"/blocks?limit=1&order=desc",{redirect:"manual",signal:AbortSignal.timeout(6000)});
      demand(head.ok,"Awaiting the Hedera mirror consensus watermark.");
      const latest = (await head.json()).blocks?.[0]?.timestamp?.to;
      if (!timePattern.test(latest) || Number(latest)*1000 < expires+15000 ||
          await findPayment(stored.transactionId,terms,fetcher)) throw pending();
    }
    const prepared = await (options.prepare ?? preparePayment)(env,terms,fetcher);
    await env.BUCKET.put(key,JSON.stringify({...prepared,terms,submittedAt:0}),{onlyIf:{etagMatches:record.etag}});
    throw pending();
  }
  if (now() - stored.submittedAt < 18000 || now() >= expires) throw pending();
  const claimed = await env.BUCKET.put(key,JSON.stringify({...stored,submittedAt:now()}),{onlyIf:{etagMatches:record.etag}});
  if (claimed) await step("facilitator settlement",()=>(options.submit ?? submitPayment)(stored,fetcher));
  throw pending();
}
