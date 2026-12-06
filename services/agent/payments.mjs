import { x402Client, x402HTTPClient } from "@x402/core/client";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { ExactHederaScheme as Seller } from "@x402/hedera/exact/server";
import { ExactHederaScheme as Buyer } from "@x402/hedera/exact/client";
import {
  createClientHederaSigner,
  inspectHederaTransaction,
  isValidHederaEntityId,
  PrivateKey,
} from "@x402/hedera";
import { txId } from "./ledger.mjs";

export function authorizedTransferId(payload, sender, receiver, cap) {
  const tx = inspectHederaTransaction(payload.payload.transaction),
    amount = BigInt(payload.accepted.amount);
  if (
    payload.accepted.scheme !== "exact" ||
    payload.accepted.asset !== "0.0.0" ||
    payload.accepted.payTo !== receiver ||
    amount <= 0n ||
    amount > BigInt(cap) ||
    tx.hbarTransfers.length !== 2 ||
    tx.hasNonTransferOperations ||
    Object.keys(tx.tokenTransfers).length ||
    !tx.hbarTransfers.some((t) => t.accountId === sender && BigInt(t.amount) === -amount) ||
    !tx.hbarTransfers.some((t) => t.accountId === receiver && BigInt(t.amount) === amount)
  )
    throw new Error("Signed authorization contains unexpected transfers");
  return txId(tx.transactionId);
}

export function paymentEndpointAllowed(value, network, teamTestnetDemo = false) {
  const url = new URL(value);
  return (
    !url.username &&
    !url.password &&
    (url.protocol === "https:" ||
      (teamTestnetDemo === true &&
        network === "hedera:testnet" &&
        url.protocol === "http:" &&
        url.hostname === "127.0.0.1"))
  );
}

export async function hederaSeller(config) {
  const { network, account, price, facilitator } = config;
  if (
    !["hedera:testnet", "hedera:mainnet"].includes(network) ||
    !isValidHederaEntityId(account) ||
    !/^[1-9][0-9]*$/.test(price) ||
    !paymentEndpointAllowed(facilitator, network, config.teamTestnetDemo)
  ) {
    throw new Error("Invalid Hedera seller configuration");
  }
  const resource = new x402ResourceServer(new HTTPFacilitatorClient({ url: facilitator })).register(
    network,
    new Seller(),
  );
  await resource.initialize();
  const requirements = await resource.buildPaymentRequirements({
    scheme: "exact",
    network,
    payTo: account,
    price: { asset: "0.0.0", amount: price },
  });
  return {
    quoted: () =>
      resource.createPaymentRequiredResponse(requirements, {
        url: config.publicUrl,
        description: config.description || "Vowshift reservation evaluation",
        mimeType: "application/json",
      }),
    identify(payload) {
      return txId(inspectHederaTransaction(payload.payload.transaction).transactionId);
    },
    async verify(payload) {
      const req = resource.findMatchingRequirements(requirements, payload);
      if (!req) throw new Error("Payment does not match RFQ price and account");
      const result = await resource.verifyPayment(payload, req);
      if (!result.isValid || !isValidHederaEntityId(result.payer))
        throw new Error("Hedera payment failed verification");
      return { payer: result.payer, requirements: req };
    },
    async collect(payload, req, payer) {
      const id = txId(inspectHederaTransaction(payload.payload.transaction).transactionId);
      try {
        const settled = await resource.settlePayment(payload, req);
        if (settled.success && settled.network === network && txId(settled.transaction) === id) return settled;
      } catch {
        // A lost settle response can hide a successful charge. Reconcile only
        // the previously verified signed transfer against the public mirror.
      }
      const mirror = network.split(":")[1] + ".mirrornode.hedera.com";
      const response = await fetch(`https://${mirror}/api/v1/transactions/${id}`, {
        signal: AbortSignal.timeout(12000),
      });
      if (response.ok) {
        const { transactions } = await response.json();
        const tx = transactions.find(
          (t) => t.transaction_id === id && t.result === "SUCCESS" && !t.nonce && t.name === "CRYPTOTRANSFER",
        );
        if (tx && tx.transfers.every((t) => Number.isSafeInteger(t.amount))) {
          const gross = (accountId) =>
            tx.transfers.filter((t) => t.account === accountId).reduce((sum, t) => sum + BigInt(t.amount), 0n) +
            (id.startsWith(accountId + "-") ? BigInt(tx.charged_tx_fee) : 0n);
          if (gross(account) === BigInt(req.amount) && gross(payer) === -BigInt(req.amount))
            return { success: true, network, payer, transaction: id };
        }
      }
      throw new Error("Hedera settlement pending or failed");
    },
  };
}

export async function hederaPayments(config) {
  const { network, account, supplier, maxInput, price, facilitator, supplierUrl } = config;
  if (
    !["hedera:testnet", "hedera:mainnet"].includes(network) ||
    !isValidHederaEntityId(account) ||
    !isValidHederaEntityId(supplier) ||
    account === supplier
  )
    throw new Error("Invalid Hedera network or counterparties");
  if (!paymentEndpointAllowed(supplierUrl, network, config.teamTestnetDemo))
    throw new Error("HTTPS required for payment services");
  const seller = await hederaSeller(config);
  const key = PrivateKey.fromStringECDSA(config.key);
  const buyer = new x402Client()
    .register(network, new Buyer(createClientHederaSigner(account, key, { network })))
    .setSpendControls({ allowedAssets: [{ network, asset: "0.0.0", maxAmountPerPayment: maxInput }] })
    .registerPolicy((_version, options) =>
      options.filter(
        (o) =>
          o.network === network &&
          o.scheme === "exact" &&
          o.asset === "0.0.0" &&
          o.payTo === supplier &&
          BigInt(o.amount) > 0n &&
          BigInt(o.amount) <= BigInt(maxInput) &&
          (!o.extra?.assetTransferMethod || o.extra.assetTransferMethod === "cryptoTransfer"),
      ),
    );
  const buyerHttp = new x402HTTPClient(buyer);
  return {
    ...seller,
    async authorizeInput() {
      const first = await fetch(supplierUrl, { redirect: "error", signal: AbortSignal.timeout(12000) });
      if (first.status !== 402) throw new Error("Supplier must quote a paid x402 input");
      const quote = buyerHttp.getPaymentRequiredResponse((name) => first.headers.get(name));
      const payload = await buyerHttp.createPaymentPayload(quote);
      return {
        payload,
        transaction: authorizedTransferId(payload, account, supplier, maxInput),
        amount: payload.accepted.amount,
      };
    },
    async buyInput(authorization) {
      const response = await fetch(supplierUrl, {
        headers: buyerHttp.encodePaymentSignatureHeader(authorization.payload),
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error("Paid supplier input unavailable");
      const settlement = buyerHttp.getPaymentSettleResponse((name) => response.headers.get(name));
      if (
        !settlement.success ||
        settlement.network !== network ||
        txId(settlement.transaction) !== authorization.transaction
      )
        throw new Error("Supplier returned no matching settlement receipt");
      return { data: await response.json(), transaction: settlement.transaction, amount: authorization.amount };
    },
  };
}
