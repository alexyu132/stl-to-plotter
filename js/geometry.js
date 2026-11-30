// Model preparation: bbox/centre/radius, face normals + centres, welded
// vertices, unique edge list (object + packed typed-array forms), and the
// stage-1 preview edge subsets. Pure function over a Float32Array of
// triangles. (Moved verbatim from the original single-file build; the
// packed edge arrays are new — the HLR code used to build them per job.)
//
// `partInfo` (optional) carries multi-part identity for the "Part colours"
// shading mode: { facePart: Int32Array (triangle -> part index, -1 = none),
// parts: [{ name, color }] }. Single-file loads omit it and get one
// colourless part; the HLR code then falls back to the category tool.
import { DEG } from "./constants.js";
import { vsub, vcross, vnorm } from "./vec.js";

/* ========================= model preparation ========================== */
export function prepareModel(name, tris, partInfo){
  var n = tris.length/9, i, j;
  var facePart = null, parts = null;
  if (partInfo && partInfo.facePart && partInfo.parts) {
    facePart = partInfo.facePart;
    parts = partInfo.parts;
  } else {
    facePart = new Int32Array(n).fill(-1);
    parts = [{ name: name, color: null }];
  }
  var mn=[Infinity,Infinity,Infinity], mx=[-Infinity,-Infinity,-Infinity];
  for (i=0;i<tris.length;i++){ var a=i%3; if (tris[i]<mn[a]) mn[a]=tris[i]; if (tris[i]>mx[a]) mx[a]=tris[i]; }
  var center=[(mn[0]+mx[0])/2,(mn[1]+mx[1])/2,(mn[2]+mx[2])/2];
  var radius=0;
  for (i=0;i<tris.length;i+=3){
    var dx=tris[i]-center[0], dy=tris[i+1]-center[1], dz=tris[i+2]-center[2];
    var d=Math.sqrt(dx*dx+dy*dy+dz*dz); if (d>radius) radius=d;
  }
  if (!(radius>0)) radius=1;
  // face normals + centres (model space)
  var fn=new Float32Array(n*3), fc=new Float32Array(n*3);
  for (i=0;i<n;i++){
    var o=i*9, A=[tris[o],tris[o+1],tris[o+2]], B=[tris[o+3],tris[o+4],tris[o+5]], C=[tris[o+6],tris[o+7],tris[o+8]];
    var nr=vnorm(vcross(vsub(B,A), vsub(C,A)));
    fn[i*3]=nr[0]; fn[i*3+1]=nr[1]; fn[i*3+2]=nr[2];
    fc[i*3]=(A[0]+B[0]+C[0])/3; fc[i*3+1]=(A[1]+B[1]+C[1])/3; fc[i*3+2]=(A[2]+B[2]+C[2])/3;
  }
  // weld vertices -> edge map
  var q = radius*1e-5 + 1e-9;
  var vmap=new Map(), vid=new Int32Array(n*3);
  function key(x,y,z){ return Math.round(x/q)+"_"+Math.round(y/q)+"_"+Math.round(z/q); }
  var vcount=0;
  for (i=0;i<n*3;i++){
    var k=key(tris[i*3],tris[i*3+1],tris[i*3+2]);
    var id=vmap.get(k);
    if (id===undefined){ id=vcount++; vmap.set(k,id); }
    vid[i]=id;
  }
  var emap=new Map();
  function addEdge(a,b,f){
    var lo=Math.min(a,b), hi=Math.max(a,b), k=lo+"_"+hi;
    var e=emap.get(k);
    if (!e){ e={a:lo,b:hi,faces:[]}; emap.set(k,e); }
    if (e.faces.indexOf(f)===-1) e.faces.push(f);
  }
  for (i=0;i<n;i++){ addEdge(vid[i*3],vid[i*3+1],i); addEdge(vid[i*3+1],vid[i*3+2],i); addEdge(vid[i*3+2],vid[i*3],i); }
  var edges=Array.from(emap.values());
  // representative 3D point per welded vertex (first occurrence)
  var vpos=new Float32Array(vcount*3); var seen=new Uint8Array(vcount);
  for (i=0;i<n*3;i++){ var id2=vid[i]; if (!seen[id2]){ seen[id2]=1; vpos[id2*3]=tris[i*3]; vpos[id2*3+1]=tris[i*3+1]; vpos[id2*3+2]=tris[i*3+2]; } }
  /* ---- stage-1 preview precompute (once at load, never per frame) ----
     Unique edges as flat typed arrays, plus a level-of-detail subset for
     high-poly models: boundary + crease (feature) edges when there are
     enough of them, otherwise an evenly sampled subset of all edges.
     Stage 2 stays full-detail regardless; only the live preview is coarser. */
  var fullEdges=new Int32Array(edges.length*2);
  var feat=[];
  var cosCrease=Math.cos(28*DEG);
  for (i=0;i<edges.length;i++){
    var e2=edges[i];
    fullEdges[i*2]=e2.a; fullEdges[i*2+1]=e2.b;
    var isFeat=false;
    if (e2.faces.length!==2) isFeat=true;
    else {
      var fa=e2.faces[0], fb=e2.faces[1];
      var dtn=fn[fa*3]*fn[fb*3]+fn[fa*3+1]*fn[fb*3+1]+fn[fa*3+2]*fn[fb*3+2];
      if (dtn<cosCrease) isFeat=true;
    }
    if (isFeat) feat.push(e2.a, e2.b);
  }
  var LOD_TRI=2500, LOD_MAX=2200;
  var lodEdges;
  if (feat.length/2>=100){
    if (feat.length/2<=LOD_MAX) lodEdges=new Int32Array(feat);
    else {
      var stepF=Math.ceil((feat.length/2)/LOD_MAX), tmpF=[];
      for (i=0;i<feat.length/2;i+=stepF) tmpF.push(feat[i*2], feat[i*2+1]);
      lodEdges=new Int32Array(tmpF);
    }
  } else if (edges.length<=LOD_MAX){
    lodEdges=fullEdges.slice();
  } else {
    var stepA=Math.ceil(edges.length/LOD_MAX), tmpA=[];
    for (i=0;i<edges.length;i+=stepA) tmpA.push(fullEdges[i*2], fullEdges[i*2+1]);
    lodEdges=new Int32Array(tmpA);
  }
  var seenLod=new Uint8Array(vcount), lodVertsList=[];
  for (i=0;i<lodEdges.length;i++){ var vv=lodEdges[i]; if (!seenLod[vv]){ seenLod[vv]=1; lodVertsList.push(vv); } }
  var lodVerts=new Int32Array(lodVertsList);
  // Packed edge arrays for the shared HLR code (hlr.js reads these):
  // edgesA/edgesB are the welded-vertex endpoints, edgesFOff/edgesF the
  // per-edge face list (offsets into edgesF).
  var edgesA=new Int32Array(edges.length), edgesB=new Int32Array(edges.length),
      edgesFOff=new Int32Array(edges.length+1), totF=0;
  for (i=0;i<edges.length;i++){ edgesA[i]=edges[i].a; edgesB[i]=edges[i].b; edgesFOff[i]=totF; totF+=edges[i].faces.length; }
  edgesFOff[edges.length]=totF;
  var edgesF=new Int32Array(totF);
  for (i=0;i<edges.length;i++){ var fs=edges[i].faces; for (var j=0;j<fs.length;j++) edgesF[edgesFOff[i]+j]=fs[j]; }
  return { name:name, tris:tris, count:n, center:center, radius:radius, bboxMin:mn, bboxMax:mx, edges:edges, edgesA:edgesA, edgesB:edgesB, edgesFOff:edgesFOff, edgesF:edgesF, faceNormals:fn, faceCenters:fc, facePart:facePart, parts:parts, vpos:vpos, vid:vid, vcount:vcount, previewEdgesFull:fullEdges, previewEdgesLOD:lodEdges, previewLodVerts:lodVerts, previewUseLOD:(n>LOD_TRI), projX:new Float32Array(vcount), projY:new Float32Array(vcount) };
}
