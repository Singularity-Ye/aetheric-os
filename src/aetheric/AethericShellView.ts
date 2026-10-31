import {
  App,
  FuzzySuggestModal,
  ItemView,
  MarkdownRenderer,
  Menu,
  Modal,
  Notice,
  TFile,
  TFolder,
  WorkspaceLeaf,
  normalizePath,
  requestUrl,
  setIcon,
} from "obsidian";
import ScriptoriumPlugin from "../main";
import { DEFAULT_SCHEDULE_SHORTCUTS, ScheduleShortcutSettings } from "../settings";
import { CompatAdapter } from "./CompatAdapter";
import type {
  HamasxiangAssetLinkReceipt,
  HamasxiangCaptureReceipt,
  HamasxiangPlatformHealthSnapshot,
} from "./HamasxiangAdapter";
import { capturePlatformLabel, dedupeCaptureUrls } from "./CaptureUrlUtils";
import {
  InspirationPage,
  type InspirationMediaRef,
  type InspirationMediaViewModel,
} from "./pages/InspirationPage";
import {
  CloudAssetPreviewModal,
  PermanentDeletionPreflight,
  PermanentNoteDeleteModal,
  type RecycleAttachmentCandidate,
} from "./pages/InspirationModals";
import { GitStatusItem } from "./operations/HamasxiangOperationsService";
import { ProcessRegistryEntry } from "./operations/ProcessRegistry";
import * as fs from "fs";
import * as path from "path";
import { LogDock } from "./LogDock";
import type {
  ImageGovernanceBatchReceipt,
  ImageRegistrationReceipt,
  ImageGovernanceCandidate,
  ImageGovernanceCandidateSort,
} from "./ImageGovernanceService";
import { sortImageGovernanceCandidates } from "./ImageGovernanceService";
import { CloudBotService, type CloudBotSnapshot } from "./services/CloudBotService";
import type { CreatePlanItemInput, PlanItem, PlanItemKind, PlanTodaySnapshot, UpdatePlanItemPatch } from "./PlanLedgerService";
import { OverviewPage } from "./pages/OverviewPage";
import { NavigationPage } from "./pages/NavigationPage";
import { AtlasPage } from "./pages/AtlasPage";
import { ContextPaneView } from "./ui/ContextPaneView";
import { ImageGovernancePanel } from "./pages/ImageGovernancePanel";
import { LogsPage } from "./pages/LogsPage";
import { TasksPage } from "./pages/TasksPage";
import { IntelligencePage } from "./pages/IntelligencePage";
import { CollectionPage } from "./pages/CollectionPage";
import { SchedulePage } from "./pages/SchedulePage";
import { ScheduleCreateModal, ScheduleShortcutModal } from "./pages/ScheduleModals";
import { NavigatorView } from "./ui/NavigatorView";
import { isGraphVisiblePath } from "./GraphVisibilityPolicy";
import { moduleUsesContextPane } from "./ModuleSurfacePolicy";
import {
  DEFAULT_WORKSPACE_SHORTCUTS,
  MODULE_SHORTCUT_IDS,
  WORKSPACE_SHORTCUT_DEFINITIONS,
  formatShortcut,
  normalizeWorkspaceShortcuts,
  serializeShortcutEvent,
  shortcutMatches,
  type WorkspaceShortcutId,
  type WorkspaceShortcutSettings,
} from "./WorkspaceKeymap";
import type {
  AethericShellHistoryHost,
  AethericShellHistorySnapshot,
} from "./NavigationHistoryService";
import {
  AethericModule,
  AethericWorkspace,
  GraphScope,
  IndexedFile,
  IntelligenceItem,
  KnowledgeNodeViewModel,
  ModuleLayoutState,
  OperationArtifact,
  OperationTask,
  WorkspaceCapability,
  CORE_MODULES,
  normalizeModuleLayout,
} from "./types";

export const AETHERIC_SHELL_VIEW = "aetheric-os-shell-view";

// 时间轴按 15 分钟吸附；保留一个完整的最后时间块，避免把 24:00 写入账本。
const SCHEDULE_DAY_START = 6 * 60;
const SCHEDULE_DAY_END = 24 * 60 - 15;
const SCHEDULE_STEP = 15;
// Coalesce Obsidian's create/modify/metadata burst before replacing the graph
// host; otherwise every low-level event restarts a settled simulation.
const KNOWLEDGE_GRAPH_REFRESH_DEBOUNCE_MS = 180;

type ScheduleShortcutName = keyof ScheduleShortcutSettings;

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

const GRAPH_SCOPE_OPTIONS: ReadonlyArray<{ scope: GraphScope; label: string; icon: string; hint: string }> = [
  { scope: "current-folder", label: "当前目录", icon: "folder-tree", hint: "只看当前阅览目录" },
  { scope: "current-file", label: "当前笔记", icon: "file-text", hint: "当前笔记与一层双链" },
  { scope: "current-tag", label: "当前标签", icon: "tag", hint: "按当前笔记标签聚合" },
  { scope: "current-workspace", label: "整个工作域", icon: "layout-dashboard", hint: "查看当前工作域入口" },
  { scope: "vault", label: "全库对照", icon: "globe-2", hint: "高密度调试视图" },
];

function scheduleMinutes(value: string): number {
  const [hourRaw, minuteRaw] = value.split(":");
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;
  return hour * 60 + minute;
}

function minutesToScheduleTime(minutes: number): string {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function snapMinutes(minutes: number, step = 15): number {
  return Math.round(minutes / step) * step;
}

function parseLocalDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
}

