# Capacity Rights integration feedback for ParticleCS

We used `@bloxchain/sdk` 2.0.2 and `@bloxchain/contracts` 2.0.0 to put a provider's test credits into reservation escrow. The local command deploys the published libraries, links the supplied BasicAccount bytecode, deploys BasicFactory, and uses the SDK to mint and operate its clone. The test uses Anvil's Osaka EVM because the package's artifact manifest identifies Osaka as the compilation target.

## What we exercised

Run `node scripts/governance.mjs` after `npm ci`. The owner, broadcaster and recovery addresses are distinct. The owner signs typed requests and a separate broadcaster submits them. The Account binds its funding to one provider and approves exactly 8 TCR for one escrow deposit. It removes both setup targets from its allowlists before the demo issuer credits the treasury. A subsequent authorized `fundOffer` locks the full bond in escrow. Changing only the call target yields a mined reverted transaction. Its preflight decodes to `TargetNotWhitelisted` with the rejected target and funding selector. The already-funded bond stays open.

The command writes actual receipts, event logs, the signed offer and both transaction hashes to `.capacity-rights/governance.json`. A local run uses chain ID 31338 and an isolated governance-only slot. Rerunning starts a fresh node. Local receipts carry their network label and have no public explorer URL.

## SDK experience

- The public exports for encoding guard and role batches allowed us to use the package's own operation definitions. Runtime function registration, selector-specific target allowlisting and role grants were three distinct configuration steps.
- `assertInnerSuccess` exposed the Account's terminal state after the outer receipt succeeded. For the treasury operation, our integration also decoded `BondLocked`, checked the funder and amount, and read back the escrow position.
- A short end-to-end example for a custom external function with tuple arguments would have helped. We derived the canonical signature of `fundOffer` from the escrow ABI, registered it, granted its two role actions, and checked the result with `flowReadiness`.
- The protocol guards external targets and selectors. Our escrow stores the permitted provider and returns unused funds to the funding account. To grant an ERC-20 allowance safely for this demo, we authorized one setup call on the empty treasury, checked its exact spender and amount, and removed that target before funding the treasury.

## Public testnet run

Use a deployed Capacity Rights market and a fresh provider-signed offer on Ethereum Sepolia or Base Sepolia. Put the JSON object `{ "market": "...", "offer": { ... }, "signature": "..." }` in the file named by `BLOX_OFFER_FILE`. The offer must include all fields from `packages/shared/protocol.mjs`, allow time for policy configuration before its expiry, and use a fresh provider nonce. The deployer must be the issuer of the market's TCR test token.

Set `SEPOLIA_RPC_URL`, `TESTNET_DEPLOYER_KEY` (owner), `BLOX_BROADCASTER_KEY` and `BLOX_RECOVERY_ADDRESS` in a private environment file. Fund the owner and broadcaster with testnet gas. Run `node --env-file=.env scripts/governance.mjs --testnet`. The script resolves the official network catalog, uses its implementation and mint gas settings, and verifies factory lineage and ownership. Public receipts include explorer links. Each invocation provisions a fresh provider treasury.

On December 6, 2026, our integrated Ethereum Sepolia run minted Account `0x27E80FE1d6fE8bA779B05fCe50440167969E33cC` through the official BasicFactory. The mint used 76,738,267 gas. Registering the three custom selectors and their targets used 13,674,364 gas. Granting the two role actions for each selector used 12,182,840 gas. Including these figures alongside the official mint gas recommendation would help builders budget their initial setup on this network. [Account mint](https://sepolia.etherscan.io/tx/0xbc31760c6e40a58650a71f4baa8a158d6164f72abd9e2e7f1a821c2d3bf25178) · [Selector registration](https://sepolia.etherscan.io/tx/0x899ea4d6e9500d67be3ecb5b8d8c960853d1849dbf77bb21f09fd8f48feb2d27) · [Role grants](https://sepolia.etherscan.io/tx/0xe834294597681058f2da372c1ec9b8fad533e8c56cc1756f40061b3a5df6282c)

The governed Account funded four provider-signed reservations with 8 TCR each. The first deposit succeeded at block 12,282,107. At block 12,282,111 the broadcaster submitted the same funding operation to the test token address, which the guard rejected. An independent read of both receipts confirmed success and revert. Replaying the rejected calldata against the preceding block with `eth_call` decoded `TargetNotWhitelisted` for selector `0x735b22a1` and target `0x4ff8070F0543e92860FAF94417E7059c74Bb545d`. [First allowed bond](https://sepolia.etherscan.io/tx/0xe46100e000cd29b76f65b93fb652652c31f25cd62748786fd6a0860ec2992318) · [Rejected target](https://sepolia.etherscan.io/tx/0x8f1628a06df575e928aefd5c29e9798d685960f1727784c60ce4391814bc1d20) · [Governed Account](https://sepolia.etherscan.io/address/0x27E80FE1d6fE8bA779B05fCe50440167969E33cC)

The builder feedback form remains pending. [Official deployments](https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/official-deployed-addresses.json) · [Bloxchain integration guide](https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/docs/getting-started.md) · [Builder feedback form](https://forms.gle/DKkTisEkeEeh7nay7)
