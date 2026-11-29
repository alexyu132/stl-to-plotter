// Camera math: basis vectors, orbit, view + projection transforms.
// Pure functions over a `cam` object
// { az, el, roll, dist, target:[x,y,z], ortho, fov } and a prepared model
// (geometry.js). No DOM, no globals — the same code runs on the main
// thread and in the stage-2 worker.
import { DEG, FIT_DIST_FACTOR } from "./constants.js";
import { vsub, vdot, vcross, vnorm, clamp } from "./vec.js";

// Reference distance at which a model is fitted to the bed: far enough
// that the whole model is in frame with headroom. The paper fit is
// evaluated at this distance (see paper.js), not at the camera's current
// distance — that is what makes perspective zoom change the size.
export function fitDistFor(model, fovDeg) {
  return model.radius / Math.tan(fovDeg * DEG / 2) * FIT_DIST_FACTOR;
}

// Basis vectors for a camera: r = right, u = up, b = target -> camera,
// f = view direction (camera -> target). Angles are degrees.
export function camBasis(cam) {
  var az = cam.az * DEG, el = cam.el * DEG, roll = cam.roll * DEG;
  var b = [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)]; // target -> camera
  var f = [-b[0], -b[1], -b[2]];
  var zref = Math.abs(f[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1];
  var r0 = vnorm(vcross(f, zref));
  var u0 = vcross(r0, f);
  var cr = Math.cos(roll), sr = Math.sin(roll);
  var r = [r0[0] * cr - u0[0] * sr, r0[1] * cr - u0[1] * sr, r0[2] * cr - u0[2] * sr];
  var u = [r0[0] * sr + u0[0] * cr, r0[1] * sr + u0[1] * cr, r0[2] * sr + u0[2] * cr];
  return { r: r, u: u, b: b, f: f };
}

