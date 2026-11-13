import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const projectRoot = fs.existsSync("src/aetheric/pages/InspirationPage.ts")
  ? process.cwd()
  : path.resolve("D:/Yhx06/Documents/仙术工坊——项目集/obsidian-scriptorium");

const pagePath = path.join(projectRoot, "src/aetheric/pages/InspirationPage.ts");
const helperPath = path.join(projectRoot, "src/aetheric/ui/DragScrollHelper.ts");
const cssPath = path.join(projectRoot, "src/styles/modules/inspiration.css");
const pageSource = fs.readFileSync(pagePath, "utf8");
const helperSource = fs.readFileSync(helperPath, "utf8");
const cssSource = fs.readFileSync(cssPath, "utf8");

assert.ok(!pageSource.includes("attachInspirationRailAutoScroll"), "Hover auto-scroll helper must be removed");
assert.ok(!pageSource.includes("attachInspirationRailWheelScroll"), "Wheel hijack helper must be removed");
assert.ok(pageSource.includes("attachHorizontalDragScroll(scroller)"), "InspirationPage must wire DragScrollHelper");

// CSS compositor hygiene checks
const railCss = cssSource.slice(
  cssSource.indexOf(".aos-inspiration-rail-scroller {"),
  cssSource.indexOf(".aos-inspiration-card-media {"),
);
assert.ok(!railCss.includes("will-change: transform, box-shadow"), "Cards must not permanently promote 50+ shadow layers");
assert.ok(!railCss.includes("overscroll-behavior-y: contain"), "Vertical mouse wheel must pass cleanly to the main pane");
assert.match(railCss, /\.aos-inspiration-rail-scroller\.is-dragging,\s*\.aos-inspiration-rail-scroller\.is-gliding\s*\{/, "Drag and glide states must freeze selection and hovers");
assert.match(railCss, /\.aos-inspiration-rail-scroller\.is-gliding \.aos-inspiration-rail-track\s*\{\s*pointer-events:\s*none;/, "Glide must disable track pointer-events to avoid hover storms");
assert.match(railCss, /transition:\s*none\s*!important/, "Dragging and gliding must freeze card hover transitions");

const fnSource = helperSource.replace(
  "export function attachHorizontalDragScroll(scroller: HTMLDivElement): void",
  "function attachInspirationRailDragScroll(scroller)",
);
const compiled = ts.transpileModule(fnSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

let nextRafId = 1;
const rafQueue = [];
let mockNow = 1000;
const mockPerformance = {
  now: () => mockNow,
};
const mockGlobals = {
  requestAnimationFrame(cb) {
    const id = nextRafId++;
    rafQueue.push({ id, cb });
    return id;
  },
  cancelAnimationFrame(id) {
    const idx = rafQueue.findIndex(item => item.id === id);
    if (idx !== -1) rafQueue.splice(idx, 1);
  },
};
const flushRaf = (steps = 1, stepMs = 16.67) => {
  for (let i = 0; i < steps && rafQueue.length > 0; i++) {
    mockNow += stepMs;
    const current = rafQueue.splice(0, rafQueue.length);
    for (const item of current) item.cb(mockNow);
  }
};

const attachDrag = new Function(
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "performance",
  `${compiled}\nreturn attachInspirationRailDragScroll;`,
)(mockGlobals.requestAnimationFrame, mockGlobals.cancelAnimationFrame, mockPerformance);

function makeMockScroller({ scrollWidth = 1200, clientWidth = 400 } = {}) {
  const listeners = new Map();
  const classes = new Set();
  const captured = new Set();
  return {
    isConnected: true,
    scrollLeft: 0,
    scrollWidth,
    clientWidth,
    listeners,
    captured,
    classList: {
      add(cls) { classes.add(cls); },
      remove(cls) { classes.delete(cls); },
      contains(cls) { return classes.has(cls); },
    },
    setPointerCapture(id) { captured.add(id); },
    hasPointerCapture(id) { return captured.has(id); },
    releasePointerCapture(id) { captured.delete(id); },
    addEventListener(type, handler, options) {
      listeners.set(type, { handler, options });
    },
  };
}

// 1. Does NOT register wheel listener, registers pointer & capture click guards
{
  const scroller = makeMockScroller();
  attachDrag(scroller);
  assert.equal(scroller.listeners.has("wheel"), false, "Wheel listener must be completely removed");
  assert.equal(scroller.listeners.has("pointerdown"), true);
  assert.equal(scroller.listeners.has("pointermove"), true);
  assert.equal(scroller.listeners.has("pointerup"), true);
  assert.equal(scroller.listeners.has("dragstart"), true);
  assert.deepEqual(scroller.listeners.get("click")?.options, { capture: true });

  // Horizontal drag moves scrollLeft in inverse mouse direction, suppresses trailing click, and glides
  scroller.listeners.get("pointerdown").handler({
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientX: 300,
    clientY: 120,
    target: { closest: () => null },
  });
  // Small jitter <= 5px does not start drag
  mockNow += 12;
  scroller.listeners.get("pointermove").handler({
    pointerId: 1,
    clientX: 297,
    clientY: 120,
  });
  assert.equal(scroller.classList.contains("is-dragging"), false);

  // Drag left by 120px -> scrollLeft moves right by +120px on next rAF
  mockNow += 16;
  scroller.listeners.get("pointermove").handler({
    pointerId: 1,
    clientX: 180,
    clientY: 121,
  });
  mockNow += 16;
  scroller.listeners.get("pointermove").handler({
    pointerId: 1,
    clientX: 140,
    clientY: 121,
  });
  assert.equal(scroller.classList.contains("is-dragging"), true);
  assert.equal(scroller.hasPointerCapture(1), true);
  flushRaf(1);
  assert.equal(scroller.scrollLeft, 160);

  mockNow += 8;
  scroller.listeners.get("pointerup").handler({ pointerId: 1 });
  assert.equal(scroller.classList.contains("is-dragging"), false);
  assert.equal(scroller.classList.contains("is-gliding"), true, "Momentum phase must keep is-gliding active");
  assert.equal(scroller.hasPointerCapture(1), false);

  // Trailing click right after drag must be blocked
  let prevented = false;
  let stopped = false;
  scroller.listeners.get("click").handler({
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, true, "Accidental click immediately after dragging must be blocked");
  assert.equal(stopped, true);

  // Momentum frames should glide further smoothly
  const afterDrag = scroller.scrollLeft;
  flushRaf(5);
  assert.ok(scroller.scrollLeft > afterDrag, "Fast flick release should smoothly glide via momentum rAF");
}

// 2. Pressing directly on interactive buttons must NOT start rail drag
{
  const scroller = makeMockScroller();
  attachDrag(scroller);
  scroller.listeners.get("pointerdown").handler({
    pointerId: 2,
    pointerType: "mouse",
    button: 0,
    clientX: 200,
    clientY: 100,
    target: { closest: (sel) => (sel.includes("button") ? {} : null) },
  });
  scroller.listeners.get("pointermove").handler({
    pointerId: 2,
    clientX: 100,
    clientY: 100,
  });
  assert.equal(scroller.classList.contains("is-dragging"), false);
  assert.equal(scroller.scrollLeft, 0);
}

console.log("✅ All Inspiration Rail smooth drag-scroll contract tests passed!");
