const explorer = "https://sepolia.etherscan.io";
const steps = document.getElementById("sponsor-steps");
const download = document.getElementById("export-deal");
let proof, previousView;

function receiptLink(url, title) {
  const a = document.createElement("a");
  a.href = url;
  a.textContent = title;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}
function step(tool, outcome, state, link) {
  const item = document.createElement("li"), role = document.createElement("span"), text = document.createElement("strong");
  role.textContent = tool;
  text.textContent = outcome;
  item.dataset.state = state;
  item.append(role, text);
  if (link) item.append(link);
  return item;
}
export function showStudioDeal(session, pending, live) {
  const chain = session?.chain ?? pending?.chain;
  const visible = chain ? chain.version === 2 : live;
  document.getElementById("live-sponsors").hidden = !visible;
  if (!visible) {
    previousView = null;
    proof = null;
    return;
  }
  proof = chain?.quote ? {
    slotKey:chain.slotKey, chainId:chain.chainId, market:chain.market, chain,
    frames:session?.frames?.map(({index,sha256,elapsedMs}) => ({index,sha256,elapsedMs})) ?? [],
    settlement:session?.settlement ?? null,
  } : null;
  download.hidden = !proof;
  const identity = chain?.providerIdentity, quote = chain?.quote, bond = chain?.governance;
  const signature = JSON.stringify([identity?.blockNumber, quote?.transactionId, bond?.hash, pending?.stage, pending?.hash]);
  if (previousView === signature) return;
  previousView = signature;
  const ensLink = identity && receiptLink(explorer + "/block/" + identity.blockNumber, identity.name);
  const hbarLink = quote && receiptLink("https://hashscan.io/testnet/transaction/" + encodeURIComponent(quote.transactionId), "View HBAR transfer");
  const bondHash = bond?.hash || (pending?.stage === "bond" && pending.hash);
  const fundingLink = bondHash && receiptLink(explorer + "/tx/" + bondHash, "View funding transaction");
  steps.replaceChildren(
    step("ENSv2", identity ? "Provider verified" : "Resolve the provider", identity ? "done" : "waiting", ensLink),
    step("Hedera · x402", quote ? "0.010 HBAR quote paid" : pending?.stage === "quote" ? "Paying the quote…" : "Buy the 0.010 HBAR quote",
      quote ? "done" : pending?.stage === "quote" ? "active" : "waiting", hbarLink),
    step("ParticleCS · Bloxchain", bond ? "8 RSC bond funded" : pending?.stage === "bond" ? "Funding the bond…" : "Fund the 8 RSC bond",
      bond ? "done" : pending?.stage === "bond" ? "active" : "waiting", fundingLink),
  );
}
download.addEventListener("click", () => {
  if (!proof) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(proof, null, 2)], {type:"application/json"}));
  const a = document.createElement("a");
  a.href = url;
  a.download = "vowshift-" + proof.slotKey + ".json";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
