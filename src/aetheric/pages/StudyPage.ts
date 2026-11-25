import { App, Notice, setIcon } from "obsidian";
import type { ErrorCardSummary } from "../StudyProgressPolicy";
import type { StudyProgressService } from "../services/StudyProgressService";
import { AosUI } from "../ui/AosUI";
import { ErrorRecallDeck } from "./ErrorRecallDeck";
import { formatLocalDate } from "./ScheduleModals";

export interface StudyPageContext {
  app: App;
  studyProgressService: StudyProgressService;
  openFileByPath: (path: string, options?: { newTab?: boolean }) => void;
  selectFolderAndNavigate: (folderPath: string) => void;
  attachErrorCardToSchedule: (card: ErrorCardSummary, todayIso: string) => Promise<void>;
  onStudyChanged: () => void;
  onSwitchToSchedule: () => void;
}

/**
 * StudyPage: Dedicated personal learning & error-review module ("研学").
 * Designed cleanly so adopters can customize `studyProfile` in settings
 * or hide the entire module via left-rail layout editing.
 */
export class StudyPage {
  private container: HTMLElement | null = null;
  private activeTab: "error_review" | "progress" = "error_review";
  private deck: ErrorRecallDeck | null = null;

  constructor(private ctx: StudyPageContext) {}

  mount(container: HTMLElement): void {
    this.container = container;
    this.render();
  }

  unmount(): void {
    this.deck?.unmount();
    this.deck = null;
    this.container = null;
  }

  refresh(): void {
    if (!this.container?.isConnected) return;
    if (this.activeTab === "error_review" && this.deck) {
      this.deck.refresh();
      return;
    }
    this.render();
  }

  private render(): void {
    const container = this.container;
    if (!container) return;
    this.deck?.unmount();
    this.deck = null;
    container.empty();

    const todayIso = formatLocalDate(new Date());
    const page = container.createDiv({ cls: "aos-page aos-study-page" });

    const heading = page.createDiv({ cls: "aos-page-heading" });
    const headingLeft = heading.createDiv();
    headingLeft.createDiv({ cls: "aos-page-title", text: "研学 Study" });
    headingLeft.createDiv({
      cls: "aos-page-subtitle",
      text: "个人研学模块：错题间隔盲刷、高频薄弱考点聚合与学科四阶进度（支持在「编辑布局」隐藏或于设置更换目录）",
    });

    const headingActions = heading.createDiv({ cls: "aos-page-heading-actions" });
    const dueCount = this.ctx.studyProgressService.getDueErrorCards(todayIso).length;
    AosUI.segmentedControl(headingActions, {
      activeId: this.activeTab,
      tabs: [
        { id: "error_review", label: dueCount > 0 ? `错题回炉 (${dueCount})` : "错题回炉", icon: "brain" },
        { id: "progress", label: "学科四阶进度", icon: "graduation-cap" },
      ],
      onChange: tabId => {
        if (tabId !== "error_review" && tabId !== "progress") return;
        if (this.activeTab === tabId) return;
        this.activeTab = tabId;
        this.render();
      },
    });

    if (this.activeTab === "error_review") {
      const deckHost = page.createDiv({ cls: "aos-study-deck-host" });
      this.deck = new ErrorRecallDeck(this.ctx.app, this.ctx.studyProgressService, todayIso);
      this.deck.mount(deckHost, {
        initialMode: "list",
        allowReturnToList: true,
        onOpenNote: (path, newTab) => this.ctx.openFileByPath(path, { newTab }),
        onAttachToSchedule: card => this.ctx.attachErrorCardToSchedule(card, todayIso),
        onChanged: () => {
          this.ctx.onStudyChanged();
        },
      });
      return;
    }

    this.renderSubjectProgressTab(page, todayIso);
  }

