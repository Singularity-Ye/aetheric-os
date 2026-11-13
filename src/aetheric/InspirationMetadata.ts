import { App, TFile, normalizePath } from "obsidian";
import type { KnowledgeNodeViewModel } from "./types";

export interface InspirationMediaRef {
  value: string;
  remote: boolean;
  localPath?: string;
  alt?: string;
}

export interface InspirationMediaViewModel {
  refs: InspirationMediaRef[];
  cover: InspirationMediaRef | null;
}

export function getFrontmatterText(file: KnowledgeNodeViewModel, key: string): string {
  const value = file.frontmatter[key];
  if (typeof value === "string" || typeof value === "number") return String(value);
  return "";
}

export function getFrontmatterValue(file: KnowledgeNodeViewModel, key: string): unknown {
  return file.frontmatter[key];
}

export function normalizeInspirationMediaRef(value: unknown): InspirationMediaRef | null {
  const normalizeString = (candidate: unknown): { value: string; remote: boolean } | null => {
    if (typeof candidate !== "string") return null;
    const text = candidate.trim().replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
    if (!text || text.includes("\0")) return null;
    if (/^https?:\/\//i.test(text)) return { value: text, remote: true };
    if (/^(?:[a-z]:[\\/]|[\\/]{1,2})/i.test(text)) return null;
    const pathValue = normalizePath(text.replace(/^\.\//, ""));
    return pathValue ? { value: pathValue, remote: false } : null;
  };

  if (typeof value === "string") {
    const normalized = normalizeString(value);
    return normalized ? { ...normalized } : null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const localCandidate = ["local_path", "localPath", "path"].map(key => record[key]).find(Boolean);
  const remoteCandidate = ["url", "src", "currentSrc", "urlDefault", "urlPre", "url_pre", "original", "originalUrl"]
    .map(key => record[key])
    .find(Boolean);
  const local = normalizeString(localCandidate);
  const remote = normalizeString(remoteCandidate);
  const selected = remote?.remote ? remote : local;
  if (!selected) return null;
  const alt = typeof record.alt === "string" ? record.alt.trim() : typeof record.title === "string" ? record.title.trim() : "";
  return {
    value: selected.value,
    remote: selected.remote,
    localPath: local && !local.remote ? local.value : undefined,
    alt: alt || undefined,
  };
}

export function collectInspirationMedia(app: App, file: KnowledgeNodeViewModel): InspirationMediaViewModel {
  const frontmatter = file.frontmatter as Record<string, unknown>;
  const refs: InspirationMediaRef[] = [];
  const coverRefs: InspirationMediaRef[] = [];
  const seen = new Set<string>();
  const addRef = (value: unknown, cover = false): void => {
    if (Array.isArray(value)) {
      value.forEach(item => addRef(item, cover));
      return;
    }
    const ref = normalizeInspirationMediaRef(value);
    if (!ref) return;
    const key = `${ref.remote ? "remote" : "vault"}:${ref.value}:${ref.localPath ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      refs.push(ref);
    }
    if (cover && !coverRefs.some(item => `${item.remote}:${item.value}` === `${ref.remote}:${ref.value}`)) coverRefs.push(ref);
  };
  const readPacket = (packet: unknown): void => {
    if (!packet || typeof packet !== "object" || Array.isArray(packet)) return;
    const record = packet as Record<string, unknown>;
    for (const key of ["cover_image", "coverImage", "cover"]) addRef(record[key], true);
    for (const key of ["images", "image_list", "imageList"]) addRef(record[key]);
    readPacket(record.media);
  };

  for (const key of ["cover_image", "coverImage", "cover"]) addRef(getFrontmatterValue(file, key), true);
  for (const key of ["images", "image_list", "imageList"]) addRef(getFrontmatterValue(file, key));
  for (const key of ["evidence_packet", "evidencePacket", "evidence"]) readPacket(frontmatter[key]);
  readPacket(frontmatter.media);

  const abstract = app.vault.getAbstractFileByPath(file.path);
  if (abstract instanceof TFile) {
    const cache = app.metadataCache.getFileCache(abstract);
    for (const embed of cache?.embeds ?? []) {
      if (typeof embed.link === "string") addRef(embed.link);
    }
  }

  return { refs, cover: coverRefs[0] ?? refs[0] ?? null };
}

export function resolveInspirationMediaSrc(app: App, file: KnowledgeNodeViewModel, ref: InspirationMediaRef): string | null {
  const rawPaths = (ref.remote ? [ref.value, ref.localPath] : [ref.localPath, ref.value])
    .filter((value): value is string => Boolean(value));
  const parentPath = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
  for (const rawPath of rawPaths) {
    const normalized = normalizePath(rawPath);
    const candidates = [
      parentPath ? normalizePath(`${parentPath}/${normalized}`) : normalized,
      normalized,
    ];
    for (const candidate of candidates) {
      const abstract = app.vault.getAbstractFileByPath(candidate);
      if (abstract instanceof TFile) return app.vault.getResourcePath(abstract);
    }
  }
  return ref.remote ? ref.value : null;
}

export function getInspirationSourceUrl(file: KnowledgeNodeViewModel): string {
  for (const key of ["source_url", "sourceUrl", "url", "canonical_url", "canonicalUrl"]) {
    const value = getFrontmatterText(file, key).trim();
    if (/^https?:\/\//i.test(value)) return value;
  }
  return "";
}

export function getInspirationStatus(file: KnowledgeNodeViewModel): { label: string; className: string } {
  const refinementStatus = getFrontmatterText(file, "refinement_status");
  const legacyStatus = getFrontmatterText(file, "status") || file.lifecycleStatus || "captured";
  const reviewState = getFrontmatterText(file, "review_state");
  if (reviewState === "historical") return { label: "历史资料", className: "is-captured" };
  if (reviewState === "duplicate") return { label: "来源证据", className: "is-captured" };
  if (!["archived", "refined", "reviewed", "scheduled"].includes(legacyStatus)
    && !["refined", "refining", "failed", "blocked", "interrupted"].includes(refinementStatus)) {
    if (reviewState === "awaiting_execution") return { label: "待落实", className: "is-pending" };
    if (reviewState === "awaiting_verification") return { label: "待复核", className: "is-pending" };
  }
  const status = legacyStatus === "archived"
    ? "archived"
    : ["refined", "refining", "failed", "blocked", "interrupted"].includes(refinementStatus)
      ? refinementStatus
      : legacyStatus;
  const labels: Record<string, string> = {
    captured: "已捕获",
    candidate: "待整理",
    refining: "整理中",
    refined: "已整理",
    failed: "整理失败",
    blocked: "整理受阻",
    interrupted: "整理中断",
    scheduled: "已挂接计划",
    archived: "已归档",
    pending: "待整理",
    reviewed: "已整理",
    draft_pending_confirm: "待确认",
    synced: "已入库",
    captured_local_ack_pending: "同步待确认",
    bridge_queued_local_captured: "本机已接收",
  };
  const className = ["failed", "blocked", "interrupted"].includes(status)
    ? "is-failed"
    : status === "archived"
    ? "is-captured"
    : ["candidate", "refining", "pending", "captured"].includes(status)
    ? "is-pending"
    : ["refined", "scheduled", "reviewed", "synced"].includes(status)
    ? "is-synced"
    : "is-captured";
  return { label: labels[status] ?? status, className };
}

export function getInspirationCapturedTime(file: KnowledgeNodeViewModel): number {
  const value = getFrontmatterText(file, "captured_at") || getFrontmatterText(file, "created_at");
  const stamp = value ? Date.parse(value) : NaN;
  return Number.isFinite(stamp) ? stamp : file.mtime;
}

export function getInspirationDate(file: KnowledgeNodeViewModel): string {
  const capturedAt = getFrontmatterText(file, "captured_at") || getFrontmatterText(file, "created_at");
  const date = capturedAt ? new Date(capturedAt) : new Date(file.mtime);
  if (Number.isNaN(date.getTime())) return "时间未知";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function getInspirationFreshness(file: KnowledgeNodeViewModel): { label: string; className: string } {
  const explicit = getFrontmatterText(file, "freshness").toLowerCase();
  if (explicit === "hot" || explicit === "fresh" || explicit === "新鲜") return { label: "新鲜", className: "is-fresh" };
  if (explicit === "warm" || explicit === "recent" || explicit === "近期") return { label: "近期", className: "is-recent" };
  if (explicit === "evergreen" || explicit === "常青") return { label: "常青", className: "is-evergreen" };
  if (explicit === "expired" || explicit === "stale" || explicit === "过期") return { label: "过期", className: "is-expired" };
  const capturedAt = getFrontmatterText(file, "captured_at") || getFrontmatterText(file, "created_at");
  const date = capturedAt ? new Date(capturedAt) : new Date(file.mtime);
  const ageDays = Number.isFinite(date.getTime()) ? Math.max(0, (Date.now() - date.getTime()) / 86400000) : Infinity;
  if (ageDays <= 3) return { label: "新鲜", className: "is-fresh" };
  if (ageDays <= 14) return { label: "近期", className: "is-recent" };
  return { label: "沉淀", className: "is-evergreen" };
}

export function getInspirationValue(file: KnowledgeNodeViewModel): string {
  const raw = getFrontmatterText(file, "value_score") || getFrontmatterText(file, "priority");
  const score = Number(raw);
  return Number.isFinite(score) && raw.trim() ? `价值 ${score}` : "价值未评估";
}

export function getInspirationSummary(file: KnowledgeNodeViewModel): string {
  for (const key of ["summary", "excerpt", "preview", "description"]) {
    const value = getFrontmatterText(file, key).replace(/\s+/g, " ").trim();
    if (value) return value.slice(0, 92);
  }
  const source = getFrontmatterText(file, "source");
  return source ? `来源：${source}` : "点击打开来源笔记，继续补充这张灵感卡";
}

export function getInspirationDisplayTitle(file: KnowledgeNodeViewModel): string {
  const generic = /^(?:x\s*情报|x\s*动态|@?[\w.-]+\s+x\s*动态)$/iu;
  for (const key of ["title_zh", "topic_title", "title"]) {
    const value = getFrontmatterText(file, key).replace(/\s+/g, " ").trim();
    if (value && !generic.test(value)) return value;
  }
  if (file.title && !generic.test(file.title.trim())) return file.title;
  const summary = getInspirationSummary(file).replace(/\s+/g, " ").trim();
  if (summary && !summary.startsWith("来源：") && !summary.startsWith("点击打开")) {
    return summary.slice(0, 56).replace(/[，。；;:,：\s]+$/u, "");
  }
  return file.basename;
}

export function buildInspirationPrompt(file: KnowledgeNodeViewModel): string {
  return [
    "请整理当前上下文中的这条收件箱素材，作为 Aetheric OS 的灵感卡处理。",
    `来源笔记：${file.path}`,
    "先不要改写、移动、覆盖或删除原始卷宗，也不要直接创建正式笔记。请在当前对话输出：",
    "1. 一句话核心；",
    "2. 3–7 条高密度事实或方法；",
    "3. 可迁移到我的项目/写作/生活的灵感；",
    "4. 建议归入的领域与关键词；",
    "5. 是否值得深化为正式笔记，以及推荐落点；",
    "6. 一个可排入日程的最小下一步。",
    "如果素材价值很低或已经过时，请明确标记并给出归档建议。等我说“落库”后，再按工作台流程写入。",
  ].join("\n");
}
