import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

function loadTsModule(relativePath, mockDeps = {}) {
  const source = fs.readFileSync(new URL(relativePath, import.meta.url), "utf8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    reportDiagnostics: true,
  });
  assert.equal((transpiled.diagnostics ?? []).filter(d => d.category === ts.DiagnosticCategory.Error).length, 0, `${relativePath} must transpile cleanly`);
  const mod = { exports: {} };
  const fn = new Function("exports", "module", "require", transpiled.outputText);
  fn(mod.exports, mod, id => mockDeps[id] ?? {});
  return { mod: mod.exports, source };
}

const { mod: policy } = loadTsModule("../src/aetheric/StudyProgressPolicy.ts");

// 1. Study stage parsing & trackability
assert.equal(policy.parseStudyStage({ study_stage: 2 }), 2);
assert.equal(policy.parseStudyStage({ study_stage: "3-二刷错题" }), 3);
assert.equal(policy.parseStudyStage({ study_stage: 9 }), null);
assert.equal(policy.getStudyStageSpec(4)?.label, "真题母题过关");

assert.equal(policy.isStudyTrackableNote("01_藏经阁（知识库）/格物院（课程与学科）/数据结构/树.md", {}), true);
assert.equal(policy.isStudyTrackableNote("01_藏经阁（知识库）/格物院（课程与学科）/2028考研/模板/模板_考研错题卡.md", { type: "error_card" }), false);
assert.equal(policy.isStudyTrackableNote("01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档/408-计算机网络/王道_知识点精讲/王道计网精讲_P039_VLAN.md", { type: "course_raw", subject: "408-计算机网络", tags: ["408", "计算机网络"] }, ["408", "计算机网络"]), false);
assert.equal(policy.isStudyTrackableNote("01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档/408-计算机网络/王道_知识点精讲/王道计网精讲_P039_VLAN.md", { type: "course_raw", study_stage: 1 }), true);
assert.equal(policy.isStudyTrackableNote("00_松果池（收件箱）/B站/CIDR子网划分.md", { tags: ["2028考研"] }, ["2028考研"]), true);
assert.equal(policy.isStudyTrackableNote("03_生活簿（生活区）/游艺录（游戏与娱乐）/喵喵的结合/装备01.md", {}), false);

// 2. Error card due filtering & ordering
const cards = [
  { path: "01_藏经阁（知识库）/格物院（课程与学科）/2028考研/模板/模板_考研错题卡.md", title: "模板", frontmatter: { type: "error_card", mastery_status: "待二刷", next_review: "2026-11-20" } },
  { path: "01_藏经阁（知识库）/格物院（课程与学科）/2028考研/错题库/T1.md", title: "未来题", frontmatter: { type: "error_card", mastery_status: "待二刷", next_review: "2026-11-28", review_count: 1 } },
  { path: "01_藏经阁（知识库）/格物院（课程与学科）/2028考研/错题库/T2.md", title: "已掌握题", frontmatter: { type: "error_card", mastery_status: "已掌握", next_review: "2026-11-20", review_count: 4 } },
  { path: "01_藏经阁（知识库）/格物院（课程与学科）/2028考研/错题库/T3.md", title: "今日题", frontmatter: { type: "error_card", subject: "408-数据结构", mastery_status: "待二刷", next_review: "2026-11-24", review_count: 1 } },
  { path: "01_藏经阁（知识库）/格物院（课程与学科）/2028考研/错题库/T4.md", title: "逾期题", frontmatter: { type: "error_card", subject: "数学一", mastery_status: "待二刷", next_review: "2026-11-21", review_count: 0 } },
];

const due = policy.selectDueErrorCards(cards, "2026-11-24");
assert.deepEqual(due.map(d => d.title), ["逾期题", "今日题"]);
assert.equal(due[0].overdueDays, 3);
assert.equal(due[1].overdueDays, 0);

// 3. Spaced repetition cadence: default [14, 30] (+14d -> +30d -> 已掌握) & custom override
const s1 = policy.computeNextErrorReviewState({ review_count: 0, mastery_status: "待二刷" }, "2026-11-24");
assert.equal(s1.review_count, 1);
assert.equal(s1.next_review, "2026-12-08");
assert.equal(s1.mastery_status, "待二刷");

const s2 = policy.computeNextErrorReviewState({ review_count: 1, mastery_status: "待二刷" }, "2026-12-08");
assert.equal(s2.review_count, 2);
assert.equal(s2.next_review, "2027-01-07");
assert.equal(s2.mastery_status, "待三刷");

const s3 = policy.computeNextErrorReviewState({ review_count: 2, mastery_status: "待三刷" }, "2027-01-07");
assert.equal(s3.review_count, 3);
assert.equal(s3.next_review, null);
assert.equal(s3.mastery_status, "已掌握");

const customIntervalsProfile = policy.resolveStudyProfile({ reviewIntervalsDays: [2, 5, 12] });
const c1 = policy.computeNextErrorReviewState({ review_count: 0, mastery_status: "待二刷" }, "2026-11-24", customIntervalsProfile);
assert.equal(c1.next_review, "2026-11-26");

// 4. Transpile & UI integration contract check
for (const rel of [
  "../src/aetheric/CourseArchivePolicy.ts",
  "../src/aetheric/services/StudyProgressService.ts",
  "../src/aetheric/services/QuestionBankService.ts",
  "../src/aetheric/pages/ErrorRecallDeck.ts",
  "../src/aetheric/pages/ErrorReviewModal.ts",
  "../src/aetheric/pages/QuestionBankView.ts",
  "../src/aetheric/pages/CourseArchiveView.ts",
  "../src/aetheric/pages/StudyPage.ts",
  "../src/aetheric/pages/ScheduleModals.ts",
  "../src/aetheric/pages/SchedulePage.ts",
  "../src/aetheric/pages/NavigationPage.ts",
  "../src/aetheric/ui/DocPaperRenderer.ts",
  "../src/aetheric/ui/TopBarView.ts",
  "../src/aetheric/ui/ModeRailView.ts",
  "../src/aetheric/ui/ContextPaneView.ts",
  "../src/settings.ts",
]) {
  const src = fs.readFileSync(new URL(rel, import.meta.url), "utf8");
  const diags = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    reportDiagnostics: true,
  }).diagnostics ?? [];
  assert.equal(diags.filter(d => d.category === ts.DiagnosticCategory.Error).length, 0, `${rel} compile check`);
}

