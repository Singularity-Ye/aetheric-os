import fs from "node:fs";
import assert from "node:assert/strict";

const source = fs.readFileSync(new URL("../src/aetheric/LayoutCoordinator.ts", import.meta.url), "utf8");
const main = fs.readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");

assert.ok(
  source.includes('return (from === "shell") !== (to === "shell");'),
  "Only transitions crossing the workbench boundary may create the warm mask",
);
assert.ok(source.includes('viewType === "markdown" || viewType === "empty"'), "Markdown and blank tabs must share native document mode");
assert.ok(source.includes('this.activateTarget("shell")'), "Entering the workbench from a document must retain the warm mask");
assert.ok(source.includes('this.activateTarget("document")'), "Leaving the workbench for a document must retain the warm mask");
assert.ok(source.includes('shouldMaskLayoutTransition(this.target, "document")'), "Explicit document opens must classify their source mode");
assert.ok(source.includes("minimumMaskHoldMs = 90"), "Genuinely async document opens may retain the loading mask long enough to avoid a flash");
const shellActivation = source.slice(
  source.indexOf('if (viewType === "aetheric-os-shell-view")'),
  source.indexOf('if (viewType === "markdown" || viewType === "empty")'),
);
assert.ok(
  shellActivation.indexOf('this.activateTarget("shell")') < shellActivation.indexOf("this.nativeUi.apply(hideNativeUi)"),
  "The workbench mask must exist before native sidebars are collapsed",
);
const explicitDocumentOpen = source.slice(source.indexOf("beginDocumentOpen()"), source.indexOf("completeDocumentOpen("));
assert.ok(
  explicitDocumentOpen.indexOf("if (shouldMask) this.ensureMask()") < explicitDocumentOpen.indexOf("this.nativeUi.apply(false)"),
  "The document mask must exist before native sidebars are restored",
);
assert.match(
  source,
  /if \(!shouldMaskLayoutTransition\(this\.target, target\)\) \{[\s\S]*?this\.removeMask\(\);[\s\S]*?return;/,
  "Same-side note/native tab switches must remove any leftover boundary mask",
);
assert.ok(main.includes('.closest(".mod-left-split, .mod-right-split")'), "Sidebar focus changes must not trigger page transitions");
const styles = fs.readFileSync(new URL("../src/styles/shell.css", import.meta.url), "utf8");
assert.match(
  styles,
  /\.aos-page-transition-mask[\s\S]*?pointer-events:\s*none;/,
  "Workspace transition mask must never intercept titlebar/native window controls",
);
const nativeOverrides = fs.readFileSync(new URL("../src/styles/native-overrides.css", import.meta.url), "utf8");
assert.match(nativeOverrides, /\.titlebar-button[\s\S]*?-webkit-app-region:\s*no-drag/, "Native titlebar buttons must opt out of the draggable region");
assert.match(nativeOverrides, /\.titlebar-button svg[\s\S]*?-webkit-app-region:\s*no-drag/, "Native titlebar icon trees must opt out of the draggable region");
assert.match(nativeOverrides, /\.titlebar-button svg[\s\S]*?pointer-events:\s*auto\s*!important/, "Native titlebar icon trees must remain interactive");
assert.match(nativeOverrides, /\.titlebar-button-container[\s\S]*?pointer-events:\s*auto\s*!important/, "Native titlebar button container must remain interactive");
assert.match(nativeOverrides, /\.titlebar-text[\s\S]*?pointer-events:\s*none\s*!important/, "Native titlebar text must not cover native hit targets");
assert.match(nativeOverrides, /\.workspace-tabs\.mod-top[\s\S]*?-webkit-app-region:\s*no-drag/, "Top workspace tabs must opt out of the draggable region");
assert.match(nativeOverrides, /\.workspace-tab-header[\s\S]*?-webkit-app-region:\s*no-drag/, "Tab headers must opt out of the draggable region");
assert.match(nativeOverrides, /\.workspace-tab-header-container-inner[\s\S]*?-webkit-app-region:\s*no-drag/, "Tab header contents must opt out of the draggable region");
assert.doesNotMatch(nativeOverrides, /\.titlebar,\s*\n[\s\S]*?pointer-events:\s*auto\s*!important/, "Native titlebar pass-through must not be globally reopened");
assert.doesNotMatch(nativeOverrides, /\.titlebar\s*\{[\s\S]*?position:\s*relative/, "Native titlebar must keep Obsidian's overlay positioning");
assert.match(
  nativeOverrides,
  /\.workspace-split\.mod-left-split,[\s\S]*?transition:\s*none\s*!important;[\s\S]*?animation:\s*none\s*!important;/,
  "Entering the workbench must collapse mounted sidebars without a visible CSS transition",
);
assert.match(
  source,
  /if \(this\.app\.workspace\.rightSplit\.collapsed\) \{\s*this\.app\.workspace\.rightSplit\.expand\(\);\s*\}/,
  "Document activation must expand the right sidebar only when it is actually collapsed",
);
assert.match(nativeOverrides, /content-visibility:\s*hidden/, "Hidden mounted sidebars must skip subtree rendering");
assert.match(nativeOverrides, /contain-intrinsic-size:\s*0 0/, "Hidden sidebars must reserve no phantom intrinsic size");

const shouldMask = (from, to) => (from === "shell") !== (to === "shell");
assert.equal(shouldMask("shell", "document"), true, "workbench → note must retain the warm mask");
assert.equal(shouldMask("document", "document"), false, "note → note must not mask");
assert.equal(shouldMask("native", "document"), false, "blank/native → note must not mask");
assert.equal(shouldMask("document", "shell"), true, "note → workbench must retain the warm mask");

console.log("Layout transition contract: 29/29 passed");
