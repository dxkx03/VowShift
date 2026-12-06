const names = { reserve: "Reservation", resell: "Resale", settle: "Bond settlement" };
const explorer = "https://sepolia.etherscan.io";

function link(kind, value, title) {
  const valid = kind === "tx" ? /^0x[\da-f]{64}$/i : /^0x[\da-f]{40}$/i;
  if (!valid.test(value || "")) return document.createTextNode(title);
  const a = document.createElement("a");
  a.href = explorer + "/" + kind + "/" + value;
  a.textContent = title;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

export function renderStudioReceipts(target, chain, pending) {
  const expanded = target.querySelector("details")?.open;
  target.replaceChildren();
  if (!chain && !pending) return;
  const panel = document.createElement("section");
  panel.className = "chain-panel";
  const heading = document.createElement("h3");
  heading.textContent = "Sepolia transactions";
  panel.append(heading);
  const identity = chain?.providerIdentity;
  if (identity && Number.isSafeInteger(identity.blockNumber)) {
    const attribution = document.createElement("p");
    attribution.className = "receipt-provider";
    attribution.append("ENSv2 verified ", link("address", identity.address, identity.name), " as the provider");
    const block = document.createElement("a");
    block.href = explorer + "/block/" + identity.blockNumber;
    block.target = "_blank";
    block.rel = "noopener noreferrer";
    block.textContent = "Block " + identity.blockNumber.toLocaleString();
    attribution.append(" · ", block);
    panel.append(attribution);
  }
  for (const [action, name] of Object.entries(names)) {
    const tx = chain?.transactions?.[action];
    if (!tx) continue;
    const row = document.createElement("div");
    row.className = "chain-row";
    row.append(name, link("tx", tx.hash, "Block " + Number(tx.blockNumber).toLocaleString() + " ↗"));
    panel.append(row);
  }
  if (pending && pending.stage !== "quote") {
    const note = document.createElement("p");
    note.className = "chain-wait";
    note.append((names[pending.action] || "Transaction") + (pending.hash ? " awaiting confirmation. " : " queued for the gas sponsor."));
    if (pending.hash) note.append(link("tx", pending.hash, "View transaction ↗"));
    panel.append(note);
  }
  if (chain?.market) {
    const details = document.createElement("details");
    details.open = Boolean(expanded);
    const summary = document.createElement("summary");
    summary.textContent = "Market and accounts";
    details.append(summary);
    for (const [name, address] of [["Market",chain.market],["RSC token",chain.token],["Bloxchain treasury",chain.treasury],["Buyer A",chain.buyerA],...(chain.transactions?.resell ? [["Buyer B",chain.buyerB]] : [])]) {
      if (!address || /^0x0+$/.test(address)) continue;
      const row = document.createElement("div");
      row.className = "chain-row";
      const label = name.startsWith("Buyer ") && address === chain.holder ? name + " · holder" : name;
      row.append(label, link("address", address, address.slice(0, 8) + "…" + address.slice(-6) + " ↗"));
      details.append(row);
    }
    panel.append(details);
  }
  target.append(panel);
}
