import { addDaysToIsoDate } from "./StudyProgressPolicy";

export type QuestionType = "choice" | "subjective" | string;
export type QuestionStatus = "unseen" | "done" | "errored";
export type QuestionBankSortMode = "default" | "section_asc" | "unseen_first" | "errored_first";

export interface QuestionBankManifestEntry {
  subject: string;
  error_folder: string;
  file: string;
  count: number;
}

export interface QuestionBankManifest {
  schema_version: string;
  updated_at: string;
  banks: QuestionBankManifestEntry[];
}

export interface QuestionItem {
  question_id: string;
  subject: string;
  error_folder: string;
  year: number;
  q_num: number;
  q_type: QuestionType;
  source: string;
  chapter: string;
  title_summary: string;
  knowledge_tags: string[];
  stem: string;
  options: Record<string, string>;
  image_paths: string[];
  has_figure_placeholder: boolean;
  answer: string;
  analysis: string;
  linked_question_ids?: string[];
}

export interface QuestionBankShard {
  subject: string;
  questions: QuestionItem[];
}

export interface QuestionProgressRecord {
  status: QuestionStatus;
  updated_at: string;
  last_choice?: string;
  error_card_path?: string;
}

export interface QuestionProgressLedger {
  schema_version: string;
  records: Record<string, QuestionProgressRecord>;
}

export interface QuestionBankFilter {
  year?: number | "all";
  chapter?: string;
  section?: string;
  embeddedExamOnly?: boolean;
  knowledgeTag?: string;
  status?: QuestionStatus | "all";
  query?: string;
  sortMode?: QuestionBankSortMode;
}

export interface QuestionBankStats {
  total: number;
  done: number;
  errored: number;
  unseen: number;
  accuracyPct: number;
}

export interface QuestionBankSectionFacet {
  name: string;
  chapter: string;
  count: number;
  embeddedCount: number;
}

export interface QuestionBankFacets {
  isSectionBank: boolean;
  years: number[];
  chapters: Array<{ name: string; count: number }>;
  sections: QuestionBankSectionFacet[];
  embeddedExamCount: number;
  knowledgeTags: Array<{ name: string; count: number }>;
}

export interface WangdaoSourceMeta {
  section: string;
  sectionMajor: number;
  sectionMinor: number;
  qNum: number;
  isEmbeddedExam: boolean;
}

/** Parse Wangdao section & item numbering such as `1.1-T15（2023-408-T33）`. */
export function parseWangdaoSourceRef(source: string): WangdaoSourceMeta {
  const clean = normalizeText(source);
  const secMatch = clean.match(/^(\d+)\.(\d+)(?:-T(\d+))?/i);
  const sectionMajor = secMatch ? Number(secMatch[1]) : 0;
  const sectionMinor = secMatch ? Number(secMatch[2]) : 0;
  const section = secMatch ? `${sectionMajor}.${sectionMinor}` : "";
  const qMatch = clean.match(/-T(\d+)/i);
  const qNum = secMatch?.[3] ? Number(secMatch[3]) : qMatch ? Number(qMatch[1]) : 0;
  const isEmbeddedExam = /(?:408|\d{4}-408)/i.test(clean);
  return { section, sectionMajor, sectionMinor, qNum, isEmbeddedExam };
}

/** Numeric comparison for `a.b` section codes (`1.2` before `1.10`, `2.1` before `10.1`). */
export function compareSectionCode(left: string, right: string): number {
  const l = parseWangdaoSourceRef(left);
  const r = parseWangdaoSourceRef(right);
  if (l.section && r.section) {
    return l.sectionMajor - r.sectionMajor || l.sectionMinor - r.sectionMinor;
  }
  return left.localeCompare(right, "zh-CN");
}

