import {
  ALL_ERROR_ABI, BasicFactory, EngineBlox, GuardController, GuardConfigActionType as GuardAction,
  RoleConfigActionType as RoleAction, RuntimeRBAC, MetaTransactionSigner, TxAction,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as guardSelectors, GUARD_CONTROLLER_OPERATION_TYPES as guardOps,
  RUNTIME_RBAC_FUNCTION_SELECTORS as roleSelectors, RUNTIME_RBAC_OPERATION_TYPES as roleOps,
  createBitmapFromActions, encodeAddFunctionToRole, encodeAddTargetToWhitelist, encodeRegisterFunction,
  encodeRemoveTargetFromWhitelist, extractRevertData, guardConfigBatchExecutionParams, roleConfigBatchExecutionParams,
  assertInnerSuccess, assertOwnedAccount, flowReadiness, formatFlowReadiness,
} from '@bloxchain/sdk';
import { decodeErrorResult, encodeFunctionData } from 'viem';
import { Interface, id } from 'ethers';
import { ABIS } from '@bloxchain/sdk/abi';

const signing = TxAction.SIGN_META_REQUEST_AND_APPROVE;
const submitting = TxAction.EXECUTE_META_REQUEST_AND_APPROVE;
const grants = [
  [EngineBlox.OWNER_ROLE, signing],
  [EngineBlox.BROADCASTER_ROLE, submitting],
];

function action(abi, name, target, operation) {
  const fn = new Interface(abi).getFunction(name);
  return { abi, name, target, operation, signature: fn.format('sighash'), selector: fn.selector };
}

