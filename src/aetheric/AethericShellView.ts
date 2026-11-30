import {
  ItemView,
  Notice,
  TFile,
  TFolder,
  WorkspaceLeaf,
  normalizePath,
} from "obsidian";
import ScriptoriumPlugin from "../main";
import { CompatAdapter } from "./CompatAdapter";
import { buildFallbackKnowledgeNode } from "./DocMediaResolver";
import { LogDock } from "./LogDock";
import type { CreatePlanItemInput } from "./PlanLedgerService";
import { AethericDiagnosticsModal } from "./pages/AethericDiagnosticsModal";
import { FolderSuggestModal } from "./pages/NoteActionModals";
import { renderArtifactList, renderTaskList } from "./ui/OperationTaskViews";
import { NavigatorView } from "./ui/NavigatorView";
import { TopBarView } from "./ui/TopBarView";
import { MODULES, ModeRailView } from "./ui/ModeRailView";
import { NoteVaultActions } from "./ui/NoteVaultActions";
import { AosUI } from "./ui/AosUI";
import { ShellPageRegistry } from "./ShellPageRegistry";
import { ModuleSlotManager } from "./ModuleSlotManager";
import {
  createShellAsyncActionButton,
  formatShellBytes,
  formatShellNextRun,
  formatShellSnapshotTime,
  formatXWatchLabel,
  handleDaemonTaskAction,
  renderContextField,
  renderShellErrorBoundary,
} from "./ShellUiHelpers";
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

export type ContextTab = "overview" | "outline" | "relations";

export class AethericShellView extends ItemView implements AethericShellHistoryHost {
  private root!: HTMLDivElement;
  private modeRail!: HTMLDivElement;
  private navigator!: HTMLDivElement;
  private mainPane!: HTMLDivElement;
  private contextPane!: HTMLDivElement;
  private contextPaneCollapsed = true;
  private indexStatus!: HTMLSpanElement;
  private topBarView: TopBarView | null = null;
  private modeRailView: ModeRailView | null = null;
  private noteActions: NoteVaultActions | null = null;
  private navigatorView: NavigatorView | null = null;
  private logDock: LogDock | null = null;
  private pages!: ShellPageRegistry;

  private unsubscribeIndex: (() => void) | null = null;
  private unsubscribeHamasxiang: (() => void) | null = null;
  private unsubscribeImageGovernance: (() => void) | null = null;
  private intelligenceFilter: "attention" | "relevant" | "all" = "attention";
  private intelligencePlatformFilter = "all";

  private contextTab: ContextTab = "overview";
  private selectedNode: KnowledgeNodeViewModel | null = null;
  private lastSelectedTargetPath: string | null = null;
  private graphScope: GraphScope = "current-workspace";
  /** Physical folder shared by the directory map and relationship projection. */
  private graphFolderPath: string | undefined;
  /** Latest real Markdown context, independent from the shell's stale selection store. */
  private activeDocumentFolderPath: string | undefined;
  private knowledgeGraphRefreshTimer: number | null = null;
  private deferredSurfaceRefresh = {
    navigator: false,
    main: false,
    context: false,
  };
  private currentRenderId = 0;
  private slotManager = new ModuleSlotManager();

  private get inspirationRecycleOpen(): boolean {
    return this.pages.getInspirationPage().isRecycleOpen;
  }
  private set inspirationRecycleOpen(value: boolean) {
    this.pages.getInspirationPage().isRecycleOpen = value;
  }

