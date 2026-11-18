import { Notice, TFile, setIcon } from "obsidian";
import { attachMiddleClickOpen } from "../ui/AosUI";
import { attachHorizontalDragScroll } from "../ui/DragScrollHelper";
import {
  buildAuthorBuckets,
  collectIntelligenceItems,
  filterIntelligenceItems,
  formatAuthorDisplay,
  groupItemsByTimeBucket,
  parseIntelligenceBriefing,
  type AuthorBucket,
  type IntelligenceEntry,
  type IntelligenceScopeFilter,
  type IntelligenceViewMode,
} from "../IntelligenceData";

export interface IntelligencePageContext {
  plugin: any;
  metric: (parent: HTMLElement, label: string, value: string, detail: string) => HTMLElement;
  actionButton: (parent: HTMLElement, text: string, onClick: () => void | Promise<void>) => HTMLElement;
  formatSnapshotTime: (timestamp: number) => string;
  xWatchLabel: (xWatch?: any) => string;
  refreshIntelligence: () => void | Promise<void>;
  runXWatch: () => void | Promise<void>;
  openFileByPath: (path: string, options?: { newTab?: boolean }) => void;
  getFilter: () => IntelligenceScopeFilter;
  setFilter: (f: IntelligenceScopeFilter) => void;
  getPlatformFilter: () => string;
  setPlatformFilter: (p: string) => void;
  rerender: () => void;
}

/**
 * IntelligencePage: Song-dynasty warm-parchment Master-Detail observatory
 * with horizontal initiator/author rail, collapsible author grouping, and
 * structured 3-part briefing preview.
 */
export class IntelligencePage {
  private searchQuery = "";
  private authorFilter = "all";
  private viewMode: IntelligenceViewMode = "timeline";
  private selectedItemId: string | null = null;
  private expandedAuthors = new Set<string>();
  private localReadIds = new Set<string>();
  private bodyEl: HTMLDivElement | null = null;

  constructor(private context: IntelligencePageContext) {}

  mount(parent: HTMLElement): void {
    parent.empty();
    const snapshot = this.context.plugin.hamasxiangAdapter.getSnapshot();
    const items = collectIntelligenceItems(this.context.plugin, this.localReadIds);

    const page = parent.createDiv({ cls: "aos-page aos-intelligence-page" });
    this.renderCockpitHeader(page, snapshot, items);
    this.renderToolbar(page, items);

    this.bodyEl = page.createDiv({ cls: "aos-intel-dynamic-body" });
    this.renderDynamicBody(items);
  }

  private renderCockpitHeader(page: HTMLElement, snapshot: any, items: readonly IntelligenceEntry[]): void {
    const cockpit = page.createDiv({ cls: "aos-intel-cockpit" });
    const left = cockpit.createDiv({ cls: "aos-intel-cockpit-left" });
    left.createDiv({ cls: "aos-intel-cockpit-title", text: "情报 Intelligence" });

    const statusPill = left.createDiv({
      cls: `aos-intel-status-pill ${snapshot.online ? "is-online" : "is-offline"}`,
    });
    statusPill.createSpan({ cls: "aos-capture-health-dot" });
    statusPill.createSpan({
      text: snapshot.online
        ? `Daemon 在线${snapshot.checkedAt ? ` · ${this.context.formatSnapshotTime(snapshot.checkedAt)}` : ""}`
        : "Daemon 离线快照",
    });

    const resourceErrors = this.context.plugin.hamasxiangAdapter.getResourceErrors();
    if (resourceErrors.length) {
      statusPill.createSpan({
        cls: "aos-capture-health-warning",
        text: `(${resourceErrors.length} 项异常)`,
        attr: { title: resourceErrors.map((e: any) => `${e.resource}: ${e.message}`).join("\n") },
      });
    }

    const kpis = left.createDiv({ cls: "aos-intel-kpi-strip" });
    const addKpi = (label: string, value: number | string) => {
      const chip = kpis.createSpan({ cls: "aos-intel-kpi-chip" });
      chip.createSpan({ text: label });
      chip.createEl("strong", { text: String(value) });
    };
    addKpi("总计", items.length);
    addKpi("高相关", items.filter(i => i.relevant).length);
    addKpi("待处理", items.filter(i => i.shouldNotify).length);
    addKpi("巡检", this.context.xWatchLabel(snapshot.xWatch));

    const actions = cockpit.createDiv({ cls: "aos-intel-cockpit-actions" });
    this.context.actionButton(actions, "刷新情报", () => this.context.refreshIntelligence());
    this.context.actionButton(actions, "立即巡检 X", () => this.context.runXWatch());
  }

