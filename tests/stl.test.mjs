// STL parsing + sample models (js/stl.js).
import test from "node:test";
import assert from "node:assert/strict";
import { parseSTL, sampleModel } from "../js/stl.js";

function asciiSTL(triangles) {
  const lines = ["solid test"];
  for (const t of triangles) {
    lines.push(" facet normal 0 0 1", "  outer loop");
    for (const v of t) lines.push(`   vertex ${v[0]} ${v[1]} ${v[2]}`);
    lines.push("  endloop", " endfacet");
  }
  lines.push("endsolid test");
  return new TextEncoder().encode(lines.join("\n")).buffer;
}

function binarySTL(triangles) {
  const buf = new ArrayBuffer(84 + triangles.length * 50);
  const dv = new DataView(buf);
  dv.setUint32(80, triangles.length, true);
  triangles.forEach((t, i) => {
    const o = 84 + i * 50 + 12;
    t.flat().forEach((v, k) => dv.setFloat32(o + k * 4, v, true));
  });
  return buf;
}

const TRI = [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]];

test("ASCII STL parses one triangle", () => {
  const out = parseSTL(asciiSTL(TRI));
  assert.deepEqual([...out], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
});

test("binary STL parses one triangle (exact-length header check)", () => {
  const out = parseSTL(binarySTL(TRI));
  assert.deepEqual([...out], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
});

test("binary STL with a truncated/wrong length falls through to ASCII and throws", () => {
  // 84 + 50 bytes claims 1 triangle but the buffer is short: not a valid
  // binary STL, and the bytes are not ASCII facets either.
  const buf = new ArrayBuffer(100);
  new DataView(buf).setUint32(80, 1, true);
  assert.throws(() => parseSTL(buf), /Not an STL file/);
});

test("text without facets throws", () => {
  assert.throws(() => parseSTL(new TextEncoder().encode("hello world").buffer), /Not an STL file/);
});

test("ASCII STL with facets but no triangles throws", () => {
  const text = "solid t\n facet normal 0 0 1\n  outer loop\n  endloop\n endfacet\nendsolid t\n";
  assert.throws(() => parseSTL(new TextEncoder().encode(text).buffer), /no triangles/);
});

test("ASCII vertex parsing accepts exponents and negative numbers", () => {
  const out = parseSTL(asciiSTL([[[-1.5e1, 2.5E-2, +3], [0, 0, 0], [0, 0, 0]]]));
  assert.equal(out[0], -15);
  assert.ok(Math.abs(out[1] - 0.025) < 1e-9);
  assert.equal(out[2], 3);
});

test("sample models produce triangles", () => {
  // counts are the built-in builders' own geometry; the test locks them
  // so a bad edit to a builder shows up here, not in the browser.
  assert.equal(sampleModel("cube").tris.length / 9, 12);
  assert.equal(sampleModel("icosa").tris.length / 9, 20);
  assert.equal(sampleModel("sphere").tris.length / 9, 252);
  assert.equal(sampleModel("torus").tris.length / 9, 360);
  assert.ok(sampleModel("frame").tris.length / 9 > 100);
});
