import type { QuestionBankJumpTarget } from "../CourseArchivePolicy";
import type { StudyQuestionBankSessionState } from "../StudyProgressPolicy";
import { App, Component, MarkdownRenderer, Notice, TFile } from "obsidian";
import {
  collectQuestionBankFacets,
  computeQuestionBankStats,
  filterQuestionBankItems,
  formatPlainQuestionTitle,
  getChoicePracticeMode,
  getQuestionStatus,
  isChapterSectionBank,
  isShortPlainAnswer,
  linkifyQuestionAnalysisMarkdown,
  resolveEffectiveProgressRecord,
  type QuestionBankFilter,
  type QuestionBankManifest,
  type QuestionBankSortMode,
  type QuestionItem,
  type QuestionProgressLedger,
  type QuestionStatus,
} from "../QuestionBankPolicy";
import type { QuestionBankService } from "../services/QuestionBankService";
import { AosUI } from "../ui/AosUI";

const PAGE_BATCH_SIZE = 60;

export interface QuestionBankViewOptions {
  todayIso: string;
  initialSession?: StudyQuestionBankSessionState;
  pendingJump?: QuestionBankJumpTarget | null;
  canJumpToLecture?: boolean;
  onSessionChange?: (patch: Partial<StudyQuestionBankSessionState>, opts?: { immediate?: boolean }) => void;
  onRecordHistory?: () => void;
  onOpenLectureForQuestion?: (question: QuestionItem) => void;
  onOpenNote?: (path: string, newTab?: boolean) => void;
  onStudyChanged?: () => void;
}

/**
 * Cold-storage Question Bank Practice View ("真题刷题").
 * Strictly consumes AosUI primitives and lazy-loads per-subject JSON shards.
 */
export class QuestionBankView {
  private host: HTMLElement | null = null;
  private options: QuestionBankViewOptions | null = null;
  private manifest: QuestionBankManifest | null = null;
  private unavailabilityReason = "";
  private activeSubjectFile = "";
  private subjectQuestions: QuestionItem[] = [];
  private progress: QuestionProgressLedger = { schema_version: "1.0", records: {} };
  private filter: QuestionBankFilter = {
    status: "all",
    year: "all",
    chapter: "全部",
    section: "全部",
    embeddedExamOnly: false,
    knowledgeTag: "全部",
    query: "",
    sortMode: "default",
  };
  private selectedQuestionId = "";
  private listLimit = PAGE_BATCH_SIZE;
  private listScrollTop = 0;
  private pendingJump: QuestionBankJumpTarget | null = null;
  private tagsExpanded = false;
  private revealedQuestionIds = new Set<string>();
  private loading = false;
  private loadSeq = 0;
  private renderComponent: Component | null = null;
  private searchInputEl: HTMLInputElement | null = null;
  private listHostEl: HTMLElement | null = null;
  private detailHostEl: HTMLElement | null = null;
  private listScrollTimer: number | null = null;

  constructor(private app: App, private bankService: QuestionBankService) {}

  mount(host: HTMLElement, options: QuestionBankViewOptions): void {
    this.unmount();
    this.host = host;
    this.options = options;

    if (options.initialSession) {
      this.activeSubjectFile = options.initialSession.activeSubjectFile;
      this.selectedQuestionId = options.initialSession.selectedQuestionId;
      this.filter = {
        status: options.initialSession.status,
        year: options.initialSession.year,
        chapter: options.initialSession.chapter,
        section: options.initialSession.section || "全部",
        embeddedExamOnly: options.initialSession.embeddedExamOnly === true,
        knowledgeTag: options.initialSession.knowledgeTag,
        query: options.initialSession.query,
        sortMode: options.initialSession.sortMode,
      };
      this.listLimit = Math.max(PAGE_BATCH_SIZE, options.initialSession.listLimit);
      this.listScrollTop = options.initialSession.listScrollTop;
    }

    this.pendingJump = options.pendingJump ?? null;
    if (this.pendingJump) {
      this.activeSubjectFile = this.pendingJump.subjectFile;
      this.selectedQuestionId = "";
      this.filter = {
        status: "all",
        year: "all",
        chapter: "全部",
        section: "全部",
        embeddedExamOnly: false,
        knowledgeTag: "全部",
        query: this.pendingJump.queryHint ?? "",
        sortMode: this.filter.sortMode ?? "default",
      };
      this.listLimit = PAGE_BATCH_SIZE;
      this.listScrollTop = 0;
    }

    void this.loadInitial(false);
  }

  unmount(): void {
    this.flushListScrollTimer();
    this.loadSeq += 1;
    this.unloadRenderComponent();
    this.searchInputEl = null;
    this.listHostEl = null;
    this.detailHostEl = null;
    this.host = null;
  }

  private flushListScrollTimer(): void {
    if (this.listScrollTimer !== null) {
      window.clearTimeout(this.listScrollTimer);
      this.listScrollTimer = null;
    }
    const listEl = this.listHostEl?.querySelector<HTMLElement>(".aos-qbank-list");
    if (listEl) {
      this.listScrollTop = Math.max(0, Math.floor(listEl.scrollTop));
    }
    this.persistSession(true);
  }

