const desks = {
  ens: {
    scope: "Ethereum Sepolia · Studio provider and governed offer",
    title: "Who is backing this slot?",
    tool: ["ENS Universal Resolver · viem", "https://docs.ens.domains/learn/deployments/"],
    description: "Resolve the provider’s .eth name, then compare its wallet with the provider named in the render contract. The studio makes that check when you reserve on Sepolia.",
    actions: [["ens", "Resolve names again"]], next: "Test the treasury guard",
    waiting: "Looking up ENS records and verifying the provider…",
  },
  bloxchain: {
    scope: "Ethereum Sepolia · Governed TCR reservation",
    title: "Where can the treasury send its funds?",
    tool: ["Bloxchain Account · @bloxchain/sdk", "https://github.com/PracticalParticle/Bloxchain-Protocol"],
    description: "The provider funded a reservation through a Bloxchain Account. Compare its escrow payment with a request to an outside target. Each choice checks the original transaction on Sepolia.",
    actions: [["fund", "Fund the escrow"], ["blocked", "Try an outside target"]], next: "Trace the agent’s fee",
    waiting: "Reading the governed Account and checking its transaction…",
  },
  hedera: {
    scope: "Hedera testnet · Team-operated quote purchase",
    title: "Who got paid for the quote?",
    tool: ["@x402/hedera · Blocky402 facilitator", "https://blocky402.com/"],
    description: "The procurement agent charged a buyer for evaluating offers and paid a supplier for delivery data. Follow both x402 payments to see what the agent kept.",
    actions: [["hedera", "Recheck both payments"]], next: "Return to reservation controls",
    waiting: "Checking the HBAR transfers and signed quote receipt…",
  },
};
const paths = { ens: "ens", fund: "bloxchain/fund", blocked: "bloxchain/blocked", hedera: "hedera" };
const order = Object.keys(desks);
const byId = id => document.getElementById(id);
const panel = byId("sponsor-desk");
const output = byId("sponsor-outcome");
const choices = Array.from(document.querySelectorAll("[data-desk]"));
const checked = new Map();
let current, selectedAction, controller;

function node(tag, value) {
  const el = document.createElement(tag);
  if (value !== undefined) el.textContent = value;
  return el;
}
function showResult(data, action) {
  const title = node("h4", data.title), summary = node("p", data.summary);
  const flow = node("ol");
  flow.className = "sponsor-flow";
  for (const fact of data.flow || []) {
    const stop = node("li");
    stop.append(node("span", fact.label), node("strong", fact.value));
    flow.append(stop);
  }
  const details = node("details"), facts = node("dl");
  details.append(node("summary", "Inspect the checks"));
  for (const fact of data.facts) {
    const row = node("div");
    row.append(node("dt", fact.label), node("dd", fact.value));
    facts.append(row);
  }
  details.append(facts);
  const links = node("div");
  links.className = "sponsor-links";
  for (const item of data.links) {
    const url = new URL(item.url, location.origin);
    if (url.protocol !== "https:" && url.origin !== location.origin) continue;
    const link = node("a", item.label);
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    links.append(link);
  }
  output.dataset.state = "success";
  output.replaceChildren(title, summary, flow, details, links);
  checked.set(action, data);
}
function drawActions(loading) {
  byId("sponsor-actions").replaceChildren(...desks[current].actions.map(([id, label]) => {
    const b = node("button", label);
    b.type = "button";
    b.dataset.check = id;
    b.disabled = Boolean(loading && id === selectedAction);
    if (desks[current].actions.length > 1) b.setAttribute("aria-pressed", String(id === selectedAction));
    b.addEventListener("click", () => run(id));
    return b;
  }));
}
async function run(action, reuse = false) {
  controller?.abort();
  const req = new AbortController();
  controller = req;
  selectedAction = action;
  if (reuse && checked.has(action)) {
    drawActions(false);
    showResult(checked.get(action), action);
    return;
  }
  checked.delete(action);
  drawActions(true);
  output.dataset.state = "loading";
  output.replaceChildren(node("p", desks[current].waiting));
  const timeout = setTimeout(() => req.abort(), 35000);
  try {
    const res = await fetch("/api/sponsors/" + paths[action], { cache: "no-store", signal: req.signal });
    if (!res.ok) throw Error();
    const data = await res.json();
    if (controller !== req) return;
    if (!data.title || !data.summary || !Array.isArray(data.facts) || !Array.isArray(data.links)) throw Error();
    showResult(data, action);
  } catch {
    if (controller !== req) return;
    output.dataset.state = "error";
    output.replaceChildren(node("h4", "Couldn’t verify this check"), node("p", "The live service did not return a verifiable result. Run the check again to retry."));
  } finally {
    clearTimeout(timeout);
    if (current && controller === req) drawActions(false);
  }
}
function closeDesk() {
  const previous = current;
  current = null;
  const oldRequest = controller;
  controller = null;
  oldRequest?.abort();
  panel.hidden = true;
  for (const b of choices) b.setAttribute("aria-expanded", "false");
  choices.find(b => b.dataset.desk === previous)?.focus({ preventScroll:true });
}
function openDesk(id, focus = false) {
  const desk = desks[id];
  current = id;
  panel.hidden = false;
  for (const b of choices) b.setAttribute("aria-expanded", String(b.dataset.desk === id));
  byId("sponsor-scope").textContent = desk.scope;
  byId("sponsor-title").textContent = desk.title;
  byId("sponsor-description").textContent = desk.description;
  const tool = byId("sponsor-tool-link");
  tool.textContent = desk.tool[0];
  tool.href = desk.tool[1];
  byId("sponsor-step").textContent = "Integration " + (order.indexOf(id) + 1) + " of " + order.length;
  byId("sponsor-next").textContent = desk.next;
  if (focus) {
    byId("sponsor-title").tabIndex = -1;
    byId("sponsor-title").focus({preventScroll:true});
    panel.scrollIntoView({block:"nearest"});
  }
  void run(desk.actions[0][0], true);
}
for (const b of choices) b.addEventListener("click", () => current === b.dataset.desk ? closeDesk() : openDesk(b.dataset.desk));
byId("sponsor-close").addEventListener("click", closeDesk);
byId("sponsor-next").addEventListener("click", () => {
  const next = order[order.indexOf(current) + 1];
  if (next) return openDesk(next, true);
  closeDesk();
  byId("controls").focus({preventScroll:true});
  byId("controls").scrollIntoView({block:"start"});
});
function openDeepLink() {
  if (location.hash === "#sponsors" && !current) openDesk("ens");
}
document.querySelector('a[href="#sponsors"]').addEventListener("click", event => {
  if (location.hash.startsWith("#join=")) {
    event.preventDefault();
    byId("sponsors").scrollIntoView({block:"start"});
  }
  if (!current) openDesk("ens");
});
window.addEventListener("hashchange", openDeepLink);
openDeepLink();
