import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Contract, ContractFactory, JsonRpcProvider, Wallet, keccak256, parseEther } from 'ethers';
import { compileContracts } from '../contracts/compile.mjs';
import { json, stateRoot } from './evidence.mjs';

const dir = join(stateRoot, 'reservation-market');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const rpc = new JsonRpcProvider(process.env.SEPOLIA_RPC_URL, undefined, { cacheTimeout: -1, pollingInterval: 1500 });
try {
  if ((await rpc.getNetwork()).chainId !== 11155111n) throw Error('Ethereum Sepolia required.');
  const provider = new Wallet(process.env.TESTNET_DEPLOYER_KEY, rpc);
  // Each signed deployment packet is durably saved before the first submission.
  // A rerun recovers its original receipt even if the first acknowledgement was lost.
  async function confirmed(step, request) {
    const file = join(dir, step + '.json');
    if (!existsSync(file)) {
      const block = await rpc.getBlock('latest');
      const tip = 1_000_000n;
      const tx = await provider.populateTransaction({ ...request, maxPriorityFeePerGas: tip, maxFeePerGas: block.baseFeePerGas * 2n + tip });
      if (tx.gasLimit * tx.maxFeePerGas > parseEther('0.025')) throw Error('Sepolia fee exceeds the deployment ceiling.');
      const raw = await provider.signTransaction(tx);
      writeFileSync(file, json({ hash: keccak256(raw), raw, from: provider.address }), { mode: 0o600, flag: 'wx' });
    }
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (saved.from !== provider.address) throw Error('Deployment journal belongs to a different operator.');
    let receipt = await rpc.getTransactionReceipt(saved.hash);
    if (!receipt) {
      if (!await rpc.getTransaction(saved.hash)) {
        try { await rpc.broadcastTransaction(saved.raw); }
        catch (error) { if (!await rpc.getTransaction(saved.hash)) throw error; }
      }
      receipt = await rpc.waitForTransaction(saved.hash, 1, 180000);
    }
    if (receipt?.status !== 1) throw Error('Confirm the recorded transaction before continuing: ' + saved.hash);
    console.log(step, receipt.hash, receipt.contractAddress ?? '');
    return receipt;
  }
  const { ReservationMarket, TestPaymentToken, BondEscrow } = compileContracts();
  const deploy = async (step, artifact, args) => confirmed(step, await new ContractFactory(artifact.abi, artifact.bytecode, provider).getDeployTransaction(...args));
  const tokenReceipt = await deploy('token', TestPaymentToken, []);
  const marketReceipt = await deploy('market', ReservationMarket, [tokenReceipt.contractAddress]);
  const token = new Contract(tokenReceipt.contractAddress, TestPaymentToken.abi, rpc);
  const market = new Contract(marketReceipt.contractAddress, ReservationMarket.abi, rpc);
  const escrow = new Contract(await market.escrow(), BondEscrow.abi, rpc);
  if (await token.name() !== 'Vowshift Test Credit' || await market.name() !== 'Vowshift Reservation' ||
      (await market.eip712Domain()).name !== 'Vowshift' || await escrow.market() !== market.target ||
      await escrow.token() !== token.target || await market.token() !== token.target) throw Error('Deployment identity mismatch.');
  const credits = await confirmed('initial-bond-credits', await token.mint.populateTransaction(provider.address, 32_000_000n));
  const manifest = {
    chainId: 11155111, provider: provider.address, market: market.target, escrow: escrow.target, token: token.target,
    domainName: 'Vowshift', fromBlock: marketReceipt.blockNumber, creation: marketReceipt.hash,
    tokenCreation: tokenReceipt.hash, initialBondCredits: credits.hash,
  };
  writeFileSync(join(dir, 'deployment.json'), json(manifest) + '\n', { mode: 0o600 });
  console.log(json(manifest));
} finally { rpc.destroy(); }