const scheduleSrc = fs.readFileSync(new URL("../src/aetheric/pages/SchedulePage.ts", import.meta.url), "utf8");
const deckSrc = fs.readFileSync(new URL("../src/aetheric/pages/ErrorRecallDeck.ts", import.meta.url), "utf8");
const modalSrc = fs.readFileSync(new URL("../src/aetheric/pages/ErrorReviewModal.ts", import.meta.url), "utf8");
const studyPageSrc = fs.readFileSync(new URL("../src/aetheric/pages/StudyPage.ts", import.meta.url), "utf8");
const railSrc = fs.readFileSync(new URL("../src/aetheric/ui/ModeRailView.ts", import.meta.url), "utf8");
const shellSrc = fs.readFileSync(new URL("../src/aetheric/AethericShellView.ts", import.meta.url), "utf8");
const navSrc = fs.readFileSync(new URL("../src/aetheric/pages/NavigationPage.ts", import.meta.url), "utf8");
const contextSrc = fs.readFileSync(new URL("../src/aetheric/ui/ContextPaneView.ts", import.meta.url), "utf8");
assert.ok(!scheduleSrc.includes("错题回炉 · 今日到期"), "Error review list must stay decoupled from SchedulePage sidebar");
assert.ok(railSrc.includes('id: "study"'));
assert.ok(!railSrc.includes("openErrorReviewHub"), "Hardcoded error hub icon removed in favor of reorderable Study module");
assert.ok(shellSrc.includes("renderStudyPage"));
assert.ok(studyPageSrc.includes("AosUI.segmentedControl"));
assert.ok(deckSrc.includes("aos-workbench-action"));
assert.ok(modalSrc.includes("ErrorRecallDeck"));
assert.ok(scheduleSrc.includes("ErrorReviewModal"));
assert.ok(scheduleSrc.includes("sourceStudyStageLabel"));
assert.ok(scheduleSrc.includes("聚焦单日"));
assert.ok(scheduleSrc.includes("computeOverlapColumnLayout"));
assert.ok(navSrc.includes("renderStudyStageStepper"));
assert.ok(contextSrc.includes("renderStudyStageStepper"));

// 5. Overlap column layout for parallel & crossing cards
const { mod: layoutPolicy } = loadTsModule("../src/aetheric/ScheduleLayoutPolicy.ts");
const placements = layoutPolicy.computeOverlapColumnLayout([
  { id: "a", startMin: 540, endMin: 660 }, // 09:00-11:00
  { id: "b", startMin: 600, endMin: 690 }, // 10:00-11:30 (overlaps a)
  { id: "c", startMin: 660, endMin: 720 }, // 11:00-12:00 (reuses lane 0 after a ends, overlaps b!)
  { id: "d", startMin: 840, endMin: 900 }, // 14:00-15:00 (separate cluster -> full width)
]);
assert.deepEqual(placements.get("a"), { colIndex: 0, colCount: 2 });
assert.deepEqual(placements.get("b"), { colIndex: 1, colCount: 2 });
assert.deepEqual(placements.get("c"), { colIndex: 0, colCount: 2 });
assert.deepEqual(placements.get("d"), { colIndex: 0, colCount: 1 });

// 5b. Adaptive weighted column widths + single-day manual/agent shrink
const dayShrink = layoutPolicy.computeAdaptiveScheduleLayout(
  [
    { id: "focus-1", startMin: 480, endMin: 720, widthRatio: 0.5 },
  ],
  { allowSingleShrink: true },
);
assert.equal(dayShrink.get("focus-1")?.widthFraction, 0.5);
assert.equal(dayShrink.get("focus-1")?.leftFraction, 0);

const weekNoShrink = layoutPolicy.computeAdaptiveScheduleLayout(
  [{ id: "focus-1", startMin: 480, endMin: 720, widthRatio: 0.5 }],
  { allowSingleShrink: false },
);
assert.equal(weekNoShrink.get("focus-1")?.widthFraction, 1);

const weightedParallel = layoutPolicy.computeAdaptiveScheduleLayout([
  { id: "main", startMin: 540, endMin: 660, widthRatio: 0.67 },
  { id: "side", startMin: 540, endMin: 600, widthRatio: 0.34 },
]);
assert.ok(weightedParallel.get("main").widthFraction > 0.6 && weightedParallel.get("main").widthFraction < 0.7);
assert.ok(weightedParallel.get("side").leftFraction > 0.6);
assert.ok(Math.abs((weightedParallel.get("main").widthFraction + weightedParallel.get("side").widthFraction) - 1) < 0.01);

assert.ok(scheduleSrc.includes("computeAdaptiveScheduleLayout"));
assert.ok(scheduleSrc.includes("aos-schedule-width-handle"));
assert.ok(scheduleSrc.includes("study_telemetry"));

// 6. Blind-recall section splitter & grading decisions
const sampleErrorMd = [
  "---",
  'type: "error_card"',
  "---",
  "",
  "# 错题｜CIDR子网前缀与LPM",
  "",
  "> [!info] 题源与错因锚点",
  "> - 计网",
  "",
  "## 一、原题与当时错解",
  "",
  "1. 划分至少容纳 28 台主机的首个子网。",
  "   - **当时直觉**：算对需要 5 位，但前缀仍写成 /24。",
  "2. 路由表命中三条表项。",
  "   - **当时卡点**：不清楚 LPM。",
  "",
  "## 二、核心解析与正确推导",
  "",
  "- 前缀为 `198.51.123.0/27`。",
  "",
  "## 三、一题通法",
  "",
  "- 选最长前缀。",
].join("\n");

const parsedRecall = policy.splitErrorCardRecallSections(sampleErrorMd);
assert.equal(parsedRecall.hasExplicitAnswerSection, true);
assert.equal(parsedRecall.hasMistakeHints, true);
assert.ok(parsedRecall.maskedPromptMarkdown.includes("划分至少容纳 28 台主机"));
assert.ok(!parsedRecall.maskedPromptMarkdown.includes("前缀仍写成 /24"));
assert.ok(parsedRecall.mistakeHintsMarkdown.includes("当时直觉"));
assert.ok(parsedRecall.mistakeHintsMarkdown.includes("当时卡点"));
assert.ok(parsedRecall.answerMarkdown.includes("198.51.123.0/27"));
assert.ok(parsedRecall.answerMarkdown.includes("一题通法"));

