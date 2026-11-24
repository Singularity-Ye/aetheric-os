import type { KnowledgeNodeViewModel } from "./types";

export type StudyStageNumber = 1 | 2 | 3 | 4;

export interface StudyStageSpec {
  stage: StudyStageNumber;
  label: string;
  shortLabel: string;
  badge: string;
}

export const STUDY_STAGES: readonly StudyStageSpec[] = [
  { stage: 1, label: "听课过概念", shortLabel: "1 听课", badge: "阶段 1/4 · 听课过概念" },
  { stage: 2, label: "刷完基础题", shortLabel: "2 基础题", badge: "阶段 2/4 · 刷完基础题" },
  { stage: 3, label: "二刷错题", shortLabel: "3 二刷", badge: "阶段 3/4 · 二刷错题" },
  { stage: 4, label: "真题母题过关", shortLabel: "4 真题", badge: "阶段 4/4 · 真题母题过关" },
] as const;

export const GEWUYUAN_ROOT_PATH = "01_藏经阁（知识库）/格物院（课程与学科）";

const STUDY_TAGS = new Set([
  "2028考研",
  "考研",
  "11408",
  "408",
  "数学一",
  "高数",
  "高等数学",
  "线代",
  "线性代数",
  "概率论",
  "数据结构",
  "计组",
  "计算机组成原理",
  "操作系统",
  "计算机网络",
  "格物院",
  "错题",
]);

function normalizeText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function normalizeTag(tag: unknown): string {
  return normalizeText(tag).replace(/^#/, "").toLowerCase();
}

export function isTemplatePath(path: string): boolean {
  return path.includes("/模板/") || path.startsWith("模板/");
}

/**
 * Parse `study_stage` frontmatter (`1..4`, `"1"`, `"2-刷完基础题"`, etc.).
 */
export function parseStudyStage(frontmatter: Record<string, unknown> | undefined): StudyStageNumber | null {
  if (!frontmatter) return null;
  const raw = frontmatter.study_stage;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 4) {
    return raw as StudyStageNumber;
  }
  const text = normalizeText(raw);
  if (!text) return null;
  const match = text.match(/^([1-4])(?:\b|[-_\s·]|$)/);
  if (!match) return null;
  return Number(match[1]) as StudyStageNumber;
}

export function getStudyStageSpec(stage: StudyStageNumber | null): StudyStageSpec | null {
  if (!stage) return null;
  return STUDY_STAGES.find(item => item.stage === stage) ?? null;
}

/**
 * Decide whether a note should automatically surface the 4-stage study progress control.
 */
export function isStudyTrackableNote(
  path: string,
  frontmatter: Record<string, unknown> | undefined,
  tags: readonly string[] = [],
): boolean {
  if (!path || isTemplatePath(path)) return false;
  if (parseStudyStage(frontmatter) !== null) return true;
  if (path.startsWith(`${GEWUYUAN_ROOT_PATH}/`)) return true;
  const fmType = normalizeText(frontmatter?.type).toLowerCase();
  if (fmType === "error_card" || fmType === "mock_exam") return true;
  if (normalizeText(frontmatter?.subject)) return true;
  const fmTags = Array.isArray(frontmatter?.tags) ? frontmatter.tags : [];
  const allTags = [...tags, ...fmTags].map(normalizeTag);
  return allTags.some(tag => STUDY_TAGS.has(tag));
}

export interface ErrorCardSummary {
  path: string;
  title: string;
  subject: string;
  chapter: string;
  source: string;
  errorType: string;
  masteryStatus: string;
  nextReview: string;
  reviewCount: number;
  overdueDays: number;
}

export function isErrorCardFrontmatter(
  frontmatter: Record<string, unknown> | undefined,
  path = "",
): boolean {
  if (!frontmatter || isTemplatePath(path)) return false;
  return normalizeText(frontmatter.type).toLowerCase() === "error_card";
}

function parseIsoDate(dateStr: string): Date | null {
  const match = dateStr.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year
    || parsed.getUTCMonth() !== month - 1
    || parsed.getUTCDate() !== day
  ) {
    return null;
  }
  return parsed;
}

