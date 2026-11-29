// DOM element access. Lookups are lazy (functions, not top-level
// constants) so importing this module never touches the document at
// load time.
export function $(id) { return document.getElementById(id); }
export function canvas() { return $("view"); }
export function ctx2d() { return canvas().getContext("2d"); }
export function paperBox() { return $("paperBox"); }
export function glCanvas() { return $("glview"); }