  constructor(leaf: WorkspaceLeaf, private plugin: ScriptoriumPlugin) {
    super(leaf);
    this.pages = new ShellPageRegistry({
      app: this.app,
      plugin: this.plugin,
      shellView: this,
      getRootEl: () => this.root,
      getMainPaneEl: () => this.mainPane,
      getModuleSlotEl: module => this.slotManager.getSlot(this.mainPane, module),
      getContextPaneEl: () => this.contextPane,
      getCurrentRenderId: () => this.currentRenderId,
      isShellActive: () => this.isShellActive(),
      switchModule: (module, pushHistory) => this.switchModule(module, pushHistory),
      getWorkspace: () => this.getWorkspace(),
      selectFolder: (folderPath, pushHistory) => this.selectFolder(folderPath, pushHistory),
      selectNode: (node, pushHistory) => this.selectNode(node, pushHistory),
      toNode: path => this.toNode(path),
      openNode: (node, options) => this.openNode(node, options),
      openFileByPath: (path, options) => this.openFileByPath(path, options),
      formatBytes: bytes => this.formatBytes(bytes),
      formatSnapshotTime: value => this.formatSnapshotTime(value),
      formatNextRun: value => this.formatNextRun(value),
      xWatchLabel: xWatch => this.xWatchLabel(xWatch),
      metric: (parent, label, value, detail) => this.metric(parent, label, value, detail),
      actionButton: (parent, label, action) => this.actionButton(parent, label, action),
      createWorkbenchActionButton: (parent, label, icon, cls, title) =>
        this.createWorkbenchActionButton(parent, label, icon, cls, title),
      contextField: (parent, label, value) => this.contextField(parent, label, value),
      openGlobalAgentDock: (prompt, nodeOverride) => this.openGlobalAgentDock(prompt, nodeOverride),
      renderTaskList: (parent, tasks, mini) => this.renderTaskList(parent, tasks, mini),
      renderArtifactList: (parent, artifacts) => this.renderArtifactList(parent, artifacts),
      renderMain: () => this.renderMain(),
      renderModeRail: () => this.renderModeRail(),
      renderNavigator: () => this.renderNavigator(),
      renderContext: () => this.renderContext(),
      updateIndexStatus: () => this.updateIndexStatus(),
      recordHistoryState: push => this.recordHistoryState(push),
      getSelectedNode: () => this.selectedNode,
      setSelectedNode: node => { this.selectedNode = node; },
      getContextTab: () => this.contextTab,
      setContextTab: tab => { this.contextTab = tab; },
      isContextPaneCollapsed: () => this.contextPaneCollapsed,
      toggleContextPane: force => this.toggleContextPane(force),
      setGraphScope: scope => { this.graphScope = scope; },
      toggleFavorite: path => this.toggleFavorite(path),
      openNoteEditorModal: node => this.openNoteEditorModal(node),
      openNoteDeleteModal: node => this.openNoteDeleteModal(node),
      applyModuleSurfacePolicy: module => this.applyModuleSurfacePolicy(module),
      updateNavigationContextToggleBtn: () => this.updateNavigationContextToggleBtn(),
      refreshIntelligence: () => this.refreshIntelligence(),
      runXWatch: () => this.runXWatch(),
      getIntelligenceFilter: () => this.intelligenceFilter,
      setIntelligenceFilter: filter => { this.intelligenceFilter = filter; },
      getIntelligencePlatformFilter: () => this.intelligencePlatformFilter,
      setIntelligencePlatformFilter: platform => { this.intelligencePlatformFilter = platform; },
      renderIntelligence: () => this.renderIntelligence(),
      markModulesDirty: (...modules) => this.slotManager.markDirty(...modules),
      refreshScheduleIfActive: () => this.refreshScheduleIfActive(),
      registerDomEvent: (el, type, handler) => this.registerDomEvent(el, type, handler),
    });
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
    this.pages.getImageGovernancePanel().showCandidates();
    if (this.plugin.store.getSnapshot().activeModule === "overview") this.renderMain();
    else this.switchModule("overview");
  }