// Write az/el/roll back into `cam` from a rotated basis (inverse of camBasis).
export function applyBasisAngles(cam, B) {
  var b = B.b;
  cam.az = Math.atan2(b[1], b[0]) / DEG;
  cam.el = Math.asin(clamp(b[2], -1, 1)) / DEG;
  var f = B.f;
  var zref = Math.abs(f[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1];
  var r0 = vnorm(vcross(f, zref));
  var u0 = vcross(r0, f);
  var cx = vcross(u0, B.u);
  cam.roll = Math.atan2(vdot(cx, f), vdot(u0, B.u)) / DEG;
}

function rotAround(v, axis, ang) {
  var c = Math.cos(ang), s = Math.sin(ang), d = vdot(axis, v);
  var cr = vcross(axis, v);
  return [v[0] * c + cr[0] * s + axis[0] * d * (1 - c), v[1] * c + cr[1] * s + axis[1] * d * (1 - c), v[2] * c + cr[2] * s + axis[2] * d * (1 - c)];
}

// Orbit the camera by a screen drag (dxPx right, dyPx down). Mutates cam.
export function orbitBy(cam, snap, dxPx, dyPx) {
  var B = camBasis(cam);
  var ang = Math.sqrt(dxPx * dxPx + dyPx * dyPx) * 0.005;
  if (ang < 1e-6) return;
  var axis = vnorm([B.u[0] * dxPx - B.r[0] * dyPx, B.u[1] * dxPx - B.r[1] * dyPx, B.u[2] * dxPx - B.r[2] * dyPx]);
  var B2 = { r: rotAround(B.r, axis, ang), u: rotAround(B.u, axis, ang), b: rotAround(B.b, axis, ang) };
  B2.f = [-B2.b[0], -B2.b[1], -B2.b[2]];
  applyBasisAngles(cam, B2);
  if (snap) { cam.az = Math.round(cam.az / 15) * 15; cam.el = clamp(Math.round(cam.el / 15) * 15, -90, 90); }
  cam.az = clamp(((cam.az + 180) % 360 + 360) % 360 - 180, -180, 180);
}

// Per-vertex view coords + projected coords for a model/camera pair.
// Returns { B, vx, vy, vz, px, py, dep, facing, focal, wx, wy, wz, sx, sy, sd }.
// (Moved from the original single-file build, parameterized on model/cam
// instead of reading globals; the worker copy also returned `sd`, the
// per-vertex camera distance, so this one does too.)
export function viewTransform(model, cam) {
  var B = camBasis(cam), n = model.count, tris = model.tris;
  var vx = new Float32Array(n * 3), vy = new Float32Array(n * 3), vz = new Float32Array(n * 3);
  var T = cam.target;
  var rX = B.r[0], rY = B.r[1], rZ = B.r[2], uX = B.u[0], uY = B.u[1], uZ = B.u[2], bX = B.b[0], bY = B.b[1], bZ = B.b[2];
  for (var i = 0; i < n * 3; i++) {
    var px = tris[i * 3] - T[0], py = tris[i * 3 + 1] - T[1], pz = tris[i * 3 + 2] - T[2];
    vx[i] = px * rX + py * rY + pz * rZ;
    vy[i] = px * uX + py * uY + pz * uZ;
    vz[i] = px * bX + py * bY + pz * bZ;
  }
  var focal = 1 / Math.tan(cam.fov * DEG / 2);
  var px2 = new Float32Array(n * 3), py2 = new Float32Array(n * 3), dep = new Float32Array(n * 3);
  var dist = cam.dist, minD = dist * 0.05, ortho = cam.ortho;
  for (i = 0; i < n * 3; i++) {
    var d = dist - vz[i];
    dep[i] = d;
    if (ortho) { px2[i] = vx[i]; py2[i] = vy[i]; }
    else { var dm = Math.max(d, minD); px2[i] = vx[i] * focal / dm; py2[i] = vy[i] * focal / dm; }
  }
  // Facing: per-face test against the real camera position (a single global
  // direction misclassifies faces near the limb when the camera is close).
  var fn = model.faceNormals, fc = model.faceCenters, facing = new Int8Array(n);
  var camPos = [T[0] + bX * dist, T[1] + bY * dist, T[2] + bZ * dist];
  for (i = 0; i < n; i++) {
    var nx = fn[i * 3], ny = fn[i * 3 + 1], nz = fn[i * 3 + 2], s;
    if (ortho) s = nx * bX + ny * bY + nz * bZ;
    else s = nx * (camPos[0] - fc[i * 3]) + ny * (camPos[1] - fc[i * 3 + 1]) + nz * (camPos[2] - fc[i * 3 + 2]);
    facing[i] = s > 0 ? 1 : (s < 0 ? -1 : 0);
  }
  // Per welded-vertex view + projected coords (edge endpoints / sampling base).
  var vp = model.vpos, vc = model.vcount;
  var wx = new Float32Array(vc), wy = new Float32Array(vc), wz = new Float32Array(vc);
  var sx = new Float32Array(vc), sy = new Float32Array(vc), sd = new Float32Array(vc);
  for (i = 0; i < vc; i++) {
    var qx = vp[i * 3] - T[0], qy = vp[i * 3 + 1] - T[1], qz = vp[i * 3 + 2] - T[2];
    var ex = qx * rX + qy * rY + qz * rZ, ey = qx * uX + qy * uY + qz * uZ, ez = qx * bX + qy * bY + qz * bZ;
    wx[i] = ex; wy[i] = ey; wz[i] = ez;
    var dd = dist - ez; sd[i] = dd;
    if (ortho) { sx[i] = ex; sy[i] = ey; }
    else { var dm2 = Math.max(dd, minD); sx[i] = ex * focal / dm2; sy[i] = ey * focal / dm2; }
  }
  return { B: B, vx: vx, vy: vy, vz: vz, px: px2, py: py2, dep: dep, facing: facing, focal: focal,
           wx: wx, wy: wy, wz: wz, sx: sx, sy: sy, sd: sd };
}

// Project one model-space point. Returns [x, y, depth] in projected units.
// `dist` defaults to cam.dist; pass a different distance to evaluate the
// projection as if the camera were there (the paper fit does this — see
// paper.js — so zooming never changes the fit).
export function projectPoint(p, cam, B, focal, dist) {
  var T = cam.target;
  var px = p[0] - T[0], py = p[1] - T[1], pz = p[2] - T[2];
  var xv = px * B.r[0] + py * B.r[1] + pz * B.r[2];
  var yv = px * B.u[0] + py * B.u[1] + pz * B.u[2];
  var zv = px * B.b[0] + py * B.b[1] + pz * B.b[2];
  var d = (dist === undefined ? cam.dist : dist) - zv;
  if (cam.ortho) return [xv, yv, d];
  var dd = Math.max(d, (dist === undefined ? cam.dist : dist) * 0.05);
  return [xv * focal / dd, yv * focal / dd, d];
}

// Axis-aligned bounds of the model's bbox corners in projected units,
// evaluated at `dist` (default: the camera's actual distance).
export function projectedBounds(model, cam, dist) {
  var B = camBasis(cam), focal = 1 / Math.tan(cam.fov * DEG / 2);
  var mn = [Infinity, Infinity], mx = [-Infinity, -Infinity];
  var bmn = model.bboxMin, bmx = model.bboxMax;
  for (var i = 0; i < 8; i++) {
    var p = [(i & 1) ? bmx[0] : bmn[0], (i & 2) ? bmx[1] : bmn[1], (i & 4) ? bmx[2] : bmn[2]];
    var pr = projectPoint(p, cam, B, focal, dist);
    if (pr[0] < mn[0]) mn[0] = pr[0]; if (pr[0] > mx[0]) mx[0] = pr[0];
    if (pr[1] < mn[1]) mn[1] = pr[1]; if (pr[1] > mx[1]) mx[1] = pr[1];
  }
  return { mn: mn, mx: mx };
}
