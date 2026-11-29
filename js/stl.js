// STL parsing + built-in sample models. Pure functions (no DOM).
import { vnorm } from "./vec.js";

/* ========================= sample model builders ====================== */
export function triList(){ return { p: [], push: function(a,b,c){ this.p.push(a[0],a[1],a[2], b[0],b[1],b[2], c[0],c[1],c[2]); } }; }
function addBox(L, cx, cy, cz, sx, sy, sz){
  var x0=cx-sx/2, x1=cx+sx/2, y0=cy-sy/2, y1=cy+sy/2, z0=cz-sz/2, z1=cz+sz/2;
  var v = [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]];
  var quads = [[0,3,2,1],[4,5,6,7],[0,1,5,4],[3,7,6,2],[0,4,7,3],[1,2,6,5]];
  for (var i=0;i<quads.length;i++){ var q=quads[i]; L.push(v[q[0]],v[q[1]],v[q[2]]); L.push(v[q[0]],v[q[2]],v[q[3]]); }
}
function addTube(L, cx, cy, z0, z1, r, seg){  // open tube: reads as a hole / bore rim pair
  for (var i=0;i<seg;i++){
    var a0=i/seg*Math.PI*2, a1=(i+1)/seg*Math.PI*2;
    var p00=[cx+r*Math.cos(a0), cy+r*Math.sin(a0), z0], p10=[cx+r*Math.cos(a1), cy+r*Math.sin(a1), z0];
    var p01=[cx+r*Math.cos(a0), cy+r*Math.sin(a0), z1], p11=[cx+r*Math.cos(a1), cy+r*Math.sin(a1), z1];
    L.push(p00,p10,p11); L.push(p00,p11,p01);
  }
}
export function sampleModel(kind){
  var L = triList(), i, j;
  if (kind === "cube"){ addBox(L, 0,0,0, 44,44,44); }
  else if (kind === "icosa"){
    var t=(1+Math.sqrt(5))/2, vs=[];
    [[-1,t,0],[1,t,0],[-1,-t,0],[1,-t,0],[0,-1,t],[0,1,t],[0,-1,-t],[0,1,-t],[t,0,-1],[t,0,1],[-t,0,-1],[-t,0,1]].forEach(function(v){ vs.push(vnorm(v).map(function(x){return x*26;})); });
    [[0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],[1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],[3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],[4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1]].forEach(function(f){ L.push(vs[f[0]],vs[f[1]],vs[f[2]]); });
  }
  else if (kind === "sphere"){
    var R=26, la=10, lo=14;
    function sp(th, ph){ return [R*Math.sin(ph)*Math.cos(th), R*Math.sin(ph)*Math.sin(th), R*Math.cos(ph)]; }
    for (i=0;i<la;i++){ var p0=i/la*Math.PI, p1=(i+1)/la*Math.PI;
      for (j=0;j<lo;j++){ var t0=j/lo*Math.PI*2, t1=(j+1)/lo*Math.PI*2;
        if (i>0) L.push(sp(t0,p0), sp(t1,p1), sp(t1,p0));
        if (i<la-1) L.push(sp(t0,p0), sp(t0,p1), sp(t1,p1));
      } }
  }
  else if (kind === "torus"){
    var R2=21, r2=9, na=18, nb=10;
    function tp(a,b){ return [(R2+r2*Math.cos(b))*Math.cos(a), (R2+r2*Math.cos(b))*Math.sin(a), r2*Math.sin(b)]; }
    for (i=0;i<na;i++){ var a0=i/na*Math.PI*2, a1=(i+1)/na*Math.PI*2;
      for (j=0;j<nb;j++){ var b0=j/nb*Math.PI*2, b1=(j+1)/nb*Math.PI*2;
        L.push(tp(a0,b0), tp(a1,b0), tp(a1,b1)); L.push(tp(a0,b0), tp(a1,b1), tp(a0,b1)); } }
  }
  else if (kind === "frame"){
    // Printer/plotter frame: base ring with open centre, corner posts, open top frame,
    // gantry beam with truss diagonals, small bore holes in the rails.
    var W=92, D=70;
    addBox(L, 0, -D/2+4, 3, W, 8, 6);            // base rails
    addBox(L, 0,  D/2-4, 3, W, 8, 6);
    addBox(L, -W/2+4, 0, 3, 8, D-16, 6);
    addBox(L,  W/2-4, 0, 3, 8, D-16, 6);
    [[-1,-1],[1,-1],[-1,1],[1,1]].forEach(function(s){ addBox(L, s[0]*(W/2-5), s[1]*(D/2-5), 20, 10, 10, 28); }); // posts
    addBox(L, 0, -D/2+4, 37, W, 8, 6);           // top frame (open rectangle)
    addBox(L, 0,  D/2-4, 37, W, 8, 6);
    addBox(L, -W/2+4, 0, 37, 8, D-16, 6);
    addBox(L,  W/2-4, 0, 37, 8, D-16, 6);
    addBox(L, 0, 8, 29, W-16, 6, 7);             // gantry beam
    addBox(L, -14, 8, 29, 12, 12, 12);           // carriage block
    for (i=-3;i<=3;i++){                          // vertical truss posts under the gantry
      addBox(L, i*11, 8, 22.5, 3, 3, 10);
    }
    // diagonal struts, approximated with stepped boxes
    for (i=0;i<4;i++){ var sx=-33+i*22; addBox(L, sx+5, 8, 25.5, 14, 2.6, 2.6); addBox(L, sx+5, 8, 22.6, 2.6, 2.6, 6); }
    addTube(L, -30, -D/2+4, 0, 6, 2.2, 12);    // bore holes through the front rail
    addTube(L, -10, -D/2+4, 0, 6, 2.2, 12);
    addTube(L,  10, -D/2+4, 0, 6, 2.2, 12);
    addTube(L,  30, -D/2+4, 0, 6, 2.2, 12);
    addTube(L, -30,  D/2-4, 0, 6, 2.2, 12);
    addTube(L,  30,  D/2-4, 0, 6, 2.2, 12);
    addTube(L, 0, 8, 23, 35, 3.2, 14);          // bore through the carriage block
  }
  return { name: kind, tris: new Float32Array(L.p) };
}


/* ============================== STL parsing =========================== */
export function parseSTL(buffer){
  var bytes = new Uint8Array(buffer);
  if (bytes.length >= 84){
    var dv = new DataView(buffer);
    var n = dv.getUint32(80, true);
    if (n > 0 && 84 + n*50 === bytes.length){
      var out = new Float32Array(n*9);
      for (var i=0;i<n;i++){
        var o = 84 + i*50 + 12;
        for (var k=0;k<9;k++) out[i*9+k] = dv.getFloat32(o + k*4, true);
      }
      return out;
    }
  }
  var text = new TextDecoder("utf-8").decode(bytes);
  if (text.indexOf("facet") === -1) throw new Error("Not an STL file (no facets found).");
  var verts = [];
  var re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g, m;
  while ((m = re.exec(text)) !== null) verts.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
  if (verts.length < 9) throw new Error("ASCII STL contained no triangles.");
  return new Float32Array(verts);
}

