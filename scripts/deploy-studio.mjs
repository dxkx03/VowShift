import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Contract, ContractFactory, JsonRpcProvider, Wallet, formatEther, getCreateAddress, keccak256, parseEther } from 'ethers';
import { compileContracts } from '../contracts/compile.mjs';
import { stateRoot } from './evidence.mjs';

const dir = join(stateRoot, 'studio-sepolia');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const file = name => join(dir, name + '.json');
const load = name => JSON.parse(readFileSync(file(name), 'utf8'));
function save(name, data) {
  writeFileSync(file(name) + '.tmp', JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  renameSync(file(name) + '.tmp', file(name));
}
if (!existsSync(file('roles'))) {
  const roles = { relayer: Wallet.createRandom().privateKey, verifier: Wallet.createRandom().privateKey };
  writeFileSync(file('roles'), JSON.stringify(roles), { flag: 'wx', mode: 0o600 });
}
const roles = load('roles');
const relayer = new Wallet(roles.relayer).address;
const verifier = new Wallet(roles.verifier).address;
console.log('Dedicated Sepolia studio roles', { relayer, verifier });

async function deploy() {
  const rpc = new JsonRpcProvider(process.env.SEPOLIA_RPC_URL, undefined, { cacheTimeout: -1, pollingInterval: 1600 });
  try {
    if ((await rpc.getNetwork()).chainId !== 11155111n) throw Error('Ethereum Sepolia required.');
    const owner = new Wallet(process.env.TESTNET_DEPLOYER_KEY, rpc);
    if (new Set([owner.address, relayer, verifier]).size !== 3) throw Error('Configure three distinct roles.');
    const artifact = compileContracts().RenderStudio;

    // Journal the signed transaction before submitting it. Retrying can only broadcast the same bytes.
    async function sendOnce(name, request) {
      if (!existsSync(file(name))) {
        const tx = await owner.populateTransaction(request);
        if (tx.gasLimit * (tx.maxFeePerGas ?? tx.gasPrice) > parseEther('0.01')) throw Error('Estimated Sepolia fee exceeds the deployment ceiling.');
        const raw = await owner.signTransaction(tx);
        save(name, { raw, hash: keccak256(raw), nonce: tx.nonce, from: owner.address });
      }
      const saved = load(name);
      if (saved.from !== owner.address) throw Error('Saved deployment belongs to another signer.');
      let receipt = await rpc.getTransactionReceipt(saved.hash);
      if (!receipt) {
        if (!await rpc.getTransaction(saved.hash)) {
          try { await rpc.broadcastTransaction(saved.raw); }
          catch (err) { if (!await rpc.getTransaction(saved.hash)) throw err; }
        }
        console.log('Awaiting', name, saved.hash);
        receipt = await rpc.waitForTransaction(saved.hash, 1, 180000);
      }
      if (!receipt || receipt.status !== 1) throw Error('Confirm the saved transaction before retrying: ' + saved.hash);
      return receipt;
    }
    const factory = new ContractFactory(artifact.abi, artifact.bytecode, owner);
    const creation = await sendOnce('deployment-tx', await factory.getDeployTransaction(relayer, verifier, owner.address));
    const address = getCreateAddress({ from: owner.address, nonce: load('deployment-tx').nonce });
    if (creation.contractAddress !== address) throw Error('Unexpected studio deployment address.');
    const market = new Contract(address, artifact.abi, rpc);
    const [token, configuredRelayer, configuredVerifier, configuredProvider, domain] =
      await Promise.all([market.token(), market.relayer(), market.verifier(), market.provider(), market.eip712Domain()]);
    if (configuredRelayer !== relayer || configuredVerifier !== verifier || configuredProvider !== owner.address) throw Error('Deployed studio roles differ from local roles.');
    const [marketCode, tokenCode] = await Promise.all([rpc.getCode(address), rpc.getCode(token)]);
    if ([marketCode, tokenCode].includes('0x')) throw Error('Expected deployed contract code.');
    const gas = await sendOnce('initial-relayer-funding', { to: relayer, value: parseEther('0.006') });
    const config = { market: address, token, reportDomainName: domain.name, fromBlock: creation.blockNumber, marketCodeHash: keccak256(marketCode), tokenCodeHash: keccak256(tokenCode), relayer, verifier, provider: owner.address };
    save('deployment', { chainId: 11155111, config, creation: creation.hash, initialFunding: gas.hash });
    console.log(JSON.stringify({ ...config, creation: creation.hash, initialFunding: gas.hash, relayerTestEth: formatEther(await rpc.getBalance(relayer)) }, null, 2));
  } finally { rpc.destroy(); }
}
if (!process.argv.includes('--prepare')) {
  try { await deploy(); }
  catch (err) { console.error(err.shortMessage || err.message?.split('\n')[0]); process.exitCode = 1; }
}
