import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

// 1. Subrepo UI constitution exists
const agentsMd = read("../AGENTS.md");
assert.ok(agentsMd.includes("AosUI.workbenchButton"), "AGENTS.md must mandate AosUI.workbenchButton");
assert.ok(agentsMd.includes("tokens.css"), "AGENTS.md must reference tokens.css");

// 2. Transpile AosUI.ts and verify unified primitive API surface
const aosUiSrc = read("../src/aetheric/ui/AosUI.ts");
const compiled = ts.transpileModule(aosUiSrc, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  reportDiagnostics: true,
});
assert.equal((compiled.diagnostics ?? []).filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);

const mod = { exports: {} };
new Function("require", "module", "exports", compiled.outputText)(
  name => {
    if (name === "obsidian") return { setIcon() {}, Menu: class {} };
    throw new Error(`Unexpected AosUI dependency: ${name}`);
  },
  mod,
  mod.exports,
);
const { AosUI } = mod.exports;
for (const method of [
  "button",
  "workbenchButton",
  "workbenchAction",
  "panel",
  "metric",
  "empty",
  "emptyState",
  "badge",
  "chip",
  "progressBar",
  "segmentedControl",
  "searchCapsule",
  "statusBadge",
  "actionPill",
  "chatComposer",
  "select",
]) {
  assert.equal(typeof AosUI[method], "function", `AosUI.${method} must exist`);
}

// 3. Token & restraint rules in standardized styles
const studyCss = read("../src/styles/modules/study.css");
assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(studyCss), false, "study.css must not hardcode hex colors");
assert.equal(/linear-gradient\s*\(/.test(studyCss), false, "study.css must not invent linear-gradient surfaces/buttons");

const shellCss = read("../src/styles/shell.css");
const sharedSectionStart = shellCss.indexOf("/* Shared AosUI Badges, Chips & Progress Bars */");
assert.ok(sharedSectionStart >= 0, "shell.css must define shared AosUI badges, chips, and progress bars");
const sharedSection = shellCss.slice(sharedSectionStart, shellCss.indexOf("/* Status Dot Extra Styling */"));
assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(sharedSection), false, "Shared AosUI CSS must rely strictly on --aos-* tokens");

const modalsCss = read("../src/styles/modules/modals.css");
assert.equal(modalsCss.includes("aos-recall-progress-track"), false, "Redundant recall progress CSS must use AosUI.progressBar");
assert.equal(modalsCss.includes("aos-recall-subject-pill"), false, "Redundant recall badge CSS must use AosUI.badge");
assert.equal(modalsCss.includes("aos-recall-error-type-pill"), false, "Redundant error type pill CSS must use AosUI.badge");

// 4. Standardized pages must consume AosUI instead of duplicating raw action button DOM
for (const rel of [
  "../src/aetheric/pages/StudyPage.ts",
  "../src/aetheric/pages/QuestionBankView.ts",
  "../src/aetheric/AethericShellView.ts",
  "../src/aetheric/pages/InspirationPage.ts",
]) {
  const src = read(rel);
  assert.equal(
    src.includes('createSpan({ cls: "aos-workbench-action-icon" })'),
    false,
    `${rel} must delegate workbench buttons to AosUI.workbenchButton`,
  );
}

const qbViewUiSrc = read("../src/aetheric/pages/QuestionBankView.ts");
assert.ok(qbViewUiSrc.includes("AosUI.workbenchButton"), "QuestionBankView must use AosUI.workbenchButton");
assert.ok(qbViewUiSrc.includes("AosUI.chip"), "QuestionBankView must use AosUI.chip");
assert.ok(qbViewUiSrc.includes("AosUI.badge"), "QuestionBankView must use AosUI.badge");
assert.ok(qbViewUiSrc.includes("AosUI.searchCapsule"), "QuestionBankView must use AosUI.searchCapsule");
assert.ok(qbViewUiSrc.includes("AosUI.progressBar"), "QuestionBankView must use AosUI.progressBar");
assert.ok(qbViewUiSrc.includes("AosUI.select"), "QuestionBankView must use AosUI.select");
assert.equal(qbViewUiSrc.includes('createEl("select"'), false, "QuestionBankView must not use boxy native <select>");

