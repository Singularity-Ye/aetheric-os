import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [indexSource, shellSource, logDockSource, mainSource, nativeUiSource, imageGovernanceSource, contextPaneSource] = await Promise.all([
  readFile("src/aetheric/VaultIndexService.ts", "utf8"),
  readFile("src/aetheric/AethericShellView.ts", "utf8"),
  readFile("src/aetheric/LogDock.ts", "utf8"),
  readFile("src/main.ts", "utf8"),
  readFile("src/aetheric/NativeUiService.ts", "utf8"),
  readFile("src/aetheric/ImageGovernanceService.ts", "utf8"),
  readFile("src/aetheric/ui/ContextPaneView.ts", "utf8"),
]);

const resolvedHandler = indexSource.slice(
  indexSource.indexOf('this.app.metadataCache.on("resolved"'),
  indexSource.indexOf("async build()"),
);
assert.match(resolvedHandler, /scheduleRelationRebuild\(\)/, "Metadata resolution bursts must be deferred");
assert.doesNotMatch(resolvedHandler, /rebuildRelationIndex\(\)/, "Metadata resolution must never rebuild all links inline");
assert.match(indexSource, /requestIdleCallback\(run/, "Full relation rebuilds must run in an idle slot");
assert.match(indexSource, /INDEX_EMIT_DEBOUNCE_MS/, "Index notifications need a cross-frame debounce");
assert.match(indexSource, /childFoldersByParent/, "Folder expansion must use a parent lookup instead of rescanning every folder");
assert.match(indexSource, /fileListCache/, "Recursive navigation lists must be cached between unchanged renders");
assert.match(indexSource, /sameIndexedFile\(previous, indexed\)/, "Duplicate vault/metadata events must be ignored when the indexed record is unchanged");
assert.match(indexSource, /interface VaultIndexBuildMetrics/, "Cold index builds must expose phase-level timing evidence");
assert.match(indexSource, /scanMs:[\s\S]*folderLookupMs:[\s\S]*relationsMs:[\s\S]*emitMs:/, "Index telemetry must separate scan, folder, relation and notification phases");
assert.match(mainSource, /"vault\.index\.phases"/, "Index phase timings must be visible in the workbench log");

assert.match(shellSource, /if \(!this\.isShellActive\(\)\) \{\s*this\.deferSurfaceRefresh/, "Hidden workbench leaves must queue rather than paint updates");
assert.match(shellSource, /const navigationSurfaceChanged = previousModule === "navigation" \|\| module === "navigation"/, "Unrelated module switches must not rebuild the navigation tree");
assert.match(contextPaneSource, /getBacklinkPaths\(normalized\)/, "Context backlinks must use the relation index");
assert.doesNotMatch(
  contextPaneSource.slice(contextPaneSource.indexOf("private renderContextRelations"), contextPaneSource.indexOf("private async renderContextOutline")),
  /Object\.entries\(this\.app\.metadataCache\.resolvedLinks\)/,
  "Selecting a note must not scan every resolved link",
);
assert.match(mainSource, /handleShellActivated\(\)/, "Deferred surfaces must flush when the workbench becomes active");

const activationHandler = shellSource.slice(
  shellSource.indexOf("handleShellActivated(): void"),
  shellSource.indexOf("private isShellActive(): boolean"),
);
assert.match(activationHandler, /const activationStartedAt = performance\.now\(\)/, "Workbench activation must use a monotonic start timestamp");
assert.match(activationHandler, /\["navigator", "main", "context"\]/, "Activation telemetry must name every deferred surface");
assert.match(activationHandler, /const syncMs = performance\.now\(\) - activationStartedAt/, "Synchronous refresh duration must be captured before paint telemetry");
assert.match(activationHandler, /requestAnimationFrame\(\(\) => \{\s*window\.requestAnimationFrame/s, "Activation telemetry must wait for two animation frames");
assert.match(activationHandler, /"shell\.activate"/, "Activation telemetry must use the dedicated shell.activate channel");
assert.match(activationHandler, /dirty \$\{dirtyLabel\} · sync \$\{syncMs\.toFixed\(1\)\}ms · two-frame/, "Activation logs must include dirty surfaces and both timings");
assert.ok(
  activationHandler.indexOf('"shell.activate"') > activationHandler.indexOf("window.requestAnimationFrame", activationHandler.indexOf("window.requestAnimationFrame") + 1),
  "Activation logs must be written inside the second animation-frame callback",
);

assert.match(logDockSource, /A collapsed dock is a status strip/, "Collapsed log docks must explicitly avoid hidden terminal work");
assert.match(logDockSource, /if \(latest\) this\.appendEntry\(latest\)/, "Open log docks must append one row instead of rebuilding the full history");
assert.match(logDockSource, /else this\.terminal\.empty\(\)/, "Collapsing the log dock must release its row DOM");
assert.match(nativeUiSource, /classList\.contains\(SHELL_CLASS\) !== enabled/, "Repeated native-shell state requests must not invalidate the whole document");
assert.match(shellSource, /if \(this\.indexStatus\.textContent !== nextText\)/, "Unchanged index labels must not trigger redundant text mutations");
const recentRefresh = shellSource.slice(shellSource.indexOf("refreshRecent(): void"), shellSource.indexOf("private renderTopBar"));
assert.match(recentRefresh, /if \(this\.refreshOverviewRecent\(\)\) return;/, "Opening a note must update the mounted recent panel without dirtying the whole overview");
assert.match(shellSource, /private refreshOverviewRecent\(\): boolean/, "The overview must expose a bounded recent-only refresh path");
assert.match(imageGovernanceSource, /this\.scheduleStartupScan\(\)/, "Image governance must not scan the whole Vault inline during plugin startup");
assert.match(imageGovernanceSource, /requestIdleCallback\(run, \{ timeout: STARTUP_SCAN_IDLE_TIMEOUT_MS \}\)/, "The startup image scan must wait for a renderer idle slot");
assert.match(imageGovernanceSource, /scanned % READ_ONLY_SCAN_YIELD_INTERVAL === 0[\s\S]*setTimeout\(resolve, 0\)/, "Read-only image scans must yield between bounded chunks");

const [modeRailSource, studyProgressSource, slotManagerSource, registrySource] = await Promise.all([
  readFile("src/aetheric/ui/ModeRailView.ts", "utf8"),
  readFile("src/aetheric/services/StudyProgressService.ts", "utf8"),
  readFile("src/aetheric/ModuleSlotManager.ts", "utf8"),
  readFile("src/aetheric/ShellPageRegistry.ts", "utf8"),
]);
assert.match(modeRailSource, /syncActiveState\(/, "ModeRailView must support in-place active state sync without rebuilding DOM");
assert.match(shellSource, /getModeRailView\(\)\.syncActiveState\(/, "Module switching must use ModeRailView.syncActiveState instead of full rail rebuild");
assert.match(indexSource, /getVersion\(\): number/, "VaultIndexService must expose a monotonic version counter for derived caches");
assert.match(studyProgressSource, /todayErrorProgressCache/, "StudyProgressService must cache due error summary per index version");
assert.match(slotManagerSource, /aos-module-slot is-hidden/, "ModuleSlotManager must preserve inactive module DOM in hidden Keep-Alive slots");
assert.match(registrySource, /renderModuleMain\(/, "ShellPageRegistry must reuse mounted clean slots instead of destroying DOM on switch");

console.log("Shell performance contract: 38/38 passed");
