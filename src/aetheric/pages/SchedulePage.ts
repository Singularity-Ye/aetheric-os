import { Notice, Menu, setIcon, normalizePath } from "obsidian";
import type { CreatePlanItemInput, PlanItem, PlanItemKind, PlanTodaySnapshot, UpdatePlanItemPatch } from "../PlanLedgerService";
import type { KnowledgeNodeViewModel } from "../types";
import { DEFAULT_SCHEDULE_SHORTCUTS } from "../../settings";
import { formatShortcut, shortcutMatches } from "../WorkspaceKeymap";
import { attachMiddleClickOpen } from "../ui/AosUI";
import type { StudyProgressService } from "../services/StudyProgressService";
import {
  addDaysToIsoDate,
  isErrorCardFrontmatter,
  toErrorCardSummary,
  type ErrorCardSummary,
} from "../StudyProgressPolicy";
import { computeAdaptiveScheduleLayout, computeOverlapColumnLayout } from "../ScheduleLayoutPolicy";
import { ErrorReviewModal } from "./ErrorReviewModal";
import {
  SCHEDULE_DAY_START,
  SCHEDULE_DAY_END,
  SCHEDULE_STEP,
  clampNumber,
  snapMinutes,
  scheduleMinutes,
  minutesToScheduleTime,
  formatLocalDate,
  getWeekDates,
  ScheduleCreateModal,
  ScheduleShortcutModal,
} from "./ScheduleModals";

export interface SchedulePageContext {
  plugin: any;
  app: any;
  mainPane: HTMLElement;
  openFileByPath: (path: string, options?: { newTab?: boolean }) => void;
  openNode: (file: any, options?: { newTab?: boolean }) => Promise<void>;
  getInspirationFiles: (includeArchived?: boolean) => any[];
  inspirationAttachInFlight: Set<string>;
  inspirationDate: (file: any) => string;
  inspirationValue: (file: any) => string;
  frontmatterText: (file: any, key: string) => string;
  planExecutionMeta?: (item: PlanItem) => string;
  planExecutionStatusLabel?: (item: PlanItem) => string;
  planExecutorLabel?: (item: PlanItem) => string;
  agentPlanAction?: (item: PlanItem) => { label: string; title: string; icon: string } | null;
  runAgentPlanAction?: (item: PlanItem) => Promise<void>;
  toNode: (path: string) => any;
  studyProgressService?: StudyProgressService;
}

/**
 * SchedulePage: Decoupled Schedule, Weekly Kanban, Time Grid and Plan Ledger Workbench.
 */
export class SchedulePage {
  public selectedScheduleItemId: string | null = null;
  public scheduleDetailOpen = false;
  public scheduleRenderToken = 0;
  private timelineViewMode: "week" | "day" = "week";
  private focusedDate: string | null = null;
  private schedulePreviewOverrides = new Map<string, { date: string; start: string; end: string }>();
  private scheduleKeyboardUpdates = new Set<string>();
  private activeGestureCleanup: (() => void) | null = null;

  constructor(private context: SchedulePageContext) {}

  async mount(parent: HTMLElement): Promise<void> {
    await this.renderSchedule();
  }

  isActualSchedule(item: PlanItem): boolean {
    return Boolean(item.schedule && !item.schedule.preview);
  }

  public static clearInteractionOverlays(): void {
    // Drag/resize previews live on document.body so they can escape the
    // timeline's stacking context. If Obsidian switches views during a
    // pointer gesture, the old clone can otherwise survive as a ghost card.
    document.querySelectorAll<HTMLElement>(".aos-schedule-time-card.is-overlay").forEach((element: HTMLElement) => element.remove());
  }

  public clearScheduleInteractionOverlays(): void {
    this.activeGestureCleanup?.();
    this.activeGestureCleanup = null;
    SchedulePage.clearInteractionOverlays();
  }

  public handleKeydown(event: KeyboardEvent): boolean {
    if (this.context.plugin.store.getSnapshot().activeModule !== "schedule") return false;
    if (event.altKey || event.ctrlKey || event.metaKey) return false;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const onCard = Boolean(target?.closest(".aos-schedule-time-card"));

    if (event.key === "Escape" && this.scheduleDetailOpen) {
      this.scheduleDetailOpen = false;
      void this.renderSchedule();
      return true;
    }
    if (event.key === "[" || event.key === "]" || (!onCard && (event.key === "ArrowLeft" || event.key === "ArrowRight"))) {
      const stepDays = this.timelineViewMode === "day" ? 1 : 7;
      const delta = event.key === "[" || event.key === "ArrowLeft" ? -stepDays : stepDays;
      const anchor = this.focusedDate ?? formatLocalDate(new Date());
      this.focusedDate = addDaysToIsoDate(anchor, delta);
      void this.renderSchedule();
      return true;
    }
    return false;
  }

  private focusSelectedScheduleCard(itemId: string): void {
    window.requestAnimationFrame(() => {
      const nextCard = Array.from(this.context.mainPane.querySelectorAll<HTMLElement>(".aos-schedule-time-card"))
        .find(candidate => candidate.dataset.scheduleItemId === itemId);
      nextCard?.focus({ preventScroll: true });
    });
  }

  planExecutorLabel(item: PlanItem): string {
    if (this.context.planExecutorLabel) return this.context.planExecutorLabel(item);
    const labels: Record<string, string> = { user: "用户", hermes: "Hermes", codex: "Codex" };
    return labels[item.execution.executor] ?? item.execution.executor;
  }

  planExecutionStatusLabel(item: PlanItem): string {
    if (this.context.planExecutionStatusLabel) return this.context.planExecutionStatusLabel(item);
    const labels: Record<string, string> = {
      idle: item.execution.mode === "agent" ? "待入队" : "手动执行",
      queued: "排队中",
      running: "执行中",
      review: "待验收",
      done: "已完成",
      failed: "执行失败",
    };
    return labels[item.execution.status] ?? item.execution.status;
  }

  planExecutionMeta(item: PlanItem): string {
    if (this.context.planExecutionMeta) return this.context.planExecutionMeta(item);
    return item.execution.mode === "agent"
      ? `${this.planExecutorLabel(item)} · ${this.planExecutionStatusLabel(item)}`
      : this.planExecutionStatusLabel(item);
  }

  agentPlanAction(item: PlanItem): { label: string; title: string; icon: string } | null {
    if (this.context.agentPlanAction) return this.context.agentPlanAction(item);
    if (item.execution.mode !== "agent") return null;
    if (item.execution.status === "idle") return { label: "进入队列", title: "将 Agent 任务加入执行队列", icon: "list-plus" };
    if (item.execution.status === "failed") return { label: "重新排队", title: "清除失败态并重新加入执行队列", icon: "refresh-cw" };
    if (item.execution.status === "review") return { label: "验收通过", title: "确认已有产物并通过状态机完成任务", icon: "badge-check" };
    return null;
  }