  private persistSession(immediate = false): void {
    this.options?.onSessionChange?.(
      {
        activeSubjectFile: this.activeSubjectFile,
        selectedQuestionId: this.selectedQuestionId,
        status: this.filter.status ?? "all",
        year: this.filter.year ?? "all",
        chapter: this.filter.chapter || "全部",
        section: this.filter.section || "全部",
        embeddedExamOnly: this.filter.embeddedExamOnly === true,
        knowledgeTag: this.filter.knowledgeTag || "全部",
        query: this.filter.query ?? "",
        sortMode: (this.filter.sortMode ?? "default") as QuestionBankSortMode,
        listLimit: this.listLimit,
        listScrollTop: this.listScrollTop,
      },
      { immediate },
    );
  }

  private scheduleListScrollPersist(scrollTop: number): void {
    this.listScrollTop = Math.max(0, Math.floor(scrollTop));
    if (this.listScrollTimer !== null) window.clearTimeout(this.listScrollTimer);
    this.listScrollTimer = window.setTimeout(() => {
      this.listScrollTimer = null;
      this.persistSession(false);
    }, 420);
  }

  refresh(): void {
    if (!this.host?.isConnected) return;
    void this.loadInitial(true);
  }

  private unloadRenderComponent(): void {
    if (this.renderComponent) {
      this.renderComponent.unload();
      this.renderComponent = null;
    }
  }

  private async loadInitial(forceReload: boolean): Promise<void> {
    const seq = ++this.loadSeq;
    this.loading = true;
    this.renderShell();

    if (forceReload) {
      this.bankService.clearCache();
    }
    const [avail, ledger] = await Promise.all([
      this.bankService.loadManifest(forceReload),
      this.bankService.loadProgress(forceReload),
    ]);
    if (seq !== this.loadSeq || !this.host?.isConnected) return;

    this.progress = ledger;
    if (!avail.available || !avail.manifest) {
      this.manifest = null;
      this.unavailabilityReason = avail.reason || "题库不可用";
      this.subjectQuestions = [];
      this.loading = false;
      this.renderShell();
      return;
    }

    this.manifest = avail.manifest;
    this.unavailabilityReason = "";
    const entries = avail.manifest.banks;
    const picked = entries.find(e => e.file === this.activeSubjectFile)
      ?? entries.find(e => e.count > 0)
      ?? entries[0];

    if (!picked) {
      this.subjectQuestions = [];
      this.loading = false;
      this.renderShell();
      return;
    }

    this.activeSubjectFile = picked.file;
    this.subjectQuestions = await this.bankService.loadSubjectQuestions(picked, forceReload);
    if (seq !== this.loadSeq || !this.host?.isConnected) return;

    this.applyPendingJumpFacets();
    this.syncBankModeDefaults();
    this.loading = false;
    this.persistSession(true);
    this.renderShell();
  }

  private syncBankModeDefaults(): void {
    const isSecBank = isChapterSectionBank(this.subjectQuestions, this.activeSubjectFile);
    if (isSecBank) {
      this.filter.year = "all";
      if (!this.filter.sortMode || this.filter.sortMode === "default") {
        this.filter.sortMode = "section_asc";
      }
      if (!this.filter.section) this.filter.section = "全部";
    } else {
      this.filter.section = "全部";
      this.filter.embeddedExamOnly = false;
      if (this.filter.sortMode === "section_asc") {
        this.filter.sortMode = "default";
      }
    }
  }

  private applyPendingJumpFacets(): void {
    const jump = this.pendingJump;
    if (!jump) return;
    this.pendingJump = null;
    if (jump.chapterHint) {
      const facets = collectQuestionBankFacets(this.subjectQuestions);
      const hitChapter = facets.chapters.find(c => c.name.startsWith(jump.chapterHint!));
      if (hitChapter) {
        this.filter.chapter = hitChapter.name;
        // If chapter matched cleanly, don't over-constrain with fuzzy query unless no chapter match or query matches something
        if (this.filter.query) {
          const withQuery = filterQuestionBankItems(this.subjectQuestions, this.progress.records, this.filter);
          if (withQuery.length === 0) {
            this.filter.query = "";
          }
        }
      }
    }
    if (this.filter.query) {
      const current = filterQuestionBankItems(this.subjectQuestions, this.progress.records, this.filter);
      if (current.length === 0) {
        this.filter.query = "";
      }
    }
  }

  private async selectSubjectBank(file: string): Promise<void> {
    if (!this.manifest || file === this.activeSubjectFile) return;
    const entry = this.manifest.banks.find(b => b.file === file);
    if (!entry) return;
    const seq = ++this.loadSeq;
    this.activeSubjectFile = file;
    this.filter = {
      status: "all",
      year: "all",
      chapter: "全部",
      section: "全部",
      embeddedExamOnly: false,
      knowledgeTag: "全部",
      query: "",
      sortMode: this.filter.sortMode ?? "default",
    };
    this.selectedQuestionId = "";
    this.listLimit = PAGE_BATCH_SIZE;
    this.listScrollTop = 0;
    this.tagsExpanded = false;
    this.loading = true;
    this.persistSession(true);
    this.options?.onRecordHistory?.();
    this.renderShell();

    this.subjectQuestions = await this.bankService.loadSubjectQuestions(entry, false);
    if (seq !== this.loadSeq || !this.host?.isConnected) return;
    this.syncBankModeDefaults();
    this.loading = false;
    this.persistSession(true);
    this.renderShell();
  }

