// STL to Plotter browser smoke test.
// Serves a directory over local HTTP and drives the app with puppeteer
// (which lives outside the repo at ~/workspace/tools/pptr).
// Usage: node smoke.mjs --root <dir> --port <port> [--label <name>]
// Checks: no console/page errors on load, built-in sample loads,
// stage-2 stats, SVG download message, and the perspective/ortho zoom
// behaviour (doubling the camera distance must shrink the drawing).
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const puppeteer = require("/home/hatch/workspace/tools/pptr/node_modules/puppeteer");

const args = Object.fromEntries(
  process.argv.slice(2).map((a, i, arr) => (a.startsWith("--") ? [a.slice(2), arr[i + 1]] : [])).filter((e) => e.length),
);
const ROOT = args.root || process.cwd();
const PORT = Number(args.port || 8931);
const LABEL = args.label || ROOT;
const failures = [];
const notes = [];
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
  if (!ok) failures.push(name);
}

const server = spawn("python3", ["-m", "http.server", String(PORT), "--directory", ROOT], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs, what) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { if (await fn()) return true; } catch { /* retry */ }
    await sleep(200);
  }
  throw new Error(`timeout waiting for: ${what}`);
}

let browser;
try {
  // Wait for the server to answer.
  await waitFor(async () => {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/index.html`); return r.ok; } catch { return false; }
  }, 10000, "http server");
  browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
  page.on("pageerror", (e) => consoleErrors.push("pageerror: " + e.message));
  await page.goto(`http://127.0.0.1:${PORT}/index.html`, { waitUntil: "load", timeout: 30000 });

  const statsText = () => page.evaluate(() => document.getElementById("statsbar").textContent);
  const settled = () => page.evaluate(() => {
    const t = document.getElementById("statsbar").textContent;
    return t.includes("Paths") && document.getElementById("computeStatus").hidden;
  });
  const inkBBox = () => page.evaluate(() => {
    const c = document.getElementById("view");
    if (!c || c.style.display === "none") return null;
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    // Bucket ink pixels (50px bands) and keep only bands with >= 20 ink px:
    // a few stray dark pixels (paper-border corners) would otherwise stretch
    // the box to the whole canvas.
    const BW = 50, TH = 20;
    const cols = new Array(Math.ceil(c.width / BW)).fill(0);
    const rows = new Array(Math.ceil(c.height / BW)).fill(0);
    let n = 0;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      // Pen colours are all < 160 luminance; the paper border (#b9b3a0, ~178),
      // margin guide and desk are above it, so they don't count as ink.
      if (lum < 160) { n++; cols[Math.floor(x / BW)]++; rows[Math.floor(y / BW)]++; }
    }
    const keptX = cols.map((v, i) => (v >= TH ? i : -1)).filter((i) => i >= 0);
    const keptY = rows.map((v, i) => (v >= TH ? i : -1)).filter((i) => i >= 0);
    if (!keptX.length || !keptY.length) return { pixels: n };
    const x0 = keptX[0] * BW, x1 = (keptX[keptX.length - 1] + 1) * BW - 1;
    const y0 = keptY[0] * BW, y1 = (keptY[keptY.length - 1] + 1) * BW - 1;
    return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, pixels: n };
  });
  const setDist = async (mult) => {
    const d0 = await page.evaluate(() => Number(document.getElementById("distN").value));
    const d1 = Math.round(d0 * mult);
    await page.evaluate((v) => {
      const n = document.getElementById("distN");
      n.value = String(v);
      n.dispatchEvent(new Event("change", { bubbles: true }));
    }, d1);
    await waitFor(settled, 30000, `stage-2 settle at dist ${d1}`);
    return { d0, d1 };
  };

  // 1. Initial load: built-in sphere settles.
  await waitFor(settled, 30000, "initial stage-2");
  const sphereStats = await statsText();
  notes.push(`sphere stats: ${sphereStats.replace(/\s+/g, " ").trim()}`);
  check("initial load settles (sphere)", true);

  // 2. Cube sample.
  await page.click('button[data-sample="cube"]');
  await waitFor(settled, 30000, "cube stage-2");
  const cubeStats = await statsText();
  notes.push(`cube stats: ${cubeStats.replace(/\s+/g, " ").trim()}`);
  const cubeBBox0 = await inkBBox();
  notes.push(`cube ink bbox at fit dist: ${JSON.stringify(cubeBBox0)}`);
  check("cube sample loads + stage-2 stats", cubeStats.includes("Paths") && cubeBBox0 && cubeBBox0.pixels > 100);

  // 3. SVG download produces output.
  await page.click("#downloadBtn");
  await sleep(500);
  const dlMsg = await page.evaluate(() => document.getElementById("dlMsg").textContent);
  notes.push(`download msg: ${dlMsg}`);
  check("SVG download message", /Saved .* KB SVG/.test(dlMsg), dlMsg);

  // 4. Perspective zoom: double the distance -> drawing must shrink.
  const persp = await setDist(2);
  const cubeBBoxFar = await inkBBox();
  notes.push(`cube ink bbox at 2x dist (persp): ${JSON.stringify(cubeBBoxFar)} (from dist ${persp.d0} to ${persp.d1})`);
  const ratioP = cubeBBoxFar && cubeBBox0 ? cubeBBoxFar.w / cubeBBox0.w : NaN;
  notes.push(`perspective width ratio (2x dist): ${ratioP.toFixed(3)} (expect ~0.5)`);
  check("perspective zoom-out shrinks drawing", Number.isFinite(ratioP) && ratioP < 0.75 && ratioP > 0.25, `ratio=${ratioP.toFixed(3)}`);
  // Zoom back in to fit distance.
  await setDist(0.5);
  const cubeBBoxBack = await inkBBox();
  const ratioBack = cubeBBoxBack && cubeBBox0 ? cubeBBoxBack.w / cubeBBox0.w : NaN;
  notes.push(`perspective width ratio (back to fit dist): ${ratioBack.toFixed(3)} (expect ~1.0)`);
  check("perspective zoom-in restores size", Number.isFinite(ratioBack) && ratioBack > 0.85 && ratioBack < 1.15, `ratio=${ratioBack.toFixed(3)}`);

  // 5. Orthographic zoom must still shrink (regression guard).
  await page.click("#projOrtho");
  await waitFor(settled, 30000, "ortho stage-2");
  const orthoBBox0 = await inkBBox();
  const ortho = await setDist(2);
  const orthoBBoxFar = await inkBBox();
  const ratioO = orthoBBoxFar && orthoBBox0 ? orthoBBoxFar.w / orthoBBox0.w : NaN;
  notes.push(`ortho width ratio (2x dist): ${ratioO.toFixed(3)} (expect ~0.5)`);
  check("ortho zoom-out shrinks drawing", Number.isFinite(ratioO) && ratioO < 0.75 && ratioO > 0.25, `ratio=${ratioO.toFixed(3)}`);

  // 6. Configurable tools: add, recolour, remove, reset.
  const toolRows = () => page.evaluate(() => document.querySelectorAll("#penList .toolrow").length);
  const catOptions = () => page.evaluate(() => document.querySelectorAll("#penSilhouette option").length);
  check("tools start at the 8 BIC defaults", (await toolRows()) === 8 && (await catOptions()) === 8);
  await page.click("#addToolBtn");
  await sleep(300);
  check("add tool grows the list + category selects", (await toolRows()) === 9 && (await catOptions()) === 9);
  await page.evaluate(() => {
    const row = document.querySelectorAll("#penList .toolrow")[0];
    const pick = row.querySelector('input[type="color"]');
    pick.value = "#ff0000";
    pick.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await sleep(300);
  const storedColor = await page.evaluate(() => JSON.parse(localStorage.getItem("stl-to-plotter.tools.v1")).tools[0].color);
  check("recolour persists to localStorage", storedColor === "#ff0000", storedColor);
  await page.click("#downloadBtn");
  await sleep(500);
  const dlMsg2 = await page.evaluate(() => document.getElementById("dlMsg").textContent);
  check("download still works after recolour", /Saved .* KB SVG/.test(dlMsg2), dlMsg2);
  await page.evaluate(() => {
    const rows = document.querySelectorAll("#penList .toolrow");
    rows[rows.length - 1].querySelector(".toolremove").click();
  });
  await sleep(300);
  check("remove tool shrinks the list back", (await toolRows()) === 8 && (await catOptions()) === 8);
  await page.click("#resetToolsBtn");
  await sleep(300);
  const storedReset = await page.evaluate(() => JSON.parse(localStorage.getItem("stl-to-plotter.tools.v1")).tools[0].color);
  check("reset tools restores BIC black", storedReset === "#2c2d30", storedReset);

  // 7. Orientation is display-only: toggle to landscape, no recompute,
  // same stats, same bed label, drawing turned (bbox w/h swapped, pixels
  // match the portrait pixels rotated 90 degrees clockwise).
  const statsBefore = await statsText();
  const bedLabelBefore = await page.evaluate(() => document.getElementById("bedLabel").textContent);
  const portraitGrid = await page.evaluate(() => {
    const c = document.getElementById("view");
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const GW = 69, GH = 82, cell = 10, grid = [];
    for (let gy = 0; gy < GH; gy++) { grid.push([]); for (let gx = 0; gx < GW; gx++) {
      let ink = 0;
      for (let y = gy * cell; y < Math.min((gy + 1) * cell, c.height); y++) for (let x = gx * cell; x < Math.min((gx + 1) * cell, c.width); x++) {
        const i = (y * c.width + x) * 4;
        if (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 160) { ink = 1; break; }
      }
      grid[gy].push(ink);
    } }
    return grid;
  });
  await page.click("#orientLandscape");
  await sleep(500); // no stage-2 run should start: check immediately, then after a pause
  const statusAfterToggle = await page.evaluate(() => ({
    hidden: document.getElementById("computeStatus").hidden,
    stats: document.getElementById("statsbar").textContent,
    bed: document.getElementById("bedLabel").textContent,
  }));
  check("landscape toggle triggers no recompute", statusAfterToggle.hidden === true, JSON.stringify(statusAfterToggle));
  check("stats identical after toggle", statusAfterToggle.stats === statsBefore);
  check("bed label still shows the physical bed", statusAfterToggle.bed === "Bed 118 × 140 mm" && bedLabelBefore === "Bed 118 × 140 mm", statusAfterToggle.bed);
  const landBBox = await inkBBox();
  const landW = landBBox ? landBBox.w : NaN, landH = landBBox ? landBBox.h : NaN;
  notes.push(`landscape ink bbox: w=${landW} h=${landH} (camera is still ortho at 2x dist from the zoom check, so the cube is 400x400 here either way; the rotation check below is the real orientation proof)`);
  const landGrid = await page.evaluate(() => {
    const c = document.getElementById("view");
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const GW = 82, GH = 69, cell = 10, grid = [];
    for (let gy = 0; gy < GH; gy++) { grid.push([]); for (let gx = 0; gx < GW; gx++) {
      let ink = 0;
      for (let y = gy * cell; y < Math.min((gy + 1) * cell, c.height); y++) for (let x = gx * cell; x < Math.min((gx + 1) * cell, c.width); x++) {
        const i = (y * c.width + x) * 4;
        if (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < 160) { ink = 1; break; }
      }
      grid[gy].push(ink);
    } }
    return grid;
  });
  // Rotate the portrait grid 90 deg clockwise: new[y][x] = old[H-1-x][y].
  const H = portraitGrid.length, W = portraitGrid[0].length;
  let match = 0, total = 0;
  for (let y = 0; y < landGrid.length; y++) for (let x = 0; x < landGrid[0].length; x++) {
    const px = H - 1 - x, py = y;
    const expected = (px >= 0 && px < H && py >= 0 && py < W) ? portraitGrid[px][py] : 0;
    total++;
    if (landGrid[y][x] === expected) match++;
  }
  const agree = match / total;
  notes.push(`landscape pixels vs portrait-rotated-90cw agreement: ${agree.toFixed(3)}`);
  check("landscape drawing is the portrait drawing turned 90 deg", agree > 0.85, `agreement=${agree.toFixed(3)}`);
  await page.click("#orientPortrait");
  await sleep(500);
  check("toggle back to portrait keeps stats", (await statsText()) === statsBefore);

  // 8. No console/page errors throughout.
  check("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

  // 9. Shading modes: position draws in several tone pens, direction and
  // order draw in several wheel/gradient pens, hatch and part settle and
  // download without errors.
  const penColors = ["#2c2d30", "#e42e2a", "#c65a93", "#08b1dc", "#7bae44", "#0497bd", "#2d4e9e", "#533c94"];
  const pensOnCanvas = () => page.evaluate((pens) => {
    const c = document.getElementById("view");
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum >= 160) continue;
      for (let k = 0; k < pens.length; k++) {
        const pr = parseInt(pens[k].slice(1, 3), 16), pg = parseInt(pens[k].slice(3, 5), 16), pb = parseInt(pens[k].slice(5, 7), 16);
        const dd = (r - pr) * (r - pr) + (g - pg) * (g - pg) + (b - pb) * (b - pb);
        if (dd < 1600) { seen.add(pens[k]); break; }
      }
    }
    return [...seen];
  }, penColors);
  await page.select("#shadingSel", "position");
  await waitFor(settled, 30000, "position stage-2");
  const positionPens = await pensOnCanvas();
  notes.push(`position mode pens on canvas: ${positionPens.join(", ")}`);
  check("position shading draws in several tone pens", positionPens.length >= 2, positionPens.join(", "));
  await page.click("#downloadBtn");
  await sleep(500);
  check("download works in position mode", /Saved .* KB SVG/.test(await page.evaluate(() => document.getElementById("dlMsg").textContent)));
  await page.select("#shadingSel", "direction");
  await waitFor(settled, 30000, "direction stage-2");
  const directionPens = await pensOnCanvas();
  notes.push(`direction mode pens on canvas: ${directionPens.join(", ")}`);
  check("direction shading draws in several wheel pens", directionPens.length >= 2, directionPens.join(", "));
  await page.select("#shadingSel", "order");
  await waitFor(settled, 30000, "order stage-2");
  const orderPens = await pensOnCanvas();
  notes.push(`order mode pens on canvas: ${orderPens.join(", ")}`);
  check("order shading draws in several gradient pens", orderPens.length >= 2, orderPens.join(", "));
  await page.select("#shadingSel", "hatch");
  await waitFor(settled, 30000, "hatch stage-2");
  const hatchStats = await statsText();
  notes.push(`hatch stats: ${hatchStats.replace(/\s+/g, " ").trim()}`);
  check("hatch shading settles", hatchStats.includes("Paths"));
  await page.select("#shadingSel", "part");
  await waitFor(settled, 30000, "part stage-2");
  const partStats = await statsText();
  check("part shading settles (single-part model falls back to category pens)", partStats.includes("Paths"));
  check("no console errors after shading modes", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} catch (e) {
  console.log("FATAL", e.message);
  failures.push("fatal: " + e.message);
} finally {
  if (browser) await browser.close();
  server.kill();
}
console.log(`\n--- ${LABEL} ---`);
for (const n of notes) console.log("  " + n);
console.log(failures.length ? `RESULT: ${failures.length} FAILURE(S)` : "RESULT: ALL PASS");
process.exit(failures.length ? 1 : 0);
