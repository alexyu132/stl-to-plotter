// SVG export (js/export.js).
import test from "node:test";
import assert from "node:assert/strict";
import { buildSVG } from "../js/export.js";
import { defaultTools, defaultPenFor, setToolColor, setToolEnabled } from "../js/tools.js";

const PATHS = {
  silhouette: [[[10, 10], [50, 10], [50, 50]]],
  feature: [[[10, 10], [10, 50]]],
  boundary: [],
  hidden: [[[20, 20], [40, 20]]],
};
const OPTS = { tools: defaultTools(), penFor: defaultPenFor(), showHidden: true };

test("export has the physical bed size and one layer per used tool", () => {
  const svg = buildSVG(PATHS, OPTS);
  assert.ok(svg.includes('width="118mm" height="140mm"'));
  assert.ok(svg.includes('viewBox="0 0 118 140"'));
  // All three visible categories default to T0 black: one layer.
  assert.equal((svg.match(/<g id="T0"/g) || []).length, 1);
  assert.ok(svg.includes('stroke="#2c2d30"'));
  assert.ok(svg.includes('<path d="M 10.00 10.00 L 50.00 10.00 L 50.00 50.00"/>'));
  // Hidden layer is dashed with the T7 violet pen.
  assert.ok(svg.includes('<g id="T7-hidden"'));
  assert.ok(svg.includes('stroke-dasharray="2 1.5"'));
});

test("per-category tools produce one layer each, in tool-list order", () => {
  const penFor = { silhouette: "T3", feature: "T1", boundary: "T0", hidden: "T7" };
  const svg = buildSVG(PATHS, { ...OPTS, penFor });
  const ids = [...svg.matchAll(/<g id="(T\d)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ["T1", "T3"]);
  assert.ok(svg.includes('stroke="#08b1dc"')); // T3 sky blue
  assert.ok(svg.includes('stroke="#e42e2a"')); // T1 red
});

test("a custom tool colour flows through to the SVG stroke", () => {
  const tools = setToolColor(defaultTools(), "T0", "#ff0000");
  const svg = buildSVG(PATHS, { ...OPTS, tools });
  assert.ok(svg.includes('stroke="#ff0000"'));
  assert.ok(!svg.includes("#2c2d30"));
});

test("a disabled tool's paths are skipped", () => {
  const tools = setToolEnabled(defaultTools(), "T0", false);
  const svg = buildSVG(PATHS, { ...OPTS, tools });
  assert.ok(!svg.includes('<g id="T0"'));
  assert.ok(svg.includes('<g id="T7-hidden"')); // hidden tool still enabled
});

test("hidden layer is omitted when showHidden is off or empty", () => {
  assert.ok(!buildSVG(PATHS, { ...OPTS, showHidden: false }).includes("-hidden"));
  assert.ok(!buildSVG({ ...PATHS, hidden: [] }, OPTS).includes("-hidden"));
});

test("export is deterministic", () => {
  assert.equal(buildSVG(PATHS, OPTS), buildSVG(PATHS, OPTS));
});

test("a path's own tool wins over its category assignment", () => {
  const paths = {
    silhouette: [[[10, 10], [50, 10]]],
    feature: [],
    boundary: [],
    hidden: [],
  };
  paths.silhouette[0].tool = "T3"; // category says T0, the path says sky blue
  const svg = buildSVG(paths, OPTS);
  assert.ok(svg.includes('<g id="T3"'), "sky layer exists");
  assert.ok(!svg.includes('<g id="T0"'), "no black layer");
  assert.ok(svg.includes('stroke="#08b1dc"'));
});

test("shade paths export under their own tools (no penFor.shade entry)", () => {
  const paths = {
    silhouette: [],
    feature: [],
    boundary: [],
    hidden: [],
    shade: [[[10, 10], [50, 10]], [[10, 20], [50, 20]]],
  };
  paths.shade[0].tool = "T3";
  paths.shade[1].tool = "T0";
  const svg = buildSVG(paths, OPTS);
  const ids = [...svg.matchAll(/<g id="(T\d)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ["T0", "T3"]);
});
