# Deployments and evidence

All public EVM receipts below use Ethereum Sepolia, chain ID `11155111`. TCR is a six-decimal test ERC-20. The RFQ service pays and charges HBAR on Hedera testnet. [Deal room](https://vowshift.vercel.app/evidence) · [Recorded runs](https://vowshift.vercel.app/api/runs)

## Vercel production studio

Vercel serves the studio, the narrated laptop and phone demo and the Deal Room. The existing Vowshift Worker operates the CPU renderer, sponsors testnet transactions and stores the reservation journal. [Watch and try](https://vowshift.vercel.app/studio?network=sepolia#demo)

The narrated film follows Amber dunes slot `0xe745bd14f2a383b1ef85c492768316e5445cb8d10d8d886b50da1a274cb02020`. A booked the slot on a laptop after ENS resolved `provider.vowshift.eth`, Hedera confirmed the 0.010 test HBAR quote payment, and Bloxchain locked the 8 RSC bond. B accepted on a phone for 10 RSC. A’s laptop received HTTP 403 while B’s phone displayed the first of four frames. Two met the four-second deadline. Settlement paid B 6 RSC and returned 2 RSC to the treasury. [Filmed receipt](demo/Two-screen-reservation-receipt.json) · [Quote payment](https://hashscan.io/testnet/transaction/0.0.7162784-1796573863-788219751) · [Bond and purchase](https://sepolia.etherscan.io/tx/0x1888458b72b88e466206509894a283c9f467c6577c45c2a5bde9de840a4c5a23) · [Resale](https://sepolia.etherscan.io/tx/0x846583747a0139cf6d15eecf22db6a2f3aa85098f17247e5e494f26ee7866b77) · [Settlement](https://sepolia.etherscan.io/tx/0x70689434b0dea5780d2daae1896e244cab5400136ff99f331e209cf190c65790)

In an earlier production check, a browser using the Vercel URL booked the Amber dunes reservation `0x4653baafd4c74597331e6df7ea18302683db8e30df262ac3d3dcff980625f149`. ENS resolved `provider.vowshift.eth` at block 12,283,263, Hedera confirmed the 0.010 test HBAR quote payment and the Bloxchain Account funded the 8 RSC bond. A paid 12 RSC and sold the slot to B for 10 RSC. [ENS block](https://sepolia.etherscan.io/block/12283263) · [Paid quote](https://hashscan.io/testnet/transaction/0.0.7162784-1796573379-407976632) · [Bond and purchase](https://sepolia.etherscan.io/tx/0xff27f3609cfd8694840828b2fa2e8f80d180e96d80e019d8283141fe1622fa5a) · [Resale](https://sepolia.etherscan.io/tx/0xbc448b60c77a72c888f38c12ce4644567c949d2bbf21399022b363e53df6868a)

The worker rejected A’s old pass with HTTP 403 and delivered four PNGs to B in 1.436, 6.067, 2.387 and 6.059 seconds. Two met the four-second deadline. Settlement paid B 6 RSC and returned 2 RSC to the treasury, leaving this slot’s escrow at zero. [Settlement receipt](https://sepolia.etherscan.io/tx/0x7adadd09a2440f3c2895e4d087aeeedf64e6565d180e02a2de9d9422675250db)

## Vowshift on Ethereum Sepolia

Fresh render reservations use the Vowshift Render Studio market deployed at block 12,283,059. Its RSC token is the Vowshift Render Studio Credit. The Bloxchain Account funds only this market’s reserve operation. The verifier signs settlements under the new market’s `Vowshift Render Studio` EIP-712 domain. [Studio market](https://sepolia.etherscan.io/address/0xc14221552a06670a7e47db65d8ca182Db2EdCb45) · [RSC token](https://sepolia.etherscan.io/address/0xA36093ec41e4997Db97294C2564B8DB01Cbf6a80) · [Treasury](https://sepolia.etherscan.io/address/0xad7b696DcF5D76Acc573c679a663DB075fC3bCF8) · [Market deployment](https://sepolia.etherscan.io/tx/0xf7b11210dd5532017bcb9d764777f3bdab005864b7c9c8c5f8ad981b43fd8fc5) · [Funding role](https://sepolia.etherscan.io/tx/0x8120dad44fd34b4c358de51d186338e8e487cef64874750c5613b888b66ab56f)

The live ENSv2 records for `provider.vowshift.eth` and `verifier.vowshift.eth` resolved at block 12,283,070 to the provider and RFQ verifier addresses on their Vowshift HTTPS endpoints. [Parent registration](https://sepolia.etherscan.io/tx/0xf1d9d0867cad5d77413289ec87537ea831f9aa505a26c000c43f0923163c4c5b) · [Published identities](https://sepolia.etherscan.io/tx/0x180a4f4c3e4b527e6c0132272dab2796eae99c2d62d78d71a309023cdc1219b1)

The general reservation market uses the `Vowshift` EIP-712 domain and issues Vowshift Reservation tokens. Its escrow holds the six-decimal Vowshift Test Credit (TCR). [Reservation market](https://sepolia.etherscan.io/address/0xb73Bb63715bBf4b87F4AF37Fb1A7BCaB2b8409aF) · [Bond escrow](https://sepolia.etherscan.io/address/0xf79d0296dD7aFEe50fb770F419dAe83238eb3894) · [Test credit](https://sepolia.etherscan.io/address/0x1040B893d1887b49C67c63b6A6fC86439e5D1204) · [Deployment transaction](https://sepolia.etherscan.io/tx/0xdc6dffba3fa81410254a10eff2f37e1f9ca3893c0f10a9bc5a999197ab8bccdf)

The Vowshift provider published four signed one-hour reservations for December 13, 2026, backed by 32 TCR in escrow. A read-only RFQ at block 12,283,091 resolved the two Vowshift names, compared the two eligible offers in the first window, and selected slot 1 at 12 TCR with an 8 TCR bond. [Public inventory](https://vowshift.cherryhen515.chatgpt.site/provider/offers) · [First funded listing](https://sepolia.etherscan.io/tx/0xed27c6ad3cd9f9f26ab1288c39a50b5fd6c39d3b8d5a6864bad7d107ceb4069b)

In the first verified Vowshift studio run, Buyer B bought the slot, Buyer A’s old pass returned HTTP 403, and B rendered four PNGs. Two frames arrived on time. Settlement paid B 6.112957 RSC and returned 1.887043 RSC to the treasury. [Hedera quote](https://hashscan.io/testnet/transaction/0.0.7162784-1796571072-881372600) · [Reserve and fund](https://sepolia.etherscan.io/tx/0xdc2f3b93bc57fa2fb3dce1d53325616a8daf668d31dd1170f06c38f3e4081bfd) · [Resale](https://sepolia.etherscan.io/tx/0x61581a15370fc1af990994725cbffaf2e083ae79dae85ff50b87582b9a4300a8) · [Settlement](https://sepolia.etherscan.io/tx/0xa409d212f66e1a356f7faff7fef9a9cba8435fcfca4fe2b917d3bb768e7bea36)

The previous 2:08 single-screen film follows the Amber dunes reservation `0x8b3def91da644613ea3df9fb364b85d50a5ec87d6c3549fc40c94321d2e975e7` on the Vowshift market. The worker rejected A’s pass after resale and rendered four frames for B. Two met the four-second deadline. Settlement paid B 6.611282 RSC and returned 1.388718 RSC to the treasury. [Filmed receipt](demo/Reservation-receipt.json) · [ENS block](https://sepolia.etherscan.io/block/12283160) · [Quote payment](https://hashscan.io/testnet/transaction/0.0.7162784-1796572082-253610135) · [Bloxchain funding](https://sepolia.etherscan.io/tx/0xf97c908b820fe45b928f114312234f54abe76fb56a3b9db6bfcee0eece212251) · [Resale](https://sepolia.etherscan.io/tx/0xec26c559d8ee311a454d91339720a978bf9771d58eca0be74a5bfbbe3bfa4def) · [Settlement](https://sepolia.etherscan.io/tx/0xc1f997d5e0a69efe8465a7bbf09189cdb952f2f48162df626b53862526e2cc69)

## Recorded render studio deployments

The governed studio market was deployed at Sepolia block 12,282,438. The Bloxchain factory created its treasury Account, and the treasury’s funding role permits `fundAndReserve` only on this market. Each reservation has its own quote payment on Hedera testnet. The Bloxchain funding event records the signed quote’s commitment alongside the same slot ID and the 8 RSC bond. [Open the live studio](https://vowshift.cherryhen515.chatgpt.site/studio?network=sepolia) · [Market deployment](https://sepolia.etherscan.io/tx/0x27e429787ddc2697d989596c0a1f465592cac0a4f2594ae05e72863470a08f23) · [Bloxchain Account](https://sepolia.etherscan.io/address/0xf536Ca79F614E5F19a2AFd371a07B1eB7Ec9Ef3c) · [Policy configuration](https://sepolia.etherscan.io/tx/0xf9d7b1caefd18c145c5c7761a821c572a73161b539faa58a602e4261ce571499)

The public studio completed slot `0x7b9aceed420e7e7be2b77b77d2b4836adec1ebcf9de4ed04e773760222fadb33`. Its Hedera memo names this slot, and Bloxchain Account operation 3 records its quote commitment `0xd93eab0c5d72e715d5d5723e6c1ec4547527d38fadb689fd5efabe95d881c014`.

| Step | Result | Public record |
| --- | --- | --- |
| Identify provider | ENSv2 resolved `provider.capacity-rights-4a1a.eth` to the provider wallet at block 12,282,449 | [Resolution block](https://sepolia.etherscan.io/block/12282449) |
| Purchase quote | Sponsored buyer `0.0.11762724` paid evaluator `0.0.11761653` 0.010 test HBAR. Blocky402 covered the network fee. Both trading accounts are team-operated. | [Hedera transfer and memo](https://hashscan.io/testnet/transaction/0.0.7162784-1796563196-739460844) |
| Fund and reserve | The Bloxchain Account locked 8 RSC, A paid 12 RSC to the treasury and received the slot | [Funded reservation](https://sepolia.etherscan.io/tx/0xb74e7d7cdec71a36d5de615f81663976c90f6be75405a716f7f2f14b0c7f5444) |
| Sell to B | B paid A 10 RSC and acquired the slot. The render worker rejected A’s next request with HTTP 403. | [Resale](https://sepolia.etherscan.io/tx/0xb966b83bf91ef434404078ec12af28e43b2861b69ea580ee534f39869bb9e76d) |
| Render and settle | Four frames took 2,148, 6,777, 2,195 and 6,846 ms. B received 6.656573 RSC, and 1.343427 RSC returned to the treasury. | [Settlement](https://sepolia.etherscan.io/tx/0x16e3cf0bd9a6bd8286ed7146c8180f48c5b58b1d659c980b006d537445b0e1a5) |

After settlement, download the deal receipt. The following command checks the signed quote against the Hedera Mirror Node, resolves ENS at the recorded block and replays the Bloxchain funding, resale and settlement on Sepolia. Set `SEPOLIA_RPC_URL` to an endpoint that supports historical contract calls. To verify the downloaded images themselves, use `--quote <downloaded-deal-receipt.json>` with one `--png <filename>` argument for each PNG in frame order.

```sh
npm run studio:verify -- <slot-id> --frames <downloaded-deal-receipt.json>
```

### Original direct-funded studio

In a fresh public reservation, ENSv2 resolved `provider.capacity-rights-4a1a.eth` to `0xB5d5f2c99411ff8a4d5C8338fb56331c80Dec60b` at Sepolia block 12,282,404. The studio matched it with the bond provider before submitting the purchase, which confirmed two blocks later. The visitor can repeat the name lookup and inspect the separate Bloxchain treasury and Hedera procurement integrations in the walkthrough. [Open sponsor walkthrough](https://vowshift.cherryhen515.chatgpt.site/studio#sponsors) · [Resolution block](https://sepolia.etherscan.io/block/12282404) · [ENS-checked purchase](https://sepolia.etherscan.io/tx/0x26bef700099189f5ecd3714a3bb77e21a1324f223fe51d288b8815cadb8058c1)

Opening the studio and reserving a scene creates a new ERC-721 slot. Its service-managed buyer accounts use the six-decimal Render Studio Credit (RSC). A dedicated relayer initially received 0.006 Sepolia ETH to cover visitor gas. The market was deployed in block 12,282,306. [Run a new slot](https://vowshift.cherryhen515.chatgpt.site/studio?network=sepolia) · [Market deployment](https://sepolia.etherscan.io/tx/0xece4ed82c5650d151a263bbef4894151118fe34039885a07257a26ec176a46d3) · [Slot contract](https://sepolia.etherscan.io/address/0x93Cc4D45F83C9c50dBB730994994108a9b2bb8f6) · [RSC](https://sepolia.etherscan.io/address/0x3acc144261f70656550a31DaCF54052AC6E4AAb0) · [Relayer funding](https://sepolia.etherscan.io/tx/0xf3ff4a718e8ab5a20e755aef0401c539d413ed4f80319e3e7425c61b06c486b4)

In this browser run, Buyer A received a proof frame. After the sale, the worker rejected A’s old pass with HTTP 403. B received four 512 × 320 PNGs with delivery times of 2,115, 7,074, 2,131 and 6,023 ms against a four-second deadline. Each downloaded image matched the worker’s SHA-256 digest.

| Browser action | Confirmed result | Sepolia receipt |
| --- | --- | --- |
| Reserve | A paid 12 RSC, received the slot and the market locked 8 RSC from the provider | [Block 12,282,332](https://sepolia.etherscan.io/tx/0x114a93eaee9fdd51dd50a5858bfb8c3c4875630be85d7c995550f070d5a94f57) |
| Sell to B | B paid A 10 RSC and became the ERC-721 owner | [Block 12,282,333](https://sepolia.etherscan.io/tx/0xfff7020697e4db9994071436114e6381af2a7a2064f6d4f8aec4798d62b32380) |
| Settle | B received 6.464625 RSC, the provider recovered 1.535375 RSC and the slot escrow closed | [Block 12,282,337](https://sepolia.etherscan.io/tx/0xfd2d978bd69908e937219d9e7dd7ef3d099a2883564130405731f45ea94ee188) |

In a separate two-browser run, a desktop seller invited a mobile buyer. The buyer accepted and rendered all four frames on time in the normal queue. A’s old pass returned HTTP 403. The settlement returned the full 8 RSC to the provider, and both browsers displayed the same result after refresh. [Reservation](https://sepolia.etherscan.io/tx/0x0f4255f8d77d9df2ac74c4d188f8dc48532b8d053214dc4ad07f8bb1e9fe797e) · [Guest purchase](https://sepolia.etherscan.io/tx/0x027e3c6a54295bae3837f56e76cb7431080e16b55ac1420647d3091347c2f8a7) · [Settlement](https://sepolia.etherscan.io/tx/0xbbe753091c1c12f33016a8e2aeb273d73b2b50c62e31bd081dfe8a3757f4a5ba)

To verify the congested run from a checkout, run the following read-only command. It checks the deployment, ownership, credit transfers, verifier signature, settlement arithmetic and historical balances against Sepolia.

```sh
npm run studio:verify -- 0xf8650e06e1cd80bb53fe6505185562979a7bc29f82bc155c2523e59cd5e6ab69
```

## Governed reservation with public provider and verifier

The principal demonstration is run `1796557701571-cf954228`, deal `0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307`. Four provider-signed reservations on Ethereum Sepolia each received an 8 TCR bond from the same Bloxchain Account. Buyer A resolved the ENS roles, compared two eligible offers and purchased slot 1 for 12 TCR. Apple Foundation Models ran on the buyer operator’s Mac and selected the offer with scenario net cost of 10.8 TCR against 12.6 TCR for slot 2. Both estimates used 90% expected delivery. [Deal room](https://vowshift.cherryhen515.chatgpt.site/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307) · [Procurement evidence](https://vowshift.cherryhen515.chatgpt.site/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307#market) · [Run JSON](https://vowshift.cherryhen515.chatgpt.site/api/runs/1796557701571-cf954228)

| Evidence | Public records |
| --- | --- |
| Sepolia deployments | [Reservation market](https://sepolia.etherscan.io/address/0x8AbBefc33c30A094C2AB5662e8be7a9368994C2d) · [Escrow](https://sepolia.etherscan.io/address/0x88421618560E24311500a630C95B9aA5F4aE0B25) · [Test token](https://sepolia.etherscan.io/address/0x4ff8070F0543e92860FAF94417E7059c74Bb545d) |
| Sponsor Account | [Official factory](https://sepolia.etherscan.io/address/0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8) · [Official implementation](https://sepolia.etherscan.io/address/0xcD82b509a099B69e612eBC8c20bBe9f900b17402) · [Minted Account](https://sepolia.etherscan.io/address/0x27E80FE1d6fE8bA779B05fCe50440167969E33cC) · [Mint receipt](https://sepolia.etherscan.io/tx/0xbc31760c6e40a58650a71f4baa8a158d6164f72abd9e2e7f1a821c2d3bf25178) |
| Guard enforcement | [Allowed funding and slot-1 listing](https://sepolia.etherscan.io/tx/0xe46100e000cd29b76f65b93fb652652c31f25cd62748786fd6a0860ec2992318) · [Reverted call to prohibited target](https://sepolia.etherscan.io/tx/0x8f1628a06df575e928aefd5c29e9798d685960f1727784c60ce4391814bc1d20) |
| Change of holder | [Primary sale to A](https://sepolia.etherscan.io/tx/0x01de010883f3aec4bd66f3812a85c4a6c98dfa9700c818d4f9ae861bf7018fdf) · [10 TCR resale to B](https://sepolia.etherscan.io/tx/0xa6f298dbb11a37bd9a243089db4c2280ee06b9d94efcbd1e0f563ba9db6d92b6) |
| Team-operated verifier | [Signed report with exact raw artifact, pinned to chain, market and slot](https://vowshift.cherryhen515.chatgpt.site/verifier/reports/1?chainId=11155111&market=0x8AbBefc33c30A094C2AB5662e8be7a9368994C2d) |
| Escrow distribution | [Settlement in block 12,282,161](https://sepolia.etherscan.io/tx/0x3e08c72d3068e0389e99746b903ac006855077f16fa1c6e9ebd1ef0193eeea7c) |

The Account mint consumed 76,738,267 gas. Its policy bound the treasury to the provider, set an aggregate allowance of 32 TCR for the escrow, removed setup permissions, and authorized the funding selector against that escrow. Sending the same funding selector to the test-token address yielded `TargetNotWhitelisted` in simulation and a status-0 mined receipt. [Policy implementation](services/governance/policy.mjs) · [Recorded proof and decoded results](https://vowshift.cherryhen515.chatgpt.site/api/runs/1796557701571-cf954228)

The signed demonstration window ran from 12:02:49 to 12:04:49 UTC on December 6, 2026. The public service rejected A's prior credential after resale and completed B’s authenticated workload. Separately, all 120 scheduled verifier requests timed out against the signed 850 ms per-sample limit. Measured availability and throughput were both zero. The verifier signed the resulting artifact commitment, `0xe12c499e72ea0680cfe87c6fba2505b619f2729e855099f1f12db7419593b3b5`. The escrow accepted that signed report with `missingReport=false`, paid the full 8 TCR bond to B and refunded 0 TCR to the Account. B moved from 90 to 98 TCR and aggregate escrow fell from 32 to 24 TCR. The local Anvil rehearsal below demonstrates a positive 2.666667 TCR refund with partial service delivery. [Signed observations](https://vowshift.cherryhen515.chatgpt.site/verifier/reports/1?chainId=11155111&market=0x8AbBefc33c30A094C2AB5662e8be7a9368994C2d) · [Settlement logs](https://sepolia.etherscan.io/tx/0x3e08c72d3068e0389e99746b903ac006855077f16fa1c6e9ebd1ef0193eeea7c#eventlog)

Slots 3 and 4 were listed for December 7, 2026, 12:02:49–12:04:49 UTC, with the canonical and alternate hosted endpoints respectively. The ENS experiment below used these separately bonded offers. After their booking deadline the funded-listing APIs naturally omit the expired offers.

## Directly funded reservation

Buyer A purchased slot 1 for 12 TCR and transferred it to Buyer B for 10 TCR. The provider rejected A’s existing credential after the sale and accepted B's workload during the signed slot. The procurement agent applied its deterministic rule to two eligible signed offers.

| Item | Evidence |
| --- | --- |
| Run | `1796556732533-dfb89aa4` · [Deal view](https://vowshift.cherryhen515.chatgpt.site/deal/0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c) |
| Deal ID | `0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c` |
| Contracts | [Reservation market](https://sepolia.etherscan.io/address/0xe628462e6e9344E69A30e6Be1E0Bed740EdE75d3) · [Escrow](https://sepolia.etherscan.io/address/0x304eFEEb9F90cb82B15F4eE96109AEB586CcEB17) · [Test token](https://sepolia.etherscan.io/address/0x9c86696D3beb60C1d00D90d1A9E023702Ed2c20c) |
| Transactions | [Slot listing and 8 TCR bond](https://sepolia.etherscan.io/tx/0xe7bb836fe18e02f6bacb59be371233a46d6d2298ced5bda91c2a72bdd319e5b7) · [Primary purchase](https://sepolia.etherscan.io/tx/0x9e3f3aaa0db9fb6c0b7581ee30a602ce119e9e3d4438957b03f52060cb963836) · [Resale](https://sepolia.etherscan.io/tx/0xa0b1d9c362504915fe2ad6aaf635b1fd173bdd14b740d00d7754129bb8a70bdb) · [Settlement](https://sepolia.etherscan.io/tx/0x4a1b351ed61db1b95d7c4adfa5f3130273f08a3b577a2db7c71dbab11ca59ed3) |

The controlled worker ran on the operator’s machine from 11:40:27 through 11:42:27 UTC on December 6, 2026. The verifier recorded 120 scheduled samples. Thirty-nine returned the expected result, giving 32.50% measured availability and throughput of one job per second against a target of nine. The original client disconnected while the verifier continued sampling. Buyer B relayed the persisted, signed report before the 11:47:27 UTC deadline.

The escrow emitted `Settled` with `missingReport=false` and quality 361 basis points. Buyer B received the full 8 TCR cap, taking B’s balance from 90 to 98 TCR. The provider’s refund was zero and escrow fell from 32 to 24 TCR. The artifact commitment is `0x6566eab4762d2a2e86f3f6f031d9a2250e917b7eff8d0dd93fb3985a339ce482`. The public snapshot serves the same 120 observations used to recompute the signed artifact commitment. The public transaction input contains the original signed report and the settlement logs record the transfers. [Signed run evidence](https://vowshift.cherryhen515.chatgpt.site/api/runs/1796556732533-dfb89aa4) · [Raw samples](https://vowshift.cherryhen515.chatgpt.site/api/runs/1796556732533-dfb89aa4/artifact) · [Settlement receipt](https://sepolia.etherscan.io/tx/0x4a1b351ed61db1b95d7c4adfa5f3130273f08a3b577a2db7c71dbab11ca59ed3#eventlog)

### Independent replay

To reproduce the receipt and balance checks from a public snapshot, run these commands from the checkout after installing dependencies. Set `SEPOLIA_RPC_URL` to an archive-capable Ethereum Sepolia RPC in `.env`. The verifier reads contract state at the settlement block and the preceding block.

```sh
run_id=1796556732533-dfb89aa4
export VOWSHIFT_DATA_DIR="$(mktemp -d)"
mkdir -p "$VOWSHIFT_DATA_DIR/runs/$run_id"
curl --fail --silent --show-error \
  "https://vowshift.cherryhen515.chatgpt.site/api/runs/$run_id" \
  -o "$VOWSHIFT_DATA_DIR/runs/$run_id/run.json"
npm run verify -- "$run_id"
```

For the governed run, substitute `1796557701571-cf954228` for the run ID. Its independently verified record contains 23 transactions. The verifier derives deal IDs and offer hashes, recovers signers, recomputes metrics and compensation, and checks the archived receipts against the chain. The directly funded run contains 16 transactions. The verifier’s unmodified artifact bytes are part of the snapshot. The contract also supports permissionless full-bond settlement after a missed reporting deadline. A separate local EVM test exercises that path and checks that a second claim reverts. [Verifier](scripts/verify.mjs) · [Escrow](contracts/BondEscrow.sol) · [Deadline test](test/contracts.test.mjs)

### Local demonstration fallback

Run `node scripts/demo.mjs --governed` to create a fresh, locally funded governed Account, execute a permitted bond allocation and a denied call, and take a reservation through settlement. Each replay records a new local chain database for offline verification. Set `VOWSHIFT_MODEL=apple` on a compatible Mac to enable on-device procurement. The verified local rehearsal `1796557306967-352d1c12` used Apple Foundation Models, recorded 23 EVM receipts and six real workload samples, paid 5.333333 TCR to B, and returned 2.666667 TCR to the governed Account. [Local walkthrough](DEMO.md) · [Governed runtime](services/governance/network.mjs)

## ENS identities

The team registered `capacity-rights-4a1a.eth` on Ethereum Sepolia and attached a V2 child registry and permissioned resolver. The initial identity publication was confirmed at block 12,282,049. A fresh resolution at block 12,282,085 returned both signing addresses and service URLs on the original studio hostname. The links below open the corresponding services on Vowshift. Endpoint records can subsequently change. A booked slot’s signature commits to its original endpoint, benchmark, verifier and dates. [Parent registration](https://sepolia.etherscan.io/tx/0x42c3b31dd0cc01035a107ede4c848cb7453b999eb0f814bd9f55ac385d6a1171) · [Child registry](https://sepolia.etherscan.io/address/0x90208D10F9782799B9fe4357BF244D62c7b48D26) · [Resolver](https://sepolia.etherscan.io/address/0x2E0183ca9b673bB139A3C4A52C60D198a6A32e22) · [Role records](https://sepolia.etherscan.io/tx/0x861438d4d945df4156d2123125695403eb1f611c134600a6ba18e08603815621)

| Role | Registered name | Signing address | Public service |
| --- | --- | --- | --- |
| Provider | `provider.capacity-rights-4a1a.eth` | `0xB5d5f2c99411ff8a4d5C8338fb56331c80Dec60b` | [Workload manifest](https://vowshift.cherryhen515.chatgpt.site/provider/benchmark) · [Signed inventory](https://vowshift.cherryhen515.chatgpt.site/provider/offers) |
| Verifier | `verifier.capacity-rights-4a1a.eth` | `0x37B5D012Fa97b90f25b2C9F3310070a9660B2398` | [Verifier identity and active market](https://vowshift.cherryhen515.chatgpt.site/verifier/identity) |

The hosted provider uses the public benchmark `0x207f75757f809d7f3b50ca0df42bc90b7b41fb24169b52f940b5c780c9ce661a`. The earlier directly funded slot committed to the operator's loopback worker and its benchmark `0xadebc2eaaba27ca0bd8fba1952ea4f91272680313dfab211e5d5dd6ad645fe54`. View the signed offer when comparing runs. [Hosted API](apps/hosted/CAPACITY_API.md)

### Public record-change experiment

Three fresh RFQs for the same next-day time window resolved the same provider ENS name. The operator temporarily updated its endpoint and then restored it. Both eligible test offers carried their own provider signature and 8 TCR escrow bond. [Trust tab](https://vowshift.cherryhen515.chatgpt.site/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307#trust)

| Resolution block | Endpoint | Selected slot | Signed price | Evidence |
| --- | --- | --- | --- | --- |
| 12,282,117 | `/provider` | 3 | 12 TCR | [Slot 3 bond and terms](https://sepolia.etherscan.io/tx/0xe5135d9b64512f2f8a85ec94700513312df81ac179734804d877c51dc30d5529) |
| 12,282,118 | `/provider-v2` | 4 | 13 TCR | [Resolver update](https://sepolia.etherscan.io/tx/0x889d46b2b3f2954f2b7af6b3e6cfb65cab73936d1f26c74d5e4ce999ab24de16) · [Slot 4 bond and terms](https://sepolia.etherscan.io/tx/0xf82ae4bf1406c7d3da5daac9252ea87a910a13a1ac4972a1fe49e94359209075) |
| 12,282,119 | `/provider` | 3 | 12 TCR | [Resolver restoration](https://sepolia.etherscan.io/tx/0xcbb4ca92406c8116124350aaa654a7dad6585da5dd249f688b81c9ffc5b0fb53) |

The first and third RFQs returned deal `0xbb5075d9d6288a6cea7346efe4d4df138fb8676f8c391f6847d433c39eba9e93`. The middle RFQ returned `0x63a1b5a0f9ab1290f79e9668508ff89198e18e2325ae8a9cd3ac33d08d54df0c`. The governed demo had already bought slot 1 using its signed `/provider` endpoint. [Canonical provider inventory](https://vowshift.cherryhen515.chatgpt.site/provider/offers) · [Alternate provider inventory](https://vowshift.cherryhen515.chatgpt.site/provider-v2/offers)

## Hedera testnet accounting

Two successful native HBAR transfers share the direct Sepolia deal ID through the signed RFQ receipt. The team controls the buyer, evaluator and supplier. The evaluator account is `0.0.11761653`. [Evaluator account](https://hashscan.io/testnet/account/0.0.11761653)

| Payment | Amount | Public consensus evidence |
| --- | --- | --- |
| Evaluation fee from team buyer `0.0.11761627` | 0.010 HBAR to the evaluator | [HashScan](https://hashscan.io/testnet/transaction/0.0.7162784-1796557259-993809470) · [Mirror Node transaction](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7162784-1796557259-993809470) |
| Input purchased from team supplier `0.0.11761654` | 0.003 HBAR from the evaluator | [HashScan](https://hashscan.io/testnet/transaction/0.0.7162784-1796557259-739031261) · [Mirror Node transaction](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7162784-1796557259-739031261) |

The reconciled interval starts just after consensus time `1796557263.000000000` and ends at `1796557270.379003104`. The evaluator’s balance rose from 0.78129323 to 0.78829323 HBAR. The ledger classifies the team buyer payment as a team transfer, counts 0.003 HBAR of input spending, and records zero evaluator-paid fees. External revenue is zero, so net earnings under the external-revenue definition equal −0.003 HBAR. Qualifying independent input purchases are also zero. [Public status and ledger](https://vowshift.cherryhen515.chatgpt.site/api/status) · [RFQ service and reconciliation](services/agent/README.md)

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
