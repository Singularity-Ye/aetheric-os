export type IntelligenceScopeFilter = "attention" | "relevant" | "all";
export type IntelligenceViewMode = "timeline" | "author";

export interface IntelligenceEntry {
  id: string;
  platform: string;
  title: string;
  summary: string;
  url?: string;
  author?: string;
  authorKey: string;
  signalLevel: string;
  confidence?: number;
  relevant: boolean;
  shouldNotify: boolean;
  tags: string[];
  capturedAt: number;
  resultPath?: string;
}

export interface AuthorBucket {
  authorKey: string;
  displayName: string;
  platform: string;
  total: number;
  attentionCount: number;
  latestAt: number;
}

export interface IntelligenceTimeBucket {
  label: string;
  items: IntelligenceEntry[];
}

export interface ParsedBriefing {
  fact: string;
  imageRead?: string;
  verdict?: string;
}

const KNOWN_AUTHOR_LABELS: Record<string, { short: string; full: string }> = {
  thsottiaux: { short: "Tibo", full: "Tibo (OpenAI 产品经理 @thsottiaux)" },
  pluvio9yte: { short: "雪踏乌云", full: "雪踏乌云 (@Pluvio9yte)" },
  astronaut_1216: { short: "叫我阿杭", full: "叫我阿杭 (@Astronaut_1216)" },
  _mohansolo: { short: "Varun Mohan", full: "Varun Mohan (Antigravity 负责人 @_mohansolo)" },
};

const PLATFORM_SOURCE_LABELS: Record<string, string> = {
  微信: "微信速记",
  bilibili: "B站采集",
  douyin: "抖音采集",
  xiaohongshu: "小红书采集",
  x: "X 采集",
};

/** Normalize an initiator/author label into a stable case-insensitive grouping key. */
export function resolveAuthorKey(author: unknown, platform: string): string {
  const raw = typeof author === "string" ? author.trim() : "";
  if (raw) {
    const clean = raw.replace(/^@+/, "").trim().toLowerCase();
    if (clean) return clean;
  }
  return PLATFORM_SOURCE_LABELS[platform] || (platform ? `${platform} 采集` : "未署名信源");
}

/** Format a friendly display name (and full tooltip label) for an author key. */
export function formatAuthorDisplay(authorKey: string, rawAuthor?: string): { short: string; full: string } {
  const known = KNOWN_AUTHOR_LABELS[authorKey];
  if (known) return known;
  const fallback = rawAuthor ? rawAuthor.trim() : authorKey;
  return { short: fallback, full: fallback };
}

