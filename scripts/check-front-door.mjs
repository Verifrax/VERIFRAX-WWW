#!/usr/bin/env node
/*
 * Checks for the front door (next/).
 *
 * Rule for every assertion in this file: compare what the code produced with
 * something that does not depend on that code. Node's own crypto, the manifest
 * on disk, a deliberately broken input. No assertion reads back a value that
 * the check itself put there.
 *
 *   node scripts/check-front-door.mjs                    everything; the browser part is skipped when Playwright is absent
 *   node scripts/check-front-door.mjs --no-browser       library, gate, command line, generated files, page rules
 *   node scripts/check-front-door.mjs --require-browser  fail when the browser part cannot run
 *   node scripts/check-front-door.mjs --require-full     also fail unless the committed projection data earns FULL_OBSERVATORY
 */

import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign as nodeSign, verify as nodeVerify } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as P from "../next/assets/proof.js";
import { BLOCKED, FILES, FULL, SAFE, evaluateGate } from "../next/assets/gate.js";
import { expectedCensus, layout } from "../next/assets/layout.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const flags = new Set(process.argv.slice(2));
const THREE_SHA256 = "3e690ac7d180b0aadf0891bea39eec643e29e2d3e75c99b18689518665f69ba6";

let passed = 0;
const failures = [];
const notes = [];
function ok(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} (${detail})` : name);
}
const section = (title) => process.stdout.write(`\n${title}\n`);
const say = (text) => process.stdout.write(`  ${text}\n`);
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const same = (a, b) => P.canonical(a) === P.canonical(b);
const clone = (value) => JSON.parse(JSON.stringify(value));

/* Independent oracle: does Node's crypto, given only the public parts, accept this proof's signature? */
function nodeAccepts(proof) {
  const { signature, ...body } = proof;
  const data = Buffer.from(P.canonical(body));
  const raw = Buffer.from(proof.signer.public_key, "base64url");
  const sig = Buffer.from(signature, "base64url");
  if (proof.signer.alg === "Ed25519") {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") }, format: "jwk" });
    return nodeVerify(null, data, key, sig);
  }
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33, 65).toString("base64url") }, format: "jwk" });
  return nodeVerify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, sig);
}

/* ------------------------------------------------------------------ 1. proof library */

async function checkLibrary() {
  section("1. Proof library");
  for (const size of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 121, 128, 1000, 65537]) {
    const data = randomBytes(size);
    for (const chunk of [1, 7, 64, 4096]) {
      const hash = new P.Sha256();
      for (let o = 0; o < size; o += chunk) hash.update(data.subarray(o, Math.min(size, o + chunk)));
      ok(`sha256 of ${size} bytes in ${chunk}-byte pieces matches Node`, P.bytesToHex(hash.digest()) === sha256(data));
    }
  }
  const big = randomBytes(33 * 1024 * 1024);
  ok("a file past the streaming threshold hashes to what Node computes", (await P.sha256File(new Blob([big]))) === sha256(big));
  for (const n of [0, 1, 2, 3, 31, 32, 64, 65]) {
    const bytes = randomBytes(n);
    ok(`base64url of ${n} bytes matches Node`, P.b64uEncode(bytes) === bytes.toString("base64url") && (n === 0 || Buffer.from(P.b64uDecode(P.b64uEncode(bytes))).equals(bytes)));
  }
  ok("canonical form sorts keys and drops whitespace", P.canonical({ b: 1, a: [true, null, "x"], c: { z: 1, y: 2 } }) === '{"a":[true,null,"x"],"b":1,"c":{"y":2,"z":1}}');

  for (const alg of P.ALGORITHMS) {
    const signer = await P.generateSigner(alg);
    const file = randomBytes(5000);
    const hash = sha256(file);
    const proof = await P.seal({ sha256: hash, bytes: file.length, name: "film.mov", note: "delivery v3", signer });
    ok(`${alg}: Node's own crypto accepts the signature`, nodeAccepts(proof));
    ok(`${alg}: honest proof with its file is PASS`, (await P.verify(proof, { sha256: hash })).verdict === "PASS");
    ok(`${alg}: proof alone is INDETERMINATE`, (await P.verify(proof)).verdict === "INDETERMINATE");
    ok(`${alg}: another file is CONTRADICTED`, (await P.verify(proof, { sha256: sha256(randomBytes(9)) })).verdict === "CONTRADICTED");
    const unknown = await P.verify(proof, { sha256: hash });
    const known = await P.verify(proof, { sha256: hash, issuers: [{ key_id: signer.key_id, name: "Known" }] });
    ok(`${alg}: authority is self-declared unless the key is recognised`, unknown.stages[2].state === "self" && known.stages[2].state === "proven");
    const edits = [
      (p) => { p.artifact.sha256 = p.artifact.sha256.replace(/.$/, (c) => (c === "0" ? "1" : "0")); },
      (p) => { p.artifact.bytes += 1; },
      (p) => { p.artifact.name = "other.mov"; },
      (p) => { p.claim.created_at = "2020-01-01T00:00:00.000Z"; },
      (p) => { p.claim.note = "delivery v4"; },
      (p) => { p.claim.type = "approval"; },
      (p) => { p.verification.reference = "https://example.invalid/"; }
    ];
    for (const [i, edit] of edits.entries()) {
      const altered = clone(proof);
      edit(altered);
      ok(`${alg}: edit ${i + 1} to a signed field is FAIL, and Node agrees it no longer verifies`,
        (await P.verify(altered, { sha256: altered.artifact.sha256 })).verdict === "FAIL" && !nodeAccepts(altered));
    }
    const other = await P.generateSigner(alg);
    const swapped = clone(proof);
    swapped.signer.public_key = other.public_key;
    swapped.signer.key_id = other.key_id;
    ok(`${alg}: swapping in another key is FAIL`, (await P.verify(swapped, { sha256: hash })).verdict === "FAIL");
    const lied = clone(proof);
    lied.signer.key_id = "a".repeat(64);
    ok(`${alg}: a key id that is not the key's hash is FAIL`, (await P.verify(lied, { sha256: hash })).verdict === "FAIL");
    ok(`${alg}: an unknown field is FAIL`, (await P.verify({ ...proof, extra: 1 }, { sha256: hash })).verdict === "FAIL");
    ok(`${alg}: a proof survives the trip through a link`, (await P.verify(P.decodeShare(P.encodeShare(proof)), { sha256: hash })).verdict === "PASS");
    let extracted = true;
    try { await crypto.subtle.exportKey("pkcs8", signer.privateKey); } catch { extracted = false; }
    ok(`${alg}: a browser key cannot be read out`, !extracted);

    const stored = await P.generateStoredKey(alg);
    const imported = await P.importSigner(stored);
    const viaStored = await P.seal({ sha256: hash, signer: imported });
    ok(`${alg}: a stored key signs and Node accepts it`, nodeAccepts(viaStored) && (await P.verify(viaStored, { sha256: hash })).verdict === "PASS");
    let mismatch = "";
    try { await P.importSigner({ ...stored, public_key: (await P.generateStoredKey(alg)).public_key }); } catch (error) { mismatch = error.message; }
    ok(`${alg}: a key file whose halves do not belong together is refused`, mismatch === "E_KEY_PAIR_MISMATCH");
  }
  for (const junk of [null, 1, "x", [], {}, { schema: P.SCHEMA }]) ok(`junk input ${JSON.stringify(junk)} is FAIL`, (await P.verify(junk)).verdict === "FAIL");
}

