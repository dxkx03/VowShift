import { Interface, TypedDataEncoder, ZeroAddress, getAddress, id } from 'ethers';
import { buildMetaTxTypedData, TxAction } from '@bloxchain/sdk';
import guardAbi from '@bloxchain/sdk/abi/GuardController.abi.json' with { type: 'json' };
import engineAbi from '@bloxchain/sdk/abi/EngineBlox.abi.json' with { type: 'json' };
import factoryAbi from '@bloxchain/sdk/abi/BasicFactory.abi.json' with { type: 'json' };
import { ServiceError } from '../../services/provider/errors.mjs';

export const studioFactory = '0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8';
export const governedAbi = new Interface([
  ...guardAbi.filter(fn => ['generateUnsignedMetaTransactionForNew', 'requestAndApproveExecution', 'getFunctionWhitelistTargets'].includes(fn.name)),
  ...engineAbi.filter(fn => fn.name === 'TransactionEvent'),
  ...factoryAbi.filter(fn => fn.name === 'isClone'),
  'function protocolVersion() view returns(string)',
  'function fundAndReserve(bytes32 slotKey,address buyerA,bytes32 quoteCommitment)',
  'function treasury() view returns(address)',
  'function quoteCommitments(bytes32) view returns(bytes32)',
  'event BondFunded(bytes32 indexed slotKey,address indexed treasury,bytes32 indexed quoteCommitment,uint256 amount)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
]);
const handler = governedAbi.getFunction('requestAndApproveExecution').selector;
const selector = governedAbi.getFunction('fundAndReserve').selector;
const operation = id('STUDIO_FUND_AND_RESERVE');
const chainId = 11155111n;
const bond = 8_000_000n;
function requireProof(ok, message) {
  if (!ok) throw new ServiceError(503, message);
}
export function governedCall(to, name, args, block, from) {
  const data = governedAbi.encodeFunctionData(name, args);
  return ['eth_call', [{ to, data, ...(from ? { from } : {}) }, block]];
}
const first = (name, data) => governedAbi.decodeFunctionResult(name, data)[0];

export function validateTreasury(config, rawTreasury, rawClone, rawTargets) {
  const treasury = getAddress(config.treasury);
  requireProof(getAddress(config.factory) === studioFactory && first('treasury', rawTreasury) === treasury && first('isClone', rawClone),
    'The studio treasury is not the configured official Bloxchain Account.');
  const targets = first('getFunctionWhitelistTargets', rawTargets);
  requireProof(targets.length === 1 && targets[0] === getAddress(config.market),
    'The Bloxchain funding selector must be restricted to this market.');
}

// Generate the meta-transaction with the deployed Account's nonce, and independently
// reconstruct its EIP-712 hash before authorizing the exact paid slot.
export async function authorizeStudioFunding({ rpc, head, treasury, market, signer, inner }) {
  requireProof(inner.slice(0,10) === selector, 'Unexpected treasury funding operation.');
  const read = async (name, args) => {
    const [method, params] = governedCall(treasury, name, args, head.number, signer.address);
    return first(name, await rpc.read(method, params));
  };
  let version;
  try {
    const data = await rpc.read(...governedCall(treasury, 'protocolVersion', [], head.number));
    version = data === '0x' ? '1.0.0' : first('protocolVersion', data);
  } catch (error) {
    if (!error.reverted) throw error;
    version = '1.0.0';
  }
  const action = TxAction.SIGN_META_REQUEST_AND_APPROVE;
  const deadline = BigInt(head.timestamp) + 900n;
  const template = [chainId,0n,treasury,handler,action,deadline,0n,signer.address];
  const unsigned = (await read('generateUnsignedMetaTransactionForNew', [
    signer.address, market, 0n, 3_000_000n, operation, selector, '0x'+inner.slice(10), template,
  ])).toObject(true);
  const { txRecord, params } = unsigned;
  const request = txRecord.params, pay = txRecord.payment;
  requireProof(request.requester === signer.address && request.target === market && request.value === 0n &&
    request.gasLimit === 3_000_000n && request.operationType === operation &&
    request.executionSelector === selector && selector + request.executionParams.slice(2) === inner &&
    params.chainId === chainId && params.handlerContract === treasury && params.handlerSelector === handler &&
    params.action === BigInt(action) && params.deadline === deadline && params.maxGasPrice === 0n &&
    params.signer === signer.address && pay.nativeTokenAmount === 0n && pay.erc20TokenAmount === 0n &&
    pay.recipient === ZeroAddress && pay.erc20TokenAddress === ZeroAddress && unsigned.data === inner,
    'The Bloxchain signing request differs from the paid studio quote.');
  const typed = buildMetaTxTypedData(unsigned, treasury, chainId, version);
  const { EIP712Domain, ...types } = typed.types;
  requireProof(TypedDataEncoder.hash(typed.domain, types, typed.message) === unsigned.message,
    'The Bloxchain Account and SDK disagree on the funding authorization.');
  const signature = await signer.signTypedData(typed.domain, types, typed.message);
  return { data:governedAbi.encodeFunctionData('requestAndApproveExecution',[{...unsigned,signature}]), deadline:Number(deadline) };
}

export function guardedRequest(data, treasury, market, signer) {
  const [meta] = governedAbi.decodeFunctionData('requestAndApproveExecution', data);
  const request = meta.txRecord.params;
  requireProof(meta.params.chainId === chainId && meta.params.handlerContract === treasury &&
    meta.params.handlerSelector === handler && meta.params.signer === signer && request.requester === signer &&
    request.target === market && request.operationType === operation && request.value === 0n &&
    request.executionSelector === selector, 'The governed call differs from the studio funding operation.');
  return selector + request.executionParams.slice(2);
}

export function verifyFundingLogs(receipt, { treasury, market, token, signer, slotKey, commitment }) {
  function events(address, name) {
    const topic = governedAbi.getEvent(name).topicHash;
    return receipt.logs.filter(l => getAddress(l.address) === address && l.topics[0] === topic)
      .map(l => governedAbi.decodeEventLog(name,l.data,l.topics));
  }
  const [funded, ...others] = events(market, 'BondFunded');
  const completed = events(treasury,'TransactionEvent').filter(e =>
    e.status === 5n && e.functionHash === selector && e.requester === signer && e.target === market && e.operationType === operation);
  const transfers = events(token,'Transfer').filter(e => e.from === treasury && e.to === market);
  requireProof(funded?.slotKey === slotKey && funded?.treasury === treasury && funded?.quoteCommitment === commitment &&
    funded?.amount === bond && !others.length && completed.length === 1 && transfers.length === 1 && transfers[0].value === bond,
    'The receipt does not prove the governed bond, the RSC transfer and the paid quote for this slot.');
  return { account:treasury, factory:studioFactory, operationId:String(completed[0].txId), amount:8, unit:'RSC',
    hash:receipt.transactionHash ?? receipt.hash, blockNumber:Number(receipt.blockNumber), quoteCommitment:commitment };
}
