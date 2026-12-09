#!/usr/bin/env node
/*
 * Writes the machine-readable descriptions of the front door:
 *
 *   next/verifrax.json   what this is, the proof format, the verdicts, where things live
 *   next/llms.txt        the same, as plain text
 *
 * Everything in them is taken from the projection manifest and from the code
 * that actually runs (proof.js, gate.js), so they cannot drift into fiction.
 * No timestamps: the same inputs always give the same bytes.
 *
 *   node scripts/build-front-door.mjs           write the files
 *   node scripts/build-front-door.mjs --check   fail if the committed files are stale
 */

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALGORITHMS, SCHEMA, VERDICTS, VERIFY_REFERENCE } from "../next/assets/proof.js";
import { BLOCKED, FILES, FULL, PINNED_KEY_FINGERPRINT, SAFE } from "../next/assets/gate.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = "https://www.verifrax.net/next/";
const DATA = "https://www.verifrax.net/data/";

const manifestBytes = await readFile(join(root, "data", FILES.manifest));
const manifest = JSON.parse(manifestBytes.toString("utf8"));
const html = await readFile(join(root, "next", "index.html"), "utf8");
const contact = (/<meta name="verifrax:contact" content="([^"]+)"/.exec(html) || [])[1] || null;

const VERDICT_MEANING = {
  PASS: "The signature is valid and the supplied file is the one that was sealed.",
  FAIL: "The proof is malformed, was altered, or was not signed by the key it names. Rely on nothing it states.",
  CONTRADICTED: "The signature is valid, but the supplied file is not the one that was sealed.",
  INDETERMINATE: "The signature is valid but no file was supplied, or the signature algorithm is unavailable in this runtime."
};
for (const verdict of VERDICTS) if (!VERDICT_MEANING[verdict]) throw new Error(`no description for verdict ${verdict}`);

const NOT_PROVEN = [
  "Who holds the key. A key is self-declared until someone you trust vouches for it.",
  "When the seal was made. The time comes from the signer's own clock.",
  "That the content is true, safe or lawful. Only that it has not changed.",
  "That anyone kept a copy. Keep the proof with the file."
];

const repositories = manifest.repositories || [];
const gate = repositories.find((r) => r.visual_class === "front_gate");

const site = {
  schema: "verifrax.site.v1",
  name: manifest.system.name,
  summary: "Proof for machine action. Seal a file in the browser and anyone can verify it. Nothing is uploaded and no account is needed.",
  url: BASE,
  source: "https://github.com/Verifrax",
  contact,
  boundary: {
    projection_type: manifest.projection_type,
    truth_warning: manifest.truth_warning,
    note: "This page describes VERIFRAX and lets you try it. It does not define truth; the repositories do."
  },
  proof: {
    schema: SCHEMA,
    schema_url: `${BASE}proof.schema.json`,
    library: `${BASE}assets/proof.js`,
    cli: `${BASE}assets/cli.mjs`,
    algorithms: [...ALGORITHMS],
    canonical_form: "JSON with object keys sorted, no whitespace, scalars as JSON writes them. The signature covers every field except `signature`.",
    verification_reference: VERIFY_REFERENCE,
    share_link: `${BASE}#p=<base64url of the canonical proof>`,
    verdicts: Object.fromEntries(VERDICTS.map((v) => [v, VERDICT_MEANING[v]])),
    does_not_prove: NOT_PROVEN
  },
  projection: {
    manifest: `${DATA}${FILES.manifest}`,
    receipt: `${DATA}${FILES.receipt}`,
    ledger: `${DATA}${FILES.ledger}`,
    attestation: `${DATA}${FILES.attestation}`,
    public_key: `${DATA}${FILES.publicKey}`,
    key_fingerprint_sha256: PINNED_KEY_FINGERPRINT,
    manifest_sha256: createHash("sha256").update(manifestBytes).digest("hex"),
    modes: {
      [FULL]: "Every check passed. Shown at full authority.",
      [SAFE]: "Signed data intact, but something it attests could not be confirmed. Authority is visibly reduced.",
      [BLOCKED]: "Signed data missing, altered, or not signed by the pinned key. Structure only."
    }
  },
  system: {
    front_gate: gate ? { name: gate.name, repository: gate.url } : null,
    chambers: (manifest.chambers || []).map((c) => ({ name: c.name, owns: c.role, question: c.question, repository: c.url })),
    journey: (manifest.journey || []).map((s) => ({ stage: s.id, meaning: s.role, handled_by: s.maps_to })),
    hosts: (manifest.hosts || []).map((h) => ({ host: h.host, role: h.role, repository: `https://github.com/${h.owner_repo}` })),
    repositories: repositories.map((r) => ({ name: r.name, class: r.class, license: r.license, url: r.url })),
    questions_buyers_ask: (manifest.enterprise_products || []).map((p) => ({ question: p.buyer_outcome, answered_by: p.maps_to }))
  }
};

