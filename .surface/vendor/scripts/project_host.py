#!/usr/bin/env python3
"""Projects the VERIFRAX root surface: index.html and 404.html.

One world. The root page is a column of words and links floating in the 3D scene that
www.verifrax.net/next and verify.verifrax.net also draw. The scene, its layout and its
gate are the modules under next/, and the data is the signed projection under data/.
This page loads those same files and brings no scene of its own.

The page routes. It executes nothing: its actions are links to the surfaces that act.
"""
import hashlib
import json
import re
import sys
from html import escape
from pathlib import Path

CLASS_RULES = {
    "root": [
        "One root. Many isolated surfaces.",
        "Every host owns one function.",
        "No host may absorb another host’s consequences.",
        "Navigation belongs here; execution does not.",
    ],
    "boundary": [
        "This host is a bounded surface.",
        "It may expose its assigned role only.",
        "It may not claim adjacent authority.",
    ],
}

READING_ORDER = [
    ("Docs", "https://docs.verifrax.net/"),
    ("Proof", "https://proof.verifrax.net/"),
    ("Verify", "https://verify.verifrax.net/"),
    ("Authority", "https://auctoriseal.verifrax.net/"),
    ("Runtime", "https://corpiform.verifrax.net/"),
    ("Enforcement", "https://cicullis.verifrax.net/"),
    ("Archive", "https://sigillarium.verifrax.net/"),
    ("Apply", "https://apply.verifrax.net/"),
    ("Status", "https://status.verifrax.net/"),
]

ROLE = "Canonical public entry for the VERIFRAX system."
BOUNDARY = (
    "This surface is the public root only. It presents entry and routing only. It does not issue authority, "
    "execute governed actions, verify published material, publish proof, serve archive/reference, or accept intake."
)

# The page may run and style only what this host serves, and may read only from this host.
POLICY = (
    "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; "
    "img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'"
)

# The one world. These are the files www.verifrax.net/next runs; the root page runs the same ones.
# The proof library is here because the gate uses it to check the signature on the projection data.
SHARED = [
    "next/assets/proof.js",
    "next/assets/gate.js",
    "next/assets/layout.js",
    "next/assets/scene.js",
    "next/vendor/three.module.min.js",
]


# What the root page states about its own standing: it is a projection, subordinate to the admitted chain.
# Carried over unchanged from the page this one replaces. It is data, not a script: nothing runs it.
CHAINLOCK = r'''      <!-- VERIFRAX_CHAINLOCK_PROJECTION_METADATA_BEGIN -->
      <script id="verifrax-chainlock-projection-metadata" type="application/json">
{
  "object_type": "RootProjectionCountOntology",
  "truth_warning": "DERIVED_PROJECTION_NOT_TRUTH_SOURCE",
  "chain_lock_ref": "https://github.com/Verifrax/ORBISTIUM/blob/main/chains/current/minimum-object-chain-lock-0001.json",
  "admissions_ref": "https://github.com/Verifrax/.github/blob/main/governance/ADMISSIONS.json",
  "projection_lock_ref": "https://github.com/Verifrax/CONSONORIUM/blob/main/projections/current/projection-lock-0001.json",
  "governed_repository_count": 35,
  "public_repository_count": 36,
  "sovereign_chamber_count": 9,
  "host_count": 12,
  "npm_package_count": 18,
  "core_package_order_count": 16,
  "pypi_package_boundary_count": 1,
  "private_internal_package_count": 1,
  "public_sentence": "VERIFRAX has published a first active bounded constitutional object chain for artifact-0005. Public deference is limited to that admitted chain and its replay bundle. Public hosts, READMEs, packages, SDKs, and observatory projections are subordinate surfaces and may not expand the chain by implication.",
  "root_short_sentence": "First active object chain live. Replay-bounded. Projection-subordinate."
}
      </script>
      <section id="chainlock-projection-subordination" hidden aria-hidden="true">
        <h2>Chainlock projection subordination</h2>
        <p>35 governed repositories. 36 public repositories. First active object chain live. Replay-bounded. Projection-subordinate.</p>
      </section>
      <!-- VERIFRAX_CHAINLOCK_PROJECTION_METADATA_END -->
'''


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:16]


def fail(message: str):
    raise SystemExit(f"surface.host.json: {message}")


