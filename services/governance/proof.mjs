import { randomBytes } from 'node:crypto';
import { decodeEventLog, getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { verifyTypedData } from 'ethers';
import { compileContracts } from '../../contracts/compile.mjs';
import { marketDomain, offerTypes } from '../../packages/shared/protocol.mjs';
import { benchmarkSpecHash } from '../provider/benchmark.mjs';
import { deployContract } from './network.mjs';
import { provisionPolicy } from './policy.mjs';

async function localFixture({ client, chain, ownerWallet }, contracts) {
  const token = await deployContract(client, ownerWallet, contracts.TestPaymentToken);
  const market = await deployContract(client, ownerWallet, contracts.ReservationMarket, [token]);
  const start = Number((await client.getBlock()).timestamp) + 3600;
  const offer = {
    provider: ownerWallet.account.address, providerName: 'Local governance fixture', machineClass: 'Controlled CPU',
    region: 'local', providerEndpoint: 'urn:capacity-rights:governance-only',
    benchmarkSpecHash, slotStart: start, slotEnd: start + 3600, price: 12_000_000n, bondAmount: 8_000_000n,
    availabilityThreshold: 9900, throughputThreshold: 9, paymentToken: token, resaleAllowed: true,
    verifier: privateKeyToAccount(generatePrivateKey()).address, expiry: start - 1,
    offerNonce: BigInt('0x' + randomBytes(12).toString('hex')), reportDeadline: start + 3900,
  };
  const signature = await ownerWallet.signTypedData({
    domain: marketDomain(chain.id, market), types: offerTypes, primaryType: 'Offer', message: offer,
  });
  return { market, offer, signature };
}

export async function runProof(network, signedOffer, onTransaction = () => {}) {
  const { client, ownerWallet, chain } = network;
  const contracts = compileContracts();
  if (!signedOffer && chain.id !== 31338) throw new Error('Public proof requires a provider-signed offer for your deployed test market');
  const entries = signedOffer ? (Array.isArray(signedOffer) ? signedOffer : [signedOffer]) : [await localFixture(network, contracts)];
  if (!entries.length) throw new Error('Supply at least one signed offer');
  const { market, offer, signature } = entries[0];
  const domain = marketDomain(chain.id, market);
  const nonces = new Set();
  for (const entry of entries) {
    if (getAddress(entry.market) !== getAddress(market) ||
        getAddress(entry.offer.paymentToken) !== getAddress(offer.paymentToken) ||
        getAddress(entry.offer.provider) !== getAddress(offer.provider) ||
        verifyTypedData(domain, offerTypes, entry.offer, entry.signature).toLowerCase() !== offer.provider.toLowerCase()) {
      throw new Error('Every offer needs a valid signature from the same provider for this market and token');
    }
    const nonce = String(BigInt(entry.offer.offerNonce));
    if (nonces.has(nonce)) throw new Error('Provider offer nonces must be unique');
    nonces.add(nonce);
  }
  const read = (address, abi, functionName, args = []) => client.readContract({ address, abi, functionName, args });
  const tokenAbi = contracts.TestPaymentToken.abi;
  const escrowAbi = contracts.BondEscrow.abi;
  const marketAbi = contracts.ReservationMarket.abi;
  const token = await read(market, marketAbi, 'token');
  const escrow = await read(market, marketAbi, 'escrow');
  const aggregateBond = entries.reduce((sum, entry) => sum + BigInt(entry.offer.bondAmount), 0n);
  if (getAddress(token) !== getAddress(offer.paymentToken) ||
      getAddress(await read(token, tokenAbi, 'issuer')) !== ownerWallet.account.address ||
      await read(token, tokenAbi, 'symbol') !== 'TCR') throw new Error('Proof expects the demo issuer and its test credit token');
  const checkOffer = async () => {
    const now = (await client.getBlock()).timestamp;
    for (const { offer: terms } of entries) {
      if (now >= BigInt(terms.slotStart) || now > BigInt(terms.expiry) ||
          await read(market, marketAbi, 'nonceUsed', [terms.provider, BigInt(terms.offerNonce)])) {
        throw new Error('Offer has expired or is already listed. Supply fresh signed offers.');
      }
    }
  };
  await checkOffer();
  const transactions = [];
  const receipts = [];
  function record(label, receipt) {
    const explorer = chain.blockExplorers?.default?.url;
    const entry = { label, hash: receipt.transactionHash, status: receipt.status, blockNumber: String(receipt.blockNumber),
      blockHash: receipt.blockHash, gasUsed: String(receipt.gasUsed), explorer: explorer ? explorer + '/tx/' + receipt.transactionHash : null };
    transactions.push(entry);
    receipts.push(receipt);
    onTransaction(entry, receipt);
  }
  const policy = await provisionPolicy({
    ...network, escrow, token, escrowAbi, tokenAbi, bondAmount: aggregateBond, provider: offer.provider, record,
  });
  await checkOffer();
  if (getAddress(await read(escrow, escrowAbi, 'fundingProvider', [policy.account])) !== getAddress(offer.provider) ||
      await read(token, tokenAbi, 'allowance', [policy.account, escrow]) !== aggregateBond) {
    throw new Error('Escrow funding policy or allowance mismatch');
  }
  const deposit = await ownerWallet.writeContract({ address: token, abi: tokenAbi, functionName: 'mint', args: [policy.account, aggregateBond] });
  const depositReceipt = await client.waitForTransactionReceipt({ hash: deposit });
  if (depositReceipt.status !== 'success') throw new Error('Issuance of test credits reverted');
  record('Test credits issued to governed Account', depositReceipt);
  function decode(receipt, address, abi, eventName) {
    return receipt.logs.filter(log => log.address.toLowerCase() === address.toLowerCase()).flatMap(log => {
      try { return [decodeEventLog({ abi, ...log })]; } catch { return []; }
    }).find(event => event.eventName === eventName)?.args;
  }
  const listings = [];
  for (const { offer: terms, signature: signed } of entries) {
    const receipt = await policy.fund(terms, signed);
    const lock = decode(receipt, escrow, escrowAbi, 'BondLocked');
    const listed = decode(receipt, market, marketAbi, 'OfferListed');
    if (!lock || lock.amount !== BigInt(terms.bondAmount) || getAddress(lock.funder) !== policy.account ||
        !listed || listed.slotId !== lock.slotId) throw new Error('Allowed receipt lacks the expected funded reservation');
    listings.push({ hash: receipt.transactionHash, slotId: String(lock.slotId), bondAmount: String(lock.amount),
      termsHash: listed.termsHash, dealId: listed.dealId, offer: terms, signature: signed });
  }
  if (await read(token, tokenAbi, 'allowance', [policy.account, escrow]) !== 0n) {
    throw new Error('Escrow did not consume the exact aggregate bond allowance');
  }
  const rejection = await policy.reject(offer, signature);
  for (const entry of listings) {
    const [funder, locked, closed] = await read(escrow, escrowAbi, 'bonds', [BigInt(entry.slotId)]);
    if (getAddress(funder) !== policy.account || locked !== BigInt(entry.bondAmount) || closed) {
      throw new Error('Bond changed after the rejected call');
    }
  }
  return {
    network: network.network, chainId: chain.id, local: chain.id === 31338, createdAt: new Date().toISOString(),
    factory: network.catalog.factory, implementation: network.catalog.implementation, account: policy.account,
    owner: ownerWallet.account.address, broadcaster: network.broadcasterWallet.account.address, recovery: network.recovery,
    token, market, escrow, slotId: listings[0].slotId, provider: offer.provider, bondAmount: listings[0].bondAmount,
    aggregateBondAmount: String(aggregateBond), listings,
    allowed: listings[0].hash, rejected: rejection.receipt.transactionHash, rejection: rejection.errorName,
    rejectedTarget: rejection.target, selector: rejection.selector, transactions, receipts, offer, signature,
  };
}
