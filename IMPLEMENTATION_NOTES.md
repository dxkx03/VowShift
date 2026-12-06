# Implementation notes

## Product choices

- The hands-on render studio uses private, offchain demo credits. Its CPU renderer produces 512 × 320 PNGs. The worker times each job from the start of any queue wait through rendering, encoding and saving the image. A new slot has a four-second frame deadline and a one-frame-per-four-seconds throughput target. Choosing congestion adds 4.5 seconds to alternating jobs. The session records the agreed terms and settles the eight-credit bond from those observations.
- In a two-browser sale, the recipient accepts a one-time invitation and gets their own capability. The seller can observe the outcome and try their retired pass. The separate Sepolia deals document wallet ownership, the designated verifier’s signature and onchain settlement for the original contract benchmark.
- The self-operated provider runs a deterministic, throttled CPU SHA-256 workload. Hardware and reliability labels describe the prototype. There is no claim of H100 capacity or external provider consent.
- Each slot has a separate nonce, signed terms and escrow allocation. The first two fixture offers overlap so the buyer can compare them for one requested window. The standard public demo uses a two-minute measured slot. Four one-hour slots can be prepared with `--hour-slots`.
- The market freezes all ownership changes at the start. The first start or settlement call records the frozen owner. Access binds both the owner and a monotonically increasing ownership version, so selling and later reacquiring a reservation cannot revive old credentials.
- The fixed workload, input, latency budget, cadence and metric definitions are committed before listing. Raw samples include failed observations. The verifier refuses to sign a slot it missed. The team operates both provider and verifier, so a valid signature identifies the operator without proving operator independence.
- The payment formula uses measured availability directly. Missing the report deadline triggers the buyer-favourable full-bond payout. The prototype has no dispute procedure.
- The RFQ service has a deterministic, budget-constrained policy and an optional model-backed selection. Each result identifies its decision mode. The default expected-quality scenarios are labelled as assumptions.
- Direct-funded runs and governed runs are identified individually. The latter protect the allocation through Bloxchain. Escrow enforces active-slot custody, payout and funder restrictions. The EVM contracts never use a Hedera payment as proof of reservation ownership.
- On elapsed, unsold slots the funder can release the allocation through the market's expiry operation. Spent service credentials are short-lived and never included in the public evidence bundle.

## Evidence and submission

During the first public run, the demo's HTTP request to the measurement service timed out while the verifier continued recording. The saved report covers 120 scheduled observations and includes the interrupted service period. A recovery command submitted that original signed report to Sepolia. The full 8 TCR bond went to buyer B. The runner now starts measurement close to the signed window and the recovery command can inspect an interrupted run before relaying its report. [Settlement transaction](https://sepolia.etherscan.io/tx/0x4a1b351ed61db1b95d7c4adfa5f3130273f08a3b577a2db7c71dbab11ca59ed3)

`DEPLOYMENTS.md` lists confirmed networks, public links, remaining proof and known operating limitations. The Hedera demonstration can use separately keyed team-controlled participants. Keep that activity distinct from independently earned revenue and leave Most Profitable Agent unqualified without an external paying customer.

For the paid Hedera evaluation, the team buyer requested a reproducible comparison of genuine Sepolia offers as of block 12,282,032. Its paid input was the team supplier's 90% expected-delivery scenario. The evaluation and input services ran on loopback, while Blocky402 settled both x402 payments on Hedera testnet. The evaluator's signed receipt binds the two public transfers to the EVM deal. The governed reservation separately performed live ENS discovery and measured the public workload.

Codex assisted with planning, contract and service implementation, policy wiring, the dashboard, tests, deployment scripts and this documentation. A model-assisted procurement decision is recorded separately from that build assistance. The user supplied the project specification and funded the testnet demonstration. Each human builder should identify their own substantive contribution and prior related work in the submission. The team handles registration, the sponsor feedback form, human narration and final submission.

The team chose to keep its GitHub repository private. Anyone with the hosted deal URL can inspect public transactions, benchmark evidence and the testnet ledger. Reviewing the source on GitHub requires repository access.
