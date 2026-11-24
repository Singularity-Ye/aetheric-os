import { App, Component, MarkdownRenderer, Modal, Notice, TFile, setIcon } from "obsidian";
import type ScriptoriumPlugin from "../../main";
import type { CreatePlanItemInput, PlanItemKind } from "../PlanLedgerService";
import { DEFAULT_SCHEDULE_SHORTCUTS, ScheduleShortcutSettings } from "../../settings";
import { formatShortcut, serializeShortcutEvent } from "../WorkspaceKeymap";
import { resolveRenderedVaultImages } from "../DocMediaResolver";
import {
  computeNextErrorReviewState,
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
  private currentIndex: number;
  private answerRevealed = false;
  private hintRevealed = false;
  private completedCount = 0;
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
      await this.studyService.applyErrorCardReviewDecision(card.path, this.todayDateStr, decision);
      this.completedCount += 1;
      this.queue.splice(this.currentIndex, 1);
      if (this.currentIndex >= this.queue.length) {
        this.currentIndex = Math.max(0, this.queue.length - 1);
      }
      this.answerRevealed = false;
      this.hintRevealed = false;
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
    this.unloadRenderComponent();
    const { contentEl } = this;
    contentEl.empty();

    if (!this.queue.length) {
      const emptyBox = contentEl.createDiv({ cls: "aos-recall-complete" });
      const iconWrap = emptyBox.createDiv({ cls: "aos-recall-complete-icon" });
      setIcon(iconWrap, "check-circle-2");
      emptyBox.createEl("h2", {
        text: this.completedCount > 0 ? "本轮盲刷已完成" : "当前没有到期错题",
      });
      emptyBox.createDiv({
        cls: "aos-recall-complete-desc",
        text: this.completedCount > 0
          ? `刚刚完成 ${this.completedCount} 道错题回忆与间隔推进，保持节奏！`
          : "今日到期错题队列已清空，可以专心推进主线学习或刷题。",
      });
      const closeBtn = emptyBox.createEl("button", {
        type: "button",
        cls: "mod-cta",
        text: "返回日程工作台",
      });
      closeBtn.addEventListener("click", () => this.close());
      return;
    }

    const card = this.queue[this.currentIndex];
    const header = contentEl.createDiv({ cls: "aos-recall-header" });
    const titleWrap = header.createDiv({ cls: "aos-recall-title-wrap" });
    const topBadges = titleWrap.createDiv({ cls: "aos-recall-badges" });
    topBadges.createSpan({
      cls: "aos-recall-progress-pill",
      text: `盲刷 ${this.currentIndex + 1} / ${this.queue.length}`,
    });
    if (this.completedCount > 0) {
      topBadges.createSpan({ cls: "aos-recall-done-pill", text: `本轮已完成 ${this.completedCount}` });
    }
    topBadges.createSpan({ cls: "aos-recall-meta-pill", text: card.subject });
    if (card.chapter) topBadges.createSpan({ cls: "aos-recall-meta-pill", text: card.chapter });
    topBadges.createSpan({
      cls: `aos-recall-meta-pill ${card.overdueDays > 0 ? "is-overdue" : ""}`.trim(),
      text: card.overdueDays > 0 ? `逾期 ${card.overdueDays} 天` : card.masteryStatus,
    });
    titleWrap.createEl("h2", { cls: "aos-recall-card-title", text: card.title });

    const navActions = header.createDiv({ cls: "aos-recall-nav-actions" });
    if (this.queue.length > 1) {
      const prevBtn = navActions.createEl("button", { type: "button", cls: "aos-recall-ghost-btn", attr: { title: "上一题" } });
      setIcon(prevBtn.createSpan({ cls: "aos-recall-btn-ico" }), "chevron-left");
      prevBtn.addEventListener("click", () => {
        this.currentIndex = (this.currentIndex - 1 + this.queue.length) % this.queue.length;
        this.answerRevealed = false;
        this.hintRevealed = false;
        void this.renderCurrentCard();
      });

      const nextBtn = navActions.createEl("button", { type: "button", cls: "aos-recall-ghost-btn", attr: { title: "跳过下一题" } });
      setIcon(nextBtn.createSpan({ cls: "aos-recall-btn-ico" }), "chevron-right");
      nextBtn.addEventListener("click", () => {
        this.currentIndex = (this.currentIndex + 1) % this.queue.length;
        this.answerRevealed = false;
        this.hintRevealed = false;
        void this.renderCurrentCard();
      });
    }
    if (this.options.onOpenNote) {
      const openBtn = navActions.createEl("button", { type: "button", cls: "aos-recall-ghost-btn", text: "打开原文" });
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

    const body = contentEl.createDiv({ cls: "aos-recall-body" });

    // Stage 1: Question prompt (blind recall front)
    const promptSection = body.createDiv({ cls: "aos-recall-section is-prompt" });
    const promptHeader = promptSection.createDiv({ cls: "aos-recall-section-head" });
    promptHeader.createSpan({ cls: "aos-recall-section-label", text: "题面回忆 · Blind Prompt" });
    if (card.source) {
      promptHeader.createSpan({ cls: "aos-recall-source-tag", text: card.source });
    }
    const promptMarkdown = sections.maskedPromptMarkdown || sections.promptMarkdown || "（该卡暂无正文题干，请打开原文补充）";
    const promptRenderEl = promptSection.createDiv({ cls: "aos-recall-markdown markdown-rendered" });
    await this.renderMarkdownBlock(promptRenderEl, promptMarkdown, card.path);
    if (seq !== this.renderSeq) return;

    if (sections.hasMistakeHints) {
      const hintBar = promptSection.createDiv({ cls: "aos-recall-hint-bar" });
      const hintToggle = hintBar.createEl("button", {
        type: "button",
        cls: "aos-recall-hint-toggle",
        text: this.hintRevealed ? "收起当时错因提示" : "偷看当时错因 / 卡点提示",
      });
      hintToggle.addEventListener("click", () => {
        this.hintRevealed = !this.hintRevealed;
        void this.renderCurrentCard();
      });
      if (this.hintRevealed || this.answerRevealed) {
        const hintRenderEl = promptSection.createDiv({ cls: "aos-recall-hint-box markdown-rendered" });
        await this.renderMarkdownBlock(hintRenderEl, sections.mistakeHintsMarkdown, card.path);
        if (seq !== this.renderSeq) return;
      }
    }

    // Stage 2: Answer gate or revealed derivation
    if (!this.answerRevealed) {
      const gate = body.createDiv({ cls: "aos-recall-reveal-gate" });
      gate.createDiv({
        cls: "aos-recall-gate-tip",
        text: "先独立梳理公式、边界条件与第一步判断，确认思路后再翻开解析。",
      });
      const revealBtn = gate.createEl("button", {
        type: "button",
        cls: "mod-cta aos-recall-reveal-btn",
        text: "显示核心解析与避坑清单（空格 / Enter）",
      });
      revealBtn.addEventListener("click", () => {
        this.answerRevealed = true;
        void this.renderCurrentCard();
      });
    } else {
      const answerSection = body.createDiv({ cls: "aos-recall-section is-answer" });
      const answerHead = answerSection.createDiv({ cls: "aos-recall-section-head" });
      answerHead.createSpan({ cls: "aos-recall-section-label", text: "解析与避坑核对" });
      if (card.errorType) {
        answerHead.createSpan({ cls: "aos-recall-error-type-tag", text: `错因：${card.errorType}` });
      }
      if (sections.hasExplicitAnswerSection) {
        const answerRenderEl = answerSection.createDiv({ cls: "aos-recall-markdown markdown-rendered" });
        await this.renderMarkdownBlock(answerRenderEl, sections.answerMarkdown, card.path);
        if (seq !== this.renderSeq) return;
      } else {
        answerSection.createDiv({
          cls: "aos-recall-no-split-note",
          text: "该错题未使用「## 二、…」分节，上方已完整显示正文；可直接按实际掌握程度评级。",
        });
      }

      const conceptTargets = this.studyService.getAtomicConceptTargetsForCard(card.path);
      if (conceptTargets.length > 0) {
        const conceptWrap = answerSection.createDiv({ cls: "aos-recall-concept-links" });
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
              new Notice(`「${target.title}」当前为待新建原子笔记，可点「打开原文」从红链创建`);
            }
          });
        }
      }
    }

    // Stage 3: Grading actions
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

    createGradeBtn("again", "is-again", "再卡一次", "重置进度 · 明天再来", "1");
    createGradeBtn("normal", "is-normal", "有点印象 / 过关", normalSub, "2");
    createGradeBtn("mastered", "is-mastered", "彻底秒杀", "直接标为已掌握", "3");
  }
}
