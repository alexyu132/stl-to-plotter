// Configurable tools (pens).
//
// A tool is { id, name, color, enabled }. The tool list replaces the old
// fixed 8-pen array: per-category assignment (silhouette / feature /
// boundary / hidden) stores a tool *id*, not an index, so adding and
// removing tools never shifts another category's assignment. Defaults
// are exactly the 8 BIC Cristal pens the tool shipped with, so existing
// behaviour is unchanged out of the box. The list + assignments persist
// in localStorage (see loadTools/saveTools); a bad stored value falls
// back to defaults.
//
// Pure functions only — no DOM here, so node:test can import this file.
export const TOOLS_STORAGE_KEY = "stl-to-plotter.tools.v1";

export const DEFAULT_TOOLS = [
  { id: "T0", name: "black", color: "#2c2d30", enabled: true },
  { id: "T1", name: "red", color: "#e42e2a", enabled: true },
  { id: "T2", name: "pink", color: "#c65a93", enabled: true },
  { id: "T3", name: "sky blue", color: "#08b1dc", enabled: true },
  { id: "T4", name: "lime", color: "#7bae44", enabled: true },
  { id: "T5", name: "turquoise", color: "#0497bd", enabled: true },
  { id: "T6", name: "blue", color: "#2d4e9e", enabled: true },
  { id: "T7", name: "violet", color: "#533c94", enabled: true },
];

export const CATEGORIES = ["silhouette", "feature", "boundary", "hidden"];

export function defaultTools() {
  return DEFAULT_TOOLS.map((t) => ({ ...t }));
}

export function defaultPenFor() {
  return { silhouette: "T0", feature: "T0", boundary: "T0", hidden: "T7" };
}

export function toolById(tools, id) {
  return tools.find((t) => t.id === id);
}

// Resolve a category's tool, falling back to the first tool when the
// assignment points at a tool that no longer exists.
export function toolFor(tools, penFor, category) {
  return toolById(tools, penFor[category]) || tools[0];
}

export function isValidColor(color) {
  return typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color);
}

function normalizeColor(color) {
  return isValidColor(color) ? color.toLowerCase() : null;
}

// Validate a stored { tools, penFor } value. Returns a fresh
// { tools, penFor } or null when the stored value is unusable.
export function normalizeTools(stored) {
  if (!stored || typeof stored !== "object" || !Array.isArray(stored.tools) || !stored.tools.length) return null;
  const seen = new Set();
  const tools = [];
  for (const raw of stored.tools) {
    if (!raw || typeof raw !== "object") return null;
    if (typeof raw.id !== "string" || !raw.id || seen.has(raw.id)) return null;
    if (typeof raw.name !== "string" || !raw.name.trim()) return null;
    const color = normalizeColor(raw.color);
    if (!color) return null;
    seen.add(raw.id);
    tools.push({ id: raw.id, name: raw.name.trim().slice(0, 40), color, enabled: raw.enabled !== false });
  }
  const penFor = {};
  for (const cat of CATEGORIES) {
    const id = stored.penFor && stored.penFor[cat];
    penFor[cat] = toolById(tools, id) ? id : tools[0].id;
  }
  return { tools, penFor };
}

// Load the persisted tool list from a localStorage-like object
// ({ getItem }). Returns null when nothing valid is stored.
export function loadTools(storage) {
  try {
    const raw = storage.getItem(TOOLS_STORAGE_KEY);
    if (!raw) return null;
    return normalizeTools(JSON.parse(raw));
  } catch (e) {
    return null;
  }
}

export function saveTools(storage, tools, penFor) {
  try {
    storage.setItem(TOOLS_STORAGE_KEY, JSON.stringify({ version: 1, tools, penFor }));
  } catch (e) {
    // Storage full / unavailable (private mode): tools still work for
    // this session, they just don't persist.
  }
}

export function clearStoredTools(storage) {
  try { storage.removeItem(TOOLS_STORAGE_KEY); } catch (e) { /* ignore */ }
}

// Next free "T<n>" id (smallest n whose id is unused).
export function nextToolId(tools) {
  const used = new Set(tools.map((t) => t.id));
  let n = 0;
  while (used.has("T" + n)) n++;
  return "T" + n;
}

const NEW_TOOL_COLORS = ["#ff7f00", "#00a651", "#ffd400", "#ff4d6d", "#00bfff", "#8a5a00"];

// Add a tool. Returns { tools, tool } with a fresh tools array.
export function addTool(tools) {
  const usedColors = new Set(tools.map((t) => t.color));
  const color = NEW_TOOL_COLORS.find((c) => !usedColors.has(c)) || "#ff7f00";
  const tool = { id: nextToolId(tools), name: "new pen", color, enabled: true };
  return { tools: [...tools, tool], tool };
}

// Remove a tool. Categories assigned to it are reassigned to the first
// remaining tool. The last tool cannot be removed.
// Returns { tools, penFor, removed }.
export function removeTool(tools, penFor, id) {
  if (tools.length <= 1) return { tools, penFor, removed: false };
  if (!toolById(tools, id)) return { tools, penFor, removed: false };
  const next = tools.filter((t) => t.id !== id);
  const fallback = next[0].id;
  const nextPenFor = {};
  for (const cat of CATEGORIES) nextPenFor[cat] = penFor[cat] === id ? fallback : penFor[cat];
  return { tools: next, penFor: nextPenFor, removed: true };
}

function updateTool(tools, id, patch) {
  return tools.map((t) => (t.id === id ? { ...t, ...patch } : t));
}

export function setToolColor(tools, id, color) {
  const c = normalizeColor(color);
  if (!c || !toolById(tools, id)) return tools;
  return updateTool(tools, id, { color: c });
}

export function setToolName(tools, id, name) {
  if (!toolById(tools, id) || typeof name !== "string" || !name.trim()) return tools;
  return updateTool(tools, id, { name: name.trim().slice(0, 40) });
}

export function setToolEnabled(tools, id, enabled) {
  if (!toolById(tools, id)) return tools;
  return updateTool(tools, id, { enabled: !!enabled });
}