  async onOpen(): Promise<void> {
    this.slotManager.reset();
    this.contentEl.empty();
    this.contentEl.addClass("aos-view-content");
    this.root = this.contentEl.createDiv({ cls: "aos-shell" });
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
      if (change.structureChanged || change.contentChanged) {
        this.slotManager.markDirty("overview", "inspiration", "schedule", "intelligence");
      }
      if (change.structureChanged || change.contentChanged || change.relationsChanged) {
        this.slotManager.markDirty("study", "navigation", "knowledge");
      }
      if (state.selectedFilePath && (change.structureChanged || change.contentChanged)) {
        this.selectedNode = this.toNode(state.selectedFilePath);
      }
      const navigatorChanged = change.structureChanged;
      const mainChanged = (state.activeModule === "overview" && (change.structureChanged || change.contentChanged))
        || (state.activeModule === "inspiration" && (change.structureChanged || change.contentChanged))
        || (state.activeModule === "intelligence" && (change.structureChanged || change.contentChanged))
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
      this.modeRailView?.updateErrorReviewBadge();
      if (navigatorChanged) this.renderNavigator();
      if (state.activeModule === "overview" && mainChanged) { this.slotManager.clearDirty("overview"); this.renderOverview(); }
      if (state.activeModule === "inspiration" && mainChanged) { this.slotManager.clearDirty("inspiration"); this.renderMain(true); }
      if (state.activeModule === "intelligence" && mainChanged) { this.slotManager.clearDirty("intelligence"); this.renderMain(true); }
      if (state.activeModule === "study" && mainChanged) { this.slotManager.clearDirty("study"); this.pages.studyPage?.refresh(); }
      if (state.activeModule === "knowledge" && mainChanged) { this.slotManager.clearDirty("knowledge"); this.scheduleKnowledgeGraphRefresh(); }
      if (contextChanged) this.renderContext();
    });
    this.unsubscribeHamasxiang = this.plugin.hamasxiangAdapter.subscribe(() => {
      this.slotManager.markDirty("overview", "collection", "tasks", "intelligence", "inspiration", "logs");
      const module = this.plugin.store.getSnapshot().activeModule;
      if (module === "tasks") {
        this.slotManager.clearDirty("tasks");
        this.pages.tasksPage?.onDaemonUpdate?.();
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
      this.slotManager.markDirty("overview");
      if (this.plugin.store.getSnapshot().activeModule !== "overview") return;
      if (!this.isShellActive()) {
        this.deferSurfaceRefresh({ main: true });
        return;
      }
      this.slotManager.clearDirty("overview");
      this.renderOverview();
    });

    this.updateIndexStatus();
    this.plugin.logBus.append("success", "shell.lifecycle", "Aetheric OS Shell 已就绪");
  }

  async onClose(): Promise<void> {
    this.plugin.navigationHistory.unregisterShell(this);
    this.currentRenderId += 1;
    this.cancelKnowledgeGraphRefresh();
    this.pages.disposeAll();
    this.slotManager.reset();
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
    this.contentEl.removeClass("aos-view-content");
  }

  onResize(): void {
    super.onResize();
    this.pages.onResize();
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
      this.pages.onResize();
    }, 200);
  }

  handleActiveDocument(file: TFile | null): void {
    const nextFolder = this.captureActiveDocumentFolder(file);
    if (!nextFolder || this.plugin.store.getSnapshot().activeModule !== "knowledge") return;
    this.pages.atlasPage?.refresh();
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
    this.modeRailView?.updateErrorReviewBadge();
    if (pending.navigator) this.renderNavigator();
    if (pending.main) this.renderMain();
    if (pending.context) this.renderContext();
    const syncMs = performance.now() - activationStartedAt;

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
      ...(state.activeModule === "study" ? { studySession: this.pages.getStudySessionSnapshot() } : {}),
      ...(state.activeModule === "inspiration" ? { inspirationRecycleOpen: this.inspirationRecycleOpen } : {}),
    };
  }

  restoreNavigationSnapshot(snapshot: AethericShellHistorySnapshot): void {
    const activeModule = snapshot.activeModule as AethericModule;
    const rawContextTab = snapshot.contextTab as string;
    this.contextTab = (rawContextTab === "outline" || rawContextTab === "relations") ? rawContextTab : "overview";
    if (["current-file", "current-folder", "current-workspace", "current-tag", "vault"].includes(snapshot.graphScope ?? "")) {
      this.graphScope = snapshot.graphScope as GraphScope;
    }
    this.graphFolderPath = snapshot.graphFolderPath;
    const targetRecycleOpen = activeModule === "inspiration" && Boolean(snapshot.inspirationRecycleOpen);
    if (this.inspirationRecycleOpen !== targetRecycleOpen) {
      this.inspirationRecycleOpen = targetRecycleOpen;
      this.slotManager.markDirty("inspiration");
    }
    if (snapshot.studySession) {
      this.slotManager.markDirty("study");
      this.pages.restoreStudySessionSnapshot(snapshot.studySession, this.plugin.store.getSnapshot().activeModule);
    }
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
        [state.selectedWorkspaceId]: { folderPath: state.selectedFolderPath, selectedFilePath: node?.path ?? null },
      },
    }, false);

    if (activeModule !== this.plugin.store.getSnapshot().activeModule) {
      this.switchModule(activeModule, false);
    } else if (activeModule !== "study" || !snapshot.studySession) {
      this.renderModeRail();
      this.renderNavigator();
      this.renderMain();
      this.renderContext();
    }
    this.navigatorView?.syncSelectedFile(node?.path ?? null);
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
    this.slotManager.markDirty("navigation", "knowledge");
    this.getModeRailView().syncActiveState(targetModule, this.inspirationRecycleOpen);
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
    if (pushHistory) this.recordHistoryState(true);
    this.plugin.logBus.append("info", "navigation.folder", `已进入目录：${normalized}`);
  }

  refreshRecent(): void {
    const recentCount = this.navigator?.querySelector<HTMLElement>("[data-aos-quick='recent'] .aos-quick-count");
    if (recentCount) recentCount.textContent = `${this.plugin.store.getSnapshot().recentFilePaths.length}`;
    this.slotManager.markDirty("overview");
    if (this.plugin.store.getSnapshot().activeModule !== "overview") return;
    if (this.refreshOverviewRecent()) return;
    if (!this.isShellActive()) {
      this.deferSurfaceRefresh({ main: true });
      return;
    }
    this.slotManager.clearDirty("overview");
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
        getInspirationRecycleCount: () => this.pages.getInspirationPage().getInspirationRecycleFiles().length,
        isInspirationRecycleOpen: () => this.inspirationRecycleOpen,
        openInspirationRecycleBin: () => this.pages.getInspirationPage().openRecycleBin(),
        getErrorReviewCount: () => this.pages.getDueErrorReviewCount(),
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
        getInspirationFiles: includeArchived => this.pages.getInspirationPage().getInspirationFiles(includeArchived),
        selectWorkspace: id => this.selectWorkspace(id),
        selectFolder: path => this.selectFolder(path),
        selectNode: node => this.selectNode(node),
        openNode: (node, options) => this.openNode(node, options),
        toNode: path => this.toNode(path),
        promptAddFolder: () => this.promptAddFolder(),
        openNoteEditorModal: path => this.openNoteEditorModal(path ? this.toNode(path) ?? undefined : undefined),
        showFavoriteFiles: () => this.showFavoriteFiles(),
        showRecentFiles: () => this.showRecentFiles(),
        switchModule: module => this.switchModule(module),
        toggleFavoriteFolder: path => this.toggleFavoriteFolder(path),
        applyPanelWidths: () => this.applyPanelWidths(),
      });
    }
    this.navigatorView.render(this.navigator);
  }

  public openDiagnosticsModal(): void {
    new AethericDiagnosticsModal(this.app, this.plugin).open();
  }

  private renderErrorBoundary(err: any): void {
    const module = this.plugin.store.getSnapshot().activeModule;
    renderShellErrorBoundary(this.slotManager.getSlot(this.mainPane, module), err, {
      app: this.app,
      onRetry: () => this.renderMain(),
      onOpenDiagnostics: () => this.openDiagnosticsModal(),
      onReturnHome: () => this.switchModule("overview"),
    });
  }

  private renderMain(forceRefresh = true): void {
    try {
      this.currentRenderId += 1;
      const module = this.plugin.store.getSnapshot().activeModule;
      this.applyModuleSurfacePolicy(module);

      if (module !== "collection") {
        this.plugin.analyticsService.setActive(false);
      }

      this.pages.renderModuleMain(module, this.mainPane, this.slotManager, forceRefresh, () => this.renderSchedule(), () => { this.currentRenderId += 1; });
    } catch (err: any) {
      console.error("[AethericOS] Error rendering main pane:", err);
      this.plugin.logBus.append("error", "shell.render", `${err?.message || err}`);
      this.renderErrorBoundary(err);
    }
  }

  private renderOverview(): void {
    this.pages.getOverviewPage().mount(this.slotManager.getSlot(this.mainPane, "overview"));
  }

  private createWorkbenchActionButton(
    parent: HTMLElement,
    label: string,
    icon: string,
    cls = "",
    title = label,
  ): HTMLButtonElement {
    return AosUI.workbenchAction(parent, label, icon, cls, title);
  }

  private renderKnowledgeAtlas(): void {
    this.currentRenderId += 1;
    const slot = this.slotManager.getSlot(this.mainPane, "knowledge");
    slot.empty();
    const state = this.plugin.store.getSnapshot();
    const folderPath = state.selectedFolderPath || this.getWorkspace()?.rootPaths[0] || "";
    this.pages.getAtlasPage().mount(slot, folderPath);
  }

  private renderNavigation(): void {
    this.pages.getNavigationPage().mount(this.slotManager.getSlot(this.mainPane, "navigation"));
  }

  private renderStudyPage(): void {
    this.pages.getStudyPage().mount(this.slotManager.getSlot(this.mainPane, "study"));
  }

  private updateNavigationContextToggleBtn(): void {
    this.pages.navigationPage?.updateNavigationContextToggleBtn();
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
          this.slotManager.markDirty("overview", "navigation", "inspiration", "study", "schedule", "knowledge");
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

  public renderContext(): void {
    this.pages.getContextPaneView().render(this.contextPane, this.root);
  }

  private renderIntelligence(): void {
    this.pages.renderIntelligence();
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
      || target.closest(".modal-container, .modal")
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

    if (activeModule === "schedule" && this.pages.schedulePage?.handleKeydown(event)) {
      consume();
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
    return formatXWatchLabel(xWatch);
  }

  private formatNextRun(value?: string): string {
    return formatShellNextRun(value);
  }

  private formatSnapshotTime(value: number): string {
    return formatShellSnapshotTime(value);
  }

  private switchModule(module: AethericModule, pushHistory = true): void {
    const previousModule = this.plugin.store.getSnapshot().activeModule;
    if (module === previousModule) {
      if (module === "inspiration" && this.inspirationRecycleOpen) {
        this.inspirationRecycleOpen = false;
        this.slotManager.markDirty("inspiration");
        this.getModeRailView().syncActiveState(module, false);
        this.renderMain();
        if (pushHistory) this.recordHistoryState(true);
      }
      return;
    }
    const startedAt = performance.now();
    if (this.inspirationRecycleOpen) {
      this.inspirationRecycleOpen = false;
      this.slotManager.markDirty("inspiration");
    }
    this.plugin.store.patch({ activeModule: module });
    this.getModeRailView().syncActiveState(module, this.inspirationRecycleOpen);
    const navigationSurfaceChanged = previousModule === "navigation" || module === "navigation";
    if (navigationSurfaceChanged) this.renderNavigator();
    this.renderMain(false);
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
    this.slotManager.markDirty("overview", "navigation", "knowledge", "inspiration", "intelligence", "study");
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
    this.plugin.store.patch({
      selectedFilePath: node.path,
      workspaceHistory: {
        ...state.workspaceHistory,
        [state.selectedWorkspaceId]: { folderPath: state.selectedFolderPath, selectedFilePath: node.path },
      },
    });
    this.navigatorView?.syncSelectedFile(node.path);

    if (state.activeModule === "navigation") {
      this.pages.getNavigationPage().onNodeSelected(node);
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

    const leaf = this.app.workspace.getLeaf("tab");
    try {
      await leaf.openFile(file);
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
    if (items.length > 0) this.selectNode(items[0]);
  }

  private showFavoriteFiles(): void {
    this.switchModule("navigation");
    const items = this.plugin.store.getSnapshot().favoritePaths.map(path => this.toNode(path)).filter((node): node is KnowledgeNodeViewModel => node !== null);
    if (items.length > 0) this.selectNode(items[0]);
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
    this.slotManager.markDirty("overview");
    this.renderNavigator();
    if (state.activeModule === "navigation") this.renderMain();
    this.plugin.logBus.append("info", "navigation.favorite-folder", `${exists ? "取消收藏目录" : "收藏目录"}：${path}`);
  }

  private renderArtifactList(parent: HTMLElement, artifacts: readonly OperationArtifact[]): void {
    renderArtifactList(parent, artifacts);
  }

  private renderTaskList(parent: HTMLElement, tasks: OperationTask[], mini: boolean): void {
    renderTaskList(parent, tasks, mini, task => this.handleTaskAction(task));
  }

  private handleTaskAction(task: OperationTask): void {
    handleDaemonTaskAction(task, {
      app: this.app,
      refresh: () => void this.plugin.hamasxiangAdapter.refresh(true),
      runXWatch: () => void this.runXWatch(),
      openFileByPath: relPath => void this.openFileByPath(relPath),
      switchToTasks: () => this.switchModule("tasks"),
    });
  }

  private promptAddFolder(): void {
    const folders = this.app.vault.getAllLoadedFiles()
      .filter((f): f is TFolder => f instanceof TFolder)
      .map(f => f.path)
      .filter(Boolean);
    new FolderSuggestModal(this.app, folders, selectedFolder => {
      this.toggleFavoriteFolder(selectedFolder);
    }).open();
  }

  private metric(parent: HTMLElement, label: string, value: string, detail: string): HTMLDivElement {
    return AosUI.metric(parent, label, value, detail);
  }

  private refreshOverviewRecent(): boolean {
    if (this.plugin.store.getSnapshot().activeModule === "overview" && this.pages.overviewPageView) {
      this.slotManager.clearDirty("overview");
      this.pages.overviewPageView.refresh();
      return true;
    }
    return false;
  }

  private async openGlobalAgentDock(prompt?: string, nodeOverride?: KnowledgeNodeViewModel | null): Promise<boolean> {
    const node = nodeOverride === undefined ? this.selectedNode : nodeOverride;
    const finalPrompt = prompt?.trim()
      || (node ? `请读取笔记 [[${node.path}]]，结合当前工作域上下文协助分析与沉淀：\n` : "");
    if (finalPrompt) {
      this.pages.prefillHermesPrompt(finalPrompt);
    }
    this.switchModule("tasks");
    const target = node ? node.path : "工作台";
    this.plugin.logBus.append("info", "agent.dock", `已转入 Hermes 作战室并预填指令（${target}）`);
    return Boolean(finalPrompt);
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

  private async renderSchedule(): Promise<void> {
    if (this.plugin.store.getSnapshot().activeModule !== "schedule") return;
    // Plan ledger execution contract hooks (routed to SchedulePage):
    // if (item.execution.mode === "agent")
    // planLedger.completeExecution(item.item_id, {}, item.execution.run_id)
    // Agent 任务必须按「排队 → 执行 → 验收」状态机推进
    // selectedItem.completion_receipt?.result_path || selectedItem.execution.artifact_path
    this.slotManager.clearDirty("schedule");
    await this.pages.getSchedulePage().mount(this.slotManager.getSlot(this.mainPane, "schedule"));
    this.slotManager.markMounted("schedule");
  }

  public refreshScheduleIfActive(): void {
    this.slotManager.markDirty("schedule");
    if (this.plugin.store.getSnapshot().activeModule === "schedule") {
      void this.renderSchedule();
    }
  }

  private contextField(parent: HTMLElement, label: string, value: string): void {
    renderContextField(parent, label, value);
  }

  private actionButton(parent: HTMLElement, label: string, action: () => void | Promise<void>): HTMLButtonElement {
    return createShellAsyncActionButton(this.plugin, parent, label, action);
  }

  private formatBytes(bytes: number): string {
    return formatShellBytes(bytes);
  }

  private openFileByPath(path: string, options?: { newTab?: boolean }): void {
    this.getNoteActions().openFileByPath(path, options);
  }

  public openNoteInReader(file: TFile): void {
    const folderPath = file.parent?.path && file.parent.path !== "/" ? normalizePath(file.parent.path) : "";
    const state = this.plugin.store.getSnapshot();
    const matchedWs = this.plugin.settings.workspaces.find(w => this.isPathWithinWorkspace(file.path, w.rootPaths));
    const wsId = matchedWs?.id ?? state.selectedWorkspaceId;
    this.inspirationRecycleOpen = false;
    this.plugin.store.patch({
      selectedWorkspaceId: wsId, selectedFolderPath: folderPath, selectedFilePath: file.path,
      expandedFolderPaths: folderPath ? this.getPathChain(folderPath) : state.expandedFolderPaths,
      folderTreeVisible: true, searchQuery: "", activeModule: "navigation",
      workspaceHistory: { ...state.workspaceHistory, [wsId]: { folderPath, selectedFilePath: file.path } },
    });
    this.selectedNode = this.toNode(file.path) ?? buildFallbackKnowledgeNode(this.app, file, folderPath);
    this.topBarView?.updateWorkspacePicker(wsId);
    this.getModeRailView().syncActiveState("navigation", false);
    this.slotManager.markDirty("navigation");
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
    this.navigatorView?.syncSelectedFile(file.path);
    this.recordHistoryState(true);
    requestAnimationFrame(() => this.navigator?.querySelector(".aos-pillar-file-row.is-selected")?.scrollIntoView({ block: "nearest" }));
  }

  private async addInspiration(text: string, metadata: { sourceNotePath?: string; area?: string } = {}): Promise<void> {
    await this.pages.getInspirationPage().addInspiration(text, metadata);
    this.slotManager.markDirty("overview", "inspiration");
    if (this.pages.overviewPageView) this.pages.overviewPageView.refresh();
    if (this.plugin.store.getSnapshot().activeModule === "inspiration") this.renderMain();
  }
}
