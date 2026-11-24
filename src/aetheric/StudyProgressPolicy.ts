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