  private renderShell(preserveScroll = false): void {
    const host = this.host;
    if (!host) return;
    const outerScrollEl = preserveScroll ? host.closest<HTMLElement>(".aos-main-pane") : null;
    const savedOuterScrollTop = outerScrollEl?.scrollTop ?? 0;
    this.unloadRenderComponent();
    host.empty();

    if (this.loading && !this.manifest) {
      const panel = AosUI.panel(host, { title: "冷仓真题库 · 加载中" }).panelEl;
      AosUI.emptyState(panel, "正在读取 `.scriptorium-bank` 题库清单与作答进度…");
      return;
    }

    if (!this.manifest) {
      const panel = AosUI.panel(host, {
        title: "冷仓真题库尚未就绪",
        note: "分科 JSON 冷仓位于 Vault 点号隐藏目录下，不参与笔记索引与关系图谱构建。",
      }).panelEl;
      AosUI.emptyState(panel, this.unavailabilityReason || "未找到 `manifest.json` 题库清单。");
      const actions = panel.createDiv({ cls: "aos-study-config-actions" });
      AosUI.workbenchButton(actions, {
        label: "重新检测",
        icon: "refresh-cw",
        tone: "primary",
        onClick: () => void this.loadInitial(true),
      });
      return;
    }

    // Subject selector strip + reload button
    const bankBar = AosUI.panel(host, { className: "aos-qbank-topbar" }).panelEl;
    const subjectRow = bankBar.createDiv({ cls: "aos-qbank-subjects" });
    for (const entry of this.manifest.banks) {
      const active = entry.file === this.activeSubjectFile;
      const loadedCount = active && this.subjectQuestions.length > 0 ? this.subjectQuestions.length : entry.count;
      AosUI.chip(subjectRow, {
        label: `${entry.subject} (${loadedCount})`,
        active,
        onClick: () => void this.selectSubjectBank(entry.file),
      });
    }
    AosUI.workbenchButton(bankBar, {
      label: "重载题库",
      icon: "refresh-cw",
      tone: "quiet",
      title: "重新读取冷仓 JSON 与最新切图",
      onClick: () => void this.loadInitial(true),
    });

    if (this.loading) {
      const loadPanel = AosUI.panel(host).panelEl;
      AosUI.emptyState(loadPanel, "正在按需加载该学科题库 JSON…");
      return;
    }

    // KPI & Progress panel
    const stats = computeQuestionBankStats(this.subjectQuestions, this.progress.records);
    const kpiRow = host.createDiv({ cls: "aos-study-kpi-grid" });
    AosUI.metric(kpiRow, "本科学题量", String(stats.total), `未刷 ${stats.unseen} 题`);
    AosUI.metric(kpiRow, "已刷过关", String(stats.done));
    AosUI.metric(kpiRow, "错题记录", String(stats.errored));
    AosUI.metric(kpiRow, "作答正确率", stats.done + stats.errored > 0 ? `${stats.accuracyPct}%` : "—");

    if (stats.total > 0) {
      const progWrap = AosUI.panel(host, { className: "aos-qbank-progress-panel" }).panelEl;
      AosUI.progressBar(progWrap, {
        height: "md",
        segments: [
          { ratio: stats.done / stats.total, tone: "green", title: `已过关: ${stats.done} 题` },
          { ratio: stats.errored / stats.total, tone: "gold", title: `错题待消化: ${stats.errored} 题` },
          { ratio: stats.unseen / stats.total, tone: "muted", title: `未刷: ${stats.unseen} 题` },
        ],
      });
    }

    // Search & Facet filters
    const filterPanel = AosUI.panel(host, { className: "aos-qbank-filter-panel" }).panelEl;
    const filterTop = filterPanel.createDiv({ cls: "aos-qbank-filter-top" });
    const searchCap = AosUI.searchCapsule(filterTop, {
      placeholder: "搜考点 / 题号 / 关键词（例：DHCP、红黑树、2025-T36）…",
      value: this.filter.query ?? "",
      onInput: val => {
        this.filter.query = val;
        this.listLimit = PAGE_BATCH_SIZE;
        this.listScrollTop = 0;
        this.persistSession(false);
        void this.renderFilteredSplit();
      },
    });
    this.searchInputEl = searchCap.inputEl;

    const statusGroup = filterTop.createDiv({ cls: "aos-qbank-status-chips" });
    const statuses: Array<{ id: QuestionStatus | "all"; label: string }> = [
      { id: "all", label: "全部" },
      { id: "unseen", label: "未刷" },
      { id: "done", label: "已过关" },
      { id: "errored", label: "错题" },
    ];
    for (const item of statuses) {
      AosUI.chip(statusGroup, {
        label: item.label,
        active: (this.filter.status ?? "all") === item.id,
        onClick: () => {
          this.filter.status = item.id;
          this.listLimit = PAGE_BATCH_SIZE;
          this.listScrollTop = 0;
          this.persistSession(true);
          this.renderShell();
        },
      });
    }

    const facets = collectQuestionBankFacets(this.subjectQuestions, this.activeSubjectFile);
    {
      const selectsRow = filterPanel.createDiv({ cls: "aos-qbank-select-row" });
      if (facets.chapters.length > 0) {
        const chapSel = selectsRow.createEl("select", { cls: "aos-qbank-select" });
        chapSel.createEl("option", { value: "全部", text: "全部章节" });
        for (const c of facets.chapters) {
          chapSel.createEl("option", { value: c.name, text: `${c.name} (${c.count})` });
        }
        chapSel.value = this.filter.chapter || "全部";
        chapSel.addEventListener("change", () => {
          this.filter.chapter = chapSel.value;
          if (facets.isSectionBank && this.filter.section && this.filter.section !== "全部") {
            const scoped = this.filter.chapter === "全部"
              ? facets.sections
              : facets.sections.filter(s => s.chapter === this.filter.chapter);
            if (!scoped.some(s => s.name === this.filter.section)) {
              this.filter.section = "全部";
            }
          }
          this.listLimit = PAGE_BATCH_SIZE;
          this.listScrollTop = 0;
          this.persistSession(true);
          if (facets.isSectionBank) {
            this.renderShell(true);
          } else {
            void this.renderFilteredSplit();
          }
        });
      }
      if (facets.isSectionBank && facets.sections.length > 0) {
        const visibleSections = this.filter.chapter && this.filter.chapter !== "全部"
          ? facets.sections.filter(s => s.chapter === this.filter.chapter)
          : facets.sections;
        if (this.filter.section && this.filter.section !== "全部" && !visibleSections.some(s => s.name === this.filter.section)) {
          this.filter.section = "全部";
        }
        const sectionSel = selectsRow.createEl("select", { cls: "aos-qbank-select" });
        sectionSel.createEl("option", { value: "全部", text: `全部小节 (${visibleSections.length})` });
        for (const sec of visibleSections) {
          sectionSel.createEl("option", { value: sec.name, text: `${sec.name} 节 (${sec.count})` });
        }
        sectionSel.value = this.filter.section || "全部";
        sectionSel.addEventListener("change", () => {
          this.filter.section = sectionSel.value;
          this.listLimit = PAGE_BATCH_SIZE;
          this.listScrollTop = 0;
          this.persistSession(true);
          void this.renderFilteredSplit();
        });
      } else if (!facets.isSectionBank && facets.years.length > 0) {
        const yearSel = selectsRow.createEl("select", { cls: "aos-qbank-select" });
        yearSel.createEl("option", { value: "all", text: "全部年份" });
        for (const y of facets.years) {
          yearSel.createEl("option", { value: String(y), text: `${y} 年` });
        }
        yearSel.value = this.filter.year === "all" || !this.filter.year ? "all" : String(this.filter.year);
        yearSel.addEventListener("change", () => {
          this.filter.year = yearSel.value === "all" ? "all" : Number(yearSel.value);
          this.listLimit = PAGE_BATCH_SIZE;
          this.listScrollTop = 0;
          this.persistSession(true);
          void this.renderFilteredSplit();
        });
      }
      if (facets.knowledgeTags.length > 0) {
        const tagSel = selectsRow.createEl("select", { cls: "aos-qbank-select" });
        tagSel.createEl("option", { value: "全部", text: `全部考点专题 (${facets.knowledgeTags.length})` });
        for (const t of facets.knowledgeTags) {
          tagSel.createEl("option", { value: t.name, text: `${t.name} (${t.count})` });
        }
        tagSel.value = this.filter.knowledgeTag || "全部";
        tagSel.addEventListener("change", () => {
          this.filter.knowledgeTag = tagSel.value;
          this.listLimit = PAGE_BATCH_SIZE;
          this.listScrollTop = 0;
          this.persistSession(true);
          this.renderShell();
        });
      }
      const sortSel = selectsRow.createEl("select", { cls: "aos-qbank-select" });
      if (facets.isSectionBank) {
        sortSel.createEl("option", { value: "section_asc", text: "排序：小节题号正序" });
      } else {
        sortSel.createEl("option", { value: "default", text: "排序：默认题序" });
      }
      sortSel.createEl("option", { value: "unseen_first", text: "排序：未刷优先" });
      sortSel.createEl("option", { value: "errored_first", text: "排序：错题优先" });
      const activeSort = facets.isSectionBank
        ? (this.filter.sortMode === "unseen_first" || this.filter.sortMode === "errored_first" ? this.filter.sortMode : "section_asc")
        : (this.filter.sortMode === "section_asc" ? "default" : (this.filter.sortMode ?? "default"));
      sortSel.value = activeSort;
      sortSel.addEventListener("change", () => {
        this.filter.sortMode = sortSel.value as QuestionBankSortMode;
        this.listLimit = PAGE_BATCH_SIZE;
        this.listScrollTop = 0;
        this.persistSession(true);
        void this.renderFilteredSplit();
      });

      if (facets.isSectionBank && facets.embeddedExamCount > 0) {
        AosUI.chip(selectsRow, {
          label: `仅看嵌入式 408 真题 (${facets.embeddedExamCount})`,
          active: this.filter.embeddedExamOnly === true,
          onClick: () => {
            this.filter.embeddedExamOnly = !this.filter.embeddedExamOnly;
            this.listLimit = PAGE_BATCH_SIZE;
            this.listScrollTop = 0;
            this.persistSession(true);
            this.renderShell(true);
          },
        });
      }

      if (this.filter.knowledgeTag && this.filter.knowledgeTag !== "全部") {
        AosUI.workbenchButton(selectsRow, {
          label: `清除考点「${this.filter.knowledgeTag}」`,
          icon: "x",
          tone: "quiet",
          onClick: () => {
            this.filter.knowledgeTag = "全部";
            this.persistSession(true);
            this.renderShell();
          },
        });
      }
    }

    if (facets.knowledgeTags.length > 0) {
      const tagBar = filterPanel.createDiv({ cls: "aos-qbank-tag-bar" });
      const visibleTags = this.tagsExpanded ? facets.knowledgeTags : facets.knowledgeTags.slice(0, 14);
      for (const tag of visibleTags) {
        AosUI.chip(tagBar, {
          label: `${tag.name} · ${tag.count}`,
          active: this.filter.knowledgeTag === tag.name,
          onClick: () => {
            this.filter.knowledgeTag = this.filter.knowledgeTag === tag.name ? "全部" : tag.name;
            this.listLimit = PAGE_BATCH_SIZE;
            this.renderShell();
          },
        });
      }
      if (facets.knowledgeTags.length > 14) {
        AosUI.chip(tagBar, {
          label: this.tagsExpanded ? "收起考点" : `展开全部 ${facets.knowledgeTags.length} 个考点`,
          icon: this.tagsExpanded ? "chevron-up" : "chevron-down",
          active: this.tagsExpanded,
          onClick: () => {
            this.tagsExpanded = !this.tagsExpanded;
            this.renderShell(true);
          },
        });
      }
    }

    // Two-column split: left list + right practice card
    const split = host.createDiv({ cls: "aos-qbank-split" });
    this.listHostEl = AosUI.panel(split, { className: "aos-qbank-list-panel" }).panelEl;
    this.detailHostEl = AosUI.panel(split, { className: "aos-qbank-detail-panel" }).panelEl;

    void this.renderFilteredSplit({ preservedOuterScrollTop: preserveScroll ? savedOuterScrollTop : undefined });
  }

