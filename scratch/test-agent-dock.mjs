import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const shellSource = fs.readFileSync(path.join(root, "src/aetheric/AethericShellView.ts"), "utf8");
const topBarSource = fs.readFileSync(path.join(root, "src/aetheric/ui/TopBarView.ts"), "utf8");
const inspirationSource = fs.readFileSync(path.join(root, "src/aetheric/pages/InspirationPage.ts"), "utf8");
const tasksSource = fs.readFileSync(path.join(root, "src/aetheric/pages/TasksPage.ts"), "utf8");

assert.equal(
  topBarSource.includes("aos-global-agent-button"),
  false,
  "TopBarView should no longer render the redundant Agent button",
);
assert.equal(
  topBarSource.toLowerCase().includes("copilot"),
  false,
  "TopBarView should not reference retired Copilot",
);

const dockMethodStart = shellSource.indexOf("private async openGlobalAgentDock");
const dockMethodSlice = dockMethodStart >= 0 ? shellSource.slice(dockMethodStart, dockMethodStart + 900) : "";
assert.ok(dockMethodSlice.includes('this.pages.prefillHermesPrompt'), "openGlobalAgentDock should prefill Hermes composer");
assert.ok(dockMethodSlice.includes('this.switchModule("tasks")'), "openGlobalAgentDock should route to Hermes tasks page");
assert.equal(dockMethodSlice.includes("copilot-chat-view"), false, "openGlobalAgentDock should not spawn Copilot leaf");
assert.equal(dockMethodSlice.includes("copilotSessionBridge"), false, "openGlobalAgentDock should not call CopilotSessionBridge");

assert.ok(tasksSource.includes("prefillPrompt(prompt: string)"), "TasksPage should expose prefillPrompt helper");

assert.ok(
  inspirationSource.includes("openDecisionContext") && inspirationSource.includes("不会自动发送模型请求"),
  "Inspiration decision band should open Hermes context without auto-sending a prompt",
);

const openNodeIdx = shellSource.indexOf("await leaf.openFile(file)");
const setActiveIdx = shellSource.indexOf("this.app.workspace.setActiveLeaf(leaf, { focus: true });");
assert.ok(openNodeIdx > 0 && setActiveIdx > openNodeIdx, "openNode should activate and focus the opened note leaf");

console.log("test-agent-dock: all checks passed");
