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
export const ARCHIVE_RAW_ROOT_PATH = "01_藏经阁（知识库）/archive_raw（原始证据库）";
export const DEFAULT_QUESTION_BANK_PATH = ".scriptorium-bank/2028考研题库";
export const DEFAULT_ERROR_CARDS_ROOT_PATH = "01_藏经阁（知识库）/格物院（课程与学科）/2028考研/错题库";
export const DEFAULT_COURSE_ARCHIVE_ROOT_PATH = "01_藏经阁（知识库）/archive_raw（原始证据库）/网课原档";

export interface StudyProfileConfig {
  /** Vault-relative folder scanned for subject study notes & 4-stage progress. */
  studyRootPath: string;
  /** Vault-relative cold storage folder (hidden dot-dir recommended) for JSON question bank. */
  questionBankPath: string;
  /** Vault-relative root folder where exported error cards are organized by `error_folder`. */
  errorCardsRootPath: string;
  /** Vault-relative root folder for archived lecture transcripts/frames (leave empty to hide tab). */
  courseArchiveRootPath: string;
  /** Tags that automatically enable 4-stage tracking outside studyRootPath. */
  studyTags: string[];
  /** Exact hub/MOC basenames excluded from weak-concept hotspot aggregation. */
  excludedHubNames: string[];
  /** Spaced repetition day intervals before advancing to mastered. */
  reviewIntervalsDays: number[];
  /** Soft cap on due error cards surfaced in today's blind-recall basket (0 = unlimited). */
  dailyErrorReviewLimit: number;
  /** Max error cards per (subject, primaryConcept) per day (0 = unlimited). */
  maxErrorCardsPerConceptPerDay: number;
}

export type StudyActiveTab = "error_review" | "question_bank" | "course_archive" | "progress";

export type QuestionBankSortModeSetting = "default" | "section_asc" | "unseen_first" | "errored_first";

export interface StudyQuestionBankSessionState {
  activeSubjectFile: string;
  selectedQuestionId: string;
  status: "all" | "unseen" | "done" | "errored";
  year: number | "all";
  chapter: string;
  section: string;
  embeddedExamOnly: boolean;
  knowledgeTag: string;
  query: string;
  sortMode: QuestionBankSortModeSetting;
  listLimit: number;
  listScrollTop: number;
}

export interface StudyErrorRecallSessionState {
  mode: "list" | "recall";
  subjectFilter: string;
  currentCardPath: string;
}

export interface StudyCourseArchiveSessionState {
  selectedSubjectDir: string;
  seriesFilter: "all" | "knowledge" | "exercise";
  selectedNotePath: string;
  query: string;
  listScrollTop: number;
  readerScrollTop: number;
}

export interface StudySessionState {
  activeTab: StudyActiveTab;
  questionBank: StudyQuestionBankSessionState;
  errorRecall: StudyErrorRecallSessionState;
  courseArchive: StudyCourseArchiveSessionState;
}

export const DEFAULT_STUDY_SESSION_STATE: StudySessionState = {
  activeTab: "error_review",
  questionBank: {
    activeSubjectFile: "",
    selectedQuestionId: "",
    status: "all",
    year: "all",
    chapter: "全部",
    section: "全部",
    embeddedExamOnly: false,
    knowledgeTag: "全部",
    query: "",
    sortMode: "default",
    listLimit: 60,
    listScrollTop: 0,
  },
  errorRecall: {
    mode: "list",
    subjectFilter: "全部",
    currentCardPath: "",
  },
  courseArchive: {
    selectedSubjectDir: "",
    seriesFilter: "all",
    selectedNotePath: "",
    query: "",
    listScrollTop: 0,
    readerScrollTop: 0,
  },
};

export const DEFAULT_STUDY_PROFILE: StudyProfileConfig = {
  studyRootPath: GEWUYUAN_ROOT_PATH,
  questionBankPath: DEFAULT_QUESTION_BANK_PATH,
  errorCardsRootPath: DEFAULT_ERROR_CARDS_ROOT_PATH,
  courseArchiveRootPath: DEFAULT_COURSE_ARCHIVE_ROOT_PATH,
  studyTags: [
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
  ],
  excludedHubNames: [
    "2028考研总控台",
    "格物院_索引",
    "格物院总览",
    "丹炉间总览",
    "00_松果池（收件箱）",
    "01_藏经阁（知识库）",
    "02_丹炉间（项目区）",
    "03_生活簿（生活区）",
  ],
  reviewIntervalsDays: [14, 30],
  dailyErrorReviewLimit: 5,
  maxErrorCardsPerConceptPerDay: 1,
};

