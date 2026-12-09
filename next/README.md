# The front door

`/next/` is a self-contained entry to VERIFRAX: a 3D scene built from the projection manifest, with a working seal-and-verify station inside it.

It sits beside the projected root surface and does not touch it. Nothing in this folder is written by `project_host.py`, and nothing here changes what that script writes, so the existing surface checks keep passing unchanged.

## What a visitor can do

- **Seal** a file or a sentence. The SHA-256 fingerprint is computed on the device and signed with a key that cannot be read out of the browser.
- **Verify** a proof against a file. The verdict is one of `PASS`, `FAIL`, `CONTRADICTED`, `INDETERMINATE`.
- **Share** a proof as a link (`#p=…`). The proof travels in the link. The file never does.
- **Try to break it**: alter the proof, swap the file, take the file away, and watch the verdict change.
- **Switch perspective**: visitor, builder, auditor, buyer, machine. Each one moves the camera and says one thing.
- **Inspect** anything in the scene by tapping it.

The page's own policy (`Content-Security-Policy` in `index.html`) forbids connections to any other origin, so "nothing is uploaded" is something a reader can check, not a promise.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The page. The headline and both actions are plain markup. |
| `assets/proof.js` | The whole proof library. One file, no dependencies, same code in the browser and in Node 20+. |
| `assets/cli.mjs` | The same library from a terminal or a pipeline. Exit code 0 only on `PASS`. |
| `assets/gate.js` | Decides how much of the projection may be shown, from evidence only. |
| `assets/layout.js` | Where everything stands, as a pure function of the manifest. |
| `assets/scene.js` | The 3D scene. Obeys the gate. Animates nothing that did not happen. |
| `assets/door.js` | Page controller, plus a flat plan view for browsers without WebGL. |
| `vendor/three.module.min.js` | three.js r160, vendored and hash-pinned (MIT, licence beside it). No CDN. |
| `proof.schema.json` | JSON Schema for `verifrax.proof.v1`. |
| `issuers.json` | Keys this site recognises by name. Empty: every signer is shown as self-declared. |
| `verifrax.json`, `llms.txt` | Machine-readable descriptions. Generated: `node scripts/build-front-door.mjs`. |

## The gate

| Mode | Earned when | What is drawn |
| --- | --- | --- |
| `FULL_OBSERVATORY` | every check passes | solid lit core, authority beam on every chamber |
| `SAFE_PROJECTION` | the signed data is intact, but something it attests cannot be confirmed | structure, with authority visibly reduced |
| `BLOCKED_PROJECTION` | signed data missing, altered, or not signed by the pinned key | wireframe only |

The scene asks the gate and obeys the answer. Nothing else can set the mode.

**Today the committed data earns `SAFE_PROJECTION`.** The signature and every hash are valid. What cannot be confirmed: the attestation names five model files (`models/*.glb`) with the SHA-256 of an empty file, and none of them exists.

To earn `FULL_OBSERVATORY`, sign an attestation that names only files that are really served:

1. Remove the five `models/*.glb` entries from wherever `asset_hashes` is defined (ledger entry, receipt or manifest), or ship the real files and their real hashes.
2. Re-emit the attestation with `node scripts/emit-observatory-attestation.mjs` on the machine that holds the projection key.
3. Run `node scripts/check-front-door.mjs --require-full`.

## Projection key

SHA-256 of the public key (SPKI DER) that signs the projection:

```
8d2bf624829322e075b4afca900f97c88b4b5ba5729a307ce2bf32661933ff7b
```

The gate pins this value (`PINNED_KEY_FINGERPRINT` in `assets/gate.js`), so a site that swaps in its own key and re-signs everything is still blocked. If the key is ever rotated, change the pin and this file in the same commit, and publish the new value somewhere this site does not control.

## Recognising a signer

A key is self-declared until someone vouches for it. To have this site show a signer by name, add it to `issuers.json`:

```json
{ "issuers": [ { "key_id": "<sha-256 of the raw public key>", "name": "Example Studio delivery key" } ] }
```

`node assets/cli.mjs keygen` prints a key file with its `key_id`.

## Run and check

```sh
python3 -m http.server 4173        # then open http://127.0.0.1:4173/next/
node scripts/check-front-door.mjs  # add --require-browser once Playwright is installed
```

The checks follow one rule: every assertion compares what the code produced with something that does not depend on that code (Node's own crypto, the manifest on disk, a deliberately broken input). They cover the proof library, the published schema, the gate under tampering, the command line, and the page in a real browser at phone and desktop size, with a forged signature, with reduced motion, and without WebGL.

## Where proofs point

Every proof carries `verification.reference`, the place a holder of the bare JSON can go to check it. It is set to this page (`VERIFY_REFERENCE` in `assets/proof.js`), because this page really verifies. `verify.verifrax.net` does not yet. When it does, point the constant there. Proofs already issued stay valid: the reference is a pointer, not part of the verdict.

## Making this the homepage

`/index.html` is projected from VERIFRAX-SURFACE, and CI rejects hand edits to it. To promote this page, change the projector upstream so the root surface links or redirects to `/next/`, then re-vendor it here.
