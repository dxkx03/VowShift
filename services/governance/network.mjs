import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { JsonRpcProvider, Wallet } from 'ethers';
import { createPublicClient, createWalletClient, defineChain, http, parseEther, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { baseSepolia, sepolia } from 'viem/chains';
import {
  resolveOfficialNetwork, assertNetworkIsOfficial, getOfficialAddress, getOfficialBasicMint, basicFactorySendGasLimit,
} from '@bloxchain/sdk';
import official from '@bloxchain/contracts/official-deployed-addresses.json' with { type: 'json' };

const require = createRequire(import.meta.url);

export async function deployContract(client, wallet, artifact, args = []) {
  const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('Deployment reverted: ' + hash);
  return receipt.contractAddress;
}

function linkLibraries(artifact, addresses) {
  let bytecode = artifact.bytecode;
  for (const libraries of Object.values(artifact.linkReferences)) {
    for (const [name, locations] of Object.entries(libraries)) {
      for (const { start, length } of locations) {
        const offset = 2 + start * 2;
        bytecode = bytecode.slice(0, offset) + addresses[name].slice(2) + bytecode.slice(offset + length * 2);
      }
    }
  }
  return { ...artifact, bytecode };
}

async function deployLocalCatalog(client, ownerWallet) {
  const addresses = {};
  for (const name of ['EngineBlox', 'SecureOwnableDefinitions', 'RuntimeRBACDefinitions',
    'GuardControllerDefinitions', 'BasicAccount', 'BasicFactory']) {
    const artifact = require('@bloxchain/contracts/artifacts/' + name + '.json');
    addresses[name] = await deployContract(client, ownerWallet, linkLibraries(artifact, addresses),
      name === 'BasicFactory' ? [addresses.BasicAccount] : []);
  }
  return {
    factory: addresses.BasicFactory, implementation: addresses.BasicAccount, mintGas: 16_777_216n,
    guardDefinitions: addresses.GuardControllerDefinitions, roleDefinitions: addresses.RuntimeRBACDefinitions,
  };
}

async function startAnvil(stateArgs = []) {
  const osArch = process.arch === 'x64' ? 'amd64' : process.arch;
  const binary = process.platform === 'win32' ? 'anvil.exe' : 'anvil';
  const executable = require.resolve('@foundry-rs/anvil-' + process.platform + '-' + osArch + '/bin/' + binary);
  const processHandle = spawn(executable, ['--host', '127.0.0.1', '--port', '0',
    '--accounts', '0', '--chain-id', '31338', '--hardfork', 'osaka', '--gas-limit', '100000000', ...stateArgs],
  { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise(resolve => processHandle.once('close', resolve));
  const close = async () => {
    if (!processHandle.killed) processHandle.kill('SIGINT');
    await exited;
  };
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { close(); reject(new Error('Local Anvil failed to start')); }, 10_000);
    processHandle.once('error', error => { clearTimeout(timer); reject(error); });
    processHandle.once('exit', code => { clearTimeout(timer); reject(new Error('Local Anvil exited with code ' + code)); });
    const stdout = createInterface({ input: processHandle.stdout });
    processHandle.stderr.resume();
    stdout.on('line', line => {
      const address = line.match(/Listening on (127\.0\.0\.1:\d+)/);
      if (address) { clearTimeout(timer); resolve('http://' + address[1]); }
    });
  });
  return { endpoint, close };
}

function clients(chain, endpoint, owner, broadcaster) {
  const transport = http(endpoint, { retryCount: 1 });
  const client = createPublicClient({ chain, transport, pollingInterval: chain.id === 31338 ? 20 : 1500, cacheTime: 0 });
  const wallet = account => createWalletClient({ chain, transport, account });
  return { chain, client, ownerWallet: wallet(owner), broadcasterWallet: wallet(broadcaster) };
}

export async function localNetwork({ dir, ownerKey = generatePrivateKey() } = {}) {
  const stateArgs = dir ? ['--dump-state', join(dir, 'anvil-state.json'), '--preserve-historical-states'] : [];
  const { close, endpoint } = await startAnvil(stateArgs);
  try {
    const chain = defineChain({ id: 31338, name: 'Vowshift local governance',
      nativeCurrency: sepolia.nativeCurrency, rpcUrls: { default: { http: [endpoint] } } });
    const owner = privateKeyToAccount(ownerKey);
    const [broadcaster, recovery] = Array.from({ length: 2 }, () => privateKeyToAccount(generatePrivateKey()));
    const network = clients(chain, endpoint, owner, broadcaster);
    for (const { address } of [owner, broadcaster]) {
      await network.client.request({ method: 'anvil_setBalance', params: [address, toHex(parseEther('100'))] });
    }
    const catalog = await deployLocalCatalog(network.client, network.ownerWallet);
    return { ...network, endpoint, close, catalog, recovery: recovery.address, network: 'Local Anvil · official package bytecode' };
  } catch (error) {
    await close();
    throw error;
  }
}

const ethersRpc = endpoint => new JsonRpcProvider(endpoint, undefined, { cacheTimeout: -1, pollingInterval: 30 });

export async function connectGovernedLocal(dir) {
  const ownerKey = generatePrivateKey();
  const governanceNetwork = await localNetwork({ dir, ownerKey });
  const rpc = ethersRpc(governanceNetwork.endpoint);
  try {
    const signers = [new Wallet(ownerKey, rpc), ...Array.from({ length: 3 }, () => new Wallet(generatePrivateKey(), rpc))];
    for (const signer of signers.slice(1)) {
      await rpc.send('anvil_setBalance', [signer.address, toHex(parseEther('100'))]);
    }
    return { rpc, signers, governanceNetwork, close: async () => { rpc.destroy(); await governanceNetwork.close(); } };
  } catch (error) {
    rpc.destroy();
    await governanceNetwork.close();
    throw error;
  }
}

export async function reopenGovernedLocal(dir) {
  const server = await startAnvil(['--load-state', join(dir, 'anvil-state.json')]);
  const rpc = ethersRpc(server.endpoint);
  return { rpc, close: async () => { rpc.destroy(); await server.close(); } };
}

export async function publicNetwork({ broadcasterKey = process.env.BLOX_BROADCASTER_KEY } = {}) {
  const { SEPOLIA_RPC_URL: endpoint, TESTNET_DEPLOYER_KEY: ownerKey,
    BLOX_RECOVERY_ADDRESS: recovery } = process.env;
  if (!endpoint || !ownerKey || !broadcasterKey || !recovery) {
    throw new Error('Set SEPOLIA_RPC_URL, TESTNET_DEPLOYER_KEY, BLOX_BROADCASTER_KEY, and BLOX_RECOVERY_ADDRESS');
  }
  const chainId = await createPublicClient({ transport: http(endpoint) }).getChainId();
  const chain = [sepolia, baseSepolia].find(value => value.id === chainId);
  if (!chain) throw new Error('Select Ethereum Sepolia or Base Sepolia for the public test proof');
  const network = clients(chain, endpoint, privateKeyToAccount(ownerKey), privateKeyToAccount(broadcasterKey));
  const selected = resolveOfficialNetwork(official, chain.id);
  assertNetworkIsOfficial(selected);
  const catalog = {
    ...getOfficialBasicMint(selected), mintGas: basicFactorySendGasLimit(selected),
    guardDefinitions: getOfficialAddress(selected, 'GuardControllerDefinitions'),
    roleDefinitions: getOfficialAddress(selected, 'RuntimeRBACDefinitions'),
  };
  return { ...network, catalog, recovery, close() {}, network: chain.name };
}
