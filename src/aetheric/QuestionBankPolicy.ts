import { addDaysToIsoDate } from "./StudyProgressPolicy";

export type QuestionType = "choice" | "subjective" | string;
export type QuestionStatus = "unseen" | "done" | "errored";
export type QuestionBankSortMode = "default" | "unseen_first" | "errored_first";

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

export interface QuestionBankFacets {
  years: number[];
  chapters: Array<{ name: string; count: number }>;
  knowledgeTags: Array<{ name: string; count: number }>;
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

export function getQuestionStatus(
  questionId: string,
  records: Readonly<Record<string, QuestionProgressRecord>>,
): QuestionStatus {
  return records[questionId]?.status ?? "unseen";
}

export function sortQuestionBankItems(
  questions: readonly QuestionItem[],
  records: Readonly<Record<string, QuestionProgressRecord>>,
  sortMode: QuestionBankSortMode = "default",
): QuestionItem[] {
  if (sortMode === "default") return [...questions];
  const rankOf = (status: QuestionStatus): number => {
    if (sortMode === "unseen_first") {
      return status === "unseen" ? 0 : status === "errored" ? 1 : 2;
    }
    return status === "errored" ? 0 : status === "unseen" ? 1 : 2;
  };
  return questions
    .map((q, index) => ({ q, index, rank: rankOf(getQuestionStatus(q.question_id, records)) }))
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
  const tagFilter = normalizeText(filter.knowledgeTag);
  const statusFilter = filter.status ?? "all";
  const yearFilter = filter.year ?? "all";
  const sortMode = filter.sortMode ?? "default";

  const matched = questions.filter(q => {
    if (yearFilter !== "all" && q.year !== yearFilter) return false;
    if (chapterFilter && chapterFilter !== "全部" && q.chapter !== chapterFilter) return false;
    if (tagFilter && tagFilter !== "全部" && !q.knowledge_tags.includes(tagFilter)) return false;
    if (statusFilter !== "all" && getQuestionStatus(q.question_id, records) !== statusFilter) return false;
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

export function collectQuestionBankFacets(questions: readonly QuestionItem[]): QuestionBankFacets {
  const yearsSet = new Set<number>();
  const chapterCounts = new Map<string, number>();
  const tagCounts = new Map<string, number>();

  for (const q of questions) {
    if (q.year > 0) yearsSet.add(q.year);
    if (q.chapter) chapterCounts.set(q.chapter, (chapterCounts.get(q.chapter) ?? 0) + 1);
    for (const tag of q.knowledge_tags) {
      if (tag === q.subject) continue;
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }

  return {
    years: [...yearsSet].sort((a, b) => b - a),
    chapters: [...chapterCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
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
    const status = getQuestionStatus(q.question_id, records);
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
