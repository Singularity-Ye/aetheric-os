import { App, Component, MarkdownRenderer, Notice, TFile, setIcon } from "obsidian";
import { resolveRenderedVaultImages } from "../DocMediaResolver";
import {
  computeNextErrorReviewState,
  formatCompactErrorCardTitle,
  getErrorSubjectTone,
  splitErrorCardRecallSections,
  type DailyErrorReviewPlan,
  type DeferredErrorCard,
  type ErrorCardSummary,
  type ErrorReviewDecision,
  type TodayErrorProgress,
} from "../StudyProgressPolicy";
import type { StudyProgressService } from "../services/StudyProgressService";
import { AosUI, attachMiddleClickOpen } from "../ui/AosUI";

export interface ErrorRecallDeckOptions {
  initialMode?: "list" | "recall";
  initialSubjectFilter?: string;
  initialCardPath?: string;
  cards?: ErrorCardSummary[];
  startIndex?: number;
  allowReturnToList?: boolean;
  onSessionChange?: (patch: { mode?: "list" | "recall"; subjectFilter?: string; currentCardPath?: string }) => void;
  onRecordHistory?: () => void;
  onOpenNote?: (path: string, newTab?: boolean) => void;
  onAttachToSchedule?: (card: ErrorCardSummary) => Promise<void>;
  onChanged?: () => void | Promise<void>;
  onRequestClose?: () => void;
}

/**
 * Reusable Error-Review List + Active-Recall Flashcard Deck.
 * Shared by the standalone StudyPage and quick single-card recall modals.
 */
export class ErrorRecallDeck {
  private host: HTMLElement | null = null;
  private mode: "list" | "recall";
  private queue: ErrorCardSummary[] = [];
  private subjectFilter = "全部";
  private initialTotal = 1;
  private currentIndex = 0;
  private answerRevealed = false;
  private hintRevealed = false;
  private completedCount = 0;
  private cardMotion: "enter" | "flip" | "slide-next" | "slide-prev" = "enter";
  private renderComponent: Component | null = null;
  private renderSeq = 0;
  private busy = false;
  private keydownHandler: ((event: KeyboardEvent) => void) | null = null;
  private options: ErrorRecallDeckOptions = {};

  constructor(
    private app: App,
    private studyService: StudyProgressService,
    private todayDateStr: string,
  ) {
    this.mode = "list";
  }

  mount(host: HTMLElement, options: ErrorRecallDeckOptions = {}): void {
    this.unmount();
    this.host = host;
    this.options = options;
    this.subjectFilter = options.initialSubjectFilter || "全部";
    const seedCards = options.cards ?? this.studyService.getDueErrorCards(this.todayDateStr);
    const activeSeed = options.cards ? seedCards : this.getFilteredCards(seedCards);
    this.queue = [...activeSeed];
    this.mode = options.initialMode ?? "list";
    this.initialTotal = Math.max(this.queue.length, 1);
    const matchedIdx = options.initialCardPath
      ? this.queue.findIndex(c => c.path === options.initialCardPath)
      : -1;
    const requested = matchedIdx >= 0 ? matchedIdx : (options.startIndex ?? 0);
    this.currentIndex = this.queue.length
      ? Math.max(0, Math.min(this.queue.length - 1, requested))
      : 0;
    if (this.mode === "recall" && this.queue.length === 0) {
      this.mode = "list";
    }
    this.answerRevealed = false;
    this.hintRevealed = false;

    this.keydownHandler = (event: KeyboardEvent) => {
      if (this.busy || this.mode !== "recall" || !this.queue.length || !this.host?.isConnected) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (!this.answerRevealed && (event.code === "Space" || event.key === "Enter")) {
        event.preventDefault();
        this.answerRevealed = true;
        this.cardMotion = "flip";
        void this.render();
        return;
      }
      if (this.answerRevealed) {
        if (event.key === "1") {
          event.preventDefault();
          void this.submitGrade("again");
        } else if (event.key === "2") {
          event.preventDefault();
          void this.submitGrade("normal");
        } else if (event.key === "3") {
          event.preventDefault();
          void this.submitGrade("mastered");
        }
      }
    };
    host.ownerDocument.addEventListener("keydown", this.keydownHandler);
    void this.render();
  }

