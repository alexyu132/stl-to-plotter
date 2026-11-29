// Configurable tools (js/tools.js).
import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_TOOLS, defaultTools, defaultPenFor, loadTools, saveTools,
  addTool, removeTool, setToolColor, setToolName, setToolEnabled,
  nextToolId, toolFor, normalizeTools,
} from "../js/tools.js";

function fakeStorage(initial = {}) {
  const store = { ...initial };
  return {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = v; },
    removeItem: (k) => { delete store[k]; },
    _store: store,
  };
}

test("defaults are the 8 BIC pens with the shipped colours", () => {
  assert.equal(DEFAULT_TOOLS.length, 8);
  assert.deepEqual(DEFAULT_TOOLS.map((t) => t.id), ["T0", "T1", "T2", "T3", "T4", "T5", "T6", "T7"]);
  assert.equal(DEFAULT_TOOLS[0].color, "#2c2d30");
  assert.equal(DEFAULT_TOOLS[3].color, "#08b1dc");
  assert.deepEqual(defaultPenFor(), { silhouette: "T0", feature: "T0", boundary: "T0", hidden: "T7" });
  // defaultTools() returns fresh copies: mutating one must not affect the next.
  const a = defaultTools(); a[0].color = "#000000";
  assert.equal(defaultTools()[0].color, "#2c2d30");
});

test("addTool appends T8, then T9, with distinct colours", () => {
  const { tools, tool } = addTool(defaultTools());
  assert.equal(tools.length, 9);
  assert.equal(tool.id, "T8");
  assert.equal(tool.enabled, true);
  const second = addTool(tools);
  assert.equal(second.tool.id, "T9");
  assert.notEqual(second.tool.color, tool.color);
});

test("nextToolId reuses the smallest free number", () => {
  assert.equal(nextToolId(defaultTools()), "T8");
  assert.equal(nextToolId(defaultTools().slice(0, 3)), "T3");
});

test("removeTool reassigns categories pointing at the removed tool", () => {
  const penFor = { silhouette: "T0", feature: "T3", boundary: "T0", hidden: "T7" };
  const r = removeTool(defaultTools(), penFor, "T0");
  assert.equal(r.removed, true);
  assert.equal(r.tools.length, 7);
  assert.equal(r.penFor.silhouette, "T1"); // first remaining tool
  assert.equal(r.penFor.boundary, "T1");
  assert.equal(r.penFor.feature, "T3"); // untouched
  assert.equal(r.penFor.hidden, "T7");
});

test("removeTool refuses to remove the last tool or an unknown id", () => {
  const one = [defaultTools()[0]];
  assert.equal(removeTool(one, defaultPenFor(), "T0").removed, false);
  assert.equal(removeTool(defaultTools(), defaultPenFor(), "T99").removed, false);
});

test("setToolColor accepts #rrggbb (normalised to lowercase) and rejects the rest", () => {
  const tools = setToolColor(defaultTools(), "T1", "#FF0000");
  assert.equal(tools[1].color, "#ff0000");
  // Rejected values return the input array unchanged (same reference).
  const input = defaultTools();
  assert.equal(setToolColor(input, "T1", "red"), input);
  assert.equal(setToolColor(input, "T1", "#fff"), input);
  assert.equal(setToolColor(input, "T1", "#gggggg"), input);
  assert.equal(setToolColor(input, "T99", "#ff0000"), input);
});

test("setToolName trims and rejects blank names", () => {
  assert.equal(setToolName(defaultTools(), "T1", "  gel red  ")[1].name, "gel red");
  const input = defaultTools();
  assert.equal(setToolName(input, "T1", "   "), input);
});

test("setToolEnabled toggles, toolFor falls back to the first tool", () => {
  const tools = setToolEnabled(defaultTools(), "T0", false);
  assert.equal(tools[0].enabled, false);
  assert.equal(toolFor(tools, { silhouette: "T99" }, "silhouette").id, "T0");
});

test("save/load round-trips through storage", () => {
  const storage = fakeStorage();
  const tools = addTool(defaultTools()).tools;
  saveTools(storage, tools, { silhouette: "T8", feature: "T0", boundary: "T0", hidden: "T7" });
  const loaded = loadTools(storage);
  assert.equal(loaded.tools.length, 9);
  assert.equal(loaded.tools[8].id, "T8");
  assert.equal(loaded.penFor.silhouette, "T8");
});

test("loadTools returns null for missing, corrupt, or invalid stored values", () => {
  assert.equal(loadTools(fakeStorage()), null);
  assert.equal(loadTools(fakeStorage({ "stl-to-plotter.tools.v1": "not json{" })), null);
  assert.equal(loadTools(fakeStorage({ "stl-to-plotter.tools.v1": JSON.stringify({ tools: [] }) })), null);
  assert.equal(loadTools(fakeStorage({ "stl-to-plotter.tools.v1": JSON.stringify({ tools: [{ id: "T0", name: "x", color: "red" }] }) })), null);
  assert.equal(loadTools(fakeStorage({ "stl-to-plotter.tools.v1": JSON.stringify({ tools: [{ id: "T0", name: "x", color: "#000000" }, { id: "T0", name: "y", color: "#000000" }] }) })), null);
});

test("normalizeTools repairs a penFor pointing at a missing tool", () => {
  const n = normalizeTools({ tools: defaultTools(), penFor: { silhouette: "T99", feature: "T1", boundary: "T1", hidden: "T1" } });
  assert.equal(n.penFor.silhouette, "T0");
  assert.equal(n.penFor.feature, "T1");
});
