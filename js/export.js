// Layered Inkscape SVG export. Pure function over the cleaned final
// paths: { silhouette, feature, boundary, hidden, shade } each a list of
// paths ([[x, y], ...] in paper mm). Layers follow the *tool list order*
// (not a lexicographic sort of layer ids), one layer per tool actually
// used, plus a dashed hidden layer when enabled. Disabled tools are
// skipped. `opts` is { tools, penFor, showHidden }.
//
// A path may carry a `.tool` property (set by the shading modes — depth,
// part colours, hatch): that tool wins over the category assignment, so
// one category can span several layers.
import { BED_W, BED_H, STROKE_MM } from "./constants.js";
import { toolById } from "./tools.js";

export function buildSVG(finalPaths, opts) {
  var layers = {}; // toolId -> { tool, paths: [] }
  var order = [];
  function addPath(toolId, p) {
    var tool = toolById(opts.tools, toolId);
    if (!tool || !tool.enabled) return;
    if (!layers[tool.id]) { layers[tool.id] = { tool: tool, paths: [] }; order.push(tool.id); }
    layers[tool.id].paths.push(p);
  }
  ["boundary", "feature", "silhouette", "shade"].forEach(function (g) {
    if (!finalPaths[g] || !finalPaths[g].length) return;
    finalPaths[g].forEach(function (p) {
      addPath(p.tool || opts.penFor[g], p);
    });
  });
  // Layers in tool-list order (the old code sorted layer ids, which for
  // the default T0-T7 list is the same order).
  order.sort(function (a, b) {
    return opts.tools.findIndex(function (t) { return t.id === a; }) - opts.tools.findIndex(function (t) { return t.id === b; });
  });
  var out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="' + BED_W + 'mm" height="' + BED_H + 'mm" viewBox="0 0 ' + BED_W + ' ' + BED_H + '">');
  order.forEach(function (id) {
    var L = layers[id], tool = L.tool;
    out.push('  <g id="' + tool.id + '" inkscape:label="' + tool.id + ' ' + tool.name + '" inkscape:groupmode="layer" fill="none" stroke="' + tool.color + '" stroke-width="' + STROKE_MM + '" stroke-linecap="round" stroke-linejoin="round">');
    L.paths.forEach(function (p) {
      var d = "M " + p.map(function (pt) { return pt[0].toFixed(2) + " " + pt[1].toFixed(2); }).join(" L ");
      out.push('    <path d="' + d + '"/>');
    });
    out.push('  </g>');
  });
  var hiddenTool = toolById(opts.tools, opts.penFor.hidden);
  if (opts.showHidden && finalPaths.hidden && finalPaths.hidden.length && hiddenTool && hiddenTool.enabled) {
    out.push('  <g id="' + hiddenTool.id + '-hidden" inkscape:label="' + hiddenTool.id + ' ' + hiddenTool.name + ' hidden" inkscape:groupmode="layer" fill="none" stroke="' + hiddenTool.color + '" stroke-width="' + STROKE_MM + '" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="2 1.5">');
    finalPaths.hidden.forEach(function (p) {
      var d = "M " + p.map(function (pt) { return pt[0].toFixed(2) + " " + pt[1].toFixed(2); }).join(" L ");
      out.push('    <path d="' + d + '"/>');
    });
    out.push('  </g>');
  }
  out.push('</svg>');
  return out.join("\n");
}