const lines = [
  `# ${site.name}`,
  "",
  `> ${site.summary}`,
  "",
  `${site.boundary.note}`,
  "",
  "## Try it",
  "",
  `- Page: ${BASE}`,
  "- Seal: choose a file or type a sentence. A SHA-256 fingerprint is computed on the device and signed with a key that never leaves the browser.",
  "- Verify: paste a proof and choose the file. The verdict is computed on the device.",
  `- Share: a proof fits in a link of the form ${site.proof.share_link}. The file is never in the link.`,
  "",
  "## Verdicts",
  "",
  ...VERDICTS.map((v) => `- ${v}: ${VERDICT_MEANING[v]}`),
  "",
  "## What a seal does not prove",
  "",
  ...NOT_PROVEN.map((x) => `- ${x}`),
  "",
  "## For code",
  "",
  `- Proof format ${SCHEMA}: ${site.proof.schema_url}`,
  `- Library, one file, no dependencies (browser and Node 20+): ${site.proof.library}`,
  `- Command line: ${site.proof.cli} (exit code 0 only on PASS)`,
  `- Algorithms: ${ALGORITHMS.join(", ")}`,
  `- Canonical form: ${site.proof.canonical_form}`,
  "",
  "## The system this page projects",
  "",
  `Everything enters through the front gate, ${gate ? gate.name : "the gate"}. Nine chambers each own one question:`,
  "",
  ...site.system.chambers.map((c) => `- ${c.name} (${c.owns}): ${c.question}`),
  "",
  "A machine action travels nine stages:",
  "",
  ...site.system.journey.map((s, i) => `${i + 1}. ${s.stage}: ${s.meaning}${s.handled_by ? ` (${s.handled_by})` : ""}`),
  "",
  "## Checking this page",
  "",
  `- Signed projection data: ${site.projection.attestation}`,
  `- Projection key fingerprint (SHA-256 of the public key): ${PINNED_KEY_FINGERPRINT}`,
  ...Object.entries(site.projection.modes).map(([mode, text]) => `- ${mode}: ${text}`),
  "",
  "## Contact",
  "",
  `- ${contact || "see the repositories"}`,
  `- Source: ${site.source}`,
  ""
];

const outputs = [
  [join(root, "next", "verifrax.json"), `${JSON.stringify(site, null, 2)}\n`],
  [join(root, "next", "llms.txt"), lines.join("\n")]
];

if (process.argv.includes("--check")) {
  let stale = false;
  for (const [path, want] of outputs) {
    const have = await readFile(path, "utf8").catch(() => null);
    if (have !== want) {
      stale = true;
      process.stderr.write(`stale: ${path}\n`);
    }
  }
  if (stale) {
    process.stderr.write("Run: node scripts/build-front-door.mjs\n");
    process.exit(1);
  }
  process.stdout.write("front door descriptions are current\n");
} else {
  for (const [path, text] of outputs) await writeFile(path, text);
  process.stdout.write(`wrote ${outputs.length} files\n`);
}
