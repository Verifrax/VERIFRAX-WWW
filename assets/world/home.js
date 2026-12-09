/*
 * VERIFRAX root: the one world, behind the root page.
 *
 * This file brings no scene of its own. It imports the gate, the layout and the scene that
 * www.verifrax.net/next runs, from the same addresses, and reads the same signed projection data.
 * verify.verifrax.net runs byte-for-byte copies of the same files. One world, drawn in three places.
 *
 * What it does, in order:
 *   1. runs the projection gate on the signed data under data/
 *   2. builds the scene from that data, lit only as far as the gate allows
 *   3. tells the scene which part of the window the page leaves free, so the world is centred there
 *
 * It runs nothing else. Every action on this page is a link. Nothing is fetched from another host.
 */
import { evaluateGate, FULL, SAFE, BLOCKED } from "../../next/assets/gate.js";
import { layout, expectedCensus, RADII } from "../../next/assets/layout.js";

const VERSION = "1.0.0";
const ROOT = new URL("../../", import.meta.url);
const DATA_BASE = new URL("data/", ROOT).href;
const ASSET_BASE = ROOT.href;
/* The shared files, named so that anyone can compare them with the other two surfaces. */
const WORLD = Object.freeze({
  gate: new URL("next/assets/gate.js", ROOT).href,
  layout: new URL("next/assets/layout.js", ROOT).href,
  scene: new URL("next/assets/scene.js", ROOT).href,
  engine: new URL("next/vendor/three.module.min.js", ROOT).href,
  data: DATA_BASE
});

const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const wide = () => typeof matchMedia === "function" && matchMedia("(min-width: 900px)").matches;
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

const state = { gate: null, manifest: null, renderer: "none", rendererNote: "" };
const nullView = {
  plan: null, focus() {}, setInsets() {}, setMode() {}, setScan() {}, resetJourney() {}, select() {}, playJourney() {},
  census: () => ({}), appearance: () => ({ mode: state.gate ? state.gate.mode : "pending", pads: [] })
};
let view = nullView;

const explain = (error) => (error && error.message ? error.message : String(error));

/* ---------- what a picked object is ---------- */

const KIND = { chamber: "Chamber", repository: "Repository", front_gate: "Front gate", host: "Host", stage: "Journey stage", core: "Core" };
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
    text = "Everything enters here and is checked before it may count.";
    actions.push(h("a", { class: "btn small primary", href: new URL("next/#seal", ROOT).href }, "Seal a file"));
  } else if (item.kind === "host") text = `${item.role}. It must not be: ${(item.mustNotBe || []).join(", ") || "anything else"}.`;
  else if (item.kind === "stage") text = `${item.role}.${item.mapsTo ? ` Handled by ${item.mapsTo}.` : ""}`;
  else if (item.kind === "core") text = "The accepted-truth core. This page is a projection derived from it, never the source of it.";
  $("inspector-text").textContent = text.charAt(0).toUpperCase() + text.slice(1);
  if (item.url) actions.push(h("a", { href: item.url, rel: "noopener" }, "Open"));
  $("inspector-actions").replaceChildren(...actions);
  box.hidden = false;
}

/* ---------- the gate on this page's own picture ---------- */