export function addDaysToIsoDate(dateStr: string, days: number): string {
  const base = parseIsoDate(dateStr) ?? new Date();
  const next = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + days));
  const y = String(next.getUTCFullYear()).padStart(4, "0");
  const m = String(next.getUTCMonth() + 1).padStart(2, "0");
  const d = String(next.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function diffDaysBetweenIsoDates(laterDate: string, earlierDate: string): number {
  const later = parseIsoDate(laterDate);
  const earlier = parseIsoDate(earlierDate);
  if (!later || !earlier) return 0;
  return Math.round((later.getTime() - earlier.getTime()) / 86_400_000);
}

export function isErrorCardDue(
  frontmatter: Record<string, unknown> | undefined,
  todayDateStr: string,
  path = "",
): boolean {
  if (!isErrorCardFrontmatter(frontmatter, path)) return false;
  const masteryStatus = normalizeText(frontmatter?.mastery_status) || "待二刷";
  if (masteryStatus === "已掌握") return false;
  const nextReview = normalizeText(frontmatter?.next_review);
  if (!nextReview) return true;
  if (!parseIsoDate(nextReview)) return false;
  return nextReview <= todayDateStr;
}

export function toErrorCardSummary(
  node: Pick<KnowledgeNodeViewModel, "path" | "title" | "frontmatter">,
  todayDateStr: string,
): ErrorCardSummary {
  const fm = node.frontmatter ?? {};
  const nextReview = normalizeText(fm.next_review);
  const countRaw = Number(fm.review_count);
  const reviewCount = Number.isFinite(countRaw) && countRaw >= 0 ? Math.floor(countRaw) : 0;
  const overdueDays = nextReview && parseIsoDate(nextReview)
    ? Math.max(0, diffDaysBetweenIsoDates(todayDateStr, nextReview))
    : 0;
  return {
    path: node.path,
    title: node.title,
    subject: normalizeText(fm.subject) || "未分科",
    chapter: normalizeText(fm.chapter),
    source: normalizeText(fm.source),
    errorType: normalizeText(fm.error_type),
    masteryStatus: normalizeText(fm.mastery_status) || "待二刷",
    nextReview,
    reviewCount,
    overdueDays,
  };
}

/**
 * Filter & prioritize due error cards: explicit overdue/today dates first (oldest first),
 * undated active cards next, fewer review rounds first, then title.
 */
export function selectDueErrorCards(
  nodes: readonly Pick<KnowledgeNodeViewModel, "path" | "title" | "frontmatter">[],
  todayDateStr: string,
): ErrorCardSummary[] {
  return nodes
    .filter(node => isErrorCardDue(node.frontmatter, todayDateStr, node.path))
    .map(node => toErrorCardSummary(node, todayDateStr))
    .sort((left, right) => {
      if (Boolean(left.nextReview) !== Boolean(right.nextReview)) {
        return left.nextReview ? -1 : 1;
      }
      if (left.nextReview !== right.nextReview) {
        return left.nextReview.localeCompare(right.nextReview);
      }
      if (left.reviewCount !== right.reviewCount) {
        return left.reviewCount - right.reviewCount;
      }
      return left.title.localeCompare(right.title, "zh-CN");
    });
}

export interface ErrorReviewProgression {
  review_count: number;
  mastery_status: "待二刷" | "待三刷" | "已掌握";
  next_review: string | null;
  last_reviewed: string;
  interval_days: number | null;
}

const ERROR_REVIEW_INTERVALS_DAYS = [2, 5, 12] as const;

export type ErrorReviewDecision = "again" | "normal" | "mastered";

export interface ErrorCardRecallSections {
  promptMarkdown: string;
  maskedPromptMarkdown: string;
  mistakeHintsMarkdown: string;
  answerMarkdown: string;
  hasExplicitAnswerSection: boolean;
  hasMistakeHints: boolean;
}

const ANSWER_H2_PATTERN = /^(?:[二三四五六七八九2-9][、.\s]|核心解析|解析|参考答案|标准答案|答案|正确推导|一题通法|避坑|复盘|总结|拓展)/;
const PROMPT_MISTAKE_LINE_PATTERN = /^(\s*[-*+]\s+\*\*(?:当时直觉|当时卡点|当时错解|我的错解|当时思路|错因记录)\*\*[：:].*)$/;

function stripOptionalHeaderAndCallout(lines: string[]): string[] {
  let cursor = 0;
  while (cursor < lines.length && !lines[cursor].trim()) cursor += 1;
  if (cursor < lines.length && /^#\s+/.test(lines[cursor])) {
    cursor += 1;
    while (cursor < lines.length && !lines[cursor].trim()) cursor += 1;
  }
  if (cursor < lines.length && /^>\s*\[![^\]]+\]/.test(lines[cursor])) {
    cursor += 1;
    while (cursor < lines.length && /^>/.test(lines[cursor].trimStart())) {
      cursor += 1;
    }
    while (cursor < lines.length && !lines[cursor].trim()) cursor += 1;
  }
  return lines.slice(cursor);
}

