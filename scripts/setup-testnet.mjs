import { chmodSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { Wallet } from 'ethers';

const file = '.env';
const blank = existsSync(file) && statSync(file).size === 0;
if (!existsSync(file) || blank) {
  if (blank) chmodSync(file,0o600);
  const [deployer,broadcaster,recovery] = Array.from({length:3},() => Wallet.createRandom());
  const rpc = 'https://ethereum-sepolia-rpc.publicnode.com';
  const values = ['# Disposable Ethereum Sepolia roles. Keep this file private.',
    'SEPOLIA_RPC_URL='+rpc, 'ENS_SEPOLIA_RPC_URL='+rpc, 'TESTNET_DEPLOYER_KEY='+deployer.privateKey,
    'BLOX_BROADCASTER_KEY='+broadcaster.privateKey,'BLOX_RECOVERY_ADDRESS='+recovery.address,
    'BLOX_RECOVERY_KEY='+recovery.privateKey];
  writeFileSync(file,values.join('\n')+'\n',{mode:0o600,flag:blank?'a':'wx'});
}
process.loadEnvFile(file);
if (!process.env.TESTNET_DEPLOYER_KEY) throw new Error('An existing .env was preserved. Configure TESTNET_DEPLOYER_KEY there.');
console.log('Ethereum Sepolia faucet recipient: '+new Wallet(process.env.TESTNET_DEPLOYER_KEY).address);
console.log('RPC and signing keys stay in the local .env file.');
