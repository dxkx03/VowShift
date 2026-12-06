# Deployments and evidence

All public EVM receipts below use Ethereum Sepolia, chain ID `11155111`. TCR is a six-decimal test ERC-20. The RFQ service pays and charges HBAR on Hedera testnet. [Deal room](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/evidence) · [Recorded runs](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/api/runs)

## Governed reservation with public provider and verifier

The principal demonstration is run `1796557701571-cf954228`, deal `0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307`. Four provider-signed reservations on Ethereum Sepolia each received an 8 TCR bond from the same Bloxchain Account. Buyer A resolved the ENS roles, compared two eligible offers and purchased slot 1 for 12 TCR. Apple Foundation Models ran on the buyer operator’s Mac and selected the offer with scenario net cost of 10.8 TCR against 12.6 TCR for slot 2. Both estimates used 90% expected delivery. [Deal room](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307) · [Procurement evidence](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307#market) · [Run JSON](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/api/runs/1796557701571-cf954228)

| Evidence | Public records |
| --- | --- |
| Sepolia deployments | [Reservation market](https://sepolia.etherscan.io/address/0x8AbBefc33c30A094C2AB5662e8be7a9368994C2d) · [Escrow](https://sepolia.etherscan.io/address/0x88421618560E24311500a630C95B9aA5F4aE0B25) · [Test token](https://sepolia.etherscan.io/address/0x4ff8070F0543e92860FAF94417E7059c74Bb545d) |
| Sponsor Account | [Official factory](https://sepolia.etherscan.io/address/0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8) · [Official implementation](https://sepolia.etherscan.io/address/0xcD82b509a099B69e612eBC8c20bBe9f900b17402) · [Minted Account](https://sepolia.etherscan.io/address/0x27E80FE1d6fE8bA779B05fCe50440167969E33cC) · [Mint receipt](https://sepolia.etherscan.io/tx/0xbc31760c6e40a58650a71f4baa8a158d6164f72abd9e2e7f1a821c2d3bf25178) |
| Guard enforcement | [Allowed funding and slot-1 listing](https://sepolia.etherscan.io/tx/0xe46100e000cd29b76f65b93fb652652c31f25cd62748786fd6a0860ec2992318) · [Reverted call to prohibited target](https://sepolia.etherscan.io/tx/0x8f1628a06df575e928aefd5c29e9798d685960f1727784c60ce4391814bc1d20) |
| Change of holder | [Primary sale to A](https://sepolia.etherscan.io/tx/0x01de010883f3aec4bd66f3812a85c4a6c98dfa9700c818d4f9ae861bf7018fdf) · [10 TCR resale to B](https://sepolia.etherscan.io/tx/0xa6f298dbb11a37bd9a243089db4c2280ee06b9d94efcbd1e0f563ba9db6d92b6) |
| Team-operated verifier | [Signed report with exact raw artifact, pinned to chain, market and slot](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/verifier/reports/1?chainId=11155111&market=0x8AbBefc33c30A094C2AB5662e8be7a9368994C2d) |
| Escrow distribution | [Settlement in block 12,282,161](https://sepolia.etherscan.io/tx/0x3e08c72d3068e0389e99746b903ac006855077f16fa1c6e9ebd1ef0193eeea7c) |

The Account mint consumed 76,738,267 gas. Its policy bound the treasury to the provider, set an aggregate allowance of 32 TCR for the escrow, removed setup permissions, and authorized the funding selector against that escrow. Sending the same funding selector to the test-token address yielded `TargetNotWhitelisted` in simulation and a status-0 mined receipt. [Policy implementation](services/governance/policy.mjs) · [Recorded proof and decoded results](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/api/runs/1796557701571-cf954228)

The signed demonstration window ran from 12:02:49 to 12:04:49 UTC on December 6, 2026. The public service rejected A's prior credential after resale and completed B’s authenticated workload. Separately, all 120 scheduled verifier requests timed out against the signed 850 ms per-sample limit. Measured availability and throughput were both zero. The verifier signed the resulting artifact commitment, `0xe12c499e72ea0680cfe87c6fba2505b619f2729e855099f1f12db7419593b3b5`. The escrow accepted that signed report with `missingReport=false`, paid the full 8 TCR bond to B and refunded 0 TCR to the Account. B moved from 90 to 98 TCR and aggregate escrow fell from 32 to 24 TCR. The local Anvil rehearsal below demonstrates a positive 2.666667 TCR refund with partial service delivery. [Signed observations](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/verifier/reports/1?chainId=11155111&market=0x8AbBefc33c30A094C2AB5662e8be7a9368994C2d) · [Settlement logs](https://sepolia.etherscan.io/tx/0x3e08c72d3068e0389e99746b903ac006855077f16fa1c6e9ebd1ef0193eeea7c#eventlog)

Slots 3 and 4 were listed for December 7, 2026, 12:02:49–12:04:49 UTC, with the canonical and alternate hosted endpoints respectively. The ENS experiment below used these separately bonded offers. After their booking deadline the funded-listing APIs naturally omit the expired offers.

## Directly funded reservation

Buyer A purchased slot 1 for 12 TCR and transferred it to Buyer B for 10 TCR. The provider rejected A’s existing credential after the sale and accepted B's workload during the signed slot. The procurement agent applied its deterministic rule to two eligible signed offers.

| Item | Evidence |
| --- | --- |
| Run | `1796556732533-dfb89aa4` · [Deal view](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/deal/0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c) |
| Deal ID | `0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c` |
| Contracts | [Reservation market](https://sepolia.etherscan.io/address/0xe628462e6e9344E69A30e6Be1E0Bed740EdE75d3) · [Escrow](https://sepolia.etherscan.io/address/0x304eFEEb9F90cb82B15F4eE96109AEB586CcEB17) · [Test token](https://sepolia.etherscan.io/address/0x9c86696D3beb60C1d00D90d1A9E023702Ed2c20c) |
| Transactions | [Slot listing and 8 TCR bond](https://sepolia.etherscan.io/tx/0xe7bb836fe18e02f6bacb59be371233a46d6d2298ced5bda91c2a72bdd319e5b7) · [Primary purchase](https://sepolia.etherscan.io/tx/0x9e3f3aaa0db9fb6c0b7581ee30a602ce119e9e3d4438957b03f52060cb963836) · [Resale](https://sepolia.etherscan.io/tx/0xa0b1d9c362504915fe2ad6aaf635b1fd173bdd14b740d00d7754129bb8a70bdb) · [Settlement](https://sepolia.etherscan.io/tx/0x4a1b351ed61db1b95d7c4adfa5f3130273f08a3b577a2db7c71dbab11ca59ed3) |

The controlled worker ran on the operator’s machine from 11:40:27 through 11:42:27 UTC on December 6, 2026. The verifier recorded 120 scheduled samples. Thirty-nine returned the expected result, giving 32.50% measured availability and throughput of one job per second against a target of nine. The original client disconnected while the verifier continued sampling. Buyer B relayed the persisted, signed report before the 11:47:27 UTC deadline.

The escrow emitted `Settled` with `missingReport=false` and quality 361 basis points. Buyer B received the full 8 TCR cap, taking B’s balance from 90 to 98 TCR. The provider’s refund was zero and escrow fell from 32 to 24 TCR. The artifact commitment is `0x6566eab4762d2a2e86f3f6f031d9a2250e917b7eff8d0dd93fb3985a339ce482`. The public snapshot serves the same 120 observations used to recompute the signed artifact commitment. The public transaction input contains the original signed report and the settlement logs record the transfers. [Signed run evidence](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/api/runs/1796556732533-dfb89aa4) · [Raw samples](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/api/runs/1796556732533-dfb89aa4/artifact) · [Settlement receipt](https://sepolia.etherscan.io/tx/0x4a1b351ed61db1b95d7c4adfa5f3130273f08a3b577a2db7c71dbab11ca59ed3#eventlog)

### Independent replay

To reproduce the receipt and balance checks from a public snapshot, run these commands from the checkout after installing dependencies. Set `SEPOLIA_RPC_URL` to an archive-capable Ethereum Sepolia RPC in `.env`. The verifier reads contract state at the settlement block and the preceding block.

```sh
run_id=1796556732533-dfb89aa4
export CAPACITY_DATA_DIR="$(mktemp -d)"
mkdir -p "$CAPACITY_DATA_DIR/runs/$run_id"
curl --fail --silent --show-error \
  "https://capacity-rights-deal-room.cherryhen515.chatgpt.site/api/runs/$run_id" \
  -o "$CAPACITY_DATA_DIR/runs/$run_id/run.json"
npm run verify -- "$run_id"
```

For the governed run, substitute `1796557701571-cf954228` for the run ID. Its independently verified record contains 23 transactions. The verifier derives deal IDs and offer hashes, recovers signers, recomputes metrics and compensation, and checks the archived receipts against the chain. The directly funded run contains 16 transactions. The verifier’s unmodified artifact bytes are part of the snapshot. The contract also supports permissionless full-bond settlement after a missed reporting deadline. A separate local EVM test exercises that path and checks that a second claim reverts. [Verifier](scripts/verify.mjs) · [Escrow](contracts/BondEscrow.sol) · [Deadline test](test/contracts.test.mjs)

### Local demonstration fallback

Run `node scripts/demo.mjs --governed` to create a fresh, locally funded governed Account, execute a permitted bond allocation and a denied call, and take a reservation through settlement. Each replay records a new local chain database for offline verification. Set `CAPACITY_MODEL=apple` on a compatible Mac to enable on-device procurement. The verified local rehearsal `1796557306967-352d1c12` used Apple Foundation Models, recorded 23 EVM receipts and six real workload samples, paid 5.333333 TCR to B, and returned 2.666667 TCR to the governed Account. [Local walkthrough](DEMO.md) · [Governed runtime](services/governance/network.mjs)

## ENS identities

The team registered `capacity-rights-4a1a.eth` on Ethereum Sepolia and attached a V2 child registry and permissioned resolver. The initial identity publication was confirmed at block 12,282,049. A fresh resolution at block 12,282,085 returned both signing addresses and HTTPS endpoints shown below. Endpoint records can subsequently change. A booked slot’s signature commits to its original endpoint, benchmark, verifier and dates. [Parent registration](https://sepolia.etherscan.io/tx/0x42c3b31dd0cc01035a107ede4c848cb7453b999eb0f814bd9f55ac385d6a1171) · [Child registry](https://sepolia.etherscan.io/address/0x90208D10F9782799B9fe4357BF244D62c7b48D26) · [Resolver](https://sepolia.etherscan.io/address/0x2E0183ca9b673bB139A3C4A52C60D198a6A32e22) · [Role records](https://sepolia.etherscan.io/tx/0x861438d4d945df4156d2123125695403eb1f611c134600a6ba18e08603815621)

| Role | Registered name | Signing address | Public service |
| --- | --- | --- | --- |
| Provider | `provider.capacity-rights-4a1a.eth` | `0xB5d5f2c99411ff8a4d5C8338fb56331c80Dec60b` | [Workload manifest](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/provider/benchmark) · [Signed inventory](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/provider/offers) |
| Verifier | `verifier.capacity-rights-4a1a.eth` | `0x37B5D012Fa97b90f25b2C9F3310070a9660B2398` | [Verifier identity and active market](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/verifier/identity) |

The hosted provider uses the public benchmark `0x207f75757f809d7f3b50ca0df42bc90b7b41fb24169b52f940b5c780c9ce661a`. The earlier directly funded slot committed to the operator's loopback worker and its benchmark `0xadebc2eaaba27ca0bd8fba1952ea4f91272680313dfab211e5d5dd6ad645fe54`. View the signed offer when comparing runs. [Hosted API](apps/hosted/CAPACITY_API.md)

### Public record-change experiment

Three fresh RFQs for the same next-day time window resolved the same provider ENS name. The operator temporarily updated its endpoint and then restored it. Both eligible test offers carried their own provider signature and 8 TCR escrow bond. [Trust tab](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307#trust)

| Resolution block | Endpoint | Selected slot | Signed price | Evidence |
| --- | --- | --- | --- | --- |
| 12,282,117 | `/provider` | 3 | 12 TCR | [Slot 3 bond and terms](https://sepolia.etherscan.io/tx/0xe5135d9b64512f2f8a85ec94700513312df81ac179734804d877c51dc30d5529) |
| 12,282,118 | `/provider-v2` | 4 | 13 TCR | [Resolver update](https://sepolia.etherscan.io/tx/0x889d46b2b3f2954f2b7af6b3e6cfb65cab73936d1f26c74d5e4ce999ab24de16) · [Slot 4 bond and terms](https://sepolia.etherscan.io/tx/0xf82ae4bf1406c7d3da5daac9252ea87a910a13a1ac4972a1fe49e94359209075) |
| 12,282,119 | `/provider` | 3 | 12 TCR | [Resolver restoration](https://sepolia.etherscan.io/tx/0xcbb4ca92406c8116124350aaa654a7dad6585da5dd249f688b81c9ffc5b0fb53) |

The first and third RFQs returned deal `0xbb5075d9d6288a6cea7346efe4d4df138fb8676f8c391f6847d433c39eba9e93`. The middle RFQ returned `0x63a1b5a0f9ab1290f79e9668508ff89198e18e2325ae8a9cd3ac33d08d54df0c`. The governed demo had already bought slot 1 using its signed `/provider` endpoint. [Canonical provider inventory](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/provider/offers) · [Alternate provider inventory](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/provider-v2/offers)

## Hedera testnet accounting

Two successful native HBAR transfers share the direct Sepolia deal ID through the signed RFQ receipt. The team controls the buyer, evaluator and supplier. The evaluator account is `0.0.11761653`. [Evaluator account](https://hashscan.io/testnet/account/0.0.11761653)

| Payment | Amount | Public consensus evidence |
| --- | --- | --- |
| Evaluation fee from team buyer `0.0.11761627` | 0.010 HBAR to the evaluator | [HashScan](https://hashscan.io/testnet/transaction/0.0.7162784-1796557259-993809470) · [Mirror Node transaction](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7162784-1796557259-993809470) |
| Input purchased from team supplier `0.0.11761654` | 0.003 HBAR from the evaluator | [HashScan](https://hashscan.io/testnet/transaction/0.0.7162784-1796557259-739031261) · [Mirror Node transaction](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7162784-1796557259-739031261) |

The reconciled interval starts just after consensus time `1796557263.000000000` and ends at `1796557270.379003104`. The evaluator’s balance rose from 0.78129323 to 0.78829323 HBAR. The ledger classifies the team buyer payment as a team transfer, counts 0.003 HBAR of input spending, and records zero evaluator-paid fees. External revenue is zero, so net earnings under the external-revenue definition equal −0.003 HBAR. Qualifying independent input purchases are also zero. [Public status and ledger](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/api/status) · [RFQ service and reconciliation](services/agent/README.md)

<details>
<summary>Verify the signed cross-chain RFQ receipt</summary>

The evaluator signed the UTF-8 JSON bytes on the single line below using EIP-191. The receipt binds the selected EVM deal to the two Hedera transfer IDs. The evaluation hash commits to the evaluator’s decision.

```json
{"requestId":"team-testnet-rfq-1bc1d378-3a03-49af-96b6-4089b5ce276c","dealId":"0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c","evaluationHash":"0x1a3a4d3515e1713dd7ceeb64acccbd34ae95969745e11f62c1689380e7c39e46","network":"hedera:testnet","payments":[{"kind":"input","network":"hedera:testnet","counterparty":"0.0.11761654","amount":"300000","transaction":"0.0.7162784@1796557259.739031261","dealId":"0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c"},{"kind":"evaluation","network":"hedera:testnet","counterparty":"0.0.11761627","amount":"1000000","transaction":"0.0.7162784@1796557259.993809470","dealId":"0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c"}]}
```

Signer: `0xca85526F730c0777F382c161Cd54A70FCBD65aeD`

Signature: `0x35dc7b3f4c80562947852be89deaa693aaccc60b0d913e856d638ee6621f52cb42a7995611f5527d59633a0251947c0466b32a6958b4f65b66bfe24e359910f41b`

With ethers v6, `verifyMessage(JSON.stringify(receipt), signature)` recovers the signer. Preserve the JSON key order and string values. [Buyer receipt verification](services/agent/buyer.mjs)

</details>
