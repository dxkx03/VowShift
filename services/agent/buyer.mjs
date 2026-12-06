import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { id, verifyMessage } from "ethers";
import { units } from "./evaluate.mjs";
import { authorizedTransferId, paymentEndpointAllowed } from "./payments.mjs";
import { txId } from "./ledger.mjs";

import { pathToFileURL } from "node:url";

export async function purchaseRfq(config, authorizationFile, privateKey) {
  const { url, network, account, serviceAccount, maxFee, request, expectedReceiptSigner } = config;
  if (
    !paymentEndpointAllowed(url, network, config.teamTestnetDemo) ||
    !["hedera:mainnet", "hedera:testnet"].includes(network) ||
    !account ||
    account === serviceAccount ||
    units(maxFee, "fee cap") < 1n ||
    !expectedReceiptSigner
  )
    throw new Error("Invalid RFQ purchase configuration");
  const signer = createClientHederaSigner(account, PrivateKey.fromStringECDSA(privateKey), { network });
  const client = new x402Client()
    .register(network, new ExactHederaScheme(signer))
    .setSpendControls({ allowedAssets: [{ network, asset: "0.0.0", maxAmountPerPayment: String(maxFee) }] })
    .registerPolicy((_v, opts) =>
      opts.filter(
        (o) =>
          o.network === network &&
          o.payTo === serviceAccount &&
          o.asset === "0.0.0" &&
          BigInt(o.amount) > 0n &&
          BigInt(o.amount) <= BigInt(maxFee) &&
          (!o.extra?.assetTransferMethod || o.extra.assetTransferMethod === "cryptoTransfer"),
      ),
    );
  const http = new x402HTTPClient(client),
    body = JSON.stringify(request);
  const binding = createHash("sha256").update(JSON.stringify(config)).digest("hex");
  const post = (headers) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(60000),
    });
  let authorized;
  try {
    const saved = JSON.parse(await readFile(authorizationFile, "utf8"));
    if (binding !== saved.binding) throw new Error("Saved authorization belongs to a different purchase");
    authorized = saved.authorized;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    const offer = await post({});
    if (offer.status !== 402) throw new Error("Expected an x402 fee quote");
    authorized = await http.createPaymentPayload(http.getPaymentRequiredResponse((k) => offer.headers.get(k)));
    await writeFile(authorizationFile, JSON.stringify({ binding, authorized }), { mode: 0o600, flag: "wx" });
  }
  const signedId = authorizedTransferId(authorized, account, serviceAccount, maxFee);
  const response = await post(http.encodePaymentSignatureHeader(authorized));
  if (!response.ok)
    throw new Error(
      `RFQ returned HTTP ${response.status}. Retrying this command reuses the same authorization.`,
    );
  const settlement = http.getPaymentSettleResponse((k) => response.headers.get(k));
  const result = await response.json(),
    receipt = result.receipt;
  if (
    !settlement.success ||
    settlement.network !== network ||
    txId(settlement.transaction) !== signedId ||
    receipt.requestId !== request.requestId ||
    receipt.network !== network ||
    receipt.evaluationHash !== id(JSON.stringify(result.decision)) ||
    verifyMessage(JSON.stringify(receipt), result.signature).toLowerCase() !==
      expectedReceiptSigner.toLowerCase() ||
    !receipt.payments.some(
      (p) =>
        p.kind === "evaluation" &&
        txId(p.transaction) === txId(settlement.transaction) &&
        p.amount === authorized.accepted.amount &&
        p.counterparty === account,
    )
  )
    throw new Error("Receipt or settlement does not match this evaluation");
  return result;
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [file, authorizationFile] = process.argv.slice(2);
  if (!file || !authorizationFile)
    throw new Error("Use buyer.mjs <purchase.json> <private-authorization-file>");
  console.log(
    JSON.stringify(
      await purchaseRfq(
        JSON.parse(await readFile(file, "utf8")),
        authorizationFile,
        process.env.HEDERA_BUYER_PRIVATE_KEY,
      ),
      null,
      2,
    ),
  );
}
