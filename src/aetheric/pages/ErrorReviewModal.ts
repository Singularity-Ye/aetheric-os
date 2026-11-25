import { App, Component, MarkdownRenderer, Modal, Notice, TFile, setIcon } from "obsidian";
import { resolveRenderedVaultImages } from "../DocMediaResolver";
import {
  computeNextErrorReviewState,
  formatCompactErrorCardTitle,
  getErrorSubjectTone,
  splitErrorCardRecallSections,
  type ErrorCardSummary,
  type ErrorReviewDecision,
} from "../StudyProgressPolicy";
import type { StudyProgressService } from "../services/StudyProgressService";
import { AosUI, attachMiddleClickOpen } from "../ui/AosUI";

export interface ErrorReviewModalOptions {
  initialMode?: "overview" | "recall";
  cards?: ErrorCardSummary[];
  startIndex?: number;
  onOpenNote?: (path: string, newTab?: boolean) => void;
  onAttachToSchedule?: (card: ErrorCardSummary) => Promise<void>;
  onChanged?: () => void | Promise<void>;
}

/**
 * Unified Error-Review & Active-Recall Hub Modal styled strictly with Aetheric OS
 * `.aos-panel` and `.aos-workbench-action` primitives.
 */
export class ErrorReviewModal extends Modal {
  private mode: "overview" | "recall";
  private queue: ErrorCardSummary[];
  private subjectFilter = "全部";
  private initialTotal: number;
  private currentIndex: number;
  private answerRevealed = false;
  private hintRevealed = false;
  private completedCount = 0;
  private cardMotion: "enter" | "flip" | "slide-next" | "slide-prev" = "enter";
  private renderComponent: Component | null = null;
  private renderSeq = 0;
  private busy = false;
  private keydownHandler: ((event: KeyboardEvent) => void) | null = null;

  constructor(
    app: App,
    private studyService: StudyProgressService,
    private todayDateStr: string,
    private options: ErrorReviewModalOptions = {},
  ) {
    super(app);
    const seedCards = options.cards ?? studyService.getDueErrorCards(todayDateStr);
    this.queue = [...seedCards];
    this.mode = options.initialMode ?? "overview";
    this.initialTotal = Math.max(seedCards.length, 1);
    const requested = options.startIndex ?? 0;
    this.currentIndex = this.queue.length
      ? Math.max(0, Math.min(this.queue.length - 1, requested))
      : 0;
  }

