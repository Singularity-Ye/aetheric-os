import { App, Notice } from "obsidian";
import {
  findLectureForQuestion,
  findQuestionBankTargetForLecture,
  type QuestionBankJumpTarget,
} from "../CourseArchivePolicy";
import type { ErrorCardSummary, StudyActiveTab, StudySessionState } from "../StudyProgressPolicy";
import type { QuestionBankService } from "../services/QuestionBankService";
import type { StudyProgressService } from "../services/StudyProgressService";
import { AosUI } from "../ui/AosUI";
import { CourseArchiveView } from "./CourseArchiveView";
import { ErrorRecallDeck } from "./ErrorRecallDeck";
import { QuestionBankView } from "./QuestionBankView";
import { formatLocalDate } from "./ScheduleModals";

export interface StudyPageContext {
  app: App;
  studyProgressService: StudyProgressService;
  questionBankService?: QuestionBankService;
  openFileByPath: (path: string, options?: { newTab?: boolean }) => void;
  selectFolderAndNavigate: (folderPath: string) => void;
  attachErrorCardToSchedule: (card: ErrorCardSummary, todayIso: string) => Promise<void>;
  onStudyChanged: () => void;
  onRecordHistory?: () => void;
  onSwitchToSchedule: () => void;
}

/**
 * StudyPage: Dedicated personal learning & error-review module ("研学").
 * Designed cleanly so adopters can customize `studyProfile` in settings
 * or hide the entire module via left-rail layout editing.
 */
export class StudyPage {
  private container: HTMLElement | null = null;
  private activeTab: StudyActiveTab = "error_review";
  private deck: ErrorRecallDeck | null = null;
  private bankView: QuestionBankView | null = null;
  private archiveView: CourseArchiveView | null = null;
  private pendingArchiveNotePath = "";
  private pendingQuestionJump: QuestionBankJumpTarget | null = null;

  constructor(private ctx: StudyPageContext) {}

  mount(container: HTMLElement): void {
    this.container = container;
    this.activeTab = this.ctx.studyProgressService.getStudySessionState().activeTab;
    this.render();
  }

  /** Restore StudyPage directly from a history snapshot (e.g. mouse X1/X2 back/forward). */
  restoreFromSession(session: StudySessionState): void {
    this.ctx.studyProgressService.updateStudySessionState(session, { immediate: true });
    this.activeTab = session.activeTab;
    if (this.container?.isConnected) {
      this.render();
    }
  }

  unmount(): void {
    this.deck?.unmount();
    this.deck = null;
    this.bankView?.unmount();
    this.bankView = null;
    this.archiveView?.unmount();
    this.archiveView = null;
    this.ctx.studyProgressService.flushStudySessionState();
    this.container = null;
  }

  refresh(options?: { reloadQuestionBank?: boolean }): void {
    if (!this.container?.isConnected) return;
    if (this.activeTab === "error_review" && this.deck) {
      this.deck.refresh();
      return;
    }
    if (this.activeTab === "question_bank" && this.bankView) {
      if (options?.reloadQuestionBank) {
        this.bankView.refresh();
      }
      return;
    }
    if (this.activeTab === "course_archive" && this.archiveView) {
      this.archiveView.refresh();
      return;
    }
    this.render();
  }

