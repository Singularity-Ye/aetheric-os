import { App, Notice } from "obsidian";
import type ScriptoriumPlugin from "../main";
import { AosUI } from "./ui/AosUI";
import type { ModuleSlotManager } from "./ModuleSlotManager";
import { AtlasPage } from "./pages/AtlasPage";
import { CollectionPage } from "./pages/CollectionPage";
import { ImageGovernancePanel } from "./pages/ImageGovernancePanel";
import { InspirationPage } from "./pages/InspirationPage";
import { IntelligencePage } from "./pages/IntelligencePage";
import { LogsPage } from "./pages/LogsPage";
import { NavigationPage } from "./pages/NavigationPage";
import { OverviewPage } from "./pages/OverviewPage";
import type { CreatePlanItemInput } from "./PlanLedgerService";
import { formatLocalDate } from "./pages/ScheduleModals";
import { SchedulePage } from "./pages/SchedulePage";
import { StudyPage } from "./pages/StudyPage";
import type { StudySessionState } from "./StudyProgressPolicy";
import { QuestionBankService } from "./services/QuestionBankService";
import { StudyProgressService } from "./services/StudyProgressService";
import { TasksPage } from "./pages/TasksPage";
import { ContextPaneView } from "./ui/ContextPaneView";
import type {
  AethericModule,
  AethericWorkspace,
  GraphScope,
  KnowledgeNodeViewModel,
  OperationArtifact,
  OperationTask,
} from "./types";
import type { ContextTab } from "./AethericShellView";

export interface ShellPageHost {
  app: App;
  plugin: ScriptoriumPlugin;
  shellView: any;
  getRootEl: () => HTMLDivElement;
  getMainPaneEl: () => HTMLDivElement;
  getModuleSlotEl?: (module: AethericModule) => HTMLDivElement;
  getContextPaneEl: () => HTMLDivElement;
  getCurrentRenderId: () => number;
  isShellActive: () => boolean;
  switchModule: (module: AethericModule, pushHistory?: boolean) => void;
  getWorkspace: () => AethericWorkspace | null;
  selectFolder: (folderPath: string, pushHistory?: boolean) => void;
  selectNode: (node: KnowledgeNodeViewModel, pushHistory?: boolean) => void;
  toNode: (path: string) => KnowledgeNodeViewModel | null;
  openNode: (node: KnowledgeNodeViewModel, options?: { newTab?: boolean }) => Promise<void>;
  openFileByPath: (path: string, options?: { newTab?: boolean }) => void;
  formatBytes: (bytes: number) => string;
  formatSnapshotTime: (value: number) => string;
  formatNextRun: (value?: string) => string;
  xWatchLabel: (xWatch: { enabled?: boolean; running?: boolean; status?: string }) => string;
  metric: (parent: HTMLElement, label: string, value: string, detail: string) => HTMLDivElement;
  actionButton: (parent: HTMLElement, label: string, action: () => void | Promise<void>) => HTMLButtonElement;
  createWorkbenchActionButton: (
    parent: HTMLElement,
    label: string,
    icon: string,
    cls?: string,
    title?: string,
  ) => HTMLButtonElement;
  contextField: (parent: HTMLElement, label: string, value: string) => void;
  openGlobalAgentDock: (prompt?: string, nodeOverride?: KnowledgeNodeViewModel | null) => Promise<boolean>;
  renderTaskList: (parent: HTMLElement, tasks: OperationTask[], mini: boolean) => void;
  renderArtifactList: (parent: HTMLElement, artifacts: readonly OperationArtifact[]) => void;
  renderMain: () => void;
  renderModeRail: () => void;
  renderNavigator: () => void;
  renderContext: () => void;
  updateIndexStatus: () => void;
  recordHistoryState: (push?: boolean) => void;
  getSelectedNode: () => KnowledgeNodeViewModel | null;
  setSelectedNode: (node: KnowledgeNodeViewModel | null) => void;
  getContextTab: () => ContextTab;
  setContextTab: (tab: ContextTab) => void;
  isContextPaneCollapsed: () => boolean;
  toggleContextPane: (force?: boolean) => void;
  setGraphScope: (scope: GraphScope) => void;
  toggleFavorite: (path: string) => void;
  openNoteEditorModal: (node?: KnowledgeNodeViewModel) => Promise<void>;
  openNoteDeleteModal: (node: KnowledgeNodeViewModel) => void;
  applyModuleSurfacePolicy: (module?: AethericModule) => void;
  updateNavigationContextToggleBtn: () => void;
  refreshIntelligence: () => Promise<void>;
  runXWatch: () => Promise<void>;
  getIntelligenceFilter: () => "attention" | "relevant" | "all";
  setIntelligenceFilter: (filter: "attention" | "relevant" | "all") => void;
  getIntelligencePlatformFilter: () => string;
  setIntelligencePlatformFilter: (platform: string) => void;
  renderIntelligence: () => void;
  markModulesDirty?: (...modules: AethericModule[]) => void;
  refreshScheduleIfActive: () => void;
  registerDomEvent: (el: any, type: any, handler: any) => void;
}

