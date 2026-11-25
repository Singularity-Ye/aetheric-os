import { App, Component, MarkdownRenderer, Modal, Notice, TFile, setIcon } from "obsidian";
import type ScriptoriumPlugin from "../../main";
import type { CreatePlanItemInput, PlanItemKind } from "../PlanLedgerService";
import { DEFAULT_SCHEDULE_SHORTCUTS, ScheduleShortcutSettings } from "../../settings";
import { formatShortcut, serializeShortcutEvent } from "../WorkspaceKeymap";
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

export const SCHEDULE_DAY_START = 6 * 60;
export const SCHEDULE_DAY_END = 24 * 60 - 15;
export const SCHEDULE_STEP = 15;

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function snapMinutes(minutes: number, step = 15): number {
  return Math.round(minutes / step) * step;
}

export function scheduleValue(date: string, start: string, end: string): {
  date: string;
  start: string;
  end: string;
  timezone: string;
  fixed: boolean;
  preview: boolean;
} {
  return {
    date,
    start,
    end,
    timezone: "Asia/Shanghai",
    fixed: false,
    preview: false,
  };
}

export function scheduleMinutes(value: string): number {
  const [hourRaw, minuteRaw] = value.split(":");
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;
  return hour * 60 + minute;
}

export function minutesToScheduleTime(minutes: number): string {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function parseLocalDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
}

export function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getWeekDates(dateText: string): string[] {
  const date = parseLocalDate(dateText);
  const day = date.getDay() || 7;
  const monday = new Date(date);
  monday.setDate(date.getDate() - day + 1);
  return Array.from({ length: 7 }, (_, index) => {
    const current = new Date(monday);
    current.setDate(monday.getDate() + index);
    return formatLocalDate(current);
  });
}

export type ScheduleShortcutName = keyof ScheduleShortcutSettings;

const SCHEDULE_SHORTCUT_LABELS: Array<{ key: ScheduleShortcutName; label: string; description: string }> = [
  { key: "moveDayPrevious", label: "前一天", description: "在当前周时间轴向左移动" },
  { key: "moveDayNext", label: "后一天", description: "在当前周时间轴向右移动" },
  { key: "moveTimeEarlier", label: "提前开始", description: "开始时间提前 15 分钟" },
  { key: "moveTimeLater", label: "延后开始", description: "开始时间延后 15 分钟" },
  { key: "resizeShorter", label: "缩短时长", description: "结束时间提前 15 分钟" },
  { key: "resizeLonger", label: "延长时长", description: "结束时间延后 15 分钟" },
  { key: "openDetails", label: "打开详情", description: "打开当前计划卡片详情" },
  { key: "toggleDone", label: "完成 / 恢复", description: "切换任务完成状态" },
];

