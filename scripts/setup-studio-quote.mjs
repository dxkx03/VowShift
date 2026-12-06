import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AccountCreateTransaction, Client, Hbar, PrivateKey, TransactionId, AccountId } from "@hiero-ledger/sdk";
import { Wallet } from "ethers";
import { demoWallets } from "../services/agent/demo-wallets.mjs";
import { mirrorAccount } from "../services/agent/demo-accounts.mjs";
import { stateRoot } from "./evidence.mjs";

const dir = join(stateRoot, "studio-integrated");
mkdirSync(dir, { recursive:true, mode:0o700 });
const keyPath = join(dir, "hedera-buyer.json");
if (!existsSync(keyPath)) writeFileSync(keyPath, JSON.stringify({ key:Wallet.createRandom().privateKey }), {flag:"wx",mode:0o600});
const { key } = JSON.parse(readFileSync(keyPath, "utf8"));
const wallet = new Wallet(key);
const issuer = demoWallets().buyer;
const source = await mirrorAccount(issuer.address);
if (!source) throw Error("The testnet setup payer is unavailable.");
const journal = join(dir, "hedera-buyer-setup.json");
let saved = existsSync(journal) ? JSON.parse(readFileSync(journal, "utf8")) : null;
let target = await mirrorAccount(wallet.address);
if (!target) {
  const client = Client.forTestnet().setOperator(source.account, PrivateKey.fromStringECDSA(issuer.privateKey));
  client.setRequestTimeout(25000);
  try {
    if (saved) {
      const lookup = saved.transactionId.replace("@","-").replace(/(\d+)\.(\d+)$/, "$1-$2");
      const response = await fetch("https://testnet.mirrornode.hedera.com/api/v1/transactions/"+lookup);
      if (response.ok) {
        const {transactions} = await response.json();
        if (transactions.some(tx => tx.result === "INSUFFICIENT_TX_FEE" && !tx.nonce)) saved = null;
      }
    }
    const id = saved ? TransactionId.fromString(saved.transactionId) : TransactionId.generate(AccountId.fromString(source.account));
    if (!saved) {
      writeFileSync(journal+".tmp", JSON.stringify({transactionId:id.toString()}), {mode:0o600});
      renameSync(journal+".tmp", journal);
    }
    const buyerKey = PrivateKey.fromStringECDSA(key);
    const create = new AccountCreateTransaction().setTransactionId(id)
      .setECDSAKeyWithAlias(buyerKey.publicKey).setInitialBalance(new Hbar(1))
      .setMaxTransactionFee(new Hbar(3)).setTransactionMemo("Vowshift sponsored quote buyer");
    const signed = await create.freezeWith(client).sign(buyerKey);
    const sent = await signed.execute(client);
    const result = await sent.getReceipt(client);
    console.log("Hedera buyer account created",result.accountId?.toString(),sent.transactionId.toString());
  } finally { client.close(); }
  for (let tries=0; !target && tries<16; tries++) {
    await new Promise(resolve=>setTimeout(resolve,1800));
    target=await mirrorAccount(wallet.address);
  }
}
if (!target || target.key?._type!=="ECDSA_SECP256K1") throw Error("Dedicated buyer is awaiting testnet mirror confirmation.");
const publicPath=join(dir,"hedera-public.json");
writeFileSync(publicPath+".tmp",JSON.stringify({buyer:target.account, address:wallet.address, payee:"0.0.11761653"},null,2),{mode:0o600});
renameSync(publicPath+".tmp",publicPath);
console.log("Dedicated quote buyer",target.account,"balance in tinybars",target.balance.balance);