  private render(): void {
    const container = this.container;
    if (!container) return;
    this.deck?.unmount();
    this.deck = null;
    this.bankView?.unmount();
    this.bankView = null;
    this.archiveView?.unmount();
    this.archiveView = null;
    container.empty();

    const bankEnabled = Boolean(this.ctx.questionBankService?.isConfigured());
    const archiveEnabled = Boolean(this.ctx.studyProgressService.getStudyProfile().courseArchiveRootPath);
    if (!bankEnabled && this.activeTab === "question_bank") {
      this.activeTab = "error_review";
    }
    if (!archiveEnabled && this.activeTab === "course_archive") {
      this.activeTab = "error_review";
    }

    const todayIso = formatLocalDate(new Date());
    const page = container.createDiv({ cls: "aos-page aos-study-page" });

    const heading = page.createDiv({ cls: "aos-page-heading" });
    const headingLeft = heading.createDiv();
    headingLeft.createDiv({ cls: "aos-page-title", text: "研学 Study" });
    headingLeft.createDiv({
      cls: "aos-page-subtitle",
      text: "个人研学模块：错题间隔盲刷、冷仓真题刷题、讲义原档联动与学科四阶进度（支持在「编辑布局」隐藏或于设置更换目录）",
    });

    const tabsBar = page.createDiv({ cls: "aos-page-tabs-bar" });
    const dueCount = this.ctx.studyProgressService.getDueErrorCards(todayIso).length;
    const tabs = [
      { id: "error_review", label: dueCount > 0 ? `错题回炉 (${dueCount})` : "错题回炉", icon: "brain" },
      ...(bankEnabled ? [{ id: "question_bank", label: "真题刷题", icon: "book-open-check" }] : []),
      ...(archiveEnabled ? [{ id: "course_archive", label: "讲义原档", icon: "book-open" }] : []),
      { id: "progress", label: "学科四阶进度", icon: "graduation-cap" },
    ];
    AosUI.segmentedControl(tabsBar, {
      className: "aos-hermes-tabs--page",
      activeId: this.activeTab,
      tabs,
      onChange: tabId => {
        if (
          tabId !== "error_review"
          && tabId !== "progress"
          && tabId !== "question_bank"
          && tabId !== "course_archive"
        ) {
          return;
        }
        if (this.activeTab === tabId) return;
        this.activeTab = tabId;
        this.ctx.studyProgressService.updateStudySessionState({ activeTab: tabId }, { immediate: true });
        this.ctx.onRecordHistory?.();
        this.render();
      },
    });

    const session = this.ctx.studyProgressService.getStudySessionState();

    if (this.activeTab === "error_review") {
      const deckHost = page.createDiv({ cls: "aos-study-deck-host" });
      this.deck = new ErrorRecallDeck(this.ctx.app, this.ctx.studyProgressService, todayIso);
      this.deck.mount(deckHost, {
        initialMode: session.errorRecall.mode,
        initialSubjectFilter: session.errorRecall.subjectFilter,
        initialCardPath: session.errorRecall.currentCardPath,
        allowReturnToList: true,
        onSessionChange: patch => {
          this.ctx.studyProgressService.updateStudySessionState({ errorRecall: patch });
        },
        onRecordHistory: () => this.ctx.onRecordHistory?.(),
        onOpenNote: (path, newTab) => this.ctx.openFileByPath(path, { newTab }),
        onAttachToSchedule: card => this.ctx.attachErrorCardToSchedule(card, todayIso),
        onChanged: () => {
          this.ctx.onStudyChanged();
        },
      });
      return;
    }

    if (this.activeTab === "question_bank" && this.ctx.questionBankService) {
      const bankHost = page.createDiv({ cls: "aos-study-deck-host" });
      const jump = this.pendingQuestionJump;
      this.pendingQuestionJump = null;
      this.bankView = new QuestionBankView(this.ctx.app, this.ctx.questionBankService);
      this.bankView.mount(bankHost, {
        todayIso,
        initialSession: session.questionBank,
        pendingJump: jump,
        canJumpToLecture: archiveEnabled,
        onSessionChange: (patch, opts) => {
          this.ctx.studyProgressService.updateStudySessionState({ questionBank: patch }, opts);
        },
        onRecordHistory: () => this.ctx.onRecordHistory?.(),
        onOpenLectureForQuestion: question => {
          const lectures = this.ctx.studyProgressService.listCourseArchiveEntries();
          const hit = findLectureForQuestion(question, lectures);
          if (!hit) {
            new Notice("未在讲义原档目录下找到对应学科课程");
            return;
          }
          this.pendingArchiveNotePath = hit.path;
          this.activeTab = "course_archive";
          this.ctx.studyProgressService.updateStudySessionState(
            {
              activeTab: "course_archive",
              courseArchive: {
                selectedSubjectDir: hit.subjectDir,
                seriesFilter: hit.seriesKind,
                selectedNotePath: hit.path,
                query: "",
                readerScrollTop: 0,
              },
            },
            { immediate: true },
          );
          this.ctx.onRecordHistory?.();
          this.render();
        },
        onOpenNote: (path, newTab) => this.ctx.openFileByPath(path, { newTab }),
        onStudyChanged: () => this.ctx.onStudyChanged(),
      });
      return;
    }

    if (this.activeTab === "course_archive" && archiveEnabled) {
      const archiveHost = page.createDiv({ cls: "aos-study-deck-host" });
      const pendingPath = this.pendingArchiveNotePath;
      this.pendingArchiveNotePath = "";
      this.archiveView = new CourseArchiveView(this.ctx.app, this.ctx.studyProgressService);
      this.archiveView.mount(archiveHost, {
        initialSession: session.courseArchive,
        pendingNotePath: pendingPath || undefined,
        onSessionChange: (patch, opts) => {
          this.ctx.studyProgressService.updateStudySessionState({ courseArchive: patch }, opts);
        },
        onRecordHistory: () => this.ctx.onRecordHistory?.(),
        onPracticeLecture: async entry => {
          if (!this.ctx.questionBankService?.isConfigured()) {
            new Notice("请先配置冷仓题库路径");
            return;
          }
          const avail = await this.ctx.questionBankService.loadManifest(false);
          if (!avail.available || !avail.manifest) {
            new Notice(avail.reason || "题库暂未就绪");
            return;
          }
          const target = findQuestionBankTargetForLecture(entry, avail.manifest.banks);
          if (!target) {
            new Notice(`题库中暂无匹配「${entry.subjectDir}」的分科题库`);
            return;
          }
          this.pendingQuestionJump = target;
          this.activeTab = "question_bank";
          this.ctx.studyProgressService.updateStudySessionState(
            {
              activeTab: "question_bank",
              questionBank: {
                activeSubjectFile: target.subjectFile,
                selectedQuestionId: "",
                status: "all",
                year: "all",
                chapter: "全部",
                section: "全部",
                embeddedExamOnly: false,
                knowledgeTag: "全部",
                query: target.queryHint ?? "",
                listScrollTop: 0,
              },
            },
            { immediate: true },
          );
          this.ctx.onRecordHistory?.();
          this.render();
        },
        onOpenNote: (path, newTab) => this.ctx.openFileByPath(path, { newTab }),
      });
      return;
    }

    this.renderSubjectProgressTab(page, todayIso);
  }

