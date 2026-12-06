import { mkdirSync, writeFileSync } from 'node:fs';
import { compileContracts } from '../contracts/compile.mjs';
const contracts = await compileContracts();
mkdirSync('artifacts', {recursive:true});
for (const [name, artifact] of Object.entries(contracts)) {
  writeFileSync('artifacts/' + name + '.json', JSON.stringify(artifact, null, 2));
  console.log(name + ' compiled');
}
