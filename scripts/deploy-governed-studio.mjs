import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Contract, ContractFactory, JsonRpcProvider, Wallet, id, keccak256, parseEther } from 'ethers';
import { encodeFunctionData } from 'viem';
import {
  ALL_ERROR_ABI, BasicFactory, EngineBlox, GuardController, GuardConfigActionType as G,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as gs, GUARD_CONTROLLER_OPERATION_TYPES as go,
  RUNTIME_RBAC_FUNCTION_SELECTORS as rs, RUNTIME_RBAC_OPERATION_TYPES as ro,
  MetaTransactionSigner, RoleConfigActionType as R, TxAction,
  assertInnerSuccess, assertOwnedAccount, createBitmapFromActions, encodeAddFunctionToRole,
  encodeAddTargetToWhitelist, encodeAddWallet, encodeCreateRole, encodeRegisterFunction,
  flowReadiness, formatFlowReadiness, guardConfigBatchExecutionParams, roleConfigBatchExecutionParams,
} from '@bloxchain/sdk';
import { ABIS } from '@bloxchain/sdk/abi';
import { compileContracts } from '../contracts/compile.mjs';
import { publicNetwork } from '../services/governance/network.mjs';
import { stateRoot } from './evidence.mjs';

const roleName = 'STUDIO_QUOTE_FUNDER';
export const operation = 'STUDIO_FUND_AND_RESERVE';
export const signature = 'fundAndReserve(bytes32,address,bytes32)';
const selector = id(signature).slice(0, 10);
const sign = TxAction.SIGN_META_REQUEST_AND_APPROVE;
const submit = TxAction.EXECUTE_META_REQUEST_AND_APPROVE;

// Authorize only the guarded purchase selector at this market for the hosted pair.
// The role which signs funding cannot change the Account's roles or target list.
export async function configureStudioPolicy(network, treasury, market, fundingSigner, executeBatch) {
  const { client, catalog } = network;
  const defs = catalog.guardDefinitions, roles = catalog.roleDefinitions;
  const guardOps = [
    { actionType:G.REGISTER_FUNCTION, data:encodeRegisterFunction(client, defs, signature, operation, [sign, submit]) },
    { actionType:G.ADD_TARGET_TO_WHITELIST, data:encodeAddTargetToWhitelist(client, defs, selector, market) },
  ];
  await executeBatch('guard', treasury, gs.GUARD_CONFIG_BATCH_META_SELECTOR, go.CONTROLLER_CONFIG_BATCH,
    gs.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR, guardConfigBatchExecutionParams(client, defs, guardOps));
  const role = id(roleName);
  const grant = (to, fn, act) => ({ actionType:R.ADD_FUNCTION_TO_ROLE, data:encodeAddFunctionToRole(client, roles, to, {
    functionSelector:fn, grantedActionsBitmap:createBitmapFromActions([act]),
  }) });
  const roleOps = [
    { actionType:R.CREATE_ROLE, data:encodeCreateRole(client, roles, roleName, 1n) },
    { actionType:R.ADD_WALLET, data:encodeAddWallet(client, roles, role, fundingSigner) },
    grant(role, selector, sign), grant(role, gs.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, sign),
    grant(EngineBlox.BROADCASTER_ROLE, selector, submit),
  ];
  await executeBatch('roles-grant', treasury, rs.ROLE_CONFIG_BATCH_META_SELECTOR, ro.ROLE_CONFIG_BATCH,
    rs.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR, roleConfigBatchExecutionParams(client, roles, roleOps));
}