/**
 * Lazy registry & lifecycle coordinator for all workbench module pages and the
 * node context pane. Keeps AethericShellView focused on layout, routing, and events.
 */
export class ShellPageRegistry {
  public overviewPageView: OverviewPage | null = null;
  public imageGovernancePanel: ImageGovernancePanel | null = null;
  public inspirationPage: InspirationPage | null = null;
  public atlasPage: AtlasPage | null = null;
  public navigationPage: NavigationPage | null = null;
  public studyPage: StudyPage | null = null;
  public schedulePage: SchedulePage | null = null;
  public collectionPage: CollectionPage | null = null;
  public tasksPage: TasksPage | null = null;
  public intelligencePage: IntelligencePage | null = null;
  public contextPaneView: ContextPaneView | null = null;
  public studyProgressService: StudyProgressService | null = null;
  public questionBankService: QuestionBankService | null = null;

  constructor(private host: ShellPageHost) {}

  unmountInactiveMainPages(activeModule: AethericModule): void {
    if (activeModule !== "navigation") this.navigationPage?.unmount();
    if (activeModule !== "knowledge") this.atlasPage?.unmount();
  }

  onResize(): void {
    this.atlasPage?.onResize();
  }

  disposeAll(): void {
    SchedulePage.clearInteractionOverlays();
    this.overviewPageView?.unmount();
    this.overviewPageView = null;
    this.navigationPage?.destroy();
    this.navigationPage = null;
    this.contextPaneView?.unmount();
    this.contextPaneView = null;
    this.imageGovernancePanel?.unmount();
    this.imageGovernancePanel = null;
    this.inspirationPage?.attachInFlight.clear();
    this.inspirationPage?.unmount();
    this.inspirationPage = null;
    this.studyPage?.unmount();
    this.studyPage = null;
    this.atlasPage?.destroy();
    this.atlasPage = null;
    this.collectionPage?.dispose();
    this.collectionPage = null;
    this.schedulePage = null;
    this.tasksPage?.unmount();
    this.tasksPage = null;
    this.intelligencePage = null;
  }

  getStudyProgressService(): StudyProgressService {
    if (!this.studyProgressService) {
      this.studyProgressService = new StudyProgressService(this.host.app, this.host.plugin);
    }
    return this.studyProgressService;
  }

  getQuestionBankService(): QuestionBankService {
    if (!this.questionBankService) {
      this.questionBankService = new QuestionBankService(this.host.app, this.host.plugin);
    }
    return this.questionBankService;
  }

  getStudySessionSnapshot(): StudySessionState {
    return structuredClone(this.getStudyProgressService().getStudySessionState());
  }

  restoreStudySessionSnapshot(session: StudySessionState, activeModule: AethericModule): void {
    this.getStudyProgressService().updateStudySessionState(session, { immediate: true });
    if (activeModule === "study" && this.studyPage) {
      this.studyPage.restoreFromSession(session);
    }
  }

