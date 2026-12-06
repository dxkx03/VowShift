# Capacity Rights judge walkthrough

Open the render studio in a fresh tab. Let a judge choose the artwork and operate the reservation. The studio runs live with its own credits. For the onchain segment, open the governed Sepolia deal for slot 1. Its market address ends in `94C2d`. The earlier, directly funded deal is the reservation referenced by the Hedera evaluation. [Live studio](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/) · [Governed Sepolia deal](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307) · [Earlier reservation](https://capacity-rights-deal-room.cherryhen515.chatgpt.site/deal/0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c)

| Time | On screen | Evidence |
| --- | --- | --- |
| 0:00–0:25 | Pick a scene, vary its view, then reserve the render slot. | The application creates a private session, funds the bond and issues A’s pass. |
| 0:25–0:55 | Show A’s proof frame. Transfer to B, or send a judge the buyer invitation and let them accept from their device. Try A’s old pass again. | The same provider that accepted A now returns HTTP 403. A separate recipient controls rendering and settlement from their own browser. |
| 0:55–1:30 | Pick the congested queue. Render with B’s pass and open a finished frame. | Each PNG comes from a real server-side render. Alternating jobs incur the controlled delay. |
| 1:30–2:00 | Settle the bond and download the artwork. | The recorded frame times determine the delivery score and B’s compensation in studio credits. |
| 2:00–2:35 | Switch to the Sepolia deal. Show A’s purchase, B’s resale and the signed settlement. | The ERC-721 changed hands, the seller received TCR, and escrow paid B. Open Market for the model’s choice or Verification for the original readings. |
| 2:35–3:00 | Open Trust and show Bloxchain's allowed funding and policy rejection for the governed run. | Distinct transactions, Account address, failed target and policy reason. |
| 3:00–3:15 | Open Agent ledger, give the operator assumptions and identify test activity. | HashScan links for actual transactions when present. The team-operated buyer does not establish external revenue. |

Both human builders should use their own narration, at original speed and 720p or above. Public slots use real network time. Move between completed onchain steps in the recording and show the original timestamps. For a reset, start a fresh run with the README command. The seed allocates fresh test tokens and bonds, issues new slot IDs and retains the previous evidence. Record genuine external providers, users or revenue only when available.

## Reproduce the fallback

The economic tests exercise the report deadline boundary, a complete outage, full delivery, the bond cap, unused-bond refunds and double-settlement rejection. Run `node --test test/contracts.test.mjs`. A separate expired sold slot on a public deployment can be closed by anyone through `BondEscrow.settleMissingReport(slotId)`.