  private renderToolbar(page: HTMLElement, items: readonly IntelligenceEntry[]): void {
    // Search + Scope + View Mode on clean Row 1; Platform pills on Row 2
    const toolbar = page.createDiv({ cls: "aos-intel-toolbar" });

    // Search input (kept outside bodyEl so typing never loses focus)
    const searchWrap = toolbar.createDiv({ cls: "aos-intel-search-wrap" });
    const searchIcon = searchWrap.createSpan({ cls: "aos-intel-search-icon" });
    setIcon(searchIcon, "search");
    const input = searchWrap.createEl("input", {
      cls: "aos-intel-search-input",
      attr: { type: "text", placeholder: "搜索标题、@发起人、标签或摘要…", value: this.searchQuery },
    });
    input.value = this.searchQuery;
    const clearBtn = searchWrap.createEl("button", {
      cls: "aos-intel-search-clear",
      text: "✕",
      attr: { type: "button", title: "清空搜索" },
    });
    clearBtn.style.display = this.searchQuery ? "inline-flex" : "none";

    input.addEventListener("input", () => {
      this.searchQuery = input.value;
      clearBtn.style.display = this.searchQuery ? "inline-flex" : "none";
      this.refreshBodyOnly();
    });
    clearBtn.addEventListener("click", () => {
      this.searchQuery = "";
      input.value = "";
      clearBtn.style.display = "none";
      this.refreshBodyOnly();
      input.focus();
    });

    // Scope pills
    const activeFilter = this.context.getFilter();
    const scopeGroup = toolbar.createDiv({ cls: "aos-intel-filter-group" });
    const addScope = (filter: IntelligenceScopeFilter, label: string, count: number) => {
      const btn = scopeGroup.createEl("button", {
        cls: "aos-intel-pill",
        text: `${label} ${count}`,
        attr: { type: "button", "aria-pressed": String(activeFilter === filter) },
      });
      btn.classList.toggle("is-active", activeFilter === filter);
      btn.addEventListener("click", () => {
        this.context.setFilter(filter);
        this.context.rerender();
      });
    };
    addScope("attention", "需处理", items.filter(i => i.shouldNotify).length);
    addScope("relevant", "高相关", items.filter(i => i.relevant).length);
    addScope("all", "全部", items.length);

    // View mode toggle (timeline vs collapsible author groups)
    const viewToggle = toolbar.createDiv({ cls: "aos-intel-view-toggle" });
    const addViewBtn = (mode: IntelligenceViewMode, label: string) => {
      const btn = viewToggle.createEl("button", {
        cls: "aos-intel-view-btn",
        text: label,
        attr: { type: "button" },
      });
      btn.classList.toggle("is-active", this.viewMode === mode);
      btn.addEventListener("click", () => {
        if (this.viewMode === mode) return;
        this.viewMode = mode;
        this.context.rerender();
      });
    };
    addViewBtn("timeline", "时间流");
    addViewBtn("author", "按信源");

    // Row 2: Platform pills
    const activePlatform = this.context.getPlatformFilter();
    const platformToolbar = page.createDiv({ cls: "aos-intel-toolbar" });
    const platformCounts = new Map<string, number>();
    for (const item of items) {
      platformCounts.set(item.platform, (platformCounts.get(item.platform) || 0) + 1);
    }
    const platformGroup = platformToolbar.createDiv({ cls: "aos-intel-filter-group" });
    for (const platform of ["all", ...[...platformCounts.keys()].sort()]) {
      const count = platform === "all" ? items.length : platformCounts.get(platform) || 0;
      const btn = platformGroup.createEl("button", {
        cls: "aos-intel-pill",
        text: `${platform === "all" ? "全平台" : platform} ${count}`,
        attr: { type: "button", "aria-pressed": String(activePlatform === platform) },
      });
      btn.classList.toggle("is-active", activePlatform === platform);
      btn.addEventListener("click", () => {
        this.context.setPlatformFilter(platform);
        this.context.rerender();
      });
    }
  }

  private refreshBodyOnly(): void {
    if (!this.bodyEl) return;
    const items = collectIntelligenceItems(this.context.plugin, this.localReadIds);
    this.renderDynamicBody(items);
  }

