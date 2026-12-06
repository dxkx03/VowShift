# Vowshift two-screen voiceover

Record one voice track while playing the **2:43 two-screen film** from the beginning. The first 35 seconds explain what Vowshift solves. The working demo begins at **0:35**. Use the film’s clock throughout. The screen and action columns are visual cues. Read only the last column. [Play the two-screen film](Vowshift-Two-Screen-Demo.mp4)

Buyer A uses the laptop and Buyer B uses the phone. They are separate sessions on one reservation. In the handoff, the laptop is on the left and the portrait phone is on the right. When the four frames arrive, their enlarged PNGs take over the left side.

Say ENS as “E-N-S,” HBAR as “aitch-bar,” x402 as “ex four-oh-two,” and ParticleCS as “Particle C-S.” A studio credit is one RSC.

## Take 1 · Introduction and live reservation

| Film clock | Screen | What to watch | What to say |
| --- | --- | --- | --- |
| 0:00 | Introduction | Vowshift and the booking | Vowshift is a marketplace for compute time. Teams book time on a provider’s machine and can resell their slot. |
| 0:10 | Introduction | The scheduling problem | Imagine an animation studio books Friday afternoon to render a scene. The scene slips to Monday. They’ve paid for hours another studio could use. |
| 0:22 | Introduction | Transferable slot and bond | That second studio buys the slot and gets the pass to run the job. The provider puts up a bond that pays the new holder if delivery falls short. |
| 0:35 | Laptop · Buyer A | Choose Amber dunes and reserve | I’m Buyer A on the laptop, booking four frames on our CPU worker. Vowshift manages the buyer accounts and pays the gas. No wallet setup. |
| 0:48 | Laptop · Buyer A | Provider lookup | ENS version two resolves provider dot Vowshift dot eth. Its address matches the provider in the Sepolia contract. |
| 0:57 | Laptop · Buyer A | Paid quote | Hedera confirms our x402 payment of one hundredth of a test HBAR. That buys the quote for this booking. |
| 1:06 | Laptop · Buyer A | Bond confirmed | Bloxchain from ParticleCS locks eight of the provider’s credits in escrow. In that same transaction, A pays twelve credits and gets the pass. |
| 1:17 | Laptop · Buyer A | A’s proof frame | Here’s A’s proof frame. The worker accepted my pass before the sale. |
| 1:24 | Laptop · Buyer A | Invite another buyer | Now I’ll invite another buyer. I’ll open the invitation on my phone while the laptop stays with A. |
| 1:34 | Phone · Buyer B | Invitation opens · Accept as Buyer B | On my phone, the invitation opens the same Amber dunes booking. Here’s “Accept as Buyer B.” |
| 1:42 | Phone · Buyer B | Accept as Buyer B | I’ll accept. B pays A ten credits. The pass and the right to compensation move to B in that same transaction. |
| 1:52 | Phone · Buyer B | Start B’s render | On my phone, I’ll render as B. |
| 1:56 | Laptop · Buyer A | Test my old pass | Meanwhile, does the laptop’s old pass still work? |
| 2:00 | Laptop and phone | A’s pass rejected while B renders | Four-oh-three. The worker rejected A while B’s job was running. |
| 2:06 | Phone and PNG close-up | B’s first PNG | That’s B’s first PNG, drawn on the booked worker. |
| 2:12 | Phone and PNG close-up | B’s second PNG | The worker checks B’s pass before every frame. |
| 2:18 | Phone and PNG close-up | B’s third PNG | We slowed the queue for frames two and four. |
| 2:23 | Phone and frame grid | See the four delivered frames | All four came back. Two met the four-second deadline. Our verifier signs the timings and a fingerprint of the images. |
| 2:33 | Phone · Buyer B | Settle the bond | I’ll settle from B’s screen. |
| 2:37 | Phone · Buyer B | Read B’s payout | B gets six credits, and two go back to the treasury. |

## Take 2 · Deal Room and business plan · 1:07

