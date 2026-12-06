import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Wallet } from 'ethers';
import { stateRoot } from '../../scripts/evidence.mjs';

export function demoWallets() {
  const dir = join(stateRoot,'keys');
  mkdirSync(dir,{recursive:true,mode:0o700});
  const file = join(dir,'hedera-team.json');
  if (!existsSync(file)) {
    const keys = Object.fromEntries(['buyer','agent','supplier'].map(role=>[role,Wallet.createRandom().privateKey]));
    writeFileSync(file,JSON.stringify(keys),{mode:0o600,flag:'wx'});
  }
  const keys = JSON.parse(readFileSync(file,'utf8'));
  return Object.fromEntries(Object.entries(keys).map(([role,key])=>[role,new Wallet(key)]));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const wallets=demoWallets();
  console.log('Hedera testnet mock-buyer funding address: '+wallets.buyer.address);
}