  private async renderFilteredSplit(options?: {
    detailOnly?: boolean;
    preservedOuterScrollTop?: number;
  }): Promise<void> {
    if (!this.listHostEl || !this.detailHostEl) return;
    const listPanel = this.listHostEl;
    const detailPanel = this.detailHostEl;
    const outerScrollEl = this.host?.closest<HTMLElement>(".aos-main-pane") ?? null;
    const savedOuterScrollTop = options?.preservedOuterScrollTop ?? outerScrollEl?.scrollTop ?? 0;
    const prevListEl = listPanel.querySelector<HTMLElement>(".aos-qbank-list");
    const savedListScrollTop = prevListEl?.scrollTop ?? this.listScrollTop ?? 0;

    const filtered = filterQuestionBankItems(this.subjectQuestions, this.progress.records, this.filter);
    const selectedIdx = filtered.findIndex(q => q.question_id === this.selectedQuestionId);
    if (selectedIdx >= this.listLimit) {
      this.listLimit = Math.ceil((selectedIdx + 1) / PAGE_BATCH_SIZE) * PAGE_BATCH_SIZE;
    }
    let selected = selectedIdx >= 0 ? filtered[selectedIdx] : undefined;
    if (!selected && filtered.length > 0) {
      selected = filtered[0];
      this.selectedQuestionId = selected.question_id;
    }

    const canReuseList = Boolean(options?.detailOnly && prevListEl && filtered.length > 0 && selected);
    this.unloadRenderComponent();

    if (canReuseList && prevListEl && selected) {
      prevListEl.querySelectorAll<HTMLElement>(".aos-qbank-item-row").forEach(el => {
        el.classList.toggle("is-selected", el.dataset.questionId === selected!.question_id);
      });
    } else {
      listPanel.empty();
      listPanel.createDiv({
        cls: "aos-panel-title",
        text: `匹配题目 (${filtered.length})`,
      });

      if (!filtered.length) {
        detailPanel.empty();
        AosUI.emptyState(
          listPanel,
          this.subjectQuestions.length === 0
            ? "该学科 JSON 尚无题目（等待切分脚本写入）。"
            : "当前筛选条件下暂无匹配题目。",
        );
        AosUI.emptyState(detailPanel, "选择左侧任意一道真题开始交互作答与解析核对。");
        return;
      }

      const listWrap = listPanel.createDiv({ cls: "aos-qbank-list" });
      listWrap.addEventListener("scroll", () => {
        this.scheduleListScrollPersist(listWrap.scrollTop);
      });
      const slice = filtered.slice(0, this.listLimit);
      for (const item of slice) {
        const st = getQuestionStatus(item, this.progress.records);
        const isSelected = item.question_id === selected!.question_id;
        const row = listWrap.createDiv({
          cls: `aos-qbank-item-row ${isSelected ? "is-selected" : ""}`,
          attr: { role: "button", tabindex: "0", "data-question-id": item.question_id },
        });
        row.addEventListener("click", () => {
          if (this.selectedQuestionId === item.question_id) return;
          this.selectedQuestionId = item.question_id;
          this.persistSession(true);
          this.options?.onRecordHistory?.();
          void this.renderFilteredSplit({ detailOnly: true });
        });
        row.addEventListener("keydown", e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            row.click();
          }
        });

        const rowHead = row.createDiv({ cls: "aos-qbank-item-head" });
        rowHead.createSpan({ cls: "aos-qbank-item-id", text: item.source || item.question_id });
        if (st === "done") {
          AosUI.badge(rowHead, { label: "已过关", tone: "success" });
        } else if (st === "errored") {
          AosUI.badge(rowHead, { label: "错题", tone: "danger" });
        } else {
          AosUI.badge(rowHead, { label: "未刷", tone: "neutral" });
        }

        row.createDiv({
          cls: "aos-qbank-item-title",
          text: formatPlainQuestionTitle(item.title_summary),
        });

        const subParts = [item.chapter, ...item.knowledge_tags.slice(0, 2)].filter(Boolean);
        if (subParts.length > 0) {
          row.createDiv({
            cls: "aos-qbank-item-meta",
            text: subParts.join(" · "),
          });
        }
      }