  private renderDynamicBody(allItems: readonly IntelligenceEntry[]): void {
    if (!this.bodyEl) return;
    this.bodyEl.empty();

    // Author rail scoped by current platform & scope (ignoring authorFilter itself)
    const railBase = filterIntelligenceItems(allItems, {
      filter: this.context.getFilter(),
      platformFilter: this.context.getPlatformFilter(),
      authorFilter: "all",
      searchQuery: "",
    });
    const authorBuckets = buildAuthorBuckets(railBase);
    if (this.authorFilter !== "all" && !authorBuckets.some(b => b.authorKey === this.authorFilter)) {
      this.authorFilter = "all";
    }
    this.renderAuthorRail(this.bodyEl, authorBuckets, railBase.length);

    const visibleItems = filterIntelligenceItems(allItems, {
      filter: this.context.getFilter(),
      platformFilter: this.context.getPlatformFilter(),
      authorFilter: this.authorFilter,
      searchQuery: this.searchQuery,
    });

    if (!visibleItems.length) {
      this.bodyEl.createDiv({
        cls: "aos-empty-state",
        text: allItems.length
          ? "当前筛选条件下没有匹配情报，可切换信源、平台或清空搜索。"
          : "尚无情报分类结果，可点击右上角「立即巡检 X」触发采集。",
      });
      return;
    }

    const selected =
      visibleItems.find(item => item.id === this.selectedItemId) ?? visibleItems[0];
    this.selectedItemId = selected.id;

    const split = this.bodyEl.createDiv({ cls: "aos-intel-split" });
    const feedCol = split.createDiv({ cls: "aos-intel-feed" });
    const detailCol = split.createDiv({ cls: "aos-intel-detail" });

    if (this.viewMode === "author" && this.authorFilter === "all") {
      this.renderAuthorAccordionFeed(feedCol, visibleItems, detailCol);
    } else {
      this.renderTimelineFeed(feedCol, visibleItems, detailCol);
    }

    this.renderDetailPane(detailCol, selected);
  }

  private renderAuthorRail(
    parent: HTMLElement,
    buckets: readonly AuthorBucket[],
    totalCount: number,
  ): void {
    const bar = parent.createDiv({ cls: "aos-intel-author-bar" });
    bar.createSpan({ cls: "aos-intel-author-label", text: "发起信源" });

    const rail = bar.createDiv({ cls: "aos-intel-author-rail" });
    const allPill = rail.createEl("button", {
      cls: "aos-intel-author-pill",
      text: `全部信源 ${totalCount}`,
      attr: { type: "button" },
    });
    allPill.classList.toggle("is-active", this.authorFilter === "all");
    allPill.addEventListener("click", () => {
      this.authorFilter = "all";
      this.refreshBodyOnly();
    });

    const visibleBuckets = buckets.slice(0, 8);
    for (const bucket of visibleBuckets) {
      const pill = rail.createEl("button", {
        cls: "aos-intel-author-pill",
        attr: { type: "button", title: `${bucket.displayName} · 共 ${bucket.total} 条（待处理 ${bucket.attentionCount}）` },
      });
      pill.classList.toggle("is-active", this.authorFilter === bucket.authorKey);
      if (bucket.attentionCount > 0) {
        pill.createSpan({ cls: "aos-intel-author-dot" });
      }
      pill.createSpan({ text: `${bucket.displayName} ${bucket.total}` });
      pill.addEventListener("click", () => {
        this.authorFilter = this.authorFilter === bucket.authorKey ? "all" : bucket.authorKey;
        this.refreshBodyOnly();
      });
    }
    attachHorizontalDragScroll(rail);

    if (buckets.length > 8) {
      const select = bar.createEl("select", {
        cls: "aos-intel-author-select",
        attr: { "aria-label": "更多发起信源" },
      });
      select.createEl("option", { value: "all", text: `更多信源 (${buckets.length})` });
      for (const bucket of buckets) {
        const opt = select.createEl("option", {
          value: bucket.authorKey,
          text: `${bucket.displayName} (${bucket.total})`,
        });
        if (this.authorFilter === bucket.authorKey) opt.selected = true;
      }
      select.addEventListener("change", () => {
        this.authorFilter = select.value || "all";
        this.refreshBodyOnly();
      });
    }
  }