/** Detect whether a shard follows chapter-section organization (e.g., Wangdao 2027) rather than exam year papers. */
export function isChapterSectionBank(
  questions: readonly QuestionItem[],
  subjectOrFile = "",
): boolean {
  if (/王道/.test(subjectOrFile)) return true;
  if (!questions.length) return false;
  let sectionHits = 0;
  const sampleLimit = Math.min(questions.length, 40);
  for (let i = 0; i < sampleLimit; i += 1) {
    if (parseWangdaoSourceRef(questions[i].source).section) sectionHits += 1;
  }
  return sectionHits * 2 >= sampleLimit;
}

/** Natural ascending comparator by `(sectionMajor, sectionMinor, qNum)` so `T2` precedes `T10`. */
export function compareQuestionNaturalOrder(left: QuestionItem, right: QuestionItem): number {
  const lm = parseWangdaoSourceRef(left.source);
  const rm = parseWangdaoSourceRef(right.source);
  if (lm.section && rm.section) {
    const secCmp = lm.sectionMajor - rm.sectionMajor || lm.sectionMinor - rm.sectionMinor;
    if (secCmp !== 0) return secCmp;
    const lq = lm.qNum || left.q_num || 0;
    const rq = rm.qNum || right.q_num || 0;
    if (lq !== rq) return lq - rq;
    return left.source.localeCompare(right.source, "zh-CN") || left.question_id.localeCompare(right.question_id);
  }
  if (lm.section !== rm.section) return lm.section ? -1 : 1;
  return (left.year - right.year) || (left.q_num - right.q_num) || left.question_id.localeCompare(right.question_id);
}

function normalizeText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeText).filter(Boolean);
}

export function normalizeQuestionBankManifest(raw: unknown): QuestionBankManifest {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const banksRaw = Array.isArray(obj.banks) ? obj.banks : [];
  const banks: QuestionBankManifestEntry[] = [];
  for (const item of banksRaw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const subject = normalizeText(row.subject);
    const file = normalizeText(row.file).replace(/\\/g, "/").replace(/^\/+/, "");
    if (!subject || !file) continue;
    banks.push({
      subject,
      error_folder: normalizeText(row.error_folder) || subject,
      file,
      count: Math.max(0, Math.floor(Number(row.count) || 0)),
    });
  }
  return {
    schema_version: normalizeText(obj.schema_version) || "1.0",
    updated_at: normalizeText(obj.updated_at),
    banks,
  };
}

export function normalizeQuestionItem(raw: unknown, fallbackSubject = ""): QuestionItem | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const questionId = normalizeText(row.question_id);
  const stem = normalizeText(row.stem);
  if (!questionId || !stem) return null;

  const subject = normalizeText(row.subject) || fallbackSubject || "未分科";
  const options: Record<string, string> = {};
  if (row.options && typeof row.options === "object" && !Array.isArray(row.options)) {
    for (const [k, v] of Object.entries(row.options as Record<string, unknown>)) {
      const key = normalizeText(k);
      const val = typeof v === "string" ? v.trim() : normalizeText(v);
      if (key && val) options[key] = val;
    }
  }

  const linkedIds = normalizeStringArray(row.linked_question_ids);
  return {
    question_id: questionId,
    subject,
    error_folder: normalizeText(row.error_folder) || subject,
    year: Math.max(0, Math.floor(Number(row.year) || 0)),
    q_num: Math.max(0, Math.floor(Number(row.q_num) || 0)),
    q_type: normalizeText(row.q_type) || (Object.keys(options).length > 0 ? "choice" : "subjective"),
    source: normalizeText(row.source) || questionId,
    chapter: normalizeText(row.chapter),
    title_summary: normalizeText(row.title_summary) || stem.split(/\r?\n/)[0].slice(0, 32),
    knowledge_tags: normalizeStringArray(row.knowledge_tags),
    stem,
    options,
    image_paths: normalizeStringArray(row.image_paths).map(p => p.replace(/\\/g, "/")),
    has_figure_placeholder: row.has_figure_placeholder === true,
    answer: normalizeText(row.answer),
    analysis: typeof row.analysis === "string" ? row.analysis.trim() : normalizeText(row.analysis),
    ...(linkedIds.length > 0 ? { linked_question_ids: linkedIds } : {}),
  };
}

