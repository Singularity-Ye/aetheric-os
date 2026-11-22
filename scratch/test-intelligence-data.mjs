import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..");
const src = fs.readFileSync(path.join(root, "src/aetheric/IntelligenceData.ts"), "utf8");
const compiled = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

const mod = { exports: {} };
new Function("exports", "module", "require", compiled)(mod.exports, mod, require);

const {
  buildAuthorBuckets,
  collectIntelligenceItems,
  filterIntelligenceItems,
  formatAuthorDisplay,
  groupItemsByTimeBucket,
  parseIntelligenceBriefing,
  resolveAuthorKey,
} = mod.exports;

const now = new Date(2026, 10, 18, 10, 30, 0).getTime();
const fakePlugin = {
  hamasxiangAdapter: {
    getIntelligence: () => [
      {
        id: "d1",
        platform: "x",
        title: "Grok Prompt",
        summary: "事实摘要：拆解了语境隔离。 配图识读：展示了界面截图。 蛤蟆祥研判：很有参考价值。",
        author: "@Pluvio9yte",
        signalLevel: "high",
        confidence: 0.95,
        relevant: true,
        shouldNotify: true,
        tags: ["Grok", "Agent"],
        capturedAt: now - 1000,
        url: "https://x.com/pluvio/1",
      },
    ],
  },
  pathResolver: { getInboxRoot: () => "00_松果池（收件箱）" },
  indexService: {
    listFiles: () => [
      {
        extension: "md",
        path: "00_松果池（收件箱）/X情报/dup.md",
        title: "Grok Prompt",
        frontmatter: { source_platform: "x", url: "https://x.com/pluvio/1", author: "Pluvio9yte" },
        tags: ["Grok"],
        mtime: now - 5000,
      },
      {
        extension: "md",
        path: "00_松果池（收件箱）/微信想法/note1.md",
        title: "工作台优化灵感",
        frontmatter: { source_platform: "wechat", summary: "优化情报页排版" },
        tags: ["工作台"],
        mtime: now - 2 * 86_400_000,
      },
    ],
  },
};

const items = collectIntelligenceItems(fakePlugin, new Set());
assert.equal(items.length, 2, "Should deduplicate matching URL/title between daemon and vault");

const buckets = buildAuthorBuckets(items);
assert.equal(buckets.length, 2);
assert.equal(buckets[0].authorKey, "pluvio9yte");
assert.equal(buckets[0].displayName, "雪踏乌云");

const filtered = filterIntelligenceItems(items, {
  filter: "all",
  platformFilter: "all",
  authorFilter: "pluvio9yte",
  searchQuery: "grok",
});
assert.equal(filtered.length, 1);

const timeGroups = groupItemsByTimeBucket(items, now);
assert.deepEqual(timeGroups.map(g => g.label), ["今天", "近 7 天"]);

const briefing = parseIntelligenceBriefing(items[0].summary);
assert.equal(briefing.fact, "拆解了语境隔离。");
assert.equal(briefing.imageRead, "展示了界面截图。");
assert.equal(briefing.verdict, "很有参考价值。");

const varunKey = resolveAuthorKey("@_mohansolo", "x");
assert.equal(varunKey, "_mohansolo");
assert.deepEqual(formatAuthorDisplay(varunKey, "@_mohansolo"), {
  short: "Varun Mohan",
  full: "Varun Mohan (Antigravity 负责人 @_mohansolo)",
});

console.log("IntelligenceData contract tests passed!");
