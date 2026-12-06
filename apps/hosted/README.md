# Hosted render studio and evidence viewer

Build the Worker with `node scripts/build-hosted.mjs`. It writes `dist/server/index.js` with the studio, CPU renderer and evidence dashboard. To include recorded evidence from a completed run, add `--seed-run latest --seed-governance`. Use `--seed-ledger` with a reconciled ledger in the evidence directory. `--out <path>` selects a different build destination.

## Sepolia studio

Every new Sepolia reservation resolves the provider name through ENSv2 and checks its wallet against both the configured provider and the immutable provider on the studio contract. The session stores the name, address and resolution block before gas is spent. Existing reservations use their original terms. A self-hosted deployment can set `ENS_PROVIDER_NAME` to its provider’s registered name.

The read-only `GET /api/sponsors/ens`, `/api/sponsors/bloxchain/fund`, `/api/sponsors/bloxchain/blocked` and `/api/sponsors/hedera` routes power the walkthrough. The Bloxchain checks reconstruct the guard’s policy for the original transactions. Historical RPC replay is identified when available. The Hedera check reconstructs the x402 terms, matches the Mirror Node transfers and verifies the signed RFQ. Each route reports upstream verification failures to the visitor.

The homepage defaults to **Ethereum Sepolia** on a configured deployment. The browser keeps a private capability in tab storage and the Worker represents each buyer through a dedicated demo address. The relayer pays the gas. Reservation, resale and bond settlement each produce a new public transaction. The Worker checks the current ERC-721 holder before rendering a proof or delivery frame. A second browser can claim the buyer invitation and finish the session.

Buyer A pays 12 RSC to reserve a slot backed by an 8 RSC bond. B pays A 10 RSC at resale. The verifier signs the four server-recorded frame times and a commitment to the saved images. On settlement the contract computes the payout and refund. The interface displays confirmed block numbers, explorer links and RSC balances at the receipt block. Escrow covers the current slot. The Bloxchain treasury balance covers all governed slots. A reservation expires 45 minutes after its purchase block. Anyone may call `expire(slotKey)` on an overdue open slot to pay the full bond to its holder.

### Integrated sponsor deployment

Run `node --env-file=.env scripts/deploy-governed-studio.mjs` to provision the official Account, scoped role, render market and dedicated Sepolia relayer. The operator retains the treasury administration key locally. Run `node --env-file=.env scripts/setup-studio-quote.mjs` to prepare the finite Hedera testnet quote buyer. Both setup scripts retain their journals under the ignored application data directory.

Set `STUDIO_VOWSHIFT_CONFIG` to the published Vowshift market’s public `config` object from `studio-integrated/deployment.json` in the selected data directory. Bind `STUDIO_VOWSHIFT_RELAYER_KEY` and `STUDIO_VOWSHIFT_FUNDING_KEY` from the dedicated relayer and funding roles, and set `STUDIO_HEDERA_BUYER` and `STUDIO_HEDERA_BUYER_KEY` for the testnet buyer. Keep the existing `STUDIO_VERIFIER_KEY`. Existing sessions use their pinned deployment. Keep the original `STUDIO_GOVERNED_CONFIG`, `STUDIO_GOVERNED_RELAYER_KEY`, `STUDIO_FUNDING_KEY`, V1 manifest and V1 relayer bound for those sessions.

New purchases pin the market and ENS identity, journal the x402 authorization, confirm the matching slot memo and 0.010 HBAR transfer on the Mirror Node, and persist the signed quote. Only then does the scoped funding signer authorize `fundAndReserve` on the allowlisted V2 market. The gateway requires the Account's completed operation, the exact ERC-20 bond transfer, and the slot-specific funding event. The onchain treasury receives the primary price and unused bond. Retrying a payment or funding step uses its persisted authorization or confirmed receipt.

### Original direct-funded deployment

