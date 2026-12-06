import assert from 'node:assert/strict';
import test from 'node:test';
import { Wallet, id } from 'ethers';
import { createWalletClient, encodeAbiParameters, getAddress, http } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  ALL_ERROR_ABI, BasicFactory, GuardController, GUARD_CONTROLLER_FUNCTION_SELECTORS as handlers,
  MetaTransactionSigner, RuntimeRBAC, TxAction, assertInnerSuccess,
} from '@bloxchain/sdk';
import { ABIS } from '@bloxchain/sdk/abi';
import { localNetwork, deployContract } from '../services/governance/network.mjs';
import { compileContracts } from '../contracts/compile.mjs';
import { configureStudioPolicy, operation, signature } from '../scripts/deploy-governed-studio.mjs';
import { verifyFundingLogs } from '../apps/hosted/studio-governed.mjs';

test('official Bloxchain Account funds its quoted slot and receives the unused bond after resale', async t => {
  const network = await localNetwork();
  t.after(network.close);
  const { client, chain, catalog, ownerWallet, broadcasterWallet } = network;
  const owner = ownerWallet.account.address, relay = broadcasterWallet.account.address;
  const accountFactory = new BasicFactory(client, ownerWallet, catalog.factory, chain, catalog.mintGas);
  const mint = await accountFactory.cloneBlox({initialOwner:owner,broadcaster:relay,recovery:network.recovery,timeLockPeriodSec:86400n},{from:owner});
  const treasury = accountFactory.cloneAddressFromReceipt(await client.waitForTransactionReceipt({hash:mint.hash}));
  assert.ok(await accountFactory.isClone(treasury));
  const scoped = privateKeyToAccount(generatePrivateKey());
  const scopedWallet = createWalletClient({account:scoped,transport:http(network.endpoint),chain});
  const verifier = Wallet.createRandom(), buyerA = Wallet.createRandom().address, buyerB = Wallet.createRandom().address;
  const artifact = compileContracts().GovernedRenderStudio;
  const market = await deployContract(client,ownerWallet,artifact,[relay,verifier.address,owner,treasury]);
  const read = (functionName,args=[]) => client.readContract({address:market,abi:artifact.abi,functionName,args});
  const token = await read('token');
  const balance = a => client.readContract({address:token,abi:ABIS.ERC20,functionName:'balanceOf',args:[a]});
  const guard = new GuardController(client,ownerWallet,treasury,chain);
  const broadcast = new GuardController(client,broadcasterWallet,treasury,chain);
  const rbac = new RuntimeRBAC(client,broadcasterWallet,treasury,chain);
  async function payload(wallet, target, handler, op, selector, args) {
    const signer = new MetaTransactionSigner(client,wallet,treasury,chain);
    const signing = wallet.account.address;
    const meta = await guard.createMetaTxParams(treasury,handler,TxAction.SIGN_META_REQUEST_AND_APPROVE,900n,0n,signing);
    const unsigned = await guard.generateUnsignedMetaTransactionForNew(signing,target,0n,3_000_000n,op,selector,args,meta);
    return signer.signMetaTransactionWithWallet(unsigned);
  }
  const sendOpts = {from:relay,gas:7_000_000n};
  const confirm = async pending => {
    const {hash} = await pending;
    const receipt = await client.waitForTransactionReceipt({hash});
    assert.equal(receipt.status,'success');
    assert.ok(assertInnerSuccess(receipt,{address:treasury,abi:ALL_ERROR_ABI}).some(row => row.statusName === 'COMPLETED'));
    return receipt;
  };
  await configureStudioPolicy(network,treasury,market,scoped.address,async (name,...params) => {
    const meta = await payload(ownerWallet,...params);
    await confirm(name === 'guard' ? broadcast.guardConfigBatchRequestAndApprove(meta,sendOpts) : rbac.roleConfigBatchRequestAndApprove(meta,sendOpts));
  });
  const slot = id('governed-slot'), quote = id('settled-hedera-quote');
  const args = [slot,buyerA,quote];
  await assert.rejects(client.simulateContract({account:relay,address:market,abi:artifact.abi,functionName:'fundAndReserve',args}), /treasury only/);
  assert.equal(await balance(treasury),1024_000_000n);
  assert.equal(await balance(owner),0n);
  const fund = (target, key, buyer) => payload(scopedWallet,target,handlers.REQUEST_AND_APPROVE_EXECUTION_SELECTOR,id(operation),id(signature).slice(0,10),
    encodeAbiParameters([{type:'bytes32'},{type:'address'},{type:'bytes32'}],[key,buyer,quote]));
  const invalid = await fund(token,slot,buyerA);
  await assert.rejects(client.simulateContract({account:relay,address:treasury,abi:ABIS.GuardController,functionName:'requestAndApproveExecution',args:[invalid]}));
  const receipt = await confirm(broadcast.requestAndApproveExecution(await fund(market,slot,buyerA),sendOpts));
  const expected = {treasury,market:getAddress(market),token:getAddress(token),signer:scoped.address,slotKey:slot,commitment:quote};
  const evidence = verifyFundingLogs(receipt,expected);
  assert.equal(evidence.amount,8);
  assert.equal(evidence.quoteCommitment,quote);
  assert.throws(() => verifyFundingLogs({...receipt,logs:receipt.logs.filter(l => getAddress(l.address) !== expected.token)},expected));
  assert.throws(() => verifyFundingLogs(receipt,{...expected,commitment:id('different quote')}));
  assert.equal(await read('actionBlock',[slot,1]),receipt.blockNumber);
  assert.equal(await read('quoteCommitments',[slot]),quote);
  assert.equal(await balance(market),8_000_000n);
  assert.equal(await balance(treasury),1028_000_000n);
  const replay = await fund(market,id('second-slot'),buyerB);
  await assert.rejects(confirm(broadcast.requestAndApproveExecution(replay,sendOpts)));
  assert.equal(await balance(market),8_000_000n);
  async function write(functionName,args) {
    const hash = await broadcasterWallet.writeContract({address:market,abi:artifact.abi,functionName,args});
    assert.equal((await client.waitForTransactionReceipt({hash})).status,'success');
  }
  await write('resell',[slot,buyerB]);
  const frames = [1000,6500,1000,6500], artifactHash = id('four-rendered-frames');
  const report = await verifier.signTypedData({name:'Vowshift Render Studio',version:'1',chainId:chain.id,verifyingContract:market},{
    StudioReport:[{name:'slotKey',type:'bytes32'},{name:'holder',type:'address'},{name:'elapsedMs',type:'uint32[4]'},{name:'artifactHash',type:'bytes32'}],
  },{slotKey:slot,holder:buyerB,elapsedMs:frames,artifactHash});
  await write('settle',[slot,frames,artifactHash,report]);
  assert.equal(await balance(market),0n);
  assert.equal(await balance(treasury),1030_000_000n);
  assert.equal(await balance(buyerB),20_000_000n);
  assert.equal(await balance(owner),0n);
});