const againNext = policy.computeErrorReviewDecision({ review_count: 2, mastery_status: "待三刷" }, "2026-11-24", "again");
assert.equal(againNext.review_count, 0);
assert.equal(againNext.mastery_status, "待二刷");
assert.equal(againNext.next_review, "2026-11-25");

const masteredNext = policy.computeErrorReviewDecision({ review_count: 1, mastery_status: "待二刷" }, "2026-11-24", "mastered");
assert.equal(masteredNext.review_count, 2);
assert.equal(masteredNext.mastery_status, "已掌握");
assert.equal(masteredNext.next_review, null);

// 7. Hub whitelist filtering & weak-concept hotspot aggregation
const { mod: graphVisibility } = loadTsModule("../src/aetheric/GraphVisibilityPolicy.ts");
assert.equal(
  graphVisibility.isGraphVisiblePath("01_藏经阁（知识库）/格物院（课程与学科）/2028考研/2028考研总控台.md"),
  true,
  "Hub notes must remain visible in semantic graph lenses",
);

assert.equal(policy.isStudyConceptHubExcluded("01_藏经阁（知识库）/格物院（课程与学科）/2028考研/2028考研总控台.md"), true);
assert.equal(policy.isStudyConceptHubExcluded("格物院_索引"), true);
assert.equal(policy.isStudyConceptHubExcluded("00_计算机网络_课程主导图"), true);
assert.equal(policy.isStudyConceptHubExcluded("03_随堂测验_Ch4_5_网络层全真精解"), true);
assert.equal(policy.isStudyConceptHubExcluded("04_图库/cidr.webp"), true);
assert.equal(policy.isStudyConceptHubExcluded("CIDR子网划分与地址计算"), false);
assert.equal(policy.isStudyConceptHubExcluded("01_藏经阁（知识库）/格物院（课程与学科）/计算机网络/04_网络层_数据平面（Data_Plane）/最长前缀匹配与路由聚合.md"), false);

const hotspots = policy.aggregateWeakConceptHotspots([
  {
    cardPath: "err/c1.md",
    subject: "408-计网",
    masteryStatus: "待二刷",
    isDue: true,
    targets: [
      { title: "2028考研总控台", path: "01_藏经阁（知识库）/格物院（课程与学科）/2028考研/2028考研总控台.md" },
      { title: "03_随堂测验_Ch4_5_网络层全真精解", path: "01_藏经阁（知识库）/格物院（课程与学科）/计算机网络/80_解题套路与随堂测验/03_随堂测验_Ch4_5_网络层全真精解.md" },
      { title: "最长前缀匹配与路由聚合", path: "01_藏经阁（知识库）/格物院（课程与学科）/计算机网络/04_网络层_数据平面（Data_Plane）/最长前缀匹配与路由聚合.md" },
      { title: "CIDR子网划分与地址计算", path: null },
      { title: "CIDR子网划分与地址计算", path: null }, // duplicate link in same card must only count once
    ],
  },
  {
    cardPath: "err/c2.md",
    subject: "408-计网",
    masteryStatus: "待三刷",
    isDue: true,
    targets: [
      { title: "2028考研总控台", path: "01_藏经阁（知识库）/格物院（课程与学科）/2028考研/2028考研总控台.md" },
      { title: "CIDR子网划分与地址计算", path: null },
      { title: "DNS层次架构与解析流程", path: "01_藏经阁（知识库）/格物院（课程与学科）/计算机网络/02_应用层（Application_Layer）/DNS层次架构与解析流程.md" },
    ],
  },
  {
    cardPath: "err/c3-mastered.md",
    subject: "408-计网",
    masteryStatus: "已掌握",
    isDue: false,
    targets: [
      { title: "DNS层次架构与解析流程", path: "01_藏经阁（知识库）/格物院（课程与学科）/计算机网络/02_应用层（Application_Layer）/DNS层次架构与解析流程.md" },
    ],
  },
]);

assert.ok(!hotspots.some(h => h.title.includes("总控台") || h.title.includes("随堂测验")));
assert.equal(hotspots.length, 3);
assert.equal(hotspots[0].title, "CIDR子网划分与地址计算");
assert.equal(hotspots[0].errorCount, 2);
assert.equal(hotspots[0].resolved, false);
const singleCountTitles = hotspots.slice(1).map(h => h.title).sort();
assert.deepEqual(singleCountTitles, ["DNS层次架构与解析流程", "最长前缀匹配与路由聚合"]);
assert.ok(hotspots.slice(1).every(h => h.errorCount === 1 && h.resolved === true));

// 8. Compact card titles, daily progress, zero-spoiler leak & checklist extraction
assert.equal(
  policy.formatCompactErrorCardTitle("2026-11-24_408-计网_三层设备隔离与LS_DV路由算法", "408-计网"),
  "三层设备隔离与LS_DV路由算法",
);
assert.equal(
  policy.formatCompactErrorCardTitle("错题｜2026-11-24_408-计组_十进制转补码误写", "408-计组"),
  "十进制转补码误写",
);
assert.equal(policy.getErrorSubjectTone("408-计网"), "net");
assert.equal(policy.getErrorSubjectTone("408-计组"), "arch");

const dailyProgress = policy.computeTodayErrorProgress([
  { path: "err/due.md", frontmatter: { type: "error_card", mastery_status: "待二刷", next_review: "2026-11-25" } },
  { path: "err/cleared1.md", frontmatter: { type: "error_card", mastery_status: "待二刷", next_review: "2026-11-27", last_reviewed: "2026-11-25" } },
  { path: "err/cleared2.md", frontmatter: { type: "error_card", mastery_status: "已掌握", last_reviewed: "2026-11-25" } },
  { path: "err/otherday.md", frontmatter: { type: "error_card", mastery_status: "待三刷", next_review: "2026-11-30", last_reviewed: "2026-11-20" } },
], "2026-11-25");
assert.deepEqual(dailyProgress, { clearedCount: 2, dueCount: 1, totalCount: 3 });

