import fs from "node:fs";
import assert from "node:assert/strict";

const read = relative => fs.readFileSync(new URL(relative, import.meta.url), "utf8");
const keymap = read("../src/aetheric/WorkspaceKeymap.ts");
const shell = read("../src/aetheric/AethericShellView.ts");
const modeRail = read("../src/aetheric/ui/ModeRailView.ts");
const shortcutModal = read("../src/aetheric/pages/WorkspaceShortcutModal.ts");
const indexService = read("../src/aetheric/VaultIndexService.ts");
const settings = read("../src/settings.ts");
const styles = read("../src/styles/modules/modals.css");

const moduleBindings = [...keymap.matchAll(/"module\.[^"]+": "([^"]+)"/g)]
  .slice(0, 9)
  .map(match => match[1]);

assert.deepEqual(moduleBindings, [
  "Alt+Q", "Alt+W", "Alt+E",
  "Alt+A", "Alt+S", "Alt+D",
  "Alt+Z", "Alt+X", "Alt+C",
], "Global module routing must use one modifier and the physical left-hand 3 × 3 grid");
assert.equal(new Set(moduleBindings).size, moduleBindings.length, "Default module bindings must be unique");
assert.ok(keymap.includes('"graph.map": "A"'), "Graph map must remain on A");
assert.ok(keymap.includes('"graph.relation": "D"'), "Graph relation view must remain on D");
assert.ok(keymap.includes('"graph.depth.workspace": "Q"'), "Hover depth 0 must remain on Q");
assert.ok(keymap.includes('"graph.depth.note": "R"'), "Hover depth 3 must remain on R");
assert.ok(keymap.includes("migrateLegacyWorkspaceShortcuts"), "The first keymap release must have a one-shot migration");
assert.ok(settings.includes("raw.schemaVersion >= 6"), "Custom bindings must be preserved after schema v6");
assert.ok(shell.includes('target.matches("input, textarea, select, [contenteditable=\'true\']")'), "Unmodified graph keys must not hijack inputs");
assert.ok(shell.includes('target.closest(".aos-claudian-embed, .modal-container, .modal")'), "Unmodified graph keys must not hijack Agent or modal surfaces");
assert.ok(shell.includes("this.graphFolderPath = snapshot.graphFolderPath;"), "Mouse/keyboard history must restore graph folder context");
assert.ok(shell.includes('closest<HTMLElement>("[aria-label][title]")'), "The Shell must deduplicate native and Obsidian tooltip layers");
assert.ok(modeRail.includes('button.setAttribute("data-tooltip-position", "right")'), "Module shortcut hints must appear beside, not over, the rail");
assert.ok(shortcutModal.includes('this.modalEl.addClass("aos-workspace-shortcut-shell")'), "Shortcut editor must own a bounded modal shell");
assert.ok(shortcutModal.includes('const grid = section.createDiv({ cls: "aos-workspace-shortcut-grid" })'), "Shortcut groups must render as compact grids, not one long list");
assert.ok(styles.includes(".aos-workspace-shortcut-group.is-modules"), "Module shortcuts must have a dedicated 3 × 3 layout");
assert.ok(styles.includes("grid-template-columns: repeat(4, minmax(0, 1fr))"), "Graph shortcuts must use a compact 4 × 2 layout on desktop");
assert.ok(indexService.includes("if (seed && matchesScope(seed))"), "A selected note outside the active scope must not leak into a local relationship graph");

console.log("Workspace keymap/context contract: passed");