/* ------------------------------------------------------------------ 2. published schema */

function schemaErrors(schema, value, path = "$") {
  const errors = [];
  if ("const" in schema && value !== schema.const) errors.push(`${path} const`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path} enum`);
  if (schema.type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return [`${path} type`];
    for (const key of schema.required || []) if (!(key in value)) errors.push(`${path}.${key} required`);
    for (const [key, child] of Object.entries(value)) {
      if (schema.properties && schema.properties[key]) errors.push(...schemaErrors(schema.properties[key], child, `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${key} additional`);
    }
  } else if (schema.type === "string") {
    if (typeof value !== "string") return [`${path} type`];
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path} pattern`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path} maxLength`);
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path} minLength`);
  } else if (schema.type === "integer") {
    if (!Number.isInteger(value)) return [`${path} type`];
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path} minimum`);
  } else if (schema.pattern && (typeof value !== "string" || !new RegExp(schema.pattern).test(value))) errors.push(`${path} pattern`);
  return errors;
}

async function checkSchema() {
  section("2. Published proof format");
  const schema = JSON.parse(await readFile(join(root, "next", "proof.schema.json"), "utf8"));
  ok("the schema names the format the library writes", schema.properties.schema.const === P.SCHEMA);
  ok("the schema lists the algorithms the library signs with", same([...schema.properties.signer.properties.alg.enum].sort(), [...P.ALGORITHMS].sort()));
  for (const alg of P.ALGORITHMS) {
    const proof = await P.seal({ sha256: sha256(randomBytes(40)), bytes: 40, name: "a.bin", note: "n", signer: await P.generateSigner(alg) });
    ok(`${alg}: a freshly sealed proof satisfies the published schema`, schemaErrors(schema, proof).length === 0, schemaErrors(schema, proof).join(" "));
    const samples = [
      (p) => { p.extra = 1; },
      (p) => { p.artifact.sha256 = "XYZ"; },
      (p) => { delete p.signer.key_id; },
      (p) => { p.claim.created_at = "yesterday"; },
      (p) => { p.signature = "short"; },
      (p) => { p.signer.alg = "RSA"; },
      (p) => { p.artifact.bytes = -1; },
      (p) => { p.verification.reference = "http://insecure.example/"; }
    ];
    for (const [i, edit] of samples.entries()) {
      const bad = clone(proof);
      edit(bad);
      ok(`${alg}: malformed sample ${i + 1} is rejected by the schema and by the library alike`, schemaErrors(schema, bad).length > 0 && P.validateShape(bad).length > 0);
    }
  }
}

/* ------------------------------------------------------------------ 3. projection gate */

const diskBytes = async (path) => new Uint8Array(await readFile(join(root, path)));
const overlay = (files) => async (path) => (path in files ? (files[path] === null ? Promise.reject(new Error("absent")) : files[path]) : diskBytes(path));
const status = (result, id) => (result.checks.find((c) => c.id === id) || {}).status;
const text = (value) => new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value));

/* Re-sign an attestation the way an attacker in control of the site could: new key, valid signature. */
function resign(attestation) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const unsigned = { ...attestation };
  delete unsigned.signed_payload_sha256;
  delete unsigned.signature;
  const payload = Buffer.from(P.canonical(unsigned));
  const spki = publicKey.export({ type: "spki", format: "der" });
  return {
    attestation: { ...unsigned, signed_payload_sha256: `sha256:${sha256(payload)}`, signature: nodeSign(null, payload, privateKey).toString("base64") },
    keyFile: { public_key_pem: publicKey.export({ type: "spki", format: "pem" }) },
    fingerprint: sha256(spki)
  };
}

async function checkGate() {
  section("3. Projection gate");
  const real = await evaluateGate({ readBytes: diskBytes, dataBase: "data/", assetBase: "" });
  say(`committed data earns: ${real.mode}`);
  for (const c of real.checks.filter((x) => x.status !== "pass")) say(`not confirmed: ${c.text} ${c.detail}`);
  ok("the committed projection data is intact and signed by the pinned key", real.mode !== BLOCKED, real.failed.map((c) => c.id).join(" "));
  if (real.mode !== FULL) notes.push(`The committed projection data earns ${real.mode}, not ${FULL}: ${real.failed.map((c) => `${c.text} ${c.detail}`).join(" | ")}`);
  if (flags.has("--require-full")) ok("the committed projection data earns FULL_OBSERVATORY", real.mode === FULL);

  const manifestBytes = await diskBytes(`data/${FILES.manifest}`);
  const attestation = JSON.parse(Buffer.from(await diskBytes(`data/${FILES.attestation}`)).toString("utf8"));

  const original = Buffer.from(manifestBytes).toString("utf8");
  const renamed = original.replace(/"name":\s*"([A-Z])/, (all, letter) => all.slice(0, -1) + (letter === "X" ? "Y" : "X"));
  let r = await evaluateGate({ readBytes: overlay({ [`data/${FILES.manifest}`]: text(renamed) }), dataBase: "data/" });
  ok("one changed letter in the manifest blocks the projection", renamed !== original && r.mode === BLOCKED && status(r, "manifest_hash") === "fail");

  const badSig = clone(attestation);
  badSig.signature = badSig.signature.replace(/^./, (c) => (c === "A" ? "B" : "A"));
  r = await evaluateGate({ readBytes: overlay({ [`data/${FILES.attestation}`]: text(badSig) }), dataBase: "data/" });
  ok("a wrong signature blocks the projection", r.mode === BLOCKED && status(r, "signature") === "fail");

  const edited = clone(attestation);
  edited.asset_hashes = {};
  r = await evaluateGate({ readBytes: overlay({ [`data/${FILES.attestation}`]: text(edited) }), dataBase: "data/" });
  ok("editing the attestation without the key blocks the projection", r.mode === BLOCKED);

  r = await evaluateGate({ readBytes: overlay({ [`data/${FILES.receipt}`]: null }), dataBase: "data/" });
  ok("a missing file blocks the projection", r.mode === BLOCKED && !r.documents);

  const forged = resign({ ...attestation, asset_hashes: {} });
  const forgedFiles = { [`data/${FILES.attestation}`]: text(forged.attestation), [`data/${FILES.publicKey}`]: text(forged.keyFile) };
  r = await evaluateGate({ readBytes: overlay(forgedFiles), dataBase: "data/" });
  ok("a site that swaps in its own key and re-signs is still blocked, because the key is pinned", r.mode === BLOCKED && status(r, "signature") === "pass" && status(r, "key_pin") === "fail");

  /* With a key we hold, show that each mode is reached by evidence and by nothing else. */
  const pin = { pinnedFingerprint: forged.fingerprint, dataBase: "data/", assetBase: "" };
  r = await evaluateGate({ readBytes: overlay(forgedFiles), ...pin });
  ok("with nothing unconfirmed, the gate grants FULL", r.mode === FULL, r.failed.map((c) => c.id).join(" "));

  const realAsset = "next/vendor/three.module.min.js";
  const realHash = sha256(await diskBytes(realAsset));
  const cases = [
    ["an attested asset that is served and matches keeps FULL", { [realAsset]: `sha256:${realHash}` }, FULL],
    ["an attested asset with the wrong hash drops to SAFE", { [realAsset]: `sha256:${"0".repeat(64)}` }, SAFE],
    ["an attested asset that is not served drops to SAFE", { "models/nothing.glb": `sha256:${realHash}` }, SAFE],
    ["an asset attested with the hash of an empty file drops to SAFE", { "models/empty.glb": `sha256:${sha256("")}` }, SAFE]
  ];
  for (const [name, assets, expected] of cases) {
    const made = resign({ ...attestation, asset_hashes: assets });
    r = await evaluateGate({
      readBytes: overlay({ [`data/${FILES.attestation}`]: text(made.attestation), [`data/${FILES.publicKey}`]: text(made.keyFile) }),
      dataBase: "data/", assetBase: "", pinnedFingerprint: made.fingerprint
    });
    ok(name, r.mode === expected, r.mode);
  }

  const manifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8"));
  const drawn = layout(manifest);
  const expected = expectedCensus(manifest);
  ok("the layout places every chamber, repository, host, stage and rail the manifest lists, once",
    drawn.chambers.length === manifest.chambers.length && drawn.repositories.length === manifest.repositories.length &&
    drawn.hosts.length === manifest.hosts.length && drawn.stages.length === manifest.journey.length &&
    drawn.rails.length === expected.rail && new Set(drawn.repositories.map((x) => x.id)).size === manifest.repositories.length);
  ok("the journey stages in the manifest are the stages the verifier reports on", same(drawn.stages.map((s) => s.id), [...P.STAGES]));
  ok("exactly one front gate, and it faces the visitor", drawn.repositories.filter((x) => x.kind === "front_gate").length === 1 && Math.abs(drawn.gate.angle) < 1e-9);
  return { real, manifest };
}

/* ------------------------------------------------------------------ 4. files on disk */

async function checkFiles() {
  section("4. Generated files, vendored code, page rules");
  const build = spawnSync(process.execPath, [join(root, "scripts", "build-front-door.mjs"), "--check"], { encoding: "utf8" });
  ok("verifrax.json and llms.txt are current", build.status === 0, build.stderr.trim());
  ok("the vendored three.js is the pinned r160 build", sha256(await readFile(join(root, "next", "vendor", "three.module.min.js"))) === THREE_SHA256);
  ok("its licence travels with it", (await readFile(join(root, "next", "vendor", "THREE-LICENSE.txt"), "utf8")).includes("MIT License"));

  const html = await readFile(join(root, "next", "index.html"), "utf8");
  const csp = (/http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html) || [])[1] || "";
  ok("the page forbids itself from connecting anywhere but its own origin", /default-src 'none'/.test(csp) && /connect-src 'self'(;|$)/.test(csp) && /script-src 'self'(;|$)/.test(csp) && /form-action 'none'/.test(csp));
  ok("no script, style or image is loaded from another origin", !/<(script|link|img|iframe|source|video|audio)\b[^>]*\b(src|href)="(https?:)?\/\//i.test(html.replace(/<link rel="canonical"[^>]*>/, "")));
  ok("no inline script or inline style", !/<script(?![^>]*\b(src=|type="application\/ld\+json"))[^>]*>/i.test(html) && !/<style\b/i.test(html) && !/\sstyle="/i.test(html) && !/\son[a-z]+="/i.test(html));
  ok("the headline is in the markup, not painted by script", /<h1[^>]*>[^<]{8,}<\/h1>/.test(html));
  for (const file of ["door.js", "scene.js", "gate.js", "layout.js", "proof.js"]) {
    const source = await readFile(join(root, "next", "assets", file), "utf8");
    ok(`${file}: no eval, no beacons, no sockets, no remote fetch`, !/\beval\s*\(|new Function\b|XMLHttpRequest|WebSocket|sendBeacon|EventSource|fetch\(\s*["'`]https?:/.test(source));
  }
  const issuers = JSON.parse(await readFile(join(root, "next", "issuers.json"), "utf8"));
  ok("every recognised issuer has a key id and a name", Array.isArray(issuers.issuers) && issuers.issuers.every((x) => /^[0-9a-f]{64}$/.test(x.key_id) && typeof x.name === "string" && x.name));
}

