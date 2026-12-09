#!/usr/bin/env node
/*
 * Checks the root page: one world, with no frame.
 *
 *   node scripts/check-homepage.mjs --no-browser        the files, as they are in this checkout
 *   node scripts/check-homepage.mjs                     the same, then the page in a real browser when one is installed
 *   node scripts/check-homepage.mjs --require-browser   fail when the browser part cannot run
 *
 * What "one world" means here, and what each part checks:
 *   1. the old world is gone: its runtime, its gate and its stylesheet are not in the tree, and nothing published names them
 *   2. the root page brings no scene of its own: it imports the gate, the layout and the scene of /next and nothing else
 *   3. the root page routes and executes nothing: its actions are links, with exactly one primary
 *   4. in a browser the root page and /next report the same mode and the same census, from the same files
 *   5. the scene is the page's space: one canvas fixed to the window, covering it, with nothing framing or clipping it
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFile, readdir, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const flags = new Set(process.argv.slice(2).filter((a) => a.startsWith("--")));

let passed = 0;
const failures = [];
function ok(name, condition, detail = "") {
  if (condition) passed += 1;
  else failures.push(detail ? `${name} (${detail})` : name);
}
const section = (title) => process.stdout.write(`\n${title}\n`);
const text = (path) => readFile(join(root, path), "utf8");
const exists = (path) => stat(join(root, path)).then(() => true, () => false);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/* The gate checks the signature on the projection data with the proof library, so that file runs here too. */
const SHARED = ["next/assets/proof.js", "next/assets/gate.js", "next/assets/layout.js", "next/assets/scene.js", "next/vendor/three.module.min.js"];
const DATA = ["verifrax-observatory.json", "projection-receipt.json", "projection-ledger.json", "projection-attestation.json", "projection-public-key.json"];
const OLD = ["assets/observatory-webgl-runtime.js", "assets/observatory-render-gate.js", "assets/surface.css"];
const POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'";

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(path));
    else out.push(path.split(sep).join("/"));
  }
  return out;
}

