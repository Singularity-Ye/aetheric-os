import {
  ItemView,
  Notice,
  TFile,
  TFolder,
  WorkspaceLeaf,
  normalizePath,
  setIcon,
} from "obsidian";
import ScriptoriumPlugin from "../main";
import { CompatAdapter } from "./CompatAdapter";
import { InspirationPage } from "./pages/InspirationPage";
import { LogDock } from "./LogDock";
import type { CreatePlanItemInput } from "./PlanLedgerService";
import { OverviewPage } from "./pages/OverviewPage";
import { AethericDiagnosticsModal } from "./pages/AethericDiagnosticsModal";
import { NavigationPage } from "./pages/NavigationPage";
import { AtlasPage } from "./pages/AtlasPage";
import { ContextPaneView } from "./ui/ContextPaneView";
import { ImageGovernancePanel } from "./pages/ImageGovernancePanel";
import { LogsPage } from "./pages/LogsPage";
import { FolderSuggestModal } from "./pages/NoteActionModals";
import { renderArtifactList, renderTaskList } from "./ui/OperationTaskViews";
import { TasksPage } from "./pages/TasksPage";
import { IntelligencePage } from "./pages/IntelligencePage";
import { CollectionPage } from "./pages/CollectionPage";
import { SchedulePage } from "./pages/SchedulePage";
import { NavigatorView } from "./ui/NavigatorView";
import { TopBarView } from "./ui/TopBarView";
import { MODULES, ModeRailView } from "./ui/ModeRailView";
import { NoteVaultActions } from "./ui/NoteVaultActions";
import { StudyProgressService } from "./services/StudyProgressService";
import { StudyPage } from "./pages/StudyPage";
import { formatLocalDate } from "./pages/ScheduleModals";
import { moduleUsesContextPane } from "./ModuleSurfacePolicy";
import {
  MODULE_SHORTCUT_IDS,
  normalizeWorkspaceShortcuts,
  shortcutMatches,
} from "./WorkspaceKeymap";
import type {
  AethericShellHistoryHost,
  AethericShellHistorySnapshot,
} from "./NavigationHistoryService";
import {
  AethericModule,
  AethericWorkspace,
  GraphScope,
  KnowledgeNodeViewModel,
  OperationArtifact,
  OperationTask,
} from "./types";

export const AETHERIC_SHELL_VIEW = "aetheric-os-shell-view";

// Coalesce Obsidian's create/modify/metadata burst before replacing the graph
// host; otherwise every low-level event restarts a settled simulation.
const KNOWLEDGE_GRAPH_REFRESH_DEBOUNCE_MS = 180;

export type ContextTab = "overview" | "outline" | "relations" | "preview";

export class AethericShellView extends ItemView implements AethericShellHistoryHost {
  private root!: HTMLDivElement;
  private modeRail!: HTMLDivElement;
  private navigator!: HTMLDivElement;
  private mainPane!: HTMLDivElement;
  private contextPane!: HTMLDivElement;
  private contextPaneCollapsed = false;
  private indexStatus!: HTMLSpanElement;
  private topBarView: TopBarView | null = null;
  private modeRailView: ModeRailView | null = null;
  private noteActions: NoteVaultActions | null = null;
  private logDock: LogDock | null = null;
  private unsubscribeIndex: (() => void) | null = null;
  private unsubscribeHamasxiang: (() => void) | null = null;
  private unsubscribeImageGovernance: (() => void) | null = null;
  private unsubscribeAnalytics: (() => void) | null = null;
  private intelligenceFilter: "attention" | "relevant" | "all" = "attention";
  private intelligencePlatformFilter = "all";

  private contextTab: ContextTab = "overview";
  private collectionTab = "dashboard";
  private selectedNode: KnowledgeNodeViewModel | null = null;
  private lastSelectedTargetPath: string | null = null;
  private graphScope: GraphScope = "current-workspace";
  /** Physical folder shared by the directory map and relationship projection. */
  private graphFolderPath: string | undefined;
  /** Latest real Markdown context, independent from the shell's stale selection store. */
  private activeDocumentFolderPath: string | undefined;
  private atlasPage: AtlasPage | null = null;
  private collectionPage: CollectionPage | null = null;
  private schedulePage: SchedulePage | null = null;
  private tasksPage: TasksPage | null = null;
  private intelligencePage: IntelligencePage | null = null;
  private navigatorView: NavigatorView | null = null;
  private knowledgeGraphRefreshTimer: number | null = null;
  private deferredSurfaceRefresh = {
    navigator: false,
    main: false,
    context: false,
  };
  private currentRenderId = 0;
  private overviewPageView: OverviewPage | null = null;
  private contextPaneView: ContextPaneView | null = null;
  private imageGovernancePanel: ImageGovernancePanel | null = null;
  private navigationPage: NavigationPage | null = null;
  private inspirationPage: InspirationPage | null = null;
  private studyPage: StudyPage | null = null;
  private studyProgressService: StudyProgressService | null = null;
  private get inspirationRecycleOpen(): boolean {
    return this.getInspirationPage().isRecycleOpen;
  }
  private set inspirationRecycleOpen(value: boolean) {
    this.getInspirationPage().isRecycleOpen = value;
  }
  private get inspirationAttachInFlight(): Set<string> {
    return this.getInspirationPage().attachInFlight;
  }

  constructor(leaf: WorkspaceLeaf, private plugin: ScriptoriumPlugin) {
    super(leaf);
      }

  getViewType(): string {
    return AETHERIC_SHELL_VIEW;
  }

  getDisplayText(): string {
    return this.plugin.settings.workbenchTitle || "Aetheric OS";
  }

  getIcon(): string {
    return "sparkles";
  }

  showImageGovernanceCandidates(): void {
    this.getImageGovernancePanel().showCandidates();
    if (this.plugin.store.getSnapshot().activeModule === "overview") this.renderMain();
    else this.switchModule("overview");
  }

