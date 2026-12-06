# Procurement, ENS and Hedera operations

The default demo compares signed offers with a deterministic policy. A buyer supplies the machine class, region, earliest start, latest end, payment token and maximum primary price. Quotes use token base units. The evaluator checks EIP-712 signatures, applies those constraints, computes the estimated capped payout and ranks the remaining offers by net cost per unit of expected delivery. Each expected-delivery estimate carries its provenance. The resale buyer has its own token and price check.

An operator with a running Ollama instance can set `model` and `ollamaUrl` in the RFQ configuration. The service sends only numerical offer economics and eligible deal IDs. It revalidates signatures, budget and time after the model responds. The result reports `decisionMode` as `ollama`, `deterministic` or `deterministic-fallback` and preserves the reason for a fallback. [Ollama chat API](https://docs.ollama.com/api/chat)

## ENSv2 discovery and registration

Use Ethereum Sepolia for ENS, even when the market runs on a different supported chain. Obtain a parent namespace, attach its UserRegistry and create or obtain a Permissioned Resolver with permission for the operator to set addresses and text. The ENS app can perform the parent registration and setup. [Sepolia ENS app](https://sepolia.app.ens.domains/) · [ENS deployment catalog](https://docs.ens.domains/learn/deployments/) · [Subname registration](https://docs.ens.domains/ensv2/subnames/)

1. Set `ENS_SEPOLIA_RPC_URL` and `ENS_OPERATOR_PRIVATE_KEY` in the operator environment.
2. Create one local identity JSON file per role with `name` (full subname), `address` (agent wallet), `resolver` (deployed Permissioned Resolver), `expiry` (future Unix seconds), `role` (`provider` or `verifier`), `endpoint` (HTTPS service base), `capabilities`, `payment` and an optional `hederaAccount`.
3. Run `node services/agent/ens.mjs publish <identity.json>` for each identity. The script locates the attached subregistry from the official Sepolia root and registers the label to the operator with a zero per-name role bitmap. The namespace operator retains control through its registry roles. It writes address coin type 60, the URL and text records on the resolver, prints mined transaction hashes and reads back the identity. Existing matching labels can have records updated without registering again.
4. Verify in a clean process with `node services/agent/ens.mjs resolve <full-name> provider` or `verifier`. For a changed-record demonstration, publish the new endpoint and open a new RFQ. The provider's original signature pins the endpoint for existing bookings.

The agent uses viem and reads all records at the same recent block through the Universal Resolver. The provider endpoint exposes `GET /offers` returning `{"candidates":[...]}`. The catalog's provider signer, name, endpoint and verifier must match the resolved records. The RFQ server checks the listed state, stored offer terms and escrowed amount before quoting the candidates. [Resolver documentation](https://docs.ens.domains/resolution/)

## RFQ service

Use Node 22.13 or later. Run `node services/agent/server.mjs <config.json>`. Put local operator configuration and journal files in the ignored `.vowshift/` directory. The public HTTPS reverse proxy can expose `/discovery`, `/rfq/evaluate` and an optional `/ledger`. Configure a provider with signed, funded offers at its current endpoint.

| Configuration | Fields |
| --- | --- |
| Every deployment | `paymentMode` (`free` or `hedera`), `ensRpc`, `evmRpc`, `chainId`, `marketAddress`, `providerName`, `verifierName`. Optional `bind` (defaults to loopback), `port` (4021), `model`, `ollamaUrl`. |
| Hedera payment rail | `network` (`hedera:testnet` or `hedera:mainnet`), `account` (service agent ID), `supplier` (independent input provider's account ID), `supplierUrl` (HTTPS paid data endpoint), `facilitator` (for testnet, `https://api.testnet.blocky402.com`), and `publicUrl` (full public RFQ route). |
| Operation and caps | `price`, `maxInput` and `budget` as positive tinybar strings. The first is the evaluation fee. The others bound each input and the total allocation for this journal. `journal` gives the private SQLite filename. Set the agent's funded ECDSA `HEDERA_PRIVATE_KEY` and separate Ethereum-style signing key `RFQ_RECEIPT_PRIVATE_KEY` in the environment. Advertise the receipt signer's public address to buyers. |
| Public ledger | Optional `ledgerPeriod` object with explicit `from` and `through` consensus timestamps, plus `independentAccounts` containing only counterparties whose independence the operator confirmed. |

`GET /discovery` resolves both names and fetches the current provider catalog on every request. `POST /rfq/evaluate` takes the following JSON shape. Replace the illustrative capacity constraints, quote-token address and timestamps with the actual buyer request. Each purchase gets a new request ID.

```json
{
  "requestId": "<unique request ID of 16–100 URL-safe characters>",
  "constraints": {
    "machineClass": "<machine class>",
    "region": "<region>",
    "earliestStart": "<earliest Unix second>",
    "latestEnd": "<latest Unix second>",
    "paymentToken": "<test ERC-20 address>",
    "maxPrice": "<token base units>"
  }
}
```

In free mode, a successful response contains the signed-offer comparison and explicitly reports `paymentMode: free`. In Hedera mode, the agent sends the official SDK's HTTP 402 quote. The external buyer retries with its Hedera authorization. The agent pays the configured supplier for the actual input, evaluates the offers and settles the buyer's transfer using Blocky402. A receipt signed with Ethereum personal signing binds the request, decision hash, selected EVM deal ID and Hedera transaction IDs. The SDK's native transfer path does not place the EVM deal ID in its memo. Correlation lives in the signed receipt. [Blocky402 SDK examples](https://blocky402.com/docs/examples/)

The supplier must return a paid JSON resource containing `source` and `expectedDeliveryBpsByTermsHash`. Map each candidate's actual EIP-712 offer terms hash to a 0–10000 bps delivery estimate. Zero means the candidate supplies no usable capacity in the supplier's scenario. An unrelated paid API response cannot supply the required evidence.

A buyer runs `node services/agent/buyer.mjs <purchase.json> <private-authorization-file>` with its own funded `HEDERA_BUYER_PRIVATE_KEY`. The purchase config contains `url` (the HTTPS RFQ route), `network`, `account` (buyer), `serviceAccount`, `maxFee` in tinybars, `expectedReceiptSigner` and the request object above under `request`. Keep the authorization file private. A retry reads the same signed transfer, including after a network timeout, and validates the service signature and settlement receipt.

Run one service instance per journal and keep the same service, network and supplier identity when restarting. It reserves at most one input allocation per verified request and retains each signed supplier authorization before sending it. On a lost response, retry the original signed buyer request. If a supplier did settle but cannot replay the purchased response, reconcile with that supplier using the saved transaction ID. The lifetime cap remains reserved for unfinished jobs, so an ambiguous charge cannot trigger a fresh payment. The journal contains signed transactions and belongs on private persistent storage.

## Revenue and cost evidence

Run `node services/agent/ledger.mjs <ledger.json>` with `network` set to `testnet` or `mainnet`, `agent` set to the Hedera account ID, `independentAccounts`, `from`, `through` and the service `journal` path. The ledger is denominated in tinybars. It starts with a historical Mirror Node balance snapshot, replays transfers to the opening boundary, and pages through actual transactions to the closing boundary. It matches service receipts to successful native transfers with the exact sender, recipient and amount. Each entry has its HashScan link. Agent-paid transaction fees, team payments, other account changes and unmatched receipt IDs remain visible. [Hedera Mirror Node transactions](https://docs.hedera.com/reference/rest-api/transactions)

An operator must independently verify who controls the buyer and supplier. A second account number alone cannot establish that. Testnet balances and a local SDK test do not demonstrate real customer revenue. Sponsor evidence also needs a live, publicly reachable ENS-backed demo, funded names/accounts, and qualifying external transfers.

### Provisioning a new project namespace on Sepolia

`node --env-file=.env services/agent/namespace.mjs quote <project-label>` prepares a dedicated disposable ENS admin in the ignored evidence directory and shows its public address, live rent and commit delay. Fund that address with Sepolia gas. The provisioner uses that admin exclusively and has no mainnet path. It reads `ENS_SEPOLIA_RPC_URL` or `SEPOLIA_RPC_URL`.

`node --env-file=.env services/agent/namespace.mjs provision <project-label>` registers a one-year parent using the official Sepolia mock USDC (8.1 test USDC maximum), creates a UserRegistry and Permissioned Resolver through the official VerifiableFactory, and registers separately owned provider and verifier subnames. Confirmed public receipts go in `.vowshift/ens.json`. The admin key and commitment secret stay in the ignored `.vowshift/keys/` directory. The same command resumes after an interruption. [Registrar](https://docs.ens.domains/ensv2/eth-registrar/) · [Factory](https://docs.ens.domains/ensv2/verifiable-factory/)

For a provisioned parent, supply a public JSON object with `provider` and `verifier` entries, each containing the role's actual signing `address`, HTTPS `endpoint`, `capabilities` and `payment`. The provider may also have a second functioning `alternateEndpoint`. Run `namespace.mjs publish <project-label> <roles.json>` with the same Node/environment prefix. `change` resolves the existing record, updates the provider URL, resolves through a fresh client and opens the changed catalog. `restore` puts the canonical service URL back and repeats the read. `verify` reads both registered identities through the Universal Resolver.

### Team-controlled Hedera testnet trade

Run `node services/agent/demo-wallets.mjs` to see the buyer's disposable testnet EVM alias and fund it with test HBAR. `node --env-file=.env services/agent/demo-trade.mjs` creates the separate agent and supplier accounts if needed, buying one RFQ evaluation for 0.01 test HBAR and one supplier input for 0.003 test HBAR. Setup funds the agent with 2 test HBAR, then the supplier with 0.2 test HBAR. Every role is team-controlled. The two local HTTP endpoints bind to 127.0.0.1 and use the public Hedera testnet x402 facilitator for verification and settlement.

The supplier provides an explicit 90% delivery scenario. The agent verifies the historical EIP-712 signatures, availability and deposited bonds at the recorded Ethereum Sepolia listing block and applies the buyer's budget and window. The payment buys this analysis of previously listed reservations. The archived offer descriptions identify any locally hosted reservation endpoints.

The SQLite journals and private buyer authorization under `.vowshift/team-trade/` support retries of the same purchase. The verified buyer receipt is saved to `verified-result.json`. The public `.vowshift/ledger.json` shows the two signed balance changes and their HashScan links. It checks both successful transfers against the receipt, including the exact parties and amounts. When the account predates its first periodic balance snapshot, the replay starts with zero just before its confirmed creation. Setup transfers occurred before the recorded trade interval. Team payments generate zero independent revenue and zero independently sourced input purchases.

For a complete ENS change demonstration, run `node --env-file=.env services/agent/namespace.mjs exercise <project-label> <roles.json>`. It checks both public offer catalogs before changing the record and restores the canonical URL in a finally block. The evidence contains the before, changed and restored resolutions and the corresponding Sepolia transactions.

The recorded run used buyer `0.0.11761627`, agent `0.0.11761653` and supplier `0.0.11761654` on Hedera testnet. It selected the archived Sepolia slot with deal ID `0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c` at listing block 12282032. The supplier received 300,000 tinybars and the agent received 1,000,000 tinybars. The facilitator covered the two transfer fees. [Team supplier transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796557259-739031261) · [Team buyer transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796557259-993809470)

The recorded procurement walkthrough used `capacity-rights-4a1a.eth` on Ethereum Sepolia. Current Vowshift deployments use `provider.vowshift.eth` and `verifier.vowshift.eth`. The original namespace’s `provider` and `verifier` subnames resolve to the role-specific signing addresses and hosted service records. [Parent registration](https://sepolia.etherscan.io/tx/0x42c3b31dd0cc01035a107ede4c848cb7453b999eb0f814bd9f55ac385d6a1171) · [Resolver record publication](https://sepolia.etherscan.io/tx/0x861438d4d945df4156d2123125695403eb1f611c134600a6ba18e08603815621)

Set `VOWSHIFT_RUN_ID` to the hosted Sepolia run when exercising the namespace to also collect buyer RFQ proof. The command chooses the overlapping future window from the canonical and alternate listings and uses one 15 TCR budget for all three requests. Each request calls the evaluator's free HTTP endpoint, resolves ENS anew and verifies the signature, availability and bond onchain. It saves the original selection, changed selection and restored selection, together with their full signed terms and the resolver transaction references, in `.vowshift/ens-rfq.json`.

In hosted run `1796557701571-cf954228`, the same RFQ selected slot 3 at 12 TCR, then slot 4 at 13 TCR, then slot 3 again. Each offer carried an 8 TCR funded bond. The respective fresh resolution blocks were 12282117, 12282118 and 12282119. The compact dashboard projection is `.vowshift/discovery.json`. [Changed resolver record](https://sepolia.etherscan.io/tx/0x889d46b2b3f2954f2b7af6b3e6cfb65cab73936d1f26c74d5e4ce999ab24de16) · [Restored resolver record](https://sepolia.etherscan.io/tx/0xcbb4ca92406c8116124350aaa654a7dad6585da5dd249f688b81c9ffc5b0fb53)
