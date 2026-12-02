import { extractVideoSliceFromAnalysis, type QuestionBankManifestEntry, type QuestionItem } from "./QuestionBankPolicy";

export type CourseSeriesKind = "knowledge" | "exercise";
export type CourseSeriesFilter = "all" | CourseSeriesKind;

export interface CourseLectureEntry {
  path: string;
  fileName: string;
  title: string;
  subjectDir: string;
  seriesDir: string;
  seriesKind: CourseSeriesKind;
  episodeCode: string;
  episodeNum: number;
  reviewStatus: string;
  sectionHint: string;
  courseSeries: string;
  bvid: string;
}

export interface CourseArchiveFilter {
  subjectDir?: string;
  seriesFilter?: CourseSeriesFilter;
  query?: string;
}

export interface QuestionBankJumpTarget {
  subjectFile: string;
  chapterHint?: string;
  queryHint?: string;
}

function cleanText(val: unknown): string {
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" && Number.isFinite(val)) return String(val);
  return "";
}

/** Classify whether a relative lecture path belongs to exercise explanation or core concept lecture. */
export function inferCourseSeriesKind(relPath: string, courseSeries = ""): CourseSeriesKind {
  const combined = `${relPath}\n${courseSeries}`;
  if (/习题/.test(combined)) return "exercise";
  return "knowledge";
}

/** Extract episode code (`P008` -> `P008`, numeric `8`) and section hint (`2.1` or `1.2`) from filename/title. */
export function parseLectureMarkers(fileName: string, title: string): {
  episodeCode: string;
  episodeNum: number;
  sectionHint: string;
} {
  const base = fileName.replace(/\.md$/i, "");
  const epMatch = base.match(/(?:^|_)(P\d{1,4})(?:_|$)/i);
  const episodeCode = epMatch ? epMatch[1].toUpperCase() : "";
  const episodeNum = episodeCode ? Number(episodeCode.slice(1)) : 0;

  const secMatch = `${title} ${base}`.match(/(\d+\.\d+)(?:-\d+\.\d+)?/);
  const sectionHint = secMatch ? secMatch[1] : "";
  return { episodeCode, episodeNum, sectionHint };
}

export function buildCourseLectureEntry(
  path: string,
  rootPath: string,
  frontmatter?: Record<string, unknown>,
): CourseLectureEntry | null {
  const normalizedRoot = rootPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const normalizedPath = path.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalizedRoot || !normalizedPath.endsWith(".md")) return null;
  if (!normalizedPath.startsWith(`${normalizedRoot}/`)) return null;

  const rel = normalizedPath.slice(normalizedRoot.length + 1);
  const parts = rel.split("/").filter(Boolean);
  if (parts.length < 2) return null;

  const subjectDir = parts[0];
  const fileName = parts[parts.length - 1];
  const seriesDir = parts.length >= 3 ? parts[1] : "";
  const fm = frontmatter ?? {};
  const title = cleanText(fm.title) || fileName.replace(/\.md$/i, "");
  const courseSeries = cleanText(fm.course_series);
  const reviewStatus = cleanText(fm.review_status) || "未看";
  const bvid = cleanText(fm.bvid);
  const seriesKind = inferCourseSeriesKind(rel, courseSeries);
  const { episodeCode, episodeNum, sectionHint } = parseLectureMarkers(fileName, title);

  return {
    path: normalizedPath,
    fileName,
    title,
    subjectDir,
    seriesDir,
    seriesKind,
    episodeCode,
    episodeNum,
    reviewStatus,
    sectionHint,
    courseSeries,
    bvid,
  };
}

