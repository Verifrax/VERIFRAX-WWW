/*
 * VERIFRAX front door: page controller.
 *
 * Order of work on load:
 *   1. the buttons work at once (sealing and verifying need no 3D and no network)
 *   2. the projection gate checks the signed data
 *   3. the scene is built from that data and lit only as far as the gate allows
 *
 * Nothing a visitor seals leaves the device: the page's own policy forbids
 * connections to any other origin.
 */

import * as Proof from "./proof.js";
import { evaluateGate, FULL, SAFE, BLOCKED } from "./gate.js";
import { layout, expectedCensus, RADII } from "./layout.js";

const $ = (id) => document.getElementById(id);

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const meta = (name, fallback) => {
  const el = document.querySelector(`meta[name="${name}"]`);
  return el && el.content ? el.content : fallback;
};
const DATA_BASE = meta("verifrax:data-base", "../data/");
const ASSET_BASE = meta("verifrax:asset-base", "../");
const CONTACT = meta("verifrax:contact", "contact@verifrax.net");
const HOST = location.hostname;
const LIVE = /(^|\.)verifrax\.net$/i.test(HOST) || HOST === "localhost" || HOST === "127.0.0.1";
const PUBLIC_BASE = LIVE ? new URL("./", location.href).href.split("#")[0] : "https://www.verifrax.net/next/";
const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const wide = () => typeof matchMedia === "function" && matchMedia("(min-width: 960px)").matches;

const state = {
  gate: null, manifest: null, renderer: "none", issuers: [], signer: null,
  proof: null, sha256: null, subject: null, result: null, busy: false, panel: null
};

const nullView = {
  plan: null, focus() {}, setInsets() {}, setMode() {}, setScan() {}, resetJourney() {}, select() {},
  playJourney(stages) { (stages || []).forEach((s, i) => litStage(i, s.id, s.state)); },
  census: () => ({}), appearance: () => ({ mode: state.gate ? state.gate.mode : "pending", pads: [] })
};
let view = nullView;

/* ---------- small helpers ---------- */

const short = (hex) => (hex && hex.length > 20 ? `${hex.slice(0, 10)}…${hex.slice(-6)}` : hex || "");
const fmtTime = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : `${d.toISOString().replace("T", " ").replace(/\.\d+Z$/, "")} UTC`;
};
function fmtBytes(n) {
  if (!Number.isFinite(n)) return "";
  if (n < 1024) return `${n} byte${n === 1 ? "" : "s"}`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

async function copyText(text, button) {
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const area = h("textarea", { class: "visually-hidden", readonly: true });
    area.value = text;
    document.body.append(area);
    area.select();
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
  }
  if (button) {
    const label = button.dataset.label || button.textContent;
    button.dataset.label = label;
    button.textContent = ok ? "Copied" : "Select and copy below";
    setTimeout(() => { button.textContent = label; }, 1600);
  }
  return ok;
}
const copyButton = (label, getText, cls = "btn small ghost") =>
  h("button", { class: cls, type: "button", onclick: (event) => copyText(typeof getText === "function" ? getText() : getText, event.currentTarget) }, label);

function explain(error) {
  const code = error && error.message ? error.message : String(error);
  const known = {
    E_NO_WEBCRYPTO: "This browser has no cryptography available here. Open the page over https in a current browser.",
    E_NO_SIGNING_ALGORITHM: "This browser cannot create a signing key.",
    E_SHARE_TOO_LARGE: "That proof is too large to put in a link.",
    E_PROOF_TOO_LARGE: "That is too large to be a proof.",
    E_NOT_AN_OBJECT: "That is not a proof."
  };
  if (known[code]) return known[code];
  if (error instanceof SyntaxError) return "That is not a proof: it is not valid JSON.";
  return `Something went wrong: ${code}`;
}
function showError(text) {
  const el = $("station-error");
  el.textContent = text;
  el.hidden = !text;
}
function progress(text, fraction) {
  $("progress").hidden = text === null;
  if (text === null) return;
  $("progress-text").textContent = fraction === null || fraction === undefined ? text : `${text} ${Math.round(fraction * 100)}%`;
  $("progress-bar").style.width = `${Math.round((fraction === null || fraction === undefined ? 1 : fraction) * 100)}%`;
}

/* ---------- this browser's signing key ---------- */

function openStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("verifrax", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
/* The key is created so that it can sign but cannot be read out, then kept in this browser. */
async function getSigner() {
  if (state.signer) return state.signer;
  let db = null;
  try {
    db = await openStore();
    const saved = await new Promise((resolve, reject) => {
      const request = db.transaction("keys").objectStore("keys").get("signer");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (saved && saved.privateKey && saved.public_key && saved.key_id) {
      state.signer = saved;
      return saved;
    }
  } catch {
    db = null;
  }
  const signer = await Proof.generateSigner();
  if (db) {
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("keys", "readwrite");
        tx.objectStore("keys").put(signer, "signer");
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } catch { /* a key for this visit only */ }
  }
  state.signer = signer;
  return signer;
}

/* ---------- seal ---------- */

async function sealInput(source) {
  if (state.busy) return;
  state.busy = true;
  showError("");
  try {
    showPanel("station");
    setTab("seal");
    view.focus("gate");
    view.setScan(0);
    progress("Fingerprinting on this device", 0);
    let sha;
    let bytes;
    let name;
    if (typeof source === "string") {
      const data = Proof.utf8(source);
      sha = await Proof.sha256Hex(data);
      bytes = data.length;
    } else {
      sha = await Proof.sha256File(source, (fraction) => {
        progress("Fingerprinting on this device", fraction);
        view.setScan(fraction);
      });
      bytes = source.size;
      name = source.name;
    }
    view.setScan(1);
    progress("Signing", null);
    const proof = await Proof.seal({ sha256: sha, bytes, name, signer: await getSigner() });
    state.proof = proof;
    state.sha256 = sha;
    state.subject = typeof source === "string" ? { text: true } : { text: false };
    $("proof-in").value = Proof.canonical(proof);
    await verifyNow({ kicker: "Sealed just now, then checked" });
  } catch (error) {
    showError(explain(error));
  } finally {
    state.busy = false;
    progress(null);
    view.setScan(null);
  }
}

/* ---------- verify ---------- */

async function verifyNow(context = {}) {
  if (!state.proof) return;
  const result = await Proof.verify(state.proof, { sha256: state.sha256, issuers: state.issuers });
  state.result = result;
  renderResult(result, context);
}

let proofTimer = 0;
function proofTyped() {
  clearTimeout(proofTimer);
  proofTimer = setTimeout(() => {
    const text = $("proof-in").value.trim();
    showError("");
    if (!text) {
      state.proof = null;
      state.result = null;
      $("result").hidden = true;
      view.resetJourney();
      return;
    }
    try {
      const proof = Proof.parseProof(text);
      const same = state.proof && Proof.canonical(state.proof) === Proof.canonical(proof);
      state.proof = proof;
      if (!same) state.sha256 = null;
      verifyNow({ kicker: "Checked on this device" });
    } catch (error) {
      showError(explain(error));
    }
  }, 280);
}

async function fileToCheck(file) {
  if (state.busy) return;
  state.busy = true;
  showError("");
  try {
    showPanel("station");
    setTab("verify");
    if (file.size <= 65536 && /json|^$/i.test(file.type) && /\.json$/i.test(file.name)) {
      try {
        const candidate = Proof.parseProof(await file.text());
        if (candidate.schema === Proof.SCHEMA) {
          state.proof = candidate;
          state.sha256 = null;
          $("proof-in").value = Proof.canonical(candidate);
          await verifyNow({ kicker: "Checked on this device" });
          return;
        }
      } catch { /* not a proof: treat it as the file to check */ }
    }
    view.setScan(0);
    progress("Fingerprinting on this device", 0);
    state.sha256 = await Proof.sha256File(file, (fraction) => {
      progress("Fingerprinting on this device", fraction);
      view.setScan(fraction);
    });
    if (!state.proof) {
      showError("File fingerprinted. Now paste the proof, or choose the proof file.");
      return;
    }
    await verifyNow({ kicker: "Checked on this device" });
  } catch (error) {
    showError(explain(error));
  } finally {
    state.busy = false;
    progress(null);
    view.setScan(null);
  }
}

async function runTest(kind) {
  if (!state.proof) return;
  let proof = state.proof;
  let sha = state.sha256;
  let note = "";
  if (kind === "alter") {
    proof = JSON.parse(JSON.stringify(state.proof));
    const last = proof.artifact.sha256.slice(-1);
    proof.artifact.sha256 = proof.artifact.sha256.slice(0, -1) + (last === "0" ? "1" : "0");
    note = "Test: one character of the proof was changed.";
  } else if (kind === "wrong") {
    sha = await Proof.sha256Hex(crypto.getRandomValues(new Uint8Array(32)));
    note = "Test: checked against a different file.";
  } else {
    sha = null;
    note = "Test: checked with no file.";
  }
  renderResult(await Proof.verify(proof, { sha256: sha, issuers: state.issuers }), { kicker: "Test result", test: note });
}

const VERDICTS = {
  PASS: ["Genuine.", "This is the exact file that was sealed, and the seal is intact."],
  INDETERMINATE: ["Seal intact, file not checked.", "Add the file to finish the check."],
  CONTRADICTED: ["Wrong file.", "The seal is intact, but it was made for a different file."],
  FAIL: ["Not genuine.", "The proof was altered, is malformed, or was not signed by the key it names."]
};
const STATE_WORD = { proven: "PROVEN", self: "SELF-DECLARED", none: "NOT CLAIMED", failed: "FAILED" };

function litStage(index, id) {
  const row = document.querySelector(`#stages li[data-id="${id}"]`);
  if (row) row.classList.add("lit");
}

function renderResult(result, context = {}) {
  const box = $("result");
  let [headline, line] = VERDICTS[result.verdict] || ["", ""];
  if (result.reason_codes.includes("ALGORITHM_UNAVAILABLE_HERE")) {
    headline = "Cannot be checked here.";
    line = "This browser cannot check this kind of signature. Try a current browser.";
  }
  const facts = h("dl", { class: "facts" });
  const fact = (term, ...value) => facts.append(h("dt", {}, term), h("dd", {}, ...value));
  if (result.artifact) {
    const a = result.artifact;
    const what = [a.name || (state.subject && state.subject.text ? "Typed text" : null), Number.isFinite(a.bytes) ? fmtBytes(a.bytes) : null].filter(Boolean).join(" · ");
    if (what) fact("Sealed", what);
    fact("Fingerprint", h("span", { class: "mono", title: a.sha256 }, short(a.sha256)));
    fact("When", fmtTime(result.claim.created_at), " (the signer's clock)");
    if (result.claim.note) fact("Note", result.claim.note);
    fact(result.verdict === "FAIL" ? "Names key" : "Signed by", h("span", { class: "mono", title: result.signer.key_id }, `key ${short(result.signer.key_id)}`),
      result.signer.recognised ? ` · ${result.signer.name || "recognised issuer"}` : " · self-declared");
  }

  const stages = h("ol", { class: "stages", id: "stages" }, result.stages.map((s) =>
    h("li", { "data-state": s.state, "data-id": s.id },
      h("span", { class: "dot", "aria-hidden": "true" }),
      h("span", {}, h("b", {}, s.id.toUpperCase()), h("span", { class: "state" }, STATE_WORD[s.state] || "")),
      h("span", { class: "text" }, s.text))));

  const actions = h("div", { class: "actions" });
  const tests = h("div", { class: "tests" });
  if (state.proof && !context.test) {
    const link = () => `${PUBLIC_BASE}#p=${Proof.encodeShare(state.proof)}`;
    if (LIVE && typeof navigator.share === "function") {
      actions.append(h("button", { class: "btn small primary", type: "button", onclick: () => navigator.share({ title: "VERIFRAX proof", url: link() }).catch(() => {}) }, "Share"));
    }
    actions.append(copyButton("Copy link", link, LIVE && typeof navigator.share === "function" ? "btn small ghost" : "btn small primary"));
    actions.append(copyButton("Copy proof", () => Proof.canonical(state.proof)));
    if (LIVE) {
      actions.append(h("button", { class: "btn small ghost", type: "button", onclick: downloadProof }, "Download proof"));
    }
    tests.append(h("p", {}, "Try to break it"), h("div", { class: "actions" },
      h("button", { class: "btn small ghost", type: "button", "data-test": "alter", onclick: () => runTest("alter") }, "Alter the proof"),
      h("button", { class: "btn small ghost", type: "button", "data-test": "wrong", onclick: () => runTest("wrong") }, "Use a wrong file"),
      state.sha256 ? h("button", { class: "btn small ghost", type: "button", "data-test": "nofile", onclick: () => runTest("nofile") }, "Take the file away") : null));
  }

  box.replaceChildren(...[
    h("div", { class: "verdict", "data-verdict": result.verdict },
      h("p", { class: "verdict-kicker" }, context.kicker || "Verdict"),
      h("p", { class: "verdict-word", id: "verdict-word" }, result.verdict),
      h("p", { class: "verdict-line" }, h("strong", {}, headline), " ", line)),
    context.test ? h("p", { class: "test-note" }, context.test, " ",
      h("button", { class: "btn small ghost", type: "button", id: "undo-test", onclick: () => verifyNow({ kicker: "Checked on this device" }) }, "Undo the test")) : null,
    result.artifact && result.verdict === "FAIL" ? h("p", { class: "fine" }, "Below is what the proof states. None of it can be relied on.") : null,
    result.artifact ? facts : null,
    stages,
    actions.childNodes.length ? actions : null,
    tests.childNodes.length ? tests : null,
    state.proof && !context.test ? h("details", {}, h("summary", {}, "The proof"), h("pre", { class: "code", id: "proof-json" }, JSON.stringify(state.proof, null, 2))) : null
  ].filter(Boolean));
  box.hidden = false;
  box.dataset.verdict = result.verdict;
  state.testing = Boolean(context.test);
  if (context.quiet) {
    view.playJourney(result.stages, { instant: true });
    return;
  }
  view.focus("journey");
  view.playJourney(result.stages);
  syncInsets();
  const body = $("sheet-body");
  const top = box.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 6;
  body.scrollTo({ top: Math.max(0, top), behavior: reducedMotion ? "auto" : "smooth" });
}

/* A test must not outlive the panel it was run in: put the real result back, without fanfare. */
function endTest() {
  if (!state.testing) return;
  state.testing = false;
  verifyNow({ kicker: "Checked on this device", quiet: true });
}

function downloadProof() {
  const blob = new Blob([`${JSON.stringify(state.proof, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const base = (state.proof.artifact.name || "seal").replace(/[^\w.-]+/g, "_").slice(0, 80);
  const a = h("a", { href: url, download: `${base}.proof.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------- panels ---------- */

const PANELS = {
  station: { title: "Seal and verify", view: "gate", chip: "visitor" },
  builder: { title: "For builders", view: "builder", chip: "builder" },
  auditor: { title: "For auditors", view: "auditor", chip: "auditor" },
  buyer: { title: "For buyers", view: "buyer", chip: "buyer" },
  machine: { title: "For machines", view: "machine", chip: "machine" }
};

function setChip(name) {
  for (const chip of document.querySelectorAll(".chip")) chip.setAttribute("aria-pressed", String(chip.dataset.view === name));
}
function showPanel(name) {
  const already = state.panel === name;
  if (!already) endTest();
  state.panel = name;
  for (const key of Object.keys(PANELS)) $(`panel-${key}`).hidden = key !== name;
  $("sheet-title").textContent = PANELS[name].title;
  $("sheet").classList.add("open");
  $("sheet").setAttribute("aria-hidden", "false");
  document.body.classList.add("sheet-open");
  setChip(PANELS[name].chip);
  if (!already) {
    $("sheet-body").scrollTop = 0;
    view.focus(name === "station" && state.result ? "journey" : PANELS[name].view);
    if (name === "machine") renderIndex();
  }
  syncInsets();
}
function closeSheet() {
  endTest();
  state.panel = null;
  $("sheet").classList.remove("open");
  $("sheet").setAttribute("aria-hidden", "true");
  document.body.classList.remove("sheet-open");
  setChip("visitor");
  view.focus("overview");
  syncInsets();
}
function setTab(tab) {
  const seal = tab === "seal";
  $("tab-seal").setAttribute("aria-selected", String(seal));
  $("tab-verify").setAttribute("aria-selected", String(!seal));
  $("pane-seal").hidden = !seal;
  $("pane-verify").hidden = seal;
}

function syncInsets(immediate) {
  const dock = document.querySelector(".dock");
  const dockHeight = Math.round(window.innerHeight - dock.getBoundingClientRect().top);
  document.documentElement.style.setProperty("--dock", `${dockHeight}px`);
  const top = Math.round(document.querySelector(".top").getBoundingClientRect().bottom);
  const sheet = $("sheet");
  let inset;
  if (state.panel) {
    inset = wide()
      ? { top, bottom: dockHeight, left: 0, right: sheet.offsetWidth }
      : { top, bottom: dockHeight + sheet.offsetHeight, left: 0, right: 0 };
  } else {
    const hero = $("hero").getBoundingClientRect();
    inset = wide()
      ? { top, bottom: dockHeight, left: Math.min(hero.right, window.innerWidth * 0.42), right: 0 }
      : { top: Math.round(hero.bottom) + 6, bottom: dockHeight, left: 0, right: 0 };
  }
  view.setInsets(inset, { immediate: Boolean(immediate) });
}

/* ---------- inspector ---------- */

const KIND = { chamber: "Sovereign chamber", repository: "Repository", front_gate: "Front gate", host: "Host", stage: "Journey stage", core: "Core" };
function showInspector(item) {
  const box = $("inspector");
  if (!item) {
    box.hidden = true;
    return;
  }
  $("inspector-kind").textContent = KIND[item.kind] || item.kind;
  $("inspector-name").textContent = item.name;
  let text = "";
  const actions = [];
  if (item.kind === "chamber") text = `${item.question} It owns ${item.role}.`;
  else if (item.kind === "repository") text = `${String(item.role || "").replace(/-/g, " ")}. Licence ${item.license || "not stated"}.`;
  else if (item.kind === "front_gate") {
    text = "Everything enters here and is checked before it may count. Send a file through.";
    actions.push(h("button", { class: "btn small primary", type: "button", onclick: () => { showInspector(null); view.select(null); openStation("seal", true); } }, "Seal a file"));
  } else if (item.kind === "host") text = `${item.role}. It must not be: ${(item.mustNotBe || []).join(", ") || "anything else"}.`;
  else if (item.kind === "stage") {
    const now = state.result && state.result.stages.find((s) => s.id === item.id);
    text = `${item.role}.${item.mapsTo ? ` Handled by ${item.mapsTo}.` : ""}${now ? ` Last check: ${STATE_WORD[now.state].toLowerCase()}.` : ""}`;
  } else if (item.kind === "core") text = "The accepted-truth core. This page is a projection derived from it, never the source of it.";
  $("inspector-text").textContent = text.charAt(0).toUpperCase() + text.slice(1);
  if (item.url) actions.push(h("a", { href: item.url, target: "_blank", rel: "noopener" }, "Open ↗"));
  $("inspector-actions").replaceChildren(...actions);
  box.hidden = false;
}
function locate(name) {
  const plan = view.plan;
  if (!plan) return;
  const token = String(name || "").split(/\s*[+/]\s*/)[0].trim();
  const item = plan.chambers.find((c) => c.name === token) || plan.repositories.find((r) => r.name === token) || plan.hosts.find((x) => x.name === token);
  if (!item) return;
  view.select(item);
  showInspector(item);
}

/* ---------- gate, auditor, buyer, machine ---------- */

const MODE_LABEL = { [FULL]: "FULL PROJECTION", [SAFE]: "SAFE PROJECTION", [BLOCKED]: "BLOCKED" };
const MODE_SUMMARY = {
  [FULL]: "Every check passed. The projection is shown at full authority.",
  [SAFE]: "The signed data is intact, but not everything it attests could be confirmed here. So authority is visibly reduced: no beams, dim caps, an open core.",
  [BLOCKED]: "The signed data is missing, altered, or not signed by the pinned key. Only bare structure is drawn."
};
function renderGate() {
  const gate = state.gate;
  document.documentElement.dataset.mode = gate.mode;
  $("mode").dataset.mode = gate.mode;
  $("mode-text").textContent = MODE_LABEL[gate.mode] || "BLOCKED";
  $("mode").setAttribute("aria-label", `Projection status: ${(MODE_LABEL[gate.mode] || "BLOCKED").toLowerCase()}. Open the audit view.`);
  $("gate-summary").textContent = MODE_SUMMARY[gate.mode] || MODE_SUMMARY[BLOCKED];
  $("gate-checks").replaceChildren(...gate.checks.map((c) =>
    h("li", { "data-status": c.status, "data-check": c.id }, c.text, c.detail ? h("small", {}, c.detail) : null)));
  $("key-fingerprint").textContent = gate.keyFingerprint || "unreadable";
}

function renderProducts() {
  const list = (state.manifest && state.manifest.enterprise_products) || [];
  $("products").replaceChildren(...list.map((p) =>
    h("li", {}, h("q", {}, p.buyer_outcome),
      h("button", { type: "button", onclick: () => locate(p.maps_to) }, `${p.name} · show ${p.maps_to}`))));
}

function renderIndex() {
  if (!state.manifest) return;
  const want = expectedCensus(state.manifest);
  const got = view.census();
  const rows = [["", "drawn", "manifest"], ...Object.keys(want).map((kind) => [KIND[kind] || kind.replace("_", " "), got[kind] || 0, want[kind]])];
  $("census").tBodies[0].replaceChildren(...rows.map((row, i) =>
    h("tr", {}, row.map((cell, j) => h("td", { class: i > 0 && j === 1 && row[1] !== row[2] ? "bad" : null }, cell)))));
  const plan = view.plan || layout(state.manifest);
  $("index").replaceChildren(...[...plan.chambers, ...plan.hosts].map((item) =>
    h("button", { type: "button", onclick: () => { view.select(item); showInspector(item); } }, item.name)));
}

async function selfTest() {
  const out = $("selftest-out");
  out.replaceChildren();
  $("selftest").disabled = true;
  try {
    const signer = await Proof.generateSigner();
    const other = await Proof.generateSigner(signer.alg);
    const sha = await Proof.sha256Hex(crypto.getRandomValues(new Uint8Array(32)));
    const wrong = await Proof.sha256Hex(crypto.getRandomValues(new Uint8Array(32)));
    const proof = await Proof.seal({ sha256: sha, bytes: 32, signer });
    const altered = JSON.parse(JSON.stringify(proof));
    altered.claim.created_at = "2020-01-01T00:00:00.000Z";
    const forged = await Proof.seal({ sha256: sha, bytes: 32, signer: { ...other, public_key: signer.public_key, key_id: signer.key_id } });
    const cases = [
      ["An honest proof with its file", proof, sha, "PASS"],
      ["The same proof, date changed afterwards", altered, sha, "FAIL"],
      ["The same proof, signed by someone else under the first key's name", forged, sha, "FAIL"],
      ["The same proof with a different file", proof, wrong, "CONTRADICTED"],
      ["The same proof with no file", proof, null, "INDETERMINATE"]
    ];
    for (const [text, candidate, hash, expected] of cases) {
      const result = await Proof.verify(candidate, { sha256: hash });
      out.append(h("li", { "data-status": result.verdict === expected ? "pass" : "fail" }, text, h("small", {}, `expected ${expected}, got ${result.verdict}`)));
    }
  } catch (error) {
    out.append(h("li", { "data-status": "fail" }, "The self-test could not run.", h("small", {}, explain(error))));
  } finally {
    $("selftest").disabled = false;
  }
}

/* ---------- plan view: the same layout, drawn flat, when WebGL is not available ---------- */

function createPlan({ container, manifest, mode, onPick }) {
  const plan = layout(manifest);
  const NS = "http://www.w3.org/2000/svg";
  const s = (tag, attrs, ...kids) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    el.append(...kids);
    return el;
  };
  const svg = s("svg", { viewBox: "-20.5 -20.5 41 41", role: "group", "aria-label": "Plan view of the VERIFRAX system" });
  for (const radius of Object.values(RADII)) svg.append(s("circle", { class: "p-ring", cx: 0, cy: 0, r: radius }));
  for (const rail of plan.rails) svg.append(s("line", { class: "p-rail", "data-kind": "rail", x1: rail.from.x, y1: rail.from.z, x2: rail.to.x, y2: rail.to.z }));
  const shapes = [];
  const pads = [];
  const add = (item, shape) => {
    shape.setAttribute("data-kind", item.kind);
    shape.setAttribute("tabindex", "0");
    shape.setAttribute("role", "button");
    shape.setAttribute("aria-label", item.name);
    const pick = () => { api.select(item); onPick(item); };
    shape.addEventListener("click", pick);
    shape.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pick(); } });
    shapes.push({ item, shape });
    svg.append(shape);
  };
  for (const r of plan.repositories) {
    if (r.kind === "front_gate") {
      add(r, s("rect", { class: "p-unit", x: r.x - 2.2, y: r.z - 0.35, width: 4.4, height: 0.7 }));
      svg.append(s("text", { x: r.x, y: r.z + 1.5 }, `${r.name} · FRONT GATE`));
    } else add(r, s("rect", { class: "p-unit p-small", x: r.x - 0.24, y: r.z - 0.24, width: 0.48, height: 0.48 }));
  }
  for (const x of plan.hosts) add(x, s("circle", { class: "p-unit p-small", cx: x.x, cy: x.z, r: 0.42 }));
  for (const c of plan.chambers) {
    add(c, s("circle", { class: "p-unit", cx: c.x, cy: c.z, r: 1 }));
    svg.append(s("text", { x: c.x, y: c.z - 1.35 }, c.name));
  }
  add(plan.core, s("circle", { class: "p-unit", cx: 0, cy: 0, r: 1.5 }));
  for (const st of plan.stages) {
    const shape = s("circle", { class: "p-stage", cx: st.x, cy: st.z, r: 0.5, "data-state": "idle" });
    add(st, shape);
    pads.push({ item: st, shape });
  }
  container.replaceChildren(h("p", { class: "plan-caption" }, "PLAN VIEW · THIS BROWSER DID NOT PROVIDE WEBGL FOR THE 3D SCENE"), svg);
  container.dataset.mode = mode;
  container.hidden = false;
  const api = {
    plan,
    focus() {}, setScan() {},
    setInsets(inset) {
      for (const side of ["top", "right", "bottom", "left"]) container.style[side] = `${Math.max(0, Math.round(inset[side] || 0))}px`;
    },
    setMode(next) { container.dataset.mode = next; },
    select(item) { for (const entry of shapes) entry.shape.classList.toggle("sel", Boolean(item) && entry.item === item); },
    resetJourney() { for (const pad of pads) pad.shape.setAttribute("data-state", "idle"); },
    playJourney(stages) {
      const byId = new Map((stages || []).map((x) => [x.id, x.state]));
      pads.forEach((pad, i) => {
        const st = byId.get(pad.item.id) || "none";
        pad.shape.setAttribute("data-state", st);
        litStage(i, pad.item.id, st);
      });
    },
    census() {
      const counts = {};
      for (const el of svg.querySelectorAll("[data-kind]")) counts[el.getAttribute("data-kind")] = (counts[el.getAttribute("data-kind")] || 0) + 1;
      return counts;
    },
    appearance: () => ({ mode: container.dataset.mode, renderer: "plan", pads: pads.map((pad) => pad.shape.getAttribute("data-state")) })
  };
  return api;
}

/* ---------- the site's own files open inside the page, where they can be read and copied ---------- */

async function showFile(link) {
  const panel = link.closest(".panel");
  let viewer = panel.querySelector(".viewer");
  if (viewer && viewer.dataset.href === link.getAttribute("href")) {
    viewer.remove();
    return;
  }
  if (viewer) viewer.remove();
  const pre = h("pre", { class: "code viewer-text", tabindex: "0" }, "Loading");
  viewer = h("div", { class: "viewer", "data-href": link.getAttribute("href") },
    h("div", { class: "viewer-bar" },
      h("span", { class: "mono" }, link.textContent),
      copyButton("Copy", () => pre.textContent),
      LIVE ? h("a", { class: "btn small ghost", href: link.href, target: "_blank", rel: "noopener" }, "Open ↗") : null,
      h("button", { class: "btn small ghost", type: "button", onclick: () => viewer.remove() }, "Close")),
    pre);
  link.closest("ul").after(viewer);
  try {
    const response = await fetch(link.href, { cache: "no-cache" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.text();
    pre.textContent = body.length > 200000 ? `${body.slice(0, 200000)}\n… (${body.length - 200000} more characters)` : body;
  } catch (error) {
    pre.textContent = `Could not be read here: ${error && error.message ? error.message : error}`;
  }
  viewer.scrollIntoView({ block: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
}

/* ---------- boot ---------- */

async function readBytes(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

function openStation(tab, pickFile) {
  showPanel("station");
  setTab(tab);
  if (pickFile) {
    try { $(tab === "seal" ? "file-seal" : "file-verify").click(); } catch { /* the panel is open either way */ }
  }
}

function wire() {
  $("cta-seal").addEventListener("click", () => openStation("seal", true));
  $("cta-verify").addEventListener("click", () => { openStation("verify", false); if (wide()) $("proof-in").focus({ preventScroll: true }); });
  $("tab-seal").addEventListener("click", () => setTab("seal"));
  $("tab-verify").addEventListener("click", () => setTab("verify"));
  $("sheet-close").addEventListener("click", closeSheet);
  $("mode").addEventListener("click", () => showPanel("auditor"));
  $("inspector-close").addEventListener("click", () => { showInspector(null); view.select(null); });
  $("selftest").addEventListener("click", selfTest);
  $("contact-copy").addEventListener("click", (event) => copyText(CONTACT, event.currentTarget));
  $("contact-text").textContent = CONTACT;
  $("cta-mail").href = `mailto:${CONTACT}?subject=${encodeURIComponent("VERIFRAX demo")}`;
  $("preview-note").hidden = LIVE;
  $("link-manifest").href = `${DATA_BASE}verifrax-observatory.json`;

  for (const chip of document.querySelectorAll(".chip")) {
    chip.addEventListener("click", () => (chip.dataset.view === "visitor" ? closeSheet() : showPanel(chip.dataset.view)));
  }
  for (const link of document.querySelectorAll("a[data-inline]")) {
    link.addEventListener("click", (event) => { event.preventDefault(); showFile(link); });
  }
  for (const button of document.querySelectorAll("[data-copy]")) {
    button.addEventListener("click", () => copyText($(button.dataset.copy).textContent, button));
  }

  $("file-seal").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (file) sealInput(file);
  });
  $("file-verify").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    if (file) fileToCheck(file);
  });
  const sealText = () => {
    const text = $("text-seal").value;
    if (text.trim()) sealInput(text);
  };
  $("text-seal-go").addEventListener("click", sealText);
  $("text-seal").addEventListener("keydown", (event) => { if (event.key === "Enter") sealText(); });
  $("proof-in").addEventListener("input", proofTyped);

  let dragDepth = 0;
  window.addEventListener("dragenter", (event) => { event.preventDefault(); dragDepth += 1; document.body.classList.add("dragging"); });
  window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove("dragging"); });
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("dragging");
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (!file) return;
    if (state.panel === "station" && !$("pane-verify").hidden) fileToCheck(file);
    else sealInput(file);
  });
  window.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!$("inspector").hidden) { showInspector(null); view.select(null); } else if (state.panel) closeSheet();
  });
  window.addEventListener("resize", () => syncInsets());
  window.addEventListener("hashchange", readSharedProof);

  $("snip-verify").textContent = [
    `import { verify } from "${PUBLIC_BASE}assets/proof.js";`,
    "",
    "const result = await verify(proof, { sha256 });",
    '// result.verdict: "PASS" | "FAIL" | "CONTRADICTED" | "INDETERMINATE"'
  ].join("\n");
  $("snip-cli").textContent = [
    `curl -sO ${PUBLIC_BASE}assets/proof.js`,
    `curl -sO ${PUBLIC_BASE}assets/cli.mjs`,
    "",
    "# once: make a key and keep the file secret",
    "node cli.mjs keygen > signing.key",
    "",
    "node cli.mjs seal build.zip --key signing.key > build.proof.json",
    "node cli.mjs verify build.zip build.proof.json"
  ].join("\n");
}