function nonNegativeOptionalInt(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === "") return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.floor(num);
}

export function resolveStudyProfile(override?: Partial<StudyProfileConfig> | null): StudyProfileConfig {
  const root = normalizeText(override?.studyRootPath).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const hasBankOverride = typeof override?.questionBankPath === "string";
  const bankPath = hasBankOverride
    ? normalizeText(override?.questionBankPath).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
    : DEFAULT_STUDY_PROFILE.questionBankPath;
  const errorRoot = normalizeText(override?.errorCardsRootPath).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const hasArchiveOverride = typeof override?.courseArchiveRootPath === "string";
  const courseArchiveRootPath = hasArchiveOverride
    ? normalizeText(override?.courseArchiveRootPath).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
    : DEFAULT_STUDY_PROFILE.courseArchiveRootPath;
  const studyTags = Array.isArray(override?.studyTags) && override.studyTags.length > 0
    ? override.studyTags.map(v => normalizeText(v)).filter(Boolean)
    : [...DEFAULT_STUDY_PROFILE.studyTags];
  const excludedHubNames = Array.isArray(override?.excludedHubNames) && override.excludedHubNames.length > 0
    ? override.excludedHubNames.map(v => normalizeText(v)).filter(Boolean)
    : [...DEFAULT_STUDY_PROFILE.excludedHubNames];
  const reviewIntervalsDays = Array.isArray(override?.reviewIntervalsDays) && override.reviewIntervalsDays.length > 0
    ? override.reviewIntervalsDays.map(n => Math.max(1, Math.floor(Number(n)))).filter(n => Number.isFinite(n) && n > 0)
    : [...DEFAULT_STUDY_PROFILE.reviewIntervalsDays];
  return {
    studyRootPath: root || DEFAULT_STUDY_PROFILE.studyRootPath,
    questionBankPath: bankPath,
    errorCardsRootPath: errorRoot || DEFAULT_STUDY_PROFILE.errorCardsRootPath,
    courseArchiveRootPath,
    studyTags,
    excludedHubNames,
    reviewIntervalsDays: reviewIntervalsDays.length > 0 ? reviewIntervalsDays : [...DEFAULT_STUDY_PROFILE.reviewIntervalsDays],
    dailyErrorReviewLimit: nonNegativeOptionalInt(
      override?.dailyErrorReviewLimit,
      DEFAULT_STUDY_PROFILE.dailyErrorReviewLimit,
    ),
    maxErrorCardsPerConceptPerDay: nonNegativeOptionalInt(
      override?.maxErrorCardsPerConceptPerDay,
      DEFAULT_STUDY_PROFILE.maxErrorCardsPerConceptPerDay,
    ),
  };
}

function nonNegativeInt(value: unknown, fallback = 0): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.floor(num);
}

