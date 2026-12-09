#!/usr/bin/env node
/*
 * VERIFRAX proof, from a terminal or a pipeline.
 * Needs Node 20 or newer and proof.js beside this file. Nothing else.
 *
 *   node cli.mjs keygen                              print a new signing key (keep it secret)
 *   node cli.mjs seal <file> --key <keyfile>         print a proof for the file
 *   node cli.mjs verify <file> <proof.json>          check a file against its proof
 *   node cli.mjs verify --proof <proof.json>         check a proof on its own
 *
 * Options: --note "text" (seal), --issuers <file> (verify), --json (verify: print the full result).
 * The key can also come from the environment as VERIFRAX_KEY (the content of the key file).
 *
 * Exit codes: 0 PASS · 1 FAIL · 2 CONTRADICTED · 3 INDETERMINATE · 64 bad usage or unreadable input.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { generateStoredKey, importSigner, parseProof, seal, verify } from "./proof.js";

const EXIT = { PASS: 0, FAIL: 1, CONTRADICTED: 2, INDETERMINATE: 3 };

function usage(message) {
  if (message) process.stderr.write(`${message}\n\n`);
  process.stderr.write([
    "usage:",
    "  node cli.mjs keygen",
    "  node cli.mjs seal <file> --key <keyfile> [--note \"text\"]",
    "  node cli.mjs verify <file> <proof.json> [--issuers <file>] [--json]",
    "  node cli.mjs verify --proof <proof.json> [--json]",
    ""
  ].join("\n"));
  process.exit(64);
}

function parse(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (["--key", "--note", "--issuers", "--proof"].includes(arg)) {
      if (i + 1 >= argv.length) usage(`${arg} needs a value`);
      options[arg.slice(2)] = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--")) usage(`unknown option ${arg}`);
    else positional.push(arg);
  }
  return { positional, options };
}

async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function readJson(path, what) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    usage(`cannot read ${what} ${path}: ${error.message}`);
  }
  return null;
}

const [command, ...rest] = process.argv.slice(2);
const { positional, options } = parse(rest);

if (command === "keygen") {
  const key = await generateStoredKey();
  process.stdout.write(`${JSON.stringify(key, null, 2)}\n`);
  process.stderr.write(`key id ${key.key_id}\nThe private_key field signs in your name. Store this file as a secret.\n`);
} else if (command === "seal") {
  if (positional.length !== 1) usage("seal takes one file");
  let stored = null;
  if (options.key) stored = await readJson(options.key, "key file");
  else if (process.env.VERIFRAX_KEY) {
    try { stored = JSON.parse(process.env.VERIFRAX_KEY); } catch { usage("VERIFRAX_KEY is not a key file"); }
  } else usage("seal needs a key: --key <keyfile> or VERIFRAX_KEY");
  let signer;
  try {
    signer = await importSigner(stored);
  } catch (error) {
    usage(`that key cannot be used: ${error.message}`);
  }
  const [file] = positional;
  let info;
  try { info = await stat(file); } catch (error) { usage(`cannot read ${file}: ${error.message}`); }
  const proof = await seal({ sha256: await hashFile(file), bytes: info.size, name: basename(file), note: options.note, signer });
  process.stdout.write(`${JSON.stringify(proof, null, 2)}\n`);
} else if (command === "verify") {
  const proofPath = options.proof || positional[1];
  const file = options.proof ? positional[0] : positional[0];
  if (!proofPath || (!options.proof && positional.length !== 2) || (options.proof && positional.length > 1)) usage("verify takes a file and a proof, or --proof alone");
  let proof;
  try {
    proof = parseProof(await readFile(proofPath, "utf8"));
  } catch (error) {
    process.stderr.write(`FAIL  ${proofPath}: not a readable proof (${error.message})\n`);
    process.exit(EXIT.FAIL);
  }
  let sha256 = null;
  if (file) {
    try { sha256 = await hashFile(file); } catch (error) { usage(`cannot read ${file}: ${error.message}`); }
  }
  const issuers = options.issuers ? (await readJson(options.issuers, "issuers file")).issuers : [];
  const result = await verify(proof, { sha256, issuers });
  if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else {
    const who = result.signer ? `key ${result.signer.key_id.slice(0, 16)} (${result.signer.recognised ? result.signer.name || "recognised" : "self-declared"})` : "unknown signer";
    const when = result.claim ? `${result.claim.created_at} by the signer's clock` : "";
    process.stdout.write(`${result.verdict}  ${file || proofPath}\n`);
    if (result.verdict === "FAIL") process.stdout.write("  nothing this proof states can be relied on\n");
    else if (result.signer) process.stdout.write(`  signed ${when}, ${who}\n`);
    if (result.reason_codes.length) process.stdout.write(`  ${result.reason_codes.join(" ")}\n`);
  }
  process.exit(EXIT[result.verdict] === undefined ? 1 : EXIT[result.verdict]);
} else usage(command ? `unknown command ${command}` : "");