  async onOpen(): Promise<void> {
    this.contentEl.empty();
    this.contentEl.addClass("aos-view-content");
    this.root = this.contentEl.createDiv({ cls: "aos-shell" });
    // Obsidian renders `aria-label` as its own dark tooltip while the browser
    // renders `title` as a second native bubble. Older controls sometimes set
    // both. Keep the accessible Obsidian layer and suppress only the duplicate
    // native title before its hover delay can fire.
    this.root.addEventListener("pointerover", event => {
      const target = event.target instanceof Element
        ? event.target.closest<HTMLElement>("[aria-label][title]")
        : null;
      if (target && this.root.contains(target)) target.removeAttribute("title");
    }, true);
    this.renderTopBar();

    const workArea = this.root.createDiv({ cls: "aos-work-area" });
    this.modeRail = workArea.createDiv({ cls: "aos-mode-rail" });
    this.navigator = workArea.createDiv({ cls: "aos-navigator" });
    this.mainPane = workArea.createDiv({ cls: "aos-main-pane" });
    this.contextPane = workArea.createDiv({ cls: "aos-context-pane" });

    const startState = this.plugin.store.getSnapshot();
    if (startState.selectedFilePath) {
      this.selectedNode = this.toNode(startState.selectedFilePath);
    }
    this.captureActiveDocumentFolder(this.app.workspace.getActiveFile());

    this.logDock = new LogDock(this.root, this.plugin.logBus, {
      getState: () => this.plugin.store.getSnapshot(),
      onStateChange: patch => {
        const state = this.plugin.store.getSnapshot();
        this.plugin.store.patch({ logDock: { ...state.logDock, ...patch } });
      },
      onOpenDiagnostics: () => this.openDiagnosticsModal(),
      onToggleDevTools: () => CompatAdapter.toggleDevTools(this.app),
    });

    this.applyPanelWidths();
    this.renderModeRail();
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
    this.registerDomEvent(document, "keydown", event => this.handleShellShortcut(event as KeyboardEvent), true);
    this.plugin.navigationHistory.registerShell(this);
    this.recordHistoryState(true);

    this.unsubscribeIndex = this.plugin.indexService.subscribe(change => {
      const state = this.plugin.store.getSnapshot();
      if (state.selectedFilePath && (change.structureChanged || change.contentChanged)) {
        this.selectedNode = this.toNode(state.selectedFilePath);
      }
      const navigatorChanged = change.structureChanged;
      const listChanged = state.activeModule === "navigation" && (change.structureChanged || change.contentChanged);
      const mainChanged = (state.activeModule === "overview" && (change.structureChanged || change.contentChanged))
        || (state.activeModule === "study" && (change.structureChanged || change.contentChanged || change.relationsChanged))
        || (state.activeModule === "knowledge" && (change.structureChanged || change.contentChanged || change.relationsChanged));
      const contextChanged = state.activeModule === "navigation"
        && (change.structureChanged || change.contentChanged || (change.relationsChanged && this.contextTab === "relations"));
      if (!this.isShellActive()) {
        this.deferSurfaceRefresh({
          navigator: navigatorChanged,
          main: mainChanged,
          context: contextChanged,
        });
        return;
      }
      this.updateIndexStatus();
      if (navigatorChanged) this.renderNavigator();
      if (state.activeModule === "overview" && mainChanged) this.renderOverview();
      if (state.activeModule === "study" && mainChanged) this.studyPage?.refresh();
      if (state.activeModule === "knowledge" && mainChanged) this.scheduleKnowledgeGraphRefresh();
      if (contextChanged) this.renderContext();
    });
    this.unsubscribeHamasxiang = this.plugin.hamasxiangAdapter.subscribe(() => {
      const module = this.plugin.store.getSnapshot().activeModule;
      if (module === "tasks") {
        this.tasksPage?.onDaemonUpdate?.();
        return;
      }
      if (!["overview", "collection", "intelligence", "inspiration", "logs"].includes(module)) return;
      if (!this.isShellActive()) {
        this.deferSurfaceRefresh({ main: true });
        return;
      }
      this.renderMain();
    });
    this.unsubscribeImageGovernance = this.plugin.imageGovernance.subscribe(() => {
      if (this.plugin.store.getSnapshot().activeModule !== "overview") return;
      if (!this.isShellActive()) {
        this.deferSurfaceRefresh({ main: true });
        return;
      }
      this.renderOverview();
    });

    this.updateIndexStatus();
    this.plugin.logBus.append("success", "shell.lifecycle", "Aetheric OS Shell 已就绪");
  }

  async onClose(): Promise<void> {
    this.plugin.navigationHistory.unregisterShell(this);
    SchedulePage.clearInteractionOverlays();
    this.overviewPageView?.unmount();
    this.overviewPageView = null;
    this.navigationPage?.destroy();
    this.navigationPage = null;
    this.contextPaneView?.unmount();
    this.contextPaneView = null;
    this.imageGovernancePanel?.unmount();
    this.imageGovernancePanel = null;
    this.currentRenderId += 1;
    this.cancelKnowledgeGraphRefresh();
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
    this.topBarView = null;
    this.modeRailView = null;
    this.noteActions = null;
    this.navigatorView = null;
    this.logDock?.destroy();
    this.logDock = null;
    this.unsubscribeIndex?.();
    this.unsubscribeIndex = null;
    this.unsubscribeHamasxiang?.();
    this.unsubscribeHamasxiang = null;
    this.unsubscribeImageGovernance?.();
    this.unsubscribeImageGovernance = null;
    this.unsubscribeAnalytics?.();
    this.unsubscribeAnalytics = null;
    this.contentEl.removeClass("aos-view-content");
  }

  onResize(): void {
    super.onResize();
    this.atlasPage?.onResize();
  }

  getSelectedNodePath(): string | null {
    return this.selectedNode?.path ?? this.plugin.store.getSnapshot().selectedFilePath;
  }

  /** Return the most recently interacted file or folder path for Ctrl+Shift+C copy. */
  getSelectedCopyPath(): string | null {
    return (
      this.lastSelectedTargetPath ??
      this.selectedNode?.path ??
      this.plugin.store.getSnapshot().selectedFilePath ??
      this.plugin.store.getSnapshot().selectedFolderPath ??
      null
    );
  }

  getSelectedNode(): KnowledgeNodeViewModel | null {
    return this.selectedNode;
  }

  isContextPaneCollapsed(): boolean {
    return this.contextPaneCollapsed;
  }

  toggleContextPane(force?: boolean): void {
    this.contextPaneCollapsed = force !== undefined ? force : !this.contextPaneCollapsed;
    this.renderContext();
    this.updateNavigationContextToggleBtn();
    setTimeout(() => {
      this.atlasPage?.onResize();
    }, 200);
  }

  /** Receive Obsidian's real file-open context instead of guessing from the
   * shell's last selected node. Only a current-folder lens follows it; broad
   * workspace/Vault scopes remain explicit user choices. */
  handleActiveDocument(file: TFile | null): void {
    const nextFolder = this.captureActiveDocumentFolder(file);
    if (!nextFolder || this.plugin.store.getSnapshot().activeModule !== "knowledge") return;
    this.atlasPage?.refresh();
  }