export class ScheduleCreateModal extends Modal {
  constructor(
    app: App,
    private initial: CreatePlanItemInput,
    private onSubmit: (input: CreatePlanItemInput) => Promise<void>,
    private labels: { heading?: string; submit?: string } = {},
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("aos-schedule-create-modal");
    contentEl.createEl("h2", { text: this.labels.heading ?? "新增计划卡片" });
    contentEl.createDiv({ cls: "aos-schedule-create-note", text: "卡片会写入本地计划事件流，之后刷新页面仍会保留。" });
    if (this.initial.sourceNotePath) {
      contentEl.createDiv({ cls: "aos-schedule-create-source", text: `来源灵感：${this.initial.sourceNotePath}` });
    }

    const form = contentEl.createEl("form", { cls: "aos-schedule-create-form" });
    const titleLabel = form.createEl("label", { cls: "aos-schedule-create-field" });
    titleLabel.createSpan({ text: "标题" });
    const titleInput = titleLabel.createEl("input", {
      attr: { type: "text", placeholder: "例如：整理松果天工台的前沿情报与架构笔记", required: "true", autofocus: "true" },
    });
    titleInput.value = this.initial.title;

    const basics = form.createDiv({ cls: "aos-schedule-create-grid" });
    const kindLabel = basics.createEl("label", { cls: "aos-schedule-create-field" });
    kindLabel.createSpan({ text: "卡片类型" });
    const kindSelect = kindLabel.createEl("select");
    kindSelect.createEl("option", { value: "micro_task", text: "小目标" });
    kindSelect.createEl("option", { value: "focus", text: "今日要事" });
    kindSelect.value = this.initial.kind;

    const dateLabel = basics.createEl("label", { cls: "aos-schedule-create-field" });
    dateLabel.createSpan({ text: "日期" });
    const dateInput = dateLabel.createEl("input", { attr: { type: "date", required: "true" } });
    dateInput.value = this.initial.date;

    const scheduleLabel = form.createEl("label", { cls: "aos-schedule-create-toggle" });
    const scheduleInput = scheduleLabel.createEl("input", { attr: { type: "checkbox" } });
    scheduleInput.checked = this.initial.scheduled;
    scheduleLabel.createSpan({ text: "安排到时间轴" });

    const timeGrid = form.createDiv({ cls: "aos-schedule-create-grid aos-schedule-time-fields" });
    const startLabel = timeGrid.createEl("label", { cls: "aos-schedule-create-field" });
    startLabel.createSpan({ text: "开始" });
    const startInput = startLabel.createEl("input", { attr: { type: "time", required: "true" } });
    startInput.value = this.initial.start;

    const endLabel = timeGrid.createEl("label", { cls: "aos-schedule-create-field" });
    endLabel.createSpan({ text: "结束" });
    const endInput = endLabel.createEl("input", { attr: { type: "time", required: "true" } });
    endInput.value = this.initial.end;

    const updateTimeState = (): void => {
      startInput.disabled = !scheduleInput.checked;
      endInput.disabled = !scheduleInput.checked;
      timeGrid.classList.toggle("is-disabled", !scheduleInput.checked);
    };
    scheduleInput.addEventListener("change", updateTimeState);
    updateTimeState();

    const actions = form.createDiv({ cls: "aos-schedule-create-actions" });
    const cancel = actions.createEl("button", { type: "button", text: "取消" });
    const submit = actions.createEl("button", { type: "submit", cls: "mod-cta", text: this.labels.submit ?? "加入计划" });
    cancel.addEventListener("click", () => this.close());
    form.addEventListener("submit", event => {
      event.preventDefault();
      const title = titleInput.value.trim();
      if (!title || !dateInput.value) {
        new Notice("请填写标题和日期");
        return;
      }
      const input: CreatePlanItemInput = {
        title,
        kind: kindSelect.value as PlanItemKind,
        date: dateInput.value,
        scheduled: scheduleInput.checked,
        start: startInput.value,
        end: endInput.value,
        sourceNotePath: this.initial.sourceNotePath,
      };
      submit.disabled = true;
      void this.onSubmit(input)
        .then(() => this.close())
        .catch(error => {
          submit.disabled = false;
          new Notice(`新增卡片失败：${error instanceof Error ? error.message : String(error)}`);
        });
    });
  }
}

export class ScheduleShortcutModal extends Modal {
  constructor(
    app: App,
    private plugin: ScriptoriumPlugin,
    private onSaved: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("aos-schedule-shortcut-modal");
    contentEl.createEl("h2", { text: "日程快捷键" });
    contentEl.createDiv({
      cls: "aos-schedule-shortcut-note",
      text: "先点击右侧按键框，再按下想要的组合键。快捷键只在时间轴卡片获得焦点时生效，不会覆盖 Obsidian 的全局命令。",
    });

    let draft: ScheduleShortcutSettings = structuredClone(this.plugin.settings.scheduleShortcuts ?? DEFAULT_SCHEDULE_SHORTCUTS);
    let capturing: ScheduleShortcutName | null = null;
    const captureButtons = new Map<ScheduleShortcutName, HTMLButtonElement>();

    const setCaptureText = (key: ScheduleShortcutName, text?: string): void => {
      const button = captureButtons.get(key);
      if (!button) return;
      button.empty();
      button.createSpan({ text: text ?? formatShortcut(draft[key]) });
    };
    const stopCapturing = (): void => {
      if (capturing) setCaptureText(capturing);
      capturing = null;
    };

    const list = contentEl.createDiv({ cls: "aos-schedule-shortcut-list" });
    for (const action of SCHEDULE_SHORTCUT_LABELS) {
      const row = list.createDiv({ cls: "aos-schedule-shortcut-row" });
      const description = row.createDiv({ cls: "aos-schedule-shortcut-description" });
      description.createDiv({ cls: "aos-schedule-shortcut-label", text: action.label });
      description.createDiv({ cls: "aos-schedule-shortcut-help", text: action.description });
      const capture = row.createEl("button", {
        cls: "aos-schedule-shortcut-capture",
        attr: { type: "button", "aria-label": `设置${action.label}快捷键` },
      });
      captureButtons.set(action.key, capture);
      setCaptureText(action.key);
      capture.addEventListener("click", () => {
        if (capturing && capturing !== action.key) setCaptureText(capturing);
        capturing = action.key;
        capture.empty();
        capture.createSpan({ cls: "is-capturing", text: "按下组合键…" });
        capture.focus();
      });
      capture.addEventListener("keydown", event => {
        if (capturing !== action.key) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") {
          stopCapturing();
          return;
        }
        const next = serializeShortcutEvent(event);
        if (!next) return;
        draft[action.key] = next;
        setCaptureText(action.key);
        capturing = null;
      });
    }