async function checkFiles() {
  section("1. The old world is gone");
  for (const path of OLD) ok(`${path} is not in the tree`, !(await exists(path)));
  const published = ["index.html", "404.html", ...await walk("assets"), ...await walk("next")];
  const code = published.filter((p) => /\.(html|js|mjs|css)$/.test(p));
  const named = [];
  const engines = [];
  for (const path of code) {
    const body = await text(path);
    if (/observatory-webgl-runtime|observatory-render-gate|cdn\.jsdelivr\.net|unpkg\.com/.test(body)) named.push(path);
    if (/new\s+(THREE\.)?WebGLRenderer\s*\(/.test(body) && path !== "next/vendor/three.module.min.js") engines.push(path);
  }
  ok("nothing published names the old runtime, the old gate or a script host elsewhere", named.length === 0, named.join(" "));
  ok("exactly one published file creates a 3D renderer: the shared scene", same(engines, ["next/assets/scene.js"]), engines.join(" "));

  section("2. The root page brings no scene of its own");
  const cfg = JSON.parse(await text("surface.host.json"));
  const world = cfg.world || {};
  const home = await text(world.module || "assets/world/home.js");
  const imports = [...home.matchAll(/(?:from\s+|import\s*\()\s*"([^"]+)"/g)].map((m) => m[1]).sort();
  ok("its module imports the gate, the layout and the scene of /next, and nothing else",
    same(imports, ["../../next/assets/gate.js", "../../next/assets/layout.js", "../../next/assets/scene.js"]), imports.join(" "));
  ok("its module reads only through one fetch, from this host", (home.match(/\bfetch\(/g) || []).length === 1 && !/https?:\/\//.test(home.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, "")));
  for (const path of SHARED) ok(`the shared file exists: ${path}`, await exists(path));
  for (const name of DATA) ok(`the signed projection data exists: data/${name}`, await exists(`data/${name}`));

  section("3. The root page routes and executes nothing");
  const html = await text("index.html");
  const tags = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1].trim());
  const scripts = tags.filter((tag) => !/\btype="application\/json"/.test(tag));
  ok("it runs one script: its own module", same(scripts, [`type="module" src="${world.module}"`]), scripts.join(" | "));
  /* The one other script element is data that nothing runs: what the root states about its own standing. */
  const lock = /<script id="verifrax-chainlock-projection-metadata" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  let standing = null;
  try { standing = JSON.parse(lock[1]); } catch { /* reported below */ }
  ok("it still states its standing as a projection, as data and unchanged",
    tags.length === 2 && Boolean(standing) && standing.object_type === "RootProjectionCountOntology" && standing.truth_warning === "DERIVED_PROJECTION_NOT_TRUTH_SOURCE" &&
    createHash("sha256").update(lock[1]).digest("hex") === "75854b87de2e69a81e3e7a6a0072f255b78e3e259e106991cbfd9e8076c111fe", standing ? standing.object_type : "missing");
  ok("what it states about counts agrees with the signed projection data", Boolean(standing) && await (async () => {
    const manifest = JSON.parse(await text("data/verifrax-observatory.json"));
    return standing.sovereign_chamber_count === (manifest.chambers || []).length && standing.public_repository_count === (manifest.repositories || manifest.repos || []).length;
  })());
  const sheets = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);
  ok("it uses one stylesheet: its own", same(sheets, [world.stylesheet]), sheets.join(" "));
  const preloads = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((m) => m[1]);
  ok("it names the shared world files it will run", same(preloads, SHARED), preloads.join(" "));
  ok("its policy lets it run and read only what this host serves", html.includes(`content="${POLICY.replace(/'/g, "&#x27;")}"`));
  ok("it has no inline script, inline style or inline handler", !/<style\b|\sstyle=|\son[a-z]+=|javascript:/i.test(html));
  ok("it has no form and no input: nothing is entered here", !/<form\b|<input\b|<textarea\b/i.test(html));
  const order = ['class="kicker"', "<h1>", 'class="statement"', 'class="lead"', 'class="actions"', 'class="boundary"', 'id="map-title"'].map((m) => html.indexOf(m));
  ok("its order is identity, statement, role, action, boundary, adjacency", order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), order.join(" "));
  const buttons = [...html.matchAll(/<a class="btn (primary|ghost)" href="([^"]+)">([^<]+)<\/a>/g)].map((m) => ({ kind: m[1], href: m[2], label: m[3] }));
  ok("it has exactly one primary action", buttons.filter((b) => b.kind === "primary").length === 1, JSON.stringify(buttons));
  ok("its actions are the ones the host configuration states", same(buttons.map((b) => [b.label, b.href, b.kind === "primary"]), (world.actions || []).map((a) => [a.label, a.href, a.primary === true])));
  ok("one action leads into sealing on this site, the other to the surface whose one job is to verify",
    buttons.some((b) => b.href === "next/#seal") && buttons.some((b) => b.href === "https://verify.verifrax.net/"));
  const nav = [...html.matchAll(/<nav class="nav"[^>]*>([\s\S]*?)<\/nav>/g)].flatMap((m) => [...m[1].matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((a) => [a[2], a[1]]));
  ok("its navigation is the one the host configuration states", same(nav, (world.navigation || []).map((n) => [n.label, n.href])), JSON.stringify(nav));
  ok("the scene's canvas is the page's space: a direct child of the page, in no box", /<\/div>\n\n    <canvas class="world" id="stage"/.test(html) && !/class="[^"]*(stage-box|instrument-stage|frame)[^"]*"/.test(html));
  const missing = await text("404.html");
  ok("the page for an unpublished address runs nothing and draws nothing", !/<script\b|<canvas\b/.test(missing) && missing.includes(`href="/${world.stylesheet}"`));
  ok("the front door opens its seal and verify stations from an address", /\/\^#\(seal\|verify\)\$\/\.exec\(location\.hash\)/.test(await text("next/assets/door.js")));

  const pages = await text(".github/workflows/pages.yml");
  ok("the publication copies the page, its assets, the shared world and the signed data",
    ["cp index.html dist/index.html", "cp 404.html dist/404.html", "cp -R assets dist/assets", "cp -R data dist/data", "cp -R next dist/next"].every((line) => pages.includes(line)));
  ok("the publication no longer waits for the old world's files", !OLD.some((path) => pages.includes(path.replace(/^assets\//, "dist/assets/"))) && !/observatory-render-gate/.test(pages));
  return { world };
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".svg": "image/svg+xml" };
function serve() {
  const server = createServer(async (req, res) => {
    try {
      let path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^([/\\])+/, "");
      let file = join(root, path);
      if (relative(root, file).startsWith("..")) throw new Error("outside");
      if ((await stat(file)).isDirectory()) file = join(file, "index.html");
      const body = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
      res.end(body);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    }
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

async function loadBrowser() {
  const tries = [() => import("playwright"), () => Promise.resolve(createRequire(join(root, "package.json"))("playwright"))];
  for (const base of (process.env.NODE_PATH || "").split(":").filter(Boolean)) tries.push(() => Promise.resolve(createRequire(`${base}/`)("playwright")));
  for (const attempt of tries) {
    try {
      const mod = await attempt();
      const chromium = mod.chromium || (mod.default && mod.default.chromium);
      if (chromium) return chromium;
    } catch { /* try the next place */ }
  }
  return null;
}

async function checkBrowser(chromium) {
  section("4. and 5. The page itself, in a real browser");
  const { server, base } = await serve();
  const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const ready = (page) => page.waitForFunction(() => document.documentElement.dataset.ready === "true", null, { timeout: 60000 });
  const still = (page) => page.evaluate(async () => {
    const until = performance.now() + 10000;
    for (;;) {
      const y = scrollY;
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (scrollY === y || performance.now() > until) return scrollY === y;
    }
  }).catch(() => false);
  /* The canvas is fixed to the window and covers it; neither it nor anything it sits inside draws around it, clips it, moves it or filters it. */
  const frame = (page) => page.evaluate(() => {
    const canvas = document.getElementById("stage");
    const box = canvas.getBoundingClientRect();
    const marks = (el, own) => {
      const cs = getComputedStyle(el);
      const out = [];
      if (el !== document.body) {
        for (const side of ["Top", "Right", "Bottom", "Left"]) if (Number.parseFloat(cs[`border${side}Width`]) > 0) out.push(`border-${side.toLowerCase()}`);
        for (const corner of ["TopLeft", "TopRight", "BottomRight", "BottomLeft"]) if (Number.parseFloat(cs[`border${corner}Radius`]) > 0) out.push(`radius-${corner}`);
        if (cs.boxShadow !== "none") out.push("box-shadow");
      }
      if (!own && (cs.overflowX !== "visible" || cs.overflowY !== "visible")) out.push("overflow");
      for (const key of own ? ["clipPath", "maskImage"] : ["transform", "filter", "backdropFilter", "perspective", "clipPath", "maskImage"]) if (cs[key] && cs[key] !== "none") out.push(key);
      if (!own && cs.contain && cs.contain !== "none") out.push("contain");
      return out;
    };
    const around = [];
    for (let el = canvas.parentElement; el && el !== document.documentElement; el = el.parentElement) {
      const found = marks(el, false);
      if (found.length) around.push(`${el.id || el.className || el.tagName}: ${found.join(" ")}`);
    }
    return { position: getComputedStyle(canvas).position, box: [box.left, box.top, box.right, box.bottom].map(Math.round), window: [innerWidth, innerHeight], own: marks(canvas, true), around };
  });
  const frameless = (f) => f.position === "fixed" && f.box[0] === 0 && f.box[1] === 0 && Math.abs(f.box[2] - f.window[0]) <= 1 && Math.abs(f.box[3] - f.window[1]) <= 1 && f.own.length === 0 && f.around.length === 0;
  /* Twenty-five points across the part of the window the page leaves free. Each must be the world, one of its labels, or its badge. */
  const free = (page) => page.evaluate(() => {
    const wide = matchMedia("(min-width: 900px)").matches;
    const column = document.querySelector(".column").getBoundingClientRect();
    const gap = document.getElementById("window").getBoundingClientRect();
    const bar = document.querySelector(".bar").getBoundingClientRect();
    const area = wide ? { left: column.right + 20, top: Math.max(0, bar.bottom), right: innerWidth, bottom: innerHeight }
      : { left: 0, top: Math.max(0, gap.top), right: innerWidth, bottom: Math.min(innerHeight, gap.bottom) };
    const other = [];
    let world = 0;
    for (let i = 0; i < 5; i += 1) for (let j = 0; j < 5; j += 1) {
      const x = area.left + (area.right - area.left) * (0.1 + 0.2 * i);
      const y = area.top + (area.bottom - area.top) * (0.1 + 0.2 * j);
      const el = document.elementFromPoint(x, y);
      if (el && (el.id === "stage" || el.closest("#labels") || el.closest("#mode"))) world += 1;
      else other.push(`${Math.round(x)},${Math.round(y)}: ${el ? el.id || el.className || el.tagName : "nothing"}`);
    }
    return { wide, world, other, share: ((area.right - area.left) * (area.bottom - area.top)) / (innerWidth * innerHeight), gap: [gap.top, gap.bottom].map(Math.round), height: area.bottom - area.top };
  });
  const world = (page) => page.evaluate(() => ({ mode: window.verifrax.mode(), census: window.verifrax.census(), expected: window.verifrax.expected(), renderer: window.verifrax.renderer(), gate: window.verifrax.gate().map((c) => `${c.id}:${c.status}`) }));

  try {
    let door = null;
    for (const [label, width, height, mobile] of [["desktop 1440x900", 1440, 900, false], ["laptop 1366x650", 1366, 650, false], ["phone 390x844", 390, 844, true], ["small phone 360x640", 360, 640, true]]) {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: mobile ? 2 : 1, hasTouch: mobile, isMobile: mobile });
      const page = await context.newPage();
      const errors = [];
      const requests = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("request", (q) => requests.push({ url: q.url(), method: q.method() }));
      await page.addInitScript(() => { window.__policy = []; document.addEventListener("securitypolicyviolation", (e) => window.__policy.push(`${e.violatedDirective} ${e.blockedURI}`)); });
      await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
      const first = await page.evaluate(() => {
        const inside = (el) => { if (!el) return false; const b = el.getBoundingClientRect(); return b.width > 0 && b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth; };
        return {
          shown: [".mark", ".column h1", ".statement", ".btn.primary", ".btn.ghost"].every((sel) => inside(document.querySelector(sel))),
          primary: [...document.querySelectorAll(".btn.primary")].map((el) => el.getAttribute("href")),
          sideways: document.documentElement.scrollWidth > innerWidth
        };
      });
      ok(`${label}: the name, the statement and both actions are on the first screen`, first.shown);
      ok(`${label}: the one primary action leads into sealing`, same(first.primary, ["next/#seal"]), first.primary.join(" "));
      ok(`${label}: the page does not scroll sideways`, !first.sideways);
      await ready(page);
      await page.waitForTimeout(400);
      const here = await world(page);
      ok(`${label}: the scene is drawn in 3D`, here.renderer === "webgl", here.renderer);
      ok(`${label}: the scene holds what the signed data says, and nothing else`, same(here.census, here.expected) || Object.keys(here.expected || {}).every((k) => here.census[k] === here.expected[k]), JSON.stringify(here.census));
      const f = await frame(page);
      ok(`${label}: the 3D world is one canvas fixed to the window, it covers all of it, and nothing frames or clips it`, frameless(f), JSON.stringify(f));
      const open = await free(page);
      if (open.wide) {
        ok(`${label}: the page is a column, and at least a third of the window is left to the world`, open.share >= 1 / 3, `${Math.round(open.share * 100)}%`);
        ok(`${label}: everything in that free part of the window is the world`, open.world === 25, open.other.slice(0, 3).join("; "));
      } else {
        await page.evaluate(() => scrollTo(0, document.getElementById("window").getBoundingClientRect().top + scrollY - 40));
        await still(page);
        await page.waitForTimeout(300);
        const through = await free(page);
        ok(`${label}: the column opens and the world shows through`, through.world === 25 && through.height >= 140, `${through.world} of 25; ${through.other.slice(0, 3).join("; ")}`);
        ok(`${label}: the world stays fixed to the window while the page scrolls over it`, frameless(await frame(page)));
        await page.evaluate(() => scrollTo(0, 0));
        await still(page);
      }
      const own = requests.filter((q) => q.url.startsWith(`${base}/`)).map((q) => q.url.slice(base.length + 1));
      ok(`${label}: every request was a plain read from this host`, requests.length > 0 && requests.every((q) => q.url.startsWith(`${base}/`) && q.method === "GET"), requests.filter((q) => !q.url.startsWith(`${base}/`)).slice(0, 2).map((q) => q.url).join(" "));
      ok(`${label}: it ran the world files of /next and no other script`, same(own.filter((p) => /\.m?js$/.test(p)).sort(), ["assets/world/home.js", ...SHARED].sort()), own.filter((p) => /\.m?js$/.test(p)).join(" "));
      ok(`${label}: it read the signed projection data`, DATA.every((name) => own.includes(`data/${name}`)));
      ok(`${label}: nothing broke the page's policy and nothing failed`, same(await page.evaluate(() => window.__policy), []) && errors.length === 0, errors.slice(0, 2).join(" | "));

      if (!mobile && width === 1440) {
        /* one world: the front door, in the same browser, reports the same thing */
        const other = await context.newPage();
        await other.goto(`${base}/next/`, { waitUntil: "domcontentloaded" });
        await ready(other);
        door = await world(other);
        ok("the root page and /next report the same projection mode", here.mode === door.mode, `${here.mode} and ${door.mode}`);
        ok("the root page and /next pass and fail the same gate checks", same(here.gate, door.gate));
        ok("the root page and /next hold the same census", same(here.census, door.census), `${JSON.stringify(here.census)} and ${JSON.stringify(door.census)}`);
        await other.goto(`${base}/next/#seal`, { waitUntil: "domcontentloaded" });
        await ready(other);
        ok("the address the primary action leads to opens the seal station", await other.evaluate(() => document.getElementById("tab-seal").getAttribute("aria-selected") === "true" && Boolean(document.querySelector('label[for="file-seal"]').offsetParent)));
        await other.close();

        /* picking something in the world says what it is */
        const press = await page.evaluate(async () => {
          const until = performance.now() + 40000;
          let why = "no chamber label is shown";
          while (performance.now() < until) {
            const read = () => [...document.querySelectorAll(".l3d-chamber.on")].map((el) => { const b = el.getBoundingClientRect(); return { el, x: Math.round((b.left + b.right) / 2), y: Math.round((b.top + b.bottom) / 2) }; });
            const before = read();
            await new Promise((resolve) => setTimeout(resolve, 400));
            const after = read();
            if (!after.length) { why = "no chamber label is shown"; continue; }
            /* the world turns slowly at rest, so a label drifts: any label that is nearly still and has nothing over it will do */
            for (const b of after) {
              const a = before.find((entry) => entry.el === b.el);
              if (!a || Math.abs(a.x - b.x) > 6 || Math.abs(a.y - b.y) > 6) { why = "the labels are moving fast"; continue; }
              const hit = document.elementFromPoint(b.x, b.y);
              if (!hit || !(hit === b.el || b.el.contains(hit))) { why = `a label is covered by ${hit ? hit.id || hit.className || hit.tagName : "nothing"}`; continue; }
              return { reachable: true, x: b.x, y: b.y, name: b.el.textContent };
            }
          }
          return { reachable: false, why };
        });
        if (press.reachable) await page.mouse.click(press.x, press.y);
        await page.waitForTimeout(250);
        const inspected = await page.evaluate(() => ({ open: !document.getElementById("inspector").hidden, kind: document.getElementById("inspector-kind").textContent, name: document.getElementById("inspector-name").textContent }));
        ok("picking a chamber in the world says what it is", press.reachable && inspected.open && inspected.kind === "Chamber", JSON.stringify({ press, ...inspected }));
        await page.keyboard.press("Escape");
        await page.click("#mode");
        ok("the projection badge opens the projection check", await page.evaluate(() => document.getElementById("audit").open && document.getElementById("key-fingerprint").textContent.length === 64));
      }
      await context.close();
    }

    /* without WebGL the same layout is drawn flat, and every link still works */
    const plain = await chromium.launch({ args: ["--disable-3d-apis", "--disable-gpu"] });
    const page = await (await plain.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await ready(page);
    const flat = await page.evaluate(() => ({ renderer: window.verifrax.renderer(), hidden: document.getElementById("stage").hidden, plan: !document.getElementById("plan").hidden, position: getComputedStyle(document.getElementById("plan")).position, border: getComputedStyle(document.getElementById("plan")).borderTopWidth }));
    ok("without WebGL the same layout is drawn flat, fixed and with no frame", flat.renderer === "plan" && flat.hidden && flat.plan && flat.position === "fixed" && flat.border === "0px", JSON.stringify(flat));
    await plain.close();
  } finally {
    await browser.close();
    server.close();
  }
}

await checkFiles();
if (!flags.has("--no-browser")) {
  const chromium = await loadBrowser();
  if (chromium) {
    try {
      await checkBrowser(chromium);
    } catch (error) {
      ok("the browser run finishes", false, String(error && error.message ? error.message : error).split("\n")[0]);
    }
  } else if (flags.has("--require-browser")) ok("Playwright is installed for the browser checks", false, "npm install --no-save playwright && npx playwright install chromium");
  else process.stdout.write("\nNOTE  No browser is installed, so the page itself was not opened.\n");
}

process.stdout.write("\n");
for (const failure of failures) process.stdout.write(`FAIL  ${failure}\n`);
process.stdout.write(failures.length ? `${failures.length} failed, ${passed} passed\n` : `all ${passed} checks passed\n`);
process.exit(failures.length ? 1 : 0);
