import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { localNetwork, publicNetwork } from '../services/governance/network.mjs';
import { runProof } from '../services/governance/proof.mjs';
import { json, stateRoot } from './evidence.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== '--testnet')) throw new Error('Usage: node scripts/governance.mjs [--testnet]');
const live = args[0] === '--testnet';
if (live && !process.env.BLOX_OFFER_FILE) throw new Error('BLOX_OFFER_FILE must identify a fresh signed offer JSON for the public testnet');
const signed = live ? JSON.parse(await readFile(process.env.BLOX_OFFER_FILE, 'utf8')) : undefined;
const network = live ? await publicNetwork() : await localNetwork();
try {
  const proof = await runProof(network, signed, tx => console.log(tx.label, tx.status, tx.hash));
  await mkdir(stateRoot, { recursive: true, mode: 0o700 });
  const temp = join(stateRoot, 'governance-' + randomUUID() + '.tmp');
  const output = join(stateRoot, 'governance.json');
  await writeFile(temp, json(proof), { mode: 0o600 });
  await rename(temp, output);
  console.log(proof.network, 'slot', proof.slotId, 'locked', proof.bondAmount, 'base units. Evidence saved to', output);
} finally {
  await network.close();
}