function readSharedProof() {
  /* #seal and #verify open the station on that tab, so another page can lead straight into either. */
  const entry = /^#(seal|verify)$/.exec(location.hash);
  if (entry) {
    openStation(entry[1], false);
    return;
  }
  const match = /[#&]p=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (!match) return;
  try {
    state.proof = Proof.decodeShare(match[1]);
    state.sha256 = null;
    state.subject = null;
    $("proof-in").value = Proof.canonical(state.proof);
    openStation("verify", false);
    verifyNow({ kicker: "Opened from a shared link" });
  } catch (error) {
    openStation("verify", false);
    showError(explain(error));
  }
}

async function boot() {
  wire();
  syncInsets(true);

  let gate;
  try {
    gate = await evaluateGate({ readBytes, dataBase: DATA_BASE, assetBase: ASSET_BASE });
  } catch (error) {
    gate = {
      mode: BLOCKED, failed: [], documents: null, keyFingerprint: null, projectionId: "unknown",
      checks: [{ id: "gate", level: "integrity", status: "fail", text: "The projection gate could not run.", detail: explain(error) }]
    };
  }
  state.gate = gate;
  renderGate();

  try {
    const response = await fetch("issuers.json", { cache: "no-cache" });
    const listed = response.ok ? await response.json() : null;
    if (listed && Array.isArray(listed.issuers)) state.issuers = listed.issuers;
  } catch { /* nobody is recognised, which is the honest default */ }

  const manifest = gate.documents && gate.documents.manifest;
  if (manifest && Array.isArray(manifest.chambers)) {
    state.manifest = manifest;
    const options = { canvas: $("stage"), labelLayer: $("labels"), manifest, mode: gate.mode, reducedMotion, onPick: showInspector, onStage: litStage };
    try {
      const { createScene } = await import("./scene.js");
      view = createScene(options);
      state.renderer = "webgl";
    } catch (error) {
      $("stage").hidden = true;
      view = createPlan({ container: $("plan"), manifest, mode: gate.mode, onPick: showInspector });
      state.renderer = "plan";
      state.rendererNote = error && error.message ? error.message : String(error);
    }
    renderProducts();
    if (state.panel) view.focus(state.panel === "station" && state.result ? "journey" : PANELS[state.panel].view);
    if (state.result) view.playJourney(state.result.stages, { instant: true });
    syncInsets(true);
  } else {
    $("stage").hidden = true;
    $("plan").replaceChildren(h("p", { class: "plan-caption" }, "NO PROJECTION DATA COULD BE READ, SO NOTHING IS DRAWN. SEALING AND VERIFYING STILL WORK."));
    $("plan").hidden = false;
  }
  document.documentElement.dataset.renderer = state.renderer;
  document.documentElement.dataset.ready = "true";
  readSharedProof();
}

/* Read-only window into the page for checks, agents and the curious. */
window.verifrax = Object.freeze({
  schema: Proof.SCHEMA,
  mode: () => (state.gate ? state.gate.mode : "pending"),
  gate: () => (state.gate ? state.gate.checks.map((c) => ({ ...c })) : []),
  renderer: () => state.renderer,
  census: () => view.census(),
  expected: () => (state.manifest ? expectedCensus(state.manifest) : null),
  appearance: () => view.appearance(),
  result: () => (state.result ? JSON.parse(JSON.stringify(state.result)) : null),
  verify: Proof.verify
});

boot();