  async runAgentPlanAction(item: PlanItem): Promise<void> {
    if (this.context.runAgentPlanAction) {
      await this.context.runAgentPlanAction(item);
      return;
    }
    try {
      if (item.execution.mode !== "agent") throw new Error("这不是 Agent 执行任务");
      if (item.execution.status === "idle" || item.execution.status === "failed") {
        await this.context.plugin.planLedger.queueExecution(item.item_id, item.execution.executor);
        new Notice(item.execution.status === "failed" ? "Agent 任务已重新排队" : "Agent 任务已进入执行队列");
      } else if (item.execution.status === "review") {
        await this.context.plugin.planLedger.completeExecution(item.item_id, {}, item.execution.run_id);
        new Notice("Agent 产物已验收，任务已完成");
      } else {
        throw new Error(`任务当前为「${this.planExecutionStatusLabel(item)}」，没有可执行的人工状态动作`);
      }
      this.selectedScheduleItemId = item.item_id;
      await this.renderSchedule();
    } catch (error) {
      new Notice(`Agent 任务更新失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private scheduleValue(date: string, start: string, end: string, widthRatio?: number): NonNullable<PlanItem["schedule"]> {
    const normalizedWidth = typeof widthRatio === "number" && Number.isFinite(widthRatio)
      ? Math.min(1, Math.max(0.25, Math.round(widthRatio * 100) / 100))
      : undefined;
    return {
      date,
      start,
      end,
      timezone: "Asia/Shanghai",
      fixed: false,
      preview: false,
      ...(normalizedWidth !== undefined ? { width_ratio: normalizedWidth } : {}),
    };
  }

  private quickScheduleSlot(): { start: string; end: string } {
    const now = new Date();
    const rounded = Math.ceil((now.getHours() * 60 + now.getMinutes()) / 15) * 15;
    const start = clampNumber(Math.max(9 * 60, rounded), 9 * 60, 22 * 60);
    const end = Math.min(start + 60, 23 * 60);
    return { start: minutesToScheduleTime(start), end: minutesToScheduleTime(end) };
  }

  private async updateScheduleItem(item: PlanItem, patch: UpdatePlanItemPatch, successText: string): Promise<void> {
    try {
      await this.context.plugin.planLedger.updatePlanItem(item, patch);
      this.schedulePreviewOverrides.delete(item.item_id);
      this.selectedScheduleItemId = item.item_id;
      new Notice(successText);
      await this.renderSchedule();
    } catch (error: any) {
      new Notice(`更新计划失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private openScheduleEditModal(item: PlanItem): void {
    const schedule = item.schedule && !item.schedule.preview ? item.schedule : undefined;
    new ScheduleCreateModal(this.context.app, {
      title: item.title,
      kind: item.kind,
      date: schedule?.date ?? item.plan_date,
      scheduled: Boolean(schedule),
      start: schedule?.start ?? "09:00",
      end: schedule?.end ?? "10:00",
      sourceNotePath: item.source_note?.path,
    }, async input => {
      await this.updateScheduleItem(item, {
        title: input.title,
        kind: input.kind,
        plan_date: input.date,
        schedule: input.scheduled ? this.scheduleValue(input.date, input.start, input.end, item.schedule?.width_ratio) : null,
      }, input.scheduled ? "计划卡片已更新并排期" : "计划卡片已更新，暂存候选池");
    }, { heading: "编辑计划卡片", submit: "保存修改" }).open();
  }

  private async scheduleCandidate(item: PlanItem, date: string): Promise<void> {
    const slot = this.quickScheduleSlot();
    await this.scheduleCandidateAt(item, date, scheduleMinutes(slot.start), 60);
  }

  private async scheduleCandidateAt(item: PlanItem, date: string, startMinutes: number, duration = 60): Promise<void> {
    const safeDuration = Math.max(SCHEDULE_STEP, Math.min(duration, SCHEDULE_DAY_END - SCHEDULE_DAY_START));
    const start = clampNumber(snapMinutes(startMinutes, SCHEDULE_STEP), SCHEDULE_DAY_START, SCHEDULE_DAY_END - safeDuration);
    const end = clampNumber(start + safeDuration, start + SCHEDULE_STEP, SCHEDULE_DAY_END);
    const startText = minutesToScheduleTime(start);
    const endText = minutesToScheduleTime(end);
    await this.updateScheduleItem(item, {
      plan_date: date,
      schedule: this.scheduleValue(date, startText, endText),
    }, `已排到 ${date} ${startText}-${endText}`);
  }

  private async togglePlanDone(item: PlanItem): Promise<void> {
    if (item.execution.mode === "agent") {
      new Notice("Agent 任务必须按「排队 → 执行 → 验收」状态机推进，不能用普通完成按钮越级结案");
      return;
    }
    await this.updateScheduleItem(item, {
      status: item.status === "done" ? "proposed" : "done",
    }, item.status === "done" ? "已恢复计划卡片；来源灵感仍保持挂接" : "已标记完成；来源灵感已收口");
  }

  private async removePlanItem(item: PlanItem): Promise<void> {
    if (item.execution.mode === "agent" && ["queued", "running", "review"].includes(item.execution.status)) {
      new Notice("Agent 任务仍在排队、执行或验收中；当前没有可靠取消接口，未移除任务");
      return;
    }
    try {
      await this.context.plugin.planLedger.deletePlanItem(item);
      this.schedulePreviewOverrides.delete(item.item_id);
      if (this.selectedScheduleItemId === item.item_id) this.selectedScheduleItemId = null;
      this.scheduleDetailOpen = false;
      new Notice(item.source_note ? "计划已移入回收区；来源灵感已回到未挂接候选" : "卡片已移入计划回收区");
      await this.renderSchedule();
    } catch (error: any) {
      new Notice(`移除卡片失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private createScheduleButton(
    parent: HTMLElement,
    label: string,
    icon: string,
    cls: string,
    title = label,
  ): HTMLButtonElement {
    const button = parent.createEl("button", { cls, attr: { type: "button", title, "aria-label": title } });
    const iconSlot = button.createSpan({ cls: "aos-schedule-button-icon" });
    setIcon(iconSlot, icon);
    button.createSpan({ cls: "aos-schedule-button-label", text: label });
    return button;
  }

  private openScheduleCardMenu(item: PlanItem, event: MouseEvent): void {
    const menu = new Menu();
    menu.addItem(entry => entry.setTitle("编辑卡片").setIcon("pencil").onClick(() => this.openScheduleEditModal(item)));
    if (item.execution.mode === "manual") {
      menu.addItem(entry => entry
        .setTitle(item.status === "done" ? "恢复任务" : "完成任务")
        .setIcon(item.status === "done" ? "rotate-ccw" : "check")
        .onClick(() => void this.togglePlanDone(item)));
    } else {
      const action = this.agentPlanAction(item);
      if (action) {
        menu.addItem(entry => entry
          .setTitle(action.title)
          .setIcon(action.icon)
          .onClick(() => void this.runAgentPlanAction(item)));
      }
    }
    if (this.isActualSchedule(item)) {
      const sched = item.schedule!;
      for (const preset of [
        { label: "宽度：全宽 (1/1)", ratio: 1 },
        { label: "宽度：主栏 (2/3)", ratio: 0.67 },
        { label: "宽度：半栏 (1/2)", ratio: 0.5 },
        { label: "宽度：窄轨 (1/3)", ratio: 0.34 },
      ]) {
        menu.addItem(entry => entry
          .setTitle(preset.label)
          .setIcon("columns-2")
          .onClick(() => void this.updateCardWidthRatio(item, sched, preset.ratio)));
      }
      menu.addSeparator();
      menu.addItem(entry => entry
        .setTitle("退回待安排")
        .setIcon("inbox")
        .onClick(() => void this.updateScheduleItem(item, { schedule: null }, item.source_note ? "已退回待安排；来源灵感仍保持挂接" : "已退回待安排")));
    } else if (item.status !== "done") {
      menu.addItem(entry => entry
        .setTitle("排到今天")
        .setIcon("calendar-plus")
        .onClick(() => void this.scheduleCandidate(item, formatLocalDate(new Date()))));
    }
    if (item.source_note) {
      menu.addItem(entry => entry
        .setTitle("打开来源灵感")
        .setIcon("lightbulb")
        .onClick(() => {
          const node = this.context.toNode(item.source_note?.path ?? "");
          if (node) void this.context.openNode(node);
          else new Notice(`灵感笔记不存在：${item.source_note?.path ?? ""}`);
        }));
    }
    menu.addSeparator();
    menu.addItem(entry => entry
      .setTitle("移入计划回收区")
      .setIcon("trash-2")
      .onClick(() => void this.removePlanItem(item)));
    menu.showAtMouseEvent(event);
  }

  private async updateCardWidthRatio(
    item: PlanItem,
    schedule: { date: string; start: string; end: string },
    widthRatio: number,
  ): Promise<void> {
    const normalized = widthRatio >= 0.98 ? undefined : clampNumber(Math.round(widthRatio * 100) / 100, 0.25, 1);
    await this.updateScheduleItem(
      item,
      {
        plan_date: schedule.date,
        schedule: this.scheduleValue(schedule.date, schedule.start, schedule.end, normalized),
      },
      normalized ? `卡片宽度已调为 ${Math.round(normalized * 100)}%` : "卡片已恢复全宽",
    );
  }

  private sourceStudyStageLabel(item: PlanItem): string | null {
    const sourcePath = item.source_note?.path;
    if (!sourcePath || !this.context.studyProgressService) return null;
    const node = this.context.toNode(sourcePath);
    if (!node) return null;
    return this.context.studyProgressService.getStudyStageBadge(node);
  }

  private async attachInspirationToCandidate(file: KnowledgeNodeViewModel, date: string): Promise<void> {
    if (this.context.inspirationAttachInFlight.has(file.path)) return;
    this.context.inspirationAttachInFlight.add(file.path);
    try {
      const existing = await this.context.plugin.planLedger.findPlanItemBySource(file.path);
      if (existing) {
        this.selectedScheduleItemId = existing.item_id;
        this.scheduleDetailOpen = true;
        new Notice(existing.status === "done" ? "这条灵感已对应一张已完成计划，已打开详情" : "这条灵感已经挂接到候选任务，已打开详情");
        await this.renderSchedule();
        return;
      }
      const item = await this.context.plugin.planLedger.createPlanItem({
        title: file.title,
        kind: "micro_task",
        date,
        scheduled: false,
        start: "09:00",
        end: "10:00",
        sourceNotePath: file.path,
      });
      this.selectedScheduleItemId = item.item_id;
      this.scheduleDetailOpen = true;
      await this.renderSchedule();
      new Notice("已加入候选任务；来源灵感自动从未挂接列表移出");
    } catch (error: any) {
      new Notice("加入候选任务失败：" + (error instanceof Error ? error.message : String(error)));
    } finally {
      this.context.inspirationAttachInFlight.delete(file.path);
    }
  }

  private async renderSchedule(): Promise<void> {
    if (this.context.plugin.store.getSnapshot().activeModule !== "schedule") return;
    this.clearScheduleInteractionOverlays();
    const renderToken = ++this.scheduleRenderToken;
    const isCurrentSchedule = (): boolean =>
      this.context.plugin.store.getSnapshot().activeModule === "schedule" && this.scheduleRenderToken === renderToken;

    const previousPage = this.context.mainPane.querySelector<HTMLDivElement>(".aos-schedule-page");
    const scrollState = {
      mainTop: this.context.mainPane.scrollTop,
      mainLeft: this.context.mainPane.scrollLeft,
      sidebarTop: previousPage?.querySelector<HTMLElement>(".aos-schedule-sidebar")?.scrollTop ?? 0,
      detailTop: previousPage?.querySelector<HTMLElement>(".aos-schedule-detail")?.scrollTop ?? 0,
    };
    const initialSnapshot = await this.context.plugin.planLedger.refreshTodaySnapshot();
    if (!isCurrentSchedule()) return;
    // 在脱离 DOM 的页面树里完成异步数据和事件绑定，最后一次性替换可见页面。
    // 这样保存/切换详情时不会先清空主面板再等待 weekly ledger，避免白屏闪烁。
    const page = document.createElement("div") as HTMLDivElement;
    page.className = "aos-page aos-schedule-page";
    const heading = page.createDiv({ cls: "aos-page-heading" });
    const titleBlock = heading.createDiv();
    titleBlock.createDiv({ cls: "aos-page-title", text: "日程 Schedule" });
    titleBlock.createDiv({ cls: "aos-page-subtitle", text: "灵感来源 → 候选任务 → 计划中 → 已完成；每一步只需一次操作" });
    const actions = heading.createDiv({ cls: "aos-schedule-actions" });
    const addCard = this.createScheduleButton(actions, "新增卡片", "plus", "aos-compact-button is-primary");
    const refresh = this.createScheduleButton(actions, "刷新日程", "refresh-cw", "aos-compact-button");
    const detailToggle = this.createScheduleButton(
      actions,
      this.scheduleDetailOpen ? "收起详情" : "详情",
      this.scheduleDetailOpen ? "panel-right-close" : "panel-right-open",
      "aos-compact-button",
    );

    const shell = page.createDiv({ cls: `aos-schedule-shell ${this.scheduleDetailOpen ? "has-detail" : ""}` });
    const inbox = shell.createDiv({ cls: "aos-schedule-sidebar aos-panel" });
    const canvas = shell.createDiv({ cls: "aos-schedule-canvas aos-panel" });
    const detail = shell.createDiv({ cls: `aos-schedule-detail aos-panel ${this.scheduleDetailOpen ? "is-open" : ""}` });

    const render = async (seed?: PlanTodaySnapshot): Promise<void> => {
      const snapshot = seed ?? await this.context.plugin.planLedger.refreshTodaySnapshot();
      if (!isCurrentSchedule()) return;
      shell.classList.toggle("has-detail", this.scheduleDetailOpen);
      detail.classList.toggle("is-open", this.scheduleDetailOpen);
      const toggleIcon = detailToggle.querySelector<HTMLElement>(".aos-schedule-button-icon");
      const toggleLabel = detailToggle.querySelector<HTMLElement>(".aos-schedule-button-label");
      if (toggleIcon) setIcon(toggleIcon, this.scheduleDetailOpen ? "panel-right-close" : "panel-right-open");
      if (toggleLabel) toggleLabel.textContent = this.scheduleDetailOpen ? "收起详情" : "详情";
      const activeFocusDate = this.focusedDate ?? snapshot.date;
      const weekDates = getWeekDates(activeFocusDate);
      const visibleDates = this.timelineViewMode === "day" ? [activeFocusDate] : weekDates;
      const weeklyLedgerItems = await this.context.plugin.planLedger.loadPlanItemsForDates(weekDates);
      if (!isCurrentSchedule()) return;
      const byId = new Map<string, PlanItem>();
      for (const item of [...snapshot.items, ...weeklyLedgerItems]) byId.set(item.item_id, item);
      const displayItems = [...byId.values()];
      const linkedSourcePaths = new Set(
        displayItems
          .map((item: any) => item.source_note?.path)
          .filter((value): value is string => Boolean(value)),
      );
      const pendingItems = displayItems
        .filter((item: any) => item.status !== "done" && !this.isActualSchedule(item))
        .sort((a: any, b: any) => Number(a.kind === "focus") - Number(b.kind === "focus") || b.updated_at.localeCompare(a.updated_at));
      const scheduledItems = displayItems.filter((item: any) => this.isActualSchedule(item));
      const activeScheduledItems = scheduledItems.filter((item: any) => item.status !== "done");
      const completedItems = displayItems.filter((item: any) => item.status === "done").sort((a: any, b: any) => b.updated_at.localeCompare(a.updated_at));

      inbox.empty();
      canvas.empty();
      detail.empty();

      const inboxHeader = inbox.createDiv({ cls: "aos-schedule-section-header" });
      const inboxTitle = inboxHeader.createDiv();
      inboxTitle.createDiv({ cls: "aos-panel-title", text: "候选任务 · 待安排" });
      inboxTitle.createDiv({ cls: "aos-panel-note", text: `${pendingItems.length} 张待安排 · 拖入时间轴才算进入计划中` });
      const addInboxCard = inboxHeader.createEl("button", {
        cls: "aos-icon-button aos-schedule-add-icon",
        attr: { type: "button", "aria-label": "新增计划卡片", title: "新增计划卡片" },
      });
      setIcon(addInboxCard, "plus");
      addInboxCard.addEventListener("click", () => this.openScheduleCreateModal({ date: snapshot.date, scheduled: false }));

      const renderPlanRow = (item: PlanItem, group: "pending" | "scheduled" | "completed"): void => {
        const row = inbox.createDiv({ cls: `aos-schedule-candidate ${item.status === "done" ? "is-done" : ""} ${item.execution.mode === "agent" ? `is-agent is-execution-${item.execution.status}` : ""} ${this.selectedScheduleItemId === item.item_id ? "is-selected" : ""}` });
        if (group === "pending") {
          row.setAttribute("draggable", "true");
          row.setAttribute("title", "拖到右侧时间轴的日期与时间格");
          row.addEventListener("dragstart", event => {
            event.dataTransfer?.setData("application/x-aos-plan-item", item.item_id);
            event.dataTransfer?.setData("text/plain", item.item_id);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
            row.classList.add("is-dragging");
          });
          row.addEventListener("dragend", () => row.classList.remove("is-dragging"));
        }
        const body = row.createDiv({ cls: "aos-schedule-candidate-body" });
        body.createDiv({ cls: "aos-schedule-candidate-title", text: item.title || "未命名事项" });
        const schedule = item.schedule && !item.schedule.preview ? `${item.schedule.date.slice(5)} ${item.schedule.start}-${item.schedule.end}` : "未排期";
        const stageBadge = this.sourceStudyStageLabel(item);
        body.createDiv({ cls: "aos-schedule-candidate-meta", text: `${schedule} · ${item.kind === "focus" ? "今日要事" : "小目标"} · ${this.planExecutionMeta(item)}${stageBadge ? ` · ${stageBadge}` : ""}` });
        const rowActions = row.createDiv({ cls: "aos-schedule-candidate-actions" });
        const select = (label: string, title: string, handler: () => void | Promise<void>, primary = false, icon = "circle-dot"): void => {
          const button = this.createScheduleButton(rowActions, label, icon, `aos-schedule-inline-action ${primary ? "is-primary" : ""}`, title);
          button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); void handler(); });
        };
        if (group === "pending") select("排今天", "按一个快捷时段排到今天", () => this.scheduleCandidate(item, snapshot.date), item.execution.mode === "manual", "calendar-plus");
        if (item.execution.mode === "manual") {
          if (group === "scheduled") select("完成", "标记完成", () => this.togglePlanDone(item), true, "check");
          if (group === "completed") select("恢复", "恢复到计划", () => this.togglePlanDone(item), false, "rotate-ccw");
        } else {
          const agentAction = this.agentPlanAction(item);
          if (agentAction) select(agentAction.label, agentAction.title, () => this.runAgentPlanAction(item), true, agentAction.icon);
        }
        select("编辑", "编辑标题、日期或时段", () => this.openScheduleEditModal(item), false, "pencil");
        select("移除", "移入计划回收区", () => this.removePlanItem(item), false, "trash-2");
        row.addEventListener("click", () => {
          this.selectedScheduleItemId = item.item_id;
          this.scheduleDetailOpen = true;
          void this.renderSchedule();
        });
      };

      const pendingHeader = inbox.createDiv({ cls: "aos-schedule-subsection-header" });
      pendingHeader.createSpan({ cls: "aos-schedule-subsection-title", text: "待安排" });
      pendingHeader.createSpan({ cls: "aos-schedule-subsection-count", text: `${pendingItems.length}` });
      if (!pendingItems.length) inbox.createDiv({ cls: "aos-empty-state", text: "暂无待安排任务 · 从灵感来源加入或新增一张计划" });
      pendingItems.slice(0, 12).forEach(item => renderPlanRow(item, "pending"));

      const scheduledHeader = inbox.createDiv({ cls: "aos-schedule-subsection-header aos-schedule-subsection-spaced" });
      scheduledHeader.createSpan({ cls: "aos-schedule-subsection-title", text: "时间块 · 计划中" });
      scheduledHeader.createSpan({ cls: "aos-schedule-subsection-count", text: `${activeScheduledItems.length}` });
      if (!activeScheduledItems.length) inbox.createDiv({ cls: "aos-empty-state", text: "本周还没有未完成排期" });
      activeScheduledItems.slice(0, 8).forEach(item => renderPlanRow(item, "scheduled"));

      if (completedItems.length) {
        const completedDetails = inbox.createEl("details", { cls: "aos-schedule-completed" });
        const completedSummary = completedDetails.createEl("summary");
        completedSummary.createSpan({ text: `已完成 / 历史 · ${completedItems.length}` });
        completedItems.slice(0, 8).forEach(item => renderPlanRow(item, "completed"));
      }

      const inspirationCandidates = inbox.createDiv({ cls: "aos-schedule-inspiration-candidates" });
      const inspirationCandidateHeader = inspirationCandidates.createDiv({ cls: "aos-schedule-section-header" });
      inspirationCandidateHeader.createDiv({ cls: "aos-panel-title", text: "灵感来源 · 未挂接" });
      inspirationCandidateHeader.createDiv({ cls: "aos-panel-note", text: "加入候选任务后会自动从这里移出；原始灵感笔记始终保留在灵感轨。" });
      const candidateFiles = this.context.getInspirationFiles()
        .filter(file => !["scheduled", "archived"].includes(this.context.frontmatterText(file, "status")))
        .filter(file => !linkedSourcePaths.has(file.path))
        .slice(0, 5);
      if (!candidateFiles.length) {
        inspirationCandidates.createDiv({ cls: "aos-empty-state", text: "暂无未挂接灵感 · 新捕获的高价值素材会出现在这里" });
      } else {
        for (const file of candidateFiles) {
          const row = inspirationCandidates.createDiv({ cls: "aos-schedule-inspiration-candidate" });
          const content = row.createDiv({ cls: "aos-schedule-inspiration-candidate-content" });
          content.createDiv({ cls: "aos-schedule-candidate-title", text: file.title });
          content.createDiv({ cls: "aos-schedule-candidate-meta", text: `${this.context.inspirationDate(file)} · ${this.context.inspirationValue(file)}` });
          const rowActions = row.createDiv({ cls: "aos-schedule-inspiration-candidate-actions" });
          const view = this.createScheduleButton(rowActions, "查看", "eye", "aos-inspiration-card-action", "打开灵感卡");
          view.addEventListener("click", event => { event.stopPropagation(); void this.context.openNode(file); });
          attachMiddleClickOpen(view, () => void this.context.openNode(file, { newTab: true }));
          const attach = this.createScheduleButton(rowActions, "加入候选任务", "calendar-plus", "aos-inspiration-card-action is-primary", "加入候选任务");
          attach.addEventListener("click", event => {
            event.stopPropagation();
            attach.disabled = true;
            attach.setAttribute("aria-busy", "true");
            void this.attachInspirationToCandidate(file, snapshot.date).finally(() => {
              if (attach.isConnected) {
                attach.disabled = false;
                attach.removeAttribute("aria-busy");
              }
            });
          });
        }
      }

      const visibleScheduledItems = scheduledItems.filter(item => {
        const override = this.schedulePreviewOverrides.get(item.item_id);
        const date = override?.date ?? item.schedule?.date ?? snapshot.date;
        return visibleDates.includes(date);
      });
      const visibleActiveCount = visibleScheduledItems.filter(item => item.status !== "done").length;

      const canvasHeader = canvas.createDiv({ cls: "aos-schedule-canvas-header" });
      const canvasHeadingMain = canvasHeader.createDiv({ cls: "aos-schedule-canvas-title-group" });
      canvasHeadingMain.createDiv({
        cls: "aos-panel-title",
        text: this.timelineViewMode === "day" ? "聚焦单日时间轴" : "本周时间轴",
      });
      canvasHeadingMain.createDiv({
        cls: "aos-panel-note",
        text: this.timelineViewMode === "day"
          ? `${visibleActiveCount} 个计划中 · 点击空白格插入卡片 · 同一时段多卡片自动并排分栏`
          : `${activeScheduledItems.length} 个计划中 · ${scheduledItems.length - activeScheduledItems.length} 个已完成 · 点击任意日期表头可聚焦单日`,
      });

      const viewControls = canvasHeader.createDiv({ cls: "aos-schedule-view-controls" });
      const modeSwitch = viewControls.createDiv({ cls: "aos-schedule-mode-switch", attr: { role: "group", "aria-label": "时间轴视图切换" } });
      const weekModeBtn = this.createScheduleButton(modeSwitch, "周视图", "columns-3", `aos-schedule-mode-btn ${this.timelineViewMode === "week" ? "is-active" : ""}`, "查看整周 7 天时间轴");
      weekModeBtn.addEventListener("click", () => {
        if (this.timelineViewMode === "week") return;
        this.timelineViewMode = "week";
        void render();
      });
      const dayModeBtn = this.createScheduleButton(modeSwitch, "聚焦单日", "calendar-days", `aos-schedule-mode-btn ${this.timelineViewMode === "day" ? "is-active" : ""}`, "聚焦一天安排，宽幅并排显示交叉时间块");
      dayModeBtn.addEventListener("click", () => {
        if (this.timelineViewMode === "day") return;
        this.timelineViewMode = "day";
        if (!this.focusedDate) this.focusedDate = snapshot.date;
        void render();
      });

      const dateNav = viewControls.createDiv({ cls: "aos-schedule-date-nav" });
      const stepDays = this.timelineViewMode === "day" ? 1 : 7;
      const prevBtn = this.createScheduleButton(dateNav, "", "chevron-left", "aos-schedule-nav-btn", this.timelineViewMode === "day" ? "前一天" : "上一周");
      prevBtn.addEventListener("click", () => {
        this.focusedDate = addDaysToIsoDate(activeFocusDate, -stepDays);
        void render();
      });
      const weekdayShortNames = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      const parsedFocus = new Date(`${activeFocusDate}T00:00:00`);
      const focusWeekday = Number.isNaN(parsedFocus.getTime()) ? "" : weekdayShortNames[parsedFocus.getDay()];
      dateNav.createSpan({
        cls: "aos-schedule-date-label",
        text: this.timelineViewMode === "day"
          ? `${activeFocusDate.slice(5)} ${focusWeekday}${activeFocusDate === snapshot.date ? " · 今天" : ""}`
          : `${weekDates[0].slice(5)} ~ ${weekDates[6].slice(5)}`,
      });
      const nextBtn = this.createScheduleButton(dateNav, "", "chevron-right", "aos-schedule-nav-btn", this.timelineViewMode === "day" ? "后一天" : "下一周");
      nextBtn.addEventListener("click", () => {
        this.focusedDate = addDaysToIsoDate(activeFocusDate, stepDays);
        void render();
      });
      if (activeFocusDate !== snapshot.date) {
        const todayBtn = this.createScheduleButton(dateNav, "回今天", "crosshair", "aos-schedule-inline-action", "跳转回今天");
        todayBtn.addEventListener("click", () => {
          this.focusedDate = snapshot.date;
          void render();
        });
      }
      if (this.timelineViewMode === "day") {
        const insertHereBtn = this.createScheduleButton(viewControls, "插入卡片", "plus", "aos-compact-button is-primary", `在 ${activeFocusDate} 插入一张时间块卡片`);
        insertHereBtn.addEventListener("click", () => {
          const slot = this.quickScheduleSlot();
          this.openScheduleCreateModal({ date: activeFocusDate, scheduled: true, start: slot.start, end: slot.end });
        });
      }

      const shortcuts = this.context.plugin.settings.scheduleShortcuts ?? DEFAULT_SCHEDULE_SHORTCUTS;
      const keyboardHint = canvasHeader.createDiv({ cls: "aos-schedule-keyboard-hint" });
      keyboardHint.createSpan({ text: `视图 ←/→ 或 [ ] 切日/周 · 选中卡片 ${formatShortcut(shortcuts.moveDayPrevious)}/${formatShortcut(shortcuts.moveDayNext)} 改日 · ${formatShortcut(shortcuts.moveTimeEarlier)}/${formatShortcut(shortcuts.moveTimeLater)} 改时 · ${formatShortcut(shortcuts.resizeShorter)}/${formatShortcut(shortcuts.resizeLonger)} 时长 · ${formatShortcut(shortcuts.openDetails)} 详情 · ${formatShortcut(shortcuts.toggleDone)} 完成` });
      const shortcutConfig = this.createScheduleButton(keyboardHint, "配置快捷键", "keyboard", "aos-schedule-shortcut-config", "查看说明并修改日程快捷键");
      shortcutConfig.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        new ScheduleShortcutModal(this.context.app, this.context.plugin, () => void this.renderSchedule()).open();
      });
      const weekHeader = canvas.createDiv({
        cls: `aos-schedule-week-header ${this.timelineViewMode === "day" ? "is-day-mode" : ""}`.trim(),
      });
      weekHeader.createDiv({ cls: "aos-schedule-week-spacer" });
      const weekdayLabels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
      visibleDates.forEach(date => {
        const weekIdx = Math.max(0, weekDates.indexOf(date));
        const dayTitle = this.timelineViewMode === "day"
          ? `${date}（${weekdayLabels[weekIdx]}）${date === snapshot.date ? " · 今天" : ""}`
          : weekdayLabels[weekIdx];
        const cell = weekHeader.createDiv({
          cls: `aos-schedule-week-day ${date === snapshot.date ? "is-today" : ""} ${this.timelineViewMode === "week" ? "is-clickable" : "is-day-focus"}`.trim(),
          attr: this.timelineViewMode === "week"
            ? { role: "button", tabindex: "0", title: `点击聚焦「${date}」单日视图` }
            : {},
        });
        cell.createDiv({ cls: "aos-schedule-week-day-name", text: dayTitle });
        cell.createDiv({
          cls: "aos-schedule-week-day-date",
          text: this.timelineViewMode === "day"
            ? "点击下方空白格直接插入卡片 · 支持左栏拖入与交叉并行分栏"
            : date.slice(5),
        });
        if (this.timelineViewMode === "week") {
          const focusThisDay = (): void => {
            this.focusedDate = date;
            this.timelineViewMode = "day";
            void render();
          };
          cell.addEventListener("click", focusThisDay);
          cell.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              focusThisDay();
            }
          });
        }
      });
      const timeline = canvas.createDiv({ cls: `aos-schedule-timeline ${this.timelineViewMode === "day" ? "is-day-mode" : ""}`.trim() });
      const gridLayer = timeline.createDiv({ cls: "aos-schedule-grid-layer" });
      for (let hour = 6; hour <= 24; hour++) {
        const row = gridLayer.createDiv({ cls: `aos-schedule-hour-row ${this.timelineViewMode === "day" ? "is-day-mode" : ""}`.trim() });
        row.createDiv({ cls: "aos-schedule-hour-label", text: `${String(hour).padStart(2, "0")}:00` });
        for (let day = 0; day < visibleDates.length; day++) {
          row.createDiv({ cls: `aos-schedule-hour-track ${visibleDates[day] === snapshot.date ? "is-today" : ""}` });
        }
      }
      const cardLayer = timeline.createDiv({ cls: "aos-schedule-card-layer" });
      const timelinePosition = (clientX: number, clientY: number): { date: string; start: number } => {
        const rect = timeline.getBoundingClientRect();
        const contentLeft = 66;
        const contentWidth = Math.max(1, rect.width - contentLeft - 10);
        const dayCount = visibleDates.length;
        const dayWidth = contentWidth / dayCount;
        const dayIndex = clampNumber(Math.floor((clientX - rect.left - contentLeft) / dayWidth), 0, dayCount - 1);
        const rawMinutes = 360 + ((clientY - rect.top) / Math.max(1, rect.height)) * (18 * 60);
        return { date: visibleDates[dayIndex], start: clampNumber(snapMinutes(rawMinutes, SCHEDULE_STEP), SCHEDULE_DAY_START, SCHEDULE_DAY_END - SCHEDULE_STEP) };
      };
      timeline.addEventListener("click", event => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest(".aos-schedule-time-card")) return;
        const point = timelinePosition(event.clientX, event.clientY);
        const start = minutesToScheduleTime(point.start);
        const end = minutesToScheduleTime(Math.min(point.start + 60, SCHEDULE_DAY_END));
        this.openScheduleCreateModal({ date: point.date, scheduled: true, start, end });
      });
      timeline.addEventListener("dragover", event => {
        if (event.dataTransfer?.types.includes("application/x-aos-plan-item") || event.dataTransfer?.types.includes("text/plain")) {
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          timeline.classList.add("is-drop-target");
        }
      });
      timeline.addEventListener("dragleave", event => {
        if (!(event.relatedTarget instanceof Node) || !timeline.contains(event.relatedTarget)) timeline.classList.remove("is-drop-target");
      });
      timeline.addEventListener("drop", event => {
        event.preventDefault();
        timeline.classList.remove("is-drop-target");
        const itemId = event.dataTransfer?.getData("application/x-aos-plan-item") || event.dataTransfer?.getData("text/plain");
        const item = displayItems.find(candidate => candidate.item_id === itemId);
        if (!item || item.status === "done" || this.isActualSchedule(item)) return;
        const point = timelinePosition(event.clientX, event.clientY);
        void this.scheduleCandidateAt(item, point.date, point.start, 60);
      });

      const resolvedByDate = new Map<string, Array<{ item: PlanItem; schedule: { date: string; start: string; end: string; width_ratio?: number }; start: number; end: number }>>();
      for (const item of visibleScheduledItems) {
        const override = this.schedulePreviewOverrides.get(item.item_id);
        const schedule = {
          date: override?.date ?? item.schedule?.date ?? snapshot.date,
          start: override?.start ?? item.schedule?.start ?? "06:00",
          end: override?.end ?? item.schedule?.end ?? item.schedule?.start ?? "06:30",
          width_ratio: item.schedule?.width_ratio,
        };
        if (!visibleDates.includes(schedule.date)) continue;
        const start = scheduleMinutes(schedule.start);
        const end = scheduleMinutes(schedule.end);
        const dayEntries = resolvedByDate.get(schedule.date) ?? [];
        dayEntries.push({ item, schedule, start, end });
        resolvedByDate.set(schedule.date, dayEntries);
      }

      for (const [dateKey, dayEntries] of resolvedByDate.entries()) {
        const placements = computeAdaptiveScheduleLayout(
          dayEntries.map(entry => ({
            id: entry.item.item_id,
            startMin: entry.start,
            endMin: entry.end,
            widthRatio: entry.schedule.width_ratio,
          })),
          { allowSingleShrink: this.timelineViewMode === "day" },
        );
        const dayIndex = Math.max(0, visibleDates.indexOf(dateKey));
        const totalDays = visibleDates.length;

        for (const entry of dayEntries) {
          const { item, schedule, start, end } = entry;
          const placement = placements.get(item.item_id) ?? {
            colIndex: 0,
            colCount: 1,
            leftFraction: 0,
            widthFraction: 1,
          };
          const top = Math.max(0, ((start - 360) / (18 * 60)) * 100);
          const height = Math.max(4.5, ((Math.max(end, start + 15) - start) / (18 * 60)) * 100);
          const dayWidthPercent = 100 / totalDays;
          const leftPercent = (dayIndex + placement.leftFraction) * dayWidthPercent;
          const widthPercent = placement.widthFraction * dayWidthPercent;

          const durationMin = Math.max(15, end - start);
          const isCompactCard = durationMin <= 45;
          const card = cardLayer.createDiv({
            cls: `aos-schedule-time-card ${item.kind === "focus" ? "is-focus" : "is-micro"} ${isCompactCard ? "is-compact" : ""} ${item.status === "done" ? "is-done" : ""} ${item.execution.mode === "agent" ? `is-agent is-execution-${item.execution.status}` : ""} ${item.study_telemetry ? "is-study-verified" : ""} ${placement.colCount > 1 || placement.widthFraction < 0.99 ? "is-overlapped" : ""}`.trim(),
          });
          card.style.left = `calc(${leftPercent.toFixed(4)}% + 3px)`;
          card.style.width = `calc(${widthPercent.toFixed(4)}% - 6px)`;
          card.style.top = `${top}%`;
          card.style.height = `${height}%`;
          const studyTip = item.study_telemetry
            ? `\n${item.study_telemetry.subject ?? "研学"} · ${item.study_telemetry.turns ?? 0}轮交互 · 净${item.study_telemetry.active_minutes ?? 0}分钟`
            : item.completion_receipt?.summary
              ? `\n${item.completion_receipt.summary}`
              : "";
          card.setAttribute("title", `${item.title || "未命名事项"}\n${schedule.start}-${schedule.end}${studyTip}\n点击看详情 · 拖动移位置 · 底边调时长`);
          card.dataset.scheduleItemId = item.item_id;
          card.setAttribute("tabindex", "0");
          card.setAttribute("role", "button");
          card.setAttribute("aria-label", `${item.title || "未命名事项"}，${schedule.start} 到 ${schedule.end}。点击打开详情，拖动调整时间`);
          card.classList.toggle("is-selected", this.selectedScheduleItemId === item.item_id);
          const dragRail = card.createDiv({
            cls: "aos-schedule-drag-rail",
            attr: { title: "拖动改时段，或点击卡片查看详情", "aria-label": "左侧拖拽条" },
          });
          setIcon(dragRail, "grip-vertical");
          card.createDiv({ cls: "aos-schedule-time-card-title", text: item.title || "未命名事项" });
          const timeStageBadge = this.sourceStudyStageLabel(item);
          const metaRow = card.createDiv({ cls: "aos-schedule-time-card-meta-row" });
          const metaParts = [
            `${schedule.start}-${schedule.end}`,
            item.execution.mode === "agent" ? this.planExecutionMeta(item) : item.status === "done" && !item.study_telemetry ? "已完成" : null,
            item.source_note && !item.study_telemetry ? "灵感挂接" : null,
            timeStageBadge,
          ].filter(Boolean);
          const meta = metaRow.createDiv({ cls: "aos-schedule-time-card-meta", text: metaParts.join(" · ") });
          if (item.study_telemetry?.subject || item.study_telemetry?.active_minutes !== undefined) {
            const telemetryParts = [
              item.study_telemetry.subject,
              !isCompactCard && item.study_telemetry.turns !== undefined ? `${item.study_telemetry.turns}轮` : undefined,
              item.study_telemetry.active_minutes !== undefined ? `净${item.study_telemetry.active_minutes}m` : undefined,
            ].filter(Boolean);
            if (telemetryParts.length > 0) {
              metaRow.createSpan({ cls: "aos-schedule-study-pill", text: telemetryParts.join(" · ") });
            }
          }
          const cardActions = card.createDiv({ cls: "aos-schedule-time-card-actions" });
          if (item.execution.mode === "agent") {
            const agentAction = this.agentPlanAction(item);
            if (agentAction) {
              const actionButton = this.createScheduleButton(cardActions, agentAction.label, agentAction.icon, "aos-schedule-time-card-action", agentAction.title);
              actionButton.addEventListener("pointerdown", event => event.stopPropagation());
              actionButton.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); void this.runAgentPlanAction(item); });
            }
          }
          const menuButton = this.createScheduleButton(cardActions, "", "more-horizontal", "aos-schedule-time-card-action is-quiet", "更多操作（或右键点击卡片）");
          menuButton.addEventListener("pointerdown", event => event.stopPropagation());
          menuButton.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); this.openScheduleCardMenu(item, event); });
          card.addEventListener("contextmenu", event => {
            event.preventDefault();
            event.stopPropagation();
            this.selectedScheduleItemId = item.item_id;
            this.openScheduleCardMenu(item, event);
          });
          const resizeHandle = card.createDiv({ cls: "aos-schedule-resize-handle", attr: { title: "上下拖动调整时长", "aria-label": "拖动调整时长" } });
          const widthHandle = this.timelineViewMode === "day"
            ? card.createDiv({ cls: "aos-schedule-width-handle", attr: { title: "水平拖动调整卡片宽度 (1/3 · 1/2 · 2/3 · 全宽)", "aria-label": "水平拖动调整卡片宽度" } })
            : null;
          card.addEventListener("click", event => {
            if (event.detail > 0) return;
            if (event.target instanceof Element && event.target.closest(".aos-schedule-resize-handle, .aos-schedule-width-handle, .aos-schedule-time-card-actions")) return;
            this.selectedScheduleItemId = item.item_id;
            this.scheduleDetailOpen = true;
            void this.renderSchedule();
          });
          this.attachScheduleCardPreviewInteraction(card, meta, cardLayer, visibleDates, placement, item, schedule, resizeHandle, widthHandle, () => render());
        }
      }

      const focusList = canvas.createDiv({ cls: "aos-schedule-focus-strip" });
      const focusItems = snapshot.items.filter((item: any) => item.kind === "focus");
      for (let index = 0; index < 3; index += 1) {
        const item = focusItems[index];
        const card = focusList.createDiv({ cls: `aos-schedule-card ${item?.status === "done" ? "is-done" : ""} ${item?.execution.mode === "agent" ? `is-agent is-execution-${item.execution.status}` : ""} ${item ? "" : "is-empty"}`, attr: { role: "button", tabindex: "0" } });
        card.createDiv({ cls: "aos-schedule-card-title", text: item?.title || "设置一件今日要事" });
        card.createDiv({
          cls: "aos-schedule-card-meta",
          text: item
            ? `${item.status === "done" ? "已完成" : this.isActualSchedule(item) ? `${item.schedule?.start}-${item.schedule?.end}` : "未排期"} · 今日要事 · ${this.planExecutionMeta(item)}`
            : "点击新增 · 今日要事",
        });
        const activate = (): void => {
          if (item) {
            this.selectedScheduleItemId = item.item_id;
            this.scheduleDetailOpen = true;
            void this.renderSchedule();
          } else this.openScheduleCreateModal({ kind: "focus", date: snapshot.date, scheduled: false });
        };
        card.addEventListener("click", activate);
        card.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); } });
      }

      const inspirationBridge = page.createDiv({ cls: "aos-panel aos-schedule-inspiration-bridge" });
      const bridgeHeader = inspirationBridge.createDiv({ cls: "aos-schedule-section-header" });
      const bridgeTitle = bridgeHeader.createDiv();
      bridgeTitle.createDiv({ cls: "aos-panel-title", text: "灵感生命周期" });
      bridgeTitle.createDiv({ cls: "aos-panel-note", text: "左侧只放未挂接来源；加入候选任务后，来源笔记仍可在灵感轨回看，但不会重复进入候选。" });
      const lifecycle = inspirationBridge.createDiv({ cls: "aos-schedule-lifecycle" });
      for (const [index, step] of [
        ["01", "灵感来源", "新捕获、尚未挂接"],
        ["02", "候选任务", "一键加入，等待安排"],
        ["03", "执行 / 验收 / 完成", "日历只投影时间；Agent 产物必须经过执行状态与验收"],
      ] as const) {
        const item = lifecycle.createDiv({ cls: "aos-schedule-lifecycle-step" });
        item.createSpan({ cls: "aos-schedule-lifecycle-index", text: index });
        const copy = item.createDiv({ cls: "aos-schedule-lifecycle-copy" });
        copy.createDiv({ cls: "aos-schedule-lifecycle-title", text: step[1] });
        copy.createDiv({ cls: "aos-schedule-lifecycle-note", text: step[2] });
      }

      const selectedItem = displayItems.find(item => item.item_id === this.selectedScheduleItemId);
      this.renderScheduleDetail(detail, selectedItem, displayItems.length, snapshot.generated_at, () => {
        this.scheduleDetailOpen = false;
        void this.renderSchedule();
      });
    };

    addCard.addEventListener("click", () => this.openScheduleCreateModal({ date: formatLocalDate(new Date()), scheduled: false }));
    refresh.addEventListener("click", () => void this.renderSchedule());
    detailToggle.addEventListener("click", () => { this.scheduleDetailOpen = !this.scheduleDetailOpen; void this.renderSchedule(); });
    await render(initialSnapshot);
    if (isCurrentSchedule()) {
      const visiblePage = this.context.mainPane.querySelector<HTMLDivElement>(".aos-schedule-page");
      if (visiblePage) visiblePage.replaceWith(page);
      else {
        this.context.mainPane.empty();
        this.context.mainPane.appendChild(page);
      }
      const restoreScroll = (): void => {
        if (!isCurrentSchedule()) return;
        this.context.mainPane.scrollTop = scrollState.mainTop;
        this.context.mainPane.scrollLeft = scrollState.mainLeft;
        const sidebar = this.context.mainPane.querySelector<HTMLElement>(".aos-schedule-sidebar");
        const detailPane = this.context.mainPane.querySelector<HTMLElement>(".aos-schedule-detail");
        if (sidebar) sidebar.scrollTop = scrollState.sidebarTop;
        if (detailPane) detailPane.scrollTop = scrollState.detailTop;
      };
      restoreScroll();
      requestAnimationFrame(restoreScroll);
    }
  }

  public openScheduleCreateModal(defaults: Partial<CreatePlanItemInput> = {}): void {
    const today = formatLocalDate(new Date());
    new ScheduleCreateModal(this.context.app, {
      title: defaults.title ?? "",
      kind: defaults.kind ?? "micro_task",
      date: defaults.date ?? today,
      scheduled: defaults.scheduled ?? true,
      start: defaults.start ?? "09:00",
      end: defaults.end ?? "10:00",
      sourceNotePath: defaults.sourceNotePath,
    }, async input => {
      if (input.sourceNotePath) {
        const existing = await this.context.plugin.planLedger.findPlanItemBySource(input.sourceNotePath);
        if (existing) {
          this.selectedScheduleItemId = existing.item_id;
          this.scheduleDetailOpen = true;
          await this.renderSchedule();
          new Notice("这条灵感已经挂接到候选任务，未重复创建卡片");
          return;
        }
      }
      const item = await this.context.plugin.planLedger.createPlanItem(input);
      this.selectedScheduleItemId = item.item_id;
      this.schedulePreviewOverrides.delete(item.item_id);
      await this.renderSchedule();
      new Notice(input.scheduled ? "已加入时间轴；完成按钮只代表任务做完" : input.sourceNotePath ? "已加入候选任务；来源灵感已挂接" : "已加入候选任务池");
    }).open();
  }

  private renderScheduleDetail(
    detail: HTMLDivElement,
    selectedItem: PlanItem | undefined,
    itemCount: number,
    generatedAt: string,
    onClose: () => void,
  ): void {
    const header = detail.createDiv({ cls: "aos-schedule-detail-header" });
    header.createDiv({ cls: "aos-panel-title", text: "卡片详情" });
    const close = header.createEl("button", { cls: "aos-icon-button aos-schedule-detail-close", attr: { "aria-label": "收起详情" } });
    setIcon(close, "panel-right-close");
    close.addEventListener("click", onClose);

    if (selectedItem) {
      detail.createDiv({ cls: "aos-schedule-detail-title", text: selectedItem.title || "未命名事项" });
      const override = this.schedulePreviewOverrides.get(selectedItem.item_id);
      const schedule = selectedItem.schedule
        ? {
            date: override?.date ?? selectedItem.schedule.date,
            start: override?.start ?? selectedItem.schedule.start,
            end: override?.end ?? selectedItem.schedule.end,
          }
        : null;
      const stats = detail.createDiv({ cls: "aos-schedule-stats" });
      stats.createDiv({ text: selectedItem.kind === "focus" ? "今日三件事" : "小目标" });
      stats.createDiv({
        text: selectedItem.execution.mode === "agent"
          ? `执行者 ${this.planExecutorLabel(selectedItem)} · ${this.planExecutionStatusLabel(selectedItem)}`
          : selectedItem.study_telemetry?.subject
            ? `AI 核验 · ${selectedItem.study_telemetry.subject}`
            : selectedItem.execution.executor !== "user"
              ? `记录者 ${this.planExecutorLabel(selectedItem)} · 复盘记账`
              : "执行者 用户 · 手动任务",
      });
      stats.createDiv({
        text: selectedItem.status === "done"
          ? selectedItem.source_note ? "已完成 · 来源灵感已收口" : "已完成 · 任务已做完"
          : this.isActualSchedule(selectedItem)
            ? selectedItem.source_note ? "计划中 · 来源灵感已挂接" : "已加入时间轴 · 任务未完成"
            : selectedItem.source_note ? "待安排 · 来源灵感已挂接" : "候选任务 · 尚未安排",
      });
      if (schedule) stats.createDiv({ text: `${schedule.date} ${schedule.start}-${schedule.end}` });
      detail.createDiv({
        cls: "aos-panel-note",
        text: selectedItem.execution.mode === "agent"
          ? selectedItem.execution.status === "review"
            ? "Agent 已提交产物，只有“验收通过”会完成任务；普通完成按钮不会越过状态机。"
            : selectedItem.execution.status === "queued" || selectedItem.execution.status === "running"
              ? "任务正在 Agent 队列中推进；时间块只是日历投影，不代表执行完成。"
              : selectedItem.execution.status === "failed"
                ? "上轮执行失败，可查看错误后重新排队；不会伪装成已完成。"
                : "这是 Agent 任务；先进入队列，再由执行器领取并产出结果。"
          : selectedItem.status === "done"
            ? "这张卡已经标记为已完成。如需回退修改，可点击下方“恢复”；来源灵感仍保留在灵感轨中。"
          : selectedItem.schedule?.preview
            ? "这是旧清单给出的建议时段，尚未算作真实时间块；拖入时间轴或点击“排今天”才会加入计划。"
          : this.isActualSchedule(selectedItem)
            ? "这张卡已经加入时间轴，但还没有完成。点击“完成”才表示任务执行完毕；来源灵感会继续保留在灵感轨，不再回到未挂接列表。"
            : selectedItem.source_note
              ? "这张卡已经接住一条灵感来源，目前只是待安排；排今天或拖入时间轴后才会进入计划中。"
              : "这张卡还在候选任务池；编辑、排今天或拖入时间轴都不会把它标记为完成。",
      });
      const actions = detail.createDiv({ cls: "aos-schedule-detail-actions" });
      const edit = this.createScheduleButton(actions, "编辑", "pencil", "aos-compact-button is-primary");
      edit.addEventListener("click", () => this.openScheduleEditModal(selectedItem));
      if (selectedItem.execution.mode === "manual") {
        const done = this.createScheduleButton(actions, selectedItem.status === "done" ? "恢复" : "完成", selectedItem.status === "done" ? "rotate-ccw" : "check", "aos-compact-button");
        done.addEventListener("click", () => void this.togglePlanDone(selectedItem));
      } else {
        const agentAction = this.agentPlanAction(selectedItem);
        if (agentAction) {
          const action = this.createScheduleButton(actions, agentAction.label, agentAction.icon, "aos-compact-button is-primary", agentAction.title);
          action.addEventListener("click", () => void this.runAgentPlanAction(selectedItem));
        }
      }
      if (this.isActualSchedule(selectedItem)) {
        const unschedule = this.createScheduleButton(actions, "退回待安排", "inbox", "aos-compact-button");
        unschedule.addEventListener("click", () => void this.updateScheduleItem(selectedItem, { schedule: null }, selectedItem.source_note ? "已退回待安排；来源灵感仍保持挂接" : "已退回待安排"));
      } else if (selectedItem.status !== "done") {
        const scheduleNow = this.createScheduleButton(actions, "排到今天", "calendar-plus", "aos-compact-button is-primary");
        scheduleNow.addEventListener("click", () => void this.scheduleCandidate(selectedItem, formatLocalDate(new Date())));
      }
      const remove = this.createScheduleButton(actions, "移除", "trash-2", "aos-compact-button is-danger");
      remove.addEventListener("click", () => void this.removePlanItem(selectedItem));
      if (selectedItem.execution.mode === "agent" && ["queued", "running", "review"].includes(selectedItem.execution.status)) {
        remove.disabled = true;
        remove.setAttribute("title", "任务仍在执行状态；接入可靠取消接口前不能移除");
      }
      if (this.isActualSchedule(selectedItem) && selectedItem.schedule) {
        const sched = selectedItem.schedule;
        const activeWidth = sched.width_ratio ?? 1;
        const widthRow = detail.createDiv({ cls: "aos-schedule-width-pills" });
        widthRow.createSpan({ cls: "aos-schedule-width-pills-label", text: "卡片宽度" });
        for (const preset of [
          { label: "1/1", ratio: 1 },
          { label: "2/3", ratio: 0.67 },
          { label: "1/2", ratio: 0.5 },
          { label: "1/3", ratio: 0.34 },
        ]) {
          const isCurrent = Math.abs(activeWidth - preset.ratio) < 0.05;
          const btn = widthRow.createEl("button", {
            cls: `aos-schedule-width-pill ${isCurrent ? "is-active" : ""}`,
            text: preset.label,
            attr: { type: "button", title: `设为 ${preset.label} 栏宽` },
          });
          btn.addEventListener("click", () => void this.updateCardWidthRatio(selectedItem, sched, preset.ratio));
        }
      }
      if (selectedItem.study_telemetry || (selectedItem.execution.mode !== "agent" && selectedItem.completion_receipt)) {
        const telemetryBox = detail.createDiv({ cls: "aos-schedule-source-note aos-schedule-study-detail" });
        telemetryBox.createDiv({
          cls: "aos-schedule-event-title",
          text: selectedItem.study_telemetry?.subject
            ? `研学交互核验 · ${selectedItem.study_telemetry.subject}`
            : "研学交互与执行回执",
        });
        if (selectedItem.study_telemetry) {
          const st = selectedItem.study_telemetry;
          const metricBits = [
            st.turns !== undefined ? `有效交互 ${st.turns} 轮` : undefined,
            st.active_minutes !== undefined ? `净专注 ${st.active_minutes} 分钟` : undefined,
            st.raw_minutes !== undefined && st.raw_minutes !== st.active_minutes ? `时段跨度 ${st.raw_minutes} 分钟` : undefined,
          ].filter(Boolean);
          if (metricBits.length > 0) {
            telemetryBox.createDiv({ cls: "aos-panel-note", text: metricBits.join(" · ") });
          }
          if (st.gap_summary) {
            telemetryBox.createDiv({ cls: "aos-panel-note", text: `作息/中断分段：${st.gap_summary}` });
          }
        }
        if (selectedItem.completion_receipt?.summary) {
          telemetryBox.createDiv({ cls: "aos-panel-note", text: selectedItem.completion_receipt.summary });
        }
        const artifactList = [
          ...(selectedItem.study_telemetry?.artifacts ?? []),
          ...(selectedItem.completion_receipt?.result_path ? [selectedItem.completion_receipt.result_path] : []),
        ].filter((value, idx, arr) => Boolean(value) && arr.indexOf(value) === idx);
        if (artifactList.length > 0) {
          const artifactRow = telemetryBox.createDiv({ cls: "aos-schedule-detail-actions" });
          for (const rawArtifact of artifactList) {
            const label = rawArtifact.split("/").pop()?.replace(/\.md$/i, "") || rawArtifact;
            const openBtn = this.createScheduleButton(artifactRow, label, "file-text", "aos-inspiration-card-action is-primary", rawArtifact);
            openBtn.addEventListener("click", () => {
              const node = this.context.toNode(rawArtifact);
              if (node) void this.context.openNode(node);
              else this.context.openFileByPath(normalizePath(rawArtifact));
            });
            attachMiddleClickOpen(openBtn, () => {
              const node = this.context.toNode(rawArtifact);
              if (node) void this.context.openNode(node, { newTab: true });
              else this.context.openFileByPath(normalizePath(rawArtifact), { newTab: true });
            });
          }
        }
      }
      if (selectedItem.execution.mode === "agent") {
        const execution = detail.createDiv({ cls: "aos-schedule-source-note aos-schedule-execution-detail" });
        execution.createDiv({ cls: "aos-schedule-event-title", text: "Agent 执行契约" });
        execution.createDiv({ cls: "aos-panel-note", text: `意图：${selectedItem.execution.intent}` });
        if (selectedItem.execution.expected_artifact) {
          execution.createDiv({ cls: "aos-panel-note", text: `预期产物：${selectedItem.execution.expected_artifact}` });
        }
        if (selectedItem.execution.error) {
          execution.createDiv({ cls: "aos-panel-note is-error", text: `失败原因：${selectedItem.execution.error}` });
        }
        const artifactPath = selectedItem.completion_receipt?.result_path || selectedItem.execution.artifact_path;
        if (selectedItem.completion_receipt?.summary) {
          execution.createDiv({ cls: "aos-panel-note", text: `结果：${selectedItem.completion_receipt.summary}` });
        }
        if (artifactPath) {
          execution.createDiv({ cls: "aos-panel-note", text: `产物：${artifactPath}` });
          const openArtifact = this.createScheduleButton(execution, "查看产物", "file-check", "aos-inspiration-card-action is-primary");
          openArtifact.addEventListener("click", () => this.context.openFileByPath(normalizePath(artifactPath)));
          attachMiddleClickOpen(openArtifact, () => this.context.openFileByPath(normalizePath(artifactPath), { newTab: true }));
        }
      }
      if (selectedItem.source_note) {
        const sourceNode = this.context.toNode(selectedItem.source_note.path);
        const liveFm = sourceNode && this.context.studyProgressService
          ? this.context.studyProgressService.getNoteFrontmatter(sourceNode)
          : sourceNode?.frontmatter;
        const isErrNote = Boolean(sourceNode && isErrorCardFrontmatter(liveFm, sourceNode.path));
        const source = detail.createDiv({ cls: "aos-schedule-source-note" });
        source.createDiv({ cls: "aos-schedule-event-title", text: isErrNote ? "关联错题卡片" : "来源笔记 / 灵感" });
        source.createDiv({ cls: "aos-panel-note", text: selectedItem.source_note.path });
        if (sourceNode && this.context.studyProgressService) {
          this.context.studyProgressService.renderStudyStageStepper(source, sourceNode, {
            compact: true,
            allowOptIn: true,
            onChanged: () => { void this.renderSchedule(); },
          });
        }
        const sourceBtnRow = source.createDiv({ cls: "aos-schedule-detail-actions" });
        const openSource = this.createScheduleButton(sourceBtnRow, isErrNote ? "打开错题" : "打开灵感卡", isErrNote ? "book-open" : "lightbulb", "aos-inspiration-card-action is-primary");
        openSource.addEventListener("click", () => {
          const node = this.context.toNode(selectedItem.source_note?.path ?? "");
          if (node) void this.context.openNode(node);
          else new Notice(`笔记不存在：${selectedItem.source_note?.path ?? ""}`);
        });
        attachMiddleClickOpen(openSource, () => {
          const node = this.context.toNode(selectedItem.source_note?.path ?? "");
          if (node) void this.context.openNode(node, { newTab: true });
        });
        if (isErrNote && this.context.studyProgressService && sourceNode) {
          const todayIso = formatLocalDate(new Date());
          const blindBtn = this.createScheduleButton(sourceBtnRow, "盲刷回忆", "brain", "aos-inspiration-card-action is-primary");
          blindBtn.addEventListener("click", () => {
            const cardSummary = toErrorCardSummary({
              path: sourceNode.path,
              title: sourceNode.title,
              frontmatter: liveFm,
            }, todayIso);
            this.openErrorCardRecall([cardSummary], 0, todayIso, () => { void this.renderSchedule(); });
          });
        }
        if (isErrNote && this.context.studyProgressService && String(liveFm?.mastery_status ?? "") !== "已掌握") {
          const advanceBtn = this.createScheduleButton(sourceBtnRow, "完成复习 (+间隔)", "check-check", "aos-inspiration-card-action");
          advanceBtn.addEventListener("click", () => {
            advanceBtn.disabled = true;
            void this.context.studyProgressService!
              .advanceErrorCardReview(selectedItem.source_note!.path, formatLocalDate(new Date()))
              .then(() => this.renderSchedule())
              .finally(() => {
                if (advanceBtn.isConnected) advanceBtn.disabled = false;
              });
          });
        }
      }
    } else {
      detail.createDiv({ cls: "aos-panel-note", text: "点击周历卡片后，这里显示标题、时间与当前状态。未排期卡片会留在左侧候选池。" });
    }

    const eventHint = detail.createDiv({ cls: "aos-schedule-event-hint" });
    eventHint.createDiv({ cls: "aos-schedule-event-title", text: "当前快照" });
    eventHint.createDiv({ text: `事项总数 ${itemCount}` });
    eventHint.createDiv({ text: `生成时间 ${new Date(generatedAt).toLocaleTimeString()}` });
  }

  private openErrorCardRecall(
    cards: ErrorCardSummary[],
    startIndex: number,
    todayDateStr: string,
    onChanged: () => void,
  ): void {
    const studyService = this.context.studyProgressService;
    if (!studyService) return;
    new ErrorReviewModal(this.context.app, studyService, todayDateStr, {
      initialMode: "recall",
      cards,
      startIndex,
      onOpenNote: (path: string, newTab?: boolean) => {
        const node = this.context.toNode(path);
        if (node) void this.context.openNode(node, { newTab });
        else this.context.openFileByPath(path, { newTab });
      },
      onChanged,
    }).open();
  }

  private async nudgeScheduleItemByKeyboard(
    item: PlanItem,
    schedule: { date: string; start: string; end: string },
    weekDates: string[],
    axis: "day" | "time" | "resize",
    delta: number,
    render: () => Promise<void>,
  ): Promise<void> {
    if (this.scheduleKeyboardUpdates.has(item.item_id)) return;
    const current = this.schedulePreviewOverrides.get(item.item_id) ?? schedule;
    const startMinutes = scheduleMinutes(current.start);
    const endMinutes = scheduleMinutes(current.end);
    if (!Number.isFinite(startMinutes) || !Number.isFinite(endMinutes) || endMinutes <= startMinutes) return;

    const duration = Math.max(SCHEDULE_STEP, endMinutes - startMinutes);
    let nextDate = current.date;
    let nextStart = startMinutes;
    let nextEnd = endMinutes;
    if (axis === "day") {
      if (this.timelineViewMode === "day") {
        nextDate = addDaysToIsoDate(current.date, delta);
        this.focusedDate = nextDate;
      } else {
        const dayIndex = clampNumber(weekDates.indexOf(current.date), 0, weekDates.length - 1);
        nextDate = weekDates[clampNumber(dayIndex + delta, 0, weekDates.length - 1)];
      }
    } else if (axis === "time") {
      nextStart = clampNumber(snapMinutes(startMinutes + delta, SCHEDULE_STEP), SCHEDULE_DAY_START, SCHEDULE_DAY_END - duration);
      nextEnd = nextStart + duration;
    } else {
      nextEnd = clampNumber(snapMinutes(endMinutes + delta, SCHEDULE_STEP), startMinutes + SCHEDULE_STEP, SCHEDULE_DAY_END);
    }
    if (nextDate === current.date && nextStart === startMinutes && nextEnd === endMinutes) return;

    this.scheduleKeyboardUpdates.add(item.item_id);
    this.schedulePreviewOverrides.set(item.item_id, {
      date: nextDate,
      start: minutesToScheduleTime(nextStart),
      end: minutesToScheduleTime(nextEnd),
    });
    try {
      await this.context.plugin.planLedger.updatePlanItem(item, {
        plan_date: nextDate,
        schedule: this.scheduleValue(nextDate, minutesToScheduleTime(nextStart), minutesToScheduleTime(nextEnd), item.schedule?.width_ratio),
      });
      this.schedulePreviewOverrides.delete(item.item_id);
      this.selectedScheduleItemId = item.item_id;
      await render();
      const direction = axis === "day" ? "日期" : axis === "time" ? "开始时间" : "时长";
      new Notice(`已调整${direction}：${minutesToScheduleTime(nextStart)}-${minutesToScheduleTime(nextEnd)}`);
      window.requestAnimationFrame(() => {
        const nextCard = Array.from(this.context.mainPane.querySelectorAll<HTMLElement>(".aos-schedule-time-card"))
          .find(candidate => candidate.dataset.scheduleItemId === item.item_id);
        nextCard?.focus({ preventScroll: true });
      });
    } catch (error: any) {
      this.schedulePreviewOverrides.delete(item.item_id);
      new Notice(`快捷调整失败：${error instanceof Error ? error.message : String(error)}`);
      await render();
    } finally {
      this.scheduleKeyboardUpdates.delete(item.item_id);
    }
  }

  private attachScheduleCardPreviewInteraction(
    card: HTMLDivElement,
    meta: HTMLDivElement,
    layer: HTMLDivElement,
    visibleDates: string[],
    placement: { colIndex: number; colCount: number; leftFraction: number; widthFraction: number },
    item: PlanItem,
    schedule: { date: string; start: string; end: string; width_ratio?: number },
    resizeHandle: HTMLDivElement,
    widthHandle: HTMLDivElement | null,
    render: () => Promise<void>,
  ): void {
    card.addEventListener("keydown", event => {
      const shortcuts = this.context.plugin.settings.scheduleShortcuts ?? DEFAULT_SCHEDULE_SHORTCUTS;
      if (shortcutMatches(event, shortcuts.openDetails)) {
        event.preventDefault();
        this.selectedScheduleItemId = item.item_id;
        this.scheduleDetailOpen = true;
        void this.renderSchedule();
        return;
      }
      if (shortcutMatches(event, shortcuts.toggleDone)) {
        event.preventDefault();
        event.stopPropagation();
        this.selectedScheduleItemId = item.item_id;
        void this.togglePlanDone(item);
        return;
      }
      let axis: "day" | "time" | "resize" | null = null;
      let step = 0;
      if (shortcutMatches(event, shortcuts.moveDayPrevious)) { axis = "day"; step = -1; }
      else if (shortcutMatches(event, shortcuts.moveDayNext)) { axis = "day"; step = 1; }
      else if (shortcutMatches(event, shortcuts.moveTimeEarlier)) { axis = "time"; step = -SCHEDULE_STEP; }
      else if (shortcutMatches(event, shortcuts.moveTimeLater)) { axis = "time"; step = SCHEDULE_STEP; }
      else if (shortcutMatches(event, shortcuts.resizeShorter)) { axis = "resize"; step = -SCHEDULE_STEP; }
      else if (shortcutMatches(event, shortcuts.resizeLonger)) { axis = "resize"; step = SCHEDULE_STEP; }
      if (!axis) return;
      event.preventDefault();
      event.stopPropagation();
      this.selectedScheduleItemId = item.item_id;
      void this.nudgeScheduleItemByKeyboard(item, schedule, visibleDates, axis, step, render);
    });
    card.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".aos-schedule-time-card-actions")) return;
      const widthResizing = Boolean(widthHandle && (target === widthHandle || target?.closest(".aos-schedule-width-handle")));
      const resizing = !widthResizing && (target === resizeHandle || Boolean(target?.closest(".aos-schedule-resize-handle")));
      const dragging = !widthResizing && !resizing;
      event.stopPropagation();
      const capturedPointerId = event.pointerId;
      card.setPointerCapture(event.pointerId);

      const current = this.schedulePreviewOverrides.get(item.item_id) ?? schedule;
      const startMinutes = scheduleMinutes(current.start);
      const endMinutes = scheduleMinutes(current.end);
      const duration = Math.max(15, endMinutes - startMinutes);
      let nextDate = current.date;
      let nextStart = startMinutes;
      let nextEnd = endMinutes;
      const initialWidthRatio = item.schedule?.width_ratio ?? 1;
      let nextWidthRatio: number = initialWidthRatio;
      let frame = 0;
      let hasChanged = false;
      let active = false;
      let overlay: HTMLDivElement | null = null;
      const startX = event.clientX;
      const startY = event.clientY;
      const activationDistance = resizing || widthResizing ? 3 : 6;
      const layerRect = layer.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const dayCount = Math.max(1, visibleDates.length);
      const dayWidth = layerRect.width / dayCount;
      const pointerOffsetX = event.clientX - cardRect.left;
      const pointerOffsetY = event.clientY - cardRect.top;
      const initialHeight = cardRect.height;
      const initialWidth = cardRect.width;
      let targetDx = 0;
      let targetDy = 0;
      let targetHeight = initialHeight;
      let targetWidth = initialWidth;
      let visualDx = 0;
      let visualDy = 0;
      let visualHeight = initialHeight;
      let visualWidth = initialWidth;

      const snapWidthRatio = (rawRatio: number): number => {
        const candidates = [0.34, 0.5, 0.67, 1];
        let best = 1;
        let bestDiff = Infinity;
        for (const candidate of candidates) {
          const diff = Math.abs(rawRatio - candidate);
          if (diff < bestDiff) {
            bestDiff = diff;
            best = candidate;
          }
        }
        return best;
      };

      const ensureOverlay = (): HTMLDivElement => {
        if (overlay) return overlay;
        event.preventDefault();
        overlay = card.cloneNode(true) as HTMLDivElement;
        overlay.classList.add("is-overlay", resizing || widthResizing ? "is-resizing" : "is-dragging");
        overlay.classList.remove("is-selected");
        overlay.style.left = `${cardRect.left}px`;
        overlay.style.top = `${cardRect.top}px`;
        overlay.style.width = `${initialWidth}px`;
        overlay.style.height = `${initialHeight}px`;
        overlay.style.transform = "translate3d(0, 0, 0)";
        document.body.appendChild(overlay);
        card.classList.add("is-interaction-source");
        card.classList.add(resizing || widthResizing ? "is-resizing" : "is-dragging");
        return overlay;
      };

      const applyPreview = (): void => {
        frame = 0;
        const preview = ensureOverlay();
        visualDx += (targetDx - visualDx) * 0.36;
        visualDy += (targetDy - visualDy) * 0.36;
        visualHeight += (targetHeight - visualHeight) * 0.36;
        visualWidth += (targetWidth - visualWidth) * 0.36;
        if (Math.abs(targetDx - visualDx) < 0.35) visualDx = targetDx;
        if (Math.abs(targetDy - visualDy) < 0.35) visualDy = targetDy;
        if (Math.abs(targetHeight - visualHeight) < 0.35) visualHeight = targetHeight;
        if (Math.abs(targetWidth - visualWidth) < 0.35) visualWidth = targetWidth;
        preview.style.transform = `translate3d(${visualDx}px, ${visualDy}px, 0)`;
        preview.style.height = `${visualHeight}px`;
        preview.style.width = `${visualWidth}px`;
        const overlayMeta = preview.querySelector(".aos-schedule-time-card-meta");
        if (overlayMeta) {
          overlayMeta.textContent = widthResizing
            ? `宽度 ${Math.round(nextWidthRatio * 100)}% · 松开应用`
            : `${minutesToScheduleTime(nextStart)}-${minutesToScheduleTime(nextEnd)} · 本地预览`;
        }
        if (active && overlay && (
          Math.abs(targetDx - visualDx) > 0.35
          || Math.abs(targetDy - visualDy) > 0.35
          || Math.abs(targetHeight - visualHeight) > 0.35
          || Math.abs(targetWidth - visualWidth) > 0.35
        )) {
          frame = requestAnimationFrame(applyPreview);
        }
      };

      const scheduleFrame = (): void => {
        if (!frame) frame = requestAnimationFrame(applyPreview);
      };

      const applyFinalToCard = (): void => {
        const dayIndex = clampNumber(visibleDates.indexOf(nextDate), 0, dayCount - 1);
        const top = Math.max(0, ((nextStart - 360) / (18 * 60)) * 100);
        const height = Math.max(4.5, ((nextEnd - nextStart) / (18 * 60)) * 100);
        const dayWidthPercent = 100 / dayCount;
        const leftPercent = (dayIndex + placement.leftFraction) * dayWidthPercent;
        const effectiveWidthFraction = widthResizing ? nextWidthRatio : placement.widthFraction;
        const widthPercent = effectiveWidthFraction * dayWidthPercent;
        card.style.left = `calc(${leftPercent.toFixed(4)}% + 3px)`;
        card.style.width = `calc(${widthPercent.toFixed(4)}% - 6px)`;
        card.style.top = `${top}%`;
        card.style.height = `${height}%`;
        meta.textContent = `${minutesToScheduleTime(nextStart)}-${minutesToScheduleTime(nextEnd)} · 本地预览`;
      };

      const onMove = (moveEvent: PointerEvent): void => {
        const moved = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY);
        if (!active && moved < activationDistance) return;
        active = true;
        moveEvent.preventDefault();
        if (widthResizing) {
          const desiredWidthPx = Math.max(80, moveEvent.clientX - cardRect.left);
          nextWidthRatio = snapWidthRatio(desiredWidthPx / Math.max(1, dayWidth - 6));
          targetDx = 0;
          targetDy = 0;
          targetHeight = initialHeight;
          targetWidth = Math.max(80, nextWidthRatio * (dayWidth - 6));
          hasChanged = Math.abs(nextWidthRatio - initialWidthRatio) > 0.02;
          scheduleFrame();
          return;
        }
        if (resizing) {
          const rawMinutes = 360 + ((moveEvent.clientY - layerRect.top) / layerRect.height) * (18 * 60);
          nextEnd = clampNumber(snapMinutes(rawMinutes, SCHEDULE_STEP), nextStart + SCHEDULE_STEP, SCHEDULE_DAY_END);
        } else {
          const rawLeft = moveEvent.clientX - layerRect.left - pointerOffsetX;
          const rawTop = moveEvent.clientY - layerRect.top - pointerOffsetY;
          const dayIndex = clampNumber(Math.round(rawLeft / dayWidth), 0, dayCount - 1);
          nextDate = visibleDates[dayIndex];
          const rawMinutes = 360 + (rawTop / layerRect.height) * (18 * 60);
          nextStart = clampNumber(snapMinutes(rawMinutes, SCHEDULE_STEP), SCHEDULE_DAY_START, SCHEDULE_DAY_END - duration);
          nextEnd = nextStart + duration;
        }
        const dayIndex = clampNumber(visibleDates.indexOf(nextDate), 0, dayCount - 1);
        const topPx = ((nextStart - 360) / (18 * 60)) * layerRect.height;
        const heightPx = ((nextEnd - nextStart) / (18 * 60)) * layerRect.height;
        const targetViewportLeft = nextDate === current.date
          ? cardRect.left
          : layerRect.left + dayIndex * dayWidth + 3;
        const targetViewportTop = layerRect.top + Math.max(0, topPx);
        targetDx = targetViewportLeft - cardRect.left;
        targetDy = targetViewportTop - cardRect.top;
        targetHeight = Math.max(34, heightPx);
        targetWidth = initialWidth;
        hasChanged = nextDate !== current.date || nextStart !== startMinutes || nextEnd !== endMinutes;
        scheduleFrame();
      };

      const cleanup = (): void => {
        if (frame) cancelAnimationFrame(frame);
        overlay?.remove();
        card.classList.remove("is-dragging", "is-resizing", "is-interaction-source");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        if (this.activeGestureCleanup === cleanup) {
          this.activeGestureCleanup = null;
        }
      };

      this.activeGestureCleanup?.();
      this.activeGestureCleanup = cleanup;

      const onUp = (upEvent: PointerEvent): void => {
        if (upEvent.pointerId !== capturedPointerId) return;
        cleanup();
        this.selectedScheduleItemId = item.item_id;
        this.scheduleDetailOpen = !active && !hasChanged ? true : false;
        if (hasChanged) {
          applyFinalToCard();
          if (!widthResizing) {
            this.schedulePreviewOverrides.set(item.item_id, {
              date: nextDate,
              start: minutesToScheduleTime(nextStart),
              end: minutesToScheduleTime(nextEnd),
            });
          }
          const persistedWidth = widthResizing
            ? (nextWidthRatio >= 0.98 ? undefined : nextWidthRatio)
            : item.schedule?.width_ratio;
          void this.context.plugin.planLedger.updatePlanItem(item, {
            plan_date: nextDate,
            schedule: this.scheduleValue(nextDate, minutesToScheduleTime(nextStart), minutesToScheduleTime(nextEnd), persistedWidth),
          }).then(() => {
            this.schedulePreviewOverrides.delete(item.item_id);
            return render().then(() => this.focusSelectedScheduleCard(item.item_id));
          }).catch((error: any) => {
            this.schedulePreviewOverrides.delete(item.item_id);
            new Notice(`保存排期失败：${error instanceof Error ? error.message : String(error)}`);
            void render();
          });
        } else {
          void render().then(() => this.focusSelectedScheduleCard(item.item_id));
        }
      };

      const onCancel = (cancelEvent: PointerEvent): void => {
        if (cancelEvent.pointerId !== capturedPointerId) return;
        cleanup();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    });
  }


}