/* ------------------------------------------------------------------ 5. command line */

async function checkCli() {
  section("5. Command line");
  const dir = await mkdtemp(join(tmpdir(), "vfx-cli-"));
  const cli = join(root, "next", "assets", "cli.mjs");
  const run = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, VERIFRAX_KEY: "", ...env } });
  try {
    const content = randomBytes(2048);
    await writeFile(join(dir, "build.zip"), content);
    const keygen = run(["keygen"]);
    ok("keygen exits 0", keygen.status === 0);
    await writeFile(join(dir, "signing.key"), keygen.stdout);
    const sealed = run(["seal", "build.zip", "--key", "signing.key", "--note", "v1.2.3"]);
    ok("seal exits 0", sealed.status === 0, sealed.stderr);
    await writeFile(join(dir, "build.proof.json"), sealed.stdout);
    const proof = JSON.parse(sealed.stdout);
    ok("the sealed fingerprint is the file's SHA-256, and Node accepts the signature", proof.artifact.sha256 === sha256(content) && nodeAccepts(proof));
    ok("verify with the right file exits 0", run(["verify", "build.zip", "build.proof.json"]).status === 0);
    ok("verify with the proof alone exits 3", run(["verify", "--proof", "build.proof.json"]).status === 3);
    await writeFile(join(dir, "other.zip"), randomBytes(2048));
    ok("verify with another file exits 2", run(["verify", "other.zip", "build.proof.json"]).status === 2);
    await writeFile(join(dir, "edited.proof.json"), sealed.stdout.replace("v1.2.3", "v9.9.9"));
    ok("verify with an edited proof exits 1", run(["verify", "build.zip", "edited.proof.json"]).status === 1);
    ok("seal with the key in the environment exits 0", run(["seal", "build.zip"], { VERIFRAX_KEY: keygen.stdout }).status === 0);
    ok("seal without a key refuses with exit 64", run(["seal", "build.zip"]).status === 64);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ 6. the page, in a real browser */

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8" };
function serve() {
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
      let file = normalize(join(root, path));
      if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
      let info = await stat(file).catch(() => null);
      if (info && info.isDirectory()) {
        if (!path.endsWith("/")) { res.writeHead(301, { location: `${path}/` }).end(); return; }
        file = join(file, "index.html");
        info = await stat(file).catch(() => null);
      }
      if (!info) { res.writeHead(404, { "content-type": "text/plain" }).end("not found"); return; }
      res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" }).end(await readFile(file));
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

function obeys(look, mode, chambers) {
  if (mode === FULL) return !look.wireframe && look.coreSolid && look.beams === chambers && look.halo > 0;
  if (mode === SAFE) return !look.wireframe && !look.coreSolid && look.beams === 0;
  return look.wireframe && !look.coreSolid && look.beams === 0 && look.halo === 0 && look.capGlow === 0;
}

async function checkBrowser(playwright, { real, manifest }) {
  section("6. The page, in a real browser");
  const { chromium } = playwright;
  const gl = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
  const { server, url } = await serve();
  const dir = await mkdtemp(join(tmpdir(), "vfx-page-"));
  const browser = await chromium.launch({ args: gl });
  const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.ready === "true", null, { timeout: 30000 });
  const verdict = (page, word) => page.waitForSelector(`#result[data-verdict="${word}"]`, { timeout: 15000 }).then(() => true, () => false);
  const watch = (page, errors, away) => {
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("request", (q) => { if (!q.url().startsWith(url) && !/^(data|blob):/.test(q.url())) away.push(q.url()); });
  };
  try {
    for (const [label, viewport, mobile] of [["phone", { width: 390, height: 844 }, true], ["desktop", { width: 1360, height: 820 }, false]]) {
      const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
      const page = await context.newPage();
      const errors = [];
      const away = [];
      watch(page, errors, away);
      await page.goto(`${url}/next/`, { waitUntil: "domcontentloaded" });
      const first = await page.evaluate(() => {
        const box = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight && b.right <= innerWidth && b.width > 0; };
        return { headline: box("h1"), seal: box("cta-seal"), verify: box("cta-verify"), words: document.getElementById("h1").textContent.trim().split(/\s+/).length, at: performance.now() };
      });
      ok(`${label}: the headline and both actions are on the first screen before any script has run its course`, first.headline && first.seal && first.verify);
      ok(`${label}: the headline is short enough to read at a glance`, first.words <= 6, `${first.words} words`);
      await ready(page);
      /* Paint timing is the direct measurement. Some headless builds report none for the first page they open, so the
         entry is waited for, and when it never comes the time at which the headline was measured in place stands in.
         Either number is a real measurement, and the line says which one it is. */
      const paint = await page.evaluate(() => new Promise((resolve) => {
        const read = () => (performance.getEntriesByName("first-contentful-paint")[0] || {}).startTime || 0;
        if (read()) { resolve(read()); return; }
        let observer = null;
        const finish = () => { if (observer) observer.disconnect(); resolve(read()); };
        const timer = setTimeout(finish, 2000);
        try {
          observer = new PerformanceObserver(() => { if (read()) { clearTimeout(timer); finish(); } });
          observer.observe({ type: "paint", buffered: true });
        } catch { clearTimeout(timer); finish(); }
      }));
      const shown = paint || first.at;
      ok(`${label}: the first screen is up in well under three seconds`, shown > 0 && shown < 3000,
        paint ? `first contentful paint at ${Math.round(paint)} ms` : `headline in place at ${Math.round(first.at)} ms; this browser reported no paint timing`);

      const seen = await page.evaluate(() => ({
        mode: window.verifrax.mode(), renderer: window.verifrax.renderer(), census: window.verifrax.census(), look: window.verifrax.appearance(),
        badge: document.getElementById("mode-text").textContent, chips: [...document.querySelectorAll(".chip")].every((c) => c.getBoundingClientRect().right <= innerWidth && c.getBoundingClientRect().left >= 0)
      }));
      ok(`${label}: the page judges its own data exactly as this script did`, seen.mode === real.mode, `${seen.mode} vs ${real.mode}`);
      ok(`${label}: drawn in WebGL`, seen.renderer === "webgl", seen.renderer);
      ok(`${label}: the scene graph holds exactly what the manifest lists`, same(seen.census, expectedCensus(manifest)), JSON.stringify(seen.census));
      ok(`${label}: what is drawn obeys the gate`, obeys(seen.look, seen.mode, manifest.chambers.length), JSON.stringify(seen.look));
      ok(`${label}: all five perspectives are reachable without scrolling`, seen.chips);

      /* seal a sentence, then let Node judge what the browser made */
      const sentence = `front door check ${label} ${randomBytes(6).toString("hex")}`;
      await page.click("#cta-verify");
      await page.click("#tab-seal");
      await page.fill("#text-seal", sentence);
      await page.click("#text-seal-go");
      ok(`${label}: sealing a sentence ends in PASS`, await verdict(page, "PASS"));
      const proof = JSON.parse(await page.inputValue("#proof-in"));
      ok(`${label}: the browser's fingerprint is the SHA-256 Node computes`, proof.artifact.sha256 === sha256(sentence));
      ok(`${label}: Node's own crypto accepts the browser's signature`, nodeAccepts(proof));
      await page.waitForFunction(() => window.verifrax.appearance().pads.every((p) => p !== "idle"), null, { timeout: 20000 }).catch(() => {});
      const after = await page.evaluate(() => ({ pads: window.verifrax.appearance().pads, stages: window.verifrax.result().stages.map((s) => s.state) }));
      const nodeView = (await P.verify(proof, { sha256: sha256(sentence) })).stages.map((s) => s.state);
      ok(`${label}: each stage in the scene shows the state Node's verifier gives it`, same(after.pads, nodeView) && same(after.stages, nodeView), JSON.stringify(after.pads));

      await page.click('[data-test="alter"]');
      ok(`${label}: an altered proof is FAIL`, await verdict(page, "FAIL"));
      await page.click("#undo-test");
      ok(`${label}: undoing the test restores PASS`, await verdict(page, "PASS"));
      await page.click('[data-test="wrong"]');
      ok(`${label}: a different file is CONTRADICTED`, await verdict(page, "CONTRADICTED"));
      await page.click("#undo-test");
      await verdict(page, "PASS");
      await page.click('[data-test="nofile"]');
      ok(`${label}: no file is INDETERMINATE`, await verdict(page, "INDETERMINATE"));
      await page.click("#undo-test");
      await verdict(page, "PASS");

      /* seal a real file */
      const filePath = join(dir, `${label}-delivery.bin`);
      const fileBytes = randomBytes(70000);
      await writeFile(filePath, fileBytes);
      await page.setInputFiles("#file-seal", filePath);
      await page.waitForFunction((name) => { try { return JSON.parse(document.getElementById("proof-in").value).artifact.name === name; } catch { return false; } }, basename(filePath), { timeout: 15000 }).catch(() => {});
      const fileProof = JSON.parse(await page.inputValue("#proof-in"));
      ok(`${label}: sealing a file records its real name, size and SHA-256`, fileProof.artifact.name === basename(filePath) && fileProof.artifact.bytes === fileBytes.length && fileProof.artifact.sha256 === sha256(fileBytes) && nodeAccepts(fileProof));

      /* the proof travels in a link; the file does not */
      const second = await context.newPage();
      const errors2 = [];
      watch(second, errors2, away);
      await second.goto(`${url}/next/#p=${P.encodeShare(fileProof)}`);
      await ready(second);
      ok(`${label}: a shared link opens as INDETERMINATE until the file is supplied`, await verdict(second, "INDETERMINATE"));
      await second.setInputFiles("#file-verify", filePath);
      ok(`${label}: supplying the right file turns it into PASS`, await verdict(second, "PASS"));
      const wrongPath = join(dir, `${label}-wrong.bin`);
      await writeFile(wrongPath, randomBytes(100));
      await second.setInputFiles("#file-verify", wrongPath);
      ok(`${label}: supplying a wrong file turns it into CONTRADICTED`, await verdict(second, "CONTRADICTED"));
      await second.close();

      /* every perspective opens and says something */
      for (const name of ["builder", "auditor", "buyer", "machine"]) {
        await page.click(`.chip[data-view="${name}"]`);
        const shown = await page.evaluate((n) => { const el = document.getElementById(`panel-${n}`); return !el.hidden && el.querySelector(".lede").getBoundingClientRect().height > 0; }, name);
        ok(`${label}: the ${name} perspective opens`, shown);
      }
      await page.click('#panel-machine a[href="verifrax.json"]');
      await page.waitForFunction(() => { const v = document.querySelector("#panel-machine .viewer-text"); return v && v.textContent.length > 100; }, null, { timeout: 10000 }).catch(() => {});
      const shownJson = await page.evaluate(() => { const v = document.querySelector("#panel-machine .viewer-text"); return v ? v.textContent : ""; });
      ok(`${label}: the machine description opens inside the page, byte for byte the file on disk`, shownJson === (await readFile(join(root, "next", "verifrax.json"), "utf8")));
      const audit = await page.evaluate(() => ({ rows: document.querySelectorAll("#census tr").length, bad: document.querySelectorAll("#census .bad").length }));
      ok(`${label}: the machine view counts what is drawn and finds no difference from the manifest`, audit.rows > 5 && audit.bad === 0);
      await page.click('.chip[data-view="auditor"]');
      await page.click("#selftest");
      await page.waitForFunction(() => document.querySelectorAll("#selftest-out li").length === 5, null, { timeout: 15000 }).catch(() => {});
      ok(`${label}: the in-page tamper test passes all five cases`, (await page.evaluate(() => [...document.querySelectorAll("#selftest-out li")].map((li) => li.dataset.status))).join() === "pass,pass,pass,pass,pass");
      const shownChecks = await page.evaluate(() => [...document.querySelectorAll("#gate-checks li")].map((li) => `${li.dataset.check}:${li.dataset.status}`));
      ok(`${label}: the auditor view lists the gate's checks as this script computed them`, same(shownChecks, real.checks.map((c) => `${c.id}:${c.status}`)));
      await page.click('.chip[data-view="visitor"]');

      ok(`${label}: nothing was requested from any other origin`, away.length === 0, away.slice(0, 3).join(" "));
      ok(`${label}: no errors in the console`, errors.length + errors2.length === 0, [...errors, ...errors2].slice(0, 3).join(" | "));
      await context.close();
    }

    /* a tampered site must not look authoritative */
    for (const [name, target, edit] of [
      ["a forged signature", FILES.attestation, (json) => { json.signature = json.signature.replace(/^./, (c) => (c === "A" ? "B" : "A")); }],
      ["an edited manifest", FILES.manifest, (json) => { json.chambers[0].name = "IMPOSTOR"; }]
    ]) {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
      await context.route(`**/data/${target}`, async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        edit(json);
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(json) });
      });
      const page = await context.newPage();
      await page.goto(`${url}/next/`);
      await ready(page);
      const seen = await page.evaluate(() => ({ mode: window.verifrax.mode(), look: window.verifrax.appearance(), badge: document.getElementById("mode-text").textContent, html: document.documentElement.dataset.mode }));
      ok(`with ${name}, the page declares itself blocked`, seen.mode === BLOCKED && seen.html === BLOCKED && seen.badge === "BLOCKED");
      ok(`with ${name}, nothing is drawn with authority`, obeys(seen.look, BLOCKED, manifest.chambers.length), JSON.stringify(seen.look));
      await context.close();
    }

    /* reduced motion: the result is shown at once, nothing is animated to reach it */
    {
      const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: "reduce" });
      const page = await context.newPage();
      await page.goto(`${url}/next/`);
      await ready(page);
      await page.click("#cta-verify");
      await page.click("#tab-seal");
      await page.fill("#text-seal", "reduced motion");
      await page.click("#text-seal-go");
      await verdict(page, "PASS");
      const pads = await page.evaluate(() => window.verifrax.appearance().pads);
      ok("with reduced motion, every stage shows its state immediately", pads.every((p) => p !== "idle"), JSON.stringify(pads));
      await context.close();
    }
  } finally {
    await browser.close();
  }

  /* without WebGL the same data is drawn as a plan, and sealing still works */
  const plain = await chromium.launch({ args: ["--disable-3d-apis", "--disable-gpu"] });
  try {
    const page = await (await plain.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
    await page.goto(`${url}/next/`);
    await ready(page);
    const seen = await page.evaluate(() => ({ renderer: window.verifrax.renderer(), census: window.verifrax.census() }));
    ok("without WebGL the page falls back to a plan view", seen.renderer === "plan", seen.renderer);
    ok("the plan view holds exactly what the manifest lists", same(seen.census, expectedCensus(manifest)), JSON.stringify(seen.census));
    await page.click("#cta-verify");
    await page.click("#tab-seal");
    await page.fill("#text-seal", "no webgl");
    await page.click("#text-seal-go");
    ok("without WebGL, sealing still ends in PASS", await verdict(page, "PASS"));
  } finally {
    await plain.close();
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ run */

await checkLibrary();
await checkSchema();
const gateFacts = await checkGate();
await checkFiles();
await checkCli();

if (!flags.has("--no-browser")) {
  let playwright = null;
  try {
    playwright = createRequire(join(root, "package.json"))("playwright");
  } catch {
    playwright = null;
  }
  if (playwright) await checkBrowser(playwright, gateFacts);
  else if (flags.has("--require-browser")) ok("Playwright is installed for the browser checks", false, "npm install --no-save playwright && npx playwright install chromium");
  else notes.push("Browser checks SKIPPED: Playwright is not installed. Install it and rerun, or CI will run them.");
}

process.stdout.write("\n");
for (const note of notes) process.stdout.write(`NOTE  ${note}\n`);
if (failures.length) {
  for (const failure of failures) process.stdout.write(`FAIL  ${failure}\n`);
  process.stdout.write(`\n${failures.length} failed, ${passed} passed\n`);
  process.exit(1);
}
process.stdout.write(`all ${passed} checks passed\n`);