function splitMistakeHintsFromPrompt(promptMarkdown: string): {
  maskedPromptMarkdown: string;
  mistakeHintsMarkdown: string;
  hasMistakeHints: boolean;
} {
  const lines = promptMarkdown.split("\n");
  const cleanLines: string[] = [];
  const hintLines: string[] = [];
  let inCodeFence = false;
  let capturingIndentedChildren = false;
  let parentIndent = 0;

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      capturingIndentedChildren = false;
      cleanLines.push(line);
      continue;
    }
    if (!inCodeFence) {
      if (capturingIndentedChildren) {
        const trimmed = line.trim();
        const leadingSpaces = line.length - line.trimStart().length;
        if (trimmed && leadingSpaces > parentIndent) {
          hintLines.push(line.trimStart());
          continue;
        }
        capturingIndentedChildren = false;
      }
      const match = line.match(PROMPT_MISTAKE_LINE_PATTERN);
      if (match) {
        parentIndent = line.length - line.trimStart().length;
        hintLines.push(line.trimStart());
        capturingIndentedChildren = true;
        continue;
      }
    }
    cleanLines.push(line);
  }

  const maskedPromptMarkdown = cleanLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const mistakeHintsMarkdown = hintLines.join("\n").trim();
  if (!mistakeHintsMarkdown || !maskedPromptMarkdown) {
    return {
      maskedPromptMarkdown: promptMarkdown.trim(),
      mistakeHintsMarkdown: "",
      hasMistakeHints: false,
    };
  }
  return {
    maskedPromptMarkdown,
    mistakeHintsMarkdown,
    hasMistakeHints: true,
  };
}

/**
 * Split an error-card note into blind-recall prompt vs. hidden answer/takeaway sections.
 */
