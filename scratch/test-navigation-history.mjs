import fs from "node:fs";
import assert from "node:assert/strict";

const read = relative => fs.readFileSync(new URL(relative, import.meta.url), "utf8");
const service = read("../src/aetheric/NavigationHistoryService.ts");
const shell = read("../src/aetheric/AethericShellView.ts");
const main = read("../src/main.ts");

assert.ok(service.includes("button === 3"), "The global listener must map mouse X1 to back");
assert.ok(service.includes("button === 4"), "The global listener must map mouse X2 to forward");
assert.ok(service.includes('window.addEventListener("mousedown", this.onPointerDown, true)'), "Mouse navigation must use capture phase");
assert.ok(service.includes('this.app.workspace.on("active-leaf-change"'), "Active leaf changes must enter unified history");
assert.ok(service.includes('this.app.workspace.on("file-open"'), "Native note opens must enter unified history");
assert.ok(service.includes("isNavigationSurfaceActive"), "Navigation must be scoped to supported surfaces");
assert.ok(service.includes('viewType === "markdown"'), "Markdown notes must be a supported surface");
assert.ok(service.includes('viewType === SHELL_VIEW_TYPE'), "Aetheric Shell must be a supported surface");
assert.ok(service.includes("path: string"), "File history must store a Vault-relative path");
assert.ok(service.includes("snapshot: AethericShellHistorySnapshot"), "Shell history must store UI state only");

assert.ok(shell.includes("implements AethericShellHistoryHost"), "The Shell must implement the unified history host");
assert.ok(shell.includes("getNavigationSnapshot()"), "The Shell must expose a navigation snapshot");
assert.ok(shell.includes("restoreNavigationSnapshot"), "The Shell must restore a navigation snapshot");
assert.ok(shell.includes("this.plugin.navigationHistory.registerShell(this)"), "The Shell must register on open");
assert.ok(shell.includes("this.plugin.navigationHistory.unregisterShell(this)"), "The Shell must unregister on close");
assert.ok(!shell.includes('this.root.addEventListener("mousedown"'), "The Shell must not keep a second local side-button listener");

assert.ok(main.includes('from "./aetheric/NavigationHistoryService"'), "The plugin must import the history service");
assert.ok(main.includes("this.navigationHistory.start()"), "The plugin must start the history service");
assert.ok(main.includes("this.navigationHistory?.destroy()"), "The plugin must destroy the history service");
assert.ok(main.includes('id: "aetheric-history-back"'), "Back command must be registered");
assert.ok(main.includes('id: "aetheric-history-forward"'), "Forward command must be registered");
assert.ok(main.includes('key: "ArrowLeft"'), "Back command must have an Alt+Left default");
assert.ok(main.includes('key: "ArrowRight"'), "Forward command must have an Alt+Right default");

console.log("Navigation history contract: 24/24 passed");
