# Vowshift judge walkthrough

In the narrated demo, Buyer A books the Vowshift team’s CPU worker for **Amber dunes** on a laptop. Buyer B accepts A’s invitation on a phone and renders four PNGs while the worker rejects A’s old pass. Two frames meet the deadline. B receives 6 RSC from the bond and the treasury gets 2 RSC back. Select **Try a fresh reservation** below the player to run your own slot. [Watch and try](https://vowshift.vercel.app/studio?network=sepolia#demo) · [Filmed deal receipt](demo/Two-screen-reservation-receipt.json)

The Deal Room segment inspects an earlier Sepolia benchmark measured in TCR. Its timeline, 120 probe results and 8 TCR payout belong to that booking. [Open the filmed Deal Room](https://vowshift.vercel.app/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307)

Open a fresh live studio, select **Ethereum Sepolia**, and let a judge choose a scene. Click **Reserve for 12 RSC** and follow **Your reservation** as each network confirms its part. [Run a new deal](https://vowshift.vercel.app/studio?network=sepolia)

| Judge action | What to show |
| --- | --- |
| Reserve | ENSv2 resolves the provider and checks it against the studio contract. Open the resolution block. |
| Watch the quote payment | Open **View HBAR transfer**. The sponsored buyer pays 0.010 test HBAR for this quote. The transfer memo names this slot. |
| Watch the bond funding | Open **View funding transaction**. The official Bloxchain Account moves 8 RSC into escrow, A pays 12 RSC and receives the slot token. The funding event includes the paid quote commitment. |
| Sell | On A’s laptop, select **Invite another buyer** and copy the invitation link. Open it on B’s phone, tap **Accept as Buyer B**, then use **Test my old pass** on the laptop to see HTTP 403. The sale pays A 10 RSC. |
| Render and settle | Run B’s four PNGs. Congestion adds a 4.5-second queue to two frames against the four-second deadline. Settle to pay B any compensation and return unused bond to the governed treasury. |
| Take the evidence | **Download deal receipt** saves the slot, ENS lookup, signed Hedera quote, governed funding and transaction links. The exported record also includes timings and PNG digests when the frames have rendered. |

The buyer and quote desk use team-controlled testnet accounts. HBAR consensus precedes Sepolia settlement. If either takes time, retry in the same tab. The Worker reconciles the same quote payment and reservation. Allow 45 minutes from the confirmed reservation to finish the slot. **Fast studio** remains available for offline rehearsal.

For the governance segment, open the recorded governed Sepolia deal for slot 1. Its Market view shows the model’s choice, Verification has the signed benchmark, and Trust shows Bloxchain’s allowed funding and rejected operation. The Hedera ledger links to the team-operated evaluation of the earlier, directly funded reservation. [Governed Sepolia deal](https://vowshift.vercel.app/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307) · [Earlier reservation](https://vowshift.vercel.app/deal/0xa3c61faba0fe2b028ffd60250c532e0f75de5a8f58b35e32a6a184b949a28f0c)

Both human builders should use their own narration, at original speed and 720p or above. Preserve the transaction timestamps when editing the recording. Record genuine external providers, users or revenue only when available.

## Reproduce the fallback

For an open Render Studio slot past its 45-minute deadline, anyone can submit `RenderStudio.expire(slotKey)`. That transaction pays the full 8 RSC to the then-current holder. The slot key is the indexed value in the reservation event. To verify the three normal receipts and recompute settlement independently, run `node --env-file-if-exists=.env scripts/verify-studio.mjs <slotKey>`. Supply the four original files in order using repeated `--png <file>` arguments to check the signed image commitment as well. [Operator instructions](apps/hosted/README.md)

Run `node --test test/render-studio-contract.test.mjs test/studio-chain.test.mjs test/studio-session.test.mjs` for the studio lifecycle, disputed ownership, retries, missing reports and token transfers. The original TCR market’s deadline and payout tests are in `test/contracts.test.mjs`. Anyone can close its expired sold slot through `BondEscrow.settleMissingReport(slotId)`.
