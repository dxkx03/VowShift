# Hosted capacity services

The public provider runs the same 512-round SHA-256 CPU job as the Node provider. A wallet can use the service with a funded reservation on the configured EVM testnet. The verifier measures from a separate process and signs its report there. The hosted verifier endpoints serve its identity and signed evidence.

## Configuration and inventory

Bind a private R2 bucket as `BUCKET` and the same private ingestion secret as the evidence viewer in `VOWSHIFT_INGEST_TOKEN`. Set `VOWSHIFT_RPC_URL` to an HTTPS endpoint that supports batched JSON-RPC reads for the chosen chain. The default uses the public Sepolia or Base Sepolia endpoint for the configured chain ID. Keep provider and verifier wallet keys in their operator processes. All upload requests use `Content-Type: application/json` and `Authorization: Bearer <VOWSHIFT_INGEST_TOKEN>`.

1. Deploy the market and test-credit escrow. PUT `/ingest/capacity/config` with `{chainId, market, provider, verifier, providerName, verifierName}`. The handler checks the market's escrow and token references against a single numbered chain block. It retains configurations by chain and market.
2. Point the provider ENS name to the site's HTTPS origin followed by `/provider`, and the verifier name to `/verifier`. Sign offers using that exact provider URL and the hash from `GET /provider/benchmark`. List and fully fund the slots onchain. PUT `/ingest/capacity/offers` with `{candidates:[{slotId,offer,signature}]}`. The operator may include `expectedDeliveryBps` as a labelled demo assumption. The catalog merges still-available slots with the supplied records. A conflicting concurrent upload returns HTTP 409 and can be retried.
3. `GET /provider/offers` checks signed terms, current listing state, funding amount, bond closure and time bounds against the latest market block. To demonstrate a discovery change, sign distinct offers with `/provider-v2` and change the provider's ENS endpoint to that path. Each path serves its own signed slots. Previously purchased slots retain their original URL.

The provider signs an offer per slot. The separate verifier must match the specific verifier address in those terms. Public identity reads use `GET /provider/identity` and `GET /verifier/identity`. The current market is the default. Append `?chainId=<id>&market=<address>` to select an earlier configured market.

The operator can sync a seeded market with `node --env-file=.env scripts/upload-capacity.mjs --config --inventory`. Set `VOWSHIFT_SITE_URL`, `VOWSHIFT_INGEST_TOKEN`, `SEPOLIA_RPC_URL`, the inventory market and actor addresses, `PROVIDER_PUBLIC_URL` and both ENS names in that private environment. Later seed batches need only `--inventory`. Use `--report <run-id>` to upload a completed signed observation for its original market. These upload commands verify the operator's existing evidence and send it to the configured site.

## Access and measurement

| Method and path | Payload or result |
| --- | --- |
| POST `/provider/access/challenge` | Send `{slotId,wallet}`. The current holder receives a message binding the wallet, market, slot, ownership version, nonce and expiration. |
| POST `/provider/access/activate` | Send `{slotId,wallet,challengeId,signature}`. Verify the wallet signature, consume the challenge using an R2 conditional write and return an expiring credential. |
| POST `/provider/workloads/run` | Send `{slotId,credential}`. Recheck onchain holder, ownership version, bond and slot window before running the workload. |
| POST `/provider/measurements/sample` | A typed-data request signed by the precommitted verifier authorizes one fixed job within its scheduled interval. The service checks the nonce in R2. |
| PUT `/ingest/capacity/reports/<slotId>` | After a chain block reaches slot end, upload the Node verifier's `{report,signature,artifact,rawArtifact,reportHash}`. The handler verifies the signer, market terms, raw hash, samples and derived results. |
| GET `/verifier/reports/<slotId>` | Fetch the immutable signed report. An unpublished observation returns HTTP 404. |

Credential values remain with the holder. The R2 access records use hashed lookups, enforce expiration on use and keep one-time authorizations atomic across Worker instances. An R2 lifecycle rule may expire old private challenge, credential and sample records. Preserve the catalog and report prefixes for judging.

Run `node --test test/capacity-worker.test.mjs` for an isolated EVM integration that verifies the two catalogs, actual access switching, concurrent challenge consumption and report publication. [R2 conditional operations](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/#conditional-operations)