  private renderSubjectProgressTab(page: HTMLElement, todayIso: string): void {
    const service = this.ctx.studyProgressService;
    const summaries = service.getSubjectStudySummaries();
    const profile = service.getStudyProfile();
    const dueCount = service.getDueErrorCards(todayIso).length;

    const totalNotes = summaries.reduce((acc, s) => acc + s.total, 0);
    const trackedNotes = summaries.reduce((acc, s) => acc + s.stage1 + s.stage2 + s.stage3 + s.stage4, 0);
    const stage34Notes = summaries.reduce((acc, s) => acc + s.stage3 + s.stage4, 0);

    const kpiGrid = page.createDiv({ cls: "aos-study-kpi-grid" });
    AosUI.metric(kpiGrid, "扫描学科文件夹", String(summaries.length), profile.studyRootPath);
    AosUI.metric(kpiGrid, "已标定四阶笔记", `${trackedNotes} / ${totalNotes}`);
    AosUI.metric(kpiGrid, "进入二刷 / 真题阶", String(stage34Notes));
    AosUI.metric(kpiGrid, "今日到期错题", String(dueCount));

    if (!summaries.length) {
      const panel = AosUI.panel(page, { title: "学科四阶推进概览" }).panelEl;
      AosUI.empty(panel, `未在「${profile.studyRootPath}」下发现子学科目录，可在插件设置调整「学科研学根目录」。`);
    } else {
      const grid = page.createDiv({ cls: "aos-study-subject-grid" });
      for (const item of summaries) {
        const panel = AosUI.panel(grid, { className: "aos-study-subject-card" }).panelEl;
        const head = panel.createDiv({ cls: "aos-study-subject-head" });
        head.createDiv({ cls: "aos-study-subject-title", text: item.subject });
        const navBtn = head.createEl("button", {
          type: "button",
          cls: "aos-workbench-action is-quiet",
          attr: { title: `在「导航」中打开 ${item.folderPath}` },
        });
        const ico = navBtn.createSpan({ cls: "aos-workbench-action-icon" });
        setIcon(ico, "folder-open");
        navBtn.createSpan({ cls: "aos-workbench-action-label", text: "浏览" });
        navBtn.addEventListener("click", () => this.ctx.selectFolderAndNavigate(item.folderPath));

        const tracked = item.stage1 + item.stage2 + item.stage3 + item.stage4;
        const bar = panel.createDiv({ cls: "aos-study-stage-bar" });
        const denom = Math.max(item.total, 1);
        const addSeg = (count: number, cls: string, label: string): void => {
          if (count <= 0) return;
          const seg = bar.createDiv({ cls: `aos-study-stage-seg ${cls}`, attr: { title: `${label}: ${count} 篇` } });
          seg.style.width = `${(count / denom) * 100}%`;
        };
        addSeg(item.stage4, "is-s4", "4 真题母题过关");
        addSeg(item.stage3, "is-s3", "3 二刷错题");
        addSeg(item.stage2, "is-s2", "2 刷完基础题");
        addSeg(item.stage1, "is-s1", "1 听课过概念");
        addSeg(item.unset, "is-unset", "未标定阶段");

        const legend = panel.createDiv({ cls: "aos-study-subject-legend" });
        legend.createSpan({ text: `共 ${item.total} 篇 · 已追踪 ${tracked} 篇` });
        legend.createSpan({
          text: `1听(${item.stage1}) · 2刷(${item.stage2}) · 3复(${item.stage3}) · 4真(${item.stage4})`,
        });
      }
    }

    const configPanel = AosUI.panel(page, {
      title: "开源解耦与个人预设边界",
      note: `当前扫描目录「${profile.studyRootPath}」，聚合薄弱考点时自动忽略 ${profile.excludedHubNames.length} 个枢纽/索引页；可在 Obsidian「设置 → Scriptorium」修改，或点击左侧「编辑布局」隐藏整个研学模块。`,
    }).panelEl;
    const footerActions = configPanel.createDiv({ cls: "aos-study-config-actions" });
    const jumpScheduleBtn = footerActions.createEl("button", {
      type: "button",
      cls: "aos-workbench-action is-quiet",
    });
    setIcon(jumpScheduleBtn.createSpan({ cls: "aos-workbench-action-icon" }), "calendar-days");
    jumpScheduleBtn.createSpan({ cls: "aos-workbench-action-label", text: "前往日程时间轴" });
    jumpScheduleBtn.addEventListener("click", () => this.ctx.onSwitchToSchedule());
  }
}