      if (filtered.length > slice.length) {
        const moreRow = listPanel.createDiv({ cls: "aos-qbank-more-row" });
        AosUI.workbenchButton(moreRow, {
          label: `继续加载剩余 ${filtered.length - slice.length} 题`,
          icon: "chevron-down",
          tone: "quiet",
          onClick: () => {
            this.listLimit += PAGE_BATCH_SIZE;
            void this.renderFilteredSplit();
          },
        });
      }
      if (savedListScrollTop > 0) {
        listWrap.scrollTop = savedListScrollTop;
        window.requestAnimationFrame(() => {
          if (listWrap.isConnected) listWrap.scrollTop = savedListScrollTop;
        });
      }
    }

    if (!selected) return;

    const prevDetailHeight = detailPanel.offsetHeight;
    if (prevDetailHeight > 0) {
      detailPanel.style.minHeight = `${prevDetailHeight}px`;
    }
    detailPanel.empty();
    try {
      await this.renderQuestionDetail(detailPanel, selected, filtered);
    } finally {
      detailPanel.style.minHeight = "";
      if (outerScrollEl) {
        outerScrollEl.scrollTop = savedOuterScrollTop;
        window.requestAnimationFrame(() => {
          if (outerScrollEl.isConnected) {
            outerScrollEl.scrollTop = savedOuterScrollTop;
          }
        });
      }
    }
  }

  private async renderQuestionDetail(
    panel: HTMLElement,
    question: QuestionItem,
    filtered: readonly QuestionItem[],
  ): Promise<void> {
    this.renderComponent = new Component();
    this.renderComponent.load();
    const currentComp = this.renderComponent;

    const record = resolveEffectiveProgressRecord(question, this.progress.records);
    const status = getQuestionStatus(question, this.progress.records);
    const isRevealed = this.revealedQuestionIds.has(question.question_id) || status !== "unseen";

    // Header badges
    const head = panel.createDiv({ cls: "aos-qbank-detail-head" });
    const badges = head.createDiv({ cls: "aos-qbank-detail-badges" });
    AosUI.badge(badges, {
      label: `${question.subject} · ${question.source || question.question_id}`,
      tone: "gold",
    });
    if (question.chapter) {
      AosUI.badge(badges, { label: question.chapter, tone: "neutral" });
    }
    if (status === "done") AosUI.badge(badges, { label: "已过关", tone: "success" });
    else if (status === "errored") AosUI.badge(badges, { label: "已入错题", tone: "danger" });
    else AosUI.badge(badges, { label: "未刷", tone: "neutral" });

    const navActions = head.createDiv({ cls: "aos-qbank-nav-actions" });
    const idx = filtered.findIndex(q => q.question_id === question.question_id);
    if (filtered.length > 1) {
      AosUI.workbenchButton(navActions, {
        icon: "chevron-left",
        tone: "quiet",
        title: "上一题",
        onClick: () => {
          const prev = filtered[(idx - 1 + filtered.length) % filtered.length];
          this.selectedQuestionId = prev.question_id;
          this.persistSession(true);
          this.options?.onRecordHistory?.();
          void this.renderFilteredSplit({ detailOnly: true });
        },
      });
      AosUI.workbenchButton(navActions, {
        icon: "chevron-right",
        tone: "quiet",
        title: "下一题",
        onClick: () => {
          const next = filtered[(idx + 1) % filtered.length];
          this.selectedQuestionId = next.question_id;
          this.persistSession(true);
          this.options?.onRecordHistory?.();
          void this.renderFilteredSplit({ detailOnly: true });
        },
      });
    }

    const detailTitleEl = panel.createEl("h3", { cls: "aos-qbank-detail-title" });
    detailTitleEl.setText(formatPlainQuestionTitle(question.title_summary));

    const detailTags = question.knowledge_tags.filter(t => t !== question.subject);
    if (detailTags.length > 0) {
      const tagWrap = panel.createDiv({ cls: "aos-qbank-detail-tags" });
      for (const tag of detailTags) {
        AosUI.chip(tagWrap, {
          label: tag,
          active: this.filter.knowledgeTag === tag,
          title: `按考点「${tag}」筛选同考点真题`,
          onClick: () => {
            this.filter.knowledgeTag = this.filter.knowledgeTag === tag ? "全部" : tag;
            this.listLimit = PAGE_BATCH_SIZE;
            this.listScrollTop = 0;
            this.persistSession(true);
            this.renderShell();
          },
        });
      }
    }

    // Stem Markdown
    const stemEl = panel.createDiv({ cls: "aos-qbank-stem markdown-rendered" });
    await MarkdownRenderer.render(this.app, question.stem, stemEl, "", currentComp);
    if (this.renderComponent !== currentComp) return;

    // Images or Gentle Figure Placeholder
    if (question.image_paths.length > 0) {
      const figBox = panel.createDiv({ cls: "aos-qbank-figures" });
      for (const relPath of question.image_paths) {
        const img = figBox.createEl("img", {
          cls: "aos-qbank-figure-img",
          attr: { src: this.bankService.resolveQuestionImageUrl(relPath), alt: question.title_summary },
        });
        img.loading = "lazy";
      }
    } else if (question.has_figure_placeholder) {
      const noticeWrap = panel.createDiv({ cls: "aos-qbank-figure-placeholder" });
      AosUI.badge(noticeWrap, {
        label: "原题含示意图（可查看 PDF 原卷）",
        icon: "image",
        tone: "info",
      });
    }

    // Interactive Options for choice questions (with anti-spoiler & composite-answer guards)
    const optionEntries = Object.entries(question.options);
    const practiceMode = getChoicePracticeMode(question);
    const canAutoGrade = practiceMode === "single_choice";
    if (practiceMode === "incomplete_spoiler" && !isRevealed) {
      const noticeWrap = panel.createDiv({ cls: "aos-qbank-figure-placeholder" });
      AosUI.badge(noticeWrap, {
        label: "原题缺帧/缺干扰项，已切换防剧透自测模式（先自主推算再点下方「查看答案与解析」）",
        icon: "eye-off",
        tone: "info",
      });
    } else if (practiceMode === "composite_or_manual") {
      const noticeWrap = panel.createDiv({ cls: "aos-qbank-figure-placeholder" });
      AosUI.badge(noticeWrap, {
        label: "多空/复合选择或特殊口径题：请结合题干自检，点「查看答案与解析」核对后手动标记过关或错题",
        icon: "layers",
        tone: "info",
      });
    }
    if (question.q_type === "choice" && optionEntries.length > 0 && (practiceMode !== "incomplete_spoiler" || isRevealed)) {
      const optList = panel.createDiv({ cls: "aos-qbank-options" });
      for (const [key, val] of optionEntries) {
        const isCorrectKey = canAutoGrade && Boolean(question.answer) && key.toUpperCase() === question.answer.toUpperCase();
        const isLastChoice = record?.last_choice?.toUpperCase() === key.toUpperCase();
        let stateCls = "";
        if (isRevealed && isCorrectKey) stateCls = "is-correct";
        else if (isRevealed && canAutoGrade && isLastChoice && !isCorrectKey) stateCls = "is-wrong";
        else if (isLastChoice) stateCls = "is-picked";

        const btn = optList.createEl("button", {
          type: "button",
          cls: `aos-qbank-option ${stateCls}`.trim(),
        });
        btn.createSpan({ cls: "aos-qbank-option-key", text: key });
        const bodyEl = btn.createDiv({ cls: "aos-qbank-option-text markdown-rendered" });
        await MarkdownRenderer.render(this.app, val, bodyEl, "", currentComp);
        if (this.renderComponent !== currentComp) return;

        if (canAutoGrade) {
          btn.addEventListener("click", () => {
            void this.handleChoicePick(question, key);
          });
        } else {
          btn.disabled = true;
        }
      }
    }

    // Action Bar
    const actionRow = panel.createDiv({ cls: "aos-qbank-detail-actions" });
    if (!isRevealed) {
      AosUI.workbenchButton(actionRow, {
        label: "查看答案与解析",
        icon: "eye",
        tone: "primary",
        onClick: () => {
          this.revealedQuestionIds.add(question.question_id);
          void this.renderFilteredSplit();
        },
      });
    }
    if (status !== "done") {
      AosUI.workbenchButton(actionRow, {
        label: "标为已过关",
        icon: "check",
        tone: "quiet",
        onClick: () => void this.markStatus(question, "done"),
      });
    }
    if (record?.error_card_path) {
      AosUI.workbenchButton(actionRow, {
        label: "打开已建错题卡",
        icon: "file-text",
        tone: "primary",
        onClick: () => this.options?.onOpenNote?.(record.error_card_path!, false),
      });
    } else {
      AosUI.workbenchButton(actionRow, {
        label: "收入错题库",
        icon: "bookmark-plus",
        tone: isRevealed && status === "errored" ? "primary" : "danger",
        onClick: () => void this.exportErrorCard(question, record?.last_choice),
      });
    }
    if (this.options?.canJumpToLecture && this.options.onOpenLectureForQuestion) {
      AosUI.workbenchButton(actionRow, {
        label: "看对应网课原档",
        icon: "book-open",
        tone: "quiet",
        title: "在「讲义原档」中定位并阅读对应网课知识点/习题讲解",
        onClick: () => this.options?.onOpenLectureForQuestion?.(question),
      });
    }

    // Revealed Answer & Analysis
    if (isRevealed) {
      const answerBox = panel.createDiv({ cls: "aos-qbank-analysis-box" });
      const ansHead = answerBox.createDiv({ cls: "aos-qbank-analysis-head" });
      ansHead.createSpan({ text: "标准答案与解析" });
      if (question.answer) {
        AosUI.badge(ansHead, {
          label: isShortPlainAnswer(question) ? `答案：${question.answer}` : "参考答案见下方解析",
          tone: "success",
        });
      }
      if (canAutoGrade && record?.last_choice) {
        const right = question.answer && record.last_choice.toUpperCase() === question.answer.toUpperCase();
        AosUI.badge(ansHead, {
          label: `你选了 ${record.last_choice}`,
          tone: right ? "success" : "danger",
        });
      }
      const analysisEl = answerBox.createDiv({ cls: "aos-qbank-analysis-md markdown-rendered" });
      const renderedAnalysis = linkifyQuestionAnalysisMarkdown(
        question.analysis || question.answer || "本题冷仓当前仅收录标准答案（原解析待补充）；点击上方「收入错题库」可自动建卡并交由学科窗口补全推导。",
      );
      await MarkdownRenderer.render(
        this.app,
        renderedAnalysis,
        analysisEl,
        "",
        currentComp,
      );
      this.attachAnalysisInternalLinkHandlers(analysisEl, currentComp);
    }
  }

  private resolveVaultTargetPath(rawLinktext: string): string | null {
    const cleanTarget = rawLinktext.split("|")[0].split("#")[0].trim();
    if (!cleanTarget) return null;
    const cached = this.app.metadataCache.getFirstLinkpathDest(cleanTarget, "");
    if (cached instanceof TFile) return cached.path;
    const lower = cleanTarget.toLowerCase();
    const files = this.app.vault.getFiles();
    const matched = files.find(
      f => f.basename.toLowerCase() === lower || f.name.toLowerCase() === lower || f.path.toLowerCase().endsWith(`/${lower}`),
    );
    return matched ? matched.path : null;
  }

  private attachAnalysisInternalLinkHandlers(containerEl: HTMLElement, comp: Component): void {
    comp.registerDomEvent(containerEl, "mouseover", (event: MouseEvent) => {
      const targetEl = (event.target as HTMLElement | null)?.closest<HTMLElement>("a.internal-link");
      if (!targetEl) return;
      const linktext = (targetEl.getAttribute("data-href") || targetEl.getAttribute("href") || "").trim();
      if (!linktext) return;
      this.app.workspace.trigger("hover-link", {
        event,
        source: "aetheric-os",
        hoverParent: containerEl,
        targetEl,
        linktext,
        sourcePath: "",
      });
    });

    const openLinkTarget = (targetEl: HTMLElement) => {
      const linktext = (targetEl.getAttribute("data-href") || targetEl.getAttribute("href") || "").trim();
      if (!linktext) return;
      const destPath = this.resolveVaultTargetPath(linktext);
      if (!destPath) {
        new Notice(`未在知识库中找到对应笔记或图片：${linktext}`);
        return;
      }
      if (this.options?.onOpenNote) {
        this.options.onOpenNote(destPath, true);
      } else {
        void this.app.workspace.openLinkText(linktext, "", true);
      }
    };

    comp.registerDomEvent(containerEl, "click", (event: MouseEvent) => {
      const targetEl = (event.target as HTMLElement | null)?.closest<HTMLElement>("a.internal-link");
      if (!targetEl) return;
      event.preventDefault();
      event.stopPropagation();
      openLinkTarget(targetEl);
    });

    comp.registerDomEvent(containerEl, "mousedown", (event: MouseEvent) => {
      if (event.button !== 1) return;
      if ((event.target as HTMLElement | null)?.closest("a.internal-link")) {
        event.preventDefault();
      }
    });

    comp.registerDomEvent(containerEl, "auxclick", (event: MouseEvent) => {
      if (event.button !== 1) return;
      const targetEl = (event.target as HTMLElement | null)?.closest<HTMLElement>("a.internal-link");
      if (!targetEl) return;
      event.preventDefault();
      event.stopPropagation();
      openLinkTarget(targetEl);
    });
  }

  private async handleChoicePick(question: QuestionItem, key: string): Promise<void> {
    this.revealedQuestionIds.add(question.question_id);
    const hasAnswer = Boolean(question.answer);
    const isCorrect = hasAnswer && key.toUpperCase() === question.answer.toUpperCase();
    const nextStatus: QuestionStatus = hasAnswer ? (isCorrect ? "done" : "errored") : "done";
    this.progress = await this.bankService.recordAttempt(question, {
      status: nextStatus,
      last_choice: key,
    });
    void this.renderFilteredSplit();
  }

  private async markStatus(question: QuestionItem, status: QuestionStatus): Promise<void> {
    this.revealedQuestionIds.add(question.question_id);
    this.progress = await this.bankService.recordAttempt(question, { status });
    this.renderShell(true);
  }

  private async exportErrorCard(question: QuestionItem, chosenAnswer?: string): Promise<void> {
    if (!this.options) return;
    try {
      const receipt = await this.bankService.saveToErrorCard(question, {
        todayIso: this.options.todayIso,
        chosenAnswer,
      });
      this.progress = await this.bankService.loadProgress(false);
      this.revealedQuestionIds.add(question.question_id);
      this.options.onStudyChanged?.();
      new Notice(
        receipt.created
          ? `已生成错题卡至「${question.error_folder}」并关联双链`
          : "该题已存在对应错题卡，可直接打开复盘",
      );
      void this.renderFilteredSplit();
    } catch (error) {
      new Notice(`导出错题卡失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