/** Aggregate daemon signals and local inbox intelligence notes without duplicates. */
export function collectIntelligenceItems(plugin: any, localReadIds: ReadonlySet<string>): IntelligenceEntry[] {
  const daemonItems = plugin?.hamasxiangAdapter?.getIntelligence?.() ?? [];
  const inboxRoot = plugin?.pathResolver?.getInboxRoot?.() ?? "00_松果池（收件箱）";
  const inboxFiles = plugin?.indexService?.listFiles?.(inboxRoot) ?? [];

  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const normalizedDaemon: IntelligenceEntry[] = [];

  for (const d of daemonItems) {
    if (d.url) seenUrls.add(d.url);
    if (d.title) seenTitles.add(String(d.title).trim().toLowerCase());
    const id = String(d.id || d.url || d.title || Math.random());
    const platform = String(d.platform || "网页");
    const author = typeof d.author === "string" ? d.author : undefined;
    normalizedDaemon.push({
      id,
      platform,
      title: String(d.title || "未命名情报"),
      summary: String(d.summary || ""),
      url: d.url || undefined,
      author,
      authorKey: resolveAuthorKey(author, platform),
      signalLevel: String(d.signalLevel || "medium"),
      confidence: typeof d.confidence === "number" ? d.confidence : undefined,
      relevant: Boolean(d.relevant),
      shouldNotify: Boolean(d.shouldNotify) && !localReadIds.has(id),
      tags: Array.isArray(d.tags) ? d.tags : [],
      capturedAt: typeof d.capturedAt === "number" ? d.capturedAt : Date.now(),
      resultPath: d.resultPath || undefined,
    });
  }

  const inboxItems: IntelligenceEntry[] = [];
  for (const file of inboxFiles) {
    if (file.extension?.toLowerCase() !== "md") continue;
    const fm = file.frontmatter || {};
    const normPath = String(file.path || "").replace(/\\/g, "/");

    const isWechat =
      normPath.includes("微信想法") ||
      fm.source_platform === "wechat" ||
      fm.source_platform === "weixin" ||
      fm.source === "weixin-hermes" ||
      fm.source === "weixin-capture-note" ||
      fm.channel === "wechat" ||
      fm.channel === "weixin";
    const isX = normPath.includes("X情报") || fm.source_platform === "x" || fm.source_platform === "twitter";
    const isBili = normPath.includes("B站") || fm.source_platform === "bilibili";
    const isXhs = normPath.includes("小红书") || fm.source_platform === "xiaohongshu";
    const isDouyin = normPath.includes("抖音") || fm.source_platform === "douyin";
    const isRadar =
      fm.area === "radar" ||
      fm.rail_area === "radar" ||
      fm.type === "radar_signal" ||
      fm.signal_level === "high" ||
      fm.record_role === "evidence";

    if (!isWechat && !isX && !isRadar && !isBili && !isXhs && !isDouyin) continue;

    const url = fm.url || fm.source_url || "";
    if (url && seenUrls.has(url)) continue;
    if (seenTitles.has(String(file.title || "").trim().toLowerCase())) continue;

    let platform = "其他";
    if (isWechat) platform = "微信";
    else if (isX) platform = "x";
    else if (isBili) platform = "bilibili";
    else if (isXhs) platform = "xiaohongshu";
    else if (isDouyin) platform = "douyin";

    const id = `vault-inbox-${file.path}`;
    const relevant =
      fm.is_relevant === true ||
      fm.relevant === true ||
      fm.signal === "high" ||
      fm.signal_level === "high" ||
      isWechat ||
      isRadar;
    const rawNotify =
      fm.should_notify === true ||
      (fm.should_notify !== false &&
        (fm.status === "candidate" || fm.status === "captured" || fm.review_state === "awaiting_verification" || isWechat));
    const author =
      fm.author_name ||
      fm.nickname ||
      fm.uploader ||
      fm.up_name ||
      fm.author ||
      (isWechat ? "微信速记" : undefined);

    inboxItems.push({
      id,
      platform,
      title: String(file.title || file.name || "未命名情报"),
      summary: String(fm.summary || fm.description || fm.事实摘要 || fm.入选原因 || "知识库收件箱情报"),
      url: url || undefined,
      author,
      authorKey: resolveAuthorKey(author, platform),
      signalLevel: String(fm.signal_level || (relevant ? "high" : "medium")),
      confidence: typeof fm.confidence === "number" ? fm.confidence : 0.95,
      relevant,
      shouldNotify: rawNotify && !localReadIds.has(id),
      tags: Array.isArray(file.tags) ? file.tags : [],
      capturedAt: file.mtime || Date.now(),
      resultPath: file.path,
    });
  }

  return [...normalizedDaemon, ...inboxItems].sort((a, b) => {
    const attentionDelta = Number(b.shouldNotify) - Number(a.shouldNotify);
    if (attentionDelta) return attentionDelta;
    const relevanceDelta = Number(b.relevant) - Number(a.relevant);
    if (relevanceDelta) return relevanceDelta;
    return b.capturedAt - a.capturedAt;
  });
}

