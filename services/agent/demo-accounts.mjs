import { AccountId, Client, Hbar, PrivateKey, TransferTransaction } from "@x402/hedera";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { demoWallets } from "./demo-wallets.mjs";

export const mirror = "https://testnet.mirrornode.hedera.com";
export async function mirrorAccount(address) {
  const response = await fetch(mirror + "/api/v1/accounts/" + address + "?transactions=false", {
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Testnet mirror account lookup returned " + response.status);
  return response.json();
}
async function fundMissing(from, to, amount) {
  const target = await mirrorAccount(to.address);
  if (target) return target;
  const sender = await mirrorAccount(from.address);
  if (!sender || BigInt(sender.balance.balance) < amount + 5000000n)
    throw new Error("Fund the disposable testnet sending account first");
  const client = Client.forTestnet().setOperator(sender.account, PrivateKey.fromStringECDSA(from.privateKey));
  client.setRequestTimeout(20000);
  try {
    const transfer = new TransferTransaction()
      .addHbarTransfer(sender.account, Hbar.fromTinybars("-" + amount))
      .addHbarTransfer(AccountId.fromEvmAddress(0, 0, to.address), Hbar.fromTinybars(amount.toString()))
      .setMaxTransactionFee(new Hbar(1))
      .setTransactionMemo("Capacity Rights team testnet setup");
    const sent = await transfer.execute(client);
    const receipt = await sent.getReceipt(client);
    console.log("Testnet account setup", sent.transactionId.toString(), receipt.status.toString());
  } finally {
    client.close();
  }
  for (let i = 0; i < 30; i++) {
    await pause(2000);
    const record = await mirrorAccount(to.address);
    if (record) return record;
  }
  throw new Error("Waiting for the funded testnet account on the mirror");
}
export async function prepareAccounts() {
  const { buyer, agent, supplier } = demoWallets();
  const payer = await mirrorAccount(buyer.address);
  if (!payer) throw new Error("Hedera testnet buyer funding pending for " + buyer.address);
  const worker = await fundMissing(buyer, agent, 200000000n);
  const source = await fundMissing(agent, supplier, 20000000n);
  return { buyer: payer.account, agent: worker.account, supplier: source.account };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(await prepareAccounts());
  } catch (e) {
    console.error(e.status?.toString() ?? e.message?.slice(0, 200));
    process.exitCode = 1;
  }
}