const MODE_LABEL = { [FULL]: "FULL PROJECTION", [SAFE]: "SAFE PROJECTION", [BLOCKED]: "BLOCKED" };
const MODE_SUMMARY = {
  [FULL]: "Every check passed. The projection is drawn at full authority.",
  [SAFE]: "The signed data is intact, but not everything it attests could be confirmed here. Authority is visibly reduced: no beams, dim caps, an open core.",
  [BLOCKED]: "The signed data is missing, altered, or not signed by the pinned key. Only bare structure is drawn."
};
function renderGate() {
  const gate = state.gate;
  document.documentElement.dataset.mode = gate.mode;
  $("mode").dataset.mode = gate.mode;
  $("mode-text").textContent = MODE_LABEL[gate.mode] || "BLOCKED";
  $("mode").setAttribute("aria-label", `Projection status: ${(MODE_LABEL[gate.mode] || "BLOCKED").toLowerCase()}. Open the projection check.`);
  $("gate-summary").textContent = MODE_SUMMARY[gate.mode] || MODE_SUMMARY[BLOCKED];
  $("gate-checks").replaceChildren(...gate.checks.map((c) =>
    h("li", { "data-status": c.status, "data-check": c.id }, c.text, c.detail ? h("small", {}, c.detail) : null)));
  $("key-fingerprint").textContent = gate.keyFingerprint || "unreadable";
  const manifest = gate.documents && gate.documents.manifest;
  $("snapshot-line").textContent = manifest
    ? `Projection: ${manifest.projection_id || gate.projectionId || "unnamed"}, generated ${manifest.generated_at || "at an unstated time"}. It can be older than the system it depicts.`
    : "Projection: unreadable.";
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
  container.replaceChildren(h("p", { class: "plan-caption" }, "PLAN VIEW · THIS BROWSER PROVIDED NO WEBGL FOR THE 3D SCENE"), svg);
  container.dataset.mode = mode;
  container.hidden = false;
  const api = {
    plan,
    focus() {}, setScan() {}, setInsets() {},
    setMode(next) { container.dataset.mode = next; },
    select(item) { for (const entry of shapes) entry.shape.classList.toggle("sel", Boolean(item) && entry.item === item); },
    resetJourney() { for (const pad of pads) pad.shape.setAttribute("data-state", "idle"); },
    playJourney(stages) {
      const byId = new Map((stages || []).map((x) => [x.id, x.state]));
      pads.forEach((pad) => {
        const st = byId.get(pad.item.id) || "none";
        pad.shape.setAttribute("data-state", st);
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

/* ---------- where the world goes ---------- */

/*
 * Which part of the window the page leaves free. The scene centres the world there and keeps its labels there.
 * Wide: everything to the right of the column, below the bar. Narrow: the gap in the column, wherever scrolling
 * has put it, never less than a usable strip.
 */
function freeArea() {
  if (wide()) {
    const column = document.querySelector(".column").getBoundingClientRect();
    const bar = document.querySelector(".bar").getBoundingClientRect();
    return { top: Math.round(Math.max(0, Math.min(bar.bottom, innerHeight * 0.2))), bottom: 0, left: Math.round(Math.min(column.right + 20, innerWidth * 0.62)), right: 0 };
  }
  const gap = $("window").getBoundingClientRect();
  const least = Math.min(150, innerHeight);
  const top = Math.round(Math.max(0, Math.min(gap.top, innerHeight - least)));
  const bottom = Math.round(Math.max(0, Math.min(innerHeight - gap.bottom, innerHeight - top - least)));
  return { top, bottom, left: 0, right: 0 };
}
function syncInsets(immediate) {
  const free = freeArea();
  view.setInsets(free, { immediate: Boolean(immediate) });
  /* On a narrow screen the gap can scroll out of sight. Then the page covers the world, and the world's labels are put away. */
  const gap = $("window").getBoundingClientRect();
  const open = wide() || Math.min(innerHeight, gap.bottom) - Math.max(0, gap.top) >= 48;
  $("labels").dataset.covered = String(!open);
  const plan = $("plan");
  if (!plan.hidden) {
    plan.style.top = `${free.top}px`;
    plan.style.bottom = `${free.bottom}px`;
    plan.style.left = `${free.left}px`;
  }
}

/* ---------- boot ---------- */

async function readBytes(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

function wire() {
  $("inspector-close").addEventListener("click", () => { showInspector(null); view.select(null); });
  $("mode").addEventListener("click", () => {
    $("audit").open = true;
    $("audit").scrollIntoView({ block: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("inspector").hidden) { showInspector(null); view.select(null); }
  });
  /* The page scrolls over the world, so the wheel belongs to the page. Hold Ctrl or Command to zoom the scene. */
  document.addEventListener("wheel", (event) => { if (event.target === $("stage") && !event.ctrlKey && !event.metaKey) event.stopPropagation(); }, { capture: true });
  /* The free part of the window moves when the window is resized, when the page scrolls on a narrow screen, and when a block opens. */
  let pending = 0;
  const follow = () => { if (!pending) pending = requestAnimationFrame(() => { pending = 0; syncInsets(true); }); };
  window.addEventListener("resize", follow);
  window.addEventListener("scroll", () => { if (!wide()) follow(); }, { passive: true });
  $("audit").addEventListener("toggle", follow);
}

async function boot() {
  wire();
  document.documentElement.dataset.controls = "ready";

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

  const manifest = gate.documents && gate.documents.manifest;
  if (manifest && Array.isArray(manifest.chambers)) {
    state.manifest = manifest;
    /* The counts are read from the signed data, never typed here. */
    const count = expectedCensus(manifest);
    const gateName = (layout(manifest).repositories.find((r) => r.kind === "front_gate") || {}).name;
    $("census-line").textContent = `${count.repository + count.front_gate} repositories. ${count.chamber} chambers. ${count.host} hosts.${gateName ? ` ${gateName} at the border.` : ""}`;
    const options = { canvas: $("stage"), labelLayer: $("labels"), manifest, mode: gate.mode, reducedMotion, onPick: showInspector, onStage() {} };
    try {
      const { createScene } = await import("../../next/assets/scene.js");
      view = createScene(options);
      state.renderer = "webgl";
    } catch (error) {
      $("stage").hidden = true;
      $("labels").replaceChildren();
      view = createPlan({ container: $("plan"), manifest, mode: gate.mode, onPick: showInspector });
      state.renderer = "plan";
      state.rendererNote = explain(error);
    }
  } else {
    $("stage").hidden = true;
    $("plan").replaceChildren(h("p", { class: "plan-caption" }, "NO PROJECTION DATA COULD BE READ, SO NOTHING IS DRAWN. EVERY LINK ON THIS PAGE STILL WORKS."));
    $("plan").hidden = false;
  }
  syncInsets(true);
  document.documentElement.dataset.renderer = state.renderer;
  document.documentElement.dataset.ready = "true";
}

/* Read-only window into the page for checks, agents and the curious. */
window.verifrax = Object.freeze({
  role: "root",
  version: VERSION,
  world: WORLD,
  mode: () => (state.gate ? state.gate.mode : "pending"),
  gate: () => (state.gate ? state.gate.checks.map((c) => ({ ...c })) : []),
  renderer: () => state.renderer,
  rendererNote: () => state.rendererNote,
  census: () => view.census(),
  expected: () => (state.manifest ? expectedCensus(state.manifest) : null),
  appearance: () => view.appearance()
});

boot();