  private renderTimelineFeed(
    feedCol: HTMLElement,
    items: readonly IntelligenceEntry[],
    detailCol: HTMLElement,
  ): void {
    const groups = groupItemsByTimeBucket(items);
    for (const group of groups) {
      const header = feedCol.createDiv({ cls: "aos-intel-group-header" });
      header.createSpan({ text: group.label });
      header.createSpan({ text: `${group.items.length} 条` });
      for (const item of group.items) {
        this.renderFeedCard(feedCol, item, feedCol, detailCol);
      }
    }
  }

  private renderAuthorAccordionFeed(
    feedCol: HTMLElement,
    items: readonly IntelligenceEntry[],
    detailCol: HTMLElement,
  ): void {
    const grouped = new Map<string, IntelligenceEntry[]>();
    for (const item of items) {
      const list = grouped.get(item.authorKey) ?? [];
      list.push(item);
      grouped.set(item.authorKey, list);
    }
    const buckets = buildAuthorBuckets(items);
    for (const bucket of buckets) {
      const groupItems = grouped.get(bucket.authorKey) ?? [];
      const acc = feedCol.createDiv({ cls: "aos-intel-accordion" });
      const head = acc.createEl("button", {
        cls: "aos-intel-accordion-head",
        attr: { type: "button" },
      });
      const isExpanded = this.expandedAuthors.has(bucket.authorKey);
      const leftText = `${isExpanded ? "▾" : "▸"} ${bucket.displayName} · ${bucket.platform}`;
      head.createSpan({ text: leftText });
      head.createSpan({
        cls: "aos-intel-card-meta",
        text: `待处理 ${bucket.attentionCount} / 共 ${bucket.total}`,
      });
      head.addEventListener("click", () => {
        if (this.expandedAuthors.has(bucket.authorKey)) this.expandedAuthors.delete(bucket.authorKey);
        else this.expandedAuthors.add(bucket.authorKey);
        this.refreshBodyOnly();
      });

      if (isExpanded) {
        const body = acc.createDiv({ cls: "aos-intel-accordion-body" });
        for (const item of groupItems) {
          this.renderFeedCard(body, item, feedCol, detailCol);
        }
      }
    }
  }

  private renderFeedCard(
    container: HTMLElement,
    item: IntelligenceEntry,
    feedRoot: HTMLElement,
    detailCol: HTMLElement,
  ): void {
    const card = container.createDiv({ cls: "aos-intel-card", attr: { "data-intel-id": item.id } });
    if (item.relevant) card.addClass("is-relevant");
    if (item.shouldNotify) card.addClass("is-attention");
    if (item.id === this.selectedItemId) card.addClass("is-selected");

    const head = card.createDiv({ cls: "aos-intel-card-head" });
    const titleWrap = head.createDiv({ cls: "aos-intel-card-title-wrap" });
    const dot = titleWrap.createSpan({ cls: "aos-status-dot" });
    if (!item.relevant) dot.addClass("is-idle");
    else if (item.shouldNotify) dot.addClass("is-running");
    titleWrap.createDiv({ cls: "aos-intel-card-title", text: item.title });

    const badges = head.createDiv({ cls: "aos-intel-badges" });
    badges.createSpan({ cls: "aos-intel-badge", text: item.platform || "网页" });
    if (item.relevant) badges.createSpan({ cls: "aos-intel-badge is-relevant", text: "高相关" });
    if (item.shouldNotify) badges.createSpan({ cls: "aos-intel-badge is-attention", text: "需处理" });

    const authorDisplay = formatAuthorDisplay(item.authorKey, item.author);
    const metaParts = [
      authorDisplay.short,
      `信号 ${item.signalLevel}`,
      item.capturedAt ? this.context.formatSnapshotTime(item.capturedAt) : "",
    ].filter(Boolean);
    card.createDiv({ cls: "aos-intel-card-meta", text: metaParts.join(" · ") });

    if (item.summary) {
      const briefing = parseIntelligenceBriefing(item.summary);
      card.createDiv({ cls: "aos-intel-card-summary", text: briefing.fact });
    }

    if (item.tags.length > 0) {
      const tagsEl = card.createDiv({ cls: "aos-intel-tags" });
      for (const tag of item.tags.slice(0, 3)) {
        tagsEl.createSpan({ cls: "aos-intel-tag-chip", text: `#${tag}` });
      }
    }

    card.addEventListener("click", () => {
      this.selectedItemId = item.id;
      feedRoot.querySelectorAll(".aos-intel-card.is-selected").forEach(el => el.removeClass("is-selected"));
      card.addClass("is-selected");
      this.renderDetailPane(detailCol, item);
    });

    if (item.resultPath) {
      attachMiddleClickOpen(card, () => this.context.openFileByPath(item.resultPath!, { newTab: true }));
    }
  }