export async function provisionPolicy({ client, ownerWallet, broadcasterWallet, chain, recovery,
  catalog, escrow, token, tokenAbi, escrowAbi, bondAmount, provider, record }) {
  const owner = ownerWallet.account.address;
  const broadcaster = broadcasterWallet.account.address;
  if (new Set([owner, broadcaster, recovery].map(a => a.toLowerCase())).size !== 3) {
    throw new Error('Bloxchain owner, broadcaster, and recovery must be distinct');
  }
  // Sepolia's catalog uses the post-Glamsterdam 100M mint envelope. Its
  // state-heavy role and selector registrations also need more gas than on
  // networks that still enforce the 2^24 per-transaction cap.
  const raisedGas = chain.id === 11155111 && catalog.mintGas > 16_777_216n;
  const innerGas = raisedGas ? 30_000_000n : 5_000_000n;
  const outerGas = raisedGas ? 45_000_000n : 7_000_000n;
  const factory = new BasicFactory(client, ownerWallet, catalog.factory, chain, catalog.mintGas);
  if ((await factory.implementation()).toLowerCase() !== catalog.implementation.toLowerCase()) {
    throw new Error('Factory implementation differs from the selected catalog');
  }
  const mint = await factory.cloneBlox({
    initialOwner: owner, broadcaster, recovery, timeLockPeriodSec: 86_400n,
  }, { from: owner });
  const mintReceipt = await client.waitForTransactionReceipt({ hash: mint.hash });
  const account = factory.cloneAddressFromReceipt(mintReceipt);
  if (mintReceipt.status !== 'success' || !account || !await factory.isClone(account)) {
    record('Account mint failed validation', mintReceipt);
    throw new Error('Bloxchain factory did not mint the governed Account');
  }
  record('Account minted', mintReceipt);
  await assertOwnedAccount(client, account, owner);
  const guard = new GuardController(client, ownerWallet, account, chain);
  const submitGuard = new GuardController(client, broadcasterWallet, account, chain);
  const rbac = new RuntimeRBAC(client, broadcasterWallet, account, chain);
  const signer = new MetaTransactionSigner(client, ownerWallet, account, chain);
  const specs = {
    approve: action(tokenAbi, 'approve', token, 'VOWSHIFT_SETUP_APPROVE'),
    bind: action(escrowAbi, 'restrictFundingTo', escrow, 'VOWSHIFT_BIND_PROVIDER'),
    fund: action(escrowAbi, 'fundOffer', escrow, 'VOWSHIFT_FUND_OFFER'),
  };

  async function signed(target, handler, operation, selector, params) {
    const meta = await guard.createMetaTxParams(account, handler, signing, 900n, 0n, owner);
    const unsigned = await guard.generateUnsignedMetaTransactionForNew(
      owner, target, 0n, innerGas, operation, selector, params, meta,
    );
    return signer.signMetaTransactionWithWallet(unsigned);
  }
  async function completed(label, tx) {
    const { hash } = await tx;
    const receipt = await client.waitForTransactionReceipt({ hash });
    try {
      if (receipt.status !== 'success') throw new Error('Governed transaction reverted: ' + hash);
      const outcomes = assertInnerSuccess(receipt, { address: account, abi: ALL_ERROR_ABI });
      if (!outcomes.some(outcome => outcome.statusName === 'COMPLETED')) {
        throw new Error('Missing completed Bloxchain operation: ' + label);
      }
    } catch (error) {
      record(label + ' failed', receipt);
      throw error;
    }
    record(label, receipt);
    return receipt;
  }
  async function configureGuards(label, actions) {
    const params = guardConfigBatchExecutionParams(client, catalog.guardDefinitions, actions);
    const payload = await signed(account, guardSelectors.GUARD_CONFIG_BATCH_META_SELECTOR,
      guardOps.CONTROLLER_CONFIG_BATCH, guardSelectors.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR, params);
    await completed(label, submitGuard.guardConfigBatchRequestAndApprove(payload, { from: broadcaster, gas: outerGas }));
  }
  async function payloadFor(spec, args, target = spec.target) {
    const data = encodeFunctionData({ abi: spec.abi, functionName: spec.name, args });
    return signed(target, guardSelectors.REQUEST_AND_APPROVE_EXECUTION_SELECTOR,
      id(spec.operation), spec.selector, '0x' + data.slice(10));
  }
  async function execute(label, spec, args) {
    const payload = await payloadFor(spec, args);
    return completed(label, submitGuard.requestAndApproveExecution(payload, { from: broadcaster, gas: outerGas }));
  }

  const registration = Object.values(specs).flatMap(spec => [
    { actionType: GuardAction.REGISTER_FUNCTION,
      data: encodeRegisterFunction(client, catalog.guardDefinitions, spec.signature, spec.operation, [signing, submitting]) },
    { actionType: GuardAction.ADD_TARGET_TO_WHITELIST,
      data: encodeAddTargetToWhitelist(client, catalog.guardDefinitions, spec.selector, spec.target) },
  ]);
  await configureGuards('Selectors and targets registered', registration);

  const roleRows = Object.values(specs).flatMap(spec => grants.map(([role, permitted]) => ({
    actionType: RoleAction.ADD_FUNCTION_TO_ROLE,
    data: encodeAddFunctionToRole(client, catalog.roleDefinitions, role, {
      functionSelector: spec.selector, grantedActionsBitmap: createBitmapFromActions([permitted]),
    }),
  })));
  const rolePayload = await signed(account, roleSelectors.ROLE_CONFIG_BATCH_META_SELECTOR,
    roleOps.ROLE_CONFIG_BATCH, roleSelectors.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR,
    roleConfigBatchExecutionParams(client, catalog.roleDefinitions, roleRows));
  await completed('Owner and broadcaster permissions granted',
    rbac.roleConfigBatchRequestAndApprove(rolePayload, { from: broadcaster, gas: outerGas }));

  // Set the exact allowance on the empty treasury and retire both setup targets
  // before the demo issuer deposits any tokens into this newly minted Account.
  await execute('Provider bound to this treasury', specs.bind, [provider]);
  await execute('Exact escrow allowance installed', specs.approve, [escrow, bondAmount]);
  await configureGuards('Setup targets removed', [specs.approve, specs.bind].map(spec => ({
    actionType: GuardAction.REMOVE_TARGET_FROM_WHITELIST,
    data: encodeRemoveTargetFromWhitelist(client, catalog.guardDefinitions, spec.selector, spec.target),
  })));
  const readiness = await flowReadiness(guard, {
    selector: specs.fund.selector, targets: [escrow], accountAddress: account,
    roles: grants.map(([role, permitted]) => ({ role, actions: [permitted] })),
  });
  if (!readiness.open) throw new Error(formatFlowReadiness(readiness));
  for (const spec of [specs.approve, specs.bind]) {
    if ((await guard.getFunctionWhitelistTargets(spec.selector)).length) throw new Error('Setup target still permitted: ' + spec.name);
  }

  async function reject(offer, signature) {
    // Same owner signature, broadcaster, operation and function as the allowed
    // deposit. Only the external target changes, making the policy boundary visible.
    const payload = await payloadFor(specs.fund, [offer, signature], token);
    let rejection;
    try {
      await client.simulateContract({ account: broadcaster, address: account,
        abi: ABIS.GuardController, functionName: 'requestAndApproveExecution', args: [payload] });
    } catch (error) {
      const data = extractRevertData(error);
      if (data) rejection = decodeErrorResult({ abi: ALL_ERROR_ABI, data });
    }
    if (rejection?.errorName !== 'TargetNotWhitelisted' ||
        rejection.args[0].toLowerCase() !== token.toLowerCase() || rejection.args[1] !== specs.fund.selector) {
      throw new Error('Expected the Bloxchain target allowlist to reject this call');
    }
    // Deliberately mine the verified rejection so an explorer has the receipt.
    const refused = await submitGuard.requestAndApproveExecution(payload, {
      from: broadcaster, gas: 1_000_000n, simulationMode: 'skip',
    });
    const receipt = await client.waitForTransactionReceipt({ hash: refused.hash });
    if (receipt.status !== 'reverted') throw new Error('Expected the unauthorized transaction to revert onchain');
    record('Unauthorized funding target rejected', receipt);
    return { receipt, errorName: rejection.errorName, target: token, selector: specs.fund.selector };
  }
  return { account, fund: (offer, signature) => execute('Approved escrow deposit', specs.fund, [offer, signature]), reject };
}
