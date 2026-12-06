import { renderStudioReceipts } from "./studio-receipts.js";
import { showStudioDeal } from "./studio-deal.js";

const historicalTabs = new Set(["#deal", "#market", "#verify", "#ledger", "#trust"]);
if (historicalTabs.has(location.hash)) location.replace("/evidence" + location.hash);
window.addEventListener("hashchange", (event) => {
  if (historicalTabs.has(location.hash)) {
    location.replace("/evidence" + location.hash);
  } else if (location.hash.startsWith("#join=") || new URL(event.oldURL).hash.startsWith("#join=")) {
    location.reload();
  }
});

const scenes = {
  orbit: { name: "Jade orbit", material: "Lacquer & brass" },
  prism: { name: "Violet prism", material: "Cut crystal" },
  dune: { name: "Amber dunes", material: "Folded ribbons" },
};
const inviteId = location.hash.match(/^#join=([a-f0-9]{4}\.[a-f0-9]{48})$/)?.[1];
const requestedNetwork = new URL(location.href).searchParams.get("network");
function storageForNetwork() {
  const base = "vowshift.studio.v1";
  // Transfer the active tab's capability before using the Vowshift key.
  function keyFor(suffix = "") {
    const key = base + suffix;
    const legacy = "capacity-rights.studio.v1" + suffix;
    try {
      if (sessionStorage.getItem(key) === null) {
        const saved = sessionStorage.getItem(legacy);
        if (saved !== null) {
          sessionStorage.setItem(key, saved);
          sessionStorage.removeItem(legacy);
        }
      }
    } catch { return legacy; }
    return key;
  }
  if (inviteId) return keyFor(".guest." + inviteId);
  const defaultKey = keyFor();
  if (["studio", "sepolia"].includes(requestedNetwork)) {
    try {
      const previous = JSON.parse(sessionStorage.getItem(defaultKey));
      if (previous?.key && (previous.network || "studio") !== requestedNetwork) return keyFor("." + requestedNetwork);
    } catch {}
  }
  return defaultKey;
}
const storageKey = storageForNetwork();
const endpoint = "/api/studio/session";
const $ = (id) => document.getElementById(id);
const asset = (key) => "/studio-" + key + ".png";
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>'"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[c],
  );
const number = (value) => Number(value).toLocaleString(undefined, { maximumFractionDigits: 6 });
const duration = (ms) => (ms < 1000 ? number(ms) + " ms" : Number((ms / 1000).toFixed(2)) + " s");
const settings = { scene: "orbit", seed: 0, view: undefined, profile: "congested", network: null, key: null, tested: false, invitation: null };
let networkConfig, pendingTransaction;
let deferredRestore = false;
const isLive = () => (session?.network ?? offer?.network ?? settings.network) === "sepolia";
const creditUnit = () => isLive() ? " RSC" : " credits";
const images = new Map();
let session,
  offer,
  busy = "",
  error = "",
  currentFrame = "scene",
  sceneImage = asset("orbit"),
  replayTimer,
  expired = false,
  copied = false;
let previewWorker, pendingPreview, previewLoop,
  requestVersion = 0,
  startedAt = 0,
  elapsedTimer;
