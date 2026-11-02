import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

class TFile {
  constructor(path) {
    this.path = path;
    this.name = path.split("/").at(-1) ?? path;
  }
}

class TFolder {
  constructor(path) {
    this.path = path;
    this.name = path.split("/").at(-1) ?? path;
    this.children = [];
  }
}

const normalizePath = value => String(value ?? "")
  .replaceAll("\\", "/")
  .replace(/\/{2,}/g, "/")
  .replace(/^\.\//, "")
  .replace(/^\/+|\/+$/g, "");

class FakeVault {
  constructor() {
    this.entries = new Map();
    this.contents = new Map();
    this.adapter = { exists: async path => this.entries.has(normalizePath(path)) };
  }

  getAbstractFileByPath(path) {
    return this.entries.get(normalizePath(path)) ?? null;
  }

  async createFolder(path) {
    const normalized = normalizePath(path);
    if (this.entries.has(normalized)) return this.entries.get(normalized);
    const folder = new TFolder(normalized);
    this.entries.set(normalized, folder);
    this.attachToParent(folder);
    return folder;
  }

  async create(path, content) {
    const normalized = normalizePath(path);
    const file = new TFile(normalized);
    this.entries.set(normalized, file);
    this.contents.set(normalized, content);
    this.attachToParent(file);
    return file;
  }

  async read(file) {
    return this.contents.get(file.path) ?? "";
  }

  async append(file, content) {
    this.contents.set(file.path, `${this.contents.get(file.path) ?? ""}${content}`);
  }

  async modify(file, content) {
    this.contents.set(file.path, content);
  }

  attachToParent(entry) {
    const parentPath = entry.path.split("/").slice(0, -1).join("/");
    const parent = this.entries.get(parentPath);
    if (parent instanceof TFolder && !parent.children.includes(entry)) parent.children.push(entry);
  }
}

const source = fs.readFileSync(new URL("../src/aetheric/PlanLedgerService.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const module = { exports: {} };
const mockObsidian = { App: class {}, TFile, TFolder, normalizePath };
const require = name => {
  if (name === "obsidian") return mockObsidian;
  throw new Error(`Unexpected dependency: ${name}`);
};
new Function("module", "exports", "require", compiled)(module, module.exports, require);

const { PlanLedgerService } = module.exports;
const vault = new FakeVault();
const frontmatters = new Map();
const app = {
  vault,
  fileManager: {
    processFrontMatter: async (file, updater) => {
      const frontmatter = frontmatters.get(file.path) ?? {};
      updater(frontmatter);
      frontmatters.set(file.path, frontmatter);
    },
  },
};

for (const folder of [
  "08_密室",
  "08_密室/生活计划",
  "08_密室/生活计划/_events",
  "08_密室/生活计划/_snapshots",
]) await vault.createFolder(folder);

const legacyItem = {
  item_id: "pln_v1_compat",
  title: "旧版计划仍可读取",
  kind: "micro_task",
  status: "planned",
  plan_date: "2026-07-31",
  domain: "today_micro",
  source: {
    channel: "plan_ledger",
    actor: "user",
    legacy_path: "08_密室/生活计划/_events/2026-07.jsonl",
    legacy_line: 0,
  },
  confirmation: { required: false, status: "not_required" },
  created_at: "2026-07-01T00:00:00.000Z",
  updated_at: "2026-07-01T00:00:00.000Z",
};
const legacyEvent = {
  event_id: "evt_v1_compat",
  protocol_version: "aos-plan/v1",
  event_type: "plan_created",
  actor: { kind: "user", id: "local-user" },
  source: { surface: "workbench", operation: "plan_create" },
  payload: { item: legacyItem },
  requires_confirmation: false,
  idempotency_key: "pln_v1_compat",
  created_at: "2026-07-01T00:00:00.000Z",
};
const eventPath = "08_密室/生活计划/_events/2026-07.jsonl";
await vault.create(eventPath, `${JSON.stringify(legacyEvent)}\n${JSON.stringify(legacyEvent)}\n`);
await vault.create("08_密室/todo.md", "- [ ] 只是一条带预览时段的旧待办\n");
await vault.create("08_密室/林下工作台.md", "### 今日三件事\n- [x] 已完成的旧要事\n---\n");

const service = new PlanLedgerService(app);

const refinementSourcePath = "00_松果池（收件箱）/整理与排程解耦.md";
await vault.create(refinementSourcePath, "---\nstatus: candidate\n---\n\n原始卷宗\n");
frontmatters.set(refinementSourcePath, { status: "candidate", next_action: "review" });
const linkedPlan = await service.createPlanItem({
  title: "验证整理结果不会被排程覆盖",
  kind: "micro_task",
  date: "2026-07-31",
  scheduled: false,
  start: "09:00",
  end: "10:00",
  sourceNotePath: refinementSourcePath,
});
const linkedFrontmatter = frontmatters.get(refinementSourcePath);
assert.equal(linkedFrontmatter.plan_link_status, "linked");
assert.equal(linkedFrontmatter.refinement_status, "idle");
assert.equal(linkedFrontmatter.status, "scheduled");
Object.assign(linkedFrontmatter, {
  status: "refined",
  refinement_status: "refined",
  derived_note_path: "01_藏经阁（知识库）/整理草稿.md",
  next_action: "拆成 Skill 模板",
});
const updatedLinkedPlan = await service.updatePlanItem(linkedPlan, { title: "整理后仍可排程" });
assert.equal(linkedFrontmatter.status, "refined", "Scheduling must not downgrade a completed refinement");
assert.equal(linkedFrontmatter.plan_link_status, "linked");
assert.equal(linkedFrontmatter.next_action, "拆成 Skill 模板", "Plan projection must preserve the AI next action");
await service.deletePlanItem(updatedLinkedPlan);
assert.equal(linkedFrontmatter.status, "refined", "Unlinking a plan must not hide an existing derived note");
assert.equal(linkedFrontmatter.plan_link_status, "unlinked");
assert.equal(linkedFrontmatter.next_action, "拆成 Skill 模板");

const v1Items = await service.loadPlanItemsForDates(["2026-07-31"]);
assert.equal(v1Items.length, 1, "Duplicate v1 events must be replayed once");
assert.equal(v1Items[0].status, "proposed", "Legacy planned maps to proposed");
assert.deepEqual(v1Items[0].execution, {
  mode: "manual",
  executor: "user",
  intent: "旧版计划仍可读取",
  priority: 0,
  dependencies: [],
  retry_count: 0,
  status: "idle",
});

const agentItem = await service.createAgentPlanItem({
  title: "把灵感整理成正式草稿",
  kind: "micro_task",
  date: "2026-07-31",
  scheduled: true,
  start: "15:00",
  end: "15:30",
  executor: "hermes",
  intent: "读取来源卡并产出正式笔记草稿",
  input_note: "00_松果池（收件箱）/测试.md",
  output_kind: "formal_note_draft",
  expected_artifact: "一篇含来源双链的 Markdown 草稿",
  priority: 4,
});
assert.equal(agentItem.status, "queued");
assert.equal(agentItem.execution.mode, "agent");
assert.equal(agentItem.execution.executor, "hermes");
assert.equal(agentItem.execution.status, "queued");
assert.equal(agentItem.schedule.preview, false);

const claimed = await service.claimExecution(agentItem.item_id, "hermes", "run_contract_test");
assert.equal(claimed.status, "running");
assert.equal(claimed.execution.run_id, "run_contract_test");
await assert.rejects(
  () => service.claimExecution(agentItem.item_id, "hermes", "run_contract_test_2"),
  /不是可领取状态/,
  "A second claim must not start duplicate work",
);

const reviewing = await service.submitExecutionForReview(agentItem.item_id, {
  summary: "草稿已生成，等待验收",
  result_path: "01_藏经阁（知识库）/技艺录（技术与工具）/草稿.md",
}, "run_contract_test");
assert.equal(reviewing.status, "review");
assert.equal(reviewing.execution.status, "review");

const completed = await service.completeExecution(agentItem.item_id, {
  summary: "正式草稿与最小下一步均已写入",
  result_path: "01_藏经阁（知识库）/技艺录（技术与工具）/草稿.md",
}, "run_contract_test");
assert.equal(completed.status, "done");
assert.equal(completed.execution.status, "done");
assert.equal(completed.completion_receipt.result_path, completed.execution.artifact_path);
assert.ok(completed.completion_receipt.completed_at);

const retryItem = await service.createAgentPlanItem({
  title: "可重试任务",
  kind: "micro_task",
  date: "2026-07-31",
  scheduled: false,
  start: "09:00",
  end: "10:00",
  executor: "codex",
  intent: "生成一个可校验产物",
  priority: 2,
});
await service.claimExecution(retryItem.item_id, "codex", "run_fail_test");
const failed = await service.failExecution(retryItem.item_id, "上游暂时不可用", "run_fail_test");
assert.equal(failed.status, "failed");
assert.equal(failed.execution.retry_count, 1);
const requeued = await service.queueExecution(retryItem.item_id, "codex");
assert.equal(requeued.status, "queued");
assert.equal(requeued.execution.run_id, undefined);
assert.equal(requeued.execution.error, undefined);

const manualScheduled = await service.createPlanItem({
  title: "日历时间不等于自动执行授权",
  kind: "focus",
  date: "2026-07-31",
  scheduled: true,
  start: "10:00",
  end: "11:00",
});
assert.equal(manualScheduled.status, "proposed");
assert.equal(manualScheduled.execution.mode, "manual");
assert.equal(manualScheduled.execution.status, "idle");
await assert.rejects(
  () => service.claimExecution(manualScheduled.item_id, "hermes"),
  /手动计划不能由智能体领取/,
  "A time slot must never auto-promote a manual plan into agent execution",
);

const snapshot = await service.buildTodaySnapshot(new Date(2026, 6, 31, 12, 0, 0));
const preview = snapshot.items.find(item => item.title.includes("预览时段"));
assert.equal(snapshot.protocol_version, "aos-plan/v2");
assert.ok(preview.schedule.preview);
assert.equal(preview.execution.mode, "manual");
assert.equal(preview.execution.status, "idle");
assert.equal(snapshot.summary.focus_done, 1, "Existing UI summary fields remain intact");
assert.ok(snapshot.summary.execution.agent_total >= 2);
assert.ok(snapshot.summary.execution.manual_total >= 2);

const eventLines = (await vault.read(vault.getAbstractFileByPath(eventPath)))
  .split(/\r?\n/)
  .filter(Boolean)
  .map(line => JSON.parse(line));
assert.ok(eventLines.some(event => event.protocol_version === "aos-plan/v1"));
assert.ok(eventLines.some(event => event.protocol_version === "aos-plan/v2" && event.event_type === "plan_created"));
assert.ok(eventLines.filter(event => event.event_type === "plan_updated").length >= 6);

// Cross-month moves must keep every mutation beside the creation event. If a
// later August file is replayed before/after another month, ordering remains
// stable because one item's complete history stays in one append-only file.
const crossMonth = await service.createPlanItem({
  title: "跨月任务",
  kind: "micro_task",
  date: "2026-07-31",
  scheduled: false,
  start: "09:00",
  end: "10:00",
});
const movedAcrossMonth = await service.updatePlanItem(crossMonth, { plan_date: "2026-08-01" });
const renamedAcrossMonth = await service.updatePlanItem(movedAcrossMonth, { title: "跨月任务（已改名）" });
await service.deletePlanItem(renamedAcrossMonth);
const crossMonthEvents = (await vault.read(vault.getAbstractFileByPath(eventPath)))
  .split(/\r?\n/)
  .filter(Boolean)
  .map(line => JSON.parse(line))
  .filter(event => event.payload?.item?.item_id === crossMonth.item_id || event.payload?.item_id === crossMonth.item_id);
assert.equal(crossMonthEvents.filter(event => event.event_type === "plan_updated").length, 2);
assert.equal(crossMonthEvents.filter(event => event.event_type === "plan_deleted").length, 1);
assert.equal(vault.getAbstractFileByPath("08_密室/生活计划/_events/2026-08.jsonl"), null);

// A stale UI object cannot append an update after deletion. Even manually
// injected stale update/create rows cannot clear a permanent tombstone.
await assert.rejects(
  () => service.updatePlanItem(renamedAcrossMonth, { title: "不应复活" }),
  /不存在或已删除/,
);
await vault.append(vault.getAbstractFileByPath(eventPath), `${JSON.stringify({
  ...legacyEvent,
  event_id: "evt_stale_after_delete",
  protocol_version: "aos-plan/v2",
  event_type: "plan_updated",
  payload: { item_id: crossMonth.item_id, patch: { title: "伪造复活", updated_at: new Date().toISOString() } },
  idempotency_key: `stale-update:${crossMonth.item_id}`,
  created_at: new Date().toISOString(),
})}\n${JSON.stringify({
  ...legacyEvent,
  event_id: "evt_duplicate_create_after_delete",
  protocol_version: "aos-plan/v2",
  event_type: "plan_created",
  payload: { item: crossMonth },
  idempotency_key: `duplicate-create:${crossMonth.item_id}`,
  created_at: new Date().toISOString(),
})}\n`);
assert.equal((await service.loadPlanItemsForDates(["2026-07-31", "2026-08-01"]))
  .some(item => item.item_id === crossMonth.item_id), false);

// All UI mutations share one serial tail. Two writes from the same stale
// snapshot cannot both succeed and silently overwrite each other.
const concurrencyItem = await service.createPlanItem({
  title: "并发更新基线",
  kind: "micro_task",
  date: "2026-07-31",
  scheduled: false,
  start: "09:00",
  end: "10:00",
});
const concurrentResults = await Promise.allSettled([
  service.updatePlanItem(concurrencyItem, { title: "并发更新 A" }),
  service.updatePlanItem(concurrencyItem, { title: "并发更新 B" }),
]);
assert.equal(concurrentResults.filter(result => result.status === "fulfilled").length, 1);
assert.equal(concurrentResults.filter(result => result.status === "rejected").length, 1);
assert.match(concurrentResults.find(result => result.status === "rejected").reason.message, /已被更新/);

// A current run_id is mandatory for every terminal transition. Same-run
// network retries are idempotent and must not append duplicate state changes.
const strictRunItem = await service.createAgentPlanItem({
  title: "严格批次任务",
  kind: "micro_task",
  date: "2026-07-31",
  scheduled: false,
  start: "09:00",
  end: "10:00",
  executor: "hermes",
  intent: "refine_note",
  output_kind: "formal_note_draft",
});
const strictClaim = await service.claimExecution(strictRunItem.item_id, "hermes", "run_strict");
assert.equal((await service.claimExecution(strictRunItem.item_id, "hermes", "run_strict")).updated_at, strictClaim.updated_at);
await assert.rejects(() => service.submitExecutionForReview(strictRunItem.item_id), /必须提供当前执行批次/);
const strictReview = await service.submitExecutionForReview(strictRunItem.item_id, {}, "run_strict");
assert.equal((await service.submitExecutionForReview(strictRunItem.item_id, {}, "run_strict")).updated_at, strictReview.updated_at);
await assert.rejects(() => service.completeExecution(strictRunItem.item_id), /必须提供当前执行批次/);
const strictDone = await service.completeExecution(strictRunItem.item_id, {}, "run_strict");
assert.equal((await service.completeExecution(strictRunItem.item_id, {}, "run_strict")).updated_at, strictDone.updated_at);

const strictFailItem = await service.createAgentPlanItem({
  title: "严格失败批次",
  kind: "micro_task",
  date: "2026-07-31",
  scheduled: false,
  start: "09:00",
  end: "10:00",
  executor: "hermes",
  intent: "refine_note",
  output_kind: "formal_note_draft",
});
const strictFailClaim = await service.claimExecution(strictFailItem.item_id, "hermes", "run_strict_fail");
const strictFailWithJob = await service.updatePlanItem(strictFailClaim, {
  execution: { refinement_job_id: "rfn-contract-test" },
});
await assert.rejects(() => service.failExecution(strictFailItem.item_id, "失败"), /必须提供当前执行批次/);
const strictFailed = await service.failExecution(strictFailItem.item_id, "失败", "run_strict_fail");
const repeatedFailure = await service.failExecution(strictFailItem.item_id, "失败", "run_strict_fail");
assert.equal(repeatedFailure.updated_at, strictFailed.updated_at);
assert.equal(repeatedFailure.execution.retry_count, 1);
const strictRequeued = await service.queueExecution(strictFailItem.item_id, "hermes");
assert.equal(strictRequeued.execution.refinement_job_id, undefined);
assert.equal(strictFailWithJob.execution.refinement_job_id, "rfn-contract-test");

const viewSource = fs.readFileSync(new URL("../src/aetheric/AethericShellView.ts", import.meta.url), "utf8");
const scheduleSource = fs.readFileSync(new URL("../src/aetheric/pages/SchedulePage.ts", import.meta.url), "utf8");
const inspirationSource = fs.readFileSync(new URL("../src/aetheric/pages/InspirationPage.ts", import.meta.url), "utf8");
const combinedScheduleSource = viewSource + "\n" + scheduleSource;
assert.ok(combinedScheduleSource.includes('if (item.execution.mode === "agent")'));
assert.ok(combinedScheduleSource.includes("planLedger.completeExecution(item.item_id, {}, item.execution.run_id)"));
assert.ok(combinedScheduleSource.includes("Agent 任务必须按「排队 → 执行 → 验收」状态机推进"));
assert.ok(combinedScheduleSource.includes("selectedItem.completion_receipt?.result_path || selectedItem.execution.artifact_path"));
assert.ok(inspirationSource.includes("if (derivedNotePath)"));

console.log("Plan ledger v2 execution contract: 72/72 passed");
