import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

const policyUrl = new URL("../src/aetheric/InspirationRailPolicy.ts", import.meta.url);
const source = fs.readFileSync(policyUrl, "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const module = { exports: {} };
new Function("module", "exports", compiled)(module, module.exports);

const {
  captureIdeaIdentity,
  isInspirationEvidence,
  hasExplicitInspirationOptIn,
  inferInspirationAreaId,
  isScheduledWatcherCapture,
  passesScheduledWatcherValueGate,
  shouldAutoProjectCaptureToInspiration,
  shouldScheduledWatcherEnterRail,
} = module.exports;

assert.equal(captureIdeaIdentity({ idea_id: "C781E64B-95F0-4497-8F0F-E53BB2AAC169" }), "idea:c781e64b-95f0-4497-8f0f-e53bb2aac169");
assert.equal(captureIdeaIdentity({ idea_id: "bad-id" }), "");
assert.equal(captureIdeaIdentity({}), "");
assert.equal(isInspirationEvidence({ record_role: "evidence" }), true);
assert.equal(isInspirationEvidence({ rail_excluded: "true" }), true);
assert.equal(isInspirationEvidence({ record_role: "primary" }), false);
assert.equal(inferInspirationAreaId({ title: "博德之门3最高难度地毯式流程攻略" }, "00_松果池（收件箱）/B站/攻略.md"), "life");
assert.equal(inferInspirationAreaId({ title: "显示器评测" }, "00_松果池（收件箱）/B站/评测.md"), "life");
assert.equal(inferInspirationAreaId({ rail_area: "project", title: "图片链路审计", category: "技艺录" }, "00_松果池（收件箱）/微信想法/a.md"), "project");

const scheduledX = { source: "aos-cloud-x-watch", source_platform: "x", tags: ["X情报", "云端监测"] };
assert.equal(isScheduledWatcherCapture(scheduledX), true);
assert.equal(shouldAutoProjectCaptureToInspiration(scheduledX), false);
assert.equal(hasExplicitInspirationOptIn(scheduledX), false);

assert.equal(
  hasExplicitInspirationOptIn({ ...scheduledX, tags: ["灵感"] }),
  false,
  "A watcher tag alone must not become promotion intent",
);
assert.equal(hasExplicitInspirationOptIn({ ...scheduledX, type: "inspiration_card" }), true);
assert.equal(hasExplicitInspirationOptIn({ ...scheduledX, rail: "inspiration" }), true);
assert.equal(hasExplicitInspirationOptIn({ ...scheduledX, promote_to_inspiration: true }), true);
assert.equal(hasExplicitInspirationOptIn({ ...scheduledX, promote_to_inspiration: "true" }), true);
assert.equal(isScheduledWatcherCapture({ inbox_channel: "x_watch" }), true);
assert.equal(isScheduledWatcherCapture({ source: "x_watch" }), true);
assert.equal(isScheduledWatcherCapture({ primary_topic: "watched_account" }), true);
assert.equal(isScheduledWatcherCapture({ topics: ["x_watch"] }), true);
assert.equal(isScheduledWatcherCapture({ scheduled: true, source_platform: "twitter" }), true);
assert.equal(isScheduledWatcherCapture({ capture_mode: "scheduled", source_platform: "x" }), true);
assert.equal(isScheduledWatcherCapture({ capture_mode: "active", source_platform: "x" }), false);
assert.equal(shouldAutoProjectCaptureToInspiration({ capture_mode: "active", source_platform: "x" }), true);

assert.equal(passesScheduledWatcherValueGate({ signal: "high", analysis_status: "classified" }), true);
assert.equal(passesScheduledWatcherValueGate({ signal: "high", analysis_status: "failed" }), false);
assert.equal(passesScheduledWatcherValueGate({ signal: "medium", analysis_status: "classified" }), false);
assert.equal(passesScheduledWatcherValueGate({ value_score: 4 }), true);
assert.equal(passesScheduledWatcherValueGate({ value_score: 3 }), false);
assert.equal(
  shouldScheduledWatcherEnterRail({ ...scheduledX, signal: "high", analysis_status: "classified", value_score: 5 }),
  false,
  "High-value watcher output is a radar projection, not an inspiration card",
);
assert.equal(shouldScheduledWatcherEnterRail({ ...scheduledX, signal: "archive" }), false);
assert.equal(shouldScheduledWatcherEnterRail({ ...scheduledX, signal: "archive", rail: "inspiration" }), true);

assert.equal(inferInspirationAreaId(
  { source_platform: "x", source_url: "https://x.com/a/status/1", area: "knowledge" },
  "00_松果池（收件箱）/推特/未分类.md",
), "knowledge");
assert.equal(inferInspirationAreaId(
  { source_platform: "x", area: "radar", "分流建议": "技艺录（技术与工具）" },
  "00_松果池（收件箱）/推特/技艺录（技术与工具）/教程.md",
), "knowledge");
assert.equal(inferInspirationAreaId(
  { source_platform: "x", area: "radar", title: "从零搭建视频工作流教程" },
  "00_松果池（收件箱）/推特/未分类.md",
), "knowledge");
assert.equal(inferInspirationAreaId(
  { ...scheduledX, signal: "high", analysis_status: "classified", title: "工具教程" },
  "00_松果池（收件箱）/X情报/定时.md",
), "radar");
assert.equal(inferInspirationAreaId(
  { source_platform: "x", area: "knowledge", rail_area: "project" },
  "00_松果池（收件箱）/推特/技艺录（技术与工具）/项目素材.md",
), "project");
assert.equal(inferInspirationAreaId(
  { source_platform: "xiaohongshu", area: "radar" },
  "00_松果池（收件箱）/小红书/食味录（美食与探店）/探店.md",
), "life");
assert.equal(inferInspirationAreaId(
  { source_platform: "x", area: "radar", title: "产品发布动态" },
  "00_松果池（收件箱）/推特/未分类.md",
), "radar");

for (const active of [
  { source_platform: "x", inbox_channel: "local_capture" },
  { source_platform: "bilibili", inbox_channel: "local_capture" },
  { source_platform: "douyin", inbox_channel: "weixin_hermes" },
  { source_platform: "xiaohongshu", source: "hamaxiang-capture" },
  { source_platform: "weixin", source: "aos-weixin-bridge" },
]) {
  assert.equal(isScheduledWatcherCapture(active), false);
  assert.equal(shouldAutoProjectCaptureToInspiration(active), true);
}

const viewSource = fs.readFileSync(new URL("../src/aetheric/pages/InspirationPage.ts", import.meta.url), "utf8");
assert.ok(viewSource.includes("hasExplicitInspirationOptIn(file.frontmatter)"));
assert.ok(viewSource.includes("shouldAutoProjectCaptureToInspiration(file.frontmatter)"));
assert.ok(viewSource.includes("const area = inferInspirationAreaId(file.frontmatter, file.path, file.title)"));
assert.ok(viewSource.includes("getHighValueRadarSignals"));
assert.ok(viewSource.includes("...explicitCards, ...recentCandidates, ...radarSignals"));
assert.ok(viewSource.includes("inspirationIdentity(file: KnowledgeNodeViewModel): string"));
assert.match(viewSource, /render\(container:\s*HTMLElement\):\s*void\s*\{\s*container\.empty\(\);/, "InspirationPage.render must clear previous slot DOM before rendering");

const modeRailSource = fs.readFileSync(new URL("../src/aetheric/ui/ModeRailView.ts", import.meta.url), "utf8");
assert.ok(modeRailSource.includes('const recycleExclusive = isRecycleOpen && activeModule === "inspiration";'), "ModeRail must keep inspiration and recycle button states mutually exclusive");

const shellSource = fs.readFileSync(new URL("../src/aetheric/AethericShellView.ts", import.meta.url), "utf8");
assert.ok(shellSource.includes("inspirationRecycleOpen: this.inspirationRecycleOpen"), "History snapshots must record recycle bin state");

console.log("Inspiration rail and area policy: passed, including capture identity, evidence exclusion and domain routing");