/** Build author/initiator summary buckets ranked by pending attention and recency. */
export function buildAuthorBuckets(items: readonly IntelligenceEntry[]): AuthorBucket[] {
  const map = new Map<string, AuthorBucket>();
  for (const item of items) {
    const existing = map.get(item.authorKey);
    const display = formatAuthorDisplay(item.authorKey, item.author);
    if (!existing) {
      map.set(item.authorKey, {
        authorKey: item.authorKey,
        displayName: display.short,
        platform: item.platform,
        total: 1,
        attentionCount: item.shouldNotify ? 1 : 0,
        latestAt: item.capturedAt,
      });
    } else {
      existing.total += 1;
      if (item.shouldNotify) existing.attentionCount += 1;
      if (item.capturedAt > existing.latestAt) existing.latestAt = item.capturedAt;
    }
  }
  return [...map.values()].sort((a, b) => {
    if (b.attentionCount !== a.attentionCount) return b.attentionCount - a.attentionCount;
    if (b.total !== a.total) return b.total - a.total;
    return b.latestAt - a.latestAt;
  });
}

/** Apply scope, platform, author, and keyword filters uniformly. */
export function filterIntelligenceItems(
  items: readonly IntelligenceEntry[],
  opts: {
    filter: IntelligenceScopeFilter;
    platformFilter: string;
    authorFilter: string;
    searchQuery: string;
  },
): IntelligenceEntry[] {
  const q = opts.searchQuery.trim().toLowerCase();
  return items.filter(item => {
    if (opts.platformFilter !== "all" && item.platform !== opts.platformFilter) return false;
    if (opts.authorFilter !== "all" && item.authorKey !== opts.authorFilter) return false;
    if (opts.filter === "attention" && !item.shouldNotify) return false;
    if (opts.filter === "relevant" && !item.relevant) return false;
    if (q) {
      const hay = `${item.title}\n${item.author || ""}\n${item.authorKey}\n${item.summary}\n${item.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Group items into clean calendar time buckets (今天 / 昨天 / 近 7 天 / 更早). */
export function groupItemsByTimeBucket(
  items: readonly IntelligenceEntry[],
  nowMs: number = Date.now(),
): IntelligenceTimeBucket[] {
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const oneDay = 86_400_000;
  const startOfYesterday = startOfToday - oneDay;
  const startOfWeek = startOfToday - 6 * oneDay;

  const buckets: Record<string, IntelligenceEntry[]> = {
    今天: [],
    昨天: [],
    "近 7 天": [],
    更早: [],
  };
  for (const item of items) {
    const ts = item.capturedAt || 0;
    if (ts >= startOfToday) buckets["今天"].push(item);
    else if (ts >= startOfYesterday) buckets["昨天"].push(item);
    else if (ts >= startOfWeek) buckets["近 7 天"].push(item);
    else buckets["更早"].push(item);
  }
  return Object.entries(buckets)
    .filter(([, list]) => list.length > 0)
    .map(([label, list]) => ({ label, items: list }));
}

/** Parse structured "事实摘要 / 配图识读 / 蛤蟆祥研判" segments from a summary string. */
export function parseIntelligenceBriefing(rawSummary: string): ParsedBriefing {
  const text = (rawSummary || "").replace(/\s+/g, " ").trim();
  if (!text) return { fact: "暂无详细摘要。" };

  const pattern = /(事实摘要|配图识读|蛤蟆祥研判|入选原因)[:：]\s*/g;
  const matches: Array<{ key: string; index: number; end: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    matches.push({ key: match[1], index: match.index, end: pattern.lastIndex });
  }
  if (matches.length === 0) {
    return { fact: text };
  }

  let fact = "";
  let imageRead: string | undefined;
  let verdict: string | undefined;

  const prefix = text.slice(0, matches[0].index).trim();
  if (prefix) fact = prefix;

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const segment = text.slice(cur.end, nextStart).trim();
    if (!segment) continue;
    if (cur.key === "事实摘要") fact = fact ? `${fact}\n${segment}` : segment;
    else if (cur.key === "配图识读") imageRead = segment;
    else verdict = verdict ? `${verdict}\n${segment}` : segment;
  }

  return {
    fact: fact || text,
    imageRead,
    verdict,
  };
}