function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getWeekDates(dateText: string): string[] {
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

const MODULES: Array<{ id: AethericModule; label: string; icon: string }> = [
  { id: "overview", label: "总览", icon: "layout-dashboard" },
  { id: "schedule", label: "日程", icon: "calendar-days" },
  { id: "navigation", label: "导航", icon: "compass" },
  { id: "collection", label: "采集", icon: "radio-tower" },
  { id: "tasks", label: "任务", icon: "clipboard-list" },
  { id: "intelligence", label: "情报", icon: "chart-no-axes-combined" },
  { id: "inspiration", label: "灵感", icon: "lightbulb" },
  { id: "knowledge", label: "图谱", icon: "git-branch" },
  { id: "logs", label: "日志", icon: "file-terminal" },
];

export type ContextTab = "overview" | "outline" | "relations" | "preview";

interface NoteEditorDraft {
  path: string;
  content: string;
}

export class AethericShellView extends ItemView implements AethericShellHistoryHost {
  private root!: HTMLDivElement;
  private modeRail!: HTMLDivElement;
  private navigator!: HTMLDivElement;
  private mainPane!: HTMLDivElement;
  private contextPane!: HTMLDivElement;
  private contextPaneCollapsed = false;
  private contextFloatingStrip: HTMLButtonElement | null = null;
  private navigationContextToggleBtn: HTMLButtonElement | null = null;
  private indexStatus!: HTMLSpanElement;
  private commandInput!: HTMLInputElement;
  private workspaceSelect!: HTMLSelectElement;
  private logDock: LogDock | null = null;
  private unsubscribeIndex: (() => void) | null = null;
  private unsubscribeHamasxiang: (() => void) | null = null;
  private unsubscribeImageGovernance: (() => void) | null = null;
  private unsubscribeAnalytics: (() => void) | null = null;
  private gitChanges: GitStatusItem[] | null = [];
  private isScanningGit = false;
  private gitAcknowledgement = false;
  private gitCommitMsg = "";
  private isRunningGitSync = false;
  private analyticsSearchQuery = "";
  private ledgerDisplayLimit = 50;
  private isDedupEnabled: boolean | null = null;
  private intelligenceFilter: "attention" | "relevant" | "all" = "attention";
  private intelligencePlatformFilter = "all";
  private imageGovernanceExpanded = false;


  private getWorkspaceEmoji(icon: string | undefined | null): string {
    if (!icon) return "◇";
    if (icon === "frog") return "🐸";
    if (icon === "pinecone") return "🌲";
    if (icon === "tree-pine") return "🌲";
    if (icon === "feather") return "✒️";
    if (icon === "book-open") return "📚";
    if (icon === "swords") return "⚔️";
    return icon;
  }
  private isTogglingDedup = false;
  private contextTab: ContextTab = "overview";
  private collectionTab = "dashboard";
  private collectionRenderToken = 0;
  private collectionTabToken = 0;
  private envConfig: Record<string, string> = {};
  private envLastModified = 0;
  private envLoading = false;
  private envLoaded = false;
  private selectedNode: KnowledgeNodeViewModel | null = null;
  private commandResults!: HTMLDivElement;
  private commandMatches: KnowledgeNodeViewModel[] = [];
  private graphScope: GraphScope = "current-workspace";
  /** Physical folder shared by the directory map and relationship projection. */
  private graphFolderPath: string | undefined;
  /** Latest real Markdown context, independent from the shell's stale selection store. */
  private activeDocumentFolderPath: string | undefined;
  private atlasFilterQuery = "";
  private atlasGraphEngine: "native" | "canvas" = "native";
  private atlasGraphScope: "current-folder" | "current-file" = "current-folder";
  private atlasPage: AtlasPage | null = null;
  private collectionPage: CollectionPage | null = null;
  private schedulePage: SchedulePage | null = null;
  private tasksPage: TasksPage | null = null;
  private navigatorView: NavigatorView | null = null;
  private nativeGraphView: any = null;
  private nativeGraphLeaf: any = null;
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
  private get inspirationRecycleOpen(): boolean {
    return this.getInspirationPage().isRecycleOpen;
  }
  private set inspirationRecycleOpen(value: boolean) {
    this.getInspirationPage().isRecycleOpen = value;
  }
  private get inspirationAttachInFlight(): Set<string> {
    return this.getInspirationPage().attachInFlight;
  }
  private schedulePreviewOverrides = new Map<string, { date: string; start: string; end: string }>();
  private scheduleRenderToken = 0;
  private scheduleDetailOpen = false;
  private selectedScheduleItemId: string | null = null;
  private scheduleKeyboardUpdates = new Set<string>();
  private moduleLayoutEditing = false;
  private draggedModule: AethericModule | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: ScriptoriumPlugin) {
    super(leaf);
      }

  getViewType(): string {
    return AETHERIC_SHELL_VIEW;
  }

  getDisplayText(): string {
    return "松果天工台 · Aetheric OS";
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

    this.applyPanelWidths();
    this.renderModeRail();
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
    this.registerDomEvent(document, "keydown", event => this.handleShellShortcut(event as KeyboardEvent), true);
    this.plugin.navigationHistory.registerShell(this);
    this.recordHistoryState(true);

    this.logDock = new LogDock(this.root, this.plugin.logBus, {
      getState: () => this.plugin.store.getSnapshot(),
      onStateChange: patch => {
        const state = this.plugin.store.getSnapshot();
        this.plugin.store.patch({ logDock: { ...state.logDock, ...patch } });
      },
    });

    this.unsubscribeIndex = this.plugin.indexService.subscribe(change => {
      const state = this.plugin.store.getSnapshot();
      if (state.selectedFilePath && (change.structureChanged || change.contentChanged)) {
        this.selectedNode = this.toNode(state.selectedFilePath);
      }
      const navigatorChanged = change.structureChanged;
      const listChanged = state.activeModule === "navigation" && (change.structureChanged || change.contentChanged);
      const mainChanged = (state.activeModule === "overview" && (change.structureChanged || change.contentChanged))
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
    this.clearScheduleInteractionOverlays();
    this.overviewPageView?.unmount();
    this.overviewPageView = null;
    this.navigationPage?.unmount();
    this.navigationPage = null;
    this.contextPaneView?.unmount();
    this.contextPaneView = null;
    this.imageGovernancePanel?.unmount();
    this.imageGovernancePanel = null;
    this.currentRenderId += 1;
    this.collectionRenderToken += 1;
    this.collectionTabToken += 1;
    this.scheduleRenderToken += 1;
    this.cancelKnowledgeGraphRefresh();
    this.inspirationPage?.attachInFlight.clear();
    this.inspirationPage?.unmount();
    this.inspirationPage = null;
    this.atlasPage?.destroy();
    this.atlasPage = null;
    this.collectionPage?.dispose();
    this.collectionPage = null;
    this.schedulePage = null;
    this.navigatorView = null;
    this.disposeNativeGraphView();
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
    if (this.nativeGraphView && typeof this.nativeGraphView.onResize === "function") {
      this.nativeGraphView.onResize();
    }
  }

  getSelectedNodePath(): string | null {
    return this.selectedNode?.path ?? this.plugin.store.getSnapshot().selectedFilePath;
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
      if (this.nativeGraphView && typeof this.nativeGraphView.onResize === "function") {
        this.nativeGraphView.onResize();
      }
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
    this.commandInput.value = "";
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
    const topbar = this.root.createDiv({ cls: "aos-topbar" });
    const brand = topbar.createDiv({ cls: "aos-brand" });
    brand.createSpan({ cls: "aos-brand-mark", text: "♜" });
    const brandText = brand.createDiv();
    brandText.createDiv({ cls: "aos-brand-title", text: "松果天工台 · Aetheric OS" });
    brandText.createDiv({ cls: "aos-brand-subtitle", text: "Agent Operations & Knowledge System" });

    this.workspaceSelect = topbar.createEl("select", { cls: "aos-workspace-select" });
    for (const workspace of this.plugin.settings.workspaces) {
      this.workspaceSelect.createEl("option", { value: workspace.id, text: `${this.getWorkspaceEmoji(workspace.icon)} ${workspace.name}` });
    }
    this.workspaceSelect.value = this.plugin.store.getSnapshot().selectedWorkspaceId;
    this.workspaceSelect.addEventListener("change", () => this.selectWorkspace(this.workspaceSelect.value));

    const command = topbar.createDiv({ cls: "aos-command-center" });
    command.createSpan({ cls: "aos-command-icon", text: "⌕" });
    this.commandInput = command.createEl("input", {
      cls: "aos-command-input",
      attr: { placeholder: "搜索 / > 命令 / @ Agent / / Skill / # 范围" },
    });
    this.commandInput.addEventListener("input", () => this.handleCommandInput());
    this.commandInput.addEventListener("keydown", event => {
      if (event.key === "Escape") this.hideCommandResults();
      if (event.key === "Enter") {
        const value = this.commandInput.value.trim();
        if (this.commandMatches.length && value && !/^[>@/#]/.test(value)) this.chooseCommandNode(this.commandMatches[0]);
        else this.executeCommandCenter(value);
      }
    });
    const syntax = command.createDiv({ cls: "aos-command-syntax" });
    for (const token of [">命令", "@Agent", "/Skill", "#范围"]) syntax.createSpan({ text: token });
    this.commandResults = command.createDiv({ cls: "aos-command-results is-hidden" });
    this.registerDomEvent(document, "pointerdown", event => {
      if (!command.contains(event.target as Node)) this.hideCommandResults();
    });

    const status = topbar.createDiv({ cls: "aos-system-status" });
    status.createSpan({ cls: "aos-status-dot" });
    status.createSpan({ text: "在线" });
    this.indexStatus = status.createSpan({ cls: "aos-index-status" });

    const actions = topbar.createDiv({ cls: "aos-topbar-actions" });
    const agentButton = actions.createEl("button", {
      cls: "aos-topbar-button aos-global-agent-button",
      attr: {
        type: "button",
        "aria-label": "打开全局蛤蟆祥 Agent",
        title: "打开当前选中笔记与 Copilot；未选中笔记时打开空白页和文件目录",
      },
    });
    const agentIcon = agentButton.createSpan({ cls: "aos-topbar-button-icon" });
    setIcon(agentIcon, "bot");
    agentButton.createSpan({ cls: "aos-topbar-button-label", text: "Agent" });
    agentButton.addEventListener("click", () => void this.openGlobalAgentDock());

    const nativeButton = actions.createEl("button", {
      cls: "aos-topbar-button",
      attr: { type: "button", title: "切换天工台外观与 Obsidian 原生界面" },
    });
    const nativeIcon = nativeButton.createSpan({ cls: "aos-topbar-button-icon" });
    const nativeLabel = nativeButton.createSpan({ cls: "aos-topbar-button-label" });
    const updateNativeButton = (applied: boolean): void => {
      nativeIcon.empty();
      setIcon(nativeIcon, applied ? "eye" : "eye-off");
      nativeLabel.setText(applied ? "恢复原生界面" : "隐藏原生界面");
      nativeButton.setAttribute("aria-label", applied ? "恢复原生界面" : "隐藏原生界面");
      nativeButton.classList.toggle("is-applied", applied);
    };
    updateNativeButton(this.plugin.nativeUi.isApplied());
    nativeButton.addEventListener("click", () => void this.plugin.toggleNativeUi().then(applied => {
      updateNativeButton(applied);
    }));
  }

  private renderModeRail(): void {
    this.modeRail.empty();
    const state = this.plugin.store.getSnapshot();
    const layout = normalizeModuleLayout(state.moduleLayout);
    const active = state.activeModule;
    this.modeRail.classList.toggle("is-editing", this.moduleLayoutEditing);

    const modulesById = new Map(MODULES.map(module => [module.id, module]));
    const visibleModules = this.getVisibleModuleOrder(layout);
    const shortcutSettings = normalizeWorkspaceShortcuts(this.plugin.settings.workspaceShortcuts);
    for (const id of visibleModules) {
      const module = modulesById.get(id);
      if (!module) continue;
      const item = this.modeRail.createDiv({ cls: "aos-mode-item" });
      item.dataset.moduleId = module.id;
      item.draggable = this.moduleLayoutEditing;
      item.classList.toggle("is-dragging", this.draggedModule === module.id);

      const button = item.createEl("button", { cls: "aos-mode-button" });
      button.classList.toggle("is-active", module.id === active);
      const shortcut = shortcutSettings[MODULE_SHORTCUT_IDS[module.id]];
      const tooltip = shortcut ? `${module.label} · ${formatShortcut(shortcut)}` : module.label;
      button.setAttribute("aria-label", this.moduleLayoutEditing ? `${tooltip} · 拖动排序` : tooltip);
      button.setAttribute("data-tooltip-position", "right");
      if (shortcut) button.setAttribute("aria-keyshortcuts", shortcut);
      if (this.moduleLayoutEditing) {
        const handle = button.createSpan({ cls: "aos-mode-drag-handle", text: "⋮⋮" });
        handle.setAttribute("aria-hidden", "true");
      }
      const icon = button.createSpan({ cls: "aos-mode-icon" });
      setIcon(icon, module.icon);
      button.createSpan({ cls: "aos-mode-label", text: module.label });
      button.addEventListener("click", () => this.switchModule(module.id));

      if (this.moduleLayoutEditing && !CORE_MODULES.includes(module.id)) {
        const hide = item.createEl("button", {
          cls: "aos-mode-action",
          attr: { "aria-label": `隐藏${module.label}`, title: `隐藏${module.label}` },
        });
        setIcon(hide, "eye-off");
        hide.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          this.setModuleHidden(module.id, true);
        });
      }

      if (this.moduleLayoutEditing) this.bindModuleDrag(item, module.id);
    }
    const recycleFiles = this.getInspirationRecycleFiles();
    const recycleItem = this.modeRail.createDiv({ cls: "aos-mode-item aos-mode-recycle-item" });
    const recycleButton = recycleItem.createEl("button", {
      cls: "aos-mode-button aos-mode-recycle-button",
      attr: {
        "aria-label": `回收站 · ${recycleFiles.length} 条已回收灵感`,
        "data-tooltip-position": "right",
        title: "打开工作台回收站；可恢复或彻底删除已回收灵感",
      },
    });
    recycleButton.classList.toggle("is-active", this.inspirationRecycleOpen);
    const recycleIcon = recycleButton.createSpan({ cls: "aos-mode-icon" });
    setIcon(recycleIcon, "trash-2");
    recycleButton.createSpan({ cls: "aos-mode-label", text: recycleFiles.length ? `回收站 ${recycleFiles.length}` : "回收站" });
    recycleButton.addEventListener("click", () => this.openInspirationRecycleBin());
    const spacer = this.modeRail.createDiv({ cls: "aos-mode-spacer" });
    spacer.setAttribute("aria-hidden", "true");
    if (this.moduleLayoutEditing) {
      const editHint = this.modeRail.createDiv({ cls: "aos-mode-edit-hint", text: "拖动排序 · 隐藏模块" });
      editHint.setAttribute("aria-live", "polite");
      const restore = this.modeRail.createEl("button", {
        cls: "aos-mode-button aos-mode-edit-button",
        attr: { title: "恢复隐藏模块" },
      });
      const restoreIcon = restore.createSpan({ cls: "aos-mode-icon" });
      setIcon(restoreIcon, "eye");
      restore.createSpan({ cls: "aos-mode-label", text: layout.hidden.length ? `恢复 (${layout.hidden.length})` : "无隐藏" });
      restore.disabled = layout.hidden.length === 0;
      restore.addEventListener("click", event => this.openRestoreMenu(event, layout.hidden));

      const reset = this.modeRail.createEl("button", {
        cls: "aos-mode-button aos-mode-edit-button",
        attr: { title: "恢复默认顺序并显示全部模块" },
      });
      const resetIcon = reset.createSpan({ cls: "aos-mode-icon" });
      setIcon(resetIcon, "rotate-ccw");
      reset.createSpan({ cls: "aos-mode-label", text: "默认" });
      reset.addEventListener("click", () => this.resetModuleLayout());
    }
    const shortcutHelp = this.modeRail.createEl("button", {
      cls: "aos-mode-button aos-mode-shortcut-help",
      attr: { title: "查看工作台快捷键说明" },
    });
    const shortcutIcon = shortcutHelp.createSpan({ cls: "aos-mode-icon" });
    setIcon(shortcutIcon, "keyboard");
    shortcutHelp.createSpan({ cls: "aos-mode-label", text: "快捷键" });
    shortcutHelp.addEventListener("click", () => {
      new WorkspaceShortcutModal(this.app, this.plugin, () => this.renderModeRail()).open();
    });
    const settings = this.modeRail.createEl("button", { cls: "aos-mode-button aos-mode-settings-button" });
    const icon = settings.createSpan({ cls: "aos-mode-icon" });
    setIcon(icon, this.moduleLayoutEditing ? "check" : "settings-2");
    settings.createSpan({ cls: "aos-mode-label", text: this.moduleLayoutEditing ? "完成" : "编辑布局" });
    settings.setAttribute("aria-label", this.moduleLayoutEditing ? "完成布局编辑" : "编辑左侧模块布局");
    settings.addEventListener("click", () => {
      this.moduleLayoutEditing = !this.moduleLayoutEditing;
      this.draggedModule = null;
      this.renderModeRail();
    });
  }

  private getVisibleModuleOrder(layout = normalizeModuleLayout(this.plugin.store.getSnapshot().moduleLayout)): AethericModule[] {
    return layout.order.filter(id => !layout.hidden.includes(id));
  }

  private bindModuleDrag(item: HTMLDivElement, module: AethericModule): void {
    item.addEventListener("dragstart", event => {
      if (!this.moduleLayoutEditing) return;
      this.draggedModule = module;
      item.classList.add("is-dragging");
      const dragEvent = event as DragEvent;
      if (dragEvent.dataTransfer) {
        dragEvent.dataTransfer.effectAllowed = "move";
        dragEvent.dataTransfer.setData("text/plain", module);
      }
    });
    item.addEventListener("dragover", event => {
      if (!this.moduleLayoutEditing || !this.draggedModule || this.draggedModule === module) return;
      event.preventDefault();
      const rect = item.getBoundingClientRect();
      item.classList.toggle("is-drop-before", (event as DragEvent).clientY < rect.top + rect.height / 2);
      item.classList.toggle("is-drop-after", (event as DragEvent).clientY >= rect.top + rect.height / 2);
    });
    item.addEventListener("dragleave", () => {
      item.classList.remove("is-drop-before", "is-drop-after");
    });
    item.addEventListener("drop", event => {
      if (!this.moduleLayoutEditing || !this.draggedModule || this.draggedModule === module) return;
      event.preventDefault();
      const rect = item.getBoundingClientRect();
      const after = (event as DragEvent).clientY >= rect.top + rect.height / 2;
      this.reorderModule(this.draggedModule, module, after);
      this.clearModuleDragState();
    });
    item.addEventListener("dragend", () => this.clearModuleDragState());
  }

  private clearModuleDragState(): void {
    this.draggedModule = null;
    this.modeRail.querySelectorAll(".aos-mode-item").forEach(element => {
      element.classList.remove("is-dragging", "is-drop-before", "is-drop-after");
    });
  }

  private updateModuleLayout(mutator: (layout: ModuleLayoutState) => ModuleLayoutState): void {
    const next = normalizeModuleLayout(mutator(normalizeModuleLayout(this.plugin.store.getSnapshot().moduleLayout)));
    this.plugin.store.patch({ moduleLayout: next });
    this.renderModeRail();
  }

  private reorderModule(source: AethericModule, target: AethericModule, after: boolean): void {
    this.updateModuleLayout(layout => {
      const order = layout.order.filter(id => id !== source);
      const targetIndex = order.indexOf(target);
      if (targetIndex < 0) order.push(source);
      else order.splice(targetIndex + (after ? 1 : 0), 0, source);
      return { ...layout, order };
    });
  }

  private setModuleHidden(module: AethericModule, hidden: boolean): void {
    if (CORE_MODULES.includes(module)) {
      new Notice("总览与导航是工作台锚点，不能隐藏");
      return;
    }
    const active = this.plugin.store.getSnapshot().activeModule;
    this.updateModuleLayout(layout => ({
      ...layout,
      hidden: hidden ? [...layout.hidden, module] : layout.hidden.filter(id => id !== module),
    }));
    if (hidden && active === module) {
      this.plugin.store.patch({ activeModule: "overview" });
      this.renderMain();
      this.renderContext();
    }
  }

  private openRestoreMenu(event: MouseEvent, hidden: AethericModule[]): void {
    if (!hidden.length) return;
    const menu = new Menu();
    for (const moduleId of hidden) {
      const module = MODULES.find(candidate => candidate.id === moduleId);
      if (!module) continue;
      menu.addItem(item => item
        .setTitle(`恢复 ${module.label}`)
        .setIcon(module.icon)
        .onClick(() => this.setModuleHidden(module.id, false)));
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle("恢复全部模块").setIcon("eye").onClick(() => this.resetModuleLayout()));
    menu.showAtMouseEvent(event);
  }

  private resetModuleLayout(): void {
    this.plugin.store.patch({
      moduleLayout: normalizeModuleLayout({
        order: MODULES.map(module => module.id),
        hidden: [],
      }),
    });
    this.renderModeRail();
    new Notice("左侧模块布局已恢复默认");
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

  private renderMain(): void {
    this.currentRenderId += 1;
    this.collectionRenderToken += 1;
    this.scheduleRenderToken += 1;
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
    this.mainPane.empty();

    if (module === "navigation") this.renderNavigation();
    else if (module === "knowledge") this.renderKnowledgeAtlas();
    else if (module === "schedule") this.renderSchedule();
    else if (module === "collection") this.renderCollection();
    else if (module === "tasks") this.renderTasks();
    else if (module === "intelligence") this.renderIntelligence();
    else if (module === "inspiration") this.renderInspiration();
    else if (module === "logs") this.renderLogsPage();
    else this.renderPlannedModule(module);
  }

  private renderOverview(): void {
    if (!this.overviewPageView) {
      this.overviewPageView = new OverviewPage(this.app, this.plugin, {
        switchModule: (module) => this.switchModule(module as any),
        getWorkspace: () => this.getWorkspace(),
        selectFolder: (folderPath) => this.selectFolder(folderPath),
        selectNode: (node) => this.selectNode(node),
        toNode: (path) => this.toNode(path),
        openNode: (node) => this.openNode(node),
        openFileByPath: (path) => this.openFileByPath(path),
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
        openNode: (file) => this.openNode(file),
        openFileByPath: (path) => this.openFileByPath(path),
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

  private isInspirationRecycleBinPath(path: string): boolean {
    return this.getInspirationPage().isInspirationRecycleBinPath(path);
  }

  private getInspirationRecycleFiles(): KnowledgeNodeViewModel[] {
    return this.getInspirationPage().getInspirationRecycleFiles();
  }

  private isInspirationCard(file: KnowledgeNodeViewModel): boolean {
    return this.getInspirationPage().isInspirationCard(file);
  }

  private inboxSource(file: KnowledgeNodeViewModel): { id: string; label: string; icon: string } {
    return this.getInspirationPage().inboxSource(file);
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

  private openInspirationRecycleBin(): void {
    this.getInspirationPage().openRecycleBin();
  }

  private async promoteInboxCandidate(file: KnowledgeNodeViewModel): Promise<void> {
    return this.getInspirationPage().promoteInboxCandidate(file);
  }

  private async restoreInspirationFromRecycleBin(node: KnowledgeNodeViewModel): Promise<void> {
    return this.getInspirationPage().restoreInspirationFromRecycleBin(node);
  }

  private openPermanentDeleteModal(node: KnowledgeNodeViewModel): void {
    this.getInspirationPage().openPermanentDeleteModal(node);
  }

  private renderInspiration(): void {
    this.getInspirationPage().mount(this.mainPane);
  }

  private frontmatterText(file: KnowledgeNodeViewModel, key: string): string {
    const value = file.frontmatter[key];
    if (typeof value === "string" || typeof value === "number") return String(value);
    return "";
  }

  private frontmatterValue(file: KnowledgeNodeViewModel, key: string): unknown {
    return file.frontmatter[key];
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
    this.disposeNativeGraphView();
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
        openNode: node => this.openNode(node),
        selectFolder: (folder, push) => this.selectFolder(folder, push),
        toggleFavorite: path => this.toggleFavorite(path),
        openNoteEditorModal: () => this.openNoteEditorModal(),
        mountNativeGraph: (canvas, seed, data, scope, tags) => this.mountNativeGraph(canvas, seed, data, scope, tags),
        disposeNativeGraphView: () => this.disposeNativeGraphView(),
        getNativeGraphView: () => this.nativeGraphView,
      });
    }

    this.atlasPage.mount(this.mainPane, folderPath);
  }

  private renderNavigation(): void {
    if (!this.navigationPage) {
      this.navigationPage = new NavigationPage(this.app, this.plugin, {
        switchModule: (module) => this.switchModule(module as any),
        selectFolder: (folderPath) => this.selectFolder(folderPath),
        selectNode: (node) => this.selectNode(node),
        toNode: (path) => this.toNode(path),
        openNode: (node) => this.openNode(node),
        openNoteEditorModal: (node) => this.openNoteEditorModal(node),
        toggleFavorite: (path) => this.toggleFavorite(path),
        toggleContextPane: (forceCollapse) => this.toggleContextPane(forceCollapse),
        isContextPaneCollapsed: () => this.contextPaneCollapsed,
        getSelectedNode: () => this.selectedNode,
        setSelectedNode: (node) => { this.selectedNode = node; },
        renderContext: () => this.renderContext(),
        registerDomEvent: (el, type, handler) => this.registerDomEvent(el, type as any, handler),
      });
    }
    this.navigationPage.mount(this.mainPane);
  }

  private updateNavigationContextToggleBtn(): void {
    this.navigationPage?.updateNavigationContextToggleBtn();
  }

  private async openNoteEditorModal(node?: KnowledgeNodeViewModel): Promise<void> {
    if (node && node.extension.toLowerCase() !== "md") {
      new Notice("当前节点不是 Markdown 笔记，暂不提供全文编辑。");
      return;
    }
    const state = this.plugin.store.getSnapshot();
    const defaultFolder = node?.parentPath || state.selectedFolderPath || this.getWorkspace()?.rootPaths[0] || "";
    const defaultPath = node?.path || normalizePath(`${defaultFolder}/未命名笔记.md`);
    let content = node
      ? ""
      : ["---", "title: \"未命名笔记\"", "tags: []", "---", "", "# 未命名笔记", "", "在这里开始记录。", ""].join("\n");
    if (node) {
      const file = this.app.vault.getAbstractFileByPath(node.path);
      if (!(file instanceof TFile)) {
        new Notice(`笔记不存在：${node.path}`);
        return;
      }
      try {
        content = await this.app.vault.cachedRead(file);
      } catch (error) {
        new Notice(`读取笔记失败：${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
    new NoteEditorModal(this.app, {
      mode: node ? "edit" : "create",
      path: defaultPath,
      content,
      onSubmit: draft => this.saveNoteDraft(draft, node?.path ?? null),
    }).open();
  }

  private normalizeNoteDraftPath(rawPath: string, originalPath: string | null): string {
    const trimmed = normalizePath(rawPath.trim());
    if (!trimmed || trimmed.includes("\0") || trimmed.startsWith("/") || /^[a-z]:[\\/]/i.test(trimmed)) {
      throw new Error("笔记路径必须是 Vault 内的相对路径");
    }
    const parts = trimmed.split("/").filter(Boolean);
    if (parts.some(part => part === "..")) throw new Error("笔记路径不能跳出 Vault");
    if (!trimmed.toLowerCase().endsWith(".md")) throw new Error("笔记路径必须以 .md 结尾");
    if (originalPath && normalizePath(originalPath) !== trimmed) throw new Error("编辑时不允许修改原笔记路径");
    return trimmed;
  }

  private async saveNoteDraft(draft: NoteEditorDraft, originalPath: string | null): Promise<void> {
    const notePath = this.normalizeNoteDraftPath(draft.path, originalPath);
    const content = draft.content.replace(/^\uFEFF/, "");
    if (!content.trim()) throw new Error("笔记正文不能为空");
    const existing = this.app.vault.getAbstractFileByPath(notePath);
    if (originalPath) {
      if (!(existing instanceof TFile)) throw new Error("原笔记已不存在，请刷新导航后重试");
      await this.app.vault.modify(existing, content);
      new Notice(`笔记已更新：${notePath}`);
    } else {
      if (existing) throw new Error(`目标已存在：${notePath}；请改名后再新建，避免覆盖原文`);
      const parent = notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "";
      if (parent) await this.ensureVaultFolder(parent);
      await this.app.vault.create(notePath, content);
      new Notice(`笔记已新建：${notePath}`);
    }
    this.plugin.logBus.append("success", "vault.note", `${originalPath ? "updated" : "created"}: ${notePath}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    const nextNode = this.toNode(notePath);
    if (nextNode) {
      this.selectedNode = nextNode;
      this.plugin.store.patch({ selectedFilePath: notePath });
    }
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
  }

  private openNoteDeleteModal(node: KnowledgeNodeViewModel): void {
    if (node.extension.toLowerCase() !== "md") {
      new Notice("当前节点不是 Markdown 笔记，暂不提供移入回收站操作。");
      return;
    }
    new NoteDeleteModal(this.app, node.title, () => this.deleteNote(node)).open();
  }

  private async deleteNote(node: KnowledgeNodeViewModel): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("笔记已不存在，请刷新导航");
    await this.app.vault.trash(file, true);
    if (this.selectedNode?.path === node.path) {
      this.selectedNode = null;
      this.plugin.store.patch({ selectedFilePath: null });
    }
    this.plugin.logBus.append("info", "vault.note", `trashed: ${node.path}`);
    new Notice(`已移入系统回收站：${node.title}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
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
        openNode: (node) => this.openNode(node),
        selectNode: (node) => this.selectNode(node),
        selectFolder: (folder) => this.selectFolder(folder),
        switchModule: (module) => this.switchModule(module),
        setGraphScope: (scope) => { this.graphScope = scope; },
        toggleFavorite: (path) => this.toggleFavorite(path),
        formatBytes: (bytes) => this.formatBytes(bytes),
        openNoteEditorModal: (node) => this.openNoteEditorModal(node),
        openNoteDeleteModal: (node) => this.openNoteDeleteModal(node),
        openPermanentDeleteModal: (node) => this.openPermanentDeleteModal(node),
        restoreInspirationFromRecycleBin: (node) => this.restoreInspirationFromRecycleBin(node),
        isInspirationRecycleBinPath: (path) => this.isInspirationRecycleBinPath(path),
        createWorkbenchActionButton: (parent, text, icon, variant, hint) =>
          this.createWorkbenchActionButton(parent, text, icon, variant, hint),
        contextField: (parent, label, value) => this.contextField(parent, label, value),
        toNode: (path) => this.toNode(path),
        recordHistoryState: (push) => this.recordHistoryState(push),
        applyModuleSurfacePolicy: (module) => this.applyModuleSurfacePolicy(module),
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

  private async loadEnvConfig(): Promise<void> {
    const systemPath = this.plugin.settings.hamasxiangSystemPath;
    const envPath = path.join(systemPath, ".env");
    this.envLoading = true;
    try {
      if (!fs.existsSync(envPath)) {
        this.envConfig = {};
        this.envLastModified = 0;
        return;
      }
      const stat = await fs.promises.stat(envPath);
      this.envLastModified = stat.mtimeMs;

      const content = await fs.promises.readFile(envPath, "utf-8");
      const config: Record<string, string> = {};
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const index = trimmed.indexOf("=");
        if (index > 0) {
          const key = trimmed.substring(0, index).trim();
          const val = trimmed.substring(index + 1).trim();
          config[key] = val;
        }
      }
      this.envConfig = config;
    } catch (e) {
      console.error("Failed to read env config", e);
      this.envConfig = {};
    } finally {
      this.envLoading = false;
    }
  }

  private async saveEnvConfig(updates: Record<string, string>): Promise<void> {
    const systemPath = this.plugin.settings.hamasxiangSystemPath;
    const envPath = path.join(systemPath, ".env");
    const timestamp = Date.now();
    const pid = process.pid;
    const tempPath = path.join(systemPath, `.env.tmp-${pid}-${timestamp}`);

    try {
      if (fs.existsSync(envPath)) {
        const stat = await fs.promises.stat(envPath);
        if (stat.mtimeMs > this.envLastModified) {
          throw new Error("检测到配置文件冲突：该文件已被外部修改，为了防止覆盖，已中止本次保存。请刷新页面后重试！");
        }
      }

      let content = "";
      if (fs.existsSync(envPath)) {
        content = await fs.promises.readFile(envPath, "utf-8");
      }
      const lines = content.split(/\r?\n/);

      const whitelist = new Set([
        "X_WATCH_HANDLES",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "DOUYIN_BROWSER_WAIT_MS",
        "DEEPSEEK_API_KEY",
        "GROQ_API_KEY"
      ]);

      const keysToUpdate = new Set(Object.keys(updates).filter(k => whitelist.has(k)));

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#")) {
          const index = trimmed.indexOf("=");
          if (index > 0) {
            const key = trimmed.substring(0, index).trim();
            if (keysToUpdate.has(key)) {
              if ((key === "DEEPSEEK_API_KEY" || key === "GROQ_API_KEY") && !updates[key]) {
                keysToUpdate.delete(key);
                continue;
              }
              lines[i] = `${key}=${updates[key]}`;
              keysToUpdate.delete(key);
            }
          }
        }
      }

      for (const key of keysToUpdate) {
        if ((key === "DEEPSEEK_API_KEY" || key === "GROQ_API_KEY") && !updates[key]) {
          continue;
        }
        lines.push(`${key}=${updates[key]}`);
      }

      await fs.promises.writeFile(tempPath, lines.join("\n"), "utf-8");
      await fs.promises.rename(tempPath, envPath);

      const newStat = await fs.promises.stat(envPath);
      this.envLastModified = newStat.mtimeMs;

      for (const key of Object.keys(updates)) {
        if (updates[key] || !(key === "DEEPSEEK_API_KEY" || key === "GROQ_API_KEY")) {
          this.envConfig[key] = updates[key];
        }
      }
    } catch (e) {
      if (fs.existsSync(tempPath)) {
        await fs.promises.unlink(tempPath).catch(() => {});
      }
      throw e;
    }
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
        getDriftWarningText: (disk, mem, jobs, owner) => this.getDriftWarningText(disk, mem, jobs, owner),
        normalizeHandlesStr: (input) => this.normalizeHandlesStr(input),
        loadEnvConfig: () => this.loadEnvConfig(),
        saveEnvConfig: (updates) => this.saveEnvConfig(updates),
        getEnvConfig: () => this.envConfig,
        isEnvLoading: () => this.envLoading,
        isEnvLoaded: () => this.envLoaded,
        setEnvLoaded: (v) => { this.envLoaded = v; },
        renderTaskList: (parent, tasks, mini) => this.renderTaskList(parent, tasks, mini),
        renderArtifactList: (parent, artifacts) => this.renderArtifactList(parent, artifacts),
        renderPlatformHealth: (parent, health) => this.renderPlatformHealth(parent, health),
        renderCaptureReceipt: (parent, receipt) => this.renderCaptureReceipt(parent, receipt),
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
    const intelligencePage = new IntelligencePage({
      plugin: this.plugin,
      metric: (parent, label, value, detail) => this.metric(parent, label, value, detail),
      actionButton: (parent, text, onClick) => this.actionButton(parent, text, onClick),
      formatSnapshotTime: (timestamp) => this.formatSnapshotTime(timestamp),
      xWatchLabel: (xWatch) => this.xWatchLabel(xWatch),
      refreshIntelligence: () => this.refreshIntelligence(),
      runXWatch: () => this.runXWatch(),
      openFileByPath: (path) => this.openFileByPath(path),
      filter: this.intelligenceFilter,
      setFilter: (f) => { this.intelligenceFilter = f; },
      platformFilter: this.intelligencePlatformFilter,
      setPlatformFilter: (p) => { this.intelligencePlatformFilter = p; },
      rerender: () => this.renderIntelligence(),
    });
    intelligencePage.mount(this.mainPane);
  }

  private renderPlatformHealth(parent: HTMLElement, health: HamasxiangPlatformHealthSnapshot): void {
    const panel = parent.createDiv({ cls: "aos-platform-health-panel" });
    const header = panel.createDiv({ cls: "aos-platform-health-header" });
    header.createDiv({ cls: "aos-panel-title", text: "🩺 平台体检中心" });
    header.createDiv({
      cls: "aos-panel-note",
      text: `只读本机检查 · ${this.formatSnapshotTime(health.checkedAt)} · 不访问平台、不启动浏览器`,
    });

    const platformMeta: Array<[string, string, string]> = [
      ["bilibili", "B站", "📺"],
      ["douyin", "抖音", "🎵"],
      ["xiaohongshu", "小红书", "📕"],
      ["x", "X / Twitter", "𝕏"],
      ["youtube", "YouTube", "▶"],
    ];
    const grid = panel.createDiv({ cls: "aos-platform-health-grid" });
    for (const [key, label, icon] of platformMeta) {
      const value = health.platforms[key] ?? {};
      const tone = ["ready", "fallback_ready", "sidecar_ready"].includes(value.status ?? "")
        ? "is-ready"
        : ["degraded", "public_fallback_only", "login_unverified"].includes(value.status ?? "")
          ? "is-warn"
          : "is-error";
      const card = grid.createDiv({ cls: `aos-platform-health-card ${tone}` });
      const title = card.createDiv({ cls: "aos-platform-health-title" });
      title.createSpan({ text: icon });
      title.createSpan({ text: label });
      title.createSpan({ cls: "aos-platform-health-state", text: this.platformHealthStatusLabel(value.status) });
      const details: string[] = [];
      if (value.login) details.push(this.platformLoginStatusLabel(value.login));
      if (key === "bilibili") details.push(value.clipper_installed ? "Clipper 已装" : "旧 Playwright 回退");
      if (key === "douyin" && value.audio_strategy) details.push(`音轨 ${value.audio_strategy}`);
      if (key === "xiaohongshu") details.push(value.direct_core_installed ? "直连核心" : value.sidecar_installed ? "按需 Sidecar" : "公开页兜底");
      if (key === "x" && value.media_extension) details.push(value.media_extension === "ready" ? "媒体扩展开启" : value.media_extension === "available_off" ? "媒体扩展待启用" : "仅正文/页面媒体");
      if (key === "youtube") details.push(value.asr_fallback ? "ASR 兜底开启" : "字幕优先");
      card.createDiv({ cls: "aos-platform-health-detail", text: details.filter(Boolean).join(" · ") || "等待本机检查" });
    }

    const dependencies = health.dependencies;
    const cache = health.evidenceCache;
    const footer = panel.createDiv({ cls: "aos-platform-health-footer" });
    footer.createSpan({ text: `Playwright ${dependencies.playwright?.available ? "✓" : "×"}` });
    footer.createSpan({ text: `ffmpeg ${dependencies.ffmpeg?.available ? "✓" : "×"}` });
    footer.createSpan({ text: `yt-dlp ${dependencies.yt_dlp?.available ? "✓" : "×"}` });
    footer.createSpan({ text: `Groq ${dependencies.groq?.configured ? "已配置" : "未配置"}` });
    if (cache) {
      const kilobytes = Math.round((cache.bytes ?? 0) / 1024);
      footer.createSpan({ text: `重启证据 ${cache.entries ?? 0}/${cache.max_entries ?? 0} · ${kilobytes} KB · TTL ${Math.round((cache.ttl_seconds ?? 0) / 60)} 分钟` });
    }
    if (health.daemon?.capture_busy) footer.createSpan({ cls: "is-busy", text: "采集锁占用中" });
  }

  private platformHealthStatusLabel(status: string | undefined): string {
    const labels: Record<string, string> = {
      ready: "可用",
      fallback_ready: "回退链可用",
      sidecar_ready: "Sidecar 可用",
      degraded: "部分能力",
      public_fallback_only: "公开页兜底",
      dependency_missing: "缺少依赖",
    };
    return labels[status ?? ""] ?? "待检查";
  }

  private platformLoginStatusLabel(status: string): string {
    const labels: Record<string, string> = {
      ready: "登录快照已认证",
      login_unverified: "已有 Profile，登录待验证",
      login_required: "尚无专用登录态",
    };
    return labels[status] ?? status;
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

  private effectiveGraphFolderPath(fallback?: string): string {
    const candidate = this.graphScope === "current-folder" && this.graphFolderPath
      ? this.graphFolderPath
      : fallback ?? this.getWorkspace()?.rootPaths[0] ?? "";
    return candidate && this.plugin.indexService.getFolder(candidate) ? candidate : "";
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

    for (const module of this.getVisibleModuleOrder()) {
      if (!shortcutMatches(event, shortcuts[MODULE_SHORTCUT_IDS[module]])) continue;
      consume();
      if (module !== activeModule) this.switchModule(module);
      return;
    }
  }

  private disposeNativeGraphView(): void {
    const graphView = this.nativeGraphView;
    this.nativeGraphView = null;
    this.nativeGraphLeaf = null;
    if (!graphView) return;
    try {
      if (typeof graphView.unload === "function") graphView.unload();
    } catch (error) {
      console.warn("Unloading native graph view error", error);
    }
  }

  private async mountNativeGraph(
    canvas: HTMLDivElement,
    seedPath: string,
    data: any,
    scope: GraphScope,
    selectedTags: readonly string[],
  ): Promise<void> {
    const renderId = this.currentRenderId;
    let ownedGraphView: any = null;
    const disposeOwnedView = (): void => {
      if (!ownedGraphView) return;
      try {
        if (typeof ownedGraphView.unload === "function") ownedGraphView.unload();
      } catch (error) {
        console.warn("Failed to unload stale native graph view", error);
      }
      if (this.nativeGraphView === ownedGraphView) {
        this.nativeGraphView = null;
        this.nativeGraphLeaf = null;
      }
      ownedGraphView = null;
    };
    const abortIfStale = (): boolean => {
      if (this.currentRenderId === renderId) return false;
      disposeOwnedView();
      return true;
    };

    try {
      const viewType = scope === "current-file" ? "localgraph" : "graph";
      const viewCreator = (this.app as any).viewRegistry.getViewCreatorByType(viewType);
      if (!viewCreator) throw new Error(`No view creator for ${viewType}`);

      const nextGraphLeaf = {
        app: this.app,
        workspace: this.app.workspace,
        containerEl: canvas,
        view: null as any,
        getDisplayText: () => viewType === "localgraph" ? "Local Graph" : "Graph",
        getViewState: () => ({ type: viewType, state: {} }),
        setViewState: () => Promise.resolve(),
        getIcon: () => "graph",
        history: {
          backHistory: [],
          forwardHistory: [],
          back: () => {},
          forward: () => {},
          go: () => {},
          pushState: () => {},
          replaceState: () => {},
        },
        tabHeaderEl: document.createElement("div"),
        tabHeaderInnerIconEl: document.createElement("div"),
        tabHeaderTitleEl: document.createElement("div"),
        tabHeaderCloseEl: document.createElement("div"),
        parent: this.app.workspace.rootSplit,
        on: (name: string, callback: any, ctx?: any) => { return {}; },
        off: (name: string, callback: any) => {},
        trigger: (name: string, ...args: any[]) => {},
        onResize: () => {
          if (ownedGraphView && typeof ownedGraphView.onResize === "function") {
            ownedGraphView.onResize();
          }
        },
        updateHeader: () => {},
      } as any;

      let currentOptions: any = {};
      const folderPath = this.effectiveGraphFolderPath(this.plugin.store.getSnapshot().selectedFolderPath);
      let searchQuery = "";

      const applyEmbeddedGraphSearch = (gv: any): void => {
        if (viewType !== "graph") return;
        CompatAdapter.safeApplyGraphSearch(gv, searchQuery, scope === "current-tag");
      };

      if (scope === "current-folder" && folderPath) {
        searchQuery = `path:"${normalizePath(folderPath)}"`;
      } else if (scope === "current-workspace") {
        const ws = this.getWorkspace();
        if (ws && ws.rootPaths && ws.rootPaths.length > 0) {
          searchQuery = ws.rootPaths.map(p => `path:"${normalizePath(p)}"`).join(" OR ");
        }
      } else if (scope === "current-tag") {
        if (selectedTags.length > 0) {
          searchQuery = selectedTags.map(t => {
            const name = t.startsWith("#") ? t : `#${t}`;
            return `tag:${name}`;
          }).join(" OR ");
        }
      }

      if (viewType === "graph") {
        delete currentOptions["localJumps"];
        delete currentOptions["localBacklinks"];
        delete currentOptions["localForelinks"];
      }

      let tFile = this.app.vault.getAbstractFileByPath(seedPath);
      if (viewType === "localgraph") {
        if (!(tFile instanceof TFile)) {
          throw new Error(`Graph seed is not a file: ${seedPath}`);
        }
      }

      // Check if we can reuse the existing view without costly unload/re-instantiation
      if (this.nativeGraphView) {
        const currentViewType = this.nativeGraphView.getViewType();
        if (currentViewType === viewType && this.nativeGraphLeaf) {
          if (this.nativeGraphLeaf.containerEl !== canvas) {
            canvas.empty();
            if (this.nativeGraphView.containerEl) {
              canvas.appendChild(this.nativeGraphView.containerEl);
            }
            this.nativeGraphLeaf.containerEl = canvas;
          }

          if (viewType === "localgraph" && tFile) {
            CompatAdapter.safeSetGraphFile(this.nativeGraphView, tFile);
            const localGraphState = {
              file: tFile ? tFile.path : seedPath,
              options: {
                "collapse-filter": true,
                "localJumps": 1,
                "localBacklinks": true,
                "localForelinks": true,
                ...currentOptions,
                "showTags": false,
                "search": searchQuery
              }
            };
            await CompatAdapter.safeSetGraphState(this.nativeGraphView, localGraphState);
          } else {
            applyEmbeddedGraphSearch(this.nativeGraphView);
          }

          if (typeof this.nativeGraphView.onResize === "function") {
            this.nativeGraphView.onResize();
          }
          return;
        }

        const previousGraphView = this.nativeGraphView;
        const state = CompatAdapter.safeGetGraphState(previousGraphView);
        if (state && state.options) {
          currentOptions = state.options;
        }

        try {
          if (typeof previousGraphView.unload === "function") {
            previousGraphView.unload();
          }
        } catch (e) {
          console.warn("Failed to unload previous graph view", e);
        }
        if (this.nativeGraphView === previousGraphView) {
          this.nativeGraphView = null;
          this.nativeGraphLeaf = null;
        }
      }
      if (abortIfStale()) return;

      canvas.empty();
      const overlay = canvas.createDiv({ cls: "aos-graph-overlay" });
      const spinner = overlay.createDiv({ cls: "aos-spinner" });

      const graphView = viewCreator(nextGraphLeaf);
      ownedGraphView = graphView;
      nextGraphLeaf.view = graphView;
      this.nativeGraphLeaf = nextGraphLeaf;
      this.nativeGraphView = graphView;

      graphView.load();
      if (typeof graphView.onOpen === "function") {
        await graphView.onOpen();
        if (abortIfStale()) {
          overlay.remove();
          return;
        }
      }

      if (viewType === "localgraph" && tFile) {
        CompatAdapter.safeSetGraphFile(graphView, tFile);
      }

      const graphState = viewType === "localgraph" ? {
        file: tFile ? tFile.path : seedPath,
        options: {
          "collapse-filter": true,
          "localJumps": 1,
          "localBacklinks": true,
          "localForelinks": true,
          ...currentOptions,
          "showTags": false,
          "search": searchQuery
        }
      } : {
        "collapse-filter": true,
        ...currentOptions,
        "showTags": scope === "current-tag",
        "search": searchQuery,
        options: {
          "collapse-filter": true,
          ...currentOptions,
          "showTags": scope === "current-tag",
          "search": searchQuery
        }
      };

      await CompatAdapter.safeSetGraphState(graphView, graphState);
      if (abortIfStale()) {
        overlay.remove();
        return;
      }

      await new Promise<void>(resolve => window.setTimeout(resolve, 160));
      if (abortIfStale()) {
        overlay.remove();
        return;
      }
      if (graphView && typeof graphView.onResize === "function") {
        graphView.onResize();
      }
      await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
      if (abortIfStale()) {
        overlay.remove();
        return;
      }
      const nativeCanvas = canvas.querySelector("canvas");
      const nativeBounds = nativeCanvas?.getBoundingClientRect();
      if (
        !nativeCanvas
        || !nativeBounds
        || nativeBounds.width < 2
        || nativeBounds.height < 2
        || nativeCanvas.width < 2
        || nativeCanvas.height < 2
      ) {
        throw new Error(`Native ${viewType} mounted without a renderable canvas`);
      }

      // Apply search query through the embedded engine's narrow search refresh.
      applyEmbeddedGraphSearch(graphView);

      // Fade out helper with timeout safety fallback
      overlay.style.opacity = "0";
      let removed = false;
      const cleanup = () => {
        if (removed) return;
        removed = true;
        overlay.remove();
      };
      overlay.addEventListener("transitionend", cleanup);
      window.setTimeout(cleanup, 300);

    } catch (err) {
      if (abortIfStale()) return;
      console.warn("Failed to load native localgraph, falling back to SVG force layout", err);
      this.plugin.logBus.append(
        "error",
        "graph.render",
        err instanceof Error ? err.message : String(err),
      );
      disposeOwnedView();
      canvas.empty();
      canvas.createDiv({ cls: "aos-empty-state", text: "未能加载原生图谱视图。" });
    }
  }

  private async runXWatch(): Promise<void> {
    try {
      await this.plugin.hamasxiangAdapter.runXWatch();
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

  private taskStatusLabel(status: OperationTask["status"] | string): string {
    const labels: Record<string, string> = {
      online: "在线",
      offline: "离线",
      queued: "排队中",
      running: "抓取中",
      awaiting_sync: "等待同步",
      insufficient_evidence: "证据不足",
      blocked: "被阻塞",
      success: "已完成",
      failed: "失败",
      interrupted: "被 Daemon 重启打断",
      idle: "待命",
      unknown: "未知",
    };
    return labels[status] ?? status;
  }

  private renderCaptureReceipt(parent: HTMLElement, receipt: HamasxiangCaptureReceipt): void {
    parent.empty();
    const task = this.plugin.hamasxiangAdapter.getTasks().find(item => item.id === `hamaxiang-job-${receipt.jobId}`);
    const status = task ? task.status : receipt.status;
    const row = parent.createDiv({ cls: `aos-capture-receipt ${status}` });
    const header = row.createDiv({ cls: "aos-capture-receipt-header" });
    header.createSpan({ cls: "aos-capture-receipt-title", text: "最近一次采集" });
    header.createSpan({ cls: "aos-task-status-badge", text: this.taskStatusLabel(status) });
    row.createDiv({
      cls: "aos-capture-receipt-detail",
      text: `${receipt.sourceUrls.length || 1} 条链接${receipt.platform ? ` · ${receipt.platform}` : ""} · 任务 ${receipt.jobId.slice(0, 8)}`,
    });
    const humanDetail = status === "success"
      ? "已完成；请在收件箱或灵感轨查看结果。"
      : status === "awaiting_sync"
        ? "内容已抓取，正在等待 Vault / 云端同步。"
        : status === "insufficient_evidence"
          ? "页面已访问，但正文、字幕或 ASR 证据不足，未写入正式笔记。"
          : status === "interrupted"
            ? "Daemon 已尝试从本地证据断点续跑，但当前条件不足；证据过期或缺失时再按原链接重试。"
            : status === "failed"
            ? "采集失败；可在任务页查看发生层级后重试。"
            : "任务已交给本地 Daemon，状态会自动刷新。";
    row.createDiv({ cls: "aos-capture-receipt-message", text: humanDetail });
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
    this.workspaceSelect.value = workspaceId;
    this.commandInput.value = "";
    this.selectedNode = history?.selectedFilePath ? this.toNode(history.selectedFilePath) : null;
    this.activeDocumentFolderPath = undefined;
    this.captureActiveDocumentFolder(this.app.workspace.getActiveFile());
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
    this.plugin.logBus.append("info", "workspace.switch", `工作域切换：${workspace.name}`);
    if (pushHistory) this.recordHistoryState(true);
  }

  private selectProject(projectId: string, rootPath?: string): void {
    this.plugin.store.patch({ selectedProjectId: projectId });
    if (rootPath && this.plugin.indexService.getFolder(rootPath)) this.selectFolder(rootPath);
    else {
      this.renderNavigator();
      new Notice("项目已选中；尚未配置独立根目录");
    }
  }

  private activateCapability(capability: WorkspaceCapability): void {
    this.plugin.logBus.append("info", "capability.select", `选择能力：${capability.name}`);
    if (capability.id === "x-watch") {
      this.switchModule("intelligence");
      return;
    }
    if (capability.id === "cloud-sync") {
      this.switchModule("tasks");
      new Notice("云端同步：已切换至任务流面板");
      return;
    }
    if (capability.id === "asr-repair") {
      this.switchModule("tasks");
      new Notice("ASR 修复：已切换至任务流面板");
      return;
    }
    if (capability.id === "publish") {
      this.switchModule("navigation");
      new Notice("松果屋博客发布控制台已就绪；1.0 旧版外部窗口已退役。");
      return;
    }
    if (capability.id === "knowledge-health") {
      this.switchModule("knowledge");
      return;
    }
    if (capability.id === "course-import") {
      this.switchModule("navigation");
      new Notice("课程导入已定位到当前工作域；导入执行器尚未接入。");
      return;
    }
    this.switchModule("navigation");
    new Notice(`${capability.name} 已进入对应工作域；Agent 执行器尚未接入，不会生成虚假结果。`);
  }

  private handleCommandInput(): void {
    const value = this.commandInput.value.trim();
    this.commandMatches = [];
    if (!value) {
      this.hideCommandResults();
      return;
    }
    if (value.startsWith(">")) {
      const needle = value.slice(1).trim();
      const commands = [
        ["总览", "切换到系统总览", () => this.switchModule("overview")],
        ["导航", "打开知识节点导航", () => this.switchModule("navigation")],
        ["灵感", "打开灵感收件箱", () => this.switchModule("inspiration")],
        ["图谱", "打开上下文动态图谱", () => this.switchModule("knowledge")],
        [this.plugin.nativeUi.isApplied() ? "恢复原生界面" : "隐藏原生界面", "切换 Obsidian 原生外观", () => void this.plugin.toggleNativeUi()],
      ] as Array<[string, string, () => void]>;
      this.showCommandItems(commands.filter(item => !needle || item[0].includes(needle)).map(([primary, secondary, action]) => ({ primary, secondary, action })));
      return;
    }
    if (value.startsWith("#")) {
      const needle = value.slice(1).trim().toLocaleLowerCase("zh-CN");
      this.showCommandItems(this.plugin.settings.workspaces
        .filter(workspace => !needle || workspace.name.toLocaleLowerCase("zh-CN").includes(needle))
        .map(workspace => ({ primary: `${this.getWorkspaceEmoji(workspace.icon)} ${workspace.name}`, secondary: "切换工作域", action: () => this.selectWorkspace(workspace.id) })));
      return;
    }
    if (value.startsWith("@")) {
      this.showCommandItems([{ primary: "Agent 路由尚未接入", secondary: "不会虚构 Agent 执行；当前可在蛤蟆祥控制台使用现有能力", action: () => this.switchModule("tasks") }]);
      return;
    }
    if (value.startsWith("/")) {
      this.showCommandItems([{ primary: "Skill 路由尚未接入", secondary: "统一任务契约完成后在此列出真实 Skill", action: () => new Notice("当前没有已接入的 Aetheric Skill") }]);
      return;
    }
    this.commandMatches = this.plugin.indexService.search(value, null, "", "vault").slice(0, 8);
    this.showCommandItems(this.commandMatches.map(node => ({
      primary: node.title,
      secondary: `${node.parentPath || "Vault"}${node.tags.length ? ` · ${node.tags.slice(0, 2).join(" ")}` : ""}`,
      action: () => this.chooseCommandNode(node),
    })));
  }

  private showCommandItems(items: Array<{ primary: string; secondary: string; action: () => void }>): void {
    this.commandResults.empty();
    this.commandResults.classList.remove("is-hidden");
    if (!items.length) {
      this.commandResults.createDiv({ cls: "aos-command-empty", text: "没有匹配结果" });
      return;
    }
    for (const item of items) {
      const button = this.commandResults.createEl("button", { cls: "aos-command-result" });
      button.createSpan({ cls: "aos-command-result-title", text: item.primary });
      button.createSpan({ cls: "aos-command-result-meta", text: item.secondary });
      button.addEventListener("click", () => {
        this.hideCommandResults();
        item.action();
      });
    }
  }

  private hideCommandResults(): void {
    this.commandResults?.classList.add("is-hidden");
  }

  private chooseCommandNode(node: KnowledgeNodeViewModel): void {
    this.hideCommandResults();
    this.selectFolder(node.parentPath);
    this.selectNode(node);
  }

  private executeCommandCenter(raw: string): void {
    const value = raw.trim();
    if (!value) return;
    if (value.startsWith(">")) {
      const command = value.slice(1).trim();
      if (command.includes("总览")) this.switchModule("overview");
      else if (command.includes("导航")) this.switchModule("navigation");
      else if (command.includes("图谱")) this.switchModule("knowledge");
      else if (command.includes("恢复") || command.includes("隐藏")) void this.plugin.toggleNativeUi();
      else new Notice(`未找到 Aetheric 命令：${command}`);
      return;
    }
    if (value.startsWith("#")) {
      const scope = value.slice(1).trim().toLocaleLowerCase("zh-CN");
      const workspace = this.plugin.settings.workspaces.find(item => item.name.toLocaleLowerCase("zh-CN").includes(scope));
      if (workspace) this.selectWorkspace(workspace.id);
      else new Notice(`未找到工作域：${scope}`);
      return;
    }
    if (value.startsWith("@")) {
      new Notice("Agent 路由将在 Agent 工作页接入；当前不会虚构执行任务");
      return;
    }
    if (value.startsWith("/")) {
      new Notice("Skill 路由将在 Agent 工作页接入");
      return;
    }
    this.switchModule("navigation");
    this.plugin.store.patch({ searchQuery: value }, false);
    this.renderNavigation();
    this.hideCommandResults();
  }

  private selectNode(node: KnowledgeNodeViewModel, pushHistory = true): void {
    const state = this.plugin.store.getSnapshot();
    this.selectedNode = node;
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

  private async openNode(node: KnowledgeNodeViewModel): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) {
      new Notice(`文件不存在：${node.path}`);
      return;
    }

    const transitionToken = this.plugin.layoutCoordinator.beginDocumentOpen();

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

  private updateIndexStatus(): void {
    if (!this.indexStatus) return;
    const nextText = this.showIndexStatusText();
    if (this.indexStatus.textContent !== nextText) this.indexStatus.textContent = nextText;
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
    if (!artifacts.length) {
      parent.createDiv({ cls: "aos-empty-state", text: "尚无可观测产物。" });
      return;
    }
    const list = parent.createDiv({ cls: "aos-task-list aos-artifact-list" });
    for (const artifact of artifacts) {
      const row = list.createDiv({ cls: "aos-task-row aos-artifact-row" });
      const dot = row.createSpan({ cls: "aos-status-dot" });
      if (artifact.status === "failed" || artifact.status === "delivery_failed") dot.addClass("is-error");
      const primary = row.createDiv({ cls: "aos-task-primary" });
      primary.createDiv({ cls: "aos-task-title", text: artifact.title });

      if (artifact.summary) {
        const summaryBlock = primary.createDiv({ cls: "aos-artifact-summary-block" });
        const cleanSummary = artifact.summary.trim();
        const cleanOriginal = artifact.originalText ? artifact.originalText.trim() : "";
        if (cleanOriginal && cleanOriginal !== cleanSummary) {
          summaryBlock.addClass("is-bilingual");
          summaryBlock.createDiv({ cls: "aos-summary-col-zh", text: cleanSummary });
          summaryBlock.createDiv({ cls: "aos-summary-col-en", text: cleanOriginal });
        } else {
          summaryBlock.setText(cleanSummary);
        }
      }

      const timeStr = new Date(artifact.createdAt).toLocaleString("zh-CN", { hour12: false });
      const metaStr = artifact.kind === "capture" ? `任务完成 · ${timeStr}` : timeStr;
      primary.createDiv({ cls: "aos-task-detail", text: metaStr });

      if (artifact.sourceUrl) {
        const actions = row.createDiv({ cls: "aos-task-actions" });
        const button = actions.createEl("button", { cls: "aos-task-action-btn", text: "打开来源" });
        button.addEventListener("click", () => window.open(artifact.sourceUrl, "_blank", "noopener"));
      }
    }
  }

  private renderIntelligenceList(parent: HTMLElement, items: readonly IntelligenceItem[]): void {
    if (!items.length) {
      parent.createDiv({ cls: "aos-empty-state", text: "尚无情报分类结果；Daemon 离线时保留最近一次成功快照。" });
      return;
    }
    const list = parent.createDiv({ cls: "aos-task-list aos-intelligence-list" });
    for (const item of items) {
      const row = list.createDiv({ cls: "aos-task-row aos-intelligence-row" });
      if (item.relevant) row.addClass("is-relevant");
      if (item.shouldNotify) row.addClass("is-attention");
      const dot = row.createSpan({ cls: "aos-status-dot" });
      if (!item.relevant) dot.addClass("is-idle");
      else if (item.shouldNotify) dot.addClass("is-running");

      const primary = row.createDiv({ cls: "aos-task-primary" });
      const titleRow = primary.createDiv({ cls: "aos-task-title-row" });
      titleRow.createSpan({ cls: "aos-task-title", text: item.title });
      titleRow.createSpan({ cls: "aos-intel-platform-badge", text: item.platform || "网页" });

      if (item.relevant) {
        titleRow.createSpan({ cls: "aos-core-badge", text: "高相关" });
      }
      if (item.shouldNotify) {
        titleRow.createSpan({ cls: "aos-attention-badge", text: "需处理" });
      }

      const detailContainer = primary.createDiv({ cls: "aos-task-detail-container" });
      const metadataParts = [
        item.author,
        `信号 ${item.signalLevel}`,
        item.confidence !== undefined ? `置信度 ${Math.round(item.confidence * 100)}%` : "",
        item.capturedAt ? `抓取 ${this.formatSnapshotTime(item.capturedAt)}` : "",
      ].filter(Boolean);

      detailContainer.createSpan({ cls: "aos-task-detail", text: metadataParts.join(" · ") || "暂无元数据" });
      if (item.summary) {
        const summary = item.summary.replace(/\s+/g, " ").trim();
        detailContainer.createDiv({
          cls: "aos-intelligence-summary",
          text: summary.length > 260 ? `${summary.slice(0, 257)}…` : summary,
        });
      }

      if (item.tags && item.tags.length > 0) {
        const tagContainer = detailContainer.createDiv({ cls: "aos-intel-tag-container" });
        item.tags.slice(0, 5).forEach(tag => {
          tagContainer.createSpan({ cls: "aos-intel-tag", text: `#${tag}` });
        });
      }

      if (item.resultPath || item.url) {
        const actions = row.createDiv({ cls: "aos-task-actions" });
        if (item.resultPath) {
          const resultButton = actions.createEl("button", { cls: "aos-task-action-btn", text: "打开卷宗" });
          resultButton.addEventListener("click", () => this.openFileByPath(item.resultPath!));
        }
        if (item.url) {
          const sourceButton = actions.createEl("button", { cls: "aos-task-action-btn", text: "查看原文" });
          sourceButton.addEventListener("click", () => window.open(item.url, "_blank", "noopener"));
        }
      }
    }
  }

  private renderTaskList(parent: HTMLElement, tasks: OperationTask[], mini: boolean): void {
    if (!tasks.length) {
      parent.createDiv({ cls: "aos-empty-state", text: "尚无任务记录。" });
      return;
    }
    const container = parent.createDiv({ cls: "aos-task-list" });
    for (const task of tasks) {
      const row = container.createDiv({ cls: "aos-task-row" });
      if (mini) row.addClass("is-mini");

      const dot = row.createSpan({ cls: "aos-status-dot" });
      if (task.status === "failed" || task.status === "interrupted" || task.status === "offline" || task.status === "blocked") {
        dot.addClass("is-error");
      } else if (task.status === "running" || task.status === "awaiting_sync") {
        dot.addClass("is-running");
      } else if (task.status === "queued" || task.status === "insufficient_evidence") {
        dot.addClass("is-queued");
      } else if (task.status === "idle" || task.status === "unknown") {
        dot.addClass("is-idle");
      }

      const primary = row.createDiv({ cls: "aos-task-primary" });
      const titleRow = primary.createDiv({ cls: "aos-task-title-row" });
      titleRow.createSpan({ cls: "aos-task-title", text: task.title });
      titleRow.createSpan({ cls: `aos-task-status-badge is-${task.status}`, text: this.taskStatusLabel(task.status) });
      if (task.detail && !mini) {
        primary.createDiv({ cls: "aos-task-detail", text: task.detail });
      }

      const meta = row.createDiv({ cls: "aos-task-meta" });
      if (task.progress !== undefined && (task.status === "running" || task.status === "awaiting_sync" || task.status === "queued")) {
        const progressTrack = meta.createDiv({ cls: "aos-task-progress-track" });
        const progressFill = progressTrack.createDiv({ cls: "aos-task-progress-fill" });
        progressFill.style.width = `${task.progress}%`;
      } else if (task.detail && mini) {
        meta.createSpan({ text: task.detail, cls: "aos-task-mini-detail" });
      } else {
        meta.createSpan({ text: this.taskStatusLabel(task.status), cls: "aos-task-source" });
      }

      const actions = row.createDiv({ cls: "aos-task-actions" });
      if (task.action) {
        const btn = actions.createEl("button", {
          cls: "aos-task-action-btn",
          text: task.action.label,
        });
        btn.addEventListener("click", event => {
          event.stopPropagation();
          this.handleTaskAction(task);
        });
      }
    }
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
    await this.plugin.hamasxiangAdapter.refresh(true);
    new Notice("情报已刷新");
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

  private isActualSchedule(item: PlanItem): boolean {
    return Boolean(item.schedule && !item.schedule.preview);
  }

  private planExecutorLabel(item: PlanItem): string {
    const labels: Record<string, string> = { user: "用户", hermes: "Hermes", codex: "Codex" };
    return labels[item.execution.executor] ?? item.execution.executor;
  }

  private planExecutionStatusLabel(item: PlanItem): string {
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

  private planExecutionMeta(item: PlanItem): string {
    return item.execution.mode === "agent"
      ? `${this.planExecutorLabel(item)} · ${this.planExecutionStatusLabel(item)}`
      : this.planExecutionStatusLabel(item);
  }

  private agentPlanAction(item: PlanItem): { label: string; title: string; icon: string } | null {
    if (item.execution.mode !== "agent") return null;
    if (item.execution.status === "idle") return { label: "进入队列", title: "将 Agent 任务加入执行队列", icon: "list-plus" };
    if (item.execution.status === "failed") return { label: "重新排队", title: "清除失败态并重新加入执行队列", icon: "refresh-cw" };
    if (item.execution.status === "review") return { label: "验收通过", title: "确认已有产物并通过状态机完成任务", icon: "badge-check" };
    return null;
  }

  private async runAgentPlanAction(item: PlanItem): Promise<void> {
    try {
      if (item.execution.mode !== "agent") throw new Error("这不是 Agent 执行任务");
      if (item.execution.status === "idle" || item.execution.status === "failed") {
        await this.plugin.planLedger.queueExecution(item.item_id, item.execution.executor);
        new Notice(item.execution.status === "failed" ? "Agent 任务已重新排队" : "Agent 任务已进入执行队列");
      } else if (item.execution.status === "review") {
        await this.plugin.planLedger.completeExecution(item.item_id, {}, item.execution.run_id);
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

  private clearScheduleInteractionOverlays(): void {
    document.querySelectorAll<HTMLElement>(".aos-schedule-time-card.is-overlay").forEach(element => element.remove());
  }

  private getSchedulePage(): SchedulePage {
    if (!this.schedulePage) {
      this.schedulePage = new SchedulePage({
        plugin: this.plugin,
        app: this.app,
        mainPane: this.mainPane,
        openFileByPath: (path) => this.openFileByPath(path),
        openNode: (file) => this.openNode(file),
        getInspirationFiles: (includeArchived) => this.getInspirationFiles(includeArchived),
        inspirationAttachInFlight: this.inspirationAttachInFlight,
        inspirationDate: (file) => this.inspirationDate(file),
        inspirationValue: (file) => this.inspirationValue(file),
        frontmatterText: (file, key) => this.frontmatterText(file, key),
        planExecutionMeta: (item) => this.planExecutionMeta(item),
        planExecutionStatusLabel: (item) => this.planExecutionStatusLabel(item),
        planExecutorLabel: (item) => this.planExecutorLabel(item),
        agentPlanAction: (item) => this.agentPlanAction(item),
        runAgentPlanAction: (item) => this.runAgentPlanAction(item),
        toNode: (path) => this.toNode(path),
      });
    }
    return this.schedulePage;
  }

  private scheduleValue(date: string, start: string, end: string): NonNullable<PlanItem["schedule"]> {
    return {
      date,
      start,
      end,
      timezone: "Asia/Shanghai",
      fixed: false,
      preview: false,
    };
  }

  private openScheduleCreateModal(defaults: Partial<CreatePlanItemInput> = {}): void {
    this.getSchedulePage().openScheduleCreateModal(defaults);
  }

  private async renderSchedule(): Promise<void> {
    if (this.plugin.store.getSnapshot().activeModule !== "schedule") return;
    // Plan ledger execution contract hooks:
    // if (item.execution.mode === "agent")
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

  private async openCloudAssetPreview(assetId: string): Promise<void> {
    try {
      const receipt = await this.plugin.hamasxiangAdapter.issueAssetLink(assetId, "display");
      new CloudAssetPreviewModal(this.app, receipt, () => this.plugin.hamasxiangAdapter.issueAssetLink(assetId, "display")).open();
    } catch (error) {
      new Notice(`云端预览暂不可用：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private openFileByPath(path: string): void {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      const leaf = this.app.workspace.getLeaf(false);
      void leaf.openFile(file);
    } else {
      new Notice(`文件不存在: ${path}`);
    }
  }

  private async ensureVaultFolder(folderPath: string): Promise<void> {
    const parts = normalizePath(folderPath).split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (!existing) await this.app.vault.createFolder(current);
      else if (!(existing instanceof TFolder)) throw new Error(`目标路径不是目录: ${current}`);
    }
  }

  private async addInspiration(text: string, metadata: { sourceNotePath?: string; area?: string } = {}): Promise<void> {
    await this.getInspirationPage().addInspiration(text, metadata);
    if (this.overviewPageView) this.overviewPageView.refresh();
    if (this.plugin.store.getSnapshot().activeModule === "inspiration") this.renderMain();
  }

  private normalizeHandlesStr(str: string | undefined): string {
    return (str || "")
      .split(",")
      .map(h => h.trim().toLowerCase())
      .filter(Boolean)
      .sort()
      .join(",");
  }

  private getDriftWarningText(diskHandles: string, memHandles: string, activeJobs: number, owner: string): string {
    const base = `配置漂移提示：天工台上的 X 巡逻账号配置已更改。当前内存中已运行的为 [${memHandles || "无"}]，磁盘最新配置为 [${diskHandles || "无"}]。`;
    if (activeJobs > 0) {
      return `⚠️ ${base}配置已保存；当前有活跃任务运行中，请等待任务结束后再重启。`;
    } else if (owner === "managed") {
      return `⚠️ ${base}配置已保存；可由天工台安全重启。`;
    } else if (owner === "external") {
      return `⚠️ ${base}配置已保存；当前 Daemon 由外部进程管理，请到原启动位置手动重启。`;
    }
    return `⚠️ ${base}保存配置并重启 Daemon 生效。`;
  }
}

class NoteEditorModal extends Modal {
  constructor(
    app: App,
    private initial: { mode: "create" | "edit"; path: string; content: string; onSubmit: (draft: NoteEditorDraft) => Promise<void> },
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("aos-note-editor-modal");
    contentEl.createEl("h2", { text: this.initial.mode === "create" ? "新建 Markdown 笔记" : "编辑 Markdown 笔记" });
    contentEl.createDiv({
      cls: "aos-note-editor-note",
      text: this.initial.mode === "create"
        ? "写入当前 Vault 的相对路径；目标已存在时会拒绝覆盖。"
        : "直接编辑完整 Markdown；保存会写回当前笔记，不移动附件。",
    });
    const form = contentEl.createEl("form", { cls: "aos-note-editor-form" });
    const pathLabel = form.createEl("label", { cls: "aos-note-editor-field" });
    pathLabel.createSpan({ text: "Vault 相对路径" });
    const pathInput = pathLabel.createEl("input", { attr: { type: "text", required: "true" } });
    pathInput.value = this.initial.path;
    pathInput.disabled = this.initial.mode === "edit";
    const contentLabel = form.createEl("label", { cls: "aos-note-editor-field aos-note-editor-content-field" });
    contentLabel.createSpan({ text: "Markdown 正文" });
    const contentInput = contentLabel.createEl("textarea", { attr: { required: "true", spellcheck: "false" } });
    contentInput.value = this.initial.content;
    const actions = form.createDiv({ cls: "aos-note-editor-actions" });
    const cancel = actions.createEl("button", { type: "button", text: "取消" });
    const submit = actions.createEl("button", { type: "submit", cls: "mod-cta", text: this.initial.mode === "create" ? "写入笔记" : "保存修改" });
    cancel.addEventListener("click", () => this.close());
    form.addEventListener("submit", event => {
      event.preventDefault();
      const pathValue = pathInput.value.trim();
      const contentValue = contentInput.value;
      submit.disabled = true;
      void this.initial.onSubmit({ path: pathValue, content: contentValue })
        .then(() => this.close())
        .catch(error => {
          submit.disabled = false;
          new Notice(`笔记保存失败：${error instanceof Error ? error.message : String(error)}`);
        });
    });
    window.setTimeout(() => (this.initial.mode === "create" ? pathInput : contentInput).focus(), 0);
  }
}

type NoteDeleteModalOptions = {
  heading?: string;
  warning?: string;
  confirmLabel?: string;
};

class NoteDeleteModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private onConfirm: () => Promise<void>,
    private options: NoteDeleteModalOptions = {},
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    const heading = this.options.heading ?? "移入系统回收站";
    const confirmLabel = this.options.confirmLabel ?? "移入回收站";
    const warning = this.options.warning ?? `确定将「${this.title}」移入 Obsidian 系统回收站吗？原文不会被永久删除。`;
    contentEl.empty();
    contentEl.addClass("aos-note-delete-modal");
    contentEl.createEl("h2", { text: heading });
    contentEl.createDiv({ cls: "aos-note-delete-warning", text: warning });
    const actions = contentEl.createDiv({ cls: "aos-note-editor-actions" });
    const cancel = actions.createEl("button", { type: "button", text: "取消" });
    const confirm = actions.createEl("button", { type: "button", cls: "mod-warning", text: confirmLabel });
    cancel.addEventListener("click", () => this.close());
    confirm.addEventListener("click", () => {
      confirm.disabled = true;
      void this.onConfirm()
        .then(() => this.close())
        .catch(error => {
          confirm.disabled = false;
          new Notice(`${heading}失败：${error instanceof Error ? error.message : String(error)}`);
        });
    });
  }
}

class WorkspaceShortcutModal extends Modal {
  constructor(
    app: App,
    private plugin: ScriptoriumPlugin,
    private onSaved: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.modalEl.addClass("aos-workspace-shortcut-shell");
    contentEl.empty();
    contentEl.addClass("aos-workspace-shortcut-modal");
    contentEl.createEl("h2", { text: "工作台快捷键" });
    contentEl.createDiv({
      cls: "aos-workspace-shortcut-note",
      text: "Alt + QWE / ASD / ZXC 切换模块；图谱内使用 A/D 与 Q/W/E/R。点击键位即可改键，鼠标侧键继续负责前进/后退。",
    });

    let draft: WorkspaceShortcutSettings = normalizeWorkspaceShortcuts(this.plugin.settings.workspaceShortcuts);
    let capturing: WorkspaceShortcutId | null = null;
    const captureButtons = new Map<WorkspaceShortcutId, HTMLButtonElement>();
    const setCaptureText = (id: WorkspaceShortcutId, text?: string): void => {
      const button = captureButtons.get(id);
      if (!button) return;
      button.empty();
      button.createSpan({ text: text ?? formatShortcut(draft[id]) });
    };
    const stopCapturing = (): void => {
      if (capturing) setCaptureText(capturing);
      capturing = null;
    };

    const groups = new Map<string, typeof WORKSPACE_SHORTCUT_DEFINITIONS[number][]>();
    for (const definition of WORKSPACE_SHORTCUT_DEFINITIONS) {
      const definitions = groups.get(definition.group) ?? [];
      definitions.push(definition);
      groups.set(definition.group, definitions);
    }
    const list = contentEl.createDiv({ cls: "aos-workspace-shortcut-list" });
    for (const [group, definitions] of groups) {
      const isModuleGroup = group === "模块切换";
      const section = list.createDiv({
        cls: `aos-workspace-shortcut-group ${isModuleGroup ? "is-modules" : "is-graph"}`,
      });
      section.createDiv({ cls: "aos-workspace-shortcut-group-title", text: group });
      const grid = section.createDiv({ cls: "aos-workspace-shortcut-grid" });
      for (const definition of definitions) {
        const item = grid.createDiv({ cls: "aos-workspace-shortcut-row" });
        item.dataset.shortcutId = definition.id;
        const copy = item.createDiv({ cls: "aos-workspace-shortcut-description" });
        copy.createDiv({ cls: "aos-workspace-shortcut-label", text: definition.label });
        copy.createDiv({ cls: "aos-workspace-shortcut-help", text: definition.description });
        const capture = item.createEl("button", {
          cls: "aos-workspace-shortcut-key aos-workspace-shortcut-capture",
          attr: { type: "button", "aria-label": `设置${definition.label}快捷键` },
        });
        captureButtons.set(definition.id, capture);
        setCaptureText(definition.id);
        capture.addEventListener("click", () => {
          if (capturing && capturing !== definition.id) setCaptureText(capturing);
          capturing = definition.id;
          capture.empty();
          capture.createSpan({ cls: "is-capturing", text: "按下组合键…" });
          capture.focus();
        });
        capture.addEventListener("keydown", event => {
          if (capturing !== definition.id) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") {
            stopCapturing();
            return;
          }
          const next = serializeShortcutEvent(event);
          if (!next) return;
          draft[definition.id] = next;
          setCaptureText(definition.id);
          capturing = null;
        });
      }
    }

    const footer = contentEl.createDiv({ cls: "aos-workspace-shortcut-actions" });
    const reset = footer.createEl("button", { type: "button", text: "恢复默认" });
    reset.addEventListener("click", () => {
      stopCapturing();
      draft = { ...DEFAULT_WORKSPACE_SHORTCUTS };
      for (const definition of WORKSPACE_SHORTCUT_DEFINITIONS) setCaptureText(definition.id);
    });
    const cancel = footer.createEl("button", { type: "button", text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const save = footer.createEl("button", { type: "button", cls: "mod-cta", text: "保存快捷键" });
    save.addEventListener("click", () => {
      stopCapturing();
      const duplicates = new Map<string, string>();
      for (const definition of WORKSPACE_SHORTCUT_DEFINITIONS) {
        const binding = draft[definition.id];
        const previous = duplicates.get(binding);
        if (previous) {
          new Notice(`快捷键冲突：${previous} 与 ${definition.label} 都是 ${formatShortcut(binding)}`);
          return;
        }
        duplicates.set(binding, definition.label);
      }
      this.plugin.settings.workspaceShortcuts = normalizeWorkspaceShortcuts(draft);
      void this.plugin.saveSettings().then(() => {
        new Notice("工作台快捷键已保存");
        this.onSaved();
        this.close();
      });
    });
  }
}

class FolderSuggestModal extends FuzzySuggestModal<string> {
  constructor(app: App, private folders: string[], private onSelect: (folder: string) => void) {
    super(app);
    this.setPlaceholder("选择要添加的快捷目录…");
  }

  getItems(): string[] {
    return this.folders;
  }

  getItemText(item: string): string {
    return item;
  }

  onChooseItem(item: string, evt: MouseEvent | KeyboardEvent): void {
    this.onSelect(item);
  }
}