1. Set `SEPOLIA_RPC_URL` and a funded, disposable `TESTNET_DEPLOYER_KEY` in the operator’s private local environment. Run `npm run studio:deploy:sepolia`. The script creates a dedicated relayer and verifier, deploys the studio and its RSC token, and initially sends the relayer 0.006 Sepolia ETH. It retains its journal in the ignored `.vowshift/studio-sepolia/` directory so an interrupted deployment can resume.
2. Bind a private R2 bucket as `BUCKET`. Set `STUDIO_CHAIN_CONFIG` to the JSON serialization of the `config` object from `deployment.json`. In the hosted secret store, set `STUDIO_RELAYER_KEY` and `STUDIO_VERIFIER_KEY` from the respective entries of `roles.json`. The deployer key stays local. Set `STUDIO_SEPOLIA_RPC_URL` to an HTTPS Ethereum Sepolia endpoint if using a dedicated RPC. It must support batch requests, event logs and historical calls at receipt blocks.
3. Publish the built Worker and query `GET /api/studio/network` to check that it reports `available: true`, chain ID `11155111` and the expected market and RSC addresses. The first submitted action checks the chain, deployed bytecode and onchain roles. Reserve, render a proof, sell, render four frames, then settle. Follow all three receipt links. Verify the public slot independently with `node --env-file-if-exists=.env scripts/verify-studio.mjs <slotKey>`. The first indexed topic after the event signature in the reservation log contains the slot key. For older slots, the verification CLI retries historical state reads on an archive RPC when the primary provider reports pruned state. Set `STUDIO_ARCHIVE_RPC_URL` to select a Sepolia archive endpoint.

The gas sponsor spends test ETH on every confirmed action and enforces fee and gas ceilings. Monitor the relayer’s Sepolia ETH balance before a demo. If it needs more, fund the public relayer address from the deployment manifest and retry the same action. The API returns HTTP 202 while a transaction waits for a block. Private R2 state records the intended operation and a durable transaction journal so the browser can recover the original result after a refresh. The Worker reads the canonical receipt, event and balances before returning success.

**Fast studio** performs the same render and access handoff with offchain credits. A fresh local checkout uses this mode with `npm start`. Run `npm start -- --sepolia` to serve the local UI against the hosted studio on loopback. Set `VOWSHIFT_SITE_URL` to use your own trusted HTTPS studio origin. [Judge walkthrough](../../DEMO.md) · [Deployment records](../../DEPLOYMENTS.md)

## Vercel frontend

Run `node scripts/build-vercel.mjs` to build the studio, Deal Room, scene previews and verified judge film into `dist/vercel-studio/`. From a signed-in Vercel CLI, deploy the project root with `vercel deploy --prod`. The root `vercel.json` defines the build and routes. The CLI upload allowlist is in `.vercelignore`.

Vercel serves the pages and film. Its session function forwards the browser’s session capability to the existing Vowshift Worker, which operates the team’s CPU renderer, sponsors testnet gas and stores the reservation journal. Sponsor checks and recorded Deal Room data use the same Worker. The operator’s signing keys stay with that service. A reservation belongs to the tab where it was opened. Use the buyer invitation built into that session to hand it to another browser.

After a release, open `/studio?network=sepolia#demo` to check film playback and seeking. Use **Try a fresh reservation** to check the chain flow through settlement. Open **Past deals** to inspect the recorded benchmark and its receipts.

## Evidence viewer

The public studio streams its judge film from `GET /media/judge-demo.mp4`. The route supports HEAD and byte ranges for browser seeking. To publish the verified cut, bind `STUDIO_FILM_UPLOAD_TOKEN` as a Site secret and supply the same value privately to `node --env-file=.env scripts/upload-judge-film.mjs` with `VOWSHIFT_SITE_URL` set to the studio's HTTPS origin. The uploader checks the source MP4 against the size and SHA-256 in `apps/hosted/judge-film.mjs`, then verifies the full public download. To replace it with a narrated cut, update the file, size and digest together.

The previously executed TCR deals are available at `/evidence` and `/deal/<dealId>`.

Bind a private Cloudflare R2 bucket as `BUCKET` and set an operator-generated `VOWSHIFT_INGEST_TOKEN` secret of at least 20 characters on the Worker. Public GET endpoints never need that token. With the same secret in a private local environment and `VOWSHIFT_SITE_URL` set to the HTTPS site origin, run `node scripts/upload-evidence.mjs --run latest --governance`. Use an explicit run ID to publish successive snapshots during a run, or add `--ledger` to update a reconciled ledger. Only allowlisted public JSON evidence is accepted. The worker declines conflicting event histories and changes to a finished run.

The Worker serves the dashboard's `/api/status`, `/api/runs`, deal, artifact and receipt routes. R2 updates take precedence over bundled evidence. Refreshing ENS records in the Trust view resolves the two booked names on Sepolia using `ENS_SEPOLIA_RPC_URL` or the public default. The provider checks current ownership against its EVM RPC and the verifier serves previously signed reports. [Provider and verifier API](CAPACITY_API.md)

After the three-request endpoint exercise, publish its compact proof with `node --env-file=.env scripts/upload-evidence.mjs --discovery`. The Trust view shows the before, changed and restored selections on the matching run. The operator token authorizes ingestion. Public visitors can inspect the receipts, balances and DNS-style name records without credentials.