    const footer = contentEl.createDiv({ cls: "aos-schedule-shortcut-actions" });
    const reset = footer.createEl("button", { type: "button", text: "恢复默认" });
    reset.addEventListener("click", () => {
      stopCapturing();
      draft = structuredClone(DEFAULT_SCHEDULE_SHORTCUTS);
      for (const action of SCHEDULE_SHORTCUT_LABELS) setCaptureText(action.key);
    });
    const cancel = footer.createEl("button", { type: "button", text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const save = footer.createEl("button", { type: "button", cls: "mod-cta", text: "保存快捷键" });
    save.addEventListener("click", () => {
      stopCapturing();
      const duplicates = new Map<string, string>();
      for (const action of SCHEDULE_SHORTCUT_LABELS) {
        const previous = duplicates.get(draft[action.key]);
        if (previous) {
          new Notice(`快捷键冲突：${previous} 与 ${action.label} 都是 ${formatShortcut(draft[action.key])}`);
          return;
        }
        duplicates.set(draft[action.key], action.label);
      }
      this.plugin.settings.scheduleShortcuts = { ...draft };
      void this.plugin.saveSettings().then(() => {
        new Notice("日程快捷键已保存");
        this.onSaved();
        this.close();
      });
    });
  }
}

export interface ErrorCardRecallModalOptions {
  startIndex?: number;
  onOpenNote?: (path: string) => void;
  onChanged?: () => void | Promise<void>;
}

/**
 * Blind-recall (Active Recall) modal for due error cards: shows question stem first,
 * keeps derivation/takeaway hidden until revealed, then grades via spaced repetition.
 */
export class ErrorCardRecallModal extends Modal {
  private queue: ErrorCardSummary[];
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
    cards: ErrorCardSummary[],
    private studyService: StudyProgressService,
    private todayDateStr: string,
    private options: ErrorCardRecallModalOptions = {},
  ) {
    super(app);
    this.queue = [...cards];
    this.initialTotal = Math.max(cards.length, 1);
    const requested = options.startIndex ?? 0;
    this.currentIndex = this.queue.length
      ? Math.max(0, Math.min(this.queue.length - 1, requested))
      : 0;
  }