const coaSpoilerMd = [
  "---",
  'type: "error_card"',
  "---",
  "## 一、原题与当时错解",
  "采用双符号位变形补码，x=+70，y=+60，求 [x-y]补。",
  "- **正确部分**：[y]补 = 00 0111100",
  "- **当时失误**：把 +70 误写成了 00 0111001。",
  "## 二、核心解析",
  "70 = 64 + 4 + 2",
  "## 三、一题通法与避坑检查单",
  "- [ ] 牢记按 2^n 权重拆解十进制",
  "- [x] 丢弃双符号位自然进位",
  "- [ ] 关联母题/考点双链：[[2028考研总控台]]",
].join("\n");
const parsedCoa = policy.splitErrorCardRecallSections(coaSpoilerMd);
assert.ok(parsedCoa.maskedPromptMarkdown.includes("求 [x-y]补"));
assert.ok(!parsedCoa.maskedPromptMarkdown.includes("正确部分"));
assert.ok(!parsedCoa.maskedPromptMarkdown.includes("00 0111001"));
assert.ok(parsedCoa.mistakeHintsMarkdown.includes("正确部分"));
assert.ok(parsedCoa.mistakeHintsMarkdown.includes("当时失误"));
assert.equal(parsedCoa.takeawayItems.length, 2);
assert.equal(parsedCoa.takeawayItems[0].checked, false);
assert.equal(parsedCoa.takeawayItems[1].checked, true);

const inlineSpoilerMd = [
  "## 一、原题与当时错解",
  "1. **三类设备分层与隔离**：误把 Hub 猜成应用层、Switch 猜成运输层，且不清楚“帧”与“冲突域”。",
  "## 二、核心解析",
  "Hub 物理层，Switch 链路层，Router 网络层。",
].join("\n");
const parsedInline = policy.splitErrorCardRecallSections(inlineSpoilerMd);
assert.ok(!parsedInline.maskedPromptMarkdown.includes("误把 Hub 猜成应用层"));
assert.ok(parsedInline.maskedPromptMarkdown.includes("三类设备分层与隔离"));
assert.ok(parsedInline.mistakeHintsMarkdown.includes("误把 Hub 猜成应用层"));

// 9. Configurable StudyProfileConfig & Subject progress summary
assert.ok(policy.DEFAULT_STUDY_PROFILE.studyRootPath.includes("格物院"));
const customProfile = policy.resolveStudyProfile({
  studyRootPath: "CS-Study/",
  studyTags: ["cs-track"],
  excludedHubNames: ["CS-Master-Hub"],
});
assert.equal(
  policy.isStudyTrackableNote("CS-Study/OS/note.md", undefined, ["cs-track"], customProfile),
  true,
);
assert.equal(
  policy.isStudyTrackableNote("01_藏经阁/格物院/计网/note.md", undefined, ["408"], customProfile),
  false,
);
assert.equal(policy.isStudyConceptHubExcluded("01_藏经阁（知识库）"), true);
assert.equal(policy.isStudyConceptHubExcluded("CS-Master-Hub", undefined, customProfile), true);
assert.equal(policy.isStudyConceptHubExcluded("01_藏经阁（知识库）", undefined, customProfile), false);

const summaries = policy.summarizeSubjectStudyProgress([
  { path: "CS-Study/计网/n1.md", frontmatter: { study_stage: 1 } },
  { path: "CS-Study/计网/n2.md", frontmatter: { study_stage: 3 } },
  { path: "CS-Study/计网/n3.md", frontmatter: { study_stage: 4 } },
  { path: "CS-Study/计组/n4.md", frontmatter: { study_stage: 2 } },
  { path: "CS-Study/index.md", frontmatter: { study_stage: 1 } },
], "CS-Study");
assert.equal(summaries.length, 2);
const netSummary = summaries.find((s) => s.subject === "计网");
assert.ok(netSummary);
assert.equal(netSummary.total, 3);
assert.equal(netSummary.stage1, 1);
assert.equal(netSummary.stage2, 0);
assert.equal(netSummary.stage3, 1);
assert.equal(netSummary.stage4, 1);

// 10. Cold-storage QuestionBankPolicy & error card export contract
const qbPolicySrc = fs.readFileSync(new URL("../src/aetheric/QuestionBankPolicy.ts", import.meta.url), "utf8");
const qbCompiled = ts.transpileModule(qbPolicySrc, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
});
const qbMod = { exports: {} };
new Function("require", "module", "exports", qbCompiled.outputText)(
  name => {
    if (name === "./StudyProgressPolicy") return policy;
    throw new Error(`Unexpected QuestionBankPolicy dep: ${name}`);
  },
  qbMod,
  qbMod.exports,
);
const qb = qbMod.exports;

const manifest = qb.normalizeQuestionBankManifest({
  schema_version: "1.0",
  banks: [
    { subject: "408-计网", error_folder: "408-计算机网络", file: "banks/408-计网.json", count: 2 },
  ],
});
assert.equal(manifest.banks.length, 1);
assert.equal(manifest.banks[0].error_folder, "408-计算机网络");

const shard = qb.normalizeQuestionBankShard({
  subject: "408-计网",
  questions: [
    {
      question_id: "408-2025-T36",
      year: 2025,
      q_num: 36,
      q_type: "choice",
      source: "2025-408-T36",
      chapter: "Ch04-网络层",
      title_summary: "DHCPREQUEST 报文源/目的 IP 地址判断",
      knowledge_tags: ["DHCP四步动态地址获取", "IP与MAC接力寻址"],
      stem: "一台新接入网络的主机H通过DHCP服务器获取IP地址。",
      options: { A: "0.0.0.0, 255.255.255.255", B: "192.168.1.2, 255.255.255.255", C: "0.0.0.0, 192.168.1.1", D: "192.168.1.2, 192.168.1.1" },
      image_paths: [],
      has_figure_placeholder: true,
      answer: "A",
      analysis: "DHCPDISCOVER 与 DHCPREQUEST 阶段均使用 0.0.0.0 作为源 IP。",
    },
    {
      question_id: "408-2024-T35",
      year: 2024,
      q_num: 35,
      q_type: "choice",
      source: "2024-408-T35",
      chapter: "Ch05-传输层",
      title_summary: "TCP 拥塞控制 cwnd 变化计算",
      knowledge_tags: ["TCP拥塞控制与AIMD状态机"],
      stem: "若当前拥塞窗口为 16KB...",
      options: { A: "1", B: "2", C: "3", D: "4" },
      image_paths: [],
      has_figure_placeholder: false,
      answer: "B",
      analysis: "快重传门限减半。",
    },
  ],
});
assert.equal(shard.questions.length, 2);
assert.equal(shard.questions[0].has_figure_placeholder, true);

