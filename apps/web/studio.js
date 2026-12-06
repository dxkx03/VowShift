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
const storageKey = "capacity-rights.studio.v1" + (inviteId ? ".guest." + inviteId : "");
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
const settings = { scene: "orbit", seed: 0, profile: "congested", key: null, tested: false, invitation: null };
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
let previewPromise,
  requestVersion = 0,
  startedAt = 0,
  elapsedTimer;
const imageTemps = new Set();
function remember() {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(settings));
  } catch {}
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
      if (["standard", "congested"].includes(old.profile)) settings.profile = old.profile;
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
    settings.scene = value.scene;
    settings.seed = value.seed;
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
async function api(suffix = "", payload, format = "json", token = settings.key) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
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
        message = (await response.json()).error || message;
      } catch {}
      throw Object.assign(new Error(message), { status: response.status });
    }
    return format === "blob" ? await response.blob() : await response.json();
  } finally {
    clearTimeout(timeout);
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
async function renderScene() {
  const version = ++requestVersion,
    { scene, seed } = settings;
  if (!seed) {
    sceneImage = asset(scene);
    draw();
    return;
  }
  try {
    previewPromise ??= import("/studio-render.mjs");
    const { renderStudioFrame } = await previewPromise;
    if (version !== requestVersion) return;
    const bytes = await renderStudioFrame({ scene, seed, width: 640, height: 400 });
    if (version !== requestVersion) return;
    const prior = sceneImage;
    sceneImage = keepImage(new Blob([bytes], { type: "image/png" }));
    if (imageTemps.delete(prior)) URL.revokeObjectURL(prior);
    draw();
  } catch {
    if (version !== requestVersion) return;
    previewPromise = null;
    sceneImage = asset(scene);
    settings.seed = 0;
    remember();
    error = "The alternate view could not be generated. The original scene is ready to use.";
    draw();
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
    '</strong><small>Current pass holder</small></div><span class="pass-id">ACTIVE</span></div>'
  );
}
function primary(action, title, symbol = "→") {
  return (
    '<button type="button" class="primary" data-action="' +
    action +
    '" ' +
    (busy ? "disabled" : "") +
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
  const stage = currentStage();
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
    description = "This studio pass has expired. A new reservation comes with a fresh set of demo credits.";
    buttons = primary("restart", "Start a new session");
  } else if (inviteId && !session) {
    title = offer?.available === false ? "Offer already closed" : "Take the render pass";
    description =
      "Buyer A has offered you a render slot for 10 studio credits. Accept it to run the worker from this browser.";
    body = terms([
      ["Selected scene", scenes[settings.scene].name],
      ["Purchase price", "10 credits"],
      ["Bond attached", "8 credits"],
    ]);
    buttons =
      offer?.available === false
        ? primary("leave", "Open the studio")
        : offer
          ? primary("accept", "Accept as Buyer B")
          : primary("open-invite", "Load the invitation");
  } else if (!session) {
    title = "Reserve the slot";
    description = "Take the render pass as Buyer A. The provider puts up a bond to cover late delivery.";
    body = terms([
      ["Reservation price", "12 credits"],
      ["Provider bond", "8 credits"],
      ["Your starting balance", "24 credits"],
    ]);
    buttons = primary("reserve", "Reserve for 12 credits");
  } else if (session.holder === "A") {
    title = "Pass the slot on";
    description =
      "Buyer B offers 10 credits for your reservation. The render pass and its guarantee transfer together.";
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
      buttons = primary("transfer", "Transfer to Buyer B") + secondary("invite", "Invite another buyer");
    }
    if (!session.preview) buttons += secondary("proof", "Render A’s proof frame");
  } else if (session.role === "seller") {
    title = session.settlement ? "Buyer B settled the slot" : "Buyer B has the pass";
    description = session.settlement
      ? "The buyer finished the render and settled the bond. You received the resale price when the pass transferred."
      : "The invited buyer accepted your slot. They can now render and settle from their own browser.";
    body =
      pass("B") +
      terms([
        ["You received", number(session.resalePrice) + " credits"],
        ["Frames delivered", session.frames.length + " of " + session.totalFrames],
      ]) +
      (settings.tested
        ? '<p class="system-response"><b>Your old pass was blocked</b>The worker returned HTTP 403.</p>'
        : "");
    buttons = !settings.tested
      ? primary("test", "Test my old pass")
      : primary("refresh", "Refresh buyer activity", "↻");
    if (session.settlement) buttons += secondary("restart", "Start a new session");
  } else if (session.role !== "buyer" && !settings.tested && !session.frames.length) {
    title = "Try the old pass";
    description =
      "Buyer B owns the slot. Send one more render request with Buyer A’s original pass to test the handoff.";
    body = pass("B") + terms([["Buyer A received", number(session.resalePrice) + " credits"]]);
    buttons = primary("test", "Test Buyer A’s pass");
  } else if (session.frames.length < session.totalFrames) {
    title = "Render the sequence";
    description = "Run four frames as Buyer B. The worker measures each delivery against the slot’s deadline.";
    body =
      (settings.tested
        ? '<p class="system-response"><b>Buyer A’s pass was blocked</b>The worker rejected the old credential (HTTP 403).</p>'
        : session.role === "buyer"
          ? pass("B")
          : "") + profiles();
    buttons = primary("render", session.frames.length ? "Continue rendering" : "Render 4 frames as B");
  } else if (!session.settlement) {
    const onTime = session.frames.filter((f) => f.onTime).length;
    title = "Settle the bond";
    description =
      "The worker finished all four frames. Apply the delivery terms to pay Buyer B and return any unused bond to the provider.";
    body = terms([
      ["Frames on time", onTime + " of " + session.totalFrames],
      ["Service deadline", duration(session.deadlineMs) + " per frame"],
      ["Bond held", number(session.balances.escrow) + " credits"],
    ]);
    buttons = primary("settle", "Settle the bond");
  } else {
    const s = session.settlement;
    title = "Render settled";
    description = "Your frames are ready. The measured delivery determined how the bond was distributed.";
    body =
      '<div class="payout"><strong>' +
      esc(number(s.payout)) +
      " credits</strong><small>Paid to Buyer B from the bond</small></div>" +
      terms([
        ["Frames on time", s.onTime + " of " + s.totalFrames],
        ["Provider refund", number(s.refund) + " credits"],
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
      "><summary>Credit balances</summary>" +
      terms([
        ["Buyer A", number(session.balances.A)],
        ["Buyer B", number(session.balances.B)],
        ["Provider", number(session.balances.provider)],
        ["Escrow", number(session.balances.escrow)],
      ]) +
      "</details>"
    : "";
}
function drawTray() {
  const tray = $("media-tray"),
    isSequence = session?.holder === "B" && (session.frames.length || busy.startsWith("Rendering frame"));
  if (!isSequence) {
    tray.setAttribute("aria-label", "Scene library");
    tray.innerHTML =
      '<div class="tray-heading"><h2>Scene library</h2><span class="tray-count">' +
      (session || inviteId ? "Locked at reservation" : "Choose a scene") +
      '</span></div><div class="scene-list">' +
      Object.entries(scenes)
        .map(
          ([key, s]) =>
            '<button class="scene-card" type="button" data-action="scene" data-value="' +
            key +
            '" ' +
            (session || inviteId || busy ? "disabled" : "") +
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
    '<div class="tray-heading"><h2>Rendered frames</h2><span class="tray-count">' +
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
  const canPose = !session && !busy && !inviteId;
  $("screen").classList.toggle("turnable", canPose);
  $("screen").tabIndex = canPose ? 0 : -1;
  $("screen").setAttribute(
    "aria-label",
    canPose
      ? "Artwork preview. Drag horizontally or use the left and right arrow keys to turn the scene."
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
  $("vary-button").hidden = Boolean(session || inviteId);
  $("vary-button").disabled = Boolean(busy);
  const meta = currentFrame === "preview" ? session?.preview : session?.frames[currentFrame];
  const status = $("frame-status");
  status.classList.toggle("delivered", delivered);
  status.lastChild.textContent = delivered && meta ? meta.width + " × " + meta.height + " · PNG" : "Preview ready";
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
  const show =
    action &&
    window.matchMedia("(max-width:700px)").matches &&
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
  if (session.role !== "seller") await Promise.all(session.frames.map((f) => getImage(f.index)));
}
async function openInvitation() {
  if (settings.key) {
    await resume(true);
    if (session || expired) return;
  }
  const response = await api("/invite", undefined, "json", inviteId);
  offer = response.offer;
  settings.scene = offer.scene;
  settings.seed = offer.seed;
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
  images.clear();
  imageTemps.forEach((url) => URL.revokeObjectURL(url));
  imageTemps.clear();
  session = null;
  currentFrame = "scene";
  settings.key = null;
  settings.tested = false;
  settings.seed = 0;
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
  if (!settings.key) {
    settings.key = keyForRun();
    remember();
  }
  let data;
  try {
    data = await api("", { scene: settings.scene, seed: settings.seed, profile: settings.profile });
  } catch (e) {
    if (e.status !== 409 || !/fresh session key/i.test(e.message)) throw e;
    settings.key = keyForRun();
    remember();
    data = await api("", { scene: settings.scene, seed: settings.seed, profile: settings.profile });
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
    "capacity-rights-" +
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
  if (action === "scene" && !session && Object.hasOwn(scenes, value)) {
    settings.scene = value;
    settings.seed = 0;
    settings.key = null;
    error = "";
    remember();
    return renderScene();
  }
  if (action === "vary" && !session) {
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
  if (action === "resume") return perform(action, () => resume(), "Restoring your session…");
  if (action === "reserve") return perform(action, reserve, "Reserving the slot…");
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
        announce("Bond settled. Buyer B received " + number(session.settlement.payout) + " credits.");
      },
      "Settling the bond…",
    );
}
document.addEventListener("click", (event) => {
  if (event.target.closest('a[href="#controls"]')) {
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
recall();
sceneImage = asset(settings.scene);
draw();
if (inviteId) void perform("open-invite", openInvitation, "Loading the invitation…");
else if (settings.key) {
  void perform(
    "resume",
    async () => {
      await resume(true);
      if (!session || currentFrame === "scene") await renderScene();
    },
    "Restoring your session…",
  );
} else if (settings.seed) void renderScene();

// Coalesce pointer movement so one CPU preview finishes before another starts.
const viewport = $("screen");
let drag,
  renderingPose = false,
  queuedPose;
async function updatePose(seed) {
  if (session || busy || inviteId) return;
  queuedPose = ((seed % 65536) + 65536) % 65536;
  if (renderingPose) return;
  renderingPose = true;
  try {
    while (queuedPose !== undefined && !session && !busy) {
      const next = queuedPose;
      queuedPose = undefined;
      if (settings.seed === next) continue;
      settings.seed = next;
      remember();
      await renderScene();
    }
  } finally {
    renderingPose = false;
    queuedPose = undefined;
  }
}
viewport.addEventListener("pointerdown", (event) => {
  if (!viewport.classList.contains("turnable") || !event.isPrimary || event.button !== 0) return;
  drag = { id: event.pointerId, x: event.clientX, seed: settings.seed };
  viewport.setPointerCapture(event.pointerId);
});
viewport.addEventListener("pointermove", (event) => {
  if (drag?.id === event.pointerId) void updatePose(drag.seed + Math.round((event.clientX - drag.x) / 20));
});
viewport.addEventListener("lostpointercapture", () => {
  drag = null;
});
viewport.addEventListener("keydown", (event) => {
  if (!viewport.classList.contains("turnable") || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  void updatePose((queuedPose ?? settings.seed) + (event.key === "ArrowLeft" ? -1 : 1));
});