For the optional Deal Room tour, record a second audio file while playing the clip from zero. In a combined edit, it starts at **2:43** and ends at **3:50**. This governed Sepolia booking uses test credits (TCR) and a CPU benchmark. The two-screen film uses render studio credits (RSC) and four PNGs. [Play the Deal Room clip](Deal-room-voiceover-reference.mp4) · [Explore its reservation](https://vowshift.vercel.app/deal/0x2e8aee4325bd112abf0e7ae56d645c643473363e78eb41a8c9ac8f281ad52307)

| Take 2 clock | On screen in the private clip | What to say |
| --- | --- | --- |
| 0:00 | Deal room → top banner. Point at network, slot and status. | This is the Deal room, where anyone can audit a booking. Here’s a separate Sepolia reservation in test credits. Start with the network, slot number and status. |
| 0:13 | Point across the four amounts, then down to Reservation timeline. | A paid twelve. B paid A ten. The provider locked eight. Holder payout shows what B actually received. Follow the timeline and open a receipt to check a transfer. |
| 0:28 | Click Inspect report →. Show Benchmark latency and Bond distribution. | Each bar times a test job. All one hundred and twenty timed out. That explains why B got the full eight credits and the funder got zero back. |
| 0:42 | Show Market, Trust, then Agent ledger → Economic result. | Market compares signed offers. Trust identifies the operators. Agent ledger tracks quote income and costs. Our team funded the test payments. External revenue is zero. |
| 0:54 | Hold on Economic result, then return to Open render studio. | We’d charge providers per completed booking and sell quote comparisons. First we’d pilot with independent GPU operators and verifiers, then connect more providers through one booking API. |

For a longer live walkthrough, use the field-by-field speaking notes. They cover the cards, tabs, receipt links and which numbers to read together. [Deal room recording guide](Deal-room-recording-guide.md)

## Recording notes

The Vowshift team operates the CPU worker, verifier, quote buyer and quote desk. The Hedera memo identifies the slot. The signed quote commits to the Hedera receipt, and the Sepolia funding transaction records the quote commitment for that same slot.

A paid the treasury 12 RSC to reserve. The treasury locked an 8 RSC bond, and B paid 10 RSC directly to A at resale. The studio relayer covered Sepolia gas in test ETH.

**Who would pay Vowshift?** The proposed customer is a compute provider that pays Vowshift a disclosed fee when a booking completes. A buyer or procurement agent could separately pay for a comparison of signed offers. A viable fee would have to cover sponsored gas, verification and operations. The current contracts allocate the full purchase and resale prices to their recipients. The team-paid Hedera transaction demonstrates metered quotes. External customer revenue recorded so far is zero.

**What would it take to scale?** The next pilot would pair an independent GPU operator with a customer and a separately operated verifier. They would agree on a workload, performance target and process for disputed measurements before accepting paid jobs. Once that works across providers, a booking API could expose their regions, hardware, available time windows and collateral on the same terms. Today the team operates the CPU worker and verifier used in the film.

For this Amber dunes reservation, the four measured times including queue waits were **1.289, 6.062, 2.358 and 6.083 seconds**. 2 of 4 met the four-second deadline. The verifier signed the times and a fingerprint of the four PNGs.

The contract applied `(2 / 4) × min(1, 16 / 15.792)` as the share of service delivered. It applied the shortfall to the original 12 RSC price and capped compensation at 8 RSC. Settlement paid **6 RSC to B** and returned **2 RSC to the treasury**.

The two-screen slot ID is `0xe745bd14f2a383b1ef85c492768316e5445cb8d10d8d886b50da1a274cb02020`. [Two-screen receipt](Two-screen-reservation-receipt.json) · [ENS lookup block](https://sepolia.etherscan.io/block/12283299) · [Hedera quote](https://hashscan.io/testnet/transaction/0.0.7162784-1796573863-788219751) · [Bloxchain funding](https://sepolia.etherscan.io/tx/0x1888458b72b88e466206509894a283c9f467c6577c45c2a5bde9de840a4c5a23) · [Resale](https://sepolia.etherscan.io/tx/0x846583747a0139cf6d15eecf22db6a2f3aa85098f17247e5e494f26ee7866b77) · [Settlement](https://sepolia.etherscan.io/tx/0x70689434b0dea5780d2daae1896e244cab5400136ff99f331e209cf190c65790)

The earlier 2:08 single-screen cut follows its own reservation. [Single-screen film in the project history](https://github.com/star-gazer111/Vowshift/blob/0219bad2182ec2d8a08d3e18bd88460dabdbfd88/demo/Vowshift-Judge-Demo.mp4) · [Its receipt](Reservation-receipt.json)