  onOpen(): void {
    this.contentEl.addClass("aos-error-recall-modal");
    this.modalEl.addClass("aos-error-recall-dialog");
    this.keydownHandler = (event: KeyboardEvent) => {
      if (this.busy || !this.queue.length) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (!this.answerRevealed && (event.code === "Space" || event.key === "Enter")) {
        event.preventDefault();
        this.answerRevealed = true;
        this.cardMotion = "flip";
        void this.renderCurrentCard();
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
    void this.renderCurrentCard();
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

  private async submitGrade(decision: ErrorReviewDecision): Promise<void> {
    if (this.busy || !this.queue.length) return;
    const card = this.queue[this.currentIndex];
    if (!card) return;
    this.busy = true;
    try {
      const cardStageEl = this.contentEl.querySelector<HTMLElement>(".aos-recall-flashcard");
      if (cardStageEl) {
        cardStageEl.classList.add(decision === "again" ? "is-exiting-left" : "is-exiting-right");
      }
      const [, ] = await Promise.all([
        this.studyService.applyErrorCardReviewDecision(card.path, this.todayDateStr, decision),
        new Promise(resolve => window.setTimeout(resolve, 150)),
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
      await this.renderCurrentCard();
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

  private async renderCurrentCard(): Promise<void> {
    const seq = ++this.renderSeq;
    const motion = this.cardMotion;
    this.cardMotion = "enter";
    this.unloadRenderComponent();
    const { contentEl } = this;
    contentEl.empty();

    const pct = Math.min(100, Math.round((this.completedCount / this.initialTotal) * 100));
    const progressStrip = contentEl.createDiv({ cls: "aos-recall-progress-strip" });
    const progressTrack = progressStrip.createDiv({ cls: "aos-recall-progress-track" });
    const progressFill = progressTrack.createDiv({ cls: "aos-recall-progress-fill" });
    progressFill.style.width = `${this.queue.length ? Math.max(6, pct) : 100}%`;

    if (!this.queue.length) {
      const emptyBox = contentEl.createDiv({ cls: "aos-recall-complete is-entering" });
      const iconWrap = emptyBox.createDiv({ cls: "aos-recall-complete-icon" });
      setIcon(iconWrap, this.completedCount > 0 ? "sparkles" : "check-circle-2");
      emptyBox.createEl("h2", {
        text: this.completedCount > 0 ? "本轮盲刷全部清零！" : "当前没有到期错题",
      });
      emptyBox.createDiv({
        cls: "aos-recall-complete-desc",
        text: this.completedCount > 0
          ? `刚刚消灭了 ${this.completedCount} 道错题并同步推后复习间隔，手感正热，继续按节奏推进吧。`
          : "今日到期错题队列已清空，可以专心推进主线学习或刷题。",
      });
      const closeBtn = emptyBox.createEl("button", {
        type: "button",
        cls: "aos-recall-primary-cta",
        text: "返回日程工作台",
      });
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
      text: `${this.currentIndex + 1} / ${this.queue.length}${this.completedCount > 0 ? ` · 已刷 ${this.completedCount}` : ""}`,
    });

    const navActions = header.createDiv({ cls: "aos-recall-nav-actions" });
    if (this.queue.length > 1) {
      const prevBtn = navActions.createEl("button", { type: "button", cls: "aos-recall-ghost-btn", attr: { title: "上一题" } });
      setIcon(prevBtn.createSpan({ cls: "aos-recall-btn-ico" }), "chevron-left");
      prevBtn.addEventListener("click", () => {
        this.currentIndex = (this.currentIndex - 1 + this.queue.length) % this.queue.length;
        this.answerRevealed = false;
        this.hintRevealed = false;
        this.cardMotion = "slide-prev";
        void this.renderCurrentCard();
      });

      const nextBtn = navActions.createEl("button", { type: "button", cls: "aos-recall-ghost-btn", attr: { title: "跳过下一题" } });
      setIcon(nextBtn.createSpan({ cls: "aos-recall-btn-ico" }), "chevron-right");
      nextBtn.addEventListener("click", () => {
        this.currentIndex = (this.currentIndex + 1) % this.queue.length;
        this.answerRevealed = false;
        this.hintRevealed = false;
        this.cardMotion = "slide-next";
        void this.renderCurrentCard();
      });
    }
    if (this.options.onOpenNote) {
      const openBtn = navActions.createEl("button", { type: "button", cls: "aos-recall-ghost-btn", attr: { title: "打开错题原笔记" } });
      setIcon(openBtn.createSpan({ cls: "aos-recall-btn-ico" }), "file-text");
      openBtn.createSpan({ text: "原文" });
      openBtn.addEventListener("click", () => {
        this.close();
        this.options.onOpenNote?.(card.path);
      });
    }

    const file = this.app.vault.getAbstractFileByPath(card.path);
    if (!(file instanceof TFile)) {
      contentEl.createDiv({ cls: "aos-empty-state", text: `未找到错题文件：${card.path}` });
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
      cls: `aos-recall-flashcard ${this.answerRevealed ? "is-back" : "is-front"} ${motionClass}`,
    });

    if (!this.answerRevealed) {
      const frontEyebrow = cardShell.createDiv({ cls: "aos-recall-card-eyebrow" });
      frontEyebrow.createSpan({ text: "正面回忆 · 先独立推演思路与边界，再翻面核对" });

      const promptMarkdown = sections.maskedPromptMarkdown || sections.promptMarkdown || "（该卡暂无正文题干，请打开原文补充）";
      const promptRenderEl = cardShell.createDiv({ cls: "aos-recall-markdown is-front-prompt markdown-rendered" });
      await this.renderMarkdownBlock(promptRenderEl, promptMarkdown, card.path);
      if (seq !== this.renderSeq) return;

      if (sections.hasMistakeHints) {
        const hintBar = cardShell.createDiv({ cls: "aos-recall-hint-bar" });
        const hintToggle = hintBar.createEl("button", {
          type: "button",
          cls: "aos-recall-hint-toggle",
          text: this.hintRevealed ? "收起当时踩坑提示" : "需要提示？偷看当时错因",
        });
        hintToggle.addEventListener("click", () => {
          this.hintRevealed = !this.hintRevealed;
          void this.renderCurrentCard();
        });
        if (this.hintRevealed) {
          const hintRenderEl = cardShell.createDiv({ cls: "aos-recall-hint-box markdown-rendered" });
          await this.renderMarkdownBlock(hintRenderEl, sections.mistakeHintsMarkdown, card.path);
          if (seq !== this.renderSeq) return;
        }
      }

      const flipGate = contentEl.createDiv({ cls: "aos-recall-flip-footer" });
      const revealBtn = flipGate.createEl("button", {
        type: "button",
        cls: "aos-recall-primary-cta",
      });
      setIcon(revealBtn.createSpan({ cls: "aos-recall-cta-ico" }), "rotate-cw");
      revealBtn.createSpan({ text: "翻面看解析" });
      revealBtn.createSpan({ cls: "aos-recall-key-badge", text: "Space" });
      revealBtn.addEventListener("click", () => {
        this.answerRevealed = true;
        this.cardMotion = "flip";
        void this.renderCurrentCard();
      });
      return;
    }

    // Back face: revealed title + mistake contrast + core derivation + interactive takeaway + concepts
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
      checklistBox.createDiv({ cls: "aos-recall-compare-label", text: "一题通法 · 避坑检查单（可勾选同步到原文）" });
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
        const btn = conceptWrap.createEl("button", {
          type: "button",
          cls: `aos-schedule-concept-chip ${target.path ? "is-resolved" : "is-unresolved"}`,
          text: target.path ? target.title : `${target.title}（待补全）`,
        });
        btn.addEventListener("click", () => {
          if (target.path && this.options.onOpenNote) {
            this.close();
            this.options.onOpenNote(target.path);
          } else {
            new Notice(`「${target.title}」当前为待新建原子笔记，可点右上「原文」从红链创建`);
          }
        });
      }
    }

    // Back-face tactile 3-grade capsules
    const footer = contentEl.createDiv({ cls: "aos-recall-footer" });
    const normalPreview = computeNextErrorReviewState({ review_count: card.reviewCount }, this.todayDateStr);
    const normalSub = normalPreview.interval_days ? `+${normalPreview.interval_days} 天再刷` : "推进为已掌握";

    const createGradeBtn = (
      decision: ErrorReviewDecision,
      cls: string,
      title: string,
      sub: string,
      shortcutKey: string,
    ): HTMLButtonElement => {
      const btn = footer.createEl("button", {
        type: "button",
        cls: `aos-recall-grade-btn ${cls}`,
        attr: { title: `${title}（快捷键 ${shortcutKey}）` },
      });
      const mainRow = btn.createDiv({ cls: "aos-recall-grade-main" });
      mainRow.createSpan({ text: title });
      mainRow.createSpan({ cls: "aos-recall-grade-key", text: shortcutKey });
      btn.createDiv({ cls: "aos-recall-grade-sub", text: sub });
      btn.addEventListener("click", () => {
        void this.submitGrade(decision);
      });
      return btn;
    };

    createGradeBtn("again", "is-again", "再卡一次", "重置 · 明天见", "1");
    createGradeBtn("normal", "is-normal", "有点印象", normalSub, "2");
    createGradeBtn("mastered", "is-mastered", "彻底秒杀", "已掌握出队", "3");
  }
}