const ledger = qb.normalizeQuestionProgressLedger({
  schema_version: "1.0",
  records: {
    "408-2025-T36": { status: "errored", updated_at: "2026-11-25T10:00:00Z", last_choice: "C" },
  },
});
assert.equal(qb.filterQuestionBankItems(shard.questions, ledger.records, { knowledgeTag: "DHCP四步动态地址获取" }).length, 1);
assert.equal(qb.filterQuestionBankItems(shard.questions, ledger.records, { status: "unseen" }).length, 1);
assert.equal(qb.filterQuestionBankItems(shard.questions, ledger.records, { query: "cwnd" }).length, 1);

const facets = qb.collectQuestionBankFacets([
  ...shard.questions,
  { ...shard.questions[0], question_id: "408-fallback", knowledge_tags: ["408-计网"] },
]);
assert.equal(facets.knowledgeTags.some(t => t.name === "408-计网"), false, "Subject self-tag must not pollute topic facets");

const qbStats = qb.computeQuestionBankStats(shard.questions, ledger.records);
assert.equal(qbStats.total, 2);
assert.equal(qbStats.errored, 1);
assert.equal(qbStats.unseen, 1);

const targetPath = qb.buildErrorCardTargetPath(
  policy.DEFAULT_STUDY_PROFILE.errorCardsRootPath,
  { ...shard.questions[0], error_folder: "408-计算机网络" },
  "2026-11-25",
);
assert.ok(targetPath.startsWith("01_藏经阁（知识库）/格物院（课程与学科）/2028考研/错题库/408-计算机网络/2026-11-25_"));

const cardMd = qb.buildErrorCardMarkdown(shard.questions[0], {
  todayIso: "2026-11-25",
  chosenAnswer: "C",
  errorCardPath: targetPath,
});
assert.ok(cardMd.includes("type: error_card"));
assert.ok(cardMd.includes("question_id: 408-2025-T36"));
assert.ok(cardMd.includes("knowledge_tags:\n  - DHCP四步动态地址获取"));
assert.ok(cardMd.includes("[[DHCP四步动态地址获取]]"));
const recallSections = policy.splitErrorCardRecallSections(cardMd);
assert.ok(recallSections.hasExplicitAnswerSection);
assert.ok(!recallSections.maskedPromptMarkdown.includes("误选 C"));
assert.ok(!recallSections.maskedPromptMarkdown.includes("正确答案："));
assert.ok(recallSections.mistakeHintsMarkdown.includes("误选 C"));

const qbServiceSrc = fs.readFileSync(new URL("../src/aetheric/services/QuestionBankService.ts", import.meta.url), "utf8");
const qbViewSrc = fs.readFileSync(new URL("../src/aetheric/pages/QuestionBankView.ts", import.meta.url), "utf8");
assert.ok(qbServiceSrc.includes("progress.json"));
assert.ok(qbServiceSrc.includes("error_folder"));
assert.ok(qbViewSrc.includes("原题含示意图（可查看 PDF 原卷）"));
assert.ok(qbViewSrc.includes("savedOuterScrollTop") && qbViewSrc.includes("detailOnly"), "Selecting questions must preserve outer & inner scroll positions");
assert.ok(qbViewSrc.includes("isShortPlainAnswer"), "Subjective LaTeX answers must not be dumped raw into plain-text AosUI.badge");
assert.equal(qb.isShortPlainAnswer({ q_type: "choice", answer: "B" }), true);
assert.equal(qb.isShortPlainAnswer({ q_type: "subjective", answer: "【答案要点】$SYN = 1$" }), false);
const subjCardMd = qb.buildErrorCardMarkdown({
  ...shard.questions[0],
  q_type: "subjective",
  answer: "【答案要点】C 收到的 $SYN = 1$ ...",
  analysis: "【答案要点】\n\n（1）C 收到的 $SYN = 1$。",
}, {
  todayIso: "2026-11-27",
  errorCardPath: targetPath,
});
assert.ok(!subjCardMd.includes("`【答案要点】"), "Subjective LaTeX answer preview must not be backtick-wrapped in error card");
assert.equal(
  qb.resolveQuestionImageVaultPath("images/408-2025-T33.webp", ".scriptorium-bank/2028考研题库"),
  ".scriptorium-bank/2028考研题库/images/408-2025-T33.webp",
);
assert.equal(
  qb.resolveQuestionImageVaultPath("01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档/408-计算机网络/王道_2027习题讲解/assets/seg_001.webp", ".scriptorium-bank/2028考研题库"),
  "01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档/408-计算机网络/王道_2027习题讲解/assets/seg_001.webp",
);
const vaultImgCard = qb.buildErrorCardMarkdown({
  ...shard.questions[0],
  image_paths: ["01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档/408-计算机网络/王道_2027习题讲解/assets/seg_001.webp"],
}, {
  todayIso: "2026-11-28",
  chosenAnswer: "B",
  errorCardPath: targetPath,
  bankBasePath: ".scriptorium-bank/2028考研题库",
});
assert.ok(vaultImgCard.includes("![[seg_001.webp]]"), "Vault-indexed archive_raw figures should embed directly in error cards");
assert.ok(qbServiceSrc.includes("resolveQuestionImageVaultPath"), "QuestionBankService must resolve Vault-relative and bank-relative images");

// 6. StudySessionState persistence normalization & QuestionBank sort modes
const normSession = policy.normalizeStudySessionState({
  activeTab: "course_archive",
  questionBank: { activeSubjectFile: "408-计网.json", sortMode: "unseen_first", listLimit: 120, listScrollTop: 240.9 },
  courseArchive: { selectedSubjectDir: "408-计算机网络", seriesFilter: "exercise", readerScrollTop: 88.2 },
});
assert.equal(normSession.activeTab, "course_archive");
assert.equal(normSession.questionBank.sortMode, "unseen_first");
assert.equal(normSession.questionBank.listScrollTop, 240);
assert.equal(normSession.courseArchive.seriesFilter, "exercise");
assert.equal(normSession.courseArchive.readerScrollTop, 88);
assert.equal(policy.normalizeStudySessionState({ activeTab: "bogus" }).activeTab, "error_review");