/** Normalize persisted study tab/filter/scroll session memory cleanly across reloads. */
export function normalizeStudySessionState(raw?: Partial<StudySessionState> | null): StudySessionState {
  const obj = raw && typeof raw === "object" ? raw : {};
  const tabRaw = normalizeText(obj.activeTab);
  const activeTab: StudyActiveTab =
    tabRaw === "question_bank" || tabRaw === "course_archive" || tabRaw === "progress" || tabRaw === "error_review"
      ? tabRaw
      : DEFAULT_STUDY_SESSION_STATE.activeTab;

  const qbRaw = (obj.questionBank && typeof obj.questionBank === "object" ? obj.questionBank : {}) as Partial<StudyQuestionBankSessionState>;
  const qbStatus = normalizeText(qbRaw.status);
  const qbSort = normalizeText(qbRaw.sortMode);
  const qbYear = qbRaw.year === "all" || qbRaw.year === undefined || qbRaw.year === null
    ? "all"
    : (nonNegativeInt(qbRaw.year, 0) > 0 ? nonNegativeInt(qbRaw.year, 0) : "all");

  const erRaw = (obj.errorRecall && typeof obj.errorRecall === "object" ? obj.errorRecall : {}) as Partial<StudyErrorRecallSessionState>;
  const caRaw = (obj.courseArchive && typeof obj.courseArchive === "object" ? obj.courseArchive : {}) as Partial<StudyCourseArchiveSessionState>;
  const caSeries = normalizeText(caRaw.seriesFilter);

  return {
    activeTab,
    questionBank: {
      activeSubjectFile: normalizeText(qbRaw.activeSubjectFile),
      selectedQuestionId: normalizeText(qbRaw.selectedQuestionId),
      status: qbStatus === "unseen" || qbStatus === "done" || qbStatus === "errored" ? qbStatus : "all",
      year: qbYear,
      chapter: normalizeText(qbRaw.chapter) || "全部",
      section: normalizeText(qbRaw.section) || "全部",
      embeddedExamOnly: qbRaw.embeddedExamOnly === true,
      knowledgeTag: normalizeText(qbRaw.knowledgeTag) || "全部",
      query: typeof qbRaw.query === "string" ? qbRaw.query : "",
      sortMode: qbSort === "section_asc" || qbSort === "unseen_first" || qbSort === "errored_first" ? qbSort : "default",
      listLimit: Math.max(60, nonNegativeInt(qbRaw.listLimit, 60)),
      listScrollTop: nonNegativeInt(qbRaw.listScrollTop, 0),
    },
    errorRecall: {
      mode: erRaw.mode === "recall" ? "recall" : "list",
      subjectFilter: normalizeText(erRaw.subjectFilter) || "全部",
      currentCardPath: normalizeText(erRaw.currentCardPath).replace(/\\/g, "/"),
    },
    courseArchive: {
      selectedSubjectDir: normalizeText(caRaw.selectedSubjectDir),
      seriesFilter: caSeries === "knowledge" || caSeries === "exercise" ? caSeries : "all",
      selectedNotePath: normalizeText(caRaw.selectedNotePath).replace(/\\/g, "/"),
      query: typeof caRaw.query === "string" ? caRaw.query : "",
      listScrollTop: nonNegativeInt(caRaw.listScrollTop, 0),
      readerScrollTop: nonNegativeInt(caRaw.readerScrollTop, 0),
    },
  };
}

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

export function isArchiveRawPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+/, "");
  return (
    normalized === ARCHIVE_RAW_ROOT_PATH
    || normalized.startsWith(`${ARCHIVE_RAW_ROOT_PATH}/`)
    || normalized.includes("/archive_raw（原始证据库）/")
    || normalized.startsWith("archive_raw（原始证据库）/")
  );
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
  profile: StudyProfileConfig = DEFAULT_STUDY_PROFILE,
): boolean {
  if (!path || isTemplatePath(path)) return false;
  if (parseStudyStage(frontmatter) !== null) return true;
  if (isArchiveRawPath(path)) return false;
  if (profile.studyRootPath && path.startsWith(`${profile.studyRootPath}/`)) return true;
  const fmType = normalizeText(frontmatter?.type).toLowerCase();
  if (fmType === "error_card" || fmType === "mock_exam") return true;
  if (normalizeText(frontmatter?.subject)) return true;
  const tagSet = new Set(profile.studyTags.map(normalizeTag));
  const fmTags = Array.isArray(frontmatter?.tags) ? frontmatter.tags : [];
  const allTags = [...tags, ...fmTags].map(normalizeTag);
  return allTags.some(tag => tagSet.has(tag));
}

export interface ErrorCardSummary {
  path: string;
  title: string;
  subject: string;
  chapter: string;
  primaryConcept: string;
  conceptTags: string[];
  source: string;
  errorType: string;
  masteryStatus: string;
  nextReview: string;
  reviewCount: number;
  overdueDays: number;
}

function normalizeConceptTagList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map(item => normalizeText(item)).filter(Boolean);
  }
  const str = normalizeText(raw);
  if (!str) return [];
  return str.split(/[,，]/).map(item => item.trim()).filter(Boolean);
}

/**
 * Resolve the primary concept label used for same-day same-concept deduplication:
 * 1) frontmatter `knowledge_tags[0]`, 2) first atomic `[[wikilink]]` concept,
 * 3) `chapter`, 4) file basename.
 */