  getOverviewPage(): OverviewPage {
    if (!this.overviewPageView) {
      this.overviewPageView = new OverviewPage(this.host.app, this.host.plugin, {
        switchModule: module => this.host.switchModule(module as any),
        getWorkspace: () => this.host.getWorkspace(),
        selectFolder: folderPath => this.host.selectFolder(folderPath),
        selectNode: node => this.host.selectNode(node),
        toNode: path => this.host.toNode(path),
        openNode: (node, options) => this.host.openNode(node, options),
        openFileByPath: (path, options) => this.host.openFileByPath(path, options),
        formatBytes: bytes => this.host.formatBytes(bytes),
        openGlobalAgentDock: (prompt, initialNodePath) =>
          this.host.openGlobalAgentDock(prompt, initialNodePath ? this.host.toNode(initialNodePath) : null),
        getInspirationFiles: includeArchived => this.getInspirationPage().getInspirationFiles(includeArchived ?? false),
        dedupeInspirationFiles: files => this.getInspirationPage().dedupeInspirationFiles(files),
        renderTaskList: (parent, tasks, compact) => this.host.renderTaskList(parent, tasks, compact ?? true),
        renderImageGovernancePanel: parent => this.getImageGovernancePanel().render(parent),
      });
    }
    return this.overviewPageView;
  }

  getImageGovernancePanel(): ImageGovernancePanel {
    if (!this.imageGovernancePanel) {
      this.imageGovernancePanel = new ImageGovernancePanel({
        app: this.host.app,
        plugin: this.host.plugin,
        renderMain: () => this.host.renderMain(),
        formatBytes: bytes => this.host.formatBytes(bytes),
        formatSnapshotTime: ts => this.host.formatSnapshotTime(ts),
        metric: (parent, label, value, detail) => this.host.metric(parent, label, value, detail),
        actionButton: (parent, label, onClick) => this.host.actionButton(parent, label, onClick),
      });
    }
    return this.imageGovernancePanel;
  }

  getInspirationPage(): InspirationPage {
    if (!this.inspirationPage) {
      this.inspirationPage = new InspirationPage(this.host.app, this.host.plugin, {
        openNode: (file, options) => this.host.openNode(file, options),
        openFileByPath: (path, options) => this.host.openFileByPath(path, options),
        selectFolder: folderPath => this.host.selectFolder(folderPath),
        renderMain: () => this.host.renderMain(),
        renderModeRail: () => this.host.renderModeRail(),
        renderNavigator: () => this.host.renderNavigator(),
        renderContext: () => this.host.renderContext(),
        recordHistoryState: pushHistory => this.host.recordHistoryState(pushHistory),
        openGlobalAgentDock: (prompt, file) => this.host.openGlobalAgentDock(prompt, file),
        openScheduleCreateModal: options => this.openScheduleCreateModal(options),
        metric: (parent, label, value, detail) => this.host.metric(parent, label, value, detail),
        getSelectedNode: () => this.host.getSelectedNode(),
        setSelectedNode: node => this.host.setSelectedNode(node),
      });
    }
    return this.inspirationPage;
  }

  getAtlasPage(): AtlasPage {
    if (!this.atlasPage) {
      this.atlasPage = new AtlasPage({
        app: this.host.app,
        plugin: this.host.plugin,
        shell: this.host.shellView,
        getWorkspace: () => this.host.getWorkspace(),
        toNode: path => this.host.toNode(path),
        selectNode: (node, push) => this.host.selectNode(node, push),
        openNode: (node, options) => this.host.openNode(node, options),
        selectFolder: (folder, push) => this.host.selectFolder(folder, push),
        toggleFavorite: path => this.host.toggleFavorite(path),
        openNoteEditorModal: () => this.host.openNoteEditorModal(),
      });
    }
    return this.atlasPage;
  }

  getNavigationPage(): NavigationPage {
    if (!this.navigationPage) {
      this.navigationPage = new NavigationPage(this.host.app, this.host.plugin, {
        switchModule: module => this.host.switchModule(module as any),
        selectFolder: folderPath => this.host.selectFolder(folderPath),
        selectNode: node => this.host.selectNode(node),
        toNode: path => this.host.toNode(path),
        openNode: (node, options) => this.host.openNode(node, options),
        openNoteEditorModal: node => this.host.openNoteEditorModal(node),
        toggleFavorite: path => this.host.toggleFavorite(path),
        toggleContextPane: forceCollapse => this.host.toggleContextPane(forceCollapse),
        isContextPaneCollapsed: () => this.host.isContextPaneCollapsed(),
        getSelectedNode: () => this.host.getSelectedNode(),
        setSelectedNode: node => this.host.setSelectedNode(node),
        renderContext: () => this.host.renderContext(),
        registerDomEvent: (el, type, handler) => this.host.registerDomEvent(el, type, handler),
        studyProgressService: this.getStudyProgressService(),
      });
    }
    return this.navigationPage;
  }