def local_path(value, repo_root: Path, what: str) -> str:
    """A file of this repository, named by a plain relative path."""
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]*", value) or ".." in value:
        fail(f"{what} must be a plain relative path")
    if not (repo_root / value).is_file():
        fail(f"{what} names a file that does not exist: {value}")
    return value


def link(value, what: str) -> str:
    """Where a link may lead: another https host, or a place on this one."""
    if not isinstance(value, str) or not re.fullmatch(r"(https://[A-Za-z0-9.-]+(/[A-Za-z0-9._~/#-]*)?|[A-Za-z0-9._~/#-]+)", value):
        fail(f"{what} must be an https address or a relative address")
    return value


def labelled_links(items, what: str):
    if not isinstance(items, list) or not items:
        fail(f"{what} must be a list of links")
    out = []
    for index, item in enumerate(items):
        if not isinstance(item, dict) or not isinstance(item.get("label"), str) or not item["label"].strip():
            fail(f"{what}[{index}] needs a label")
        out.append({"label": item["label"].strip(), "href": link(item.get("href"), f"{what}[{index}].href"), "primary": item.get("primary") is True})
    return out


def world_parts(cfg, repo_root: Path):
    world = cfg.get("world")
    if not isinstance(world, dict):
        fail("world is required: the root surface is drawn in the one shared world")
    statement = world.get("statement")
    if not isinstance(statement, str) or not statement.strip():
        fail("world.statement is required")
    actions = labelled_links(world.get("actions"), "world.actions")
    if sum(1 for a in actions if a["primary"]) != 1:
        fail("world.actions needs exactly one primary action")
    for path in SHARED:
        if not (repo_root / path).is_file():
            fail(f"the shared world file is missing: {path}")
    return {
        "statement": statement.strip(),
        "actions": actions,
        "navigation": labelled_links(world.get("navigation"), "world.navigation"),
        "stylesheet": local_path(world.get("stylesheet"), repo_root, "world.stylesheet"),
        "module": local_path(world.get("module"), repo_root, "world.module"),
    }


def absolute(value: str) -> str:
    return value if value.startswith("https://") else f"https://{value}"