export function listCourseArchiveSubjects(entries: readonly CourseLectureEntry[]): Array<{
  subjectDir: string;
  total: number;
  knowledgeCount: number;
  exerciseCount: number;
  watchedCount: number;
}> {
  const map = new Map<string, { total: number; knowledgeCount: number; exerciseCount: number; watchedCount: number }>();
  for (const e of entries) {
    let bucket = map.get(e.subjectDir);
    if (!bucket) {
      bucket = { total: 0, knowledgeCount: 0, exerciseCount: 0, watchedCount: 0 };
      map.set(e.subjectDir, bucket);
    }
    bucket.total += 1;
    if (e.seriesKind === "exercise") bucket.exerciseCount += 1;
    else bucket.knowledgeCount += 1;
    if (e.reviewStatus && e.reviewStatus !== "未看") bucket.watchedCount += 1;
  }
  return [...map.entries()]
    .map(([subjectDir, counts]) => ({ subjectDir, ...counts }))
    .sort((a, b) => a.subjectDir.localeCompare(b.subjectDir, "zh-CN"));
}

export function filterCourseLectures(
  entries: readonly CourseLectureEntry[],
  filter: CourseArchiveFilter,
): CourseLectureEntry[] {
  const subject = cleanText(filter.subjectDir);
  const seriesFilter = filter.seriesFilter ?? "all";
  const query = cleanText(filter.query).toLowerCase();

  return entries
    .filter(e => {
      if (subject && e.subjectDir !== subject) return false;
      if (seriesFilter !== "all" && e.seriesKind !== seriesFilter) return false;
      if (!query) return true;
      return `${e.title}\n${e.fileName}\n${e.episodeCode}\n${e.seriesDir}\n${e.courseSeries}`
        .toLowerCase()
        .includes(query);
    })
    .sort((a, b) => {
      if (a.seriesKind !== b.seriesKind) return a.seriesKind === "knowledge" ? -1 : 1;
      if (a.episodeNum !== b.episodeNum && a.episodeNum > 0 && b.episodeNum > 0) {
        return a.episodeNum - b.episodeNum;
      }
      return a.fileName.localeCompare(b.fileName, "zh-CN");
    });
}

function subjectCanonicalKey(raw: string): string {
  if (/计网|计算机网络/.test(raw)) return "net";
  if (/计组|计算机组成/.test(raw)) return "co";
  if (/操作系统|\bOS\b/i.test(raw)) return "os";
  if (/数据结构/.test(raw)) return "ds";
  if (/数学/.test(raw)) return "math";
  return raw;
}