export function normalizeQuestionBankShard(raw: unknown): QuestionBankShard {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const subject = normalizeText(obj.subject);
  const rawQuestions = Array.isArray(obj.questions) ? obj.questions : [];
  const questions: QuestionItem[] = [];
  for (const item of rawQuestions) {
    const normalized = normalizeQuestionItem(item, subject);
    if (normalized) questions.push(normalized);
  }
  return { subject, questions };
}

export function normalizeQuestionProgressLedger(raw: unknown): QuestionProgressLedger {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const recordsRaw = obj.records && typeof obj.records === "object" && !Array.isArray(obj.records)
    ? (obj.records as Record<string, unknown>)
    : {};
  const records: Record<string, QuestionProgressRecord> = {};
  for (const [qid, val] of Object.entries(recordsRaw)) {
    if (!val || typeof val !== "object") continue;
    const row = val as Record<string, unknown>;
    const statusRaw = normalizeText(row.status);
    const status: QuestionStatus = statusRaw === "done" || statusRaw === "errored" ? statusRaw : "unseen";
    const lastChoice = normalizeText(row.last_choice);
    const errorCardPath = normalizeText(row.error_card_path).replace(/\\/g, "/");
    records[qid] = {
      status,
      updated_at: normalizeText(row.updated_at),
      ...(lastChoice ? { last_choice: lastChoice } : {}),
      ...(errorCardPath ? { error_card_path: errorCardPath } : {}),
    };
  }
  return {
    schema_version: normalizeText(obj.schema_version) || "1.0",
    records,
  };
}