def render(cfg, surface_sha, world):
    host = cfg["host"]
    host_class = cfg["hostClass"]
    role = cfg["role"]
    deploy_note = "Static public host." if cfg.get("deployMode", "static-root") == "static-root" else "Preview-only surface projection. Live host stays outside GitHub Pages."

    navigation = "\n".join(f'        <a href="{escape(n["href"])}">{escape(n["label"])}</a>' for n in world["navigation"])
    actions = "\n".join(
        f'        <a class="btn {"primary" if a["primary"] else "ghost"}" href="{escape(a["href"])}">{escape(a["label"])}</a>'
        for a in world["actions"]
    )
    adjacent = "\n".join(
        f'          <dt>{escape(str(k))}</dt><dd><a href="{escape(absolute(str(v)))}/">{escape(absolute(str(v)).removeprefix("https://"))}</a></dd>'
        for k, v in cfg.get("adjacentHosts", {}).items()
    )
    rules = "\n".join(f"          <li>{escape(item)}</li>" for item in CLASS_RULES.get(host_class, CLASS_RULES["boundary"]))
    reading = "\n".join(f'          <a class="pill" href="{escape(url)}">{escape(label)}</a>' for label, url in READING_ORDER)
    preload = "\n".join(f'  <link rel="modulepreload" href="{escape(path)}">' for path in SHARED)

    return f"""<!doctype html>
<html lang="en" data-mode="pending">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="{escape(POLICY)}">
  <title>VERIFRAX</title>
  <meta name="description" content="{escape(world["statement"])} {escape(ROLE)} Root surface only.">
  <link rel="canonical" href="{escape(host)}/">
  <link rel="stylesheet" href="{escape(world["stylesheet"])}">
{preload}
  <script type="module" src="{escape(world["module"])}"></script>
</head>
<body>
  <main class="home" id="home">
    <header class="bar">
      <a class="mark" href="./">VERIFRAX</a>
      <nav class="nav" aria-label="Sections">
{navigation}
      </nav>
    </header>

    <div class="column">
      <p class="kicker">VERIFRAX / {escape(role)}</p>
      <h1>VERIFRAX</h1>
      <p class="statement">{escape(world["statement"])}</p>
      <p class="lead">{escape(ROLE)}</p>
      <p class="actions">
{actions}
      </p>
      <p class="fine" id="census-line" aria-live="polite"></p>
      <p class="boundary">{escape(BOUNDARY)}</p>

      <div class="window" id="window" aria-hidden="true"></div>

      <section class="card" aria-labelledby="map-title">
        <h2 id="map-title">System map</h2>
        <dl class="kv">
{adjacent}
        </dl>
      </section>

      <section class="card" aria-labelledby="contract-title">
        <h2 id="contract-title">Root contract</h2>
        <ul class="rules">
{rules}
        </ul>
      </section>

      <details class="card audit" id="audit">
        <summary>Projection check</summary>
        <p id="gate-summary"></p>
        <ul class="checks" id="gate-checks"></ul>
        <p class="fine">Pinned projection key: <span class="mono" id="key-fingerprint"></span></p>
        <p class="fine" id="snapshot-line"></p>
      </details>

      <section class="card" aria-labelledby="authority-title">
        <h2 id="authority-title">Host authority</h2>
        <p>Host <code>{escape(host)}</code></p>
        <p>Repository <a href="https://github.com/Verifrax/VERIFRAX-WWW">VERIFRAX-WWW</a></p>
        <p>Host class <code>{escape(host_class)}</code></p>
        <p>Projection source <code>VERIFRAX-SURFACE@{surface_sha}</code></p>
        <p>{deploy_note}</p>
      </section>

      <section class="card" aria-labelledby="reading-title">
        <h2 id="reading-title">Reading order</h2>
        <div class="links">
{reading}
        </div>
      </section>

      <p class="fine">The picture is a derived projection drawn from signed data. It is not a truth source.</p>
      <noscript><p class="fine">The 3D world needs JavaScript. Every link on this page works without it.</p></noscript>
    </div>

    <canvas class="world" id="stage" tabindex="0" aria-label="The VERIFRAX system in three dimensions. It fills the window behind the page. Drag to turn. Hold Ctrl or Command and scroll to zoom. Pick anything to read what it is."></canvas>
    <div class="plan" id="plan" hidden></div>
    <div class="labels" id="labels"></div>
    <button class="mode" id="mode" type="button" data-mode="pending" aria-controls="audit"><span class="mode-dot" aria-hidden="true"></span><span id="mode-text">CHECKING</span></button>
    <div class="inspector" id="inspector" role="status" hidden>
      <button class="x" id="inspector-close" type="button" aria-label="Close">×</button>
      <p class="tag" id="inspector-kind"></p>
      <h3 id="inspector-name"></h3>
      <p id="inspector-text"></p>
      <div class="inspector-actions" id="inspector-actions"></div>
    </div>
{CHAINLOCK.rstrip()}
  </main>
</body>
</html>
"""


def render_missing(cfg, surface_sha, world):
    """The page for an address that is not published. It has no script and draws nothing."""
    host = cfg["host"]
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'">
  <meta name="robots" content="noindex">
  <title>VERIFRAX: not found</title>
  <link rel="stylesheet" href="/{escape(world["stylesheet"])}">
</head>
<body>
  <main class="home plain" id="home">
    <header class="bar">
      <a class="mark" href="/">VERIFRAX</a>
    </header>
    <div class="column">
      <p class="kicker">VERIFRAX / {escape(cfg["role"])}</p>
      <h1>Not found</h1>
      <p class="statement">Nothing is published at this address.</p>
      <p class="actions">
        <a class="btn primary" href="/">Go to the front page</a>
      </p>
      <p class="fine">Host <code>{escape(host)}</code>. Projection source <code>VERIFRAX-SURFACE@{surface_sha}</code>.</p>
    </div>
  </main>
</body>
</html>
"""


def main():
    repo_root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".")
    cfg = read_json(repo_root / "surface.host.json")
    surface_sha = sha(repo_root / ".surface" / "vendor" / "scripts" / "project_host.py")
    world = world_parts(cfg, repo_root)

    out_dir = repo_root if cfg.get("deployMode") == "static-root" else repo_root / "public"
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "index.html").write_text(render(cfg, surface_sha, world), encoding="utf-8")
    (out_dir / "404.html").write_text(render_missing(cfg, surface_sha, world), encoding="utf-8")
    print(f"ok: {cfg['role']}")


if __name__ == "__main__":
    main()
