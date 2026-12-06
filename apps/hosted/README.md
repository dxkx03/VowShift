# Hosted render studio and evidence viewer

Build the Worker with `node scripts/build-hosted.mjs`. It writes `dist/server/index.js` with the studio, CPU renderer and evidence dashboard. To include recorded evidence from a completed run, add `--seed-run latest --seed-governance`. Use `--seed-ledger` with a reconciled ledger in the evidence directory. `--out <path>` selects a different build destination.

The homepage lets a visitor reserve, transfer, render and settle within a 45-minute studio session. The browser keeps its random session capability in tab storage. The Worker uses private R2 records to check ownership and maintain studio-credit balances. The public onchain evidence remains accessible at `/evidence` and `/deal/<dealId>`.

Bind a private Cloudflare R2 bucket as `BUCKET` and set an operator-generated `INGEST_TOKEN` secret of at least 20 characters on the Worker. Public GET endpoints never need that token. With the same secret in a private local environment and `CAPACITY_SITE_URL` set to the HTTPS site origin, run `node scripts/upload-evidence.mjs --run latest --governance`. Use an explicit run ID to publish successive snapshots during a run, or add `--ledger` to update a reconciled ledger. Only allowlisted public JSON evidence is accepted. The worker declines conflicting event histories and changes to a finished run.

The Worker serves the dashboard's `/api/status`, `/api/runs`, deal, artifact and receipt routes. R2 updates take precedence over bundled evidence. Refreshing ENS records in the Trust view resolves the two booked names on Sepolia using `ENS_SEPOLIA_RPC_URL` or the public default. The provider checks current ownership against its EVM RPC and the verifier serves previously signed reports. [Provider and verifier API](CAPACITY_API.md)

After the three-request endpoint exercise, publish its compact proof with `node --env-file=.env scripts/upload-evidence.mjs --discovery`. The Trust view shows the before, changed and restored selections on the matching run. The operator token authorizes ingestion. Public visitors can inspect the receipts, balances and DNS-style name records without credentials.