async function main() {
  const dir = join(stateRoot, 'studio-integrated');
  mkdirSync(dir, { recursive:true, mode:0o700 });
  const path = name => join(dir, name + '.json');
  const read = name => JSON.parse(readFileSync(path(name), 'utf8'));
  const write = (name, data) => {
    writeFileSync(path(name) + '.tmp', JSON.stringify(data, null, 2) + '\n', {mode:0o600});
    renameSync(path(name) + '.tmp', path(name));
  };
  if (!existsSync(path('roles'))) {
    const pair = Object.fromEntries(['funding','relayer'].map(k => [k,Wallet.createRandom().privateKey]));
    writeFileSync(path('roles'), JSON.stringify(pair), {flag:'wx',mode:0o600});
  }
  const pair = read('roles');
  const network = await publicNetwork({ broadcasterKey: pair.relayer });
  if (network.chain.id !== 11155111) throw Error('Use Ethereum Sepolia for this deployment.');
  const { client, ownerWallet, chain, catalog, recovery } = network;
  const rpc = new JsonRpcProvider(process.env.SEPOLIA_RPC_URL, undefined, {cacheTimeout:-1,pollingInterval:1400});
  try {
    const owner = new Wallet(process.env.TESTNET_DEPLOYER_KEY, rpc);
    const relay = new Wallet(pair.relayer, rpc);
    const fundingSigner = new Wallet(pair.funding).address;
    const verifier = new Wallet(JSON.parse(readFileSync(join(stateRoot,'studio-sepolia','roles.json'),'utf8')).verifier).address;
    if (new Set([owner.address, relay.address, verifier, fundingSigner, recovery].map(a => a.toLowerCase())).size !== 5)
      throw Error('The studio requires distinct operator, broadcaster, funding signer, verifier and recovery accounts.');
    const factory = new BasicFactory(client, ownerWallet, catalog.factory, chain, catalog.mintGas);
    if ((await factory.implementation()).toLowerCase() !== catalog.implementation.toLowerCase()) throw Error('Unexpected factory implementation.');
    // Sign and journal exact bytes before broadcasting. Existing signed packets or confirmed
    // receipts survive an interrupted mint, deployment, grant or funding step.
    async function once(name, wallet, request) {
      if (!existsSync(path(name))) {
        const block = await rpc.getBlock('latest');
        const tip = 1_000_000n;
        const populated = await wallet.populateTransaction({...request, maxPriorityFeePerGas:tip, maxFeePerGas:block.baseFeePerGas * 2n + tip});
        if (populated.gasLimit * populated.maxFeePerGas > parseEther('0.025')) throw Error('Sepolia fee exceeds the deployment limit for ' + name);
        const raw = await wallet.signTransaction(populated);
        write(name, {hash:keccak256(raw), raw, sender:wallet.address});
      }
      const entry = read(name);
      if (entry.sender !== wallet.address) throw Error('Setup journal signer mismatch.');
      let receipt = await rpc.getTransactionReceipt(entry.hash);
      if (!receipt) {
        if (!await rpc.getTransaction(entry.hash)) {
          try { await rpc.broadcastTransaction(entry.raw); }
          catch (e) { if (!await rpc.getTransaction(entry.hash)) throw e; }
        }
        console.log('Confirming', name, entry.hash);
        receipt = await rpc.waitForTransaction(entry.hash, 1, 180000);
      }
      if (!receipt || receipt.status !== 1) throw Error('Setup receipt failed for ' + name + ' ' + entry.hash);
      return receipt;
    }
    const mint = await once('mint', owner, {to:catalog.factory,gasLimit:catalog.mintGas,
      data:encodeFunctionData({abi:ABIS.BasicFactory,functionName:'cloneBlox',args:[owner.address,relay.address,recovery,86400n]})});
    const treasury = factory.cloneAddressFromReceipt(mint);
    if (!treasury || !await factory.isClone(treasury)) throw Error('Factory did not create the expected Account.');
    await assertOwnedAccount(client, treasury, owner.address);
    const artifact = compileContracts().GovernedRenderStudio;
    const marketFactory = new ContractFactory(artifact.abi, artifact.bytecode, owner);
    const creation = await once('market', owner, await marketFactory.getDeployTransaction(relay.address,verifier,owner.address,treasury));
    const market = new Contract(creation.contractAddress, artifact.abi, rpc);
    const [token, actualRelay, actualVerifier, principal, actualTreasury, domain] = await Promise.all([
      market.token(), market.relayer(), market.verifier(), market.provider(), market.treasury(), market.eip712Domain(),
    ]);
    if (actualRelay !== relay.address || actualVerifier !== verifier || principal !== owner.address || treasury !== actualTreasury)
      throw Error('Deployed market roles differ from the operator manifest.');
    const gas = await once('gas', owner, {to:relay.address,value:parseEther('0.006')});
    const guard = new GuardController(client, ownerWallet, treasury, chain);
    const signer = new MetaTransactionSigner(client, ownerWallet, treasury, chain);
    async function executeBatch(name, target, handler, op, fn, args) {
      let data;
      if (!existsSync(path(name))) {
        const meta = await guard.createMetaTxParams(treasury, handler, sign, 900n, 0n, owner.address);
        const unsigned = await guard.generateUnsignedMetaTransactionForNew(owner.address, target, 0n, 30_000_000n, op, fn, args, meta);
        const payload = await signer.signMetaTransactionWithWallet(unsigned);
        const abi = name === 'guard' ? ABIS.GuardController : ABIS.RuntimeRBAC;
        const method = name === 'guard' ? 'guardConfigBatchRequestAndApprove' : 'roleConfigBatchRequestAndApprove';
        data = encodeFunctionData({abi,functionName:method,args:[payload]});
      }
      const receipt = await once(name, relay, {to:treasury,data,gasLimit:45_000_000n});
      const original = await client.getTransactionReceipt({hash:receipt.hash});
      const outcomes = assertInnerSuccess(original, {address:treasury,abi:ALL_ERROR_ABI});
      if (!outcomes.some(outcome => outcome.statusName === 'COMPLETED')) throw Error('Governed setup did not complete ' + name);
    }
    await configureStudioPolicy(network, treasury, market.target, fundingSigner, executeBatch);
    const readiness = await flowReadiness(guard, {
      selector,targets:[market.target],accountAddress:treasury,
      roles:[{role:id(roleName),actions:[sign]}, {role:EngineBlox.BROADCASTER_ROLE,actions:[submit]}],
    });
    if (!readiness.open) throw Error(formatFlowReadiness(readiness));
    const [marketCode,tokenCode] = await Promise.all([rpc.getCode(market.target),rpc.getCode(token)]);
    const config = {version:2,market:market.target,token,reportDomainName:domain.name,treasury,factory:catalog.factory,fundingSigner,fromBlock:creation.blockNumber,
      marketCodeHash:keccak256(marketCode),tokenCodeHash:keccak256(tokenCode),relayer:relay.address,verifier,provider:principal};
    const result = {chainId:11155111,config,creation:creation.hash,mint:mint.hash,guard:read('guard').hash,
      roleGrant:read('roles-grant').hash,initialFunding:gas.hash};
    write('deployment', result);
    console.log(JSON.stringify(result, null, 2));
  } finally { rpc.destroy(); await network.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main().catch(error => { console.error(error.shortMessage || error.reason || error.message?.split('\n')[0]); process.exitCode = 1; });
