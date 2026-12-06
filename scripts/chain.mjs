import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserProvider, JsonRpcProvider, Wallet, parseEther } from 'ethers';
import { stateRoot } from './evidence.mjs';

export async function connectChain(publicTestnet, dir) {
  if (!publicTestnet) {
    const { default: ganache } = await import('ganache');
    const node = ganache.provider({
      chain: { chainId: 31337, hardfork: 'shanghai' }, logging: { quiet: true },
      database: { dbPath: join(dir, 'chain') }, wallet: { totalAccounts: 4 },
    });
    const rpc = new BrowserProvider(node, undefined, { cacheTimeout: -1, pollingInterval: 50 });
    const signers = Object.values(node.getInitialAccounts()).map(a => new Wallet(a.secretKey, rpc));
    return { rpc, signers, close: async () => { rpc.destroy(); await node.disconnect(); } };
  }
  if (!process.env.SEPOLIA_RPC_URL || !process.env.TESTNET_DEPLOYER_KEY) {
    throw new Error('Set SEPOLIA_RPC_URL and TESTNET_DEPLOYER_KEY in .env for a public testnet run.');
  }
  const rpc = new JsonRpcProvider(process.env.SEPOLIA_RPC_URL, undefined, { cacheTimeout: -1, pollingInterval: 1500 });
  const chainId = (await rpc.getNetwork()).chainId;
  if (![11155111n, 84532n].includes(chainId)) { rpc.destroy(); throw new Error('Expected Ethereum Sepolia or Base Sepolia.'); }
  const deployer = new Wallet(process.env.TESTNET_DEPLOYER_KEY, rpc);
  const rolesDir = join(stateRoot, 'keys');
  mkdirSync(rolesDir, { recursive: true, mode: 0o700 });
  const keyPath = join(rolesDir, chainId + '-' + deployer.address + '.json');
  if (!existsSync(keyPath)) writeFileSync(keyPath, JSON.stringify(Array.from({length:3}, () => Wallet.createRandom().privateKey)), {mode:0o600,flag:'wx'});
  const roles = JSON.parse(readFileSync(keyPath, 'utf8')).map(key => new Wallet(key, rpc));
  return { rpc, signers: [deployer, ...roles], close: async () => rpc.destroy() };
}

export async function provisionTestGas(rpc, payer, buyers) {
  const perBuyer = parseEther(process.env.TESTNET_ROLE_GAS_ETH || '0.002');
  if (perBuyer <= 0n || perBuyer > parseEther('0.01')) throw new Error('Use a positive testnet role gas allowance of at most 0.01 ETH.');
  for (const wallet of buyers) {
    const current = await rpc.getBalance(wallet.address);
    if (current < perBuyer) await (await payer.sendTransaction({to:wallet.address, value:perBuyer-current})).wait();
  }
}

export async function readSlot(market, slotId) {
  const offer = await market.getOffer(slotId);
  const [owner,ownershipVersion] = await Promise.all([market.ownerOf(slotId), market.ownershipVersion(slotId)]);
  return { ...offer.toObject(), owner, ownershipVersion };
}
