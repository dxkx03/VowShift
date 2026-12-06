import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import solc from 'solc';

const require = createRequire(import.meta.url);
const sourceFiles = ['ReservationMarket.sol', 'BondEscrow.sol', 'TestPaymentToken.sol', 'Terms.sol', 'RenderStudio.sol', 'GovernedRenderStudio.sol'];
let compiled;

export function compileContracts() {
  if (compiled) return compiled;
  const sources = Object.fromEntries(sourceFiles.map(name => [
    name, { content: fs.readFileSync(new URL(name, import.meta.url), 'utf8') },
  ]));
  const settings = {
    optimizer: { enabled: true, runs: 200 },
    viaIR: true,
    evmVersion: 'shanghai',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  };
  const output = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources, settings }), {
    import(importPath) {
      try { return { contents: fs.readFileSync(require.resolve(importPath), 'utf8') }; }
      catch { return { error: 'Unresolved Solidity import ' + importPath }; }
    },
  }));
  const errors = (output.errors ?? []).filter(issue => issue.severity === 'error');
  if (errors.length) throw new Error(errors.map(issue => issue.formattedMessage).join('\n'));
  compiled = {};
  for (const name of ['ReservationMarket', 'BondEscrow', 'TestPaymentToken', 'RenderStudio', 'GovernedRenderStudio']) {
    const { abi, evm } = output.contracts[name + '.sol'][name];
    compiled[name] = { abi, bytecode: '0x' + evm.bytecode.object };
  }
  return compiled;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, artifact] of Object.entries(compileContracts())) {
    console.log(name + ': ' + ((artifact.bytecode.length - 2) / 2) + ' bytes of deployment bytecode');
  }
}