export function splitErrorCardRecallSections(rawMarkdown: string): ErrorCardRecallSections {
  const normalized = rawMarkdown.replace(/\r\n/g, "\n");
  const withoutFrontmatter = normalized.replace(/^---\n[\s\S]*?\n---\n?/, "");
  const allLines = withoutFrontmatter.split("\n");

  const h2Entries: Array<{ lineIndex: number; title: string }> = [];
  let inCodeFence = false;
  for (let i = 0; i < allLines.length; i += 1) {
    const line = allLines[i];
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    const match = line.match(/^##\s+(.+)$/);
    if (match) {
      h2Entries.push({ lineIndex: i, title: match[1].trim() });
    }
  }

  if (!h2Entries.length) {
    const body = stripOptionalHeaderAndCallout(allLines).join("\n").trim();
    const { maskedPromptMarkdown, mistakeHintsMarkdown, hasMistakeHints } = splitMistakeHintsFromPrompt(body);
    return {
      promptMarkdown: body,
      maskedPromptMarkdown,
      mistakeHintsMarkdown,
      answerMarkdown: "",
      hasExplicitAnswerSection: false,
      hasMistakeHints,
    };
  }

  const matchedAnswer = h2Entries.find(entry => ANSWER_H2_PATTERN.test(entry.title));
  const answerEntry = matchedAnswer ?? (h2Entries.length >= 2 ? h2Entries[1] : undefined);
  const promptEndIndex = answerEntry ? answerEntry.lineIndex : allLines.length;
  const promptLines = stripOptionalHeaderAndCallout(allLines.slice(0, promptEndIndex));
  const promptMarkdown = promptLines.join("\n").trim();
  const answerMarkdown = answerEntry ? allLines.slice(answerEntry.lineIndex).join("\n").trim() : "";
  const { maskedPromptMarkdown, mistakeHintsMarkdown, hasMistakeHints } = splitMistakeHintsFromPrompt(promptMarkdown);

  return {
    promptMarkdown,
    maskedPromptMarkdown,
    mistakeHintsMarkdown,
    answerMarkdown,
    hasExplicitAnswerSection: Boolean(answerMarkdown),
    hasMistakeHints,
  };
}

/**
 * Advance error card review state along `+2d -> +5d -> +12d -> 已掌握`.
 */
export function computeNextErrorReviewState(
  frontmatter: Record<string, unknown> | undefined,
  todayDateStr: string,
): ErrorReviewProgression {
  const countRaw = Number(frontmatter?.review_count);
  const currentCount = Number.isFinite(countRaw) && countRaw >= 0 ? Math.floor(countRaw) : 0;
  const nextCount = currentCount + 1;

  if (currentCount < ERROR_REVIEW_INTERVALS_DAYS.length) {
    const intervalDays = ERROR_REVIEW_INTERVALS_DAYS[currentCount];
    return {
      review_count: nextCount,
      mastery_status: currentCount === 0 ? "待二刷" : "待三刷",
      next_review: addDaysToIsoDate(todayDateStr, intervalDays),
      last_reviewed: todayDateStr,
      interval_days: intervalDays,
    };
  }

  return {
    review_count: nextCount,
    mastery_status: "已掌握",
    next_review: null,
    last_reviewed: todayDateStr,
    interval_days: null,
  };
}

/**
 * Compute next review state for blind-recall grading (`again` / `normal` / `mastered`).
 */
export function computeErrorReviewDecision(
  frontmatter: Record<string, unknown> | undefined,
  todayDateStr: string,
  decision: ErrorReviewDecision,
): ErrorReviewProgression {
  if (decision === "again") {
    return {
      review_count: 0,
      mastery_status: "待二刷",
      next_review: addDaysToIsoDate(todayDateStr, 1),
      last_reviewed: todayDateStr,
      interval_days: 1,
    };
  }
  if (decision === "mastered") {
    const countRaw = Number(frontmatter?.review_count);
    const currentCount = Number.isFinite(countRaw) && countRaw >= 0 ? Math.floor(countRaw) : 0;
    return {
      review_count: currentCount + 1,
      mastery_status: "已掌握",
      next_review: null,
      last_reviewed: todayDateStr,
      interval_days: null,
    };
  }
  return computeNextErrorReviewState(frontmatter, todayDateStr);
}

const HUB_EXCLUDED_EXACT_NAMES = new Set([
  "2028考研总控台",
  "格物院_索引",
  "格物院总览",
  "丹炉间总览",
  "00_松果池（收件箱）",
  "01_藏经阁（知识库）",
  "02_丹炉间（项目区）",
  "03_生活簿（生活区）",
]);

const HUB_EXCLUDED_BASENAME_PATTERN = /^(?:00_|模板_)|(?:总控台|总览|主导图|路线图|快速通关地图|_索引|随堂测验|全真精解|摸底测验|模考复盘)$/i;
const HUB_EXCLUDED_ROLES = new Set(["hub", "moc", "index", "roadmap", "quiz", "error_card", "mock_exam"]);
const MARKDOWN_EXT_PATTERN = /\.(?:md|markdown)$/i;
const HAS_EXTENSION_PATTERN = /\.[a-z0-9]{1,8}$/i;

function extractTargetBasename(target: string): string {
  const cleaned = target.trim().replace(/\\/g, "/").split("#")[0].split("|")[0].trim();
  const tail = cleaned.includes("/") ? cleaned.slice(cleaned.lastIndexOf("/") + 1) : cleaned;
  return tail.replace(MARKDOWN_EXT_PATTERN, "").trim();
}

/**
 * Hub/MOC/index/quiz/asset whitelist filter for concept hotspot aggregation.
 * Hub notes (like [[2028考研总控台]]) stay visible in Obsidian & graph lenses,
 * and are excluded only when ranking pure atomic weak-concept hotspots.
 */
export function isStudyConceptHubExcluded(
  targetPathOrTitle: string,
  targetFrontmatter?: Record<string, unknown>,
): boolean {
  const raw = targetPathOrTitle.trim().replace(/\\/g, "/");
  if (!raw) return true;
  if (isTemplatePath(raw)) return true;

  const cleanNoAnchor = raw.split("#")[0].split("|")[0].trim();
  if (HAS_EXTENSION_PATTERN.test(cleanNoAnchor) && !MARKDOWN_EXT_PATTERN.test(cleanNoAnchor)) {
    return true;
  }

  const basename = extractTargetBasename(cleanNoAnchor);
  if (!basename) return true;
  if (HUB_EXCLUDED_EXACT_NAMES.has(basename)) return true;
  if (HUB_EXCLUDED_BASENAME_PATTERN.test(basename)) return true;

  const fmType = normalizeText(targetFrontmatter?.type).toLowerCase();
  const fmRole = normalizeText(targetFrontmatter?.role).toLowerCase();
  if (HUB_EXCLUDED_ROLES.has(fmType) || HUB_EXCLUDED_ROLES.has(fmRole)) return true;

  return false;
}

export interface ConceptTargetRef {
  title: string;
  path: string | null;
  frontmatter?: Record<string, unknown>;
}

export interface ErrorCardConceptLinkInput {
  cardPath: string;
  subject: string;
  masteryStatus: string;
  isDue: boolean;
  targets: ConceptTargetRef[];
}

export interface WeakConceptHotspot {
  key: string;
  title: string;
  path: string | null;
  resolved: boolean;
  errorCount: number;
  dueCount: number;
  subjects: string[];
  errorCardPaths: string[];
}

/**
 * Aggregate atomic weak-concept hotspots from active error cards while filtering
 * out MOC hubs, index pages, quiz papers, and binary attachments.
 */
export function aggregateWeakConceptHotspots(
  records: readonly ErrorCardConceptLinkInput[],
  limit = 10,
): WeakConceptHotspot[] {
  const buckets = new Map<string, {
    key: string;
    title: string;
    path: string | null;
    resolved: boolean;
    cardPaths: Set<string>;
    dueCardPaths: Set<string>;
    subjects: Set<string>;
  }>();

  for (const record of records) {
    if (normalizeText(record.masteryStatus) === "已掌握") continue;
    const seenKeysInCard = new Set<string>();

    for (const target of record.targets) {
      const targetId = target.path || target.title;
      if (isStudyConceptHubExcluded(targetId, target.frontmatter)) continue;

      const title = extractTargetBasename(target.title || targetId);
      if (!title) continue;
      const key = target.path ? `path:${target.path}` : `title:${title.toLowerCase()}`;
      if (seenKeysInCard.has(key)) continue;
      seenKeysInCard.add(key);

      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          key,
          title,
          path: target.path,
          resolved: Boolean(target.path),
          cardPaths: new Set<string>(),
          dueCardPaths: new Set<string>(),
          subjects: new Set<string>(),
        };
        buckets.set(key, bucket);
      }
      bucket.cardPaths.add(record.cardPath);
      if (record.isDue) bucket.dueCardPaths.add(record.cardPath);
      if (record.subject) bucket.subjects.add(record.subject);
    }
  }

  return [...buckets.values()]
    .map(bucket => ({
      key: bucket.key,
      title: bucket.title,
      path: bucket.path,
      resolved: bucket.resolved,
      errorCount: bucket.cardPaths.size,
      dueCount: bucket.dueCardPaths.size,
      subjects: [...bucket.subjects],
      errorCardPaths: [...bucket.cardPaths],
    }))
    .sort((left, right) => {
      if (left.errorCount !== right.errorCount) return right.errorCount - left.errorCount;
      if (left.dueCount !== right.dueCount) return right.dueCount - left.dueCount;
      if (left.resolved !== right.resolved) return left.resolved ? -1 : 1;
      return left.title.localeCompare(right.title, "zh-CN");
    })
    .slice(0, Math.max(0, limit));
}