  getStudyPage(): StudyPage {
    if (!this.studyPage) {
      this.studyPage = new StudyPage({
        app: this.host.app,
        studyProgressService: this.getStudyProgressService(),
        questionBankService: this.getQuestionBankService(),
        openFileByPath: (path, options) => this.host.openFileByPath(path, options),
        selectFolderAndNavigate: folderPath => {
          this.host.selectFolder(folderPath);
          this.host.switchModule("navigation");
        },
        attachErrorCardToSchedule: async (card, todayIso) => {
          const existing = await this.host.plugin.planLedger.findPlanItemBySource(card.path);
          if (existing) {
            new Notice(existing.status === "done" ? "该错题已对应一条完成计划" : "该错题已在日程候选任务中");
            return;
          }
          await this.host.plugin.planLedger.createPlanItem({
            title: `错题复盘｜${card.title}`,
            kind: "micro_task",
            date: todayIso,
            scheduled: false,
            start: "09:00",
            end: "10:00",
            sourceNotePath: card.path,
          });
          new Notice("已加入日程候选任务");
          this.host.refreshScheduleIfActive();
        },
        onStudyChanged: () => {
          this.host.updateIndexStatus();
          this.host.markModulesDirty?.("overview", "schedule");
          this.host.refreshScheduleIfActive();
        },
        onRecordHistory: () => this.host.recordHistoryState(true),
        onSwitchToSchedule: () => this.host.switchModule("schedule"),
      });
    }
    return this.studyPage;
  }

  getSchedulePage(): SchedulePage {
    if (!this.schedulePage) {
      const insp = this.getInspirationPage();
      this.schedulePage = new SchedulePage({
        plugin: this.host.plugin,
        app: this.host.app,
        mainPane: this.host.getModuleSlotEl?.("schedule") ?? this.host.getMainPaneEl(),
        openFileByPath: (path, options) => this.host.openFileByPath(path, options),
        openNode: file => this.host.openNode(file),
        getInspirationFiles: includeArchived => insp.getInspirationFiles(includeArchived),
        inspirationAttachInFlight: insp.attachInFlight,
        inspirationDate: file => insp.inspirationDate(file),
        inspirationValue: file => insp.inspirationValue(file),
        frontmatterText: (file, key) => {
          const value = file.frontmatter[key];
          return typeof value === "string" || typeof value === "number" ? String(value) : "";
        },
        toNode: path => this.host.toNode(path),
        studyProgressService: this.getStudyProgressService(),
      });
    }
    return this.schedulePage;
  }

  openScheduleCreateModal(defaults: Partial<CreatePlanItemInput> = {}): void {
    this.getSchedulePage().openScheduleCreateModal(defaults);
  }

  renderLogsPage(): void {
    const logsPage = new LogsPage({
      plugin: this.host.plugin,
      metric: (parent, label, value, detail) => this.host.metric(parent, label, value, detail),
    });
    const hostEl = this.host.getModuleSlotEl?.("logs") ?? this.host.getMainPaneEl();
    hostEl.empty();
    logsPage.mount(hostEl);
  }

  renderCollection(): void {
    if (!this.collectionPage) {
      this.collectionPage = new CollectionPage({
        plugin: this.host.plugin,
        app: this.host.app,
        mainPane: this.host.getModuleSlotEl?.("collection") ?? this.host.getMainPaneEl(),
        isShellActive: () => this.host.isShellActive(),
        getCurrentRenderId: () => this.host.getCurrentRenderId(),
        metric: (parent, label, value, detail) => this.host.metric(parent, label, value, detail),
        actionButton: (parent, text, onClick) => this.host.actionButton(parent, text, onClick),
        formatSnapshotTime: timestamp => this.host.formatSnapshotTime(timestamp || 0),
        formatNextRun: isoStr => this.host.formatNextRun(isoStr || undefined),
        xWatchLabel: xWatch => this.host.xWatchLabel(xWatch),
        renderTaskList: (parent, tasks, mini) => this.host.renderTaskList(parent, tasks, mini),
        renderArtifactList: (parent, artifacts) => this.host.renderArtifactList(parent, artifacts),
        runXWatch: () => this.host.runXWatch(),
      });
    }
    this.collectionPage.mount();
  }