  onOpen(): void {
    this.contentEl.addClass("aos-error-recall-modal");
    this.modalEl.addClass("aos-error-recall-dialog");
    this.keydownHandler = (event: KeyboardEvent) => {
      if (this.busy || this.mode !== "recall" || !this.queue.length) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (!this.answerRevealed && (event.code === "Space" || event.key === "Enter")) {
        event.preventDefault();
        this.answerRevealed = true;
        this.cardMotion = "flip";
        void this.renderView();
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
    this.contentEl.ownerDocument.addEventListener("keydown", this.keydownHandler);
    void this.renderView();
  }

  onClose(): void {
    this.renderSeq += 1;
    this.unloadRenderComponent();
    if (this.keydownHandler) {
      this.contentEl.ownerDocument.removeEventListener("keydown", this.keydownHandler);
      this.keydownHandler = null;
    }
    this.contentEl.empty();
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
    const btn = parent.createEl("button", {
      cls: `aos-workbench-action ${cls}`.trim(),
      attr: {
        type: "button",
        ...(title ? { title, "aria-label": title } : {}),
      },
    });
    if (icon) {
      const ico = btn.createSpan({ cls: "aos-workbench-action-icon" });
      setIcon(ico, icon);
    }
    if (label) {
      btn.createSpan({ cls: "aos-workbench-action-label", text: label });
    }
    return btn;
  }

  private reloadDueCards(): ErrorCardSummary[] {
    return this.studyService.getDueErrorCards(this.todayDateStr);
  }

  private async submitGrade(decision: ErrorReviewDecision): Promise<void> {
    if (this.busy || !this.queue.length) return;
    const card = this.queue[this.currentIndex];
    if (!card) return;
    this.busy = true;
    try {
      const cardEl = this.contentEl.querySelector<HTMLElement>(".aos-recall-flashcard");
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
      await this.renderView();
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

  private async renderView(): Promise<void> {
    const seq = ++this.renderSeq;
    const motion = this.cardMotion;
    this.cardMotion = "enter";
    this.unloadRenderComponent();

    const { contentEl } = this;
    contentEl.empty();

    const allDueCards = this.options.cards ? this.queue : this.reloadDueCards();
    if (!this.options.cards && this.mode === "overview") {
      this.queue = [...allDueCards];
    }
    const todayProgress = this.studyService.getTodayErrorProgress(this.todayDateStr);

    // Unified header bar with AosUI.segmentedControl
    const topHeader = contentEl.createDiv({ cls: "aos-recall-top-shell" });
    const titleGroup = topHeader.createDiv({ cls: "aos-recall-top-title-group" });
    titleGroup.createEl("h2", { cls: "aos-recall-hub-title", text: "错题回炉台" });
    const subCount = todayProgress.totalCount > 0
      ? `今日已消灭 ${todayProgress.clearedCount} / ${todayProgress.totalCount}`
      : allDueCards.length > 0
        ? `${allDueCards.length} 道待刷`
        : "今日已清";
    titleGroup.createSpan({ cls: "aos-recall-sub-status", text: subCount });

    AosUI.segmentedControl(topHeader, {
      activeId: this.mode,
      tabs: [
        { id: "overview", label: `待刷清单 (${allDueCards.length})`, icon: "list-checks" },
        { id: "recall", label: "盲刷抽认卡", icon: "brain" },
      ],
      onChange: nextMode => {
        if (nextMode !== "overview" && nextMode !== "recall") return;
        if (nextMode === "recall" && this.mode !== "recall") {
          const filtered = this.getFilteredCards(allDueCards);
          if (filtered.length > 0) {
            this.queue = [...filtered];
            this.initialTotal = Math.max(this.queue.length + this.completedCount, 1);
            this.currentIndex = Math.max(0, Math.min(this.queue.length - 1, this.currentIndex));
          }
          this.answerRevealed = false;
          this.hintRevealed = false;
          this.cardMotion = "enter";
        }
        this.mode = nextMode;
        void this.renderView();
      },
    });

    if (this.mode === "overview") {
      this.renderOverviewMode(contentEl, allDueCards, todayProgress);
      return;
    }

    await this.renderRecallMode(contentEl, seq, motion, todayProgress);
  }

  private getFilteredCards(cards: ErrorCardSummary[]): ErrorCardSummary[] {
    if (this.subjectFilter === "全部") return cards;
    return cards.filter(card => card.subject === this.subjectFilter);
  }

  private renderOverviewMode(
    contentEl: HTMLElement,
    dueCards: ErrorCardSummary[],
    todayProgress: { clearedCount: number; dueCount: number; totalCount: number },
  ): void {
    const body = contentEl.createDiv({ cls: "aos-recall-body is-overview" });

    // 1. Daily progress & primary launch panel
    const summaryPanel = AosUI.panel(body, { className: "aos-recall-summary-panel" }).panelEl;
    const summaryRow = summaryPanel.createDiv({ cls: "aos-recall-summary-row" });
    const progressMeta = summaryRow.createDiv({ cls: "aos-recall-summary-meta" });

    if (todayProgress.totalCount > 0) {
      const pct = Math.round((todayProgress.clearedCount / todayProgress.totalCount) * 100);
      progressMeta.createDiv({
        cls: "aos-recall-summary-headline",
        text: `今日清零进度 · ${todayProgress.clearedCount} / ${todayProgress.totalCount} (${pct}%)`,
      });
      const track = progressMeta.createDiv({ cls: "aos-recall-progress-track" });
      const fill = track.createDiv({ cls: "aos-recall-progress-fill" });
      fill.style.width = `${pct}%`;
    } else {
      progressMeta.createDiv({
        cls: "aos-recall-summary-headline",
        text: "扫描格物院 next_review <= 今天 的错题卡；按 +2 → +5 → +12 天或已掌握推进。",
      });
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
        void this.renderView();
      });
    }

    // 2. Subject filters
    const subjectCounts = new Map<string, number>();
    for (const card of dueCards) {
      subjectCounts.set(card.subject, (subjectCounts.get(card.subject) ?? 0) + 1);
    }
    if (this.subjectFilter !== "全部" && !subjectCounts.has(this.subjectFilter)) {
      this.subjectFilter = "全部";
    }
    if (subjectCounts.size > 1) {
      const filterRow = body.createDiv({ cls: "aos-recall-filter-bar" });
      const makeFilter = (label: string, count: number, value: string, tone?: string): void => {
        const active = this.subjectFilter === value;
        const btn = this.createWorkbenchButton(
          filterRow,
          `${label} (${count})`,
          null,
          active ? "is-primary" : "is-quiet",
        );
        if (tone) {
          const dot = btn.createSpan({ cls: `aos-schedule-error-dot is-tone-${tone}` });
          btn.prepend(dot);
        }
        btn.addEventListener("click", () => {
          this.subjectFilter = value;
          void this.renderView();
        });
      };
      makeFilter("全部", dueCards.length, "全部");
      for (const [subj, count] of subjectCounts.entries()) {
        makeFilter(subj, count, subj, getErrorSubjectTone(subj));
      }
    }

    // 3. Due cards list
    const listPanel = AosUI.panel(body, { className: "aos-recall-list-panel" }).panelEl;
    if (!filteredCards.length) {
      AosUI.empty(
        listPanel,
        todayProgress.clearedCount > 0
          ? `今日 ${todayProgress.clearedCount} 道到期错题已全部清零，保持手感继续推进正课吧。`
          : "当前没有到期的待刷错题。",
      );
    } else {
      const list = listPanel.createDiv({ cls: "aos-recall-overview-list" });
      filteredCards.forEach((card, index) => {
        const tone = getErrorSubjectTone(card.subject);
        const row = list.createDiv({
          cls: "aos-recall-overview-row",
          attr: { role: "button", tabindex: "0", title: `点击盲刷：${card.title}` },
        });
        row.addEventListener("click", () => {
          this.queue = [...filteredCards];
          this.initialTotal = Math.max(this.queue.length + this.completedCount, 1);
          this.currentIndex = index;
          this.answerRevealed = false;
          this.hintRevealed = false;
          this.mode = "recall";
          this.cardMotion = "enter";
          void this.renderView();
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
        info.createDiv({
          cls: `aos-recall-overview-meta ${card.overdueDays > 0 ? "is-overdue" : ""}`.trim(),
          text: [card.subject, card.chapter, card.source, card.masteryStatus, dueLabel].filter(Boolean).join(" · "),
        });

        const rowActions = row.createDiv({ cls: "aos-recall-overview-actions" });
        const openBtn = this.createWorkbenchButton(rowActions, "原文", "file-text", "is-quiet", "打开错题原笔记");
        openBtn.addEventListener("click", event => {
          event.stopPropagation();
          this.close();
          this.options.onOpenNote?.(card.path, false);
        });
        attachMiddleClickOpen(openBtn, () => {
          this.close();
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

    // 4. Weak atomic concepts (moved cleanly out of Schedule sidebar!)
    const weakHotspots = this.studyService.getWeakConceptHotspots(this.todayDateStr, 10);
    if (weakHotspots.length > 0) {
      const hotspotPanel = AosUI.panel(body, {
        title: "关联薄弱考点（已过滤总控台与索引枢纽）",
        className: "aos-recall-hotspot-panel",
      }).panelEl;
      const chipWrap = hotspotPanel.createDiv({ cls: "aos-schedule-weak-concept-chips" });
      for (const hotspot of weakHotspots) {
        const chip = chipWrap.createEl("button", {
          type: "button",
          cls: `aos-workbench-action is-quiet aos-recall-concept-btn ${hotspot.resolved ? "" : "is-unresolved"}`.trim(),
          attr: {
            title: hotspot.resolved
              ? `打开原子考点「${hotspot.title}」（关联 ${hotspot.errorCount} 道未掌握错题）`
              : `「${hotspot.title}」为待沉淀原子笔记（已有 ${hotspot.errorCount} 道错题指向此红链）`,
          },
        });
        chip.createSpan({ cls: "aos-workbench-action-label", text: `${hotspot.title} · ${hotspot.errorCount}题` });
        chip.addEventListener("click", () => {
          if (hotspot.path) {
            this.close();
            this.options.onOpenNote?.(hotspot.path, false);
          } else {
            new Notice(`「${hotspot.title}」尚未创建笔记，可从对应错题正文的红链点击新建`);
          }
        });
      }
    }
  }

  private async renderRecallMode(
    contentEl: HTMLElement,
    seq: number,
    motion: "enter" | "flip" | "slide-next" | "slide-prev",
    todayProgress: { clearedCount: number; dueCount: number; totalCount: number },
  ): Promise<void> {
    const pct = Math.min(100, Math.round((this.completedCount / this.initialTotal) * 100));
    const progressStrip = contentEl.createDiv({ cls: "aos-recall-progress-strip" });
    const progressTrack = progressStrip.createDiv({ cls: "aos-recall-progress-track" });
    const progressFill = progressTrack.createDiv({ cls: "aos-recall-progress-fill" });
    progressFill.style.width = `${this.queue.length ? Math.max(6, pct) : 100}%`;

    if (!this.queue.length) {
      const emptyPanel = AosUI.panel(contentEl, { className: "aos-recall-complete is-entering" }).panelEl;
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
      const backList = this.createWorkbenchButton(actionRow, "回到清单", "list-checks", "is-quiet");
      backList.addEventListener("click", () => {
        this.mode = "overview";
        void this.renderView();
      });
      const closeBtn = this.createWorkbenchButton(actionRow, "关闭", "check", "is-primary");
      closeBtn.addEventListener("click", () => this.close());
      return;
    }

    const card = this.queue[this.currentIndex];
    const tone = getErrorSubjectTone(card.subject);
    const compactTitle = formatCompactErrorCardTitle(card.title, card.subject);

    const header = contentEl.createDiv({ cls: "aos-recall-header" });
    const metaLeft = header.createDiv({ cls: "aos-recall-badges" });
    const subjBadge = metaLeft.createSpan({ cls: "aos-recall-subject-pill" });
    subjBadge.createSpan({ cls: `aos-schedule-error-dot is-tone-${tone}` });
    subjBadge.createSpan({
      text: [card.subject, card.chapter, card.source].filter(Boolean).join(" · "),
    });
    metaLeft.createSpan({
      cls: `aos-recall-meta-pill ${card.overdueDays > 0 ? "is-overdue" : ""}`.trim(),
      text: card.overdueDays > 0 ? `逾期 ${card.overdueDays} 天` : card.masteryStatus,
    });
    metaLeft.createSpan({
      cls: "aos-recall-progress-pill",
      text: `${this.currentIndex + 1} / ${this.queue.length}${this.completedCount > 0 ? ` · 本轮已完成 ${this.completedCount}` : ""}`,
    });

    const navActions = header.createDiv({ cls: "aos-recall-nav-actions" });
    if (this.queue.length > 1) {
      const prevBtn = this.createWorkbenchButton(navActions, "", "chevron-left", "is-quiet", "上一题");
      prevBtn.addEventListener("click", () => {
        this.currentIndex = (this.currentIndex - 1 + this.queue.length) % this.queue.length;
        this.answerRevealed = false;
        this.hintRevealed = false;
        this.cardMotion = "slide-prev";
        void this.renderView();
      });

      const nextBtn = this.createWorkbenchButton(navActions, "", "chevron-right", "is-quiet", "跳过下一题");
      nextBtn.addEventListener("click", () => {
        this.currentIndex = (this.currentIndex + 1) % this.queue.length;
        this.answerRevealed = false;
        this.hintRevealed = false;
        this.cardMotion = "slide-next";
        void this.renderView();
      });
    }
    if (this.options.onOpenNote) {
      const openBtn = this.createWorkbenchButton(navActions, "原文", "file-text", "is-quiet", "打开错题原笔记");
      openBtn.addEventListener("click", () => {
        this.close();
        this.options.onOpenNote?.(card.path, false);
      });
    }

    const file = this.app.vault.getAbstractFileByPath(card.path);
    if (!(file instanceof TFile)) {
      AosUI.empty(contentEl, `未找到错题文件：${card.path}`);
      return;
    }

    const rawMarkdown = await this.app.vault.cachedRead(file);
    if (seq !== this.renderSeq || !this.contentEl.isConnected) return;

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

    const body = contentEl.createDiv({ cls: "aos-recall-body" });
    const cardShell = body.createDiv({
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

      // Unified Aetheric workbench footer bar (no oversized solid capsule)
      const frontFooter = contentEl.createDiv({ cls: "aos-recall-front-actions" });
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
          void this.renderView();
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
        void this.renderView();
      });
      return;
    }

    // Back face: revealed title + mistake contrast + core derivation + interactive checklist + concepts
    const backHead = cardShell.createDiv({ cls: "aos-recall-back-head" });
    backHead.createEl("h2", { cls: "aos-recall-back-title", text: compactTitle });
    if (card.errorType) {
      backHead.createSpan({ cls: "aos-recall-error-type-pill", text: `错因 · ${card.errorType}` });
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
          if (target.path && this.options.onOpenNote) {
            this.close();
            this.options.onOpenNote(target.path, false);
          } else {
            new Notice(`「${target.title}」当前为待新建原子笔记，可点右上「原文」从红链创建`);
          }
        });
      }
    }

    // Unified Aetheric workbench grading footer
    const footer = contentEl.createDiv({ cls: "aos-recall-footer" });
    const normalPreview = computeNextErrorReviewState({ review_count: card.reviewCount }, this.todayDateStr);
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