const studyPageSrc = read("../src/aetheric/pages/StudyPage.ts");
assert.ok(studyPageSrc.includes("AosUI.workbenchButton"), "StudyPage must use AosUI.workbenchButton");
assert.ok(studyPageSrc.includes("AosUI.progressBar"), "StudyPage must use AosUI.progressBar");

const deckSrc = read("../src/aetheric/pages/ErrorRecallDeck.ts");
assert.ok(
  deckSrc.includes("AosUI.workbenchButton") || deckSrc.includes("AosUI.workbenchAction"),
  "ErrorRecallDeck must use AosUI workbench action primitives",
);
assert.ok(deckSrc.includes("AosUI.progressBar"), "ErrorRecallDeck must use AosUI.progressBar");
assert.ok(deckSrc.includes("AosUI.chip"), "ErrorRecallDeck must use AosUI.chip");
assert.ok(deckSrc.includes("AosUI.badge"), "ErrorRecallDeck must use AosUI.badge");

// 5. Monolith slimming boundaries stay enforced
const shellLines = read("../src/aetheric/AethericShellView.ts").split(/\r?\n/).length;
const imageGovLines = read("../src/aetheric/ImageGovernanceService.ts").split(/\r?\n/).length;
assert.ok(shellLines <= 1150, `AethericShellView.ts expected <= 1150 lines after ShellPageRegistry & ShellUiHelpers split (got ${shellLines})`);
assert.ok(imageGovLines <= 1150, `ImageGovernanceService.ts expected <= 1150 lines after responsibility split (got ${imageGovLines})`);
assert.ok(read("../src/aetheric/ShellPageRegistry.ts").includes("export class ShellPageRegistry"));
assert.ok(read("../src/aetheric/ShellUiHelpers.ts").includes("renderShellErrorBoundary"));
assert.ok(read("../src/aetheric/ImageGovernanceTypes.ts").includes("classifyImageGovernanceCandidate"));
assert.ok(read("../src/aetheric/ImageReferenceRewriter.ts").includes("rewriteVaultImageReferences"));
assert.ok(read("../src/aetheric/ImageCloudSyncHelper.ts").includes("refreshRegistryAndCloudSnapshots"));

// 6. Collection & Study centered tabs, warm terminal theme, and legacy control retirement
const collectionPageSrc = read("../src/aetheric/pages/CollectionPage.ts");
assert.ok(collectionPageSrc.includes("aos-page-tabs-bar"), "CollectionPage must use centered .aos-page-tabs-bar");
assert.ok(collectionPageSrc.includes("aos-hermes-tabs--page"), "CollectionPage must use large .aos-hermes-tabs--page");
assert.ok(collectionPageSrc.includes('t.kind === "capture-job"'), "CollectionPage queue must filter strictly to capture-job");
assert.equal(collectionPageSrc.includes("workerControl"), false, "CollectionPage must not reference retired workerControl");
assert.equal(collectionPageSrc.includes("巡逻 X"), false, "CollectionPage must not show disabled X patrol button");

assert.ok(studyPageSrc.includes("aos-page-tabs-bar"), "StudyPage must use centered .aos-page-tabs-bar");
assert.ok(studyPageSrc.includes("aos-hermes-tabs--page"), "StudyPage must use large .aos-hermes-tabs--page");

const collectionConfigSrc = read("../src/aetheric/pages/collection/CollectionConfigTab.ts");
assert.equal(collectionConfigSrc.includes("DEEPSEEK_API_KEY"), false, "CollectionConfigTab must not render retired DEEPSEEK_API_KEY input");
assert.equal(collectionConfigSrc.includes('type: "password"'), false, "CollectionConfigTab must not render editable API key password inputs");

const collectionOpsCss = read("../src/styles/modules/collection-ops.css");
assert.equal(collectionOpsCss.includes("#1e1e1e"), false, "Warm parchment terminal must not use dark #1e1e1e background");

const tokensCss = read("../src/styles/tokens.css");
assert.ok(tokensCss.includes("Microsoft YaHei UI"), "--aos-font-mono must include CJK UI font fallback instead of SimSun");
assert.ok(collectionPageSrc.includes("tabBodyEl"), "CollectionPage must keep header/tab bar stable while updating tab body");

console.log("UI system & architecture hygiene contract: all assertions passed");