  renderTasks(): void {
    if (!this.tasksPage) {
      this.tasksPage = new TasksPage({
        plugin: this.host.plugin,
        metric: (parent, label, value, detail) => this.host.metric(parent, label, value, detail),
        renderTaskList: (parent, tasks, mini) => this.host.renderTaskList(parent, tasks, mini),
        renderArtifactList: (parent, artifacts) => this.host.renderArtifactList(parent, artifacts),
      });
    }
    this.tasksPage.mount(this.host.getModuleSlotEl?.("tasks") ?? this.host.getMainPaneEl());
  }

  renderIntelligence(): void {
    const mainPane = this.host.getModuleSlotEl?.("intelligence") ?? this.host.getMainPaneEl();
    mainPane.empty();
    if (!this.intelligencePage) {
      this.intelligencePage = new IntelligencePage({
        plugin: this.host.plugin,
        metric: (parent, label, value, detail) => this.host.metric(parent, label, value, detail),
        actionButton: (parent, text, onClick) => this.host.actionButton(parent, text, onClick),
        formatSnapshotTime: timestamp => this.host.formatSnapshotTime(timestamp),
        xWatchLabel: xWatch => this.host.xWatchLabel(xWatch),
        refreshIntelligence: () => this.host.refreshIntelligence(),
        runXWatch: () => this.host.runXWatch(),
        openFileByPath: (path, options) => this.host.openFileByPath(path, options),
        getFilter: () => this.host.getIntelligenceFilter(),
        setFilter: f => this.host.setIntelligenceFilter(f),
        getPlatformFilter: () => this.host.getIntelligencePlatformFilter(),
        setPlatformFilter: p => this.host.setIntelligencePlatformFilter(p),
        rerender: () => this.host.renderIntelligence(),
      });
    }
    this.intelligencePage.mount(mainPane);
  }

  getContextPaneView(): ContextPaneView {
    if (!this.contextPaneView) {
      this.contextPaneView = new ContextPaneView({
        app: this.host.app,
        plugin: this.host.plugin,
        getSelectedNode: () => this.host.getSelectedNode(),
        setSelectedNode: node => this.host.setSelectedNode(node),
        getContextTab: () => this.host.getContextTab(),
        setContextTab: tab => this.host.setContextTab(tab),
        isCollapsed: () => this.host.isContextPaneCollapsed(),
        toggleCollapsed: force => this.host.toggleContextPane(force),
        openNode: (node, options) => this.host.openNode(node, options),
        selectNode: node => this.host.selectNode(node),
        selectFolder: folder => this.host.selectFolder(folder),
        switchModule: module => this.host.switchModule(module),
        setGraphScope: scope => this.host.setGraphScope(scope),
        toggleFavorite: path => this.host.toggleFavorite(path),
        formatBytes: bytes => this.host.formatBytes(bytes),
        openNoteEditorModal: node => this.host.openNoteEditorModal(node),
        openNoteDeleteModal: node => this.host.openNoteDeleteModal(node),
        openPermanentDeleteModal: node => this.getInspirationPage().openPermanentDeleteModal(node),
        restoreInspirationFromRecycleBin: node => this.getInspirationPage().restoreInspirationFromRecycleBin(node),
        isInspirationRecycleBinPath: path => this.getInspirationPage().isInspirationRecycleBinPath(path),
        createWorkbenchActionButton: (parent, text, icon, variant, hint) =>
          this.host.createWorkbenchActionButton(parent, text, icon, variant, hint),
        contextField: (parent, label, value) => this.host.contextField(parent, label, value),
        toNode: path => this.host.toNode(path),
        recordHistoryState: push => this.host.recordHistoryState(push),
        applyModuleSurfacePolicy: module => this.host.applyModuleSurfacePolicy(module),
        studyProgressService: this.getStudyProgressService(),
        onStudyStageChanged: () => {
          this.navigationPage?.refresh();
        },
      });
    }
    return this.contextPaneView;
  }