/** Find the closest matching archived lecture note for a practice question. */
export function findLectureForQuestion(
  question: Pick<QuestionItem, "subject" | "source" | "chapter" | "title_summary" | "knowledge_tags" | "image_paths"> & { analysis?: string },
  lectures: readonly CourseLectureEntry[],
): CourseLectureEntry | null {
  if (!lectures.length) return null;

  // 0. Exact `视频切片：...` citation inside question analysis (maps past 408 exams directly to Wangdao exercise slices)
  const citedSlice = extractVideoSliceFromAnalysis(question.analysis);
  if (citedSlice) {
    const exact = lectures.find(l => l.fileName.replace(/\.md$/i, "") === citedSlice);
    if (exact) return exact;
    const epMatch = citedSlice.match(/(?:^|_)(P\d{1,4})(?:_|$)/i);
    if (epMatch) {
      const code = epMatch[1].toUpperCase();
      const subjKey = subjectCanonicalKey(`${citedSlice} ${question.subject}`);
      const seriesHint = /习题/.test(citedSlice) ? "exercise" : /精讲/.test(citedSlice) ? "knowledge" : "";
      const hit = lectures.find(
        l =>
          l.episodeCode === code
          && subjectCanonicalKey(l.subjectDir) === subjKey
          && (!seriesHint || l.seriesKind === seriesHint),
      );
      if (hit) return hit;
    }
  }

  // 1. Direct image frame path match (e.g. `.../408-计算机组成原理/王道_2027习题讲解/assets/王道2027计组习题_P104_...`)
  for (const imgPath of question.image_paths) {
    const epMatch = imgPath.match(/(?:^|[_/])(P\d{1,4})(?:_|\.)/i);
    const subjKey = subjectCanonicalKey(`${imgPath} ${question.subject}`);
    if (epMatch) {
      const code = epMatch[1].toUpperCase();
      const seriesHint = /习题/.test(imgPath) ? "exercise" : /精讲/.test(imgPath) ? "knowledge" : "";
      const hit = lectures.find(
        l =>
          l.episodeCode === code
          && subjectCanonicalKey(l.subjectDir) === subjKey
          && (!seriesHint || l.seriesKind === seriesHint),
      );
      if (hit) return hit;
    }
  }

  const qSubjKey = subjectCanonicalKey(question.subject);
  const sameSubject = lectures.filter(l => subjectCanonicalKey(l.subjectDir) === qSubjKey);
  if (!sameSubject.length) return null;

  // 2. Section prefix match for Wangdao exercises (`1.2-T1` -> `1.2`)
  const secMatch = question.source.match(/(\d+\.\d+)-T\d+/i);
  if (secMatch) {
    const sec = secMatch[1];
    const exHit = sameSubject.find(l => l.seriesKind === "exercise" && l.title.includes(sec));
    if (exHit) return exHit;
    const knHit = sameSubject.find(l => l.seriesKind === "knowledge" && l.title.includes(sec));
    if (knHit) return knHit;
  }

  // 3. Chapter or knowledge tag overlap (prefer knowledge lecture for concepts)
  const chapterPrefix = question.chapter.replace(/^Ch\d+-/i, "").trim();
  const tokens = [...question.knowledge_tags, chapterPrefix]
    .map(t => t.replace(/^(?:408-|王道2027-)/, "").trim())
    .filter(t => t.length >= 2);

  let bestScore = 0;
  let bestEntry: CourseLectureEntry | null = null;
  for (const l of sameSubject) {
    let score = l.seriesKind === "knowledge" ? 1 : 0;
    for (const tok of tokens) {
      if (l.title.includes(tok) || l.fileName.includes(tok)) {
        score += tok.length >= 4 ? 10 : 5;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestEntry = l;
    }
  }
  if (bestScore >= 5 && bestEntry) return bestEntry;

  return sameSubject.find(l => l.seriesKind === "knowledge") ?? sameSubject[0];
}

/** Map a lecture note back to the matching question bank shard + optional chapter/query filter. */
export function findQuestionBankTargetForLecture(
  lecture: Pick<CourseLectureEntry, "subjectDir" | "seriesKind" | "sectionHint" | "title">,
  banks: readonly QuestionBankManifestEntry[],
): QuestionBankJumpTarget | null {
  if (!banks.length) return null;
  const subjKey = subjectCanonicalKey(lecture.subjectDir);
  const sameSubj = banks.filter(b => subjectCanonicalKey(b.subject) === subjKey);
  if (!sameSubj.length) return null;

  // Prefer Wangdao shard for Wangdao lecture/exercise videos, fall back to 408 shard
  const picked =
    (lecture.seriesKind === "exercise"
      ? sameSubj.find(b => b.subject.includes("王道"))
      : sameSubj.find(b => b.subject.includes("王道")))
    ?? sameSubj[0];

  const chMatch = lecture.sectionHint.match(/^(\d+)\./);
  const chPad = chMatch ? `Ch${chMatch[1].padStart(2, "0")}` : "";
  const queryHint = lecture.sectionHint && picked.subject.includes("王道")
    ? `${lecture.sectionHint}-T`
    : lecture.title.replace(/^(?:计网|计组|操作系统|数据结构)\d+(?:\.\d+)?(?:选择|综合|大题)?[\d-]*/, "").trim();

  return {
    subjectFile: picked.file,
    ...(chPad ? { chapterHint: chPad } : {}),
    ...(queryHint && queryHint.length >= 2 ? { queryHint: queryHint.slice(0, 12) } : {}),
  };
}