/** Return deduplicated primary + linked question IDs for bidirectional progress/error-card sync. */
export function collectLinkedQuestionIds(
  target: string | Pick<QuestionItem, "question_id" | "linked_question_ids">,
): string[] {
  if (typeof target === "string") {
    const clean = normalizeText(target);
    return clean ? [clean] : [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [target.question_id, ...(target.linked_question_ids ?? [])]) {
    const clean = normalizeText(id);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Resolve effective progress across `question_id` and its `linked_question_ids`.
 * Status/choice come from the newest `updated_at` record while preserving any shared `error_card_path`.
 */
export function resolveEffectiveProgressRecord(
  target: string | Pick<QuestionItem, "question_id" | "linked_question_ids">,
  records: Readonly<Record<string, QuestionProgressRecord>>,
): QuestionProgressRecord | undefined {
  const ids = collectLinkedQuestionIds(target);
  let latest: QuestionProgressRecord | undefined;
  let latestMs = -1;
  let sharedErrorCardPath = "";

  for (const id of ids) {
    const rec = records[id];
    if (!rec) continue;
    if (rec.error_card_path && !sharedErrorCardPath) {
      sharedErrorCardPath = rec.error_card_path;
    }
    const ts = rec.updated_at ? Date.parse(rec.updated_at) : 0;
    const score = Number.isFinite(ts) ? ts : 0;
    if (!latest || score > latestMs || (score === latestMs && id === ids[0])) {
      latest = rec;
      latestMs = score;
      if (rec.error_card_path) sharedErrorCardPath = rec.error_card_path;
    }
  }
  if (!latest) return undefined;
  const effectiveErrorPath = latest.error_card_path || sharedErrorCardPath;
  return effectiveErrorPath && effectiveErrorPath !== latest.error_card_path
    ? { ...latest, error_card_path: effectiveErrorPath }
    : latest;
}

export function getQuestionStatus(
  target: string | Pick<QuestionItem, "question_id" | "linked_question_ids">,
  records: Readonly<Record<string, QuestionProgressRecord>>,
): QuestionStatus {
  return resolveEffectiveProgressRecord(target, records)?.status ?? "unseen";
}

export function sortQuestionBankItems(
  questions: readonly QuestionItem[],
  records: Readonly<Record<string, QuestionProgressRecord>>,
  sortMode: QuestionBankSortMode = "default",
): QuestionItem[] {
  if (sortMode === "section_asc") {
    return [...questions].sort(compareQuestionNaturalOrder);
  }
  if (sortMode === "default") return [...questions];
  const rankOf = (status: QuestionStatus): number => {
    if (sortMode === "unseen_first") {
      return status === "unseen" ? 0 : status === "errored" ? 1 : 2;
    }
    return status === "errored" ? 0 : status === "unseen" ? 1 : 2;
  };
  return questions
    .map((q, index) => ({ q, index, rank: rankOf(getQuestionStatus(q, records)) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(entry => entry.q);
}

export function filterQuestionBankItems(
  questions: readonly QuestionItem[],
  records: Readonly<Record<string, QuestionProgressRecord>>,
  filter: QuestionBankFilter,
): QuestionItem[] {
  const query = normalizeText(filter.query).toLowerCase();
  const chapterFilter = normalizeText(filter.chapter);
  const sectionFilter = normalizeText(filter.section);
  const embeddedExamOnly = filter.embeddedExamOnly === true;
  const tagFilter = normalizeText(filter.knowledgeTag);
  const statusFilter = filter.status ?? "all";
  const yearFilter = filter.year ?? "all";
  const sortMode = filter.sortMode ?? "default";

  const matched = questions.filter(q => {
    if (yearFilter !== "all" && q.year !== yearFilter) return false;
    if (chapterFilter && chapterFilter !== "全部" && q.chapter !== chapterFilter) return false;
    if (sectionFilter && sectionFilter !== "全部") {
      if (parseWangdaoSourceRef(q.source).section !== sectionFilter) return false;
    }
    if (embeddedExamOnly && !parseWangdaoSourceRef(q.source).isEmbeddedExam) return false;
    if (tagFilter && tagFilter !== "全部" && !q.knowledge_tags.includes(tagFilter)) return false;
    if (statusFilter !== "all" && getQuestionStatus(q, records) !== statusFilter) return false;
    if (!query) return true;
    const haystack = [
      q.question_id,
      q.source,
      q.chapter,
      q.title_summary,
      q.stem,
      ...q.knowledge_tags,
      ...Object.values(q.options),
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(query);
  });

  return sortQuestionBankItems(matched, records, sortMode);
}

export function collectQuestionBankFacets(
  questions: readonly QuestionItem[],
  subjectOrFile = "",
): QuestionBankFacets {
  const yearsSet = new Set<number>();
  const chapterCounts = new Map<string, number>();
  const sectionMap = new Map<string, QuestionBankSectionFacet>();
  const tagCounts = new Map<string, number>();
  let embeddedExamCount = 0;

  for (const q of questions) {
    if (q.year > 0) yearsSet.add(q.year);
    if (q.chapter) chapterCounts.set(q.chapter, (chapterCounts.get(q.chapter) ?? 0) + 1);
    const meta = parseWangdaoSourceRef(q.source);
    if (meta.isEmbeddedExam) embeddedExamCount += 1;
    if (meta.section) {
      const prev = sectionMap.get(meta.section);
      if (prev) {
        prev.count += 1;
        if (meta.isEmbeddedExam) prev.embeddedCount += 1;
      } else {
        sectionMap.set(meta.section, {
          name: meta.section,
          chapter: q.chapter,
          count: 1,
          embeddedCount: meta.isEmbeddedExam ? 1 : 0,
        });
      }
    }
    for (const tag of q.knowledge_tags) {
      if (tag === q.subject) continue;
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }

  return {
    isSectionBank: isChapterSectionBank(questions, subjectOrFile),
    years: [...yearsSet].sort((a, b) => b - a),
    chapters: [...chapterCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
    sections: [...sectionMap.values()].sort((a, b) => compareSectionCode(a.name, b.name)),
    embeddedExamCount,
    knowledgeTags: [...tagCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN")),
  };
}

export function computeQuestionBankStats(
  questions: readonly QuestionItem[],
  records: Readonly<Record<string, QuestionProgressRecord>>,
): QuestionBankStats {
  let done = 0;
  let errored = 0;
  let unseen = 0;
  for (const q of questions) {
    const status = getQuestionStatus(q, records);
    if (status === "done") done += 1;
    else if (status === "errored") errored += 1;
    else unseen += 1;
  }
  const attempted = done + errored;
  const accuracyPct = attempted > 0 ? Math.round((done / attempted) * 100) : 0;
  return { total: questions.length, done, errored, unseen, accuracyPct };
}

function sanitizeFilenameSegment(input: string, maxLen = 28): string {
  return input
    .replace(/[\\/:*?"<>|#^\[\]]/g, "-")
    .replace(/\s+/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, maxLen);
}

export function buildErrorCardTargetPath(
  errorCardsRootPath: string,
  question: QuestionItem,
  todayIso: string,
): string {
  const root = errorCardsRootPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const folder = sanitizeFilenameSegment(question.error_folder || question.subject, 48) || "未分科";
  const subjSlug = sanitizeFilenameSegment(question.subject, 24) || "错题";
  const sourceSlug = sanitizeFilenameSegment(question.source || question.question_id, 24);
  const summarySlug = sanitizeFilenameSegment(question.title_summary, 20) || sanitizeFilenameSegment(question.question_id, 20);
  const fileName = `${todayIso}_${subjSlug}_${sourceSlug}${summarySlug ? `_${summarySlug}` : ""}.md`;
  return root ? `${root}/${folder}/${fileName}` : `${folder}/${fileName}`;
}

const VAULT_ROOT_IMAGE_PREFIXES = [
  "00_松果池（收件箱）/",
  "01_藏经阁（知识库）/",
  "02_丹炉间（项目区）/",
  "03_生活簿（生活区）/",
  "04_图库/",
  "05_观心阁（观己·观人·待人·待己）/",
  "10_信息雷达/",
  "attachments/",
];

export function resolveQuestionImageVaultPath(imagePath: string, bankBasePath: string): string {
  const clean = normalizeText(imagePath).replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean) return "";
  const base = normalizeText(bankBasePath).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (
    (base && clean.startsWith(`${base}/`))
    || clean.startsWith(".")
    || VAULT_ROOT_IMAGE_PREFIXES.some(prefix => clean.startsWith(prefix))
  ) {
    return clean;
  }
  return base ? `${base}/${clean}` : clean;
}

export function isShortPlainAnswer(question: Pick<QuestionItem, "q_type" | "answer">): boolean {
  const ans = normalizeText(question.answer);
  if (!ans) return false;
  if (ans.includes("$") || ans.includes("\n")) return false;
  if (question.q_type === "choice") return ans.length <= 24;
  return ans.length <= 24;
}

export type ChoicePracticeMode =
  | "single_choice"
  | "incomplete_spoiler"
  | "composite_or_manual"
  | "subjective";

/**
 * Determine how a bank question should be rendered and graded in interactive practice:
 * - `incomplete_spoiler`: missing video frames / fewer than 2 real options (hide options until reveal to prevent spoilers)
 * - `composite_or_manual`: multi-blank answers like `①A; ②C` or non-single-letter answers (prevent false auto-fail)
 * - `single_choice`: standard single-key A-E choice auto-gradable on click
 */
export function getChoicePracticeMode(
  question: Pick<QuestionItem, "q_type" | "options" | "answer" | "knowledge_tags">,
): ChoicePracticeMode {
  const entries = Object.entries(question.options ?? {});
  if (question.q_type !== "choice" || entries.length === 0) return "subjective";

  const hasPlaceholderOpt = entries.some(([, val]) => /(?:缺帧|缺选项|未念|待补)/.test(val));
  const realOptCount = entries.filter(([, val]) => !/(?:缺帧|缺选项|未念|待补)/.test(val)).length;
  const hasMissingTag = (question.knowledge_tags ?? []).some(t => /缺选项|缺帧/.test(t));
  if (hasPlaceholderOpt || hasMissingTag || realOptCount < 2) {
    return "incomplete_spoiler";
  }

  const ans = normalizeText(question.answer).toUpperCase();
  const validKeys = new Set(entries.map(([k]) => normalizeText(k).toUpperCase()));
  if (!ans || (/^[A-E]$/.test(ans) && validKeys.has(ans))) {
    return "single_choice";
  }
  return "composite_or_manual";
}

/** Strip raw inline TeX wrappers such as `$40\\text{ Gb/s}$` for clean plain-text list titles. */
export function formatPlainQuestionTitle(titleSummary: string): string {
  const clean = normalizeText(titleSummary);
  if (!clean || !clean.includes("$")) return clean;
  return clean
    .replace(/\$\$([\s\S]+?)\$\$/g, "$1")
    .replace(/\$([^$\n]+?)\$/g, (_m, inner: string) =>
      inner
        .replace(/\\text\{([^{}]+)\}/g, "$1")
        .replace(/\\mathrm\{([^{}]+)\}/g, "$1")
        .replace(/\\times/g, "×")
        .replace(/\\div/g, "÷")
        .replace(/\\leq/g, "≤")
        .replace(/\\geq/g, "≥")
        .replace(/\\neq/g, "≠")
        .replace(/\\rightarrow/g, "→")
        .trim(),
    );
}

/** Extract the primary `视频切片：...` lecture note basename/name if present in question analysis. */
export function extractVideoSliceFromAnalysis(analysis?: string): string {
  const text = typeof analysis === "string" ? analysis : "";
  if (!text) return "";
  const match = text.match(/视频切片[：:]\s*(?:\[\[|`?)([^\]`\s（）()\n·]+)(?:\]\]|`?)/);
  if (!match) return "";
  return match[1].split("|")[0].trim().replace(/\.md$/i, "");
}

/**
 * Convert plain backtick-wrapped `视频切片：...` and `帧：...webp` references in
 * question bank explanations into clickable Obsidian wikilinks without altering
 * source JSON shards.
 */
export function linkifyQuestionAnalysisMarkdown(markdown: string): string {
  if (!markdown) return "";
  let next = markdown.replace(
    /视频切片([：:])\s*`([^`\n]+)`/g,
    (_full, colon: string, rawTarget: string) => {
      const target = rawTarget.trim().replace(/^\[+|\]+$/g, "");
      return target ? `视频切片${colon}[[${target}]]` : _full;
    },
  );
  next = next.replace(
    /视频切片([：:])\s*(?!\[\[|`)([^\s（()\[\]\n·`]+)/g,
    (_full, colon: string, rawTarget: string) => {
      const target = rawTarget.trim();
      return target ? `视频切片${colon}[[${target}]]` : _full;
    },
  );
  next = next.replace(
    /帧([：:])\s*`([^`\n]+\.webp)`/gi,
    (_full, colon: string, rawTarget: string) => {
      const target = rawTarget.trim().replace(/^\[+|\]+$/g, "");
      return target ? `帧${colon}[[${target}]]` : _full;
    },
  );
  next = next.replace(
    /帧([：:])\s*(?!\[\[|`)([^\s）()\[\]\n·`]+\.webp)/gi,
    (_full, colon: string, rawTarget: string) => {
      const target = rawTarget.trim();
      return target ? `帧${colon}[[${target}]]` : _full;
    },
  );
  return next;
}

export function buildErrorCardMarkdown(
  question: QuestionItem,
  opts: {
    todayIso: string;
    chosenAnswer?: string;
    errorType?: string;
    errorCardPath: string;
    bankBasePath?: string;
  },
): string {
  const nextReview = addDaysToIsoDate(opts.todayIso, 1);
  const errorType = opts.errorType?.trim() || (opts.chosenAnswer ? "审题失误" : "真题错题");
  const nowIso = new Date().toISOString();

  const optionLines = Object.entries(question.options).map(
    ([key, val]) => `- **${key}.** ${val}`,
  );
  const imageLines = question.image_paths.map(rel => {
    const target = resolveQuestionImageVaultPath(rel, opts.bankBasePath ?? "");
    if (target && !target.startsWith(".")) {
      const basename = target.split("/").pop() || target;
      return `![[${basename}]]`;
    }
    return `> 原题配图路径：\`${target}\``;
  });
  const wikiLinks = question.knowledge_tags.length > 0
    ? question.knowledge_tags.map(tag => `[[${tag}]]`).join(" ｜ ")
    : "[[2028考研总控台]]";

  const frontmatter = [
    "---",
    "type: error_card",
    `subject: ${question.subject}`,
    `chapter: ${question.chapter || "未分章"}`,
    ...(question.knowledge_tags.length > 0
      ? ["knowledge_tags:", ...question.knowledge_tags.map(tag => `  - ${tag}`)]
      : []),
    `source: ${question.source}`,
    `question_id: ${question.question_id}`,
    `error_type: ${errorType}`,
    "mastery_status: 待二刷",
    `next_review: ${nextReview}`,
    "review_count: 0",
    "study_stage: 2",
    "tags:",
    "  - 2028考研",
    "  - 错题",
    `source_note_path: ${opts.errorCardPath}`,
    "plan_link_status: unlinked",
    "plan_next_action: review",
    "refinement_status: idle",
    "status: candidate",
    "next_action: review",
    `updated_at: ${nowIso}`,
    `last_reviewed: ${opts.todayIso}`,
    "---",
  ].join("\n");

  const sectionOne: string[] = [
    `# 错题｜${question.title_summary || question.source}`,
    "",
    "> [!info] 题源与考点锚点",
    `> - **科目与章节**：\`${question.subject}\`${question.chapter ? ` / \`${question.chapter}\`` : ""}`,
    `> - **真题编号**：\`${question.question_id}\`（${question.source}）`,
    `> - **错因归类**：\`${errorType}\``,
    "",
    "## 一、原题与当时错解",
    "",
    question.stem,
  ];
  if (optionLines.length > 0) {
    sectionOne.push("", ...optionLines);
  }
  if (imageLines.length > 0) {
    sectionOne.push("", ...imageLines);
  } else if (question.has_figure_placeholder) {
    sectionOne.push("", "> [!note] 原题含示意图（见真题原卷或题库配图占位）");
  }
  if (opts.chosenAnswer) {
    sectionOne.push("", `- **当时错解**：误选 ${opts.chosenAnswer}（正确答案：${question.answer || "见下解析"}）`);
  } else {
    sectionOne.push("", "- **当时卡点**：待补充当时误区与遗忘边界");
  }

  const sectionTwo: string[] = [
    "",
    "## 二、核心解析与正确推导",
    "",
    ...(isShortPlainAnswer(question) ? [`- **标准答案**：\`${question.answer}\``, ""] : []),
    linkifyQuestionAnalysisMarkdown(question.analysis || question.answer || "（请补充核心推导过程）"),
  ];

  const sectionThree: string[] = [
    "",
    "## 三、一题通法与避坑检查单",
    "",
    "- [ ] 独立复述本题判别依据与边界条件，不看解析能完整写出推导。",
    `- [ ] 关联母题/考点双链：${wikiLinks}`,
  ];

  return [frontmatter, "", ...sectionOne, ...sectionTwo, ...sectionThree, ""].join("\n");
}