  unmount(): void {
    this.renderSeq += 1;
    this.unloadRenderComponent();
    if (this.keydownHandler && this.host) {
      this.host.ownerDocument.removeEventListener("keydown", this.keydownHandler);
    }
    this.keydownHandler = null;
    this.host = null;
  }

  refresh(): void {
    if (!this.host?.isConnected) return;
    if (!this.options.cards && this.mode === "list") {
      this.queue = [...this.studyService.getDueErrorCards(this.todayDateStr)];
    }
    void this.render();
  }

  private unloadRenderComponent(): void {
    if (this.renderComponent) {
      this.renderComponent.unload();
      this.renderComponent = null;
    }
  }

  private createWorkbenchButton(
    parent: HTMLElement,
    label: string,
    icon: string | null,
    cls: string,
    title?: string,
  ): HTMLButtonElement {
    return AosUI.workbenchAction(parent, label, icon, cls, title ?? label);
  }

  private getFilteredCards(cards: ErrorCardSummary[]): ErrorCardSummary[] {
    if (this.subjectFilter === "全部") return cards;
    return cards.filter(card => card.subject === this.subjectFilter);
  }

  private async submitGrade(decision: ErrorReviewDecision): Promise<void> {
    if (this.busy || !this.queue.length || !this.host) return;
    const card = this.queue[this.currentIndex];
    if (!card) return;
    this.busy = true;
    try {
      const cardEl = this.host.querySelector<HTMLElement>(".aos-recall-flashcard");
      if (cardEl) {
        cardEl.classList.add(decision === "again" ? "is-exiting-left" : "is-exiting-right");
      }
      await Promise.all([
        this.studyService.applyErrorCardReviewDecision(card.path, this.todayDateStr, decision),
        new Promise(resolve => window.setTimeout(resolve, 140)),
      ]);
      this.completedCount += 1;
      this.queue.splice(this.currentIndex, 1);
      if (this.currentIndex >= this.queue.length) {
        this.currentIndex = Math.max(0, this.queue.length - 1);
      }
      this.answerRevealed = false;
      this.hintRevealed = false;
      this.cardMotion = "slide-next";
      await this.options.onChanged?.();
      await this.render();
    } catch (error) {
      new Notice(`推进错题失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.busy = false;
    }
  }

  private async renderMarkdownBlock(targetEl: HTMLElement, markdown: string, sourcePath: string): Promise<void> {
    if (!this.renderComponent) return;
    await MarkdownRenderer.render(this.app, markdown, targetEl, sourcePath, this.renderComponent);
    resolveRenderedVaultImages(this.app, targetEl, sourcePath);
  }

  private async render(): Promise<void> {
    if (!this.host) return;
    const seq = ++this.renderSeq;
    const motion = this.cardMotion;
    this.cardMotion = "enter";
    this.unloadRenderComponent();

    const container = this.host;
    container.empty();

    const plan: DailyErrorReviewPlan | null = this.options.cards
      ? null
      : this.studyService.getDailyErrorReviewPlan(this.todayDateStr);
    const allDueCards = plan ? plan.todayBatch : this.queue;
    if (!this.options.cards && this.mode === "list") {
      this.queue = [...allDueCards];
    }
    const todayProgress = this.studyService.getTodayErrorProgress(this.todayDateStr);

    const currentCard = this.mode === "recall" ? this.queue[this.currentIndex] : undefined;
    this.options.onSessionChange?.({
      mode: this.mode,
      subjectFilter: this.subjectFilter,
      currentCardPath: currentCard?.path ?? "",
    });
    if (this.mode === "list") {
      this.renderListMode(container, allDueCards, todayProgress, plan);
      return;
    }
    await this.renderRecallMode(container, seq, motion, todayProgress);
  }

  private renderListMode(
    container: HTMLElement,
    dueCards: ErrorCardSummary[],
    todayProgress: TodayErrorProgress,
    plan: DailyErrorReviewPlan | null,
  ): void {
    const profile = this.studyService.getStudyProfile();
    const summaryPanel = AosUI.panel(container, { className: "aos-recall-summary-panel" }).panelEl;
    const summaryRow = summaryPanel.createDiv({ cls: "aos-recall-summary-row" });
    const progressMeta = summaryRow.createDiv({ cls: "aos-recall-summary-meta" });

    if (todayProgress.totalCount > 0) {
      const pct = Math.round((todayProgress.clearedCount / todayProgress.totalCount) * 100);
      progressMeta.createDiv({
        cls: "aos-recall-summary-headline",
        text: `今日清零进度 · ${todayProgress.clearedCount} / ${todayProgress.totalCount} (${pct}%)`,
      });
      AosUI.progressBar(progressMeta, { value: pct, height: "sm" });
    } else {
      progressMeta.createDiv({
        cls: "aos-recall-summary-headline",
        text: "扫描当前研学目录下 next_review <= 今天 的错题卡；按跨科混排与每日配额推题。",
      });
    }

    if (plan && plan.totalDueCount > 0) {
      const ruleBits: string[] = ["跨科轮询混排"];
      if (plan.dailyLimit > 0) ruleBits.push(`每日上限 ${plan.dailyLimit} 题`);
      if (profile.maxErrorCardsPerConceptPerDay > 0) {
        ruleBits.push(`同考点每日至多 ${profile.maxErrorCardsPerConceptPerDay} 题`);
      }
      const noteText = plan.deferred.length > 0
        ? `${ruleBits.join(" · ")}；到期总池 ${plan.totalDueCount} 题，已顺延 ${plan.deferred.length} 题防止雪崩。`
        : `${ruleBits.join(" · ")}；当前共 ${plan.totalDueCount} 题待刷。`;
      progressMeta.createDiv({ cls: "aos-recall-summary-note", text: noteText });
    }

    const filteredCards = this.getFilteredCards(dueCards);
    if (filteredCards.length > 0) {
      const estMin = Math.max(1, Math.ceil(filteredCards.length * 1.2));
      const startBtn = this.createWorkbenchButton(
        summaryRow,
        `开启盲刷 (${filteredCards.length} 题 · 约 ${estMin} 分钟)`,
        "play",
        "is-primary",
        "切入盲刷抽认卡模式：先看题干回忆，再翻面核对解析",
      );
      startBtn.addEventListener("click", () => {
        this.queue = [...filteredCards];
        this.initialTotal = Math.max(this.queue.length + this.completedCount, 1);
        this.currentIndex = 0;
        this.answerRevealed = false;
        this.hintRevealed = false;
        this.mode = "recall";
        this.cardMotion = "enter";
        void this.render().then(() => this.options.onRecordHistory?.());
      });
    }

    const subjectCounts = new Map<string, number>();
    for (const card of dueCards) {
      subjectCounts.set(card.subject, (subjectCounts.get(card.subject) ?? 0) + 1);
    }
    if (this.subjectFilter !== "全部" && !subjectCounts.has(this.subjectFilter)) {
      this.subjectFilter = "全部";
    }
    if (subjectCounts.size > 1) {
      const filterRow = container.createDiv({ cls: "aos-recall-filter-bar" });
      const makeFilter = (label: string, count: number, value: string, tone?: string): void => {
        AosUI.chip(filterRow, {
          label: `${label} (${count})`,
          dotClass: tone ? `aos-schedule-error-dot is-tone-${tone}` : undefined,
          active: this.subjectFilter === value,
          onClick: () => {
            this.subjectFilter = value;
            void this.render();
          },
        });
      };
      makeFilter("全部", dueCards.length, "全部");
      for (const [subj, count] of subjectCounts.entries()) {
        makeFilter(subj, count, subj, getErrorSubjectTone(subj));
      }
    }

    const grid = container.createDiv({ cls: "aos-study-error-grid" });
    const mainStack = grid.createDiv({ cls: "aos-study-main-stack" });

    // Left/Main column: Due cards list + collapsible deferred backlog
    const listPanel = AosUI.panel(mainStack, {
      title: `今日待刷清单 (${filteredCards.length})`,
      className: "aos-recall-list-panel",
    }).panelEl;

    if (!filteredCards.length) {
      AosUI.empty(
        listPanel,
        todayProgress.clearedCount > 0
          ? `今日 ${todayProgress.clearedCount} 道推荐错题已全部清零，保持手感继续推进正课吧。`
          : "当前没有到期的待刷错题。",
      );
    } else {
      const list = listPanel.createDiv({ cls: "aos-recall-overview-list" });
      filteredCards.forEach((card, index) => {
        const tone = getErrorSubjectTone(card.subject);
        const row = list.createDiv({
          cls: "aos-recall-overview-row",
          attr: { role: "button", tabindex: "0", title: `点击进入盲刷：${card.title}` },
        });
        row.addEventListener("click", () => {
          this.queue = [...filteredCards];
          this.initialTotal = Math.max(this.queue.length + this.completedCount, 1);
          this.currentIndex = index;
          this.answerRevealed = false;
          this.hintRevealed = false;
          this.mode = "recall";
          this.cardMotion = "enter";
          void this.render().then(() => this.options.onRecordHistory?.());
        });
        row.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            row.click();
          }
        });

        const dot = row.createSpan({ cls: `aos-schedule-error-dot is-tone-${tone}` });
        dot.setAttribute("aria-hidden", "true");

        const info = row.createDiv({ cls: "aos-recall-overview-info" });
        info.createDiv({
          cls: "aos-recall-overview-title",
          text: formatCompactErrorCardTitle(card.title, card.subject),
        });
        const dueLabel = card.overdueDays > 0
          ? `逾期 ${card.overdueDays} 天`
          : card.nextReview
            ? "今日到期"
            : "首轮待刷";
        const conceptTag = card.primaryConcept && card.primaryConcept !== card.chapter ? card.primaryConcept : "";
        info.createDiv({
          cls: `aos-recall-overview-meta ${card.overdueDays > 0 ? "is-overdue" : ""}`.trim(),
          text: [card.subject, conceptTag, card.chapter, card.masteryStatus, dueLabel].filter(Boolean).join(" · "),
        });

        const rowActions = row.createDiv({ cls: "aos-recall-overview-actions" });
        const openBtn = this.createWorkbenchButton(rowActions, "原文", "file-text", "is-quiet", "打开错题原笔记");
        openBtn.addEventListener("click", event => {
          event.stopPropagation();
          this.options.onOpenNote?.(card.path, false);
        });
        attachMiddleClickOpen(openBtn, () => {
          this.options.onOpenNote?.(card.path, true);
        });

        if (this.options.onAttachToSchedule) {
          const scheduleBtn = this.createWorkbenchButton(rowActions, "排入日程", "calendar-plus", "is-quiet", "加入日程候选任务");
          scheduleBtn.addEventListener("click", event => {
            event.stopPropagation();
            scheduleBtn.disabled = true;
            void this.options.onAttachToSchedule!(card).finally(() => {
              if (scheduleBtn.isConnected) scheduleBtn.disabled = false;
            });
          });
        }
      });
    }

    const deferredList: DeferredErrorCard[] = (plan?.deferred ?? []).filter(
      item => this.subjectFilter === "全部" || item.card.subject === this.subjectFilter,
    );
    if (deferredList.length > 0) {
      const detailsEl = mainStack.createEl("details", { cls: "aos-panel aos-recall-deferred-panel" });
      detailsEl.createEl("summary", {
        cls: "aos-recall-deferred-summary",
        text: `顺延排队池 (${deferredList.length} 题 · 同考点/超日配额已延后，展开可临时加练)`,
      });
      const deferredWrap = detailsEl.createDiv({ cls: "aos-recall-overview-list aos-recall-deferred-list" });
      for (const item of deferredList) {
        const card = item.card;
        const tone = getErrorSubjectTone(card.subject);
        const row = deferredWrap.createDiv({ cls: "aos-recall-overview-row is-deferred" });

        const dot = row.createSpan({ cls: `aos-schedule-error-dot is-tone-${tone}` });
        dot.setAttribute("aria-hidden", "true");

        const info = row.createDiv({ cls: "aos-recall-overview-info" });
        info.createDiv({
          cls: "aos-recall-overview-title",
          text: formatCompactErrorCardTitle(card.title, card.subject),
        });
        const dueLabel = card.overdueDays > 0 ? `逾期 ${card.overdueDays} 天` : "今日到期";
        info.createDiv({
          cls: "aos-recall-overview-meta",
          text: [card.subject, card.primaryConcept, dueLabel, item.reasonLabel].filter(Boolean).join(" · "),
        });

        const rowActions = row.createDiv({ cls: "aos-recall-overview-actions" });
        const drillBtn = this.createWorkbenchButton(rowActions, "加练", "play", "is-quiet", "立即进入此题盲刷");
        drillBtn.addEventListener("click", event => {
          event.stopPropagation();
          this.queue = [card];
          this.initialTotal = Math.max(1 + this.completedCount, 1);
          this.currentIndex = 0;
          this.answerRevealed = false;
          this.hintRevealed = false;
          this.mode = "recall";
          this.cardMotion = "enter";
          void this.render().then(() => this.options.onRecordHistory?.());
        });
        const openBtn = this.createWorkbenchButton(rowActions, "原文", "file-text", "is-quiet", "打开错题原笔记");
        openBtn.addEventListener("click", event => {
          event.stopPropagation();
          this.options.onOpenNote?.(card.path, false);
        });
        attachMiddleClickOpen(openBtn, () => {
          this.options.onOpenNote?.(card.path, true);
        });
      }
    }

    // Right column: Weak atomic concepts + Deck stats
    const sideStack = grid.createDiv({ cls: "aos-study-side-stack" });
    const allCards = this.studyService.getAllErrorCards(this.todayDateStr);
    const masteredCount = allCards.filter(c => c.masteryStatus === "已掌握").length;
    const round2Count = allCards.filter(c => c.masteryStatus === "待二刷").length;
    const round3Count = allCards.filter(c => c.masteryStatus === "待三刷").length;

    const statsPanel = AosUI.panel(sideStack, { title: "错题库盘点" }).panelEl;
    const statsGrid = statsPanel.createDiv({ cls: "aos-study-mini-metrics" });
    AosUI.metric(statsGrid, "在库错题", String(allCards.length));
    AosUI.metric(statsGrid, "待二刷 / 三刷", `${round2Count} / ${round3Count}`);
    AosUI.metric(statsGrid, "已掌握", String(masteredCount));

    const weakHotspots = this.studyService.getWeakConceptHotspots(this.todayDateStr, 12);
    const hotspotPanel = AosUI.panel(sideStack, {
      title: "高频薄弱考点（已过滤枢纽页）",
      note: "点击可直接跳转原子笔记；虚线表示尚有未成稿红链。",
    }).panelEl;
    if (!weakHotspots.length) {
      AosUI.empty(hotspotPanel, "暂无聚合薄弱考点（可在错题中用 [[考点名]] 双链锚定）");
    } else {
      const chipWrap = hotspotPanel.createDiv({ cls: "aos-schedule-weak-concept-chips" });
      for (const hotspot of weakHotspots) {
        AosUI.chip(chipWrap, {
          label: `${hotspot.title} · ${hotspot.errorCount}题`,
          className: `aos-recall-concept-btn ${hotspot.resolved ? "" : "is-unresolved"}`.trim(),
          title: hotspot.resolved
            ? `打开原子考点「${hotspot.title}」（关联 ${hotspot.errorCount} 道未掌握错题）`
            : `「${hotspot.title}」为待沉淀原子笔记（已有 ${hotspot.errorCount} 道错题指向此红链）`,
          onClick: () => {
            if (hotspot.path) {
              this.options.onOpenNote?.(hotspot.path, false);
            } else {
              new Notice(`「${hotspot.title}」尚未创建笔记，可从对应错题正文的红链点击新建`);
            }
          },
        });
      }
    }
  }

  private async renderRecallMode(
    container: HTMLElement,
    seq: number,
    motion: "enter" | "flip" | "slide-next" | "slide-prev",
    todayProgress: { clearedCount: number; dueCount: number; totalCount: number },
  ): Promise<void> {
    const pct = Math.min(100, Math.round((this.completedCount / this.initialTotal) * 100));
    const progressStrip = container.createDiv({ cls: "aos-recall-progress-strip" });
    AosUI.progressBar(progressStrip, {
      value: this.queue.length ? Math.max(6, pct) : 100,
      height: "sm",
    });

    if (!this.queue.length) {
      const emptyPanel = AosUI.panel(container, { className: "aos-recall-complete is-entering" }).panelEl;
      const iconWrap = emptyPanel.createDiv({ cls: "aos-recall-complete-icon" });
      setIcon(iconWrap, this.completedCount > 0 || todayProgress.clearedCount > 0 ? "sparkles" : "check-circle-2");
      emptyPanel.createEl("h2", {
        text: this.completedCount > 0 ? "本轮盲刷全部过关" : "当前没有到期错题",
      });
      emptyPanel.createDiv({
        cls: "aos-recall-complete-desc",
        text: this.completedCount > 0
          ? `刚刚完成 ${this.completedCount} 道错题回忆与间隔推进，保持节奏继续推进正课。`
          : "今日到期错题队列已清空。",
      });
      const actionRow = emptyPanel.createDiv({ cls: "aos-recall-complete-actions" });
      if (this.options.allowReturnToList !== false) {
        const backList = this.createWorkbenchButton(actionRow, "回到清单", "list-checks", "is-primary");
        backList.addEventListener("click", () => {
          this.mode = "list";
          void this.render().then(() => this.options.onRecordHistory?.());
        });
      }
      if (this.options.onRequestClose) {
        const closeBtn = this.createWorkbenchButton(actionRow, "关闭", "check", "is-quiet");
        closeBtn.addEventListener("click", () => this.options.onRequestClose?.());
      }
      return;
    }

    const card = this.queue[this.currentIndex];
    const tone = getErrorSubjectTone(card.subject);
    const compactTitle = formatCompactErrorCardTitle(card.title, card.subject);

    const header = container.createDiv({ cls: "aos-recall-header" });
    const metaLeft = header.createDiv({ cls: "aos-recall-badges" });
    if (this.options.allowReturnToList !== false) {
      const backBtn = this.createWorkbenchButton(metaLeft, "待刷清单", "arrow-left", "is-quiet", "返回待刷错题清单");
      backBtn.addEventListener("click", () => {
        this.mode = "list";
        this.answerRevealed = false;
        this.hintRevealed = false;
        void this.render().then(() => this.options.onRecordHistory?.());
      });
    }
    AosUI.badge(metaLeft, {
      label: [card.subject, card.chapter, card.source].filter(Boolean).join(" · "),
      dotClass: `aos-schedule-error-dot is-tone-${tone}`,
    });
    AosUI.badge(metaLeft, {
      label: card.overdueDays > 0 ? `逾期 ${card.overdueDays} 天` : card.masteryStatus,
      tone: card.overdueDays > 0 ? "danger" : "neutral",
    });
    AosUI.badge(metaLeft, {
      label: `${this.currentIndex + 1} / ${this.queue.length}${this.completedCount > 0 ? ` · 本轮已完成 ${this.completedCount}` : ""}`,
      tone: "gold",
    });

    const navActions = header.createDiv({ cls: "aos-recall-nav-actions" });
    if (this.queue.length > 1) {
      const prevBtn = this.createWorkbenchButton(navActions, "", "chevron-left", "is-quiet", "上一题");
      prevBtn.addEventListener("click", () => {
        this.currentIndex = (this.currentIndex - 1 + this.queue.length) % this.queue.length;
        this.answerRevealed = false;
        this.hintRevealed = false;
        this.cardMotion = "slide-prev";
        void this.render();
      });

      const nextBtn = this.createWorkbenchButton(navActions, "", "chevron-right", "is-quiet", "跳过下一题");
      nextBtn.addEventListener("click", () => {
        this.currentIndex = (this.currentIndex + 1) % this.queue.length;
        this.answerRevealed = false;
        this.hintRevealed = false;
        this.cardMotion = "slide-next";
        void this.render();
      });
    }
    if (this.options.onOpenNote) {
      const openBtn = this.createWorkbenchButton(navActions, "原文", "file-text", "is-quiet", "打开错题原笔记");
      openBtn.addEventListener("click", () => {
        this.options.onOpenNote?.(card.path, false);
      });
    }

    const file = this.app.vault.getAbstractFileByPath(card.path);
    if (!(file instanceof TFile)) {
      AosUI.empty(container, `未找到错题文件：${card.path}`);
      return;
    }

    const rawMarkdown = await this.app.vault.cachedRead(file);
    if (seq !== this.renderSeq || !container.isConnected) return;

    const sections = splitErrorCardRecallSections(rawMarkdown);
    this.renderComponent = new Component();
    this.renderComponent.load();

    const motionClass = motion === "flip"
      ? "is-flip-reveal"
      : motion === "slide-next"
        ? "is-slide-next"
        : motion === "slide-prev"
          ? "is-slide-prev"
          : "is-entering";

    const cardShell = container.createDiv({
      cls: `aos-panel aos-recall-flashcard ${this.answerRevealed ? "is-back" : "is-front"} ${motionClass}`,
    });

    if (!this.answerRevealed) {
      cardShell.createDiv({
        cls: "aos-recall-card-eyebrow",
        text: "正面回忆 · 先独立推演思路与边界，再翻面核对",
      });

      const promptMarkdown = sections.maskedPromptMarkdown || sections.promptMarkdown || "（该卡暂无正文题干，请打开原文补充）";
      const promptRenderEl = cardShell.createDiv({ cls: "aos-recall-markdown is-front-prompt markdown-rendered" });
      await this.renderMarkdownBlock(promptRenderEl, promptMarkdown, card.path);
      if (seq !== this.renderSeq) return;

      if (sections.hasMistakeHints && this.hintRevealed) {
        const hintRenderEl = cardShell.createDiv({ cls: "aos-recall-hint-box markdown-rendered" });
        await this.renderMarkdownBlock(hintRenderEl, sections.mistakeHintsMarkdown, card.path);
        if (seq !== this.renderSeq) return;
      }

      const frontFooter = container.createDiv({ cls: "aos-recall-front-actions" });
      const frontLeft = frontFooter.createDiv({ cls: "aos-recall-front-left" });
      if (sections.hasMistakeHints) {
        const hintToggle = this.createWorkbenchButton(
          frontLeft,
          this.hintRevealed ? "收起当时踩坑" : "偷看当时错因",
          "eye",
          "is-quiet",
        );
        hintToggle.addEventListener("click", () => {
          this.hintRevealed = !this.hintRevealed;
          void this.render();
        });
      }

      const revealBtn = this.createWorkbenchButton(
        frontFooter,
        "翻面看解析 · Space",
        "rotate-cw",
        "is-primary aos-recall-reveal-action",
        "翻开背面核对核心推导与避坑清单（快捷键 Space / Enter）",
      );
      revealBtn.addEventListener("click", () => {
        this.answerRevealed = true;
        this.cardMotion = "flip";
        void this.render();
      });
      return;
    }

    const backHead = cardShell.createDiv({ cls: "aos-recall-back-head" });
    backHead.createEl("h2", { cls: "aos-recall-back-title", text: compactTitle });
    if (card.errorType) {
      AosUI.badge(backHead, { label: `错因 · ${card.errorType}`, tone: "danger" });
    }

    if (sections.hasMistakeHints) {
      const mistakeBox = cardShell.createDiv({ cls: "aos-recall-compare-box is-mistake" });
      mistakeBox.createDiv({ cls: "aos-recall-compare-label", text: "当时踩坑 / 错解对照" });
      const mistakeRenderEl = mistakeBox.createDiv({ cls: "aos-recall-markdown markdown-rendered" });
      await this.renderMarkdownBlock(mistakeRenderEl, sections.mistakeHintsMarkdown, card.path);
      if (seq !== this.renderSeq) return;
    } else if (sections.maskedPromptMarkdown) {
      const promptReminder = cardShell.createEl("details", { cls: "aos-recall-prompt-recap" });
      promptReminder.createEl("summary", { text: "回看正面题干" });
      const promptRecapEl = promptReminder.createDiv({ cls: "aos-recall-markdown markdown-rendered" });
      await this.renderMarkdownBlock(promptRecapEl, sections.maskedPromptMarkdown, card.path);
      if (seq !== this.renderSeq) return;
    }

    const answerBox = cardShell.createDiv({ cls: "aos-recall-compare-box is-derivation" });
    answerBox.createDiv({ cls: "aos-recall-compare-label", text: "核心推导与正确结论" });
    const derivationBody = sections.derivationMarkdown || sections.answerMarkdown;
    if (sections.hasExplicitAnswerSection && derivationBody) {
      const answerRenderEl = answerBox.createDiv({ cls: "aos-recall-markdown markdown-rendered" });
      await this.renderMarkdownBlock(answerRenderEl, derivationBody, card.path);
      if (seq !== this.renderSeq) return;
    } else if (!sections.hasExplicitAnswerSection) {
      answerBox.createDiv({
        cls: "aos-recall-no-split-note",
        text: "该错题未使用「## 二、…」分节，建议对照原笔记完整核对思路后直接评级。",
      });
    }

    if (sections.takeawayItems.length > 0) {
      const checklistBox = cardShell.createDiv({ cls: "aos-recall-takeaway-box" });
      checklistBox.createDiv({ cls: "aos-recall-compare-label", text: "一题通法 · 避坑检查单" });
      const listEl = checklistBox.createDiv({ cls: "aos-recall-checklist" });
      for (const item of sections.takeawayItems) {
        const row = listEl.createEl("label", {
          cls: `aos-recall-check-item ${item.checked ? "is-checked" : ""}`.trim(),
        });
        const checkbox = row.createEl("input", { type: "checkbox" });
        checkbox.checked = item.checked;
        const textSpan = row.createSpan({ cls: "aos-recall-check-text" });
        await this.renderMarkdownBlock(textSpan, item.text, card.path);
        if (seq !== this.renderSeq) return;
        checkbox.addEventListener("change", () => {
          const nextChecked = checkbox.checked;
          row.classList.toggle("is-checked", nextChecked);
          void this.studyService.toggleErrorCardChecklistItem(card.path, item.text, nextChecked);
        });
      }
    }

    const conceptTargets = this.studyService.getAtomicConceptTargetsForCard(card.path);
    if (conceptTargets.length > 0) {
      const conceptWrap = cardShell.createDiv({ cls: "aos-recall-concept-links" });
      conceptWrap.createSpan({ cls: "aos-recall-concept-label", text: "关联原子考点：" });
      for (const target of conceptTargets) {
        const btn = this.createWorkbenchButton(
          conceptWrap,
          target.path ? target.title : `${target.title}（待补全）`,
          null,
          `is-quiet aos-recall-concept-btn ${target.path ? "" : "is-unresolved"}`.trim(),
        );
        btn.addEventListener("click", () => {
          if (target.path) {
            this.options.onOpenNote?.(target.path, false);
          } else {
            new Notice(`「${target.title}」当前为待新建原子笔记，可点右上「原文」从红链创建`);
          }
        });
      }
    }

    const footer = container.createDiv({ cls: "aos-recall-footer" });
    const normalPreview = computeNextErrorReviewState(
      { review_count: card.reviewCount },
      this.todayDateStr,
      this.studyService.getStudyProfile(),
    );
    const normalSub = normalPreview.interval_days ? `+${normalPreview.interval_days} 天再刷` : "推进为已掌握";

    const createGradeBtn = (
      decision: ErrorReviewDecision,
      variantCls: string,
      icon: string,
      title: string,
      sub: string,
      shortcutKey: string,
    ): HTMLButtonElement => {
      const btn = footer.createEl("button", {
        type: "button",
        cls: `aos-workbench-action aos-recall-grade-action ${variantCls}`.trim(),
        attr: { title: `${title}（快捷键 ${shortcutKey}）` },
      });
      const mainRow = btn.createDiv({ cls: "aos-recall-grade-main" });
      const titleGroup = mainRow.createSpan({ cls: "aos-recall-grade-title" });
      const ico = titleGroup.createSpan({ cls: "aos-workbench-action-icon" });
      setIcon(ico, icon);
      titleGroup.createSpan({ text: title });
      mainRow.createSpan({ cls: "aos-recall-grade-key", text: shortcutKey });
      btn.createDiv({ cls: "aos-recall-grade-sub", text: sub });
      btn.addEventListener("click", () => {
        void this.submitGrade(decision);
      });
      return btn;
    };

    createGradeBtn("again", "is-danger", "rotate-ccw", "再卡一次", "重置 · 明天见", "1");
    createGradeBtn("normal", "", "check", "有点印象", normalSub, "2");
    createGradeBtn("mastered", "is-primary", "check-check", "彻底秒杀", "已掌握出队", "3");
  }
}