  private renderDetailPane(detailCol: HTMLElement, item: IntelligenceEntry): void {
    detailCol.empty();
    detailCol.createDiv({ cls: "aos-intel-detail-title", text: item.title });

    const meta = detailCol.createDiv({ cls: "aos-intel-detail-meta" });
    const authorDisplay = formatAuthorDisplay(item.authorKey, item.author);
    const authorBtn = meta.createEl("button", {
      cls: "aos-intel-author-link",
      text: authorDisplay.full,
      attr: { type: "button", title: "点击筛选该信源的全部情报" },
    });
    authorBtn.addEventListener("click", () => {
      this.authorFilter = this.authorFilter === item.authorKey ? "all" : item.authorKey;
      this.refreshBodyOnly();
    });

    meta.createSpan({ cls: "aos-intel-badge", text: item.platform || "网页" });
    if (item.confidence !== undefined) {
      meta.createSpan({ text: `置信度 ${Math.round(item.confidence * 100)}%` });
    }
    if (item.capturedAt) {
      meta.createSpan({ text: `抓取 ${this.context.formatSnapshotTime(item.capturedAt)}` });
    }

    const actions = detailCol.createDiv({ cls: "aos-intel-detail-actions" });
    if (item.shouldNotify) {
      const markReadBtn = actions.createEl("button", {
        cls: "aos-task-action-btn aos-intel-btn-primary",
        text: "标为已阅",
        attr: { type: "button" },
      });
      markReadBtn.addEventListener("click", () => void this.markItemRead(item));
    }
    if (item.resultPath) {
      const openNoteBtn = actions.createEl("button", {
        cls: "aos-task-action-btn",
        text: "打开笔记",
        attr: { type: "button", title: "左键当前页打开，鼠标中键新标签页打开" },
      });
      openNoteBtn.addEventListener("click", () => this.context.openFileByPath(item.resultPath!));
      attachMiddleClickOpen(openNoteBtn, () => this.context.openFileByPath(item.resultPath!, { newTab: true }));
    }
    if (item.url) {
      const sourceBtn = actions.createEl("button", {
        cls: "aos-task-action-btn",
        text: "查看原文",
        attr: { type: "button" },
      });
      sourceBtn.addEventListener("click", () => window.open(item.url, "_blank", "noopener"));
    }

    const briefing = parseIntelligenceBriefing(item.summary);
    const addBlock = (label: string, text: string, isVerdict = false) => {
      const block = detailCol.createDiv({
        cls: `aos-intel-briefing-block ${isVerdict ? "is-verdict" : ""}`,
      });
      block.createDiv({ cls: "aos-intel-briefing-label", text: label });
      block.createDiv({ cls: "aos-intel-briefing-text", text });
    };

    addBlock("事实摘要", briefing.fact);
    if (briefing.imageRead) addBlock("配图识读", briefing.imageRead);
    if (briefing.verdict) addBlock("蛤蟆祥研判", briefing.verdict, true);

    if (item.tags.length > 0) {
      const tagsEl = detailCol.createDiv({ cls: "aos-intel-tags" });
      for (const tag of item.tags) {
        tagsEl.createSpan({ cls: "aos-intel-tag-chip", text: `#${tag}` });
      }
    }
  }

  private async markItemRead(item: IntelligenceEntry): Promise<void> {
    this.localReadIds.add(item.id);
    if (item.resultPath) {
      const file = this.context.plugin.app?.vault?.getAbstractFileByPath?.(item.resultPath);
      if (file instanceof TFile && this.context.plugin.app?.fileManager?.processFrontMatter) {
        try {
          await this.context.plugin.app.fileManager.processFrontMatter(file, (fm: Record<string, any>) => {
            fm.should_notify = false;
          });
        } catch (err) {
          new Notice(`已本地标为已阅（Frontmatter 写回失败：${err instanceof Error ? err.message : String(err)}）`);
        }
      }
    }
    this.context.rerender();
  }
}