  getDueErrorReviewCount(): number {
    if (!this.host.plugin.indexService.isReady()) return 0;
    const todayIso = formatLocalDate(new Date());
    return this.getStudyProgressService().getTodayErrorProgress(todayIso).dueCount;
  }

  renderModuleMain(
    module: AethericModule,
    mainPane: HTMLDivElement,
    slotManager: ModuleSlotManager,
    forceRefresh: boolean,
    renderSchedule: () => Promise<void>,
    bumpRenderId: () => void,
  ): void {
    const { slot, isMounted, isDirty } = slotManager.activate(mainPane, module, () => {
      this.schedulePage?.clearScheduleInteractionOverlays();
    });

    if (module === "knowledge") {
      this.unmountInactiveMainPages(module);
      slotManager.clearDirty(module);
      bumpRenderId();
      slot.empty();
      const state = this.host.plugin.store.getSnapshot();
      const folderPath = state.selectedFolderPath || this.host.getWorkspace()?.rootPaths[0] || "";
      this.getAtlasPage().mount(slot, folderPath);
      slotManager.markMounted(module);
      slotManager.restoreScroll(mainPane, module);
      return;
    }

    if (module === "navigation") {
      this.unmountInactiveMainPages(module);
      slotManager.clearDirty(module);
      this.getNavigationPage().mount(slot);
      slotManager.markMounted(module);
      return;
    }

    if (!forceRefresh && isMounted && !isDirty) {
      this.unmountInactiveMainPages(module);
      slotManager.restoreScroll(mainPane, module);
      return;
    }

    slotManager.clearDirty(module);
    this.unmountInactiveMainPages(module);

    if (module === "overview") {
      this.getOverviewPage().mount(slot);
      slotManager.markMounted("overview");
      if (!forceRefresh) slotManager.restoreScroll(mainPane, "overview");
      return;
    }

    if (module === "study") {
      if (!forceRefresh && isMounted && this.studyPage) {
        this.studyPage.refresh();
      } else {
        this.getStudyPage().mount(slot);
      }
      slotManager.markMounted("study");
      if (!forceRefresh) slotManager.restoreScroll(mainPane, "study");
      return;
    }

    if (module === "schedule") void renderSchedule();
    else if (module === "collection") this.renderCollection();
    else if (module === "tasks") this.renderTasks();
    else if (module === "intelligence") this.renderIntelligence();
    else if (module === "inspiration") this.getInspirationPage().mount(slot);
    else if (module === "logs") this.renderLogsPage();
    else this.renderPlannedModule(module, slot);

    slotManager.markMounted(module);
    if (!forceRefresh) slotManager.restoreScroll(mainPane, module);
  }

  private renderPlannedModule(module: AethericModule, slot: HTMLDivElement): void {
    const meta: Record<string, [string, string]> = {
      collection: ["采集 · Ingest Engine", "通过标准 Daemon REST 接口执行多平台内容摄取与维护。"],
      tasks: ["任务 Tasks", "统一消费 Daemon 的真实任务快照；未提供的审批状态保持为空。"],
      intelligence: ["情报 Intelligence", "读取 X Watch 与情报雷达的真实分类结果。"],
      inspiration: ["灵感 Inspiration", "读取微信想法收件箱中的真实灵感笔记。"],
      knowledge: ["工作台图谱 Aetheric Graph", "以当前工作域节点为主镜头的关系图谱；收件箱地图作为独立镜头。"],
      study: ["研学 Study", "个人研学与错题盲刷工作台。"],
      overview: ["总览", ""], navigation: ["导航", ""], logs: ["日志", ""],
    };
    const [title, detail] = meta[module] ?? [module, ""];
    slot.empty();
    const page = slot.createDiv({ cls: "aos-page aos-planned-page" });
    page.createDiv({ cls: "aos-page-title", text: title });
    AosUI.emptyState(page, detail);
    page.createDiv({ cls: "aos-action-row" });
  }
}