const imageTemps = new Set();
function remember() {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(settings));
  } catch {}
}
function savedView(view) {
  if (!view || ![view.yaw, view.pitch].every(v => Number.isInteger(v) && v >= 0 && v < 360)) return;
  if (view.yaw || view.pitch) return { yaw: view.yaw, pitch: view.pitch };
}
function recall() {
  try {
    const old = JSON.parse(sessionStorage.getItem(storageKey));
    if (
      old &&
      Object.hasOwn(scenes, old.scene) &&
      Number.isInteger(old.seed) &&
      old.seed >= 0 &&
      old.seed <= 65535
    ) {
      settings.scene = old.scene;
      settings.seed = old.seed;
      settings.view = savedView(old.view);
      if (["standard", "congested"].includes(old.profile)) settings.profile = old.profile;
      if (["sepolia","studio"].includes(old.network)) settings.network = old.network;
      if (/^(?:[a-f0-9]{4}\.)?[a-f0-9]{64}$/.test(old.key)) {
        settings.key = old.key;
        settings.tested = old.tested === true;
      }
      if (/^[a-f0-9]{4}\.[a-f0-9]{48}$/.test(old.invitation)) settings.invitation = old.invitation;
    }
  } catch {}
}
function keyForRun() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => x.toString(16).padStart(2, "0")).join("");
}
function validImage(image) {
  return typeof image === "string" && image.startsWith("data:image/png;base64,");
}
function setCurrent(value) {
  if (value) {
    session = value;
    if (value.chain?.transactions?.[pendingTransaction?.action]) pendingTransaction = null;
    settings.scene = value.scene;
    settings.seed = value.seed;
    settings.view = savedView(value.view);
    settings.network = value.network === "sepolia" ? "sepolia" : "studio";
    if (value.frames.length || value.settlement) settings.profile = value.profile;
    remember();
  }
}
function announce(text) {
  $("announcer").textContent = text;
}
function updateElapsed() {
  const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
  $("screen-progress").textContent = busy + " · " + seconds + " s elapsed";
}
function changeBusy(label) {
  clearInterval(elapsedTimer);
  busy = label;
  startedAt = performance.now();
  draw();
  if (label) announce(label);
  if (label.startsWith("Rendering")) elapsedTimer = setInterval(updateElapsed, 200);
}
function setSource(image, alt) {
  const img = $("artwork");
  if (img.getAttribute("src") !== image) img.src = image;
  img.alt = alt;
}
async function apiOnce(suffix, payload, token) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 40_000);
  try {
    const response = await fetch(endpoint + suffix, {
      method: payload === undefined ? "GET" : "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        Authorization: "Bearer " + token,
        ...(payload !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!response.ok) {
      let message = "The render service returned HTTP " + response.status + ".";
      try {
        const body = await response.json();
        message = body.error || message;
        if (busy && body.pending?.chain?.version === 2) pendingTransaction = body.pending;
      } catch {}
      throw Object.assign(new Error(message), { status: response.status });
    }
    return response;
  } finally {
    clearTimeout(timeout);
  }
}
async function api(suffix = "", payload, format = "json", token = settings.key) {
  const deadline = Date.now() + 4 * 60_000;
  let interruptions = 0;
  const initialLabel = busy;
  for (;;) {
    let response;
    try {
      response = await apiOnce(suffix, payload, token);
      interruptions = 0;
    } catch (e) {
      // These routes persist the transaction intent before sending it to Sepolia.
      // A lost response can be retried with the same session and request body.
      const transaction = ["", "/transfer", "/accept", "/settle"].includes(suffix);
      const interrupted = [502, 504].includes(e.status) || e.name === "AbortError" ||
        (e.status === 503 && /RPC|canonical confirmation|consistent Sepolia/.test(e.message));
      if (!isLive() || !transaction || !interrupted || ++interruptions > 3 || Date.now() >= deadline) throw e;
      if (initialLabel) changeBusy("Reconnecting to Sepolia…");
      await new Promise(resolve => setTimeout(resolve, 2000 * interruptions));
      continue;
    }
    if (response.status !== 202) {
      if (busy) pendingTransaction = null;
      return format === "blob" ? response.blob() : response.json();
    }
    const { pending } = await response.json();
    if (!pending || !["reserve","resell","settle"].includes(pending.action)) throw Error("The studio returned an unknown transaction state.");
    if (busy) {
      pendingTransaction = pending;
      changeBusy(pending.stage === "quote" ? "Paying the Hedera quote…" :
        pending.stage === "bond" ? "Funding the bond through Bloxchain…" : "Waiting for Sepolia confirmation…");
    }
    if (Date.now() >= deadline) throw Error("The transaction is still confirming. Retry this step to recover its result.");
    await new Promise(resolve => setTimeout(resolve, Math.max(2,Math.min(8,Number(pending.retryAfter) || 4))*1000));
  }
}
function keepImage(blob) {
  const url = URL.createObjectURL(blob);
  imageTemps.add(url);
  return url;
}
function frameObjectUrl(data) {
  const decoded = atob(data.slice(data.indexOf(",") + 1));
  const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  return keepImage(new Blob([bytes], { type: "image/png" }));
}
async function getImage(index) {
  if (images.has(index)) return images.get(index);
  const blob = await api("/frame/" + index, undefined, "blob");
  const url = keepImage(blob);
  images.set(index, url);
  return url;
}
function frameLabel(index) {
  return index === "preview" ? "Buyer A’s proof frame" : "Buyer B · Frame " + (index + 1);
}
async function requestFrame(credential, index, profile) {
  const { session: record, frame } = await api("/render", { credential, index, ...(profile ? { profile } : {}) });
  setCurrent(record);
  const key = record.holder === "A" ? "preview" : index;
  images.set(key, validImage(frame.image) ? frameObjectUrl(frame.image) : await getImage(key));
  currentFrame = key;
  draw();
}
async function renderPreviewPng(options) {
  if (previewWorker !== null && window.Worker) {
    try {
      previewWorker ??= new Worker("/studio-preview-worker.js", { type: "module" });
      return await new Promise((resolve, reject) => {
        previewWorker.onmessage = ({ data }) => data ? resolve(data) : reject(new Error("Preview failed"));
        previewWorker.onerror = (event) => {
          event.preventDefault();
          reject(new Error("Preview worker unavailable"));
        };
        previewWorker.postMessage(options);
      });
    } catch {
      previewWorker?.terminate();
      previewWorker = null;
    }
  }
  const { renderStudioFrame } = await import("/studio-render.mjs");
  return renderStudioFrame(options);
}
function renderScene(draft = false) {
  if (!draft) requestVersion++;
  pendingPreview = { scene: settings.scene, seed: settings.seed, view: settings.view, draft, version: requestVersion };
  // Only one render runs at a time. Input that arrives meanwhile replaces the queued angle.
  previewLoop ??= Promise.resolve().then(paintPreviews);
  return previewLoop;
}
async function paintPreviews() {
  try {
    while (pendingPreview) {
      const { scene, seed, view, draft, version } = pendingPreview;
      pendingPreview = undefined;
      let next = asset(scene);
      try {
        if (seed || view) {
          const width = draft ? 256 : 640;
          const bytes = await renderPreviewPng({scene, seed, view, width, height: width * 5 / 8});
          if (version !== requestVersion) continue;
          next = keepImage(new Blob([bytes], { type: "image/png" }));
        }
      } catch {
        if (version !== requestVersion || pendingPreview) continue;
        error = "The preview could not be drawn. Try rotating again.";
        if (!settings.key && !session && !inviteId) {
          settings.seed = 0;
          settings.view = undefined;
          remember();
        }
        draw();
      }
      const previous = sceneImage;
      sceneImage = next;
      if (draft) {
        if (currentFrame === "scene") setSource(next, scenes[scene].name + " scene preview");
      } else {
        draw();
      }
      if (imageTemps.delete(previous)) URL.revokeObjectURL(previous);
    }
  } finally {
    previewLoop = undefined;
  }
}
function terms(rows) {
  return (
    '<dl class="terms">' +
    rows.map(([k, v]) => "<div><dt>" + esc(k) + "</dt><dd>" + esc(v) + "</dd></div>").join("") +
    "</dl>"
  );
}
function pass(owner) {
  return (
    '<div class="pass"><span class="initial">' +
    owner +
    "</span><div><strong>Buyer " +
    owner +
    '</strong><small>Reservation holder</small></div><span class="pass-id">' +
    (session?.settlement ? "SETTLED" : "ACTIVE") + "</span></div>"
  );
}
function primary(action, title, symbol = "→") {
  const disabled = busy || (action === "reserve" && (!settings.network || (isLive() && !networkConfig?.available)));
  return (
    '<button type="button" class="primary" data-action="' +
    action +
    '" ' +
    (disabled ? "disabled" : "") +
    ">" +
    esc(busy || title) +
    '<span class="btn-symbol" aria-hidden="true">' +
    symbol +
    "</span></button>"
  );
}
function secondary(action, title) {
  return (
    '<button class="secondary" type="button" data-action="' +
    action +
    '" ' +
    (busy ? "disabled" : "") +
    ">" +
    esc(title) +
    "</button>"
  );
}
function profiles() {
  const locked = session.frames.length > 0 || Boolean(busy);
  return (
    '<div class="profile-label" id="queue-label">Worker queue</div><div class="profiles" role="group" aria-labelledby="queue-label">' +
    [
      ["standard", "Normal queue"],
      ["congested", "Add congestion"],
    ]
      .map(
        ([value, name]) =>
          '<button type="button" class="profile-choice" data-action="profile" data-value="' +
          value +
          '" aria-pressed="' +
          (settings.profile === value) +
          '" ' +
          (locked ? "disabled" : "") +
          ">" +
          name +
          "</button>",
      )
      .join("") +
    '</div><p class="tool-note">' +
    (settings.profile === "congested"
      ? "Two frames spend " + duration(session.queueDelayMs ?? 650) + " in the queue."
      : "Frames go straight to the CPU worker.") +
    " Each frame has a " +
    duration(session.deadlineMs) +
    " delivery deadline." +
    "</p>"
  );
}
function currentStage() {
  if (!session) return inviteId ? 1 : 0;
  if (session.holder === "A") return 1;
  if (session.settlement || session.frames.length === session.totalFrames) return 3;
  return 2;
}
const inviteUrl = () => new URL("/studio#join=" + settings.invitation, location.origin).href;
function drawPanel() {
  const integrated = isLive() && (session ? session.chain?.version === 2 : networkConfig?.version === 2);
  showStudioDeal(session, pendingTransaction, integrated && !inviteId);
  const stage = currentStage();
  const canChoose = !session && !inviteId && !settings.key;
  $("network-choice").hidden = !canChoose;
  const select = $("network-select");
  select.disabled = !networkConfig || Boolean(busy);
  select.options[0].disabled = networkConfig?.available === false;
  select.value = settings.network || "sepolia";
  $("network-status").textContent = isLive() ? "Ethereum Sepolia · Sponsored gas" :
    (settings.network ? "Fast studio · Demo credits" : "Checking session network…");
  renderStudioReceipts($("chain-evidence"),session?.chain,pendingTransaction);
  $("stage-count").textContent = String(stage + 1).padStart(2, "0") + " / 04";
  $("steps").innerHTML = ["Reserve", "Transfer", "Render", "Settle"]
    .map(
      (name, i) =>
        '<li class="' +
        (session?.settlement || i < stage ? "done" : i === stage ? "current" : "") +
        '" ' +
        (i === stage ? 'aria-current="step"' : "") +
        ">" +
        name +
        "</li>",
    )
    .join("");
  let title,
    description,
    body = "",
    buttons = "";
  if (expired) {
    title = "Session closed";
    description = "This studio pass has expired. Start a new reservation to render again.";
    buttons = primary("restart", "Start a new session");
  } else if (inviteId && !session) {
    title = offer?.available === false ? "Offer already closed" : "Take the render pass";
    description = offer?.available === false ? "This invitation has already closed." : !offer
      ? "Load Buyer A’s offer to see the provider, price and rights attached to this slot."
      : "You pay Buyer A for the same reservation. Your pass lets you render the scene from this browser and collect any late-delivery payout.";
    body = offer ? terms([
      ["Compute provider", offer.providerIdentity?.name || "Vowshift team"],
      ["Selected scene", scenes[settings.scene].name],
      ["Render job", number(offer.totalFrames ?? 4) + " frames · " + duration(offer.deadlineMs) + " each"],
      ["Paid to Buyer A", number(offer.resalePrice) + creditUnit()],
      ["Maximum compensation", number(offer.bond) + creditUnit()],
    ]) : "";
    buttons =
      offer?.available === false
        ? primary("leave", "Open the studio")
        : offer
          ? primary("accept", "Accept as Buyer B")
          : primary("open-invite", "Load the invitation");
  } else if (settings.key && !session && deferredRestore) {
    title = "Your saved reservation";
    description = "Continue the reservation saved in this tab.";
    buttons = primary("resume", "Continue my reservation");
  } else if (!session) {
    title = "Reserve the slot";
    description = "Reserve CPU time as Buyer A. The worker will draw four frames of " +
      esc(scenes[settings.scene].name) + ", with a four-second deadline for each frame.";
    body = terms([
      ["Compute provider", (isLive() && (pendingTransaction?.chain?.providerIdentity ?? networkConfig?.providerIdentity)?.name) || "Vowshift team"],
      ["Reservation price", "12" + creditUnit()],
      [integrated ? "Governed treasury bond" : "Provider bond", "8" + creditUnit()],
    ]);
    buttons = primary("reserve", settings.network ? "Reserve for 12" + creditUnit() : "Checking network…");
    if (networkConfig?.failed) buttons += secondary("check-network", "Retry network check");
  } else if (session.holder === "A") {
    title = "Sell the slot to Buyer B";
    description = "Buyer B pays you " + number(session.resalePrice) + creditUnit() +
      " for the same slot. B gets the pass to render " + number(session.totalFrames) +
      " frames and can collect up to " + number(session.bond) + creditUnit() + " if the worker delivers late.";
    body =
      pass("A") +
      (session.preview
        ? '<p class="system-response"><b>Buyer A’s pass worked</b>The worker delivered the proof frame in ' +
          esc(duration(session.preview.elapsedMs)) +
          ".</p>"
        : "");
    if (session.handoff === "invited" && settings.invitation) {
      body +=
        '<p class="system-response"><b>Waiting for your buyer</b>Send the invitation to another browser or device. It opens with its own buyer pass.</p>';
      buttons =
        primary("copy-invite", copied ? "Invitation copied" : "Copy invitation link", "↗") +
        '<a class="secondary" target="_blank" rel="noopener noreferrer" href="' +
        esc(inviteUrl()) +
        '">Open buyer view <span aria-hidden="true">↗</span></a>' +
        secondary("transfer", "Continue solo instead");
    } else {
      buttons = primary("transfer", isLive() ? "Sell to Buyer B for 10 RSC" : "Transfer to Buyer B") + secondary("invite", "Invite another buyer");
    }
    if (!session.preview) buttons += secondary("proof", "Render A’s proof frame");
  } else if (session.role === "seller") {
    title = session.settlement ? "Buyer B settled the slot" : "Buyer B has the pass";
    description = session.settlement
      ? "The buyer finished the render and settled the bond. You received the resale price when the pass transferred."
      : "Buyer B now controls this worker slot. B can submit the four-frame job from their browser and collect any late-delivery payout.";
    body =
      pass("B") +
      terms([
        ["You received", number(session.resalePrice) + creditUnit()],
        ["Frames delivered", session.frames.length + " of " + session.totalFrames],
      ]);
    buttons = !settings.tested
      ? primary("test", "Test my old pass")
      : primary("refresh", "Refresh buyer activity", "↻");
    if (session.settlement) buttons += secondary("restart", "Start a new session");
  } else if (session.role !== "buyer" && !settings.tested && !session.frames.length) {
    title = "Try the old pass";
    description =
      "Buyer B owns this slot. Try submitting the scene with Buyer A’s old pass so you can see the worker enforce the sale.";
    body = pass("B") + terms([["Buyer A received", number(session.resalePrice) + creditUnit()]]);
    buttons = primary("test", "Test Buyer A’s pass");
  } else if (session.frames.length < session.totalFrames) {
    title = "Render the sequence";
    description = "Submit the scene with B’s pass. The worker checks who owns the slot before rendering each PNG.";
    body = (session.role === "buyer" ? pass("B") : "") + profiles();
    buttons = primary("render", session.frames.length ? "Continue rendering" : "Render 4 frames as B");
  } else if (!session.settlement) {
    const onTime = session.frames.filter((f) => f.onTime).length;
    title = "Settle the bond";
    description = "The worker accepted B’s pass and delivered all " + session.totalFrames + " frames. Settle to pay B any compensation and return the unused bond to " +
      (integrated ? "the Bloxchain treasury." : "the provider.");
    body = terms([
      ["Frames on time", onTime + " of " + session.totalFrames],
      ["Service deadline", duration(session.deadlineMs) + " per frame"],
      ["Bond held", number(session.balances.escrow) + creditUnit()],
    ]);
    buttons = primary("settle", "Settle the bond");
  } else {
    const s = session.settlement;
    title = "Render settled";
    description = "Buyer B used the slot to render the scene. The frame timings determined B’s payment from the bond.";
    body =
      '<div class="payout"><strong>' +
      esc(number(s.payout)) +
      creditUnit() + "</strong><small>Paid to Buyer B from the bond</small></div>" +
      terms([
        ["Frames on time", s.onTime + " of " + s.totalFrames],
        [integrated ? "Treasury refund" : "Provider refund", number(s.refund) + creditUnit()],
      ]);
    buttons =
      primary("replay", replayTimer ? "Pause playback" : "Play the frames", replayTimer ? "Ⅱ" : "▷") +
      secondary("restart", "Start a new session");
  }
  $("action-panel").innerHTML =
    '<h2 id="control-title">' + title + '</h2><p class="description">' + description + "</p>" + body;
  $("action-buttons").innerHTML =
    buttons + (error && settings.key && !session && !expired ? secondary("resume", "Recover this session") : "");
  $("problem").textContent = error;
  $("problem").hidden = !error;
  const drawer = $("credit-drawer"),
    open = drawer.querySelector("details")?.open;
  drawer.innerHTML = session
    ? '<details class="credit-drawer" ' +
      (open ? "open" : "") +
      "><summary>" + (isLive() ? "Balances at last confirmation · RSC" : "Credit balances") + "</summary>" +
      terms([
        ["Buyer A", number(session.balances.A)],
        ["Buyer B", number(session.balances.B)],
        [integrated ? "Bloxchain treasury" : "Provider", number(session.balances.provider)],
        ["Escrow", number(session.balances.escrow)],
      ]) +
      "</details>"
    : "";
  if (session && !isLive() && networkConfig?.available && !inviteId) {
    const link = document.createElement("a");
    link.href = "/studio?network=sepolia";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.className = "other-network";
    link.textContent = "Open a Sepolia session ↗";
    drawer.append(link);
  }
}
function drawTray() {
  const tray = $("media-tray"),
    isSequence = session?.holder === "B" && (session.frames.length || busy.startsWith("Rendering frame"));
  if (!isSequence) {
    tray.setAttribute("aria-label", "Scene library");
    tray.innerHTML =
      '<div class="tray-heading"><h2>Scene library</h2><span class="tray-count">' +
      (session || settings.key || inviteId ? "Locked at reservation" : "Choose a scene") +
      '</span></div><div class="scene-list">' +
      Object.entries(scenes)
        .map(
          ([key, s]) =>
            '<button class="scene-card" type="button" data-action="scene" data-value="' +
            key +
            '" ' +
            (session || settings.key || inviteId || busy ? "disabled" : "") +
            ' aria-pressed="' +
            (key === settings.scene) +
            '"><img src="' +
            asset(key) +
            '" alt="" width="90" height="60"><span class="scene-meta"><span class="scene-name">' +
            s.name +
            '</span><span class="scene-sub">' +
            s.material +
            "</span></span></button>",
        )
        .join("") +
      "</div>";
    return;
  }
  tray.setAttribute("aria-label", "Rendered frames");
  tray.innerHTML =
    '<div class="tray-heading"><h2>Buyer B’s rendered frames</h2><span class="tray-count">' +
    session.frames.length +
    " / " +
    session.totalFrames +
    ' delivered</span></div><div class="frame-list">' +
    Array.from({ length: session.totalFrames }, (_, i) => {
      const f = session.frames[i],
        src = images.get(i);
      return (
        '<button class="frame-card" type="button" data-action="frame" data-value="' +
        i +
        '" ' +
        (!f ? "disabled" : "") +
        ' aria-label="Frame ' +
        (i + 1) +
        (f ? ", " + (f.onTime ? "on time" : "late") : " pending") +
        '" aria-pressed="' +
        (i === currentFrame) +
        '">' +
        (src
          ? '<img src="' + esc(src) + '" width="90" height="60" alt="">'
          : '<span class="empty-frame">' + (f ? "Ready" : "Queued") + "</span>") +
        '<span class="frame-caption"><span class="frame-index">F0' +
        (i + 1) +
        '</span><small class="' +
        (f && !f.onTime ? "late" : "") +
        '">' +
        (f ? (f.onTime ? "On time" : "Late") + " · " + duration(f.elapsedMs) : "Pending") +
        "</small></span></button>"
      );
    }).join("") +
    "</div>";
}
function draw() {
  const useThisTab = networkConfig?.available && isLive() && !settings.key && !session && !inviteId && !busy;
  const tryDemo = $("try-demo");
  tryDemo.target = useThisTab ? "_self" : "_blank";
  tryDemo.setAttribute("href", useThisTab ? "#controls" : "/studio?network=sepolia#controls");
  $("demo-next-step").textContent = useThisTab
    ? "Choose a scene, then reserve it on Sepolia."
    : "Open a new tab, choose a scene and reserve it on Sepolia.";
  const canPose = !session && !settings.key && !busy && !inviteId;
  $("screen").classList.toggle("turnable", canPose);
  $("screen").tabIndex = canPose ? 0 : -1;
  $("screen").setAttribute(
    "aria-label",
    canPose
      ? "Artwork preview. Drag in any direction or use the arrow keys to rotate. Press Home to reset the angle."
      : "Artwork viewport",
  );
  $("turn-hint").hidden = !canPose;
  const prior = document.activeElement,
    focus = prior?.dataset.action,
    value = prior?.dataset.value;
  const sc = scenes[settings.scene],
    image = images.get(currentFrame),
    delivered = Boolean(image);
  setSource(image || sceneImage, sc.name + (delivered ? " · " + frameLabel(currentFrame) : " scene preview"));
  $("art-title").textContent = sc.name;
  $("caption-kicker").textContent = delivered ? frameLabel(currentFrame) : "Selected scene";
  $("view-mode").textContent = delivered ? "Worker output" : "Scene preview";
  const downloading = $("download-button");
  downloading.hidden = !delivered;
  $("vary-button").hidden = Boolean(session || settings.key || inviteId);
  $("vary-button").disabled = Boolean(busy);
  const meta = currentFrame === "preview" ? session?.preview : session?.frames[currentFrame];
  const status = $("frame-status");
  status.classList.toggle("delivered", delivered);
  status.lastChild.textContent = delivered && meta ? meta.width + " × " + meta.height + " · PNG" : "Preview in your browser";
  const access = $("access-results");
  access.hidden = session?.holder !== "B";
  if (!access.hidden) {
    const oldPass = $("old-pass-result"), buyerPass = $("buyer-render-result");
    oldPass.textContent = settings.tested ? "Rejected by worker · HTTP 403" : "Revoked at resale";
    oldPass.classList.toggle("denied", settings.tested);
    const count = session.frames.length;
    buyerPass.textContent = count
      ? "Accepted · " + count + " of " + session.totalFrames + " frames rendered"
      : "Awaiting first render";
    buyerPass.classList.toggle("accepted", count > 0);
  }
  const progress = $("screen-progress");
  progress.hidden = !busy || busy === "Restoring your session…";
  progress.textContent = busy;
  drawPanel();
  drawTray();
  updateMobileAction();
  if (focus && !prior.isConnected) {
    const el = [...document.querySelectorAll("button[data-action]")].find(
      (b) => b.dataset.action === focus && b.dataset.value === value && !b.disabled,
    );
    if (el) el.focus({ preventScroll: true });
  }
}
function updateMobileAction() {
  const action = $("action-buttons").querySelector(".primary");
  const bar = $("mobile-controls");
  const film = $("demo");
  const filmBounds = film.getBoundingClientRect();
  const show =
    action &&
    window.matchMedia("(max-width:700px)").matches &&
    !(film.open && filmBounds.bottom > 0 && filmBounds.top < innerHeight) &&
    action.getBoundingClientRect().top > innerHeight - 54;
  bar.hidden = !show;
  if (show) {
    $("mobile-primary").innerHTML = action.innerHTML;
    $("mobile-primary").disabled = action.disabled;
  }
}
window.addEventListener("scroll", updateMobileAction, { passive: true });
window.addEventListener("resize", updateMobileAction);
async function resume(initial = false) {
  if (!settings.key) return;
  try {
    const data = await api();
    setCurrent(data.session);
  } catch (e) {
    if (e.status === 410) {
      expired = true;
      return;
    }
    if (e.status === 404) {
      if (!initial) throw new Error("The reservation has not been created. Reserve the slot to continue.");
      return;
    }
    throw e;
  }
  sceneImage = asset(settings.scene);
  currentFrame =
    session.role === "seller"
      ? session.preview
        ? "preview"
        : "scene"
      : session.frames.length
        ? session.frames.length - 1
        : session.preview && session.role !== "buyer"
          ? "preview"
          : "scene";
  if (currentFrame !== "scene") await getImage(currentFrame);
  else await renderScene();
  if (session.role !== "seller") await Promise.all(session.frames.map((f) => getImage(f.index)));
}
async function openInvitation() {
  if (settings.key) {
    await resume(true);
    if (session || expired) return;
  }
  const response = await api("/invite", undefined, "json", inviteId);
  offer = response.offer;
  settings.network = offer.network === "sepolia" ? "sepolia" : "studio";
  settings.scene = offer.scene;
  settings.seed = offer.seed;
  settings.view = savedView(offer.view);
  settings.profile = offer.profile;
  remember();
  await renderScene();
}
async function acceptInvitation() {
  if (!settings.key) {
    settings.key = inviteId.slice(0, 4) + "." + keyForRun();
    remember();
  }
  setCurrent((await api("/accept", { invitation: inviteId })).session);
  announce("The slot is yours. Your worker pass is ready.");
}
async function issueInvitation() {
  const response = await api("/invite", {});
  settings.invitation = response.invitation;
  setCurrent(response.session);
  copied = false;
  remember();
  announce("Invitation ready. Share the link with another buyer.");
}
async function copyInvitation() {
  try {
    await navigator.clipboard.writeText(inviteUrl());
    copied = true;
    announce("Invitation link copied.");
  } catch {
    const control = document.createElement("input");
    control.value = inviteUrl();
    control.readOnly = true;
    control.className = "invite-input";
    control.setAttribute("aria-label", "Buyer invitation link");
    $("action-buttons").append(control);
    control.select();
    announce("Select and copy the invitation link.");
    return;
  }
  draw();
}
let checkingBuyer = false;
async function refreshBuyer() {
  if (checkingBuyer || busy || document.hidden || !settings.key) return;
  const token = settings.key;
  checkingBuyer = true;
  try {
    const record = (await api()).session;
    if (token !== settings.key || busy) return;
    if (
      session.handoff === record.handoff &&
      session.phase === record.phase &&
      session.frames.length === record.frames.length
    )
      return;
    if (session.holder !== record.holder) announce("Buyer B accepted the invitation.");
    setCurrent(record);
    draw();
  } catch (e) {
    if (e.status === 410) {
      expired = true;
      draw();
    }
  } finally {
    checkingBuyer = false;
  }
}
function stopReplay() {
  clearInterval(replayTimer);
  replayTimer = null;
}
function restart() {
  if (inviteId) {
    sessionStorage.removeItem(storageKey);
    location.replace("/studio");
    return;
  }
  stopReplay();
  requestVersion++;
  pendingPreview = undefined;
  images.clear();
  imageTemps.forEach((url) => URL.revokeObjectURL(url));
  imageTemps.clear();
  session = null;
  pendingTransaction = null;
  currentFrame = "scene";
  settings.key = null;
  settings.tested = false;
  settings.seed = 0;
  settings.view = undefined;
  sceneImage = asset(settings.scene);
  expired = false;
  error = "";
  busy = "";
  settings.invitation = null;
  copied = false;
  remember();
  draw();
  announce("A fresh reservation is ready.");
}
async function perform(action, fn, label) {
  if (busy) return;
  const focusControls = $("controls").contains(document.activeElement);
  stopReplay();
  error = "";
  changeBusy(label);
  try {
    await fn();
  } catch (e) {
    expired = e.status === 410;
    error =
      e.name === "AbortError"
        ? "The worker took too long to answer. Retry the current step to recover its result."
        : e.message || "The worker could not complete this step.";
  } finally {
    clearInterval(elapsedTimer);
    busy = "";
    draw();
    if (error) announce(error);
    if (focusControls && document.activeElement === document.body)
      $("action-buttons").querySelector(".primary")?.focus({ preventScroll: true });
  }
}
async function reserve() {
  if (!settings.network || (isLive() && !networkConfig?.available)) throw Error("Check the session network before reserving.");
  if (!settings.key) {
    settings.key = keyForRun();
    remember();
  }
  let data;
  const terms = { scene: settings.scene, seed: settings.seed, profile: settings.profile, network: settings.network };
  if (settings.view) terms.view = settings.view;
  try {
    data = await api("", terms);
  } catch (e) {
    if (e.status !== 409 || !/fresh session key/i.test(e.message)) throw e;
    settings.key = keyForRun();
    remember();
    data = await api("", terms);
  }
  setCurrent(data.session);
  if (session.holder === "A") {
    changeBusy("Rendering A’s proof frame…");
    await requestFrame(session.credentials.A, 0);
    announce("Reserved. Buyer A received a real proof frame.");
  } else await resume();
}
async function renderSequence() {
  while (session.frames.length < session.totalFrames) {
    const index = session.frames.length;
    changeBusy("Rendering frame " + (index + 1) + " of " + session.totalFrames + "…");
    await requestFrame(session.credentials.B, index, index === 0 ? settings.profile : undefined);
  }
  announce("All four frames arrived. The bond is ready to settle.");
}
async function testOldPass() {
  try {
    await api("/render", { credential: session.credentials.A, index: 0 });
  } catch (e) {
    if (e.status !== 403) throw e;
    settings.tested = true;
    remember();
    announce("The worker blocked Buyer A’s old pass.");
    return;
  }
  throw new Error("The worker accepted the old pass. Revocation could not be confirmed.");
}
function download() {
  const source = images.get(currentFrame);
  if (!source) return;
  const a = document.createElement("a");
  a.href = source;
  a.download =
    "vowshift-" +
    settings.scene +
    "-" +
    (currentFrame === "preview" ? "proof" : "frame-" + (currentFrame + 1)) +
    ".png";
  document.body.append(a);
  a.click();
  a.remove();
}
async function expand() {
  const viewer = $("viewer");
  if (document.fullscreenElement) {
    await document.exitFullscreen();
    return;
  }
  if (viewer.classList.contains("expanded")) {
    viewer.classList.remove("expanded");
    return;
  }
  try {
    if (viewer.requestFullscreen) {
      await viewer.requestFullscreen();
      return;
    }
  } catch {}
  viewer.classList.add("expanded");
}
function playback() {
  if (replayTimer) {
    stopReplay();
    draw();
    return;
  }
  currentFrame = 0;
  replayTimer = setInterval(() => {
    currentFrame = (currentFrame + 1) % session.frames.length;
    draw();
  }, 750);
  draw();
}
async function click(action, value) {
  if (action === "advance") {
    const next = $("action-buttons").querySelector(".primary");
    if (next && !next.disabled) return click(next.dataset.action);
  }
  if (action === "fullscreen") return expand();
  if (action === "download") return download();
  if (action === "frame") {
    stopReplay();
    const frame = Number(value);
    if (images.has(frame)) {
      currentFrame = frame;
      draw();
      return;
    }
    return perform(
      "frame",
      async () => {
        await getImage(frame);
        currentFrame = frame;
      },
      "Opening frame…",
    );
  }
  if (busy) return;
  if (action === "check-network") return perform(action, loadNetwork, "Checking Sepolia…");
  if (action === "scene" && !settings.key && !session && Object.hasOwn(scenes, value)) {
    settings.scene = value;
    settings.seed = 0;
    settings.view = undefined;
    settings.key = null;
    error = "";
    remember();
    return renderScene();
  }
  if (action === "vary" && !settings.key && !session) {
    settings.seed = crypto.getRandomValues(new Uint16Array(1))[0];
    settings.key = null;
    remember();
    return perform("vary", renderScene, "Drawing a new view…");
  }
  if (action === "profile" && !session?.frames.length) {
    settings.profile = value;
    remember();
    draw();
    return;
  }
  if (action === "restart") return restart();
  if (action === "replay") return playback();
  if (action === "leave") {
    location.assign("/studio");
    return;
  }
  if (action === "open-invite") return perform(action, openInvitation, "Loading the invitation…");
  if (action === "accept") return perform(action, acceptInvitation, "Accepting the pass…");
  if (action === "invite") return perform(action, issueInvitation, "Creating the invitation…");
  if (action === "copy-invite") return copyInvitation();
  if (action === "refresh")
    return perform(
      action,
      async () => {
        setCurrent((await api()).session);
        announce("Buyer activity refreshed.");
      },
      "Refreshing buyer activity…",
    );
  if (action === "resume") {
    deferredRestore = false;
    return perform(action, () => resume(), "Restoring your session…");
  }
  if (action === "reserve") return perform(action, reserve, isLive() ? "Verifying the ENS provider and reserving…" : "Reserving the slot…");
  if (action === "proof")
    return perform(action, () => requestFrame(session.credentials.A, 0), "Rendering A’s proof frame…");
  if (action === "transfer")
    return perform(
      action,
      async () => {
        setCurrent((await api("/transfer", {})).session);
        announce("Buyer B now owns the slot.");
      },
      "Transferring the pass…",
    );
  if (action === "test") return perform(action, testOldPass, "Checking the old pass…");
  if (action === "render") return perform(action, renderSequence, "Starting the render…");
  if (action === "settle")
    return perform(
      action,
      async () => {
        setCurrent((await api("/settle", {})).session);
        announce("Bond settled. Buyer B received " + number(session.settlement.payout) + creditUnit() + ".");
      },
      "Settling the bond…",
    );
}
const film = $("demo"), player = $("judge-film");
function openLinkedFilm() {
  if (location.hash === "#demo") film.open = true;
}
openLinkedFilm();
window.addEventListener("hashchange", openLinkedFilm);
film.querySelector("summary").addEventListener("click", () => {
  if (!film.open) player.play().catch(() => {});
});
film.addEventListener("toggle", () => {
  if (!film.open) player.pause();
  updateMobileAction();
});
$("try-demo").addEventListener("click", (event) => {
  player.pause();
  if (event.currentTarget.target === "_self" && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    film.open = false;
    if (location.hash === "#demo") history.replaceState(null, "", "#controls");
  }
});
document.addEventListener("click", (event) => {
  if (event.target.closest('a[href="#controls"]')) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    $("controls").scrollIntoView({ block: "start" });
    $("controls").focus({ preventScroll: true });
    return;
  }
  const button = event.target.closest("button[data-action]");
  if (!button || button.disabled) return;
  void click(button.dataset.action, button.dataset.value);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") $("viewer").classList.remove("expanded");
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && replayTimer) {
    stopReplay();
    draw();
  }
});
setInterval(() => {
  if (!expired && !session?.settlement && (session?.handoff === "invited" || session?.role === "seller"))
    void refreshBuyer();
}, 4500);
async function loadNetwork() {
  try {
    const res = await fetch("/api/studio/network", { cache: "no-store", signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw Error();
    const config = await res.json();
    if (typeof config.available !== "boolean" || config.chainId !== 11155111) throw Error();
    networkConfig = config;
    if (!settings.key && !inviteId) {
      const choice = ["studio", "sepolia"].includes(requestedNetwork) ? requestedNetwork : settings.network;
      settings.network = choice || (config.available ? "sepolia" : "studio");
      if (settings.network === "sepolia" && !config.available) error = "Sepolia is unavailable here. Select Fast studio to use demo credits.";
    } else if (!settings.network && !inviteId) settings.network = "studio";
  } catch {
    networkConfig = { failed: true };
    if (!settings.key && !inviteId) error = "Could not check Sepolia. Retry the network check or select Fast studio.";
  }
  draw();
}
$("network-select").addEventListener("change", event => {
  if (settings.key || inviteId || session || busy) return;
  settings.network = event.target.value;
  error = "";
  remember();
  draw();
});
recall();
deferredRestore = Boolean(settings.key && location.hash === "#demo");
sceneImage = asset(settings.scene);
draw();
void loadNetwork();
if (inviteId) void perform("open-invite", openInvitation, "Loading the invitation…");
else if (settings.key && !deferredRestore) {
  void perform(
    "resume",
    async () => {
      await resume(true);
      if (!session) await renderScene();
    },
    "Restoring your session…",
  );
} else if (settings.seed || settings.view) void renderScene();

const viewport = $("screen");
let drag;
const degrees = (n) => ((Math.round(n) % 360) + 360) % 360;
function turnTo(yaw, pitch, draft) {
  yaw = degrees(yaw);
  pitch = degrees(pitch);
  if (yaw === (settings.view?.yaw ?? 0) && pitch === (settings.view?.pitch ?? 0)) return false;
  settings.view = yaw || pitch ? {yaw, pitch} : undefined;
  void renderScene(draft);
  return true;
}
viewport.addEventListener("pointerdown", (event) => {
  if (!viewport.classList.contains("turnable") || !event.isPrimary || event.button !== 0) return;
  const { width, height } = viewport.getBoundingClientRect();
  drag = { id: event.pointerId, x: event.clientX, y: event.clientY, width, height,
    yaw: settings.view?.yaw ?? 0, pitch: settings.view?.pitch ?? 0, moved: false };
  viewport.setPointerCapture(event.pointerId);
});
function moveDrag(event) {
  if (drag?.id !== event.pointerId || !viewport.classList.contains("turnable")) return;
  const yaw = drag.yaw + (event.clientX - drag.x) * 360 / drag.width;
  const pitch = drag.pitch + (event.clientY - drag.y) * 360 / drag.height;
  if (turnTo(yaw, pitch, true)) drag.moved = true;
}
function finishDrag(event) {
  if (drag?.id !== event.pointerId) return;
  if (event.type === "pointerup") moveDrag(event);
  const changed = drag.moved;
  drag = undefined;
  if (changed && viewport.classList.contains("turnable")) {
    remember();
    void renderScene();
  }
}
viewport.addEventListener("pointermove", moveDrag);
viewport.addEventListener("pointerup", finishDrag);
viewport.addEventListener("pointercancel", finishDrag);
viewport.addEventListener("lostpointercapture", finishDrag);
const keyTurns = {ArrowLeft: [-15, 0], ArrowRight: [15, 0], ArrowUp: [0, -15], ArrowDown: [0, 15]};
viewport.addEventListener("keydown", (event) => {
  if (!viewport.classList.contains("turnable") || event.altKey || event.ctrlKey || event.metaKey) return;
  if (!Object.hasOwn(keyTurns, event.key) && event.key !== "Home") return;
  event.preventDefault();
  if (event.key === "Home") turnTo(0, 0, false);
  else {
    const [dx, dy] = keyTurns[event.key];
    turnTo((settings.view?.yaw ?? 0) + dx, (settings.view?.pitch ?? 0) + dy, false);
  }
  remember();
});