  /**
   * Obsidian keeps inactive leaves mounted. Background index, crawler and
   * file-open events must therefore update state without repainting a hidden
   * workbench. The queued surfaces are refreshed once when the user returns.
   */
  handleShellActivated(): void {
    if (!this.isShellActive()) return;
    const activationStartedAt = performance.now();
    const pending = this.deferredSurfaceRefresh;
    this.deferredSurfaceRefresh = { navigator: false, main: false, context: false };
    const activeModule = this.plugin.store.getSnapshot().activeModule;
    const dirtySurfaces = (["navigator", "main", "context"] as const)
      .filter(surface => pending[surface]);
    this.updateIndexStatus();
    if (pending.navigator) this.renderNavigator();
    if (pending.main) this.renderMain();
    if (pending.context) this.renderContext();
    const syncMs = performance.now() - activationStartedAt;

    // Log only after two animation frames so the log dock's own DOM update is
    // excluded from the synchronous refresh measurement and the first paint.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (!this.contentEl.isConnected) return;
        try {
          const twoFrameMs = performance.now() - activationStartedAt;
          const dirtyLabel = dirtySurfaces.length > 0 ? dirtySurfaces.join(",") : "none";
          this.plugin.logBus.append(
            "info",
            "shell.activate",
            `模块 ${activeModule} · dirty ${dirtyLabel} · sync ${syncMs.toFixed(1)}ms · two-frame ${twoFrameMs.toFixed(1)}ms`,
            Math.round(twoFrameMs),
          );
        } catch {
          // Telemetry must never interfere with normal workbench activation.
        }
      });
    });
  }

  private isShellActive(): boolean {
    return this.app.workspace.getMostRecentLeaf() === this.leaf;
  }

  private deferSurfaceRefresh(patch: Partial<typeof this.deferredSurfaceRefresh>): void {
    this.deferredSurfaceRefresh.navigator ||= patch.navigator === true;
    this.deferredSurfaceRefresh.main ||= patch.main === true;
    this.deferredSurfaceRefresh.context ||= patch.context === true;
  }

  private captureActiveDocumentFolder(file: TFile | null): string | undefined {
    if (!file || file.extension.toLowerCase() !== "md" || !file.parent) return undefined;
    const workspace = this.getWorkspace();
    if (!workspace || !this.isPathWithinWorkspace(file.path, workspace.rootPaths)) return undefined;
    const folderPath = normalizePath(file.parent.path);
    this.activeDocumentFolderPath = folderPath;
    return folderPath;
  }

  private isPathWithinWorkspace(path: string, roots: readonly string[]): boolean {
    if (!roots || !roots.length) return true;
    return roots.some(root => path === root || path.startsWith(root + "/"));
  }

  getNavigationLeaf(): WorkspaceLeaf | null {
    return this.leaf;
  }

  getNavigationSnapshot(): AethericShellHistorySnapshot {
    const state = this.plugin.store.getSnapshot();
    return {
      activeModule: state.activeModule,
      selectedWorkspaceId: state.selectedWorkspaceId,
      selectedFolderPath: state.selectedFolderPath,
      selectedFilePath: state.selectedFilePath,
      contextTab: this.contextTab,
      graphScope: this.graphScope,
      graphFolderPath: this.graphFolderPath,
    };
  }

  restoreNavigationSnapshot(snapshot: AethericShellHistorySnapshot): void {
    const activeModule = snapshot.activeModule as AethericModule;
    const contextTab = snapshot.contextTab as ContextTab;
    this.contextTab = contextTab === "preview" ? "outline" : contextTab;
    if (["current-file", "current-folder", "current-workspace", "current-tag", "vault"].includes(snapshot.graphScope ?? "")) {
      this.graphScope = snapshot.graphScope as GraphScope;
    }
    this.graphFolderPath = snapshot.graphFolderPath;

    if (snapshot.selectedWorkspaceId !== this.plugin.store.getSnapshot().selectedWorkspaceId) {
      this.selectWorkspace(snapshot.selectedWorkspaceId, false);
    }

    if (snapshot.selectedFolderPath !== this.plugin.store.getSnapshot().selectedFolderPath) {
      this.selectFolder(snapshot.selectedFolderPath, false);
    }

    const node = snapshot.selectedFilePath ? this.toNode(snapshot.selectedFilePath) : null;
    this.selectedNode = node;
    const state = this.plugin.store.getSnapshot();
    this.plugin.store.patch({
      selectedFilePath: node?.path ?? null,
      workspaceHistory: {
        ...state.workspaceHistory,
        [state.selectedWorkspaceId]: {
          folderPath: state.selectedFolderPath,
          selectedFilePath: node?.path ?? null,
        },
      },
    }, false);

    if (activeModule !== this.plugin.store.getSnapshot().activeModule) {
      this.switchModule(activeModule, false);
    } else {
      this.renderModeRail();
      this.renderNavigator();
      this.renderMain();
      this.renderContext();
    }
  }

  selectFolder(folderPath: string, pushHistory = true): void {
    const normalized = normalizePath(folderPath);
    if (!this.plugin.indexService.getFolder(normalized)) {
      new Notice(`目录不存在：${normalized}`);
      return;
    }
    const state = this.plugin.store.getSnapshot();
    const expanded = this.getPathChain(normalized);
    this.graphFolderPath = normalized;
    const currentModule = state.activeModule;
    const targetModule = currentModule === "knowledge" ? "knowledge" : "navigation";
    this.plugin.store.patch({
      activeModule: targetModule,
      selectedFolderPath: normalized,
      selectedFilePath: null,
      expandedFolderPaths: expanded,
      folderTreeVisible: true,
      searchQuery: "",
      workspaceHistory: {
        ...state.workspaceHistory,
        [state.selectedWorkspaceId]: { folderPath: normalized, selectedFilePath: null },
      },
    });
    this.selectedNode = null;
    this.lastSelectedTargetPath = normalized;
    this.topBarView?.clearCommandInput();
    this.renderModeRail();
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
    if (pushHistory) this.recordHistoryState(true);
    this.plugin.logBus.append("info", "navigation.folder", `已进入目录：${normalized}`);
  }

  refreshRecent(): void {
    const recentCount = this.navigator?.querySelector<HTMLElement>("[data-aos-quick='recent'] .aos-quick-count");
    if (recentCount) recentCount.textContent = `${this.plugin.store.getSnapshot().recentFilePaths.length}`;
    if (this.plugin.store.getSnapshot().activeModule !== "overview") return;
    if (this.refreshOverviewRecent()) return;
    if (!this.isShellActive()) {
      this.deferSurfaceRefresh({ main: true });
      return;
    }
    this.renderOverview();
  }

  private renderTopBar(): void {
    this.topBarView = new TopBarView({
      plugin: this.plugin,
      registerDomEvent: (el, type, cb) => this.registerDomEvent(el, type, cb),
      switchModule: module => this.switchModule(module),
      selectWorkspace: workspaceId => this.selectWorkspace(workspaceId),
      selectFolder: folderPath => this.selectFolder(folderPath),
      selectNode: node => this.selectNode(node),
      openGlobalAgentDock: () => this.openGlobalAgentDock(),
      executeSearchQuery: query => {
        this.switchModule("navigation");
        this.plugin.store.patch({ searchQuery: query }, false);
        this.renderNavigation();
      },
    });
    this.topBarView.render(this.root);
    this.indexStatus = this.topBarView.getIndexStatusEl();
  }

  private getModeRailView(): ModeRailView {
    if (!this.modeRailView) {
      this.modeRailView = new ModeRailView({
        app: this.app,
        plugin: this.plugin,
        container: this.modeRail,
        switchModule: module => this.switchModule(module),
        getInspirationRecycleCount: () => this.getInspirationPage().getInspirationRecycleFiles().length,
        isInspirationRecycleOpen: () => this.inspirationRecycleOpen,
        openInspirationRecycleBin: () => this.getInspirationPage().openRecycleBin(),
        getErrorReviewCount: () => this.getDueErrorReviewCount(),
        onHiddenActiveModule: () => {
          this.renderMain();
          this.renderContext();
        },
      });
    }
    return this.modeRailView;
  }

  private renderModeRail(): void {
    this.getModeRailView().render();
  }

  private renderNavigator(): void {
    if (!this.navigatorView) {
      this.navigatorView = new NavigatorView({
        plugin: this.plugin,
        app: this.app,
        getWorkspace: () => this.getWorkspace(),
        getInspirationFiles: (includeArchived) => this.getInspirationFiles(includeArchived),
        selectWorkspace: (id) => this.selectWorkspace(id),
        selectFolder: (path) => this.selectFolder(path),
        selectNode: (node) => this.selectNode(node),
        openNode: (node, options) => this.openNode(node, options),
        toNode: (path) => this.toNode(path),
        promptAddFolder: () => this.promptAddFolder(),
        openNoteEditorModal: (path) => this.openNoteEditorModal(path ? this.toNode(path) ?? undefined : undefined),
        showFavoriteFiles: () => this.showFavoriteFiles(),
        showRecentFiles: () => this.showRecentFiles(),
        switchModule: (module) => this.switchModule(module),
        toggleFavoriteFolder: (path) => this.toggleFavoriteFolder(path),
        applyPanelWidths: () => this.applyPanelWidths(),
      });
    }
    this.navigatorView.render(this.navigator);
  }

  public openDiagnosticsModal(): void {
    new AethericDiagnosticsModal(this.app, this.plugin).open();
  }

  private renderErrorBoundary(err: any): void {
    this.mainPane.empty();
    const box = this.mainPane.createDiv({ cls: "aos-error-boundary" });
    const head = box.createDiv({ cls: "aos-error-boundary-head" });
    head.createSpan({ cls: "aos-error-badge", text: "页面加载异常" });
    head.createEl("h3", { cls: "aos-error-title", text: "当前工作台视图遇到意外错误" });
    box.createDiv({
      cls: "aos-error-desc",
      text: "外壳核心已拦截此局部异常以保护您的笔记数据与上下文。您可以重试、查看自检诊断，或打开控制台排查。",
    });
    const details = box.createDiv({ cls: "aos-error-details" });
    details.createDiv({ cls: "aos-error-msg", text: err?.message || String(err) });
    if (err?.stack) {
      const pre = details.createEl("pre", { cls: "aos-error-stack" });
      pre.textContent = String(err.stack);
    }
    const actions = box.createDiv({ cls: "aos-error-actions" });
    const retryBtn = actions.createEl("button", { cls: "aos-error-btn is-primary", text: "重试加载" });
    retryBtn.addEventListener("click", () => this.renderMain());

    const diagBtn = actions.createEl("button", { cls: "aos-error-btn", text: "故障自检与诊断" });
    diagBtn.addEventListener("click", () => this.openDiagnosticsModal());

    const copyBtn = actions.createEl("button", { cls: "aos-error-btn", text: "复制错误详情" });
    copyBtn.addEventListener("click", () => {
      navigator.clipboard.writeText(`Error: ${err?.message}\n\nStack:\n${err?.stack || "No stack"}`).then(() => {
        new Notice("已复制错误详情到剪贴板。");
      });
    });

    const f12Btn = actions.createEl("button", { cls: "aos-error-btn", text: "打开 F12 控制台" });
    f12Btn.addEventListener("click", () => CompatAdapter.toggleDevTools(this.app));

    const homeBtn = actions.createEl("button", { cls: "aos-error-btn", text: "返回总览" });
    homeBtn.addEventListener("click", () => this.switchModule("overview"));
  }

  private renderMain(): void {
    try {
      this.currentRenderId += 1;
      const module = this.plugin.store.getSnapshot().activeModule;
      this.applyModuleSurfacePolicy(module);

      // Deactivate Analytics calculation if not viewing the analytics tab
      if (module !== "collection" || this.collectionTab !== "analytics") {
        this.plugin.analyticsService.setActive(false);
      }

      if (module === "overview") {
        this.renderOverview();
        return;
      }

      this.overviewPageView?.unmount();
      if (module !== "navigation") {
        this.navigationPage?.unmount();
      }
      if (module !== "inspiration") {
        this.inspirationPage?.unmount();
      }
      if (module !== "study") {
        this.studyPage?.unmount();
      }
      this.mainPane.empty();

      if (module === "navigation") this.renderNavigation();
      else if (module === "knowledge") this.renderKnowledgeAtlas();
      else if (module === "study") this.renderStudyPage();
      else if (module === "schedule") this.renderSchedule();
      else if (module === "collection") this.renderCollection();
      else if (module === "tasks") this.renderTasks();
      else if (module === "intelligence") this.renderIntelligence();
      else if (module === "inspiration") this.renderInspiration();
      else if (module === "logs") this.renderLogsPage();
      else this.renderPlannedModule(module);
    } catch (err: any) {
      console.error("[AethericOS] Error rendering main pane:", err);
      this.plugin.logBus.append("error", "shell.render", `${err?.message || err}`);
      this.renderErrorBoundary(err);
    }
  }

  private renderOverview(): void {
    if (!this.overviewPageView) {
      this.overviewPageView = new OverviewPage(this.app, this.plugin, {
        switchModule: (module) => this.switchModule(module as any),
        getWorkspace: () => this.getWorkspace(),
        selectFolder: (folderPath) => this.selectFolder(folderPath),
        selectNode: (node) => this.selectNode(node),
        toNode: (path) => this.toNode(path),
        openNode: (node, options) => this.openNode(node, options),
        openFileByPath: (path, options) => this.openFileByPath(path, options),
        formatBytes: (bytes) => this.formatBytes(bytes),
        openGlobalAgentDock: (prompt, initialNodePath) => this.openGlobalAgentDock(prompt, initialNodePath ? this.toNode(initialNodePath) : null),
        getInspirationFiles: (includeArchived) => this.getInspirationFiles(includeArchived ?? false),
        dedupeInspirationFiles: (files) => this.dedupeInspirationFiles(files),
        renderTaskList: (parent, tasks, compact) => this.renderTaskList(parent, tasks, compact ?? true),
        renderImageGovernancePanel: (parent) => this.renderImageGovernancePanel(parent),
      });
    }
    this.overviewPageView.mount(this.mainPane);
  }

  private getImageGovernancePanel(): ImageGovernancePanel {
    if (!this.imageGovernancePanel) {
      this.imageGovernancePanel = new ImageGovernancePanel({
        app: this.app,
        plugin: this.plugin,
        renderMain: () => this.renderMain(),
        formatBytes: (bytes) => this.formatBytes(bytes),
        formatSnapshotTime: (ts) => this.formatSnapshotTime(ts),
        metric: (parent, label, value, detail) => this.metric(parent, label, value, detail),
        actionButton: (parent, label, onClick) => this.actionButton(parent, label, onClick),
      });
    }
    return this.imageGovernancePanel;
  }

  private renderImageGovernancePanel(parent: HTMLElement): void {
    this.getImageGovernancePanel().render(parent);
  }

  private getInspirationPage(): InspirationPage {
    if (!this.inspirationPage) {
      this.inspirationPage = new InspirationPage(this.app, this.plugin, {
        openNode: (file, options) => this.openNode(file, options),
        openFileByPath: (path, options) => this.openFileByPath(path, options),
        selectFolder: (folderPath) => this.selectFolder(folderPath),
        renderMain: () => this.renderMain(),
        renderModeRail: () => this.renderModeRail(),
        renderNavigator: () => this.renderNavigator(),
        renderContext: () => this.renderContext(),
        recordHistoryState: (pushHistory) => this.recordHistoryState(pushHistory),
        openGlobalAgentDock: (prompt, file) => this.openGlobalAgentDock(prompt, file),
        openScheduleCreateModal: (options) => this.openScheduleCreateModal(options),
        metric: (parent, label, value, detail) => this.metric(parent, label, value, detail),
        getSelectedNode: () => this.selectedNode,
        setSelectedNode: (node) => { this.selectedNode = node; },
      });
    }
    return this.inspirationPage;
  }

  private getInspirationFiles(includeArchived = false): KnowledgeNodeViewModel[] {
    return this.getInspirationPage().getInspirationFiles(includeArchived);
  }

  private dedupeInspirationFiles(files: KnowledgeNodeViewModel[]): KnowledgeNodeViewModel[] {
    return this.getInspirationPage().dedupeInspirationFiles(files);
  }

  private inspirationDate(file: KnowledgeNodeViewModel): string {
    return this.getInspirationPage().inspirationDate(file);
  }

  private inspirationValue(file: KnowledgeNodeViewModel): string {
    return this.getInspirationPage().inspirationValue(file);
  }

  private renderInspiration(): void {
    this.getInspirationPage().mount(this.mainPane);
  }

  private frontmatterText(file: KnowledgeNodeViewModel, key: string): string {
    const value = file.frontmatter[key];
    if (typeof value === "string" || typeof value === "number") return String(value);
    return "";
  }

  private createWorkbenchActionButton(
    parent: HTMLElement,
    label: string,
    icon: string,
    cls = "",
    title = label,
  ): HTMLButtonElement {
    const button = parent.createEl("button", {
      cls: `aos-workbench-action ${cls}`.trim(),
      attr: { type: "button", title, "aria-label": title },
    });
    const iconSlot = button.createSpan({ cls: "aos-workbench-action-icon" });
    iconSlot.setAttribute("aria-hidden", "true");
    setIcon(iconSlot, icon);
    button.createSpan({ cls: "aos-workbench-action-label", text: label });
    return button;
  }

  private renderKnowledgeAtlas(): void {
    this.currentRenderId += 1;
    this.mainPane.empty();

    const state = this.plugin.store.getSnapshot();
    const folderPath = state.selectedFolderPath || this.getWorkspace()?.rootPaths[0] || "";

    if (!this.atlasPage) {
      this.atlasPage = new AtlasPage({
        app: this.app,
        plugin: this.plugin,
        shell: this,
        getWorkspace: () => this.getWorkspace(),
        toNode: path => this.toNode(path),
        selectNode: (node, push) => this.selectNode(node, push),
        openNode: (node, options) => this.openNode(node, options),
        selectFolder: (folder, push) => this.selectFolder(folder, push),
        toggleFavorite: path => this.toggleFavorite(path),
        openNoteEditorModal: () => this.openNoteEditorModal(),
      });
    }

    this.atlasPage.mount(this.mainPane, folderPath);
  }

  private getStudyProgressService(): StudyProgressService {
    if (!this.studyProgressService) {
      this.studyProgressService = new StudyProgressService(this.app, this.plugin);
    }
    return this.studyProgressService;
  }

  private renderNavigation(): void {
    if (!this.navigationPage) {
      this.navigationPage = new NavigationPage(this.app, this.plugin, {
        switchModule: (module) => this.switchModule(module as any),
        selectFolder: (folderPath) => this.selectFolder(folderPath),
        selectNode: (node) => this.selectNode(node),
        toNode: (path) => this.toNode(path),
        openNode: (node, options) => this.openNode(node, options),
        openNoteEditorModal: (node) => this.openNoteEditorModal(node),
        toggleFavorite: (path) => this.toggleFavorite(path),
        toggleContextPane: (forceCollapse) => this.toggleContextPane(forceCollapse),
        isContextPaneCollapsed: () => this.contextPaneCollapsed,
        getSelectedNode: () => this.selectedNode,
        setSelectedNode: (node) => { this.selectedNode = node; },
        renderContext: () => this.renderContext(),
        registerDomEvent: (el, type, handler) => this.registerDomEvent(el, type as any, handler),
        studyProgressService: this.getStudyProgressService(),
      });
    }
    this.navigationPage.mount(this.mainPane);
  }

  private updateNavigationContextToggleBtn(): void {
    this.navigationPage?.updateNavigationContextToggleBtn();
  }

  private getNoteActions(): NoteVaultActions {
    if (!this.noteActions) {
      this.noteActions = new NoteVaultActions({
        app: this.app,
        plugin: this.plugin,
        getSelectedFolderPath: () => this.plugin.store.getSnapshot().selectedFolderPath,
        getFallbackRootPath: () => this.getWorkspace()?.rootPaths[0] || "",
        getSelectedNodePath: () => this.selectedNode?.path ?? null,
        clearSelectedNode: () => { this.selectedNode = null; },
        toNode: path => this.toNode(path),
        setSelectedNode: node => { this.selectedNode = node; },
        refreshAfterMutation: () => {
          this.renderNavigator();
          this.renderMain();
          this.renderContext();
        },
      });
    }
    return this.noteActions;
  }

  private async openNoteEditorModal(node?: KnowledgeNodeViewModel): Promise<void> {
    await this.getNoteActions().openNoteEditorModal(node);
  }

  private openNoteDeleteModal(node: KnowledgeNodeViewModel): void {
    this.getNoteActions().openNoteDeleteModal(node);
  }

  private getContextPaneView(): ContextPaneView {
    if (!this.contextPaneView) {
      this.contextPaneView = new ContextPaneView({
        app: this.app,
        plugin: this.plugin,
        getSelectedNode: () => this.selectedNode,
        setSelectedNode: (node) => { this.selectedNode = node; },
        getContextTab: () => this.contextTab,
        setContextTab: (tab) => { this.contextTab = tab; },
        isCollapsed: () => this.contextPaneCollapsed,
        toggleCollapsed: (force) => this.toggleContextPane(force),
        openNode: (node, options) => this.openNode(node, options),
        selectNode: (node) => this.selectNode(node),
        selectFolder: (folder) => this.selectFolder(folder),
        switchModule: (module) => this.switchModule(module),
        setGraphScope: (scope) => { this.graphScope = scope; },
        toggleFavorite: (path) => this.toggleFavorite(path),
        formatBytes: (bytes) => this.formatBytes(bytes),
        openNoteEditorModal: (node) => this.openNoteEditorModal(node),
        openNoteDeleteModal: (node) => this.openNoteDeleteModal(node),
        openPermanentDeleteModal: (node) => this.getInspirationPage().openPermanentDeleteModal(node),
        restoreInspirationFromRecycleBin: (node) => this.getInspirationPage().restoreInspirationFromRecycleBin(node),
        isInspirationRecycleBinPath: (path) => this.getInspirationPage().isInspirationRecycleBinPath(path),
        createWorkbenchActionButton: (parent, text, icon, variant, hint) =>
          this.createWorkbenchActionButton(parent, text, icon, variant, hint),
        contextField: (parent, label, value) => this.contextField(parent, label, value),
        toNode: (path) => this.toNode(path),
        recordHistoryState: (push) => this.recordHistoryState(push),
        applyModuleSurfacePolicy: (module) => this.applyModuleSurfacePolicy(module),
        studyProgressService: this.getStudyProgressService(),
        onStudyStageChanged: () => { this.navigationPage?.refresh(); },
      });
    }
    return this.contextPaneView;
  }

  public renderContext(): void {
    this.getContextPaneView().render(this.contextPane, this.root);
  }

  private renderLogsPage(): void {
    const logsPage = new LogsPage({
      plugin: this.plugin,
      metric: (parent, label, value, detail) => this.metric(parent, label, value, detail),
    });
    logsPage.mount(this.mainPane);
  }

  private renderCollection(): void {
    if (!this.collectionPage) {
      this.collectionPage = new CollectionPage({
        plugin: this.plugin,
        app: this.app,
        mainPane: this.mainPane,
        isShellActive: () => this.isShellActive(),
        getCurrentRenderId: () => this.currentRenderId,
        metric: (parent, label, value, detail) => this.metric(parent, label, value, detail),
        actionButton: (parent, text, onClick) => this.actionButton(parent, text, onClick),
        formatSnapshotTime: (timestamp) => this.formatSnapshotTime(timestamp || 0),
        formatNextRun: (isoStr) => this.formatNextRun(isoStr || undefined),
        xWatchLabel: (xWatch) => this.xWatchLabel(xWatch),
        renderTaskList: (parent, tasks, mini) => this.renderTaskList(parent, tasks, mini),
        renderArtifactList: (parent, artifacts) => this.renderArtifactList(parent, artifacts),
        runXWatch: () => this.runXWatch(),
      });
    }
    this.collectionPage.mount();
  }

  private renderTasks(): void {
    if (!this.tasksPage) {
      this.tasksPage = new TasksPage({
        plugin: this.plugin,
        metric: (parent, label, value, detail) => this.metric(parent, label, value, detail),
        renderTaskList: (parent, tasks, mini) => this.renderTaskList(parent, tasks, mini),
        renderArtifactList: (parent, artifacts) => this.renderArtifactList(parent, artifacts),
      });
    }
    this.tasksPage.mount(this.mainPane);
  }

  private renderIntelligence(): void {
    this.mainPane.empty();
    if (!this.intelligencePage) {
      this.intelligencePage = new IntelligencePage({
        plugin: this.plugin,
        metric: (parent, label, value, detail) => this.metric(parent, label, value, detail),
        actionButton: (parent, text, onClick) => this.actionButton(parent, text, onClick),
        formatSnapshotTime: (timestamp) => this.formatSnapshotTime(timestamp),
        xWatchLabel: (xWatch) => this.xWatchLabel(xWatch),
        refreshIntelligence: () => this.refreshIntelligence(),
        runXWatch: () => this.runXWatch(),
        openFileByPath: (path, options) => this.openFileByPath(path, options),
        getFilter: () => this.intelligenceFilter,
        setFilter: (f) => { this.intelligenceFilter = f; },
        getPlatformFilter: () => this.intelligencePlatformFilter,
        setPlatformFilter: (p) => { this.intelligencePlatformFilter = p; },
        rerender: () => this.renderIntelligence(),
      });
    }
    this.intelligencePage.mount(this.mainPane);
  }

  private scheduleKnowledgeGraphRefresh(): void {
    this.cancelKnowledgeGraphRefresh();
    this.knowledgeGraphRefreshTimer = window.setTimeout(() => {
      this.knowledgeGraphRefreshTimer = null;
      if (this.plugin.store.getSnapshot().activeModule === "knowledge") {
        this.renderKnowledgeAtlas();
      }
    }, KNOWLEDGE_GRAPH_REFRESH_DEBOUNCE_MS);
  }

  private cancelKnowledgeGraphRefresh(): void {
    if (this.knowledgeGraphRefreshTimer === null) return;
    window.clearTimeout(this.knowledgeGraphRefreshTimer);
    this.knowledgeGraphRefreshTimer = null;
  }

  private handleShellShortcut(event: KeyboardEvent): void {
    if (this.app.workspace.activeLeaf !== this.leaf) return;
    const target = event.target;
    if (target instanceof HTMLElement && (
      target.matches("input, textarea, select, [contenteditable='true']")
      || target.closest(".aos-claudian-embed, .modal-container, .modal")
    )) return;
    const shortcuts = normalizeWorkspaceShortcuts(this.plugin.settings.workspaceShortcuts);
    const activeModule = this.plugin.store.getSnapshot().activeModule;
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };

    if (event.key === "F12") {
      consume();
      CompatAdapter.toggleDevTools(this.app);
      return;
    }

    for (const module of this.getModeRailView().getVisibleModuleOrder()) {
      if (!shortcutMatches(event, shortcuts[MODULE_SHORTCUT_IDS[module]])) continue;
      consume();
      if (module !== activeModule) this.switchModule(module);
      return;
    }
  }

  private async runXWatch(): Promise<void> {
    try {
      await this.plugin.hamasxiangAdapter.runXWatch();
      if (this.plugin.store.getSnapshot().activeModule === "intelligence") {
        this.renderIntelligence();
      }
      new Notice("已唤醒 X Watch");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.plugin.logBus.append("error", "hamaxiang.x-watch", message);
      new Notice(`X Watch 启动失败：${message}`);
    }
  }

  private xWatchLabel(xWatch: { enabled?: boolean; running?: boolean; status?: string }): string {
    if (xWatch.enabled === false) return "已禁用";
    if (xWatch.running || xWatch.status === "running") return "巡逻中";
    if (xWatch.status === "error") return "异常";
    return xWatch.status || "待命";
  }

  private formatNextRun(value?: string): string {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString("zh-CN", { hour12: false });
  }

  private formatSnapshotTime(value: number): string {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString("zh-CN", { hour12: false });
  }

  private renderPlannedModule(module: AethericModule): void {
    const meta: Record<string, [string, string]> = {
      collection: ["采集 Collection", "通过 HamasxiangAdapter 消费本地 Daemon 状态与操作入口。"],
      tasks: ["任务 Tasks", "统一消费 Daemon 的真实任务快照；未提供的审批状态保持为空。"],
      intelligence: ["情报 Intelligence", "读取 X Watch 与情报雷达的真实分类结果。"],
      inspiration: ["灵感 Inspiration", "读取微信想法收件箱中的真实灵感笔记。"],
      knowledge: ["工作台图谱 Aetheric Graph", "以当前工作域节点为主镜头的关系图谱；收件箱地图作为独立镜头。"],
      overview: ["总览", ""], navigation: ["导航", ""], logs: ["日志", ""],
    };
    const [title, detail] = meta[module];
    const page = this.mainPane.createDiv({ cls: "aos-page aos-planned-page" });
    page.createDiv({ cls: "aos-page-title", text: title });
    page.createDiv({ cls: "aos-empty-state", text: detail });
    const actions = page.createDiv({ cls: "aos-action-row" });
  }

  private switchModule(module: AethericModule, pushHistory = true): void {
    const previousModule = this.plugin.store.getSnapshot().activeModule;
    if (module === previousModule) {
      if (module === "inspiration" && this.inspirationRecycleOpen) {
        this.inspirationRecycleOpen = false;
        this.renderModeRail();
        this.renderMain();
      }
      return;
    }
    const startedAt = performance.now();
    if (module === "inspiration") this.inspirationRecycleOpen = false;
    this.plugin.store.patch({ activeModule: module });
    this.renderModeRail();
    const navigationSurfaceChanged = previousModule === "navigation" || module === "navigation";
    if (navigationSurfaceChanged) this.renderNavigator();
    this.renderMain();
    if (navigationSurfaceChanged) this.renderContext();
    this.plugin.logBus.append(
      "info",
      "shell.route",
      `切换到 ${MODULES.find(item => item.id === module)?.label ?? module}`,
      Math.round(performance.now() - startedAt),
    );
    if (pushHistory) this.recordHistoryState(true);
  }

  private selectWorkspace(workspaceId: string, pushHistory = true): void {
    const workspace = this.plugin.settings.workspaces.find(item => item.id === workspaceId);
    if (!workspace) return;
    const state = this.plugin.store.getSnapshot();
    const history = state.workspaceHistory[workspaceId];
    const folderPath = history?.folderPath && this.plugin.indexService.getFolder(history.folderPath)
      ? history.folderPath
      : workspace.rootPaths.find(path => this.plugin.indexService.getFolder(path)) ?? "";
    this.plugin.store.patch({
      selectedWorkspaceId: workspaceId,
      selectedProjectId: null,
      selectedFolderPath: folderPath,
      selectedFilePath: history?.selectedFilePath ?? null,
      expandedFolderPaths: folderPath ? this.getPathChain(folderPath) : [],
      searchQuery: "",
    });
    this.topBarView?.updateWorkspacePicker(workspaceId);
    this.topBarView?.clearCommandInput();
    this.selectedNode = history?.selectedFilePath ? this.toNode(history.selectedFilePath) : null;
    this.activeDocumentFolderPath = undefined;
    this.captureActiveDocumentFolder(this.app.workspace.getActiveFile());
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
    this.plugin.logBus.append("info", "workspace.switch", `工作域切换：${workspace.name}`);
    if (pushHistory) this.recordHistoryState(true);
  }

  private selectNode(node: KnowledgeNodeViewModel, pushHistory = true): void {
    const state = this.plugin.store.getSnapshot();
    this.selectedNode = node;
    this.lastSelectedTargetPath = node.path;
    this.contextPaneCollapsed = false;
    this.plugin.store.patch({
      selectedFilePath: node.path,
      workspaceHistory: {
        ...state.workspaceHistory,
        [state.selectedWorkspaceId]: { folderPath: state.selectedFolderPath, selectedFilePath: node.path },
      },
    });

    if (state.activeModule === "navigation") {
      // 性能核心：正文渲染绝对优先执行，立刻点亮中央阅读器！
      if (this.navigationPage) {
        this.navigationPage.onNodeSelected(node);
      } else {
        this.renderNavigation();
      }
      // 右侧上下文（TOC 大纲与反链关系）分帧轻量计算，杜绝争抢主线程 CPU 造成掉帧卡顿
      requestAnimationFrame(() => {
        this.renderContext();
                this.updateNavigationContextToggleBtn();
      });
    } else {
      this.renderContext();
            this.updateNavigationContextToggleBtn();
    }
    if (pushHistory) this.recordHistoryState(true);
  }

  private recordHistoryState(push = true): void {
    if (!push) return;
    this.plugin.navigationHistory.recordShellState(this, this.getNavigationSnapshot());
  }

  private async openNode(node: KnowledgeNodeViewModel, options?: { newTab?: boolean }): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) {
      new Notice(`文件不存在：${node.path}`);
      return;
    }

    const transitionToken = this.plugin.layoutCoordinator.beginDocumentOpen();

    if (!options?.newTab) {
      // 1. If the file is already open in any workspace tab, switch to it immediately
      let existingLeaf: any = null;
      this.app.workspace.iterateAllLeaves(l => {
        if (l.view && (l.view as any).file && (l.view as any).file.path === file.path) {
          existingLeaf = l;
        }
      });

      if (existingLeaf) {
        this.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
        this.plugin.logBus.append("success", "workspace.open", `已切换 to 已有标签页：${node.path}`);
        this.plugin.layoutCoordinator.completeDocumentOpen(transitionToken);
        return;
      }
    }

    // 2. Spawn a new tab leaf
    const leaf = this.app.workspace.getLeaf("tab");

    // 3. Load the file before activating its tab. Activating an empty leaf first
    // can leave the shell visually selected while the Markdown leaf is still
    // mounting, which looks like an empty centre pane once both sidebars open.
    try {
      await leaf.openFile(file);
      // Make the loaded Markdown leaf, not the temporary empty leaf, the
      // authoritative active surface. This is also what lets Copilot pick up
      // the current note context after the dock is revealed.
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
      this.plugin.logBus.append("success", "workspace.open", `已在原生编辑器和右侧大纲栏打开：${node.path}`);
    } finally {
      this.plugin.layoutCoordinator.completeDocumentOpen(transitionToken);
    }
  }

  private toggleFavorite(path: string): void {
    const state = this.plugin.store.getSnapshot();
    const exists = state.favoritePaths.includes(path);
    const favoritePaths = exists ? state.favoritePaths.filter(item => item !== path) : [path, ...state.favoritePaths];
    this.plugin.store.patch({ favoritePaths });
    this.renderNavigator();
    this.renderContext();
    this.plugin.logBus.append("info", "navigation.favorite", `${exists ? "取消收藏" : "收藏节点"}：${path}`);
  }

  private showRecentFiles(): void {
    this.switchModule("navigation");
    const paths = new Set(this.plugin.store.getSnapshot().recentFilePaths);
    const items = [...paths].map(path => this.toNode(path)).filter((node): node is KnowledgeNodeViewModel => node !== null);
    if (items.length > 0) {
      this.selectNode(items[0]);
    }
  }

  private showFavoriteFiles(): void {
    this.switchModule("navigation");
    const items = this.plugin.store.getSnapshot().favoritePaths.map(path => this.toNode(path)).filter((node): node is KnowledgeNodeViewModel => node !== null);
    if (items.length > 0) {
      this.selectNode(items[0]);
    }
  }

  private toNode(path: string): KnowledgeNodeViewModel | null {
    const indexed = this.plugin.indexService.getIndexedFile(path);
    if (!indexed) return null;
    const relations = this.plugin.indexService.getRelationCounts(path);
    return {
      ...indexed,
      title: typeof indexed.frontmatter.title === "string" ? indexed.frontmatter.title : indexed.basename,
      kind: indexed.extension === "md" ? "note" : "other",
      lifecycleStatus: typeof indexed.frontmatter.status === "string" ? indexed.frontmatter.status : undefined,
      relationCount: relations.outgoing + relations.backlinks,
    };
  }

  private showIndexStatusText(): string {
    return this.plugin.indexService.isReady() ? `索引 ${this.plugin.indexService.getFileCount().toLocaleString()}` : "索引准备中";
  }

  private getDueErrorReviewCount(): number {
    if (!this.plugin.indexService.isReady()) return 0;
    const todayIso = formatLocalDate(new Date());
    return this.getStudyProgressService().getTodayErrorProgress(todayIso).dueCount;
  }

  private getStudyPage(): StudyPage {
    if (!this.studyPage) {
      this.studyPage = new StudyPage({
        app: this.app,
        studyProgressService: this.getStudyProgressService(),
        openFileByPath: (path, options) => this.openFileByPath(path, options),
        selectFolderAndNavigate: folderPath => {
          this.selectFolder(folderPath);
          this.switchModule("navigation");
        },
        attachErrorCardToSchedule: async (card, todayIso) => {
          const existing = await this.plugin.planLedger.findPlanItemBySource(card.path);
          if (existing) {
            new Notice(existing.status === "done" ? "该错题已对应一条完成计划" : "该错题已在日程候选任务中");
            return;
          }
          await this.plugin.planLedger.createPlanItem({
            title: `错题复盘｜${card.title}`,
            kind: "micro_task",
            date: todayIso,
            scheduled: false,
            start: "09:00",
            end: "10:00",
            sourceNotePath: card.path,
          });
          new Notice("已加入日程候选任务");
          this.refreshScheduleIfActive();
        },
        onStudyChanged: () => {
          this.updateIndexStatus();
          this.refreshScheduleIfActive();
        },
        onSwitchToSchedule: () => this.switchModule("schedule"),
      });
    }
    return this.studyPage;
  }

  private renderStudyPage(): void {
    this.getStudyPage().mount(this.mainPane);
  }

  private updateIndexStatus(): void {
    if (!this.indexStatus) return;
    const nextText = this.showIndexStatusText();
    if (this.indexStatus.textContent !== nextText) this.indexStatus.textContent = nextText;
    this.modeRailView?.updateErrorReviewBadge();
  }

  private getWorkspace(): AethericWorkspace | null {
    const id = this.plugin.store.getSnapshot().selectedWorkspaceId;
    return this.plugin.settings.workspaces.find(item => item.id === id) ?? null;
  }

  private getPathChain(path: string): string[] {
    const parts = normalizePath(path).split("/").filter(Boolean);
    const chain: string[] = [];
    for (let index = 1; index <= parts.length; index += 1) chain.push(parts.slice(0, index).join("/"));
    return chain;
  }

  private applyPanelWidths(): void {
    const state = this.plugin.store.getSnapshot();
    const navWidth = state.navigatorMode === "collapsed" ? 56 : state.navigatorWidth;
    this.root?.style.setProperty("--aos-navigator-width", `${navWidth}px`);
    this.root?.style.setProperty("--aos-context-width", `${state.contextPaneWidth}px`);
  }

  /**
   * Apply the module-to-surface contract in one place.  The rails stay
   * persistent, while the node context pane is mounted only by navigation.
   * Feature pages therefore cannot accidentally inherit navigation DOM.
   */
  private applyModuleSurfacePolicy(module = this.plugin.store.getSnapshot().activeModule): void {
    if (!this.root) return;
    this.root.dataset.aosModule = module;
    const moduleAllows = moduleUsesContextPane(module);
    const hasNode = this.selectedNode !== null;
    const contextVisible = moduleAllows && hasNode && !this.contextPaneCollapsed;
    this.root.classList.toggle("aos-hide-context-pane", !contextVisible);
    this.contextPane?.setAttribute("aria-hidden", contextVisible ? "false" : "true");
  }

  private toggleFavoriteFolder(path: string): void {
    const state = this.plugin.store.getSnapshot();
    const favoriteFolderPaths = state.favoriteFolderPaths || [];
    const exists = favoriteFolderPaths.includes(path);
    const nextPaths = exists
      ? favoriteFolderPaths.filter(item => item !== path)
      : [...favoriteFolderPaths, path];
    this.plugin.store.patch({ favoriteFolderPaths: nextPaths });
    this.renderNavigator();
    if (state.activeModule === "navigation") {
      this.renderMain();
    }
    this.plugin.logBus.append("info", "navigation.favorite-folder", `${exists ? "取消收藏目录" : "收藏目录"}：${path}`);
  }

  private renderArtifactList(parent: HTMLElement, artifacts: readonly OperationArtifact[]): void {
    renderArtifactList(parent, artifacts);
  }

  private renderTaskList(parent: HTMLElement, tasks: OperationTask[], mini: boolean): void {
    renderTaskList(parent, tasks, mini, task => this.handleTaskAction(task));
  }

  private handleTaskAction(task: OperationTask): void {
    if (!task.action) return;
    const cmd = task.action.command;
    if (cmd === "refresh-hamasxiang") {
      void this.plugin.hamasxiangAdapter.refresh(true);
    } else if (cmd === "run-x-watch") {
      void this.runXWatch();
    } else if (cmd === "open-hamasxiang-console") {
      this.switchModule("tasks");
    }
  }

  private promptAddFolder(): void {
    const folders = this.app.vault.getAllLoadedFiles()
      .filter((f): f is TFolder => f instanceof TFolder)
      .map(f => f.path)
      .filter(Boolean);
    new FolderSuggestModal(this.app, folders, (selectedFolder) => {
      this.toggleFavoriteFolder(selectedFolder);
    }).open();
  }

  private metric(parent: HTMLElement, label: string, value: string, detail: string): HTMLDivElement {
    const card = parent.createDiv({ cls: "aos-metric-card" });
    card.createDiv({ cls: "aos-metric-label", text: label });
    card.createDiv({ cls: "aos-metric-value", text: value });
    card.createDiv({ cls: "aos-metric-detail", text: detail });
    return card;
  }

  private refreshOverviewRecent(): boolean {
    if (this.plugin.store.getSnapshot().activeModule === "overview" && this.overviewPageView) {
      this.overviewPageView.refresh();
      return true;
    }
    return false;
  }

  private async openGlobalAgentDock(prompt?: string, nodeOverride?: KnowledgeNodeViewModel | null): Promise<boolean> {
    const node = nodeOverride === undefined ? this.selectedNode : nodeOverride;
    if (node) {
      await this.openNode(node);
    } else {
      await this.openBlankNativePage();
      await this.revealFileExplorer();
    }

    if (!CompatAdapter.isCopilotAvailable(this.app)) {
      new Notice("Copilot 尚未启用，无法打开蛤蟆祥对话侧栏。");
      return false;
    }
    try {
      let leaf: any = this.app.workspace.getLeavesOfType("copilot-chat-view")[0] ?? null;
      if (!leaf) {
        leaf = this.app.workspace.getRightLeaf(true);
        if (!leaf) throw new Error("Right sidebar leaf unavailable");
        await leaf.setViewState({ type: "copilot-chat-view", active: true });
      }
      if (leaf.view?.getViewType?.() !== "copilot-chat-view") {
        await leaf.setViewState({ type: "copilot-chat-view", active: true });
      }
      await this.app.workspace.revealLeaf(leaf);
      const restored = await this.plugin.copilotSessionBridge.restoreLatestOnce();
      // The view is mounted asynchronously; let Copilot finish its React
      // mount before using its public chat state bridge.
      if (prompt) await new Promise(resolve => window.setTimeout(resolve, 80));
      const sent = prompt
        ? await this.plugin.copilotSessionBridge.sendPrompt(prompt, node?.path)
        : false;
      const target = node ? node.path : "空白原生页";
      this.plugin.logBus.append("info", "agent.dock", `已打开${target}并唤出右侧蛤蟆祥`);
      if (!prompt) {
        new Notice(
          restored
            ? "已打开蛤蟆祥并恢复上一次 Copilot 对话。"
            : node
            ? "已打开对应笔记并唤出蛤蟆祥；需要全文时请在右侧点击 Add context。"
            : "当前未选中笔记：已打开空白页、文件目录与蛤蟆祥。",
          5000,
        );
      }
      return sent;
    } catch (error) {
      console.warn("Failed to reveal Copilot agent dock", error);
      new Notice("无法打开 Copilot 对话侧栏；请确认插件已启用后重试。");
      return false;
    }
  }

  private async refreshIntelligence(): Promise<void> {
    await Promise.all([
      this.plugin.indexService.build(),
      this.plugin.hamasxiangAdapter.refresh(true),
    ]);
    if (this.plugin.store.getSnapshot().activeModule === "intelligence") {
      this.renderIntelligence();
    }
    new Notice("情报与本地索引已刷新");
  }

  private async openBlankNativePage(): Promise<void> {
    const transitionToken = this.plugin.layoutCoordinator.beginDocumentOpen();
    const leaf = this.app.workspace.getLeaf("tab");
    try {
      await leaf.setViewState({ type: "empty", active: true });
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
    } finally {
      this.plugin.layoutCoordinator.completeDocumentOpen(transitionToken);
    }
  }

  private async revealFileExplorer(): Promise<void> {
    this.app.workspace.leftSplit.expand();
    const fileExplorerLeaf = this.app.workspace.getLeavesOfType("file-explorer")[0];
    if (fileExplorerLeaf) await this.app.workspace.revealLeaf(fileExplorerLeaf);
  }

  private getSchedulePage(): SchedulePage {
    if (!this.schedulePage) {
      this.schedulePage = new SchedulePage({
        plugin: this.plugin,
        app: this.app,
        mainPane: this.mainPane,
        openFileByPath: (path, options) => this.openFileByPath(path, options),
        openNode: (file) => this.openNode(file),
        getInspirationFiles: (includeArchived) => this.getInspirationFiles(includeArchived),
        inspirationAttachInFlight: this.inspirationAttachInFlight,
        inspirationDate: (file) => this.inspirationDate(file),
        inspirationValue: (file) => this.inspirationValue(file),
        frontmatterText: (file, key) => this.frontmatterText(file, key),
        toNode: (path) => this.toNode(path),
        studyProgressService: this.getStudyProgressService(),
      });
    }
    return this.schedulePage;
  }

  private openScheduleCreateModal(defaults: Partial<CreatePlanItemInput> = {}): void {
    this.getSchedulePage().openScheduleCreateModal(defaults);
  }

  public refreshScheduleIfActive(): void {
    if (this.plugin.store.getSnapshot().activeModule === "schedule") {
      void this.renderSchedule();
    }
  }

  private async renderSchedule(): Promise<void> {
    if (this.plugin.store.getSnapshot().activeModule !== "schedule") return;
    // Plan ledger execution contract hooks (routed to SchedulePage):
    // if (item.execution.mode === "agent")
    // planLedger.completeExecution(item.item_id, {}, item.execution.run_id)
    // Agent 任务必须按「排队 → 执行 → 验收」状态机推进
    // selectedItem.completion_receipt?.result_path || selectedItem.execution.artifact_path
    await this.getSchedulePage().mount(this.mainPane);
  }

  private contextField(parent: HTMLElement, label: string, value: string): void {
    const row = parent.createDiv({ cls: "aos-context-field" });
    row.createSpan({ text: label });
    row.createSpan({ text: value });
  }

  private actionButton(parent: HTMLElement, label: string, action: () => void | Promise<void>): HTMLButtonElement {
    const button = parent.createEl("button", { cls: "aos-action-button", text: label });
    button.type = "button";
    button.addEventListener("click", () => {
      if (button.disabled) return;
      let result: void | Promise<void>;
      try {
        result = action();
      } catch (error) {
        this.reportActionError(label, error);
        return;
      }
      if (!result || typeof (result as Promise<void>).then !== "function") return;
      button.disabled = true;
      button.classList.add("is-running");
      button.setAttribute("aria-busy", "true");
      button.textContent = `${label}…`;
      void Promise.resolve(result)
        .catch(error => this.reportActionError(label, error))
        .finally(() => {
          button.disabled = false;
          button.classList.remove("is-running");
          button.removeAttribute("aria-busy");
          if (button.isConnected) button.textContent = label;
        });
    });
    return button;
  }

  private reportActionError(label: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.plugin.logBus.append("error", "shell.action", `${label}失败：${message}`);
    new Notice(`${label}失败：${message}`);
  }

  private formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  }

  private openFileByPath(path: string, options?: { newTab?: boolean }): void {
    this.getNoteActions().openFileByPath(path, options);
  }

  private async addInspiration(text: string, metadata: { sourceNotePath?: string; area?: string } = {}): Promise<void> {
    await this.getInspirationPage().addInspiration(text, metadata);
    if (this.overviewPageView) this.overviewPageView.refresh();
    if (this.plugin.store.getSnapshot().activeModule === "inspiration") this.renderMain();
  }
}
