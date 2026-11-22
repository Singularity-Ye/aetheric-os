import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const policyUrl = new URL("../src/aetheric/InspirationDecisionPolicy.ts", import.meta.url);
const policySource = fs.readFileSync(policyUrl, "utf8");
const compiled = ts.transpileModule(policySource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const policyModule = { exports: {} };
new Function("module", "exports", compiled)(policyModule, policyModule.exports);
const { buildInspirationDecision } = policyModule.exports;

const refinementStateSource = fs.readFileSync(new URL("../src/aetheric/InspirationRefinementState.ts", import.meta.url), "utf8");
const compiledRefinementState = ts.transpileModule(refinementStateSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const refinementStateModule = { exports: {} };
new Function("module", "exports", compiledRefinementState)(refinementStateModule, refinementStateModule.exports);
const {
  buildInspirationRefinementProjection,
  copyInspirationRefinementFields,
  inspirationRefinementTerminalStatus,
  isTerminalInspirationRefinement,
} = refinementStateModule.exports;

const refiningIndexCard = {
  status: "refining",
  refinement_status: "refining",
  refinement_job_id: "rfn-contract",
};
const subsequentlyRefinedSource = {
  status: "scheduled",
  refinement_status: "refined",
  agent_status: "draft_written",
  refinement_job_id: "rfn-contract",
  derived_note_path: "01_藏经阁（知识库）/正式草稿.md",
  value_score: 5,
};
const terminalProjection = buildInspirationRefinementProjection(refiningIndexCard, subsequentlyRefinedSource);
assert.equal(terminalProjection.effectiveFrontmatter.status, "scheduled");
assert.equal(terminalProjection.effectiveFrontmatter.refinement_status, "refined");
assert.equal(terminalProjection.effectiveFrontmatter.derived_note_path, subsequentlyRefinedSource.derived_note_path);
assert.ok(terminalProjection.syncFields, "A later source terminal state must request one index-card sync");
copyInspirationRefinementFields(refiningIndexCard, terminalProjection.syncFields);
assert.equal(refiningIndexCard.status, "scheduled");
assert.equal(refiningIndexCard.refinement_status, "refined");
assert.equal(refiningIndexCard.derived_note_path, subsequentlyRefinedSource.derived_note_path);
const settledProjection = buildInspirationRefinementProjection(refiningIndexCard, subsequentlyRefinedSource);
assert.equal(settledProjection.syncFields, null, "A synchronized card must not trigger a write loop");

const conflictingCard = { status: "refined", derived_note_path: "01_藏经阁（知识库）/另一篇草稿.md" };
const conflictProjection = buildInspirationRefinementProjection(conflictingCard, subsequentlyRefinedSource);
assert.equal(conflictProjection.conflict, true);
assert.equal(conflictProjection.syncFields, null);
assert.equal(conflictProjection.effectiveFrontmatter.derived_note_path, conflictingCard.derived_note_path);

const failedSource = {
  status: "candidate",
  refinement_status: "failed",
  agent_status: "failed",
  refinement_job_id: "rfn-failed",
  refinement_request_id: "request-failed",
  refinement_error: "上游模型暂时不可用",
  refinement_error_code: "ai_provider_failed",
  refinement_retryable: true,
};
assert.equal(inspirationRefinementTerminalStatus(failedSource), "failed");
assert.equal(isTerminalInspirationRefinement(failedSource), true);
const failedIndexCard = {
  status: "refining",
  refinement_status: "refining",
  refinement_job_id: "rfn-failed",
  refinement_request_id: "request-failed",
};
const failedProjection = buildInspirationRefinementProjection(failedIndexCard, failedSource);
assert.equal(failedProjection.conflict, false);
assert.equal(failedProjection.effectiveFrontmatter.status, "candidate");
assert.equal(failedProjection.effectiveFrontmatter.refinement_status, "failed");
assert.equal(failedProjection.effectiveFrontmatter.refinement_error, "上游模型暂时不可用");
assert.ok(failedProjection.syncFields, "A source failure must leave the independent card's refining state");
copyInspirationRefinementFields(failedIndexCard, failedProjection.syncFields);
assert.equal(failedIndexCard.refinement_status, "failed");
assert.equal(buildInspirationRefinementProjection(failedIndexCard, failedSource).syncFields, null);

const interruptedSource = {
  ...failedSource,
  refinement_status: "interrupted",
  refinement_error_code: "daemon_restarted",
};
assert.equal(inspirationRefinementTerminalStatus(interruptedSource), "interrupted");
assert.equal(
  buildInspirationRefinementProjection({ status: "refining", refinement_status: "refining" }, interruptedSource)
    .effectiveFrontmatter.refinement_status,
  "interrupted",
);
const completedCardAgainstFailure = {
  status: "refined",
  refinement_status: "refined",
  derived_note_path: "01_藏经阁（知识库）/已完成.md",
};
const noRegression = buildInspirationRefinementProjection(completedCardAgainstFailure, failedSource);
assert.equal(noRegression.conflict, true);
assert.equal(noRegression.syncFields, null);
assert.equal(noRegression.effectiveFrontmatter.derived_note_path, completedCardAgainstFailure.derived_note_path);

assert.deepEqual(
  buildInspirationDecision({
    value_score: 4,
    selection_reason: "与 AOS 视频生产线直接相关",
    next_action_title: "拆成 Skill 模板",
  }, true, "新鲜"),
  {
    score: 4,
    scoreLabel: "高价值 · 4/5",
    level: "high",
    reasonLabel: "入选原因",
    reason: "与 AOS 视频生产线直接相关",
    freshness: "新鲜",
    nextAction: "拆成 Skill 模板",
  },
);

const activeFallback = buildInspirationDecision({ freshness: "warm" }, false, "近期");
assert.equal(activeFallback.reasonLabel, "可迁移方向");
assert.equal(activeFallback.reason, "待 AI 评估");
assert.equal(activeFallback.nextAction, "待 AI 评估");
assert.equal(activeFallback.scoreLabel, "待评估");

assert.equal(
  buildInspirationDecision({ recommendation_reason: "可复用为整理契约", next_action: "deepen" }, false, "常青").reason,
  "可复用为整理契约",
);
assert.equal(
  buildInspirationDecision({ next_action: { title: "补一份回归样例" } }, false, "近期").nextAction,
  "补一份回归样例",
);
assert.equal(
  buildInspirationDecision({ next_action: "review" }, false, "近期").nextAction,
  "交给 AI 评估",
);

const adapterSource = fs.readFileSync(new URL("../src/aetheric/HamasxiangAdapter.ts", import.meta.url), "utf8");
const adapterDiagnostics = ts.transpileModule(adapterSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  reportDiagnostics: true,
}).diagnostics ?? [];
assert.equal(adapterDiagnostics.filter(item => item.category === ts.DiagnosticCategory.Error).length, 0);
assert.ok(adapterSource.includes("export interface HamasxiangRefinementReceipt"));
assert.ok(adapterSource.includes("async submitRefinement(sourceNotePath: string, requestId?: string)"));
assert.ok(adapterSource.includes("`${this.baseUrl}/refinement-jobs`"));
assert.ok(adapterSource.includes('protocol_version: "aos-refinement/v1"'));
assert.ok(adapterSource.includes("source_note_path: normalizedPath"));
assert.ok(adapterSource.includes('mode: "draft"'));
assert.ok(adapterSource.includes("![200, 202].includes(response.status) || data.ok !== true"));
assert.ok(adapterSource.includes("本机整理服务响应超时"));

const compiledAdapter = ts.transpileModule(adapterSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const adapterModule = { exports: {} };
const adapterRequire = name => {
  if (name === "./LogBus" || name === "./types") return {};
  if (name === "./HamasxiangEnvManager") return { HamasxiangEnvManager: class {} };
  throw new Error(`Unexpected adapter dependency: ${name}`);
};
new Function("module", "exports", "require", compiledAdapter)(adapterModule, adapterModule.exports, adapterRequire);
const { HamasxiangAdapter } = adapterModule.exports;
const originalWindow = globalThis.window;
const originalFetch = globalThis.fetch;
globalThis.window = { setTimeout, clearTimeout };
try {
  for (const statusCode of [200, 202]) {
    globalThis.fetch = async () => new Response(JSON.stringify({
      ok: true,
      job_id: `rfn-contract-${statusCode}`,
      status: statusCode === 200 ? "completed" : "queued",
    }), { status: statusCode, headers: { "Content-Type": "application/json" } });
    const adapter = new HamasxiangAdapter({ append() {} }, "http://127.0.0.1:8765", "test-token");
    const receipt = await adapter.submitRefinement("00_松果池（收件箱）/测试.md", `request-${statusCode}`);
    assert.equal(receipt.jobId, `rfn-contract-${statusCode}`);
    assert.equal(receipt.status, statusCode === 200 ? "completed" : "queued");
  }
} finally {
  globalThis.fetch = originalFetch;
  globalThis.window = originalWindow;
}

const viewSource = fs.readFileSync(new URL("../src/aetheric/pages/InspirationPage.ts", import.meta.url), "utf8");
const metadataSource = fs.readFileSync(new URL("../src/aetheric/InspirationMetadata.ts", import.meta.url), "utf8");
const viewDiagnostics = ts.transpileModule(viewSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  reportDiagnostics: true,
}).diagnostics ?? [];
assert.equal(viewDiagnostics.filter(item => item.category === ts.DiagnosticCategory.Error).length, 0);
assert.ok(viewSource.includes("hamasxiangAdapter.submitRefinement(sourceNotePath)"));
assert.ok(viewSource.includes('agent_status: "agent_sent"'));
assert.ok(viewSource.includes('refinement_status: "refining"'));
assert.ok(viewSource.includes("refinement_job_id: receipt.jobId"));
assert.ok(refinementStateSource.includes("frontmatter.derived_note_path"));
assert.ok(viewSource.includes("sourceTerminalForReceipt ? sourceState : queuedFields"));
assert.ok(viewSource.includes("syncRefinementStateToIndexCard(file, sourceRefinement.sourcePath"));
assert.ok(viewSource.includes("buildInspirationRefinementProjection(frontmatter, fields)"));
assert.ok(viewSource.includes("isTerminalInspirationRefinement(sourceFrontmatter)"));
assert.ok(viewSource.includes('frontmatter.refinement_request_id === receipt.requestId'));
assert.ok(viewSource.includes('["refined", "refining", "failed", "blocked", "interrupted"]'));
assert.ok(viewSource.includes('refinementFailed ? "重试整理"'));
assert.ok(viewSource.includes("已进入整理队列"));
assert.ok(!viewSource.includes("只在 Copilot 中讨论，不提交第二个整理任务"));
assert.ok(!viewSource.includes("aos-inspiration-card-more"));
assert.ok(viewSource.includes("this.openInspirationRecycleModal(file)"));
assert.ok(viewSource.includes("moveSelectedToRecycleBin"));
assert.ok(viewSource.includes("buildInspirationDecision(effectiveFile.frontmatter, passiveRadarSignal"));
assert.ok(metadataSource.includes('explicit === "expired"'));
assert.ok(!viewSource.includes('this.appendInspirationActionContent(review, "已整理"'));
assert.ok(!viewSource.includes('updateInspirationStatus(file, "refined")'));

console.log("Refinement queue and card decision contract: 65/65 passed");
