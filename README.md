# Vowshift

A buyer can resell a time-bound compute reservation before it starts. The new owner gets the workload credential and becomes the beneficiary of a capped, prefunded performance bond. A verifier measures the agreed workload, signs the readings, and anyone can submit the report to escrow for settlement.

[Watch the narrated laptop and phone demo and try a fresh reservation](https://vowshift.vercel.app/studio?network=sepolia#demo) · [Sepolia deal room](https://vowshift.vercel.app/evidence) · [Judge walkthrough](DEMO.md) · [Deployment evidence](DEPLOYMENTS.md)

## Try the live studio

Choose a scene and use **Reserve for 12 RSC**. The **Your reservation** panel follows one slot across Ethereum Sepolia and Hedera testnet. The studio manages the demo buyer accounts and pays the gas. [Open the live studio](https://vowshift.vercel.app/studio?network=sepolia)

1. **ENSv2 identifies the provider.** The Worker resolves the provider name at a specific block and checks that the wallet matches the render contract.
2. **Hedera pays for this quote.** A sponsored buyer pays the team quote desk 0.010 test HBAR through x402 and Blocky402. The transfer memo contains the slot ID. After Mirror Node confirms the transfer, the studio signs the quote for the selected scene and records its commitment.
3. **Bloxchain funds this bond.** A scoped role on the provider’s governed Account authorizes the studio market to lock 8 RSC from the Account. That same Sepolia transaction charges A 12 RSC, issues the render pass and records the paid quote commitment.
4. **Sell, render and settle.** B pays A 10 RSC for the pass. A’s old credential stops working. B renders four PNGs, receives compensation for measured shortfalls and the treasury recovers unused bond. Use **Download deal receipt** for the ENS block, quote, HBAR transaction, governed funding and subsequent slot receipts.

The test HBAR buyer and quote desk are team-operated. The studio uses a finite test HBAR budget and test ETH gas balance. A confirmed quote purchase and a funded reservation are separate network confirmations. Use the same tab to resume a pending reservation and reuse the original payment. A funded slot is open for 45 minutes. **Fast studio** uses offline demo credits for rehearsal.

For a local preview, run `npm ci` and `npm start`. Use `npm start -- --sepolia` to run the local interface against the hosted studio and its gas sponsor. The deal room contains a separate recorded TCR reservation, including its governed funding and benchmark. [Judge walkthrough](DEMO.md) · [Hosted runtime](apps/hosted/README.md)

## Run a reservation

Use Node.js 22.13 or later and npm. The default run issues disposable test credits, lists four independently bonded slots, compares signed offers, executes a two-wallet resale, revokes the former owner's access, measures the controlled endpoint over HTTP and settles on a local EVM. Each run creates fresh role keys and records its own receipts.

```sh
npm ci
npm test
npm run demo
npm run verify
npm start
```

Open [the local evidence dashboard](http://127.0.0.1:4173/evidence). A fresh checkout starts with an empty deal room. The local run button can produce new evidence. Existing installations also recognize the original configuration names and data directory. Each run's public snapshot and local chain database are under the ignored `.vowshift/runs/` directory. `npm run verify -- <run-id>` independently checks the chain receipts, original signed offers, report signature, raw sample hash and balance changes at settlement.

To exercise the full Bloxchain path locally, use `npm run demo -- --governed` and then `npm run verify`. This starts an Osaka-compatible Anvil node, deploys the published Bloxchain libraries and factory, mints a governed Account and locks each slot's bond through that Account. The Account's disallowed transaction produces a mined rejection. Its saved state can be reopened for verification. `npm run governance` runs a standalone policy proof.

On a Mac with Apple Intelligence and the Swift Foundation Models framework available, `VOWSHIFT_MODEL=apple npm run demo -- --governed` lets the on-device model choose among eligible signed offers. The run records the selection mode, rationale and verified economics. A deterministic policy handles an unavailable model. The agent also supports a locally running Ollama model through `OLLAMA_MODEL`.

## Run on a public testnet

1. Run `npm run setup:testnet` in a fresh checkout. It creates a private, git-ignored `.env` with disposable roles, prints the public faucet recipient and preserves any existing configured file. Fund that address with **Ethereum Sepolia** test ETH. The demo allocates gas to its buyer wallets, and to a broadcaster when governance is enabled. [Sepolia faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia)
2. Run `npm run demo:testnet` for direct provider funding and a locally operated HTTP provider. It deploys the test token, market and escrow on the selected testnet, signs the terms, waits through the real slot, and prints the result. Keep the process running through settlement. `--hour-slots` selects one-hour windows instead of the shortened demo.
3. Use `npm run demo:testnet -- --governed --hosted` for governed funding, ENS-based discovery and the publicly accessible controlled endpoint. This mode also requires registered provider/verifier names, the project Site origin and its private ingestion token. The provider/verifier records must correspond to the configured signing addresses. The Site uses its own protected storage for short-lived access tokens. The verifier's signing key stays with its operator. [Namespace and RFQ setup](services/agent/README.md) · [Hosted runtime](apps/hosted/README.md)
4. Use `npm run verify -- <run-id>` with an RPC for the same chain. Keep sufficient testnet gas for deployments and multiple blocks of confirmation. Each `demo` invocation creates a new market. Use the existing-market seed and service commands below when extending an existing installation.

Only Ethereum Sepolia and Base Sepolia are enabled for public EVM writes. The market, payment token, governed Account and escrow must share a chain. ENS lookups use Ethereum Sepolia. A Hedera evaluation pays for a service and its input. Its receipt carries the selected EVM deal ID.

To repeat the Hedera demonstration, use `node services/agent/demo-wallets.mjs` to display the testnet buyer's funding address. After funding, run `node --env-file=.env services/agent/demo-trade.mjs` against a recorded Sepolia offer set. The team buyer purchases an evaluation for 0.01 test HBAR and the service spends 0.003 test HBAR on its input. The agent documentation covers setup and independent verification. [Hedera setup](services/agent/README.md)

## Components

| Component | Entry point | Responsibility |
| --- | --- | --- |
| Contracts | `contracts/ReservationMarket.sol`, `contracts/BondEscrow.sol` | Signed listings, full per-slot allocation, ERC-721 rights, primary and secondary payment, immutable beneficiary, verifier settlement and timeout fallback. |
| Render studio | `contracts/RenderStudio.sol`, `apps/hosted/studio-session.mjs`, `apps/hosted/studio-chain.mjs` | Sponsored Sepolia purchases, ERC-721 ownership checks for rendering and RSC settlement from signed frame data. |
| Provider | `services/provider/` | Wallet challenge, credential activation, holder/version check on each job, controlled SHA-256 workload and verifier-authenticated samples. |
| Verifier | `services/verifier/` | Fixed sampling schedule, hash-checked results, raw artifact and signed EIP-712 report. |
| Procurement | `services/agent/` | ENS discovery, signature and constraint checks, offer ranking, optional model selection, bounded payments and replay-safe RFQ receipts. |
| Governance | `services/governance/` | Official Bloxchain Account, target and selector policies, signed actions and an inspectable onchain rejection. |
| Dashboard | `apps/web/`, `apps/hosted/` | Deal timeline, signed offers, raw measurements, payout arithmetic, roles and agent ledger. |
| Evidence | `scripts/demo.mjs`, `scripts/verify.mjs` | Capture public artifacts as actions occur and validate them independently against the chain. |

To deploy the general Vowshift catalog contracts on Ethereum Sepolia, run `node --env-file=.env scripts/deploy-market.mjs`. The deployment journal records the market, TCR and escrow addresses under the selected data directory’s `reservation-market/`.

For an existing testnet market, `node --env-file=.env scripts/seed.mjs` signs and funds new future slots. Use `--prepare-only` for signed intents for a governed funder, and `--resume <batch-id>` after interruption. To operate the Node implementation behind HTTPS, run `node --env-file=.env scripts/services.mjs provider` and `node --env-file=.env scripts/services.mjs verifier` in separate processes. The provider uses read-only RPC. Pass `VOWSHIFT_RUN_ID` or the explicit market, provider and verifier addresses to select the deployment.

## Economics and trust

The signed-offer market uses TCR with six decimals. A primary sale pays the provider. On resale, B pays A atomically. At the slot's start all transfer paths freeze. Escrow pays the holder at that point and refunds the balance to the original bond funder. If the funded principal is a governed Account, its refund returns to that Account.

```text
q      = min(1, throughput / throughputThreshold) × availability
payout = min(fundedBond, floor(primaryPrice × (1 − q)))
refund = fundedBond − payout
```

The contract keeps integer precision until the final payout calculation and floors in the token's smallest unit. The signed availability target is displayed alongside actual availability. A missed reporting deadline pays the full bond once. With primary price 12 TCR, bond 8 TCR and quality 0.70, the holder receives 3.60 TCR and the funder receives 4.40 TCR.

The demo provider serves a controlled CPU job. The two operator roles have separate signing keys and the team controls both. The verifier can misreport delivery, so the evidence contains its signed report and the raw observations. TCR and testnet gas are test assets. A buyer's recorded test payment from a team wallet counts as demo activity. External revenue requires an independently controlled paying customer.