const q3 = [
  { ...shard.questions[0], question_id: "q-done", year: 2025 },
  { ...shard.questions[0], question_id: "q-err", year: 2024 },
  { ...shard.questions[0], question_id: "q-new", year: 2023 },
];
const sortLedger = {
  "q-done": { status: "done", updated_at: "" },
  "q-err": { status: "errored", updated_at: "" },
};
assert.deepEqual(
  qb.filterQuestionBankItems(q3, sortLedger, { sortMode: "default" }).map(x => x.question_id),
  ["q-done", "q-err", "q-new"],
);
assert.deepEqual(
  qb.filterQuestionBankItems(q3, sortLedger, { sortMode: "unseen_first" }).map(x => x.question_id),
  ["q-new", "q-err", "q-done"],
);
assert.deepEqual(
  qb.filterQuestionBankItems(q3, sortLedger, { sortMode: "errored_first" }).map(x => x.question_id),
  ["q-err", "q-new", "q-done"],
);

// 7. CourseArchivePolicy parsing, filtering & bidirectional linkage
const { mod: qbPolicy } = loadTsModule("../src/aetheric/QuestionBankPolicy.ts", {
  "./StudyProgressPolicy": policy,
});
const { mod: ca } = loadTsModule("../src/aetheric/CourseArchivePolicy.ts", {
  "./QuestionBankPolicy": qbPolicy,
});
const archiveRoot = policy.DEFAULT_STUDY_PROFILE.courseArchiveRootPath;
const lec1 = ca.buildCourseLectureEntry(
  `${archiveRoot}/408-计算机网络/王道_知识点精讲/王道计网精讲_P039_VLAN划分.md`,
  archiveRoot,
  { title: "3.4 VLAN划分", review_status: "已看", course_series: "王道2027版计算机网络知识点精讲" },
);
const lec2 = ca.buildCourseLectureEntry(
  `${archiveRoot}/408-计算机网络/王道_2027习题讲解/王道2027计网习题_P008_计网2.1-2.2选择.md`,
  archiveRoot,
  { title: "计网2.1-2.2选择", review_status: "未看", course_series: "王道2027版计算机网络习题讲解" },
);
const lec3 = ca.buildCourseLectureEntry(
  `${archiveRoot}/408-计算机组成原理/王道_2027习题讲解/王道2027计组习题_P104_计组5.6选择31-33.md`,
  archiveRoot,
  { title: "计组5.6选择31-33", review_status: "未看" },
);
assert.ok(lec1 && lec2 && lec3);
assert.equal(lec1.seriesKind, "knowledge");
assert.equal(lec2.seriesKind, "exercise");
assert.equal(lec2.episodeCode, "P008");
assert.equal(lec2.sectionHint, "2.1");

const subjs = ca.listCourseArchiveSubjects([lec1, lec2, lec3]);
assert.equal(subjs.length, 2);
const netSubj = subjs.find(s => s.subjectDir === "408-计算机网络");
assert.equal(netSubj.knowledgeCount, 1);
assert.equal(netSubj.exerciseCount, 1);
assert.equal(netSubj.watchedCount, 1);

assert.equal(ca.filterCourseLectures([lec1, lec2, lec3], { subjectDir: "408-计算机网络", seriesFilter: "exercise" }).length, 1);

const matchedLec = ca.findLectureForQuestion({
  subject: "王道2027-计组",
  source: "5.6-T31",
  chapter: "Ch05-中央处理器",
  title_summary: "微程序控制器",
  knowledge_tags: ["微程序控制器"],
  image_paths: ["01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档/408-计算机组成原理/王道_2027习题讲解/assets/王道2027计组习题_P104_计组5.6选择31-33_seg_001.webp"],
}, [lec1, lec2, lec3]);
assert.equal(matchedLec?.path, lec3.path, "Question image frame P104 must match P104 lecture note directly");

const jumpTarget = ca.findQuestionBankTargetForLecture(lec2, [
  { subject: "408-计网", error_folder: "408-计算机网络", file: "408-计网.json", count: 162 },
  { subject: "王道2027-计网", error_folder: "408-计算机网络", file: "王道2027-计网.json", count: 562 },
]);
assert.equal(jumpTarget?.subjectFile, "王道2027-计网.json");
assert.equal(jumpTarget?.chapterHint, "Ch02");
assert.equal(jumpTarget?.queryHint, "2.1-T");

assert.ok(qbViewSrc.includes("看对应网课原档"));
assert.ok(qbViewSrc.includes("未刷"));

// 8. Anti-avalanche daily quota, cross-subject round-robin interleaving & same-concept dedup
const conceptFm = policy.resolveErrorCardPrimaryConcept(
  { knowledge_tags: ["TCP拥塞控制", "慢开始"], chapter: "Ch05-传输层" },
  "Ch05-传输层",
  "err/tcp1.md",
  ["备选双链"],
);
assert.equal(conceptFm.primaryConcept, "TCP拥塞控制");

const conceptAtomic = policy.resolveErrorCardPrimaryConcept(
  { chapter: "Ch04-网络层" },
  "Ch04-网络层",
  "err/cidr.md",
  ["CIDR子网划分"],
);
assert.equal(conceptAtomic.primaryConcept, "CIDR子网划分");

const conceptChapter = policy.resolveErrorCardPrimaryConcept(
  { chapter: "Ch03-指令流水线" },
  "Ch03-指令流水线",
  "err/pipe.md",
);
assert.equal(conceptChapter.primaryConcept, "Ch03-指令流水线");