export function resolveErrorCardPrimaryConcept(
  frontmatter: Record<string, unknown> | undefined,
  chapter: string,
  path: string,
  atomicConceptTitles: readonly string[] = [],
): { primaryConcept: string; conceptKey: string; conceptTags: string[] } {
  const fmTags = normalizeConceptTagList(frontmatter?.knowledge_tags);
  const atomic = atomicConceptTitles.map(item => normalizeText(item)).filter(Boolean);
  const conceptTags = fmTags.length > 0 ? fmTags : atomic;
  const fallbackName = path.split("/").pop()?.replace(/\.md$/i, "").trim() || path;
  const primaryConcept = conceptTags[0] || normalizeText(chapter) || fallbackName;
  return {
    primaryConcept,
    conceptKey: primaryConcept.toLowerCase(),
    conceptTags,
  };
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
  atomicConceptTitles: readonly string[] = [],
): ErrorCardSummary {
  const fm = node.frontmatter ?? {};
  const chapter = normalizeText(fm.chapter);
  const nextReview = normalizeText(fm.next_review);
  const countRaw = Number(fm.review_count);
  const reviewCount = Number.isFinite(countRaw) && countRaw >= 0 ? Math.floor(countRaw) : 0;
  const overdueDays = nextReview && parseIsoDate(nextReview)
    ? Math.max(0, diffDaysBetweenIsoDates(todayDateStr, nextReview))
    : 0;
  const { primaryConcept, conceptTags } = resolveErrorCardPrimaryConcept(fm, chapter, node.path, atomicConceptTitles);
  return {
    path: node.path,
    title: node.title,
    subject: normalizeText(fm.subject) || "未分科",
    chapter,
    primaryConcept,
    conceptTags,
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
  resolveAtomicConceptTitles?: (path: string) => readonly string[],
): ErrorCardSummary[] {
  return nodes
    .filter(node => isErrorCardDue(node.frontmatter, todayDateStr, node.path))
    .map(node => toErrorCardSummary(node, todayDateStr, resolveAtomicConceptTitles?.(node.path) ?? []))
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

export interface DeferredErrorCard {
  card: ErrorCardSummary;
  reason: "daily_quota" | "same_concept";
  reasonLabel: string;
}

export interface DailyErrorReviewPlan {
  todayBatch: ErrorCardSummary[];
  deferred: DeferredErrorCard[];
  totalDueCount: number;
  clearedTodayCount: number;
  dailyLimit: number;
  remainingQuota: number;
  sameConceptDeferredCount: number;
  quotaDeferredCount: number;
}

/**
 * Plan today's anti-avalanche blind-recall basket:
 * 1) Deduplicate within each (subject, primaryConcept) up to `maxErrorCardsPerConceptPerDay`
 *    (counting cards already reviewed today so refreshing does not sneak in duplicates).
 * 2) Interleave across subjects in round-robin order so today's basket mixes disciplines.
 * 3) Cap today's remaining basket at `dailyErrorReviewLimit - clearedTodayCount` (when limit > 0),
 *    preserving deferred cards in a transparent backlog without mutating their `next_review`.
 */
export function planDailyErrorReviewQueue(
  dueCards: readonly ErrorCardSummary[],
  todayClearedCards: readonly Pick<ErrorCardSummary, "subject" | "primaryConcept">[] = [],
  profile: StudyProfileConfig = DEFAULT_STUDY_PROFILE,
): DailyErrorReviewPlan {
  const dailyLimit = Math.max(0, Math.floor(profile.dailyErrorReviewLimit));
  const maxPerConcept = Math.max(0, Math.floor(profile.maxErrorCardsPerConceptPerDay));
  const clearedTodayCount = todayClearedCards.length;
  const remainingQuota = dailyLimit > 0 ? Math.max(0, dailyLimit - clearedTodayCount) : dueCards.length;

  const conceptCounts = new Map<string, number>();
  for (const cleared of todayClearedCards) {
    const key = `${cleared.subject}::${normalizeText(cleared.primaryConcept).toLowerCase()}`;
    conceptCounts.set(key, (conceptCounts.get(key) ?? 0) + 1);
  }

  const subjectBuckets = new Map<string, ErrorCardSummary[]>();
  const sameConceptDeferred: DeferredErrorCard[] = [];

  for (const card of dueCards) {
    const conceptKey = `${card.subject}::${normalizeText(card.primaryConcept).toLowerCase()}`;
    const used = conceptCounts.get(conceptKey) ?? 0;
    if (maxPerConcept > 0 && used >= maxPerConcept) {
      sameConceptDeferred.push({
        card,
        reason: "same_concept",
        reasonLabel: "同考点顺延",
      });
      continue;
    }
    conceptCounts.set(conceptKey, used + 1);
    let bucket = subjectBuckets.get(card.subject);
    if (!bucket) {
      bucket = [];
      subjectBuckets.set(card.subject, bucket);
    }
    bucket.push(card);
  }

  const queues = [...subjectBuckets.values()];
  const todayBatch: ErrorCardSummary[] = [];
  const quotaDeferred: DeferredErrorCard[] = [];

  let cursor = 0;
  let pickedAny = true;
  while (pickedAny) {
    pickedAny = false;
    for (const queue of queues) {
      if (cursor >= queue.length) continue;
      pickedAny = true;
      const card = queue[cursor];
      if (todayBatch.length < remainingQuota) {
        todayBatch.push(card);
      } else {
        quotaDeferred.push({
          card,
          reason: "daily_quota",
          reasonLabel: "超日配额顺延",
        });
      }
    }
    cursor += 1;
  }

  return {
    todayBatch,
    deferred: [...quotaDeferred, ...sameConceptDeferred],
    totalDueCount: dueCards.length,
    clearedTodayCount,
    dailyLimit,
    remainingQuota,
    sameConceptDeferredCount: sameConceptDeferred.length,
    quotaDeferredCount: quotaDeferred.length,
  };
}

/**
 * Convenience helper to compute today's interleaved plan directly from Vault index nodes.
 */
export function buildDailyErrorReviewPlan(
  nodes: readonly Pick<KnowledgeNodeViewModel, "path" | "title" | "frontmatter">[],
  todayDateStr: string,
  profile: StudyProfileConfig = DEFAULT_STUDY_PROFILE,
  resolveAtomicConceptTitles?: (path: string) => readonly string[],
): DailyErrorReviewPlan {
  const dueCards = selectDueErrorCards(nodes, todayDateStr, resolveAtomicConceptTitles);
  const todayClearedCards: ErrorCardSummary[] = [];
  for (const node of nodes) {
    const fm = node.frontmatter;
    if (!isErrorCardFrontmatter(fm, node.path)) continue;
    if (isErrorCardDue(fm, todayDateStr, node.path)) continue;
    if (normalizeText(fm?.last_reviewed) === todayDateStr) {
      todayClearedCards.push(toErrorCardSummary(node, todayDateStr, resolveAtomicConceptTitles?.(node.path) ?? []));
    }
  }
  return planDailyErrorReviewQueue(dueCards, todayClearedCards, profile);
}

export interface ErrorReviewProgression {
  review_count: number;
  mastery_status: "待二刷" | "待三刷" | "已掌握";
  next_review: string | null;
  last_reviewed: string;
  interval_days: number | null;
}

const ERROR_REVIEW_INTERVALS_DAYS = [14, 30] as const;

export type ErrorReviewDecision = "again" | "normal" | "mastered";

export type ErrorSubjectTone = "net" | "arch" | "os" | "ds" | "math" | "general";

export interface ErrorCardRecallSections {
  promptMarkdown: string;
  maskedPromptMarkdown: string;
  mistakeHintsMarkdown: string;
  answerMarkdown: string;
  derivationMarkdown: string;
  takeawayItems: Array<{ text: string; checked: boolean; lineIndexInFile?: number }>;
  hasExplicitAnswerSection: boolean;
  hasMistakeHints: boolean;
}

export interface TodayErrorProgress {
  clearedCount: number;
  dueCount: number;
  totalCount: number;
  totalBacklogCount?: number;
}

/**
 * Strip `错题｜`, `YYYY-MM-DD_`, and redundant `408-计网_` filename prefixes for compact UI cards.
 */
export function formatCompactErrorCardTitle(rawTitle: string, subject = ""): string {
  let text = rawTitle.trim().replace(/^错题[｜|]\s*/, "");
  text = text.replace(/^\d{4}-\d{2}-\d{2}[_-]+/, "");
  const cleanSubject = subject.trim();
  if (cleanSubject) {
    const escaped = cleanSubject.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`^${escaped}[_-]+`), "");
  }
  text = text.replace(/^(?:408[-_][^\s_]+|数学[一二三]?|高数|线代|概率论)[_-]+/, "");
  return text.trim() || rawTitle.trim();
}

