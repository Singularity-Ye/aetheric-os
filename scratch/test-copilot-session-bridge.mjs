import fs from "node:fs";
import assert from "node:assert/strict";

const source = fs.readFileSync(new URL("../src/aetheric/CopilotSessionBridge.ts", import.meta.url), "utf8");

assert.ok(source.includes('copilot.manifest?.version !== "3.3.3"'), "Internal history adapter must be pinned to Copilot 3.3.3");
assert.ok(source.includes('typeof copilot.getChatHistoryItems !== "function"'), "Bridge must feature-detect history listing");
assert.ok(source.includes('typeof copilot.loadChatById !== "function"'), "Bridge must feature-detect history loading");
assert.ok(source.includes("if (this.restoreAttempted) return false"), "Latest history may be restored only once per app session");
assert.ok(source.includes('"Chat saved as note:"'), "Only the known autosave success notice may be suppressed");
assert.ok(source.includes('notice.textContent?.trim()'), "Notice filtering must inspect exact visible text");
assert.ok(source.includes("notice.remove()"), "Matched autosave notices must be removed without patching Copilot files");
assert.ok(!source.includes("vault.modify"), "Bridge must not rewrite Copilot conversation notes");
assert.ok(source.includes("async sendPrompt(prompt: string, sourcePath?: string)"), "Bridge must expose a prompt handoff");
assert.ok(source.includes("chatUIState.sendMessage"), "Prompt handoff must use Copilot chat state");
assert.ok(source.includes("notes: [abstract]"), "Prompt handoff must attach the source note as context");
assert.match(source, /observe\(document\.body, \{ childList: true \}\)/, "Body observation must stay shallow and only discover notice-container replacement");
assert.match(source, /observe\(container, \{ childList: true, subtree: true \}\)/, "Autosave filtering must observe the narrow notice container subtree");

console.log("Copilot session bridge contract: 13/13 passed");