const mixNodes = [
  { path: "err/net-cidr-1.md", title: "CIDR-1", frontmatter: { type: "error_card", subject: "408-计网", chapter: "Ch04", knowledge_tags: ["CIDR"], next_review: "2026-11-24" } },
  { path: "err/net-cidr-2.md", title: "CIDR-2", frontmatter: { type: "error_card", subject: "408-计网", chapter: "Ch04", knowledge_tags: ["CIDR"], next_review: "2026-11-26" } },
  { path: "err/net-tcp.md", title: "TCP-1", frontmatter: { type: "error_card", subject: "408-计网", chapter: "Ch05", knowledge_tags: ["TCP"], next_review: "2026-11-27" } },
  { path: "err/net-dns.md", title: "DNS-1", frontmatter: { type: "error_card", subject: "408-计网", chapter: "Ch06", knowledge_tags: ["DNS"], next_review: "2026-11-28" } },
  { path: "err/arch-cache.md", title: "Cache-1", frontmatter: { type: "error_card", subject: "408-计组", chapter: "Ch04", knowledge_tags: ["Cache"], next_review: "2026-11-25" } },
  { path: "err/arch-pipe.md", title: "Pipe-1", frontmatter: { type: "error_card", subject: "408-计组", chapter: "Ch05", knowledge_tags: ["流水线"], next_review: "2026-11-26" } },
  { path: "err/os-pv.md", title: "PV-1", frontmatter: { type: "error_card", subject: "408-OS", chapter: "Ch02", knowledge_tags: ["信号量"], next_review: "2026-11-26" } },
  { path: "err/net-done-today.md", title: "ARP-Done", frontmatter: { type: "error_card", subject: "408-计网", chapter: "Ch03", knowledge_tags: ["ARP"], next_review: "2026-12-14", last_reviewed: "2026-11-30" } },
  { path: "err/net-arp-due.md", title: "ARP-Due", frontmatter: { type: "error_card", subject: "408-计网", chapter: "Ch03", knowledge_tags: ["ARP"], next_review: "2026-11-29" } },
];

const mixPlan = policy.buildDailyErrorReviewPlan(
  mixNodes,
  "2026-11-30",
  policy.resolveStudyProfile({ dailyErrorReviewLimit: 5, maxErrorCardsPerConceptPerDay: 1 }),
);
// 1 card already reviewed today (ARP-Done), so remainingQuota = 5 - 1 = 4; ARP-Due & CIDR-2 are deferred by same-concept dedup!
assert.equal(mixPlan.clearedTodayCount, 1);
assert.equal(mixPlan.remainingQuota, 4);
assert.equal(mixPlan.todayBatch.length, 4);
assert.deepEqual(
  mixPlan.todayBatch.map(c => c.title),
  ["CIDR-1", "Cache-1", "PV-1", "TCP-1"],
  "Round-robin interleaving must rotate across 计网 -> 计组 -> OS -> 计网",
);
assert.equal(mixPlan.sameConceptDeferredCount, 2, "CIDR-2 and ARP-Due (already reviewed ARP today) must defer");
assert.equal(mixPlan.quotaDeferredCount, 2, "Pipe-1 and DNS-1 exceed today's remaining quota=4 and must defer cleanly");
assert.ok(mixPlan.deferred.some(d => d.card.title === "ARP-Due" && d.reason === "same_concept"));
assert.ok(mixPlan.deferred.some(d => d.card.title === "Pipe-1" && d.reason === "daily_quota"));

const unlimitedPlan = policy.buildDailyErrorReviewPlan(
  mixNodes,
  "2026-11-30",
  policy.resolveStudyProfile({ dailyErrorReviewLimit: 0, maxErrorCardsPerConceptPerDay: 0 }),
);
assert.equal(unlimitedPlan.todayBatch.length, 8);
assert.equal(unlimitedPlan.deferred.length, 0);
assert.ok(deckSrc.includes("getDailyErrorReviewPlan") && deckSrc.includes("aos-recall-deferred-panel"));

// 9. Question bank analysis citation linkification & direct lecture slice matching
const rawCitation = "结合板书总结：选 C。\n\n> 视频切片：`王道2027计网习题_P019_计网2.1选择26-28`（帧：`王道2027计网习题_P019_计网2.1选择26-28_seg_005.webp`）· 真题出处：2024-408-T34";
const linkedCitation = qbPolicy.linkifyQuestionAnalysisMarkdown(rawCitation);
assert.ok(linkedCitation.includes("视频切片：[[王道2027计网习题_P019_计网2.1选择26-28]]"));
assert.ok(linkedCitation.includes("帧：[[王道2027计网习题_P019_计网2.1选择26-28_seg_005.webp]]"));
assert.equal(
  qbPolicy.linkifyQuestionAnalysisMarkdown(linkedCitation),
  linkedCitation,
  "linkifyQuestionAnalysisMarkdown must be idempotent for already linked references",
);
assert.equal(
  qbPolicy.extractVideoSliceFromAnalysis(rawCitation),
  "王道2027计网习题_P019_计网2.1选择26-28",
);

const exEntry = ca.buildCourseLectureEntry(
  "01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档/408-计算机网络/王道_2027习题讲解/王道2027计网习题_P019_计网2.1选择26-28.md",
  "01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档",
  { title: "2.1选择26-28", course_series: "王道2027计网习题" },
);
const knEntry = ca.buildCourseLectureEntry(
  "01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档/408-计算机网络/王道_知识点精讲/王道计网精讲_P015_2.1.3_调制与编码.md",
  "01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档",
  { title: "2.1.3_调制与编码", course_series: "王道计网精讲" },
);
const directSliceHit = ca.findLectureForQuestion(
  {
    subject: "408-计网",
    source: "2024-408-T34",
    chapter: "Ch02-物理层",
    title_summary: "数字调制",
    knowledge_tags: ["物理层数字调制"],
    image_paths: [],
    analysis: rawCitation,
  },
  [knEntry, exEntry],
);
assert.equal(directSliceHit?.fileName, "王道2027计网习题_P019_计网2.1选择26-28.md");
assert.ok(qbViewSrc.includes("linkifyQuestionAnalysisMarkdown") && qbViewSrc.includes("attachAnalysisInternalLinkHandlers"));