export function getErrorSubjectTone(subject: string): ErrorSubjectTone {
  const s = subject.trim();
  if (/计网|网络/.test(s)) return "net";
  if (/计组|组成/.test(s)) return "arch";
  if (/操作|OS/i.test(s)) return "os";
  if (/数据|结构|算法/.test(s)) return "ds";
  if (/数|高数|线代|概率/.test(s)) return "math";
  return "general";
}

export function computeTodayErrorProgress(
  nodes: readonly Pick<KnowledgeNodeViewModel, "path" | "frontmatter">[],
  todayDateStr: string,
): TodayErrorProgress {
  let clearedCount = 0;
  let dueCount = 0;
  for (const node of nodes) {
    const fm = node.frontmatter;
    if (!isErrorCardFrontmatter(fm, node.path)) continue;
    if (isErrorCardDue(fm, todayDateStr, node.path)) {
      dueCount += 1;
      continue;
    }
    const lastReviewed = normalizeText(fm?.last_reviewed);
    if (lastReviewed === todayDateStr) {
      clearedCount += 1;
    }
  }
  return {
    clearedCount,
    dueCount,
    totalCount: clearedCount + dueCount,
  };
}

const ANSWER_H2_PATTERN = /^(?:[二三四五六七八九2-9][、.\s]|核心解析|解析|参考答案|标准答案|答案|正确推导|一题通法|避坑|复盘|总结|拓展)/;
const TAKEAWAY_H2_PATTERN = /^(?:[三3][、.\s]|一题通法|避坑|通法|复盘检查)/;
const PROMPT_MISTAKE_LINE_PATTERN = /^(\s*[-*+]\s+\*\*(?:当时直觉|当时卡点|当时错解|我的错解|当时思路|错因记录|当时失误|正确部分|错解复盘|错误原因|错误写法|误区记录|避坑)\*\*[：:].*)$/;
const INLINE_SPOILER_ITEM_PATTERN = /^(\s*(?:\d+[.)]|[-*+])\s+\*\*[^*]+\*\*[：:])\s*(.+)$/;
const INLINE_SPOILER_KEYWORD_PATTERN = /(?:误把|误以为|误写|错写|错把|猜成|误算|以为是|没想到|混淆了|分不清|误导|不清楚)/;
const LINK_COLLECTION_LINE_PATTERN = /^\s*[-*+]\s+(?:\[[ xX]\]\s+)?\*\*关联(?:母题|考点|知识点|双链)[^：:]*\*\*[：:]/;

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
      const inlineMatch = line.match(INLINE_SPOILER_ITEM_PATTERN);
      if (inlineMatch && INLINE_SPOILER_KEYWORD_PATTERN.test(inlineMatch[2])) {
        hintLines.push(line.trimStart());
        cleanLines.push(`${inlineMatch[1]} 请独立复述或推演该考点核心结论`);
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

function splitAnswerAndTakeaways(answerMarkdown: string): {
  derivationMarkdown: string;
  takeawayItems: Array<{ text: string; checked: boolean }>;
} {
  if (!answerMarkdown.trim()) {
    return { derivationMarkdown: "", takeawayItems: [] };
  }
  const lines = answerMarkdown.split("\n");
  let takeawayStart = -1;
  let inCodeFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    const match = line.match(/^##\s+(.+)$/);
    if (match && TAKEAWAY_H2_PATTERN.test(match[1].trim())) {
      takeawayStart = i;
      break;
    }
  }

  if (takeawayStart === -1) {
    return { derivationMarkdown: answerMarkdown.trim(), takeawayItems: [] };
  }

  const derivationMarkdown = lines.slice(0, takeawayStart).join("\n").trim();
  const takeawayLines = lines.slice(takeawayStart + 1);
  const takeawayItems: Array<{ text: string; checked: boolean }> = [];
  const leftoverTakeawayLines: string[] = [];

  for (const line of takeawayLines) {
    if (LINK_COLLECTION_LINE_PATTERN.test(line)) continue;
    const taskMatch = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/);
    if (taskMatch) {
      const text = taskMatch[2].trim();
      if (!LINK_COLLECTION_LINE_PATTERN.test(`- ${text}`) && !/^关联(?:母题|考点|知识点)/.test(text)) {
        takeawayItems.push({
          text,
          checked: taskMatch[1].toLowerCase() === "x",
        });
      }
      continue;
    }
    if (line.trim() && !/^##\s+/.test(line)) {
      leftoverTakeawayLines.push(line);
    }
  }

  const combinedDerivation = leftoverTakeawayLines.length && !takeawayItems.length
    ? answerMarkdown.trim()
    : derivationMarkdown;

  return {
    derivationMarkdown: combinedDerivation,
    takeawayItems,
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
      derivationMarkdown: "",
      takeawayItems: [],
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
  const { derivationMarkdown, takeawayItems } = splitAnswerAndTakeaways(answerMarkdown);

  return {
    promptMarkdown,
    maskedPromptMarkdown,
    mistakeHintsMarkdown,
    answerMarkdown,
    derivationMarkdown,
    takeawayItems,
    hasExplicitAnswerSection: Boolean(answerMarkdown),
    hasMistakeHints,
  };
}

/**
 * Advance error card review state along configured `reviewIntervalsDays` -> 已掌握.
 */
export function computeNextErrorReviewState(
  frontmatter: Record<string, unknown> | undefined,
  todayDateStr: string,
  profile: StudyProfileConfig = DEFAULT_STUDY_PROFILE,
): ErrorReviewProgression {
  const intervals = profile.reviewIntervalsDays.length > 0 ? profile.reviewIntervalsDays : [...DEFAULT_STUDY_PROFILE.reviewIntervalsDays];
  const countRaw = Number(frontmatter?.review_count);
  const currentCount = Number.isFinite(countRaw) && countRaw >= 0 ? Math.floor(countRaw) : 0;
  const nextCount = currentCount + 1;

  if (currentCount < intervals.length) {
    const intervalDays = intervals[currentCount];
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
  profile: StudyProfileConfig = DEFAULT_STUDY_PROFILE,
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
  return computeNextErrorReviewState(frontmatter, todayDateStr, profile);
}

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
  profile: StudyProfileConfig = DEFAULT_STUDY_PROFILE,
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
  const excludedSet = new Set(profile.excludedHubNames.map(name => extractTargetBasename(name)));
  if (excludedSet.has(basename)) return true;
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
  profile: StudyProfileConfig = DEFAULT_STUDY_PROFILE,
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
      if (isStudyConceptHubExcluded(targetId, target.frontmatter, profile)) continue;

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

export interface SubjectStudySummary {
  subject: string;
  folderPath: string;
  total: number;
  stage1: number;
  stage2: number;
  stage3: number;
  stage4: number;
  unset: number;
}

/**
 * Summarize 4-stage mastery distribution per top-level folder under `studyRootPath`.
 */
export function summarizeSubjectStudyProgress(
  nodes: readonly Pick<KnowledgeNodeViewModel, "path" | "frontmatter">[],
  studyRootPath = DEFAULT_STUDY_PROFILE.studyRootPath,
): SubjectStudySummary[] {
  const prefix = studyRootPath ? `${studyRootPath.replace(/\/+$/, "")}/` : "";
  if (!prefix) return [];
  const buckets = new Map<string, SubjectStudySummary>();

  for (const node of nodes) {
    if (!node.path.startsWith(prefix) || isTemplatePath(node.path)) continue;
    if (isErrorCardFrontmatter(node.frontmatter, node.path)) continue;
    const relative = node.path.slice(prefix.length);
    const slashIdx = relative.indexOf("/");
    if (slashIdx === -1) continue; // skip root-level index files directly under studyRootPath
    const subjectFolder = relative.slice(0, slashIdx);
    const folderPath = `${prefix}${subjectFolder}`;

    let bucket = buckets.get(subjectFolder);
    if (!bucket) {
      bucket = {
        subject: subjectFolder,
        folderPath,
        total: 0,
        stage1: 0,
        stage2: 0,
        stage3: 0,
        stage4: 0,
        unset: 0,
      };
      buckets.set(subjectFolder, bucket);
    }
    bucket.total += 1;
    const stage = parseStudyStage(node.frontmatter);
    if (stage === 1) bucket.stage1 += 1;
    else if (stage === 2) bucket.stage2 += 1;
    else if (stage === 3) bucket.stage3 += 1;
    else if (stage === 4) bucket.stage4 += 1;
    else bucket.unset += 1;
  }

  return [...buckets.values()].sort((left, right) => {
    const leftTracked = left.stage1 + left.stage2 + left.stage3 + left.stage4;
    const rightTracked = right.stage1 + right.stage2 + right.stage3 + right.stage4;
    if (leftTracked !== rightTracked) return rightTracked - leftTracked;
    return right.total - left.total;
  });
}