  private renderSubjectProgressTab(page: HTMLElement, todayIso: string): void {
    const service = this.ctx.studyProgressService;
    const summaries = service.getSubjectStudySummaries();
    const profile = service.getStudyProfile();
    const reviewPlan = service.getDailyErrorReviewPlan(todayIso);
    const dueCount = reviewPlan.todayBatch.length;

    const totalNotes = summaries.reduce((acc, s) => acc + s.total, 0);
    const trackedNotes = summaries.reduce((acc, s) => acc + s.stage1 + s.stage2 + s.stage3 + s.stage4, 0);
    const stage34Notes = summaries.reduce((acc, s) => acc + s.stage3 + s.stage4, 0);

    const kpiGrid = page.createDiv({ cls: "aos-study-kpi-grid" });
    AosUI.metric(kpiGrid, "扫描学科文件夹", String(summaries.length), profile.studyRootPath);
    AosUI.metric(kpiGrid, "已标定四阶笔记", `${trackedNotes} / ${totalNotes}`);
    AosUI.metric(kpiGrid, "进入二刷 / 真题阶", String(stage34Notes));
    AosUI.metric(
      kpiGrid,
      "今日推荐盲刷",
      String(dueCount),
      reviewPlan.totalDueCount > dueCount ? `到期总池 ${reviewPlan.totalDueCount} 题` : undefined,
    );

    if (!summaries.length) {
      const panel = AosUI.panel(page, { title: "学科四阶推进概览" }).panelEl;
      AosUI.empty(panel, `未在「${profile.studyRootPath}」下发现子学科目录，可在插件设置调整「学科研学根目录」。`);
    } else {
      const grid = page.createDiv({ cls: "aos-study-subject-grid" });
      for (const item of summaries) {
        const panel = AosUI.panel(grid, { className: "aos-study-subject-card" }).panelEl;
        const head = panel.createDiv({ cls: "aos-study-subject-head" });
        head.createDiv({ cls: "aos-study-subject-title", text: item.subject });
        AosUI.workbenchButton(head, {
          label: "浏览",
          icon: "folder-open",
          tone: "quiet",
          title: `在「导航」中打开 ${item.folderPath}`,
          onClick: () => this.ctx.selectFolderAndNavigate(item.folderPath),
        });

        const tracked = item.stage1 + item.stage2 + item.stage3 + item.stage4;
        const denom = Math.max(item.total, 1);
        AosUI.progressBar(panel, {
          height: "md",
          segments: [
            { ratio: item.stage4 / denom, tone: "green", title: `4 真题母题过关: ${item.stage4} 篇` },
            { ratio: item.stage3 / denom, tone: "gold", title: `3 二刷错题: ${item.stage3} 篇` },
            { ratio: item.stage2 / denom, tone: "cyan", title: `2 刷完基础题: ${item.stage2} 篇` },
            { ratio: item.stage1 / denom, tone: "gold-soft", title: `1 听课过概念: ${item.stage1} 篇` },
            { ratio: item.unset / denom, tone: "muted", title: `未标定阶段: ${item.unset} 篇` },
          ],
        });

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
    AosUI.workbenchButton(footerActions, {
      label: "前往日程时间轴",
      icon: "calendar-days",
      tone: "quiet",
      onClick: () => this.ctx.onSwitchToSchedule(),
    });
  }
}