// 10. Wangdao chapter-section facet extraction, embedded 408 filter & natural section/qNum sorting
const wangdaoItems = [
  qbPolicy.normalizeQuestionItem({ question_id: "W-10", source: "2.10-T2", chapter: "Ch02-物理层", year: 2027, q_num: 2, stem: "s10" }, "王道2027-计网"),
  qbPolicy.normalizeQuestionItem({ question_id: "W-1-10", source: "1.1-T10", chapter: "Ch01-概述", year: 2027, q_num: 10, stem: "s1-10" }, "王道2027-计网"),
  qbPolicy.normalizeQuestionItem({ question_id: "W-1-2", source: "1.1-T2", chapter: "Ch01-概述", year: 2027, q_num: 2, stem: "s1-2" }, "王道2027-计网"),
  qbPolicy.normalizeQuestionItem({ question_id: "W-1-15", source: "1.1-T15（2023-408-T33）", chapter: "Ch01-概述", year: 2023, q_num: 15, stem: "s1-15" }, "王道2027-计网"),
  qbPolicy.normalizeQuestionItem({ question_id: "W-2-1", source: "2.2-T1（2015-408）", chapter: "Ch02-物理层", year: 2015, q_num: 1, stem: "s2-1" }, "王道2027-计网"),
];
const wdFacets = qbPolicy.collectQuestionBankFacets(wangdaoItems, "王道2027-计网习题.json");
assert.equal(wdFacets.isSectionBank, true);
assert.equal(wdFacets.embeddedExamCount, 2);
assert.deepEqual(wdFacets.sections.map(s => s.name), ["1.1", "2.2", "2.10"], "2.2 must precede 2.10 numerically");

const wdSorted = qbPolicy.filterQuestionBankItems(wangdaoItems, {}, { sortMode: "section_asc" });
assert.deepEqual(
  wdSorted.map(q => q.question_id),
  ["W-1-2", "W-1-10", "W-1-15", "W-2-1", "W-10"],
  "Natural sort must place 1.1-T2 before 1.1-T10 and 2.2 before 2.10",
);

const wdSection11 = qbPolicy.filterQuestionBankItems(wangdaoItems, {}, { chapter: "Ch01-概述", section: "1.1", sortMode: "section_asc" });
assert.deepEqual(wdSection11.map(q => q.question_id), ["W-1-2", "W-1-10", "W-1-15"]);

const wdEmbeddedOnly = qbPolicy.filterQuestionBankItems(wangdaoItems, {}, { embeddedExamOnly: true, sortMode: "section_asc" });
assert.deepEqual(wdEmbeddedOnly.map(q => q.question_id), ["W-1-15", "W-2-1"]);

const realExamItems = [
  qbPolicy.normalizeQuestionItem({ question_id: "408-2024-T34", source: "2024-408-T34", chapter: "Ch02-物理层", year: 2024, q_num: 34, stem: "real1" }, "408-计网"),
];
assert.equal(qbPolicy.collectQuestionBankFacets(realExamItems, "408-计网.json").isSectionBank, false);
assert.ok(qbViewSrc.includes("小节筛选") || qbViewSrc.includes("全部小节"));
assert.ok(qbViewSrc.includes("仅看嵌入式 408 真题") && qbViewSrc.includes("小节题号正序"));

// 11. Bidirectional sync via linked_question_ids across 408 real exam <-> Wangdao exercises
const wdLinked = qbPolicy.normalizeQuestionItem({
  question_id: "WD2027-JW-1.1-Q17",
  source: "1.1-T17（2025-408-T33）",
  linked_question_ids: ["408-2025-T33"],
  stem: "linked wd",
}, "王道2027-计网");
const realLinked = qbPolicy.normalizeQuestionItem({
  question_id: "408-2025-T33",
  source: "2025-408-T33",
  linked_question_ids: ["WD2027-JW-1.1-Q17"],
  stem: "linked real",
}, "408-计网");
const sharedRecords = {
  "WD2027-JW-1.1-Q17": {
    status: "errored",
    updated_at: "2026-12-02T03:00:00.000Z",
    last_choice: "B",
    error_card_path: "01_藏经阁/408-计网/2026-12-02_T33.md",
  },
  "408-2025-T33": {
    status: "done",
    updated_at: "2026-12-02T03:20:00.000Z",
    last_choice: "C",
  },
};
const mergedReal = qbPolicy.resolveEffectiveProgressRecord(realLinked, sharedRecords);
assert.equal(mergedReal?.status, "done", "Latest updated_at record must win status across linked pairs");
assert.equal(mergedReal?.last_choice, "C");
assert.equal(mergedReal?.error_card_path, "01_藏经阁/408-计网/2026-12-02_T33.md", "Existing error_card_path on linked partner must stay preserved");
assert.equal(qbPolicy.getQuestionStatus(wdLinked, sharedRecords), "done");
assert.deepEqual(
  qbPolicy.collectLinkedQuestionIds(realLinked),
  ["408-2025-T33", "WD2027-JW-1.1-Q17"],
);
const qbSvcCheck = fs.readFileSync(new URL("../src/aetheric/services/QuestionBankService.ts", import.meta.url), "utf8");
assert.ok(qbSvcCheck.includes("collectLinkedQuestionIds") && qbSvcCheck.includes("resolveEffectiveProgressRecord"));

// 12. Anti-spoiler mode for incomplete options, composite-answer non-auto-fail guard & title TeX cleanup
assert.equal(
  qbPolicy.getChoicePracticeMode({
    q_type: "choice",
    options: { A: "(缺帧未念)", B: "(缺帧未念)", C: "(缺帧未念)", D: "2047" },
    answer: "D",
    knowledge_tags: ["TCP三次握手"],
  }),
  "incomplete_spoiler",
);
assert.equal(
  qbPolicy.getChoicePracticeMode({
    q_type: "choice",
    options: { C: "端口号用于在通信中识别进程" },
    answer: "C",
    knowledge_tags: ["缺选项待补"],
  }),
  "incomplete_spoiler",
);
assert.equal(
  qbPolicy.getChoicePracticeMode({
    q_type: "choice",
    options: { A: "SYN=1", B: "ACK=1", C: "FIN=1", D: "RST=1" },
    answer: "①A; ②C",
    knowledge_tags: ["TCP三次握手"],
  }),
  "composite_or_manual",
);
assert.equal(
  qbPolicy.getChoicePracticeMode({
    q_type: "choice",
    options: { A: "SYN", B: "ACK", C: "FIN", D: "RST" },
    answer: "C",
    knowledge_tags: ["TCP三次握手"],
  }),
  "single_choice",
);
assert.equal(
  qbPolicy.formatPlainQuestionTitle("TCP 在 $40\\text{ Gb/s}$ 的线路上传输数据"),
  "TCP 在 40 Gb/s 的线路上传输数据",
);
assert.ok(qbViewSrc.includes("getChoicePracticeMode") && qbViewSrc.includes("incomplete_spoiler"));


console.log("Study progress & schedule layout contract: all assertions passed");
