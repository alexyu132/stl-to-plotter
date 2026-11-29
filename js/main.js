// STL to Plotter — entry point. Three.js r128 loads first as a classic
// script (vendor/three.r128.min.js, UMD global `THREE`); everything
// else is an ES module rooted here.
import { initApp } from "./ui.js";

initApp();
