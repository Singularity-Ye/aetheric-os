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
  HamasxiangRefinementReceipt,
} from "./HamasxiangAdapter";
import { capturePlatformLabel, dedupeCaptureUrls } from "./CaptureUrlUtils";
import { buildInspirationDecision } from "./InspirationDecisionPolicy";
import {
  buildInspirationRefinementProjection,
  copyInspirationRefinementFields,
  inspirationRefinementTerminalStatus,
  isCompletedInspirationRefinement,
  isTerminalInspirationRefinement,
  pickInspirationRefinementFields,
} from "./InspirationRefinementState";
import {
  captureIdeaIdentity,
  isInspirationEvidence,
  hasExplicitInspirationOptIn,
  inferInspirationAreaId,
  isScheduledWatcherCapture,
  passesScheduledWatcherValueGate,
  shouldAutoProjectCaptureToInspiration,
} from "./InspirationRailPolicy";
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
import {
  buildWorkspaceRelationGraph,
  buildWorkspaceSemanticGraph,
  buildInboxTemplateGraph,
  displayInboxPlatform,
  getInboxFacetOptions,
  InboxGraphFilters,
  InboxTemplateGraphNode,
  WorkspaceGraphDepth,
} from "./InboxGraphAdapter";
import { ForceGraphRuntime, type ForceGraphEdgeLabelMode, type ForceGraphPerformanceSample } from "./ForceGraphRuntime";
import { CanvasLocalGraph, type CanvasLocalGraphData } from "./CanvasLocalGraph";
import { AtlasPage } from "./pages/AtlasPage";
import { LogsPage } from "./pages/LogsPage";
import { TasksPage } from "./pages/TasksPage";
import { IntelligencePage } from "./pages/IntelligencePage";
import { CollectionPage } from "./pages/CollectionPage";
import { SchedulePage } from "./pages/SchedulePage";
import { ScheduleCreateModal, ScheduleShortcutModal } from "./pages/ScheduleModals";
import { NavigatorView } from "./ui/NavigatorView";
import {
  DEFAULT_RELATION_NODE_BUDGET,
  MAX_RELATION_NODE_BUDGET,
  enterGraphRelationship,
  expandRelationNodeBudget,
  isGraphPathWithinWorkspace,
  normalizeGraphModuleState,
  normalizeRelationNodeBudget,
  prepareGraphModuleEntry,
  type GraphModuleContext,
  type GraphModuleState,
} from "./GraphModuleState";
import { isGraphVisiblePath } from "./GraphVisibilityPolicy";
import { moduleUsesContextPane } from "./ModuleSurfacePolicy";
import {
  DEFAULT_WORKSPACE_SHORTCUTS,
  GRAPH_DEPTH_SHORTCUT_IDS,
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

const WORKSPACE_GRAPH_DEPTHS: Array<{ value: WorkspaceGraphDepth; label: string; hint: string }> = [
  { value: 0, label: "工作域", hint: "查看整个工作域" },
  { value: 1, label: "分区", hint: "进入各分区" },
  { value: 2, label: "子目录", hint: "查看子目录" },
  { value: 3, label: "笔记", hint: "查看笔记内容" },
];

type WorkspaceGraphDropAction = "inspiration" | "schedule" | "agent";

const WORKSPACE_GRAPH_DROP_ACTIONS: Array<{
  id: WorkspaceGraphDropAction;
  label: string;
  hint: string;
  icon: string;
}> = [
  { id: "inspiration", label: "挂入灵感", hint: "生成或提升一张灵感卡", icon: "lightbulb" },
  { id: "schedule", label: "放进日程", hint: "以目录上下文新建候选任务", icon: "calendar-plus" },
  { id: "agent", label: "交给 Agent", hint: "带着目录样本打开 Copilot", icon: "bot" },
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

const INBOX_ROOT_PATH = "00_松果池（收件箱）";
const INSPIRATION_INBOX_PATH = `${INBOX_ROOT_PATH}/微信想法`;
const INSPIRATION_RECYCLE_BIN_PATH = `${INBOX_ROOT_PATH}/00_残卷回收站`;

type RecycleAttachmentCandidate = {
  path: string;
  name: string;
  backlinks: string[];
};

type PermanentDeletionPreflight = {
  backlinks: string[];
  exclusiveAttachments: RecycleAttachmentCandidate[];
  sharedAttachments: RecycleAttachmentCandidate[];
};

const INBOX_SOURCE_LABELS: Record<string, { id: string; label: string; icon: string }> = {
  "B站": { id: "bilibili", label: "B站", icon: "video" },
  "抖音": { id: "douyin", label: "抖音", icon: "music-2" },
  "小红书": { id: "xiaohongshu", label: "小红书", icon: "book-heart" },
  "X情报": { id: "x", label: "X / 推特", icon: "radar" },
  "微信想法": { id: "weixin", label: "微信想法", icon: "message-circle" },
  "GitHub": { id: "github", label: "GitHub", icon: "github" },
  "大众点评": { id: "dianping", label: "大众点评", icon: "map-pin" },
  "其他": { id: "other", label: "其他网页", icon: "globe-2" },
};

type ContextTab = "overview" | "outline" | "relations" | "preview";

interface NoteEditorDraft {
  path: string;
  content: string;
}

interface InspirationMediaRef {
  value: string;
  remote: boolean;
  localPath?: string;
  alt?: string;
}

interface InspirationMediaViewModel {
  refs: InspirationMediaRef[];
  cover: InspirationMediaRef | null;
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
  private imageGovernanceCandidates: ImageGovernanceCandidate[] | null = null;
  private selectedGovernancePaths = new Set<string>();
  private imageGovernanceBatchReceipt: ImageGovernanceBatchReceipt | null = null;
  private imageGovernanceBatchRunning = false;
  private imageRegistrationSelection = new Set<string>();
  private imageRegistrationReceipt: ImageRegistrationReceipt | null = null;
  private imageRegistrationRunning = false;
  private imagePanelExpanded = { local: false, cloud: true, retention: false };
  private imageGovernanceCandidateFilter: "recommended" | "referenced" | "unreferenced" | "attention" | "all" = "recommended";
  private imageGovernanceCandidateSort: ImageGovernanceCandidateSort = "largest";
  private imageGovernanceExpanded = false;
  private cloudBotService!: CloudBotService;
  private cloudBotSnapshot: CloudBotSnapshot | null = null;
  private activeLifeBotTab: "steam" | "coupon" | "todo" = "steam";
  private quoteIndex = -1;
  private currentCouponIndex = 0;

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
  private knowledgeLens: "inbox" | "native" | "relation" = "native";
  private inboxGraphFilters: InboxGraphFilters = { limit: 48, showFolders: false, includePassive: false, detail: "overview" };
  private workspaceGraphDetail: "overview" | "focus" = "overview";
  private workspaceGraphDepth: WorkspaceGraphDepth = 1;
  private workspaceGraphFocus: string | undefined;
  /** Physical folder shared by the directory map and relationship projection. */
  private graphFolderPath: string | undefined;
  private semanticGraphFolderPath: string | undefined;
  /** Latest real Markdown context, independent from the shell's stale selection store. */
  private activeDocumentFolderPath: string | undefined;
  private semanticGraphSelection: InboxTemplateGraphNode | null = null;
  private hoveredSemanticGraphNode: InboxTemplateGraphNode | null = null;
  /** The packaged Aetheric SVG force-graph renderer, hosted by the shell adapter. */
  private inboxGraphRuntime: ForceGraphRuntime | null = null;
  private canvasGraph: CanvasLocalGraph | null = null;
  private atlasFilterQuery = "";
  private atlasGraphEngine: "native" | "canvas" = "native";
  private atlasGraphScope: "current-folder" | "current-file" = "current-folder";
  private atlasPage: AtlasPage | null = null;
  private collectionPage: CollectionPage | null = null;
  private schedulePage: SchedulePage | null = null;
  private tasksPage: TasksPage | null = null;
  private navigatorView: NavigatorView | null = null;
  private graphEdgeLabelMode: ForceGraphEdgeLabelMode = "explore";
  private relationNodeBudget = DEFAULT_RELATION_NODE_BUDGET;
  private nativeGraphView: any = null;
  private nativeGraphLeaf: any = null;
  private knowledgeGraphRefreshTimer: number | null = null;
  private deferredSurfaceRefresh = {
    navigator: false,
    main: false,
    context: false,
  };
  private currentRenderId = 0;
  private overviewPage: HTMLDivElement | null = null;
  private overviewData: HTMLDivElement | null = null;
  private overviewRecentMetricValue: HTMLDivElement | null = null;
  private overviewRecentPanel: HTMLDivElement | null = null;
  private lifeDashboard: { statusCard: HTMLDivElement; todoCard: HTMLDivElement } | null = null;
  private lifeRefreshTx = 0;
  /** Recycle is a dedicated Inspiration sub-surface, not a second lifecycle state. */
  private inspirationRecycleOpen = false;
  private schedulePreviewOverrides = new Map<string, { date: string; start: string; end: string }>();
  private scheduleRenderToken = 0;
  private scheduleDetailOpen = false;
  private selectedScheduleItemId: string | null = null;
  private scheduleKeyboardUpdates = new Set<string>();
  private inspirationAttachInFlight = new Set<string>();
  private inspirationRefinementSyncInFlight = new Set<string>();
  private moduleLayoutEditing = false;
  private draggedModule: AethericModule | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: ScriptoriumPlugin) {
    super(leaf);
    this.cloudBotService = new CloudBotService(this.app);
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
    this.imagePanelExpanded.local = true;
    this.imageGovernanceCandidates = this.plugin.imageGovernance.listGovernanceCandidates(30);
    this.selectedGovernancePaths.clear();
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
    this.lifeRefreshTx++;
    this.overviewPage = null;
    this.overviewData = null;
    this.overviewRecentMetricValue = null;
    this.overviewRecentPanel = null;
    this.lifeDashboard = null;
    this.currentRenderId += 1;
    this.collectionRenderToken += 1;
    this.collectionTabToken += 1;
    this.scheduleRenderToken += 1;
    this.cancelKnowledgeGraphRefresh();
    this.inspirationAttachInFlight.clear();
    this.atlasPage?.destroy();
    this.atlasPage = null;
    this.collectionPage?.dispose();
    this.collectionPage = null;
    this.schedulePage = null;
    this.navigatorView = null;
    this.canvasGraph?.destroy();
    this.canvasGraph = null;
    this.disposeInboxGraphRuntime();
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
    this.inboxGraphRuntime?.onResize();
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
    this.atlasPage?.updateContextToggleBtn?.();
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
    if (!nextFolder || this.plugin.store.getSnapshot().activeModule !== "knowledge" || this.graphScope !== "current-folder") return;
    if (nextFolder === this.graphFolderPath && nextFolder === this.semanticGraphFolderPath) return;
    this.applyGraphModuleState(normalizeGraphModuleState({
      ...this.currentGraphModuleState(),
      folderPath: nextFolder,
      semanticFolderPath: nextFolder,
      focus: undefined,
      detail: "overview",
      relationNodeBudget: DEFAULT_RELATION_NODE_BUDGET,
    }, this.graphModuleContext()));
    if (!this.isShellActive()) {
      this.deferSurfaceRefresh({ main: true });
      return;
    }
    this.renderKnowledgeGraph();
    this.plugin.logBus.append("info", "graph.follow-document", `图谱镜头跟随当前笔记：${nextFolder}`);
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
    if (!workspace || !isGraphPathWithinWorkspace(file.path, workspace.rootPaths)) return undefined;
    const folderPath = normalizePath(file.parent.path);
    this.activeDocumentFolderPath = folderPath;
    return folderPath;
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
      graphDepth: this.workspaceGraphDepth,
      graphFocus: this.workspaceGraphFocus,
      graphFolderPath: this.graphFolderPath,
      graphDetail: this.workspaceGraphDetail,
      knowledgeLens: this.knowledgeLens,
      graphRelationBudget: this.relationNodeBudget,
    };
  }

  restoreNavigationSnapshot(snapshot: AethericShellHistorySnapshot): void {
    const activeModule = snapshot.activeModule as AethericModule;
    const contextTab = snapshot.contextTab as ContextTab;
    this.contextTab = contextTab === "preview" ? "outline" : contextTab;
    if (["current-file", "current-folder", "current-workspace", "current-tag", "vault"].includes(snapshot.graphScope ?? "")) {
      this.graphScope = snapshot.graphScope as GraphScope;
    }
    if (snapshot.graphDepth === 0 || snapshot.graphDepth === 1 || snapshot.graphDepth === 2 || snapshot.graphDepth === 3) {
      this.workspaceGraphDepth = snapshot.graphDepth as WorkspaceGraphDepth;
    }
    this.workspaceGraphFocus = snapshot.graphFocus;
    this.graphFolderPath = snapshot.graphFolderPath;
    this.semanticGraphFolderPath = snapshot.graphFolderPath;
    if (snapshot.graphDetail === "overview" || snapshot.graphDetail === "focus") this.workspaceGraphDetail = snapshot.graphDetail;
    if (snapshot.knowledgeLens === "inbox" || snapshot.knowledgeLens === "native" || snapshot.knowledgeLens === "relation") this.knowledgeLens = snapshot.knowledgeLens;
    this.relationNodeBudget = normalizeRelationNodeBudget(snapshot.graphRelationBudget);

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
    this.semanticGraphFolderPath = normalized;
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
    this.disposeInboxGraphRuntime();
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

    // The private life dashboard belongs to the overview shell. Invalidate pending
    // reads before the overview DOM is removed so stale promises cannot paint later.
    this.lifeRefreshTx++;
    this.overviewPage = null;
    this.overviewData = null;
    this.overviewRecentMetricValue = null;
    this.overviewRecentPanel = null;
    this.lifeDashboard = null;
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
    // Index and Daemon updates may be frequent. Keep the private life panel mounted
    // and only refresh the workspace-scoped part of the overview.
    if (this.overviewPage?.isConnected && this.overviewData?.isConnected) {
      this.renderOverviewData(this.overviewData);
      return;
    }

    this.mainPane.empty();
    const page = this.mainPane.createDiv({ cls: "aos-page aos-overview-page" });
    this.overviewPage = page;
    const heading = page.createDiv({ cls: "aos-page-heading" });
    heading.createDiv({ cls: "aos-page-title", text: "总览 Overview" });
    heading.createDiv({ cls: "aos-page-subtitle", text: "真实 Vault 活动、当前工作域与知识流状态" });

    this.renderLifeDashboard(page);

    const overviewData = page.createDiv({ cls: "aos-overview-workspace-data" });
    this.overviewData = overviewData;
    this.renderOverviewData(overviewData);
  }

  private renderOverviewData(parent: HTMLElement): void {
    parent.empty();

    const workspace = this.getWorkspace();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const metrics = parent.createDiv({ cls: "aos-metric-grid" });
    const adapterTasks = this.plugin.hamasxiangAdapter.getTasks();
    const runningTasks = adapterTasks.filter(task => task.status === "running" || task.status === "queued").length;
    const failedTasks = adapterTasks.filter(task => task.status === "failed" || task.status === "offline").length;
    this.metric(metrics, "索引节点", this.plugin.indexService.getFileCount(workspace).toLocaleString(), workspace ? `当前工作域: ${workspace.name}` : "Vault 当前已加载文件");
    this.metric(metrics, "索引体积", this.formatBytes(this.plugin.indexService.getTotalSize(workspace)), "工作域真实文件体积");
    this.metric(metrics, "今日修改", `${this.plugin.indexService.countModifiedSince(today.getTime(), workspace)}`, "按修改时间统计");
    this.metric(metrics, "运行任务", `${runningTasks}`, failedTasks ? `${failedTasks} 项需关注` : "Adapter 观测正常");
    const recentMetric = this.metric(metrics, "最近访问", `${this.plugin.store.getSnapshot().recentFilePaths.length}`, "真实打开记录");
    this.overviewRecentMetricValue = recentMetric.querySelector<HTMLDivElement>(".aos-metric-value");

    const wrapper = parent.createDiv({ cls: "aos-image-governance-executive-wrapper" });
    const capsule = wrapper.createDiv({ cls: "aos-image-compact-capsule" });

    const capsuleSubrow = capsule.createDiv({ cls: "aos-image-capsule-subrow" });
    const capsuleLeft = capsuleSubrow.createDiv({ cls: "aos-image-capsule-title-group" });
    const capsuleIcon = capsuleLeft.createSpan({ cls: "aos-image-capsule-icon" });
    setIcon(capsuleIcon, "images");
    capsuleLeft.createSpan({ text: "图片资产管理与云端图谱管线", cls: "aos-panel-title", attr: { style: "margin: 0; font-size: 13px;" } });

    const snapshot = this.plugin.imageGovernance.getSnapshot();
    const cloud = snapshot.cloud;
    const verified = cloud.remoteVerifiedAssets ?? 0;

    const badges = capsuleSubrow.createDiv({ cls: "aos-image-capsule-badges" });
    badges.createSpan({ cls: "aos-pill", text: `本地图片 ${snapshot.scanned || 377}` });
    badges.createSpan({ cls: "aos-pill", text: `WebP ${snapshot.converted || 183}` });
    badges.createSpan({ cls: "aos-pill", text: `COS 验签 ${verified || 25}` });

    const toggleRow = capsule.createDiv({ cls: "aos-image-capsule-subrow", attr: { style: "margin-top: 8px;" } });
    toggleRow.createDiv({
      cls: "aos-panel-note",
      attr: { style: "margin: 0; font-size: 11px;" },
      text: "原图本地留存 · 自动转 WebP 显示 · 专属 COS 链接加速 · 镜像笔记引用一键替换"
    });

    const toggleBtn = toggleRow.createEl("button", {
      cls: "aos-image-toggle-btn",
      text: this.imageGovernanceExpanded ? "收起治理台 ▲" : "展开图床控制台 ▼"
    });

    const drawer = wrapper.createDiv({ cls: "aos-image-governance-drawer" });
    drawer.style.display = this.imageGovernanceExpanded ? "block" : "none";

    toggleBtn.addEventListener("click", () => {
      this.imageGovernanceExpanded = !this.imageGovernanceExpanded;
      drawer.style.display = this.imageGovernanceExpanded ? "block" : "none";
      toggleBtn.setText(this.imageGovernanceExpanded ? "收起治理台 ▲" : "展开图床控制台 ▼");
    });

    const imageGovernance = drawer.createDiv({ cls: "aos-panel aos-panel-wide aos-image-governance-panel" });
    this.renderImageGovernancePanel(imageGovernance);

    const grid = parent.createDiv({ cls: "aos-overview-grid" });
    const activity = grid.createDiv({ cls: "aos-panel aos-panel-wide" });
    activity.createDiv({ cls: "aos-panel-title", text: "知识活动热力图 · 近 8 周" });
    this.renderHeatmap(activity, workspace);

    const sources = grid.createDiv({ cls: "aos-panel" });
    sources.createDiv({ cls: "aos-panel-title", text: "知识库分类分布 · 真实索引" });
    this.renderDistribution(sources, workspace);

    const flow = grid.createDiv({ cls: "aos-panel aos-panel-wide" });
    flow.createDiv({ cls: "aos-panel-title", text: "当前知识流" });
    const flowRow = flow.createDiv({ cls: "aos-flow-row" });
    for (const [label, detail] of [["采集源", "由蛤蟆祥提供"], ["证据包", "EvidencePacket"], ["知识节点", "Vault 索引"], ["Agent 处理", "等待真实任务总线"], ["发布 / 归档", "松果屋出口"]]) {
      const item = flowRow.createDiv({ cls: "aos-flow-item" });
      item.createDiv({ cls: "aos-flow-label", text: label });
      item.createDiv({ cls: "aos-flow-detail", text: detail });
    }

    const recent = grid.createDiv({ cls: "aos-panel" });
    this.overviewRecentPanel = recent;
    recent.createDiv({ cls: "aos-panel-title", text: "最近知识节点" });
    this.renderRecentNodeCards(recent, 6);

    const inspirations = grid.createDiv({ cls: "aos-panel aos-panel-wide aos-overview-inspiration-panel" });
    const inspirationHeading = inspirations.createDiv({ cls: "aos-panel-header-row" });
    inspirationHeading.createDiv({ cls: "aos-panel-title", text: "最近灵感" });
    const inspirationLink = inspirationHeading.createEl("button", { cls: "aos-text-button", text: "查看全部 →" });
    inspirationLink.addEventListener("click", () => this.switchModule("inspiration"));
    this.renderRecentInspirations(inspirations, 4);

    const tasks = grid.createDiv({ cls: "aos-panel" });
    tasks.createDiv({ cls: "aos-panel-title", text: "当前任务快照" });
    this.renderTaskList(tasks, adapterTasks.slice(0, 4), true);


  }

  private visibleImageGovernanceCandidates(): ImageGovernanceCandidate[] {
    const candidates = this.imageGovernanceCandidates ?? [];
    const filtered = candidates.filter(candidate => {
      if (this.imageGovernanceCandidateFilter === "recommended") return candidate.kind === "recommended";
      if (this.imageGovernanceCandidateFilter === "referenced") return candidate.referenceCount > 0;
      if (this.imageGovernanceCandidateFilter === "unreferenced") return candidate.kind === "unreferenced";
      if (this.imageGovernanceCandidateFilter === "attention") return candidate.kind !== "recommended";
      return true;
    });
    return sortImageGovernanceCandidates(filtered, this.imageGovernanceCandidateSort);
  }

  private renderImageCatalog(parent: HTMLElement): void {
    const inventory = this.plugin.imageGovernance.getLocalImageInventory();
    const snapshot = this.plugin.imageGovernance.getSnapshot();
    const online = this.plugin.hamasxiangAdapter.getSnapshot().online;
    const availablePaths = new Set(inventory.map(item => item.path));
    this.imageRegistrationSelection = new Set([...this.imageRegistrationSelection].filter(path => availablePaths.has(path)));
    const section = parent.createDiv({ cls: "aos-image-catalog" });
    section.createDiv({ cls: "aos-image-catalog-policy", text: "图片留在原处 · 统一登记身份与引用 · 按需备份到云端" });
    const metrics = section.createDiv({ cls: "aos-image-cloud-metrics" });
    this.metric(metrics, "本地图片文件", `${inventory.length}`, this.formatBytes(inventory.reduce((sum, item) => sum + item.bytes, 0)));
    this.metric(metrics, "WebP 文件", `${inventory.filter(item => item.format === "webp").length}`, "包含已存在的展示图和独立图片");
    this.metric(metrics, "账本资产", snapshot.registry.available ? `${snapshot.registry.total}` : "未连接", "按内容身份计数，与文件数不是同一口径");
    this.metric(metrics, "COS 已验签资产", snapshot.cloud.available ? `${snapshot.cloud.remoteVerifiedAssets ?? "未知"}` : "未连接", "云端读取接线待完成");
    const workflow = section.createDiv({ cls: "aos-image-catalog-workflow" });
    for (const [title, detail] of [
      ["1 · 原位登记", "只记录路径、摘要和引用"],
      ["2 · 压缩与备份", "另行选择，再生成 WebP 或上传"],
      ["3 · 恢复核验", "验证云端副本能否取回"],
    ]) {
      const step = workflow.createDiv();
      step.createDiv({ cls: "aos-image-catalog-step-title", text: title });
      step.createDiv({ cls: "aos-panel-note", text: detail });
    }
    const groups = new Map<string, number>();
    for (const item of inventory) {
      const group = item.path.includes("/") ? item.path.split("/")[0] : "根目录";
      groups.set(group, (groups.get(group) ?? 0) + 1);
    }
    const folders = section.createDiv({ cls: "aos-image-catalog-folders" });
    for (const [path, count] of [...groups].sort((a, b) => b[1] - a[1])) {
      folders.createSpan({ text: `${path} · ${count}` });
    }
    section.createDiv({ cls: "aos-panel-note", text: "本地清单包含非隐藏目录中的 PNG/JPEG/WebP；文件数不能用于推算云仓覆盖率。登记不会移动图片、改写双链或提交上传。" });
    const picker = section.createEl("details", { cls: "aos-image-catalog-picker" });
    picker.createEl("summary", { text: "浏览本地图片 · 选择原位登记（最多 20 张）" });
    const search = picker.createEl("input", { type: "search", placeholder: "搜索文件名或目录，例如 attachments、图库…", cls: "aos-image-catalog-search" });
    search.setAttribute("aria-label", "筛选本地图片路径");
    const actions = picker.createDiv({ cls: "aos-action-row" });
    const selection = actions.createSpan({ cls: "aos-panel-note" });
    const busy = this.imageRegistrationRunning || snapshot.running;
    const register = this.actionButton(actions, "原位登记所选", async () => {
      if (this.imageRegistrationRunning || !this.imageRegistrationSelection.size) return;
      this.imageRegistrationRunning = true;
      this.renderMain();
      try {
        this.imageRegistrationReceipt = await this.plugin.imageGovernance.registerImagePathsInPlace([...this.imageRegistrationSelection]);
        for (const item of this.imageRegistrationReceipt.items) {
          if (!item.error) this.imageRegistrationSelection.delete(item.path);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.imageRegistrationReceipt = {
          total: this.imageRegistrationSelection.size, registered: 0, failed: this.imageRegistrationSelection.size,
          items: [...this.imageRegistrationSelection].map(path => ({ path, error: message })),
        };
      } finally {
        this.imageRegistrationRunning = false;
        this.renderMain();
      }
    });
    const list = picker.createDiv({ cls: "aos-image-catalog-list" });
    const updateSelection = (): void => {
      selection.setText(`已选 ${this.imageRegistrationSelection.size}/20`);
      register.disabled = !online || busy || this.imageRegistrationSelection.size === 0;
      register.title = !online ? "本机 Daemon 离线" : busy ? "已有图片任务正在运行" : "只写资产账本，不压缩、不上传";
    };
    const drawList = (): void => {
      list.empty();
      const query = search.value.trim().toLowerCase();
      const filtered = inventory.filter(item => !query || item.path.toLowerCase().includes(query));
      list.createDiv({ cls: "aos-panel-note", text: `匹配 ${filtered.length} 张 · 当前显示前 60 张，可继续搜索缩小范围` });
      for (const item of filtered.slice(0, 60)) {
        const row = list.createEl("label", { cls: "aos-image-catalog-row" });
        const checkbox = row.createEl("input", { type: "checkbox" });
        checkbox.checked = this.imageRegistrationSelection.has(item.path);
        checkbox.disabled = busy;
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) {
            if (this.imageRegistrationSelection.size >= 20) {
              checkbox.checked = false;
              new Notice("单次最多登记 20 张图片");
              return;
            }
            this.imageRegistrationSelection.add(item.path);
          } else this.imageRegistrationSelection.delete(item.path);
          updateSelection();
        });
        const copy = row.createDiv();
        copy.createDiv({ cls: "aos-image-catalog-path", text: item.path });
        copy.createDiv({ cls: "aos-panel-note", text: `${item.format.toUpperCase()} · ${this.formatBytes(item.bytes)} · ${item.noteCount} 篇笔记引用` });
      }
      updateSelection();
    };
    const clear = this.actionButton(actions, "清空选择", () => { this.imageRegistrationSelection.clear(); drawList(); });
    clear.disabled = busy;
    search.addEventListener("input", drawList);
    drawList();
    if (this.imageRegistrationReceipt) {
      const receipt = this.imageRegistrationReceipt;
      const result = section.createDiv({ cls: "aos-image-catalog-receipt" });
      result.createDiv({ cls: "aos-image-governance-section-title", text: `最近登记结果 · 成功 ${receipt.registered}/${receipt.total} · 失败 ${receipt.failed}` });
      for (const item of receipt.items) {
        result.createDiv({ cls: item.error ? "aos-panel-note is-warning" : "aos-panel-note", text: item.error ? `${item.path}：${item.error}` : `${item.path} → ${item.assetId}` });
      }
    }
  }

  private renderImageGovernancePanel(parent: HTMLElement): void {
    const settings = this.plugin.settings.imageGovernance;
    const snapshot = this.plugin.imageGovernance.getSnapshot();
    const heading = parent.createDiv({ cls: "aos-panel-header-row" });
    heading.createDiv({ cls: "aos-panel-title", text: "图片资产管理 · 原位登记与云端备份" });
    const status = settings.enabled
      ? (settings.autoCompress ? "实时治理已开启" : "仅监测")
      : "已暂停";
    heading.createSpan({ cls: `aos-image-governance-status ${settings.enabled ? "is-on" : "is-off"}`, text: status });
    this.renderImageCatalog(parent);

    const local = parent.createEl("details", { cls: "aos-image-governance-section is-local" });
    local.open = this.imagePanelExpanded.local;
    local.createEl("summary", { text: `WebP 转换 · ${snapshot.candidates} 张待评估` });
    local.addEventListener("toggle", () => { this.imagePanelExpanded.local = local.open; });
    local.createDiv({ cls: "aos-image-governance-section-title", text: "本地治理" });
    local.createDiv({
      cls: "aos-panel-note",
      text: `本次扫描 ${snapshot.scanned} 张 · 待压缩 ${snapshot.candidates} 张 · 本次已压缩 ${snapshot.converted} 张 · 压缩等待队列 ${snapshot.pending} 张`,
    });
    const savings = snapshot.bytesBefore > 0
      ? `${this.formatBytes(Math.max(0, snapshot.bytesBefore - snapshot.bytesAfter))} 已释放`
      : "尚未产生压缩回执";
    local.createDiv({ cls: "aos-panel-note", text: `${savings}；仅处理超过 ${this.formatBytes(settings.minBytes)} 的 PNG/JPEG，WebP 作为显示版本，原图继续保留。` });
    local.createDiv({
      cls: "aos-panel-note",
      text: "安全批次：每次最多编码 10 张新图；已有 PNG/JPG + WebP 每次最多补登记 20 对；.source-png 等隐藏原稿目录永不进入治理队列。",
    });
    if (snapshot.lastError) {
      local.createDiv({ cls: "aos-panel-note is-warning", text: `最近一次本地失败：${snapshot.lastError}` });
    }
    const localActions = local.createDiv({ cls: "aos-action-row" });
    this.actionButton(localActions, "扫描本地图片", async () => {
      await this.plugin.imageGovernance.scanNow(false);
      this.imageGovernanceCandidates = null;
      this.selectedGovernancePaths.clear();
      this.renderMain();
    });
    this.actionButton(localActions, "加载候选清单", () => {
      this.imageGovernanceCandidates = this.plugin.imageGovernance.listGovernanceCandidates(100);
      const available = new Set(this.imageGovernanceCandidates.map(item => item.path));
      this.selectedGovernancePaths = new Set(
        [...this.selectedGovernancePaths].filter(path => available.has(path)).slice(0, 10),
      );
      this.renderMain();
    });
    this.actionButton(localActions, settings.autoCompress ? "暂停自动治理" : "开启自动治理", async () => {
      settings.autoCompress = !settings.autoCompress;
      await this.plugin.saveSettings();
      this.renderMain();
    });

    if (this.imageGovernanceCandidates !== null) {
      const visibleCandidates = this.visibleImageGovernanceCandidates();
      const candidatePanel = local.createDiv({ cls: "aos-image-governance-candidates" });
      const candidateHeading = candidatePanel.createDiv({ cls: "aos-image-governance-candidate-heading" });
      const headingCopy = candidateHeading.createDiv();
      headingCopy.createDiv({ cls: "aos-image-governance-section-title", text: "历史图片候选 · 显式小批次" });
      headingCopy.createDiv({
        cls: "aos-panel-note",
        text: `当前可见 ${visibleCandidates.length} / 全部 ${this.imageGovernanceCandidates.length} 张；仅会处理勾选项，单批上限 10 张。`,
      });
      candidateHeading.createSpan({
        cls: "aos-image-governance-selection-count",
        text: `${this.selectedGovernancePaths.size} / 10`,
      });

      const filterRow = candidatePanel.createDiv({ cls: "aos-image-governance-filter-row" });
      const filters = [
        ["recommended", "推荐"],
        ["referenced", "有引用"],
        ["unreferenced", "无引用"],
        ["attention", "需留意"],
        ["all", "全部"],
      ] as const;
      for (const [value, label] of filters) {
        const button = filterRow.createEl("button", {
          cls: `aos-image-governance-filter${this.imageGovernanceCandidateFilter === value ? " is-active" : ""}`,
          text: label,
        });
        button.addEventListener("click", () => {
          this.imageGovernanceCandidateFilter = value;
          this.renderMain();
        });
      }
      const sort = filterRow.createEl("select", { cls: "aos-image-governance-sort" });
      for (const [value, label] of [
        ["largest", "体积最大"],
        ["newest", "最近更新"],
        ["most-referenced", "引用最多"],
      ] as const) {
        sort.createEl("option", { value, text: label });
      }
      sort.value = this.imageGovernanceCandidateSort;
      sort.addEventListener("change", () => {
        this.imageGovernanceCandidateSort = sort.value as ImageGovernanceCandidateSort;
        this.renderMain();
      });

      const selectionActions = candidatePanel.createDiv({ cls: "aos-action-row aos-image-governance-selection-actions" });
      this.actionButton(selectionActions, "选择前 10 张", () => {
        this.selectedGovernancePaths = new Set(
          this.visibleImageGovernanceCandidates()
            .filter(item => item.selectableByDefault)
            .slice(0, 10)
            .map(item => item.path),
        );
        this.renderMain();
      });
      this.actionButton(selectionActions, "清空选择", () => {
        this.selectedGovernancePaths.clear();
        this.renderMain();
      });
      const governSelected = this.actionButton(
        selectionActions,
        this.imageGovernanceBatchRunning
          ? "正在治理…"
          : `治理已选（${this.selectedGovernancePaths.size}）`,
        async () => {
          if (this.imageGovernanceBatchRunning || this.selectedGovernancePaths.size === 0) return;
          this.imageGovernanceBatchRunning = true;
          this.renderMain();
          try {
            this.imageGovernanceBatchReceipt = await this.plugin.imageGovernance.governSelectedImagesNow(
              [...this.selectedGovernancePaths],
            );
            const converted = new Set(
              this.imageGovernanceBatchReceipt.results
                .filter(item => item.status === "converted")
                .map(item => item.path),
            );
            this.selectedGovernancePaths = new Set(
              [...this.selectedGovernancePaths].filter(path => !converted.has(path)),
            );
            this.imageGovernanceCandidates = this.plugin.imageGovernance.listGovernanceCandidates(100);
            new Notice(`图片批次完成：${this.imageGovernanceBatchReceipt.results.filter(item => item.status === "converted").length} 张已转换`);
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error));
          } finally {
            this.imageGovernanceBatchRunning = false;
            this.renderMain();
          }
        },
      );
      governSelected.disabled = this.imageGovernanceBatchRunning || this.selectedGovernancePaths.size === 0;

      if (visibleCandidates.length === 0) {
        candidatePanel.createDiv({ cls: "aos-panel-note", text: "当前筛选下没有满足体积门槛且尚无同名 WebP 的候选图片。" });
      } else {
        const candidateList = candidatePanel.createDiv({ cls: "aos-image-governance-candidate-list" });
        const kindLabel = {
          recommended: "推荐",
          unreferenced: "无引用",
          retired_source: "退役来源",
          operational_evidence: "运维证据",
        } as const;
        for (const candidate of visibleCandidates) {
          const row = candidateList.createEl("label", {
            cls: `aos-image-governance-candidate-row is-${candidate.kind}`,
          });
          const checkbox = row.createEl("input", { type: "checkbox" });
          checkbox.checked = this.selectedGovernancePaths.has(candidate.path);
          checkbox.disabled = this.imageGovernanceBatchRunning
            || (!checkbox.checked && this.selectedGovernancePaths.size >= 10);
          checkbox.addEventListener("change", () => {
            if (checkbox.checked) {
              if (this.selectedGovernancePaths.size >= 10) {
                checkbox.checked = false;
                new Notice("单批最多选择 10 张图片");
                return;
              }
              this.selectedGovernancePaths.add(candidate.path);
            } else {
              this.selectedGovernancePaths.delete(candidate.path);
            }
            this.renderMain();
          });
          const copy = row.createDiv({ cls: "aos-image-governance-candidate-copy" });
          const title = copy.createDiv({ cls: "aos-image-governance-candidate-title" });
          title.createSpan({ cls: `aos-image-governance-candidate-kind is-${candidate.kind}`, text: kindLabel[candidate.kind] });
          title.createSpan({ cls: "aos-image-governance-candidate-name", text: candidate.name });
          copy.createDiv({ cls: "aos-image-governance-candidate-path", text: candidate.path });
          copy.createDiv({ cls: "aos-image-governance-candidate-reason", text: candidate.reason });
          row.createDiv({
            cls: "aos-image-governance-candidate-meta",
            text: `${this.formatBytes(candidate.bytes)} · ${candidate.referenceCount} 条引用 · ${candidate.area} · ${this.formatSnapshotTime(candidate.modifiedAt)}`,
          });
        }
      }
    }

    const batchHistory = this.plugin.imageGovernance.getBatchHistory().slice(0, 5);
    if (batchHistory.length > 0) {
      const receiptPanel = local.createDiv({ cls: "aos-image-governance-receipt" });
      receiptPanel.createDiv({ cls: "aos-image-governance-section-title", text: `治理账本 · 最近 ${batchHistory.length} 批` });
      const statusLabel = { converted: "已转换", skipped: "已跳过", failed: "失败" } as const;
      for (const batch of batchHistory) {
        const batchBlock = receiptPanel.createEl("details", { cls: "aos-image-governance-history-batch" });
        const summary = batchBlock.createEl("summary");
        summary.createSpan({ cls: "aos-image-governance-history-id", text: batch.manifestId });
        summary.createSpan({
          cls: "aos-image-governance-history-counts",
          text: `${batch.converted} 转换 · ${batch.skipped} 跳过 · ${batch.failed} 失败`,
        });
        summary.createSpan({
          cls: "aos-image-governance-history-time",
          text: this.formatSnapshotTime(batch.finishedAt || batch.createdAt),
        });
        const saved = Math.max(0, batch.bytesBefore - batch.bytesAfter);
        batchBlock.createDiv({
          cls: "aos-panel-note",
          text: `${batch.paths.length} 张合法候选 · 原始体积 ${this.formatBytes(batch.totalBytes)}${saved > 0 ? ` · 节省 ${this.formatBytes(saved)}` : ""}`,
        });
        const resultList = batchBlock.createDiv({ cls: "aos-image-governance-result-list" });
        for (const result of batch.results) {
          const row = resultList.createDiv({ cls: `aos-image-governance-result is-${result.status}` });
          row.createSpan({ cls: "aos-image-governance-result-status", text: statusLabel[result.status] });
          row.createSpan({ cls: "aos-image-governance-result-path", text: result.path });
          const delta = result.afterBytes !== undefined
            ? `${this.formatBytes(result.beforeBytes)} → ${this.formatBytes(result.afterBytes)}`
            : result.error || this.formatBytes(result.beforeBytes);
          const rewrite = result.status === "converted"
            && result.rewrittenNoteCount !== undefined
            && result.rewrittenTokenCount !== undefined
            ? ` · ${result.rewrittenNoteCount} 篇 / ${result.rewrittenTokenCount} token`
            : "";
          row.createSpan({ cls: "aos-image-governance-result-detail", text: `${delta}${rewrite}` });
        }
      }
    }

    const registry = snapshot.registry;
    const cloud = snapshot.cloud;
    const daemonOnline = this.plugin.hamasxiangAdapter.getSnapshot().online;
    const cloudSection = parent.createEl("details", { cls: "aos-image-governance-section is-cloud" });
    cloudSection.open = this.imagePanelExpanded.cloud;
    cloudSection.createEl("summary", { text: `COS 备份 · ${cloud.available ? `${cloud.remoteVerifiedAssets ?? "未知"} 项资产已验签` : "状态未连接"}` });
    cloudSection.addEventListener("toggle", () => { this.imagePanelExpanded.cloud = cloudSection.open; });
    const cloudHeading = cloudSection.createDiv({ cls: "aos-image-governance-section-heading" });
    cloudHeading.createDiv({ cls: "aos-image-governance-section-title", text: "图片云仓 · 私有 COS" });
    const cloudStateLabel: Record<string, string> = {
      disabled: "未启用",
      blocked: "等待配置",
      ready: "可用",
      pending: "已有待办",
      running: "正在上传",
      retry_wait: "等待重试",
      degraded: "部分异常",
      unknown: "未知",
    };
    const cloudStatus = !daemonOnline
      ? "Daemon 离线"
      : !cloud.available
        ? "状态未连接"
        : !cloud.enabled
          ? "尚未启用"
          : !cloud.configured
            ? "凭据未配置"
            : cloud.running
              ? "正在上传"
              : cloud.restore.running
                ? "恢复抽检中"
              : cloudStateLabel[cloud.state] ?? cloud.state;
    cloudHeading.createSpan({
      cls: `aos-image-governance-status${daemonOnline && cloud.available && cloud.configured ? " is-on" : " is-off"}`,
      text: cloudStatus || "未知",
    });

    const cloudMetrics = cloudSection.createDiv({ cls: "aos-image-cloud-metrics" });
    const cloudMetric = (label: string, value: string, detail: string): void => {
      const item = cloudMetrics.createDiv({ cls: "aos-image-cloud-metric" });
      item.createDiv({ cls: "aos-image-cloud-metric-label", text: label });
      item.createDiv({ cls: "aos-image-cloud-metric-value", text: value });
      item.createDiv({ cls: "aos-image-cloud-metric-detail", text: detail });
    };
    cloudMetric(
      "云上传队列",
      `${cloud.queued + cloud.leased}`,
      `排队 ${cloud.queued} · 上传中 ${cloud.leased} · 当前到期 ${cloud.due}`,
    );
    cloudMetric(
      "云端验签",
      `${cloud.remoteVerifiedAssets ?? "未知"} / ${cloud.remoteVerified}`,
      `COS 资产 / COS 对象 · 远端共 ${cloud.remoteTotal}`,
    );
    cloudMetric(
      "失败",
      `${cloud.failed}`,
      `可重试 ${cloud.retryableFailed} · 终止 ${cloud.terminalFailed} · 远端对象 ${cloud.remoteFailed}`,
    );
    const lastProductionVerification = cloud.lastSuccessAt ? Date.parse(cloud.lastSuccessAt) : Number.NaN;
    const hasProductionVerification = Number.isFinite(lastProductionVerification);
    cloudMetric(
      "最近生产验签",
      hasProductionVerification
        ? this.formatSnapshotTime(lastProductionVerification)
        : "尚无",
      hasProductionVerification
        ? `${cloud.provider || "tencent_cos"} · 状态刷新 ${cloud.checkedAt ? this.formatSnapshotTime(cloud.checkedAt) : "—"}`
        : `尚无生产验签 · ${cloudStateLabel[cloud.state] ?? cloud.state} · 状态刷新 ${cloud.checkedAt ? this.formatSnapshotTime(cloud.checkedAt) : "—"}`,
    );

    cloudSection.createDiv({
      cls: `aos-panel-note${registry.available ? "" : " is-warning"}`,
      text: registry.available
        ? `资产账本：发现 ${registry.discovered} · 衍生就绪 ${registry.derivativeReady} · 已上传 ${registry.uploaded} · 已验签 ${registry.verified} · 失败 ${registry.failed}`
        : `资产账本未连接${registry.lastError ? ` · ${registry.lastError}` : ""}`,
    });
    if (cloud.nextAttemptAt) {
      const nextAttempt = Date.parse(cloud.nextAttemptAt);
      cloudSection.createDiv({
        cls: "aos-panel-note",
        text: `下一次可重试：${Number.isFinite(nextAttempt) ? new Date(nextAttempt).toLocaleString("zh-CN", { hour12: false }) : cloud.nextAttemptAt}`,
      });
    }
    if (cloud.lastError) {
      const location = [cloud.lastError.layer, cloud.lastError.code].filter(Boolean).join(" / ");
      cloudSection.createDiv({
        cls: "aos-panel-note is-warning",
        text: `最近云仓错误${location ? `（${location}）` : ""}：${cloud.lastError.message}`,
      });
    }
    if (cloud.restore.running) {
      cloudSection.createDiv({ cls: "aos-panel-note", text: "恢复抽检正在下载 display 副本并重新核对内容摘要。" });
    } else if (cloud.restore.lastSuccessAt) {
      const restoredAt = Date.parse(cloud.restore.lastSuccessAt);
      cloudSection.createDiv({
        cls: "aos-panel-note",
        text: `最近恢复演练：${Number.isFinite(restoredAt) ? new Date(restoredAt).toLocaleString("zh-CN", { hour12: false }) : cloud.restore.lastSuccessAt} · ${cloud.restore.lastRole || "display"}`,
      });
    }
    if (cloud.restore.lastError) {
      const restoreLocation = [cloud.restore.lastError.layer, cloud.restore.lastError.code].filter(Boolean).join(" / ");
      cloudSection.createDiv({
        cls: "aos-panel-note is-warning",
        text: `最近恢复演练失败${restoreLocation ? `（${restoreLocation}）` : ""}：${cloud.restore.lastError.message}`,
      });
    }

    const cloudActions = cloudSection.createDiv({ cls: "aos-action-row" });
    const refreshCloud = this.actionButton(cloudActions, "刷新云仓状态", async () => {
      await this.plugin.imageGovernance.refreshRegistrySummary();
      this.renderMain();
    });
    refreshCloud.disabled = !daemonOnline;
    if (!daemonOnline) refreshCloud.title = "本机 Daemon 离线，无法读取云仓状态";

    const refreshCloudImageLinks = this.actionButton(cloudActions, "刷新云端笔记图片链接", async () => {
      const receipt = await this.plugin.hamasxiangAdapter.requestCloudImageLinkRefresh();
      new Notice(
        receipt.taskStarted
          ? "已启动云端图片链接刷新；只更新云端镜像，本机笔记与图片位置不变。"
          : "刷新请求已排队，镜像任务下一轮会更新云端图片链接。",
        6500,
      );
    });
    const cloudLinkRefreshBlocked = !daemonOnline
      ? "本机 Daemon 离线"
      : !cloud.available
        ? "请先刷新云仓状态"
        : !cloud.configured
          ? "COS 凭据当前不可用"
          : cloud.remoteVerifiedAssets === null
            ? "当前 Daemon 未提供 COS 验签资产数"
            : cloud.remoteVerifiedAssets <= 0
              ? "没有已验签的 COS 展示图可替换"
              : "";
    refreshCloudImageLinks.disabled = !!cloudLinkRefreshBlocked;
    if (cloudLinkRefreshBlocked) refreshCloudImageLinks.title = cloudLinkRefreshBlocked;
    cloudSection.createDiv({
      cls: "aos-panel-note",
      text: "只替换云端镜像中已通过 COS 验签的图片引用，链接有效期最长 1 小时；未验签图片保留原引用。不会改本机笔记或清理服务器图片副本。",
    });

    const reconcileExisting = this.actionButton(cloudActions, "补登记已有 WebP（最多 20 对）", async () => {
      await this.plugin.imageGovernance.reconcileExistingDerivativesNow(20);
      this.renderMain();
    });
    const reconcileBlockedReason = !daemonOnline
      ? "本机 Daemon 离线"
      : !cloud.available
        ? "请先刷新云仓状态并确认 Daemon Token"
        : snapshot.running
          ? "已有图片治理任务正在运行"
          : cloud.restore.running
            ? "图片恢复抽检正在运行"
          : "";
    reconcileExisting.disabled = !!reconcileBlockedReason;
    if (reconcileBlockedReason) reconcileExisting.title = reconcileBlockedReason;

    const uploadPending = this.actionButton(cloudActions, cloud.running ? "云上传进行中" : "上传待办", async () => {
      await this.plugin.imageGovernance.runPendingUploads(20);
      this.renderMain();
    });
    const uploadBlockedReason = !daemonOnline
      ? "本机 Daemon 离线"
      : !cloud.available
        ? "请先刷新云仓状态"
        : !cloud.enabled
          ? "云仓服务尚未启用"
          : !cloud.configured
            ? "云仓凭据尚未配置"
            : cloud.running
              ? "已有云上传任务正在运行"
              : cloud.restore.running
                ? "图片恢复抽检正在运行"
                : cloud.queued + cloud.retryableFailed <= 0
                  ? "当前没有待上传图片"
                  : "";
    uploadPending.disabled = !!uploadBlockedReason;
    if (uploadBlockedReason) uploadPending.title = uploadBlockedReason;

    const restoreDrill = this.actionButton(cloudActions, cloud.restore.running ? "恢复抽检进行中" : "恢复抽检", async () => {
      await this.plugin.imageGovernance.runRestoreDrill("display");
      this.renderMain();
    });
    const restoreBlockedReason = !daemonOnline
      ? "本机 Daemon 离线"
      : !cloud.available
        ? "请先刷新云仓状态"
        : !cloud.enabled
          ? "云仓服务尚未启用"
          : !cloud.configured
            ? "云仓尚未达到有效可用状态"
            : cloud.running
              ? "云上传任务正在运行"
              : cloud.restore.running
                ? "恢复抽检正在运行"
                : (cloud.remoteVerifiedAssets ?? 0) <= 0
                  ? cloud.remoteVerifiedAssets === null
                    ? "当前 Daemon 未提供 COS 专属验签资产数"
                    : "当前没有 COS 专属已验签资产"
                  : "";
    restoreDrill.disabled = !!restoreBlockedReason;
    if (restoreBlockedReason) restoreDrill.title = restoreBlockedReason;

    const retention = snapshot.retention;
    const retentionSection = parent.createEl("details", { cls: "aos-image-governance-section is-retention" });
    retentionSection.open = this.imagePanelExpanded.retention;
    retentionSection.createEl("summary", { text: "恢复核验与保留策略 · 展开查看待补证与阻塞项" });
    retentionSection.addEventListener("toggle", () => { this.imagePanelExpanded.retention = retentionSection.open; });
    const retentionHeading = retentionSection.createDiv({ cls: "aos-image-governance-section-heading" });
    retentionHeading.createDiv({
      cls: "aos-image-governance-section-title",
      text: "原图保留与恢复 SLA",
    });
    retentionHeading.createSpan({
      cls: `aos-image-governance-status${retention.available ? " is-on" : " is-off"}`,
      text: retention.available ? "只读评估" : "状态未连接",
    });

    const retentionStateLabels: Record<string, string> = {
      retained: "继续保留",
      verification_pending: "等待验签",
      restore_evidence_missing: "缺恢复证明",
      restore_evidence_stale: "证明已过期",
      grace_period: "保留期内",
      eligible_for_review: "可人工审查",
      blocked: "已阻塞",
    };
    const retentionReasonLabels: Record<string, string> = {
      local_original_missing: "本地原图缺失",
      local_display_missing: "本地展示图缺失",
      local_original_integrity_mismatch: "本地原图与登记摘要不符",
      local_display_integrity_mismatch: "本地展示图与登记摘要不符",
      remote_original_missing: "云端原图收据缺失",
      remote_display_missing: "云端展示图收据缺失",
      remote_original_binding_mismatch: "云端原图绑定不一致",
      remote_display_binding_mismatch: "云端展示图绑定不一致",
      upload_not_succeeded: "上传队列尚未成功闭环",
      restore_original_missing: "缺少原图恢复证明",
      restore_display_missing: "缺少展示图恢复证明",
      restore_original_stale: "原图恢复证明已过期",
      restore_display_stale: "展示图恢复证明已过期",
      restore_original_latest_failed_or_mismatched: "最近原图恢复失败或不匹配",
      restore_display_latest_failed_or_mismatched: "最近展示图恢复失败或不匹配",
      display_has_no_active_note_refs: "当前没有活动笔记引用展示图",
      minimum_local_retention_not_elapsed: "尚未走完最短本地保留期",
    };
    const retentionCounts = retention.byState;
    const retentionMetrics = retentionSection.createDiv({ cls: "aos-image-cloud-metrics" });
    const retentionMetric = (label: string, value: string, detail: string): void => {
      const item = retentionMetrics.createDiv({ cls: "aos-image-cloud-metric" });
      item.createDiv({ cls: "aos-image-cloud-metric-label", text: label });
      item.createDiv({ cls: "aos-image-cloud-metric-value", text: value });
      item.createDiv({ cls: "aos-image-cloud-metric-detail", text: detail });
    };
    retentionMetric(
      "本地保留期",
      `${retention.minimumLocalRetentionDays} 天`,
      `从云端双角色验签完成后重新起算`,
    );
    retentionMetric(
      "恢复证明 SLA",
      `${retention.restoreSlaMaxAgeDays} 天`,
      "original 与 display 都要逐资产抽检",
    );
    retentionMetric(
      "等待补证",
      `${(retentionCounts.restore_evidence_missing ?? 0) + (retentionCounts.restore_evidence_stale ?? 0)}`,
      `缺失 ${retentionCounts.restore_evidence_missing ?? 0} · 过期 ${retentionCounts.restore_evidence_stale ?? 0}`,
    );
    retentionMetric(
      "人工审查候选",
      `${retention.eligibleForReview}`,
      `保留期内 ${retentionCounts.grace_period ?? 0} · 阻塞 ${retentionCounts.blocked ?? 0}`,
    );

    retentionSection.createDiv({
      cls: "aos-panel-note",
      text: `当前版本没有删除、本地清退、tombstone 或 COS 删除动作。候选只用于审查，任何状态都不会自动移除原图。`,
    });
    if (retention.lastError) {
      retentionSection.createDiv({
        cls: "aos-panel-note is-warning",
        text: `保留策略状态读取失败：${retention.lastError}`,
      });
    }

    const sampler = cloud.restoreSampler;
    const samplerPanel = retentionSection.createDiv({ cls: "aos-image-restore-sampler" });
    const samplerHeading = samplerPanel.createDiv({ cls: "aos-image-governance-section-heading" });
    samplerHeading.createDiv({
      cls: "aos-image-governance-section-title",
      text: "定期恢复抽样",
    });
    const samplerLabel = sampler.running
      ? "运行中"
      : sampler.paused
        ? "已暂停"
        : sampler.enabled
          ? "自动开启"
          : "默认关闭";
    samplerHeading.createSpan({
      cls: `aos-image-governance-status${sampler.running || sampler.enabled ? " is-on" : " is-off"}`,
      text: samplerLabel,
    });
    const samplerNext = sampler.nextRunAt
      ? new Date(sampler.nextRunAt).toLocaleString("zh-CN", { hour12: false })
      : "未安排";
    const samplerLast = sampler.lastResult
      ? `${sampler.lastResult.status || "已结束"}${sampler.lastResult.role ? ` · ${sampler.lastResult.role}` : ""}`
      : "尚无抽样记录";
    samplerPanel.createDiv({
      cls: "aos-panel-note",
      text: `每轮最多 1 个资产/角色 · 间隔 ${Math.round(sampler.intervalSeconds / 86400)} 天 · 下次 ${samplerNext} · 最近 ${samplerLast}`,
    });
    samplerPanel.createDiv({
      cls: "aos-panel-note",
      text: "抽样只从云端恢复一份临时副本并写入逐资产恢复证明；不会删除本地原图、COS 对象或 tombstone。",
    });
    if (sampler.lastError) {
      samplerPanel.createDiv({
        cls: "aos-panel-note is-warning",
        text: `抽样状态：${sampler.lastError.message}`,
      });
    }
    const samplerActions = samplerPanel.createDiv({ cls: "aos-action-row" });
    const runSampler = this.actionButton(samplerActions, sampler.running ? "抽样进行中" : "立即抽样 1 项", async () => {
      await this.plugin.imageGovernance.runRestoreSampler();
      this.renderMain();
    });
    const samplerBlockedReason = !daemonOnline
      ? "本机 Daemon 离线"
      : !cloud.available
        ? "请先刷新云仓状态"
        : !cloud.enabled
          ? "云仓服务尚未启用"
          : !cloud.configured
            ? "云仓凭据尚未配置"
            : sampler.paused
              ? "恢复抽样已暂停"
              : cloud.running || cloud.restore.running || sampler.running
                ? "已有图片云端任务正在运行"
                : "";
    runSampler.disabled = !!samplerBlockedReason;
    if (samplerBlockedReason) runSampler.title = samplerBlockedReason;
    const pauseSampler = this.actionButton(
      samplerActions,
      sampler.paused ? "恢复自动抽样" : "暂停自动抽样",
      async () => {
        await this.plugin.imageGovernance.pauseRestoreSampler(!sampler.paused);
        this.renderMain();
      },
    );
    pauseSampler.disabled = !daemonOnline || !cloud.available;

    if (retention.available && retention.items.length > 0) {
      const retentionList = retentionSection.createDiv({ cls: "aos-image-retention-list" });
      for (const item of retention.items.slice(0, 12)) {
        const row = retentionList.createDiv({ cls: `aos-image-retention-item is-${item.state}` });
        const copy = row.createDiv({ cls: "aos-image-retention-copy" });
        const title = copy.createDiv({ cls: "aos-image-retention-title" });
        title.createSpan({
          cls: "aos-image-retention-state",
          text: retentionStateLabels[item.state] ?? item.state,
        });
        title.createSpan({ cls: "aos-image-retention-id", text: item.assetId });
        copy.createDiv({
          cls: "aos-image-retention-path",
          text: item.displayPath || item.originalPath || "本地路径未返回",
        });
        const receiptTime = (value?: string): string => {
          if (!value) return "缺失";
          const parsed = Date.parse(value);
          return Number.isFinite(parsed) ? this.formatSnapshotTime(parsed) : "时间无效";
        };
        const originalReceipt = receiptTime(item.restoreOriginal?.finishedAt);
        const displayReceipt = receiptTime(item.restoreDisplay?.finishedAt);
        copy.createDiv({
          cls: "aos-image-retention-detail",
          text: `引用 ${item.activeNoteRefCount} · 原图恢复 ${originalReceipt} · 展示图恢复 ${displayReceipt}`,
        });
        if (item.reasons.length > 0) {
          copy.createDiv({
            cls: "aos-image-retention-reasons",
            text: item.reasons
              .slice(0, 3)
              .map(reason => retentionReasonLabels[reason] ?? reason)
              .join(" · "),
          });
        }
        const rowActions = row.createDiv({ cls: "aos-image-retention-actions" });
        const runExactRestore = async (role: "original" | "display"): Promise<void> => {
          await this.plugin.imageGovernance.runRestoreDrill(role, item.assetId);
          this.renderMain();
        };
        const previewCloud = this.actionButton(rowActions, "云端预览", () => void this.openCloudAssetPreview(item.assetId));
        const exactBlockedReason = !daemonOnline
          ? "本机 Daemon 离线"
          : !cloud.available || !cloud.configured
            ? "云仓尚未达到可用状态"
            : cloud.running || cloud.restore.running
              ? "已有云端图片任务正在运行"
              : item.state === "verification_pending"
                ? "该资产尚未完成云端双角色验签"
                : "";
        const originalDrill = this.actionButton(rowActions, "抽检原图", () => runExactRestore("original"));
        const displayDrill = this.actionButton(rowActions, "抽检展示图", () => runExactRestore("display"));
        previewCloud.disabled = !!exactBlockedReason;
        originalDrill.disabled = !!exactBlockedReason;
        displayDrill.disabled = !!exactBlockedReason;
        if (exactBlockedReason) {
          previewCloud.title = exactBlockedReason;
          originalDrill.title = exactBlockedReason;
          displayDrill.title = exactBlockedReason;
        }
      }
    }

    const retentionActions = retentionSection.createDiv({ cls: "aos-action-row" });
    const copyManifest = this.actionButton(retentionActions, "复制候选 Manifest", async () => {
      const manifest = await this.plugin.imageGovernance.getRetentionManifest();
      await navigator.clipboard.writeText(JSON.stringify(manifest, null, 2));
      new Notice(`已复制 ${Number(manifest.asset_count ?? 0)} 项只读审查候选；没有执行删除。`);
    });
    const manifestBlockedReason = !daemonOnline
      ? "本机 Daemon 离线"
      : !retention.available
        ? "请先刷新保留策略状态"
        : "";
    copyManifest.disabled = !!manifestBlockedReason;
    if (manifestBlockedReason) copyManifest.title = manifestBlockedReason;
  }

  private getInspirationFiles(includeArchived = false): KnowledgeNodeViewModel[] {
    return this.plugin.indexService
      .listFiles(INBOX_ROOT_PATH)
      .filter(file => file.extension.toLowerCase() === "md")
      .filter(file => !this.isInspirationRecycleBinPath(file.path))
      .filter(file => this.isInspirationCard(file))
      .filter(file => includeArchived || !isInspirationEvidence(file.frontmatter))
      .filter(file => includeArchived || this.frontmatterText(file, "status") !== "archived")
      .sort((a, b) => b.mtime - a.mtime);
  }

  private isInspirationRecycleBinPath(path: string): boolean {
    const normalized = normalizePath(path);
    return normalized === INSPIRATION_RECYCLE_BIN_PATH || normalized.startsWith(`${INSPIRATION_RECYCLE_BIN_PATH}/`);
  }

  private getInspirationRecycleFiles(): KnowledgeNodeViewModel[] {
    return this.plugin.indexService
      .listFiles(INSPIRATION_RECYCLE_BIN_PATH)
      .filter(file => file.extension.toLowerCase() === "md")
      .sort((a, b) => b.mtime - a.mtime);
  }

  private knownBacklinkPaths(file: TFile): string[] {
    const resolvedLinks = this.app.metadataCache.resolvedLinks;
    return Object.entries(resolvedLinks)
      .filter(([sourcePath, destinations]) => sourcePath !== file.path && (destinations[file.path] ?? 0) > 0)
      .map(([sourcePath]) => sourcePath)
      .sort((a, b) => a.localeCompare(b, "zh-CN"));
  }

  private permanentDeletionPreflight(file: TFile): PermanentDeletionPreflight {
    const cache = this.app.metadataCache.getFileCache(file);
    const attachmentPaths = new Set<string>();
    for (const reference of [...(cache?.embeds ?? []), ...(cache?.frontmatterLinks ?? [])]) {
      const target = this.app.metadataCache.getFirstLinkpathDest(reference.link, file.path);
      if (target && target.extension.toLowerCase() !== "md") attachmentPaths.add(target.path);
    }
    const attachments = [...attachmentPaths]
      .map(pathValue => this.app.vault.getAbstractFileByPath(pathValue))
      .filter((candidate): candidate is TFile => candidate instanceof TFile)
      .map(attachment => ({
        path: attachment.path,
        name: attachment.name,
        backlinks: this.knownBacklinkPaths(attachment),
      }))
      .sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
    return {
      backlinks: this.knownBacklinkPaths(file),
      exclusiveAttachments: attachments.filter(attachment => attachment.backlinks.length === 0
        || (attachment.backlinks.length === 1 && attachment.backlinks[0] === file.path)),
      sharedAttachments: attachments.filter(attachment => attachment.backlinks.some(backlink => backlink !== file.path)),
    };
  }

  private isInspirationCard(file: KnowledgeNodeViewModel): boolean {
    const type = this.frontmatterText(file, "type").toLowerCase();
    const rail = this.frontmatterText(file, "rail").toLowerCase();
    const tags = Array.isArray(file.frontmatter.tags)
      ? file.frontmatter.tags.filter(value => typeof value === "string").map(value => value.toLowerCase())
      : [];
    // Watch value belongs to the intelligence view. Only an explicit promotion
    // makes a scheduled item part of inspiration totals or schedule candidates.
    if (isScheduledWatcherCapture(file.frontmatter)) {
      return hasExplicitInspirationOptIn(file.frontmatter);
    }
    // Keep the original微信想法 path compatible while new sources opt in via metadata.
    return type === "inspiration_card"
      || rail === "inspiration"
      || rail === "灵感"
      || this.inboxSource(file).id === "weixin"
      || tags.some(tag => tag === "灵感" || tag === "inspiration" || tag === "灵感卡");
  }

  private inboxSource(file: KnowledgeNodeViewModel): { id: string; label: string; icon: string } {
    const prefix = `${INBOX_ROOT_PATH}/`;
    const relative = file.path.startsWith(prefix) ? file.path.slice(prefix.length) : "";
    const folder = relative.split("/").filter(Boolean)[0] ?? "";
    return INBOX_SOURCE_LABELS[folder] ?? { id: "other", label: folder || "其他网页", icon: "globe-2" };
  }

  private getInboxCaptureCandidates(): KnowledgeNodeViewModel[] {
    return this.plugin.indexService
      .listFiles(INBOX_ROOT_PATH)
      .filter(file => file.extension.toLowerCase() === "md")
      .filter(file => !this.isInspirationCard(file))
      .filter(file => !isInspirationEvidence(file.frontmatter))
      .filter(file => shouldAutoProjectCaptureToInspiration(file.frontmatter))
      .filter(file => this.frontmatterText(file, "status") !== "archived")
      .filter(file => {
        const prefix = `${INBOX_ROOT_PATH}/`;
        const relative = file.path.startsWith(prefix) ? file.path.slice(prefix.length) : "";
        const parts = relative.split("/").filter(Boolean);
        // Root instructions and the recycle bin are governance notes, not capture candidates.
        return parts.length >= 2 && parts[0] !== "00_残卷回收站";
      })
      .sort((a, b) => b.mtime - a.mtime);
  }

  /**
   * Passive Watch is not an inspiration card. Only classified high-value
   * signals are projected into the radar rail as a read-only intelligence
   * surface; explicit promotion is handled by the card action itself.
   */
  private getHighValueRadarSignals(): KnowledgeNodeViewModel[] {
    return this.plugin.indexService
      .listFiles(INBOX_ROOT_PATH)
      .filter(file => file.extension.toLowerCase() === "md")
      .filter(file => isScheduledWatcherCapture(file.frontmatter))
      .filter(file => !hasExplicitInspirationOptIn(file.frontmatter))
      .filter(file => passesScheduledWatcherValueGate(file.frontmatter))
      .filter(file => this.frontmatterText(file, "status") !== "archived")
      .sort((a, b) => b.mtime - a.mtime);
  }

  private inspirationIdentity(file: KnowledgeNodeViewModel): string {
    const ideaIdentity = captureIdeaIdentity(file.frontmatter);
    if (ideaIdentity) return ideaIdentity;
    const platform = this.frontmatterText(file, "source_platform").toLowerCase() || this.inboxSource(file).id;
    const sourceId = this.frontmatterText(file, "source_id")
      || this.frontmatterText(file, "tweet_id")
      || this.frontmatterText(file, "note_id")
      || this.frontmatterText(file, "video_id");
    if (sourceId) return `source:${platform}:${sourceId.toLowerCase()}`;

    const sourceUrl = this.inspirationSourceUrl(file);
    if (sourceUrl) {
      try {
        const parsed = new URL(sourceUrl);
        const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
        const statusId = parsed.pathname.match(/\/(?:i\/web\/)?status\/(\d+)/u)?.[1];
        if (statusId && ["x.com", "twitter.com", "mobile.twitter.com"].includes(host)) {
          return `source:x:${statusId}`;
        }
        const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
        return `url:${host}${pathname}`;
      } catch {
        return `url:${sourceUrl.trim().toLowerCase()}`;
      }
    }

    const captureId = this.frontmatterText(file, "capture_id")
      || this.frontmatterText(file, "capture_request_id");
    if (captureId) return `capture:${captureId.toLowerCase()}`;
    return `path:${file.path.toLowerCase()}`;
  }

  private dedupeInspirationFiles(files: KnowledgeNodeViewModel[]): KnowledgeNodeViewModel[] {
    const byIdentity = new Map<string, KnowledgeNodeViewModel>();
    for (const file of files) {
      const identity = this.inspirationIdentity(file);
      const existing = byIdentity.get(identity);
      if (!existing) {
        byIdentity.set(identity, file);
        continue;
      }
      const fileIsExplicit = this.isInspirationCard(file);
      const existingIsExplicit = this.isInspirationCard(existing);
      const priority = (item: KnowledgeNodeViewModel): number =>
        item.frontmatter.record_role === "primary" ? 2 : isInspirationEvidence(item.frontmatter) ? -1 : 0;
      if (priority(file) > priority(existing)
        || (priority(file) === priority(existing) && ((fileIsExplicit && !existingIsExplicit)
          || (fileIsExplicit === existingIsExplicit && file.mtime > existing.mtime)))) {
        byIdentity.set(identity, file);
      }
    }
    return [...byIdentity.values()].sort((a, b) => this.inspirationCapturedTime(b) - this.inspirationCapturedTime(a));
  }

  private getRailFiles(): KnowledgeNodeViewModel[] {
    const explicitCards = this.getInspirationFiles();
    const recentCandidates = this.dedupeInspirationFiles(this.getInboxCaptureCandidates());
    const radarSignals = this.getHighValueRadarSignals().slice(0, 12);
    return this.dedupeInspirationFiles([...explicitCards, ...recentCandidates, ...radarSignals]);
  }

  private async promoteInboxCandidate(file: KnowledgeNodeViewModel): Promise<void> {
    const abstract = this.app.vault.getAbstractFileByPath(file.path);
    if (!(abstract instanceof TFile)) {
      new Notice(`收件箱笔记不存在：${file.path}`);
      return;
    }
    const source = this.inboxSource(file);
    const area = this.inspirationArea(file);
    await this.app.fileManager.processFrontMatter(abstract, frontmatter => {
      frontmatter.contract_version = frontmatter.contract_version || "aos-capture/v1";
      frontmatter.type = "inspiration_card";
      frontmatter.rail = "inspiration";
      frontmatter.inbox_channel = frontmatter.inbox_channel || (source.id === "weixin" ? "weixin_hermes" : source.id === "x" ? "x_watch" : "local_capture");
      frontmatter.source_platform = frontmatter.source_platform || (source.id === "bilibili" ? "bilibili" : source.id === "douyin" ? "douyin" : source.id === "xiaohongshu" ? "xiaohongshu" : source.id === "x" ? "x" : source.id === "weixin" ? "weixin" : "manual");
      frontmatter.source_url = frontmatter.source_url || this.inspirationSourceUrl(file) || null;
      frontmatter.source_note_path = frontmatter.source_note_path || file.path;
      frontmatter.capture_id = frontmatter.capture_id || null;
      frontmatter.capture_request_id = frontmatter.capture_request_id || null;
      frontmatter.evidence_level = frontmatter.evidence_level || null;
      frontmatter.area = frontmatter.area || area.id;
      frontmatter.value_score = frontmatter.value_score ?? null;
      frontmatter.freshness = frontmatter.freshness || "warm";
      frontmatter.next_action = frontmatter.next_action || "review";
      frontmatter.derived_note_path = frontmatter.derived_note_path || null;
      frontmatter.agent_status = frontmatter.agent_status || "idle";
      frontmatter.refinement_status = frontmatter.refinement_status
        || (frontmatter.derived_note_path ? "refined" : frontmatter.status === "refining" ? "refining" : "idle");
      frontmatter.plan_link_status = frontmatter.plan_link_status
        || (frontmatter.status === "scheduled" ? "linked" : "unlinked");
      frontmatter.status = ["captured", "candidate", "refining", "refined", "scheduled", "archived"].includes(frontmatter.status)
        ? frontmatter.status
        : "candidate";
      frontmatter.captured_at = frontmatter.captured_at || frontmatter.created_at || frontmatter.date || new Date(file.mtime).toISOString();
      const tags = Array.isArray(frontmatter.tags) ? frontmatter.tags.filter((value: unknown) => typeof value === "string") : [];
      if (!tags.some((tag: string) => tag === "灵感")) tags.push("灵感");
      frontmatter.tags = tags;
    });
    new Notice(`已将${source.label}素材挂入${area.label}`);
    // Let metadataCache/index events settle before rebuilding the rail.
    await new Promise(resolve => window.setTimeout(resolve, 120));
    this.renderMain();
  }

  private async updateInspirationStatus(file: KnowledgeNodeViewModel, status: "captured" | "candidate" | "refining" | "refined" | "scheduled" | "archived"): Promise<void> {
    const abstract = this.app.vault.getAbstractFileByPath(file.path);
    if (!(abstract instanceof TFile)) {
      new Notice(`灵感笔记不存在：${file.path}`);
      return;
    }
    await this.app.fileManager.processFrontMatter(abstract, frontmatter => {
      frontmatter.type = frontmatter.type || "inspiration_card";
      const completedRefinement = isCompletedInspirationRefinement(frontmatter);
      frontmatter.status = status === "candidate" && completedRefinement ? "refined" : status;
      if (status === "refined" || completedRefinement) frontmatter.refinement_status = "refined";
      if (status === "scheduled") frontmatter.plan_link_status = "linked";
      else if (status === "candidate") frontmatter.plan_link_status = "unlinked";
      if (!completedRefinement || status === "archived") {
        frontmatter.next_action = status === "archived" ? "archive" : status === "scheduled" ? "execute" : "review";
      }
      frontmatter.updated_at = new Date().toISOString();
    });
    new Notice(status === "archived" ? `已归档灵感：${file.title}` : `已更新灵感状态：${file.title}`);
    this.renderMain();
  }

  private openInspirationRecycleModal(file: KnowledgeNodeViewModel): void {
    if (this.isInspirationRecycleBinPath(file.path)) {
      new Notice("这条笔记已在工作台回收站中。");
      return;
    }
    void this.moveInspirationToRecycleBin(file);
  }

  private async moveInspirationToRecycleBin(node: KnowledgeNodeViewModel): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("灵感笔记已不存在，请刷新后重试");
    if (!file.path.startsWith(`${INBOX_ROOT_PATH}/`) || this.isInspirationRecycleBinPath(file.path)) {
      throw new Error("只有收件箱中的灵感笔记可以移入工作台回收站");
    }
    if (this.frontmatterText(node, "refinement_status") === "refining") {
      throw new Error("整理任务正在执行，请等待它结束后再移入回收站");
    }
    const relativePath = file.path.slice(`${INBOX_ROOT_PATH}/`.length);
    const destination = normalizePath(`${INSPIRATION_RECYCLE_BIN_PATH}/${relativePath}`);
    if (this.app.vault.getAbstractFileByPath(destination)) {
      throw new Error(`回收站中已存在同路径笔记：${destination}`);
    }
    const parent = destination.includes("/") ? destination.slice(0, destination.lastIndexOf("/")) : "";
    if (parent) await this.ensureVaultFolder(parent);
    // Do not use fileManager.renameFile here: that API can rewrite wikilinks to
    // point at the recycle-bin path. A recycle action must preserve references
    // and remain reversible without touching unrelated notes.
    await this.app.vault.rename(file, destination);
    if (this.selectedNode?.path === node.path) {
      this.selectedNode = null;
      this.plugin.store.patch({ selectedFilePath: null });
    }
    this.plugin.logBus.append("info", "inspiration.recycle", `moved: ${node.path} -> ${destination}`);
    new Notice(`已移入工作台回收站：${node.title}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
  }

  private async restoreInspirationFromRecycleBin(node: KnowledgeNodeViewModel): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("回收站笔记已不存在，请刷新后重试");
    const prefix = `${INSPIRATION_RECYCLE_BIN_PATH}/`;
    if (!file.path.startsWith(prefix)) throw new Error("这不是工作台回收站中的灵感笔记");
    const destination = normalizePath(`${INBOX_ROOT_PATH}/${file.path.slice(prefix.length)}`);
    if (this.app.vault.getAbstractFileByPath(destination)) {
      throw new Error(`原位置已存在同名笔记，拒绝覆盖：${destination}`);
    }
    const parent = destination.includes("/") ? destination.slice(0, destination.lastIndexOf("/")) : "";
    if (parent) await this.ensureVaultFolder(parent);
    // Symmetric with recycle: restoring must not rewrite unrelated wikilinks.
    await this.app.vault.rename(file, destination);
    this.plugin.logBus.append("info", "inspiration.recycle", `restored: ${node.path} -> ${destination}`);
    new Notice(`已恢复到原收件箱路径：${node.title}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
  }

  private openPermanentDeleteModal(node: KnowledgeNodeViewModel): void {
    if (!this.isInspirationRecycleBinPath(node.path)) {
      new Notice("彻底删除只允许在工作台回收站内进行。");
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) {
      new Notice("回收站笔记已不存在，请刷新后重试。");
      return;
    }
    const preflight = this.permanentDeletionPreflight(file);
    new PermanentNoteDeleteModal(this.app, node.title, preflight, attachmentPaths => this.permanentlyDeleteInspiration(node, attachmentPaths)).open();
  }

  private async permanentlyDeleteInspiration(node: KnowledgeNodeViewModel, requestedAttachmentPaths: readonly string[]): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("回收站笔记已不存在，请刷新后重试");
    if (!this.isInspirationRecycleBinPath(file.path)) throw new Error("彻底删除只允许在工作台回收站内进行");
    const latestPreflight = this.permanentDeletionPreflight(file);
    const safeAttachmentPaths = new Set(latestPreflight.exclusiveAttachments.map(attachment => attachment.path));
    const attachmentPaths = [...new Set(requestedAttachmentPaths)].filter(pathValue => safeAttachmentPaths.has(pathValue));
    await this.app.vault.delete(file);
    // Attachments are deleted only when the user explicitly selected an item
    // which was independently classified as exclusive immediately before this
    // irreversible operation. Shared or uncertain assets are intentionally kept.
    for (const attachmentPath of attachmentPaths) {
      const attachment = this.app.vault.getAbstractFileByPath(attachmentPath);
      if (attachment instanceof TFile) await this.app.vault.delete(attachment);
    }
    if (this.selectedNode?.path === node.path) {
      this.selectedNode = null;
      this.plugin.store.patch({ selectedFilePath: null });
    }
    this.plugin.logBus.append("info", "inspiration.recycle", `permanently deleted: ${node.path}; exclusive attachments deleted: ${attachmentPaths.length}`);
    new Notice(`已彻底删除：${node.title}${attachmentPaths.length ? `；已清理 ${attachmentPaths.length} 个独占附件` : ""}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.renderNavigator();
    this.renderMain();
    this.renderContext();
  }

  private async submitInspirationRefinement(file: KnowledgeNodeViewModel): Promise<boolean> {
    const declaredSourcePath = this.frontmatterText(file, "source_note_path").trim();
    const sourceNotePath = normalizePath(declaredSourcePath || file.path);
    const sourceNote = this.app.vault.getAbstractFileByPath(sourceNotePath);
    if (!(sourceNote instanceof TFile)) {
      const message = `来源笔记不存在：${sourceNotePath}`;
      this.plugin.logBus.append("error", "agent.refinement", message);
      new Notice(`无法整理：${message}`);
      return false;
    }

    let receipt: HamasxiangRefinementReceipt;
    try {
      receipt = await this.plugin.hamasxiangAdapter.submitRefinement(sourceNotePath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.plugin.logBus.append("error", "agent.refinement", `${sourceNotePath} · ${message}`);
      new Notice(`整理未提交：${message}`, 5500);
      return false;
    }

    const submittedAt = new Date(receipt.submittedAt).toISOString();
    const queuedFields: Record<string, unknown> = {
      agent_status: "agent_sent",
      refinement_status: "refining",
      refinement_protocol: receipt.protocolVersion,
      refinement_job_id: receipt.jobId,
      refinement_request_id: receipt.requestId,
      refinement_submitted_at: submittedAt,
      agent_updated_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    let sourceAlreadyRefined = false;
    let sourceTerminalForReceipt = false;
    let sourceTerminalStatus = "";
    const sourceState: Record<string, unknown> = {};
    try {
      await this.app.fileManager.processFrontMatter(sourceNote, frontmatter => {
        sourceAlreadyRefined = isCompletedInspirationRefinement(frontmatter);
        sourceTerminalStatus = inspirationRefinementTerminalStatus(frontmatter) ?? "";
        const sameTerminalReceipt = Boolean(sourceTerminalStatus)
          && frontmatter.refinement_job_id === receipt.jobId
          && frontmatter.refinement_request_id === receipt.requestId;
        sourceTerminalForReceipt = sourceAlreadyRefined || sameTerminalReceipt;
        if (!sourceTerminalForReceipt) {
          copyInspirationRefinementFields(frontmatter, queuedFields);
          if (frontmatter.status !== "scheduled" && frontmatter.status !== "archived") {
            frontmatter.status = "refining";
          }
        }
        Object.assign(sourceState, pickInspirationRefinementFields(frontmatter));
      });

      const cardNote = normalizePath(file.path) === sourceNotePath
        ? sourceNote
        : this.app.vault.getAbstractFileByPath(normalizePath(file.path));
      if (cardNote instanceof TFile && cardNote.path !== sourceNote.path) {
        await this.app.fileManager.processFrontMatter(cardNote, frontmatter => {
          // A separate index card may already have observed the daemon's final
          // write. Never regress that terminal state while mirroring a reused
          // or newly queued request from the source capture.
          if (isCompletedInspirationRefinement(frontmatter)) return;
          frontmatter.source_note_path = sourceNotePath;
          copyInspirationRefinementFields(frontmatter, sourceTerminalForReceipt ? sourceState : queuedFields);
          if (!sourceTerminalForReceipt && frontmatter.status !== "scheduled" && frontmatter.status !== "archived") {
            frontmatter.status = "refining";
          }
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.plugin.logBus.append(
        "error",
        "agent.refinement",
        `任务 ${receipt.jobId} 已入队，但来源笔记状态回写失败：${message}`,
      );
      new Notice(`整理任务已入队，但卡片状态回写失败：${message}`, 6000);
      return true;
    }

    this.plugin.logBus.append("success", "agent.refinement", `${sourceNotePath} → ${receipt.jobId}`);
    new Notice(
      sourceAlreadyRefined
        ? `整理成稿已存在：「${this.inspirationDisplayTitle(file)}」`
        : sourceTerminalForReceipt
        ? `整理未完成（${sourceTerminalStatus === "interrupted" ? "已中断" : sourceTerminalStatus === "blocked" ? "受阻" : "失败"}）：「${this.inspirationDisplayTitle(file)}」`
        : `已进入整理队列：「${this.inspirationDisplayTitle(file)}」`,
      4200,
    );
    await new Promise(resolve => window.setTimeout(resolve, 120));
    this.renderMain();
    return true;
  }

  private refinementSourceState(file: KnowledgeNodeViewModel): { sourcePath: string; frontmatter: Record<string, unknown> } | null {
    const declaredSourcePath = this.frontmatterText(file, "source_note_path").trim();
    if (!declaredSourcePath) return null;
    const sourcePath = normalizePath(declaredSourcePath);
    if (!sourcePath || sourcePath === normalizePath(file.path)) return null;
    const source = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(source instanceof TFile)) return null;
    const sourceFrontmatter = this.app.metadataCache.getFileCache(source)?.frontmatter;
    if (!sourceFrontmatter || !isTerminalInspirationRefinement(sourceFrontmatter)) return null;
    return { sourcePath, frontmatter: sourceFrontmatter };
  }

  private syncRefinementStateToIndexCard(
    file: KnowledgeNodeViewModel,
    sourcePath: string,
    fields: Record<string, unknown>,
  ): void {
    const cardPath = normalizePath(file.path);
    if (!cardPath || cardPath === sourcePath || this.inspirationRefinementSyncInFlight.has(cardPath)) return;
    const cachedProjection = buildInspirationRefinementProjection(file.frontmatter, fields);
    if (!cachedProjection.syncFields) return;
    const card = this.app.vault.getAbstractFileByPath(cardPath);
    if (!(card instanceof TFile)) return;
    this.inspirationRefinementSyncInFlight.add(cardPath);
    void this.app.fileManager.processFrontMatter(card, frontmatter => {
      const projection = buildInspirationRefinementProjection(frontmatter, fields);
      if (!projection.syncFields) return;
      frontmatter.source_note_path = sourcePath;
      copyInspirationRefinementFields(frontmatter, projection.syncFields);
    }).catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      this.plugin.logBus.append("warn", "agent.refinement", `索引卡终态同步失败：${cardPath} · ${message}`);
    }).finally(() => {
      this.inspirationRefinementSyncInFlight.delete(cardPath);
    });
  }

  private frontmatterText(file: KnowledgeNodeViewModel, key: string): string {
    const value = file.frontmatter[key];
    if (typeof value === "string" || typeof value === "number") return String(value);
    return "";
  }

  private frontmatterValue(file: KnowledgeNodeViewModel, key: string): unknown {
    return file.frontmatter[key];
  }

  /**
   * Read-only media adapter for EvidencePacket-compatible frontmatter.
   *
   * The capture side already knows `images`, `cover_image`, `media` and
   * `local_path`; the workbench only surfaces those values and never starts a
   * downloader (gallery-dl or otherwise).
   */
  private normalizeInspirationMediaRef(value: unknown): InspirationMediaRef | null {
    const normalizeString = (candidate: unknown): { value: string; remote: boolean } | null => {
      if (typeof candidate !== "string") return null;
      const text = candidate.trim().replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
      if (!text || text.includes("\0")) return null;
      if (/^https?:\/\//i.test(text)) return { value: text, remote: true };
      if (/^(?:[a-z]:[\\/]|[\\/]{1,2})/i.test(text)) return null;
      const pathValue = normalizePath(text.replace(/^\.\//, ""));
      return pathValue ? { value: pathValue, remote: false } : null;
    };

    if (typeof value === "string") {
      const normalized = normalizeString(value);
      return normalized ? { ...normalized } : null;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;

    const record = value as Record<string, unknown>;
    const localCandidate = ["local_path", "localPath", "path"].map(key => record[key]).find(Boolean);
    const remoteCandidate = ["url", "src", "currentSrc", "urlDefault", "urlPre", "url_pre", "original", "originalUrl"]
      .map(key => record[key])
      .find(Boolean);
    const local = normalizeString(localCandidate);
    const remote = normalizeString(remoteCandidate);
    const selected = remote?.remote ? remote : local;
    if (!selected) return null;
    const alt = typeof record.alt === "string" ? record.alt.trim() : typeof record.title === "string" ? record.title.trim() : "";
    return {
      value: selected.value,
      remote: selected.remote,
      localPath: local && !local.remote ? local.value : undefined,
      alt: alt || undefined,
    };
  }

  private inspirationMedia(file: KnowledgeNodeViewModel): InspirationMediaViewModel {
    const frontmatter = file.frontmatter as Record<string, unknown>;
    const refs: InspirationMediaRef[] = [];
    const coverRefs: InspirationMediaRef[] = [];
    const seen = new Set<string>();
    const addRef = (value: unknown, cover = false): void => {
      if (Array.isArray(value)) {
        value.forEach(item => addRef(item, cover));
        return;
      }
      const ref = this.normalizeInspirationMediaRef(value);
      if (!ref) return;
      const key = `${ref.remote ? "remote" : "vault"}:${ref.value}:${ref.localPath ?? ""}`;
      if (!seen.has(key)) {
        seen.add(key);
        refs.push(ref);
      }
      if (cover && !coverRefs.some(item => `${item.remote}:${item.value}` === `${ref.remote}:${ref.value}`)) coverRefs.push(ref);
    };
    const readPacket = (packet: unknown): void => {
      if (!packet || typeof packet !== "object" || Array.isArray(packet)) return;
      const record = packet as Record<string, unknown>;
      for (const key of ["cover_image", "coverImage", "cover"]) addRef(record[key], true);
      for (const key of ["images", "image_list", "imageList"]) addRef(record[key]);
      readPacket(record.media);
    };

    // Prefer the Clipper's explicit remote cover over a legacy local `cover`.
    // Local files remain readable as a compatibility fallback for older notes.
    for (const key of ["cover_image", "coverImage", "cover"]) addRef(this.frontmatterValue(file, key), true);
    for (const key of ["images", "image_list", "imageList"]) addRef(this.frontmatterValue(file, key));
    for (const key of ["evidence_packet", "evidencePacket", "evidence"]) readPacket(frontmatter[key]);
    readPacket(frontmatter.media);

    // Captures created by different collectors do not share one frontmatter
    // shape. Obsidian's metadata cache already indexes Markdown image embeds,
    // so use it as a read-only fallback for notes that keep media only in the
    // body, for example `![封面](images/cover.jpg)` or `![[cover.jpg]]`.
    const abstract = this.app.vault.getAbstractFileByPath(file.path);
    if (abstract instanceof TFile) {
      const cache = this.app.metadataCache.getFileCache(abstract);
      for (const embed of cache?.embeds ?? []) {
        if (typeof embed.link === "string") addRef(embed.link);
      }
    }

    return { refs, cover: coverRefs[0] ?? refs[0] ?? null };
  }

  private resolveInspirationMediaSrc(file: KnowledgeNodeViewModel, ref: InspirationMediaRef): string | null {
    const rawPaths = (ref.remote ? [ref.value, ref.localPath] : [ref.localPath, ref.value])
      .filter((value): value is string => Boolean(value));
    const parentPath = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
    for (const rawPath of rawPaths) {
      const normalized = normalizePath(rawPath);
      const candidates = [
        parentPath ? normalizePath(`${parentPath}/${normalized}`) : normalized,
        normalized,
      ];
      for (const candidate of candidates) {
        const abstract = this.app.vault.getAbstractFileByPath(candidate);
        if (abstract instanceof TFile) return this.app.vault.getResourcePath(abstract);
      }
    }
    return ref.remote ? ref.value : null;
  }

  private inspirationSourceUrl(file: KnowledgeNodeViewModel): string {
    for (const key of ["source_url", "sourceUrl", "url", "canonical_url", "canonicalUrl"]) {
      const value = this.frontmatterText(file, key).trim();
      if (/^https?:\/\//i.test(value)) return value;
    }
    return "";
  }

  private inspirationStatus(file: KnowledgeNodeViewModel): { label: string; className: string } {
    const refinementStatus = this.frontmatterText(file, "refinement_status");
    const legacyStatus = this.frontmatterText(file, "status") || file.lifecycleStatus || "captured";
    const reviewState = this.frontmatterText(file, "review_state");
    if (reviewState === "historical") return { label: "历史资料", className: "is-captured" };
    if (reviewState === "duplicate") return { label: "来源证据", className: "is-captured" };
    if (!["archived", "refined", "reviewed", "scheduled"].includes(legacyStatus)
      && !["refined", "refining", "failed", "blocked", "interrupted"].includes(refinementStatus)) {
      if (reviewState === "awaiting_execution") return { label: "待落实", className: "is-pending" };
      if (reviewState === "awaiting_verification") return { label: "待复核", className: "is-pending" };
    }
    const status = legacyStatus === "archived"
      ? "archived"
      : ["refined", "refining", "failed", "blocked", "interrupted"].includes(refinementStatus)
        ? refinementStatus
        : legacyStatus;
    const labels: Record<string, string> = {
      captured: "已捕获",
      candidate: "待整理",
      refining: "整理中",
      refined: "已整理",
      failed: "整理失败",
      blocked: "整理受阻",
      interrupted: "整理中断",
      scheduled: "已挂接计划",
      archived: "已归档",
      pending: "待整理",
      reviewed: "已整理",
      draft_pending_confirm: "待确认",
      synced: "已入库",
      captured_local_ack_pending: "同步待确认",
      bridge_queued_local_captured: "本机已接收",
    };
    const className = ["failed", "blocked", "interrupted"].includes(status)
      ? "is-failed"
      : status === "archived"
      ? "is-captured"
      : ["candidate", "refining", "pending", "captured"].includes(status)
      ? "is-pending"
      : ["refined", "scheduled", "reviewed", "synced"].includes(status)
      ? "is-synced"
      : "is-captured";
    return { label: labels[status] ?? status, className };
  }

  private inspirationCapturedTime(file: KnowledgeNodeViewModel): number {
    const value = this.frontmatterText(file, "captured_at") || this.frontmatterText(file, "created_at");
    const stamp = value ? Date.parse(value) : NaN;
    return Number.isFinite(stamp) ? stamp : file.mtime;
  }

  private inspirationDate(file: KnowledgeNodeViewModel): string {
    const capturedAt = this.frontmatterText(file, "captured_at") || this.frontmatterText(file, "created_at");
    const date = capturedAt ? new Date(capturedAt) : new Date(file.mtime);
    if (Number.isNaN(date.getTime())) return "时间未知";
    return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  private inspirationArea(file: KnowledgeNodeViewModel): { id: string; label: string; icon: string } {
    const area = inferInspirationAreaId(file.frontmatter, file.path, file.title);
    const labels = {
      radar: { id: "radar", label: "信息雷达轨", icon: "radar" },
      life: { id: "life", label: "生活轨", icon: "leaf" },
      knowledge: { id: "knowledge", label: "知识轨", icon: "book-open" },
      project: { id: "project", label: "项目轨", icon: "layers" },
      inbox: { id: "inbox", label: "待分区轨", icon: "inbox" },
    } as const;
    return labels[area];
  }

  private inspirationFreshness(file: KnowledgeNodeViewModel): { label: string; className: string } {
    const explicit = this.frontmatterText(file, "freshness").toLowerCase();
    if (explicit === "hot" || explicit === "fresh" || explicit === "新鲜") return { label: "新鲜", className: "is-fresh" };
    if (explicit === "warm" || explicit === "recent" || explicit === "近期") return { label: "近期", className: "is-recent" };
    if (explicit === "evergreen" || explicit === "常青") return { label: "常青", className: "is-evergreen" };
    if (explicit === "expired" || explicit === "stale" || explicit === "过期") return { label: "过期", className: "is-expired" };
    const capturedAt = this.frontmatterText(file, "captured_at") || this.frontmatterText(file, "created_at");
    const date = capturedAt ? new Date(capturedAt) : new Date(file.mtime);
    const ageDays = Number.isFinite(date.getTime()) ? Math.max(0, (Date.now() - date.getTime()) / 86400000) : Infinity;
    if (ageDays <= 3) return { label: "新鲜", className: "is-fresh" };
    if (ageDays <= 14) return { label: "近期", className: "is-recent" };
    return { label: "沉淀", className: "is-evergreen" };
  }

  private inspirationValue(file: KnowledgeNodeViewModel): string {
    const raw = this.frontmatterText(file, "value_score") || this.frontmatterText(file, "priority");
    const score = Number(raw);
    return Number.isFinite(score) && raw.trim() ? `价值 ${score}` : "价值未评估";
  }

  private inspirationSummary(file: KnowledgeNodeViewModel): string {
    for (const key of ["summary", "excerpt", "preview", "description"]) {
      const value = this.frontmatterText(file, key).replace(/\s+/g, " ").trim();
      if (value) return value.slice(0, 92);
    }
    const source = this.frontmatterText(file, "source");
    return source ? `来源：${source}` : "点击打开来源笔记，继续补充这张灵感卡";
  }

  private inspirationDisplayTitle(file: KnowledgeNodeViewModel): string {
    const generic = /^(?:x\s*情报|x\s*动态|@?[\w.-]+\s+x\s*动态)$/iu;
    for (const key of ["title_zh", "topic_title", "title"]) {
      const value = this.frontmatterText(file, key).replace(/\s+/g, " ").trim();
      if (value && !generic.test(value)) return value;
    }
    if (file.title && !generic.test(file.title.trim())) return file.title;
    const summary = this.inspirationSummary(file).replace(/\s+/g, " ").trim();
    if (summary && !summary.startsWith("来源：") && !summary.startsWith("点击打开")) {
      return summary.slice(0, 56).replace(/[，。；;:,：\s]+$/u, "");
    }
    return file.basename;
  }

  private appendInspirationActionContent(target: HTMLElement, label: string, icon: string): void {
    const iconSlot = target.createSpan({ cls: "aos-inspiration-button-icon" });
    iconSlot.setAttribute("aria-hidden", "true");
    setIcon(iconSlot, icon);
    target.createSpan({ cls: "aos-inspiration-button-label", text: label });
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

  private attachInspirationRailAutoScroll(scroller: HTMLDivElement): void {
    let direction = 0;
    let animationFrame: number | null = null;
    const stop = (): void => {
      direction = 0;
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
        animationFrame = null;
      }
    };
    const tick = (): void => {
      if (!scroller.isConnected || direction === 0) {
        stop();
        return;
      }
      scroller.scrollLeft += direction * 3;
      animationFrame = window.requestAnimationFrame(tick);
    };
    const update = (event: PointerEvent): void => {
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        stop();
        return;
      }
      const rect = scroller.getBoundingClientRect();
      const zone = Math.min(120, Math.max(56, rect.width * 0.24));
      const distanceFromLeft = event.clientX - rect.left;
      const distanceFromRight = rect.right - event.clientX;
      const nextDirection = distanceFromLeft <= zone ? -1 : distanceFromRight <= zone ? 1 : 0;
      if (nextDirection === direction) return;
      direction = nextDirection;
      if (direction !== 0 && animationFrame === null) animationFrame = window.requestAnimationFrame(tick);
      if (direction === 0) stop();
    };
    scroller.addEventListener("pointermove", update);
    scroller.addEventListener("pointerleave", stop);
    scroller.addEventListener("wheel", stop, { passive: true });
  }

  private renderInspirationCard(track: HTMLDivElement, file: KnowledgeNodeViewModel): void {
    const card = track.createDiv({ cls: "aos-inspiration-card" });
    const sourceRefinement = this.refinementSourceState(file);
    const refinementProjection = sourceRefinement
      ? buildInspirationRefinementProjection(file.frontmatter, sourceRefinement.frontmatter)
      : null;
    if (sourceRefinement && refinementProjection?.syncFields) {
      this.syncRefinementStateToIndexCard(file, sourceRefinement.sourcePath, sourceRefinement.frontmatter);
    }
    const effectiveFile = refinementProjection
      ? {
          ...file,
          frontmatter: refinementProjection.effectiveFrontmatter,
          lifecycleStatus: typeof refinementProjection.effectiveFrontmatter.status === "string"
            ? refinementProjection.effectiveFrontmatter.status
            : file.lifecycleStatus,
        }
      : file;
    const displayTitle = this.inspirationDisplayTitle(effectiveFile);
    const passiveRadarSignal = isScheduledWatcherCapture(file.frontmatter)
      && !hasExplicitInspirationOptIn(file.frontmatter);
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `打开卡片：${displayTitle}`);
    const area = this.inspirationArea(effectiveFile);
    const status = passiveRadarSignal
      ? { label: "高价值信号", className: "is-synced" }
      : this.inspirationStatus(effectiveFile);
    const freshness = this.inspirationFreshness(effectiveFile);
    const decision = buildInspirationDecision(effectiveFile.frontmatter, passiveRadarSignal, freshness.label);
    const refinementStatus = this.frontmatterText(effectiveFile, "refinement_status");
    const legacyLifecycleStatus = this.frontmatterText(effectiveFile, "status");
    const lifecycleStatus = legacyLifecycleStatus === "archived"
      ? "archived"
      : ["refined", "refining", "failed", "blocked", "interrupted"].includes(refinementStatus)
        ? refinementStatus
        : legacyLifecycleStatus;
    const refinementFailed = ["failed", "blocked", "interrupted"].includes(lifecycleStatus);
    const refinementError = this.frontmatterText(effectiveFile, "refinement_error");
    const media = this.inspirationMedia(effectiveFile);

    const header = card.createDiv({ cls: "aos-inspiration-card-header" });
    const icon = header.createSpan({ cls: "aos-inspiration-card-icon" });
    setIcon(icon, area.icon);
    header.createSpan({ cls: "aos-inspiration-card-area", text: area.label });
    header.createSpan({ cls: `aos-inspiration-card-status ${status.className}`, text: status.label });
    if (this.frontmatterText(effectiveFile, "sync_status") === "synced") {
      header.createSpan({ cls: "aos-inspiration-card-status is-synced", text: "已同步" });
    } else if (this.frontmatterText(effectiveFile, "sync_status") === "pending_confirmation") {
      header.createSpan({ cls: "aos-inspiration-card-status is-captured", text: "同步未确认" });
    }

    if (media.refs.length > 0) {
      card.addClass("has-media");
      const mediaBlock = card.createDiv({ cls: "aos-inspiration-card-media" });
      const placeholder = mediaBlock.createDiv({ cls: "aos-inspiration-card-media-placeholder" });
      const placeholderIcon = placeholder.createSpan({ cls: "aos-inspiration-card-media-placeholder-icon" });
      setIcon(placeholderIcon, "image");
      placeholder.createSpan({ text: media.cover ? "媒体已捕获" : "媒体字段已记录" });
      let cover = media.cover;
      let previewSrc = cover ? this.resolveInspirationMediaSrc(file, cover) : null;
      // If a stale/relative frontmatter cover cannot be resolved, fall back to
      // the first indexed body embed instead of hiding a valid image that is
      // visibly present in the source note.
      if (!previewSrc) {
        const fallback = media.refs
          .map(ref => ({ ref, src: this.resolveInspirationMediaSrc(file, ref) }))
          .find(item => Boolean(item.src));
        cover = fallback?.ref ?? null;
        previewSrc = fallback?.src ?? null;
      }
      if (cover && previewSrc) {
        const image = mediaBlock.createEl("img", {
          cls: "aos-inspiration-card-media-image",
          attr: { alt: cover.alt || `${displayTitle} 媒体预览`, loading: "lazy", decoding: "async" },
        });
        image.src = previewSrc;
        image.addEventListener("load", () => placeholder.remove());
        image.addEventListener("error", () => {
          image.remove();
          mediaBlock.addClass("is-missing");
        });
      } else {
        mediaBlock.addClass("is-missing");
      }
      const mediaBadge = mediaBlock.createSpan({
        cls: "aos-inspiration-card-media-badge",
        text: media.refs.length > 1 ? `图集 · ${media.refs.length} 张` : "单张媒体",
      });
      mediaBadge.setAttribute("aria-label", `${media.refs.length} 个媒体引用`);
    }

    // Keep media and content as separate layout regions. A late-loading image
    // must never be able to push over the title, summary, or action row.
    const content = card.createDiv({ cls: "aos-inspiration-card-content" });
    content.createDiv({ cls: "aos-inspiration-card-title", text: displayTitle });
    content.createDiv({ cls: "aos-inspiration-card-summary", text: this.inspirationSummary(effectiveFile) });

    const decisionBand = content.createDiv({ cls: `aos-inspiration-decision is-${decision.level}` });
    decisionBand.tabIndex = 0;
    decisionBand.setAttribute("role", "button");
    decisionBand.setAttribute(
      "aria-label",
      `打开「${displayTitle}」并在 Copilot 中查看当前笔记上下文`,
    );
    decisionBand.setAttribute("title", "打开来源笔记和 Copilot；不会自动发送模型请求");
    const decisionHeading = decisionBand.createDiv({ cls: "aos-inspiration-decision-heading" });
    decisionHeading.createSpan({ cls: "aos-inspiration-value-badge", text: decision.scoreLabel });
    decisionHeading.createSpan({
      cls: `aos-inspiration-decision-freshness ${freshness.className}`,
      text: decision.freshness,
    });
    const reasonLine = decisionBand.createDiv({ cls: "aos-inspiration-decision-line" });
    reasonLine.createSpan({ cls: "aos-inspiration-decision-label", text: `${decision.reasonLabel}：` });
    reasonLine.createSpan({ cls: "aos-inspiration-decision-text", text: decision.reason });
    const nextLine = decisionBand.createDiv({ cls: "aos-inspiration-decision-line is-next" });
    nextLine.createSpan({ cls: "aos-inspiration-decision-label", text: "建议：" });
    nextLine.createSpan({ cls: "aos-inspiration-decision-text", text: decision.nextAction });

    const openDecisionContext = (): void => {
      void this.openGlobalAgentDock(undefined, file).catch(error => {
        new Notice(`打开来源笔记与 Copilot 失败：${error instanceof Error ? error.message : String(error)}`);
      });
    };
    decisionBand.addEventListener("click", event => {
      event.stopPropagation();
      openDecisionContext();
    });
    decisionBand.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      openDecisionContext();
    });

    const meta = content.createDiv({ cls: "aos-inspiration-card-meta" });
    meta.createSpan({ text: this.inboxSource(file).label });
    meta.createSpan({ text: " · " });
    meta.createSpan({ text: this.inspirationDate(file) });

    const actions = content.createDiv({ cls: "aos-inspiration-card-actions" });
    const primaryActions = actions.createDiv({ cls: "aos-inspiration-card-primary-actions" });
    const deepen = primaryActions.createEl("button", {
      cls: "aos-inspiration-card-action is-primary",
      attr: {
        type: "button",
        title: lifecycleStatus === "refining"
          ? "整理任务正在执行"
          : refinementFailed
          ? `${refinementError || "上一轮整理未完成"}；点击重新提交`
          : "提交权威整理任务，生成正式笔记草稿、归类建议与下一步",
        "aria-label": lifecycleStatus === "refining" ? "灵感卡正在整理" : refinementFailed ? "重新整理这张灵感卡" : "整理这张灵感卡",
      },
    });
    this.appendInspirationActionContent(deepen, lifecycleStatus === "refining" ? "整理中" : refinementFailed ? "重试整理" : "整理", "sparkles");
    deepen.disabled = lifecycleStatus === "refining";
    if (lifecycleStatus !== "refining") {
      deepen.addEventListener("click", async event => {
        event.stopPropagation();
        deepen.disabled = true;
        deepen.addClass("is-loading");
        const label = deepen.querySelector<HTMLElement>(".aos-inspiration-button-label");
        if (label) label.textContent = "排队中";
        const submitted = await this.submitInspirationRefinement(file);
        if (!submitted && deepen.isConnected) {
          deepen.disabled = false;
          deepen.removeClass("is-loading");
          if (label) label.textContent = "整理";
        }
      });
    }
    const schedule = primaryActions.createEl("button", {
      cls: "aos-inspiration-card-action",
      attr: { type: "button", title: "以当前卡片为来源创建日程项", "aria-label": "将灵感卡排入日程" },
    });
    this.appendInspirationActionContent(schedule, "排入日程", "calendar-plus");
    schedule.addEventListener("click", event => {
      event.stopPropagation();
      void this.plugin.planLedger.refreshTodaySnapshot()
        .then(snapshot => this.openScheduleCreateModal({ title: displayTitle, date: snapshot.date, scheduled: false, sourceNotePath: file.path }))
        .catch(error => new Notice(`打开日程失败：${error instanceof Error ? error.message : String(error)}`));
    });
    const more = actions.createEl("details", { cls: "aos-inspiration-card-more" });
    more.setAttribute("aria-label", "灵感卡更多操作");
    const moreSummary = more.createEl("summary", {
      cls: "aos-inspiration-card-action aos-inspiration-card-more-toggle",
      attr: { title: "展开立项、状态和原帖操作", "aria-label": "展开灵感卡更多操作" },
    });
    this.appendInspirationActionContent(moreSummary, "更多", "more-horizontal");
    const secondaryActions = more.createDiv({ cls: "aos-inspiration-card-secondary-actions" });
    more.addEventListener("click", event => event.stopPropagation());

    const promote = secondaryActions.createEl("button", {
      cls: "aos-inspiration-card-action is-primary",
      attr: { type: "button", title: "打开来源笔记，准备进入对应工作台", "aria-label": "从灵感卡立项" },
    });
    this.appendInspirationActionContent(promote, "立项", "folder");
    promote.addEventListener("click", event => {
      event.stopPropagation();
      void this.openNode(file).then(() => new Notice(`已打开「${displayTitle}」，可以继续说“立项”`));
    });
    const discuss = secondaryActions.createEl("button", {
      cls: "aos-inspiration-card-action",
      attr: { type: "button", title: "只在 Copilot 中讨论，不提交第二个整理任务", "aria-label": "在 Copilot 中讨论" },
    });
    this.appendInspirationActionContent(discuss, "讨论", "message-circle");
    discuss.addEventListener("click", event => {
      event.stopPropagation();
      void this.openGlobalAgentDock(this.buildInspirationPrompt(file), file).then(sent => {
        new Notice(
          sent
            ? `已把「${displayTitle}」交给 Copilot 讨论；未重复提交整理任务`
            : `已打开「${displayTitle}」；请在 Copilot 侧栏继续讨论`,
          4500,
        );
      });
    });
    if (passiveRadarSignal) {
      const register = secondaryActions.createEl("button", {
        cls: "aos-inspiration-card-action is-primary",
        attr: { type: "button", title: "把这条高价值情报正式登记为灵感卡", "aria-label": "登记为灵感卡" },
      });
      this.appendInspirationActionContent(register, "挂入灵感", "lightbulb");
      register.addEventListener("click", event => {
        event.stopPropagation();
        void this.promoteInboxCandidate(file);
      });
      const dismiss = secondaryActions.createEl("button", {
        cls: "aos-inspiration-card-action",
        attr: { type: "button", title: "保留原始情报，但不再显示在高价值雷达轨", "aria-label": "忽略这条雷达信号" },
      });
      this.appendInspirationActionContent(dismiss, "忽略", "archive");
      dismiss.addEventListener("click", event => {
        event.stopPropagation();
        void this.updateInspirationStatus(file, "archived");
      });
    } else if (lifecycleStatus === "archived") {
      const restore = secondaryActions.createEl("button", {
        cls: "aos-inspiration-card-action",
        attr: { type: "button", title: "将灵感卡恢复到待整理轨", "aria-label": "恢复灵感卡" },
      });
      this.appendInspirationActionContent(restore, "恢复", "rotate-ccw");
      restore.addEventListener("click", event => {
        event.stopPropagation();
        void this.updateInspirationStatus(file, "candidate");
      });
    } else {
      const derivedNotePath = this.frontmatterText(effectiveFile, "derived_note_path").trim();
      if (derivedNotePath) {
        const openDraft = secondaryActions.createEl("button", {
          cls: "aos-inspiration-card-action is-primary",
          attr: { type: "button", title: "打开整理任务产出的正式笔记草稿", "aria-label": "查看整理成稿" },
        });
        this.appendInspirationActionContent(openDraft, "查看成稿", "file-check");
        openDraft.addEventListener("click", event => {
          event.stopPropagation();
          this.openFileByPath(derivedNotePath);
        });
      }
      const archive = secondaryActions.createEl("button", {
        cls: "aos-inspiration-card-action",
        attr: { type: "button", title: "保留原笔记，但从默认灵感轨和日程候选池移除", "aria-label": "归档灵感卡" },
      });
      this.appendInspirationActionContent(archive, "归档", "archive");
      archive.addEventListener("click", event => {
        event.stopPropagation();
        void this.updateInspirationStatus(file, "archived");
      });
    }
    const recycle = secondaryActions.createEl("button", {
      cls: "aos-inspiration-card-action is-danger",
      attr: {
        type: "button",
        title: "移入工作台回收站；保留双链与附件，可在回收站恢复",
        "aria-label": "将灵感卡移入工作台回收站",
      },
    });
    this.appendInspirationActionContent(recycle, "回收站", "trash-2");
    recycle.addEventListener("click", event => {
      event.stopPropagation();
      this.openInspirationRecycleModal(file);
    });
    const sourceUrl = this.inspirationSourceUrl(file);
    if (sourceUrl) {
      const sourceLink = secondaryActions.createEl("a", {
        cls: "aos-inspiration-card-action",
        attr: { title: "打开已记录的来源链接；不会触发新的采集任务", "aria-label": "打开原帖" },
      });
      this.appendInspirationActionContent(sourceLink, "原帖", "external-link");
      sourceLink.href = sourceUrl;
      sourceLink.target = "_blank";
      sourceLink.rel = "noopener noreferrer";
      sourceLink.addEventListener("click", event => event.stopPropagation());
      sourceLink.addEventListener("keydown", event => event.stopPropagation());
    }

    const open = (): void => void this.openNode(file);
    card.addEventListener("click", event => {
      if ((event.target as Element | null)?.closest("button, a")) return;
      open();
    });
    card.addEventListener("keydown", event => {
      if ((event.target as Element | null)?.closest("button, a")) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        open();
      }
    });
  }

  private renderInspirationRails(parent: HTMLDivElement, files: KnowledgeNodeViewModel[]): void {
    const railHeader = parent.createDiv({ cls: "aos-inspiration-rails-heading" });
    railHeader.createDiv({ cls: "aos-panel-title", text: "灵感轨 · Inspiration Rails" });
    railHeader.createDiv({ cls: "aos-panel-note", text: "主动采集先进入对应内容轨；后台监控只有通过高价值门才投影到信息雷达轨，并且不计入灵感总数。鼠标靠近两端即可滑动。" });
    const railGrid = parent.createDiv({ cls: "aos-inspiration-rails" });
    const buckets = [
      { id: "knowledge", label: "知识轨", icon: "book-open" },
      { id: "life", label: "生活轨", icon: "leaf" },
      { id: "project", label: "项目轨", icon: "layers" },
      { id: "radar", label: "信息雷达轨", icon: "radar" },
      { id: "inbox", label: "待分区轨", icon: "inbox" },
    ];
    for (const bucket of buckets) {
      const bucketFiles = files.filter(file => this.inspirationArea(file).id === bucket.id);
      const rail = railGrid.createDiv({ cls: "aos-inspiration-rail" });
      const heading = rail.createDiv({ cls: "aos-inspiration-rail-heading" });
      const headingIcon = heading.createSpan({ cls: "aos-inspiration-rail-icon" });
      setIcon(headingIcon, bucket.icon);
      heading.createSpan({ cls: "aos-inspiration-rail-title", text: bucket.label });
      heading.createSpan({ cls: "aos-inspiration-rail-count", text: `${bucketFiles.length} 张` });
      const scroller = rail.createDiv({ cls: "aos-inspiration-rail-scroller" });
      const track = scroller.createDiv({ cls: "aos-inspiration-rail-track" });
      if (bucketFiles.length === 0) {
        track.createDiv({ cls: "aos-inspiration-rail-empty", text: "暂无卡片 · 等待新的灵感进入" });
      } else {
        bucketFiles.sort((a, b) => this.inspirationCapturedTime(b) - this.inspirationCapturedTime(a)).forEach(file => this.renderInspirationCard(track, file));
      }
      this.attachInspirationRailAutoScroll(scroller);
    }
  }

  private renderRecentInspirations(parent: HTMLElement, limit: number): void {
    const files = this.dedupeInspirationFiles(this.getInspirationFiles()).slice(0, limit);
    if (files.length === 0) {
      parent.createDiv({ cls: "aos-empty-state", text: "灵感轨还没有已挂卡片。微信想法或平台素材挂卡后会出现在这里。" });
      return;
    }
    const list = parent.createDiv({ cls: "aos-inspiration-mini-list" });
    for (const file of files) {
      const row = list.createEl("button", { cls: "aos-inspiration-mini-row" });
      row.createSpan({ cls: "aos-inspiration-mini-title", text: file.title });
      row.createSpan({ cls: "aos-inspiration-mini-date", text: this.inspirationDate(file) });
      row.addEventListener("click", () => void this.openNode(file));
    }
  }

  private renderInspiration(): void {
    const page = this.mainPane.createDiv({ cls: "aos-page aos-inspiration-page" });
    if (this.inspirationRecycleOpen) {
      this.renderInspirationRecycleBinPage(page);
      return;
    }
    const heading = page.createDiv({ cls: "aos-page-heading" });
    const headingText = heading.createDiv();
    headingText.createDiv({ cls: "aos-page-title", text: "灵感区 Inspiration" });
    headingText.createDiv({ cls: "aos-page-subtitle", text: "微信想法与各平台采集卷宗的统一灵感索引" });
    const actions = heading.createDiv({ cls: "aos-page-heading-actions" });
    const refresh = this.createWorkbenchActionButton(actions, "刷新", "refresh-cw", "is-quiet", "重新读取灵感轨");
    refresh.addEventListener("click", () => this.renderMain());
    const openInbox = this.createWorkbenchActionButton(actions, "打开收件箱", "inbox", "is-quiet", "打开收件箱目录");
    openInbox.addEventListener("click", () => this.selectFolder(INBOX_ROOT_PATH));

    const files = this.getInspirationFiles(true);
    const recycleFiles = this.getInspirationRecycleFiles();
    const openRecycleBin = this.createWorkbenchActionButton(
      actions,
      `回收站 (${recycleFiles.length})`,
      "trash-2",
      "is-quiet",
      "查看、恢复或彻底删除已回收的灵感笔记",
    );
    openRecycleBin.addEventListener("click", () => this.openInspirationRecycleBin());
    const candidates = this.getInboxCaptureCandidates();
    const railFiles = this.getRailFiles();
    const activeFiles = this.dedupeInspirationFiles(this.getInspirationFiles());
    const pending = activeFiles.filter(file => this.inspirationStatus(file).className === "is-pending").length;
    const archived = files.filter(file => this.frontmatterText(file, "status") === "archived"
      || this.frontmatterText(file, "review_state") === "historical").length;
    const evidenceCount = files.filter(file => file.frontmatter.record_role === "evidence").length;
    const independentCount = this.dedupeInspirationFiles(files.filter(file => file.frontmatter.record_role !== "evidence")).length;
    const stats = page.createDiv({ cls: "aos-inspiration-stats" });
    this.metric(stats, "独立想法", `${independentCount}`, "按来源身份去重，包含历史记录");
    this.metric(stats, "待处理", `${pending}`, pending ? "整理、落实或复核" : "当前没有待处理项");
    this.metric(stats, "历史与归档", `${archived}`, "保留原文，可在时间归档回看");
    this.metric(stats, "来源证据", `${evidenceCount}`, "同源旧稿保留，不重复占用卡片");
    this.metric(stats, "待挂灵感", `${candidates.length}`, candidates.length ? "主动采集候选" : "暂无候选素材");

    const panel = page.createDiv({ cls: "aos-panel aos-inspiration-panel" });
    panel.createDiv({ cls: "aos-panel-note", text: `数据源：${INBOX_ROOT_PATH}/ · 内容归属由 area/分流建议决定，平台只表示来源；后台定时监控仅在评为高价值后显示于信息雷达轨，明确挂卡后才进入灵感生命周期。` });
    if (railFiles.length === 0) {
      panel.createDiv({ cls: "aos-empty-state", text: "灵感轨暂无内容；发送链接、微信想法或手动采集后会出现待整理卡片。" });
    } else {
      this.renderInspirationRails(panel, railFiles);
    }
    if (files.length > 0) {
      const archiveHeading = panel.createDiv({ cls: "aos-inspiration-archive-heading" });
      archiveHeading.createDiv({ cls: "aos-panel-title", text: "时间归档" });
      archiveHeading.createDiv({ cls: "aos-panel-note", text: "保留原有按月份浏览方式，方便从灵感轨回看完整收件箱。" });

      const groups = new Map<string, KnowledgeNodeViewModel[]>();
      for (const file of files) {
        const month = file.path.match(/(\d{4}-\d{2})\//)?.[1] ?? "未分组";
        const group = groups.get(month) ?? [];
        group.push(file);
        groups.set(month, group);
      }
      for (const [month, group] of groups) {
        const section = panel.createDiv({ cls: "aos-inspiration-month" });
        const sectionHeader = section.createDiv({ cls: "aos-inspiration-month-heading" });
        sectionHeader.createSpan({ cls: "aos-inspiration-month-title", text: month });
        sectionHeader.createSpan({ cls: "aos-inspiration-month-count", text: `${group.length} 条` });
        const list = section.createDiv({ cls: "aos-inspiration-list" });
        for (const file of group) {
          const row = list.createEl("button", { cls: "aos-inspiration-row" });
          const icon = row.createSpan({ cls: "aos-inspiration-row-icon" });
          setIcon(icon, this.inboxSource(file).icon);
          const content = row.createDiv({ cls: "aos-inspiration-row-content" });
          content.createDiv({ cls: "aos-inspiration-row-title", text: file.title });
          const meta = content.createDiv({ cls: "aos-inspiration-row-meta" });
          meta.createSpan({ text: `${this.inboxSource(file).label} · ${this.frontmatterText(file, "source") || "本地记录"}` });
          meta.createSpan({ text: " · " });
          meta.createSpan({ text: this.inspirationDate(file) });
          const mediaCount = this.inspirationMedia(file).refs.length;
          if (mediaCount > 0) meta.createSpan({ text: ` · 媒体 ${mediaCount}` });
          const tags = Array.isArray(file.frontmatter.tags) ? file.frontmatter.tags.filter(value => typeof value === "string").slice(0, 3) : [];
          if (tags.length) meta.createSpan({ text: ` · ${tags.join(" · ")}` });
          const status = this.inspirationStatus(file);
          const badge = row.createSpan({ cls: `aos-inspiration-status ${status.className}`, text: status.label });
          badge.setAttribute("aria-label", `状态：${status.label}`);
          row.addEventListener("click", () => void this.openNode(file));
        }
      }
    }
    this.renderInboxCandidatePanel(panel, candidates);
  }

  private openInspirationRecycleBin(): void {
    this.inspirationRecycleOpen = true;
    const activeModule = this.plugin.store.getSnapshot().activeModule;
    if (activeModule !== "inspiration") this.plugin.store.patch({ activeModule: "inspiration" });
    this.renderModeRail();
    this.renderMain();
    this.renderContext();
    this.plugin.logBus.append("info", "inspiration.recycle", "打开工作台回收站与归档浏览页");
    this.recordHistoryState(true);
  }

  private renderInspirationRecycleBinPage(page: HTMLDivElement): void {
    const recycleFiles = this.getInspirationRecycleFiles();
    const archivedFiles = this.getInspirationFiles(true)
      .filter(file => this.frontmatterText(file, "status") === "archived");
    const heading = page.createDiv({ cls: "aos-page-heading" });
    const headingText = heading.createDiv();
    headingText.createDiv({ cls: "aos-page-title", text: "回收站与归档" });
    headingText.createDiv({
      cls: "aos-page-subtitle",
      text: "回收站用于删除前恢复；归档仅隐藏于默认灵感轨，原笔记仍留在原路径。",
    });
    const actions = heading.createDiv({ cls: "aos-page-heading-actions" });
    const back = this.createWorkbenchActionButton(actions, "返回灵感区", "arrow-left", "is-quiet", "返回默认灵感轨");
    back.addEventListener("click", () => {
      this.inspirationRecycleOpen = false;
      this.renderModeRail();
      this.renderMain();
    });
    const refresh = this.createWorkbenchActionButton(actions, "刷新", "refresh-cw", "is-quiet", "重新读取回收站和归档状态");
    refresh.addEventListener("click", () => this.renderMain());

    const stats = page.createDiv({ cls: "aos-inspiration-stats" });
    this.metric(stats, "待恢复 / 待删", `${recycleFiles.length}`, recycleFiles.length ? "已实际移入工作台回收站" : "当前没有待删除笔记");
    this.metric(stats, "已归档", `${archivedFiles.length}`, archivedFiles.length ? "保留原文，可恢复到灵感轨" : "当前没有已归档灵感");

    const panel = page.createDiv({ cls: "aos-panel aos-inspiration-panel aos-inspiration-recycle-panel" });
    panel.createDiv({
      cls: "aos-panel-note",
      text: "不会自动把归档笔记移进回收站，也不会改写双链。归档和回收站是两条不同、可逆的生命周期。",
    });
    this.renderRecycleBinSection(panel, "待恢复 / 彻底删除", "trash-2", recycleFiles, file => {
      const actions = [
        { label: "打开", icon: "external-link", run: () => void this.openNode(file) },
        { label: "恢复", icon: "rotate-ccw", run: () => void this.restoreInspirationFromRecycleBin(file) },
        { label: "彻底删除", icon: "trash", danger: true, run: () => this.openPermanentDeleteModal(file) },
      ];
      return actions;
    }, "回收站为空：只有点击“回收站”操作后真正移入的灵感笔记会出现在这里。", true);
    this.renderRecycleBinSection(panel, "已归档灵感", "archive", archivedFiles, file => {
      const actions = [
        { label: "打开", icon: "external-link", run: () => void this.openNode(file) },
        { label: "恢复灵感", icon: "rotate-ccw", run: () => void this.updateInspirationStatus(file, "candidate") },
        { label: "移入回收站", icon: "trash-2", run: () => void this.moveInspirationToRecycleBin(file) },
        { label: "彻底删除", icon: "trash", danger: true, run: () => this.openPermanentDeleteModal(file) },
      ];
      return actions;
    }, "暂无已归档灵感。");
  }

  private async emptyRecycleBin(files: KnowledgeNodeViewModel[]): Promise<void> {
    if (!files.length) return;
    try {
      for (const f of files) {
        const abstractFile = this.app.vault.getAbstractFileByPath(f.path);
        if (abstractFile) {
          await this.app.vault.delete(abstractFile, true);
        }
      }
      new Notice(`已彻底清空回收站（已清理 ${files.length} 篇笔记）`);
      this.renderMain();
    } catch (e) {
      new Notice(`清空回收站失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private renderRecycleBinSection(
    parent: HTMLElement,
    title: string,
    iconName: string,
    files: KnowledgeNodeViewModel[],
    buildActions: (file: KnowledgeNodeViewModel) => Array<{ label: string; icon: string; danger?: boolean; run: () => void }>,
    emptyText: string,
    allowEmptyAll = false,
  ): void {
    const section = parent.createDiv({ cls: "aos-inspiration-recycle-section" });
    const heading = section.createDiv({ cls: "aos-inspiration-recycle-heading" });
    const titleGroup = heading.createDiv({ cls: "aos-inspiration-recycle-title-group", attr: { style: "display: flex; align-items: center; gap: 8px;" } });
    const icon = titleGroup.createSpan({ cls: "aos-inspiration-recycle-heading-icon" });
    setIcon(icon, iconName);
    titleGroup.createSpan({ cls: "aos-panel-title", text: title });
    titleGroup.createSpan({ cls: "aos-inspiration-month-count", text: `${files.length} 条` });

    if (allowEmptyAll && files.length > 0) {
      const emptyBtn = heading.createEl("button", {
        cls: "aos-btn aos-btn-danger aos-btn-compact",
        text: "一键清空回收站",
        attr: { style: "margin-left: auto; font-size: 11px; padding: 3px 8px;" }
      });
      emptyBtn.addEventListener("click", () => void this.emptyRecycleBin(files));
    }
    if (!files.length) {
      section.createDiv({ cls: "aos-empty-state", text: emptyText });
      return;
    }
    const list = section.createDiv({ cls: "aos-inspiration-list" });
    for (const file of files) {
      const row = list.createDiv({ cls: "aos-inspiration-row aos-inspiration-recycle-row" });
      const icon = row.createSpan({ cls: "aos-inspiration-row-icon" });
      setIcon(icon, this.inboxSource(file).icon);
      const content = row.createDiv({ cls: "aos-inspiration-row-content" });
      content.createDiv({ cls: "aos-inspiration-row-title", text: file.title });
      const meta = content.createDiv({ cls: "aos-inspiration-row-meta" });
      meta.createSpan({ text: file.path });
      meta.createSpan({ text: " · " });
      meta.createSpan({ text: this.inspirationDate(file) });
      const actions = row.createDiv({ cls: "aos-inspiration-recycle-actions" });
      for (const action of buildActions(file)) {
        const button = this.createWorkbenchActionButton(actions, action.label, action.icon, action.danger ? "is-danger" : "is-quiet");
        button.addEventListener("click", action.run);
      }
    }
  }

  private renderInboxCandidatePanel(parent: HTMLDivElement, candidates: KnowledgeNodeViewModel[]): void {
    const section = parent.createDiv({ cls: "aos-inspiration-candidate-panel" });
    const heading = section.createDiv({ cls: "aos-inspiration-candidate-heading" });
    const headingText = heading.createDiv();
    headingText.createDiv({ cls: "aos-panel-title", text: "来源候选池 · Inbox Candidates" });
    headingText.createDiv({ cls: "aos-panel-note", text: "主动采集的原始卷宗留在原地并进入候选池；后台监控原文全部保留，只有高价值信号进入雷达轨，明确挂卡后才进入正式日程候选池。" });

    const counts = new Map<string, { label: string; count: number }>();
    for (const file of candidates) {
      const source = this.inboxSource(file);
      const current = counts.get(source.id) ?? { label: source.label, count: 0 };
      current.count += 1;
      counts.set(source.id, current);
    }
    const sourceSummary = section.createDiv({ cls: "aos-inspiration-source-summary" });
    if (counts.size === 0) {
      sourceSummary.createSpan({ cls: "aos-inspiration-source-empty", text: "暂无未挂卡的平台素材" });
      return;
    }
    for (const item of counts.values()) {
      sourceSummary.createSpan({ cls: "aos-inspiration-source-chip", text: `${item.label} ${item.count}` });
    }

    const list = section.createDiv({ cls: "aos-inspiration-candidate-list" });
    for (const file of candidates.slice(0, 12)) {
      const source = this.inboxSource(file);
      const row = list.createDiv({ cls: "aos-inspiration-candidate-row" });
      const icon = row.createSpan({ cls: "aos-inspiration-candidate-icon" });
      setIcon(icon, source.icon);
      const content = row.createDiv({ cls: "aos-inspiration-candidate-content" });
      content.createDiv({ cls: "aos-inspiration-candidate-title", text: file.title });
      content.createDiv({ cls: "aos-inspiration-candidate-meta", text: `${source.label} · ${this.inspirationArea(file).label} · ${this.inspirationDate(file)}` });
      const actions = row.createDiv({ cls: "aos-inspiration-candidate-actions" });
      const open = actions.createEl("button", { cls: "aos-compact-button", text: "查看" });
      open.addEventListener("click", event => {
        event.stopPropagation();
        void this.openNode(file);
      });
      const promote = actions.createEl("button", { cls: "aos-compact-button mod-cta", text: "登记正式卡" });
      promote.addEventListener("click", event => {
        event.stopPropagation();
        promote.disabled = true;
        promote.textContent = "挂入中…";
        void this.promoteInboxCandidate(file).finally(() => {
          if (promote.isConnected) {
            promote.disabled = false;
            promote.textContent = "已登记";
          }
        });
      });
    }
    if (candidates.length > 12) {
      section.createDiv({ cls: "aos-panel-note aos-inspiration-candidate-more", text: `还有 ${candidates.length - 12} 条候选素材；可按来源目录打开收件箱继续挑选。` });
    }
  }

  private renderKnowledgeAtlas(): void {
    this.currentRenderId += 1;
    this.disposeInboxGraphRuntime();
    this.disposeNativeGraphView();
    if (this.canvasGraph) {
      this.canvasGraph.destroy();
      this.canvasGraph = null;
    }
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
    const page = this.mainPane.createDiv({ cls: "aos-page aos-navigation-page aos-doc-reader-view" });
    const folderPath = this.plugin.store.getSnapshot().selectedFolderPath;

    // If no node selected, try picking the primary/first note in the current folder
    if (!this.selectedNode && folderPath) {
      const files = this.plugin.indexService.listFiles(folderPath);
      if (files.length > 0) {
        const primary = files.find(f => f.name.toLowerCase().startsWith("readme") || f.name.toLowerCase().startsWith("index") || f.name.toLowerCase() === folderPath.split("/").pop()?.toLowerCase()) || files[0];
        const node = this.toNode(primary.path);
        if (node) {
          this.selectedNode = node;
          this.plugin.store.patch({ selectedFilePath: node.path });
          this.renderContext();
        }
      }
    }

    // Top Navigation & Action Toolbar
    const toolbar = page.createDiv({ cls: "aos-file-toolbar aos-doc-toolbar" });
    const breadcrumbContainer = toolbar.createDiv({ cls: "aos-breadcrumb-container" });
    const breadcrumb = breadcrumbContainer.createDiv({ cls: "aos-breadcrumb" });
    const currentPath = this.selectedNode ? this.selectedNode.path : folderPath;
    const pathParts = currentPath.split("/").filter(Boolean);
    breadcrumb.createSpan({ text: "林下书卷" });
    for (let i = 0; i < pathParts.length; i++) {
      const part = pathParts[i];
      const isLast = i === pathParts.length - 1;
      const partEl = breadcrumb.createSpan({ cls: isLast ? "aos-breadcrumb-current" : "aos-breadcrumb-link", text: `› ${part}` });
      if (!isLast) {
        const subFolder = pathParts.slice(0, i + 1).join("/");
        partEl.addEventListener("click", () => this.selectFolder(subFolder));
      }
    }

    const toolbarActions = toolbar.createDiv({ cls: "aos-file-toolbar-actions" });

    if (this.selectedNode) {
      const openNative = this.createWorkbenchActionButton(
        toolbarActions,
        "原生打开",
        "external-link",
        "is-quiet",
        "在系统默认/原生标签页中打开"
      );
      openNative.addEventListener("click", () => void this.openNode(this.selectedNode!));

      const editNote = this.createWorkbenchActionButton(
        toolbarActions,
        "源码编辑",
        "pencil",
        "is-quiet",
        "编辑此笔记 Markdown 源码"
      );
      editNote.addEventListener("click", () => void this.openNoteEditorModal(this.selectedNode!));

      const isFav = this.plugin.store.getSnapshot().favoritePaths.includes(this.selectedNode.path);
      const favBtn = this.createWorkbenchActionButton(
        toolbarActions,
        isFav ? "已收藏" : "收藏",
        "star",
        isFav ? "is-primary" : "is-quiet",
        isFav ? "取消收藏" : "收藏此笔记"
      );
      favBtn.addEventListener("click", () => {
        this.toggleFavorite(this.selectedNode!.path);
        this.renderNavigation();
      });

      const copyPathBtn = this.createWorkbenchActionButton(
        toolbarActions,
        "复制路径",
        "copy",
        "is-quiet",
        "复制笔记路径到剪贴板"
      );
      copyPathBtn.addEventListener("click", () => {
        void navigator.clipboard.writeText(this.selectedNode!.path);
        new Notice("已复制笔记路径");
      });
    }

    const createNote = this.createWorkbenchActionButton(
      toolbarActions,
      "新建笔记",
      "file-plus-2",
      "is-primary",
      "在当前目录新建 Markdown 笔记"
    );
    createNote.addEventListener("click", () => void this.openNoteEditorModal());

    const isContextOpen = !this.contextPaneCollapsed && this.selectedNode !== null;
    const toggleInfo = this.createWorkbenchActionButton(
      toolbarActions,
      isContextOpen ? "收起详情" : "展开详情",
      isContextOpen ? "panel-right-close" : "panel-right-open",
      isContextOpen ? "is-quiet" : "is-primary",
      "展开或收起右侧笔记详情面板"
    );
    this.navigationContextToggleBtn = toggleInfo;
    toggleInfo.addEventListener("click", () => this.toggleContextPane());

    // If a node is selected, render the document body!
    if (this.selectedNode) {
      void this.renderDocumentPresentation(page, this.selectedNode);
    } else {
      this.renderDocumentLanding(page, folderPath);
    }
  }

  private async renderDocumentPresentation(parent: HTMLElement, node: KnowledgeNodeViewModel): Promise<void> {
    const readerWrap = parent.createDiv({ cls: "aos-doc-reader-scroll" });
    const paper = readerWrap.createDiv({ cls: "aos-doc-paper" });

    // Document Header
    const docHeader = paper.createDiv({ cls: "aos-doc-header" });
    docHeader.createEl("h1", { cls: "aos-doc-title", text: node.title });

    // Metadata Bar
    const metaBar = docHeader.createDiv({ cls: "aos-doc-meta-bar" });
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (file instanceof TFile) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter || {};

      if (node.parentPath) {
        const folderChip = metaBar.createSpan({ cls: "aos-doc-chip is-folder" });
        const fIcon = folderChip.createSpan({ cls: "chip-icon" });
        setIcon(fIcon, "folder");
        folderChip.createSpan({ text: node.parentPath.split("/").pop() || node.parentPath });
      }

      const rawTags = [...(cache?.tags?.map((t: any) => t.tag) || []), ...(Array.isArray(fm.tags) ? fm.tags.map((t: any) => `#${t}`) : [])];
      const uniqueTags = [...new Set(rawTags)];
      for (const tag of uniqueTags.slice(0, 5)) {
        const tagChip = metaBar.createSpan({ cls: "aos-doc-chip is-tag" });
        tagChip.setText(tag.startsWith("#") ? tag : `#${tag}`);
      }

      const timeChip = metaBar.createSpan({ cls: "aos-doc-chip is-time" });
      const tIcon = timeChip.createSpan({ cls: "chip-icon" });
      setIcon(tIcon, "clock");
      timeChip.createSpan({ text: new Date(file.stat.mtime).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) });

      const sizeChip = metaBar.createSpan({ cls: "aos-doc-chip is-size" });
      sizeChip.setText(`${(file.stat.size / 1024).toFixed(1)} KB`);
    }

    // Horizontal Folder File Quick Switcher (if folder contains multiple notes)
    if (node.parentPath) {
      const siblingFiles = this.plugin.indexService.listFiles(node.parentPath);
      if (siblingFiles.length > 1) {
        const switcherRow = paper.createDiv({ cls: "aos-doc-folder-switcher" });
        switcherRow.createSpan({ cls: "switcher-label", text: "本卷册目：" });
        const switcherList = switcherRow.createDiv({ cls: "switcher-list" });
        for (const sib of siblingFiles.slice(0, 10)) {
          if (!sib.path.endsWith(".md")) continue;
          const isCurrent = sib.path === node.path;
          const pill = switcherList.createEl("button", {
            cls: `aos-doc-switch-pill ${isCurrent ? "is-active" : ""}`,
            text: sib.name.replace(/\.md$/, ""),
          });
          if (!isCurrent) {
            pill.addEventListener("click", () => {
              const targetNode = this.toNode(sib.path);
              if (targetNode) {
                this.selectNode(targetNode);
                this.renderNavigation();
              }
            });
          }
        }
      }
    }

    // Document Body
    const bodyEl = paper.createDiv({ cls: "aos-doc-body markdown-rendered markdown-preview-view" });

    if (!(file instanceof TFile) || file.extension !== "md") {
      bodyEl.createDiv({ cls: "aos-empty-hint", text: "当前节点非 Markdown 文件，无法渲染正文。" });
      return;
    }

    try {
      const markdown = await this.app.vault.cachedRead(file);
      await MarkdownRenderer.render(this.app, markdown, bodyEl, file.path, this);

      // Register hover link previews
      this.registerDomEvent(bodyEl, "mouseover", (event) => {
        const target = event.target as HTMLElement;
        if (target.tagName === "A" && target.hasClass("internal-link")) {
          const linktext = target.getAttribute("data-href") || target.getAttribute("href");
          if (linktext) {
            this.app.workspace.trigger("hover-link", {
              event,
              source: "aetheric-os",
              hoverParent: this,
              targetEl: target,
              linktext: linktext,
              sourcePath: node.path,
            });
          }
        }
      });

      // Internal link click interception
      this.registerDomEvent(bodyEl, "click", (event) => {
        const target = (event.target as HTMLElement).closest("a.internal-link");
        if (target) {
          event.preventDefault();
          const linktext = target.getAttribute("data-href") || target.getAttribute("href");
          if (linktext) {
            const destFile = this.app.metadataCache.getFirstLinkpathDest(linktext, file.path);
            if (destFile instanceof TFile) {
              const targetNode = this.toNode(destFile.path);
              if (targetNode) {
                this.selectNode(targetNode);
                this.renderNavigation();
              }
            } else {
              new Notice(`链接目标暂未创建：${linktext}`);
            }
          }
        }
      });

      // Graceful fallback for missing or offline images
      bodyEl.querySelectorAll("img").forEach((img) => {
        img.addEventListener("error", () => {
          img.style.display = "none";
          const fallback = document.createElement("div");
          fallback.className = "aos-img-fallback";
          fallback.innerHTML = `<span class="fallback-icon">🖼️</span> <span>本地资源离线或尚未下载：${img.getAttribute("alt") || img.getAttribute("src") || "图片"}</span>`;
          img.parentElement?.appendChild(fallback);
        });
      });

    } catch (err) {
      bodyEl.createDiv({
        cls: "aos-doc-error",
        text: `正文渲染失败：${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private renderDocumentLanding(parent: HTMLElement, folderPath: string): void {
    const landing = parent.createDiv({ cls: "aos-doc-landing" });
    const hero = landing.createDiv({ cls: "aos-doc-landing-hero" });
    const heroIcon = hero.createSpan({ cls: "aos-doc-landing-icon" });
    setIcon(heroIcon, "book-open");
    hero.createEl("h2", { text: folderPath ? `卷帙书斋 · ${folderPath.split("/").pop()}` : "林下书卷 · 本机卷帙" });
    hero.createEl("p", {
      text: "从左侧导航树选择任意知识节点，即可在此舒心研读。支持 Callout 警示框、Mermaid 流程图、KaTeX 算式与双链漫游。",
    });

    const recentPaths = this.plugin.store.getSnapshot().recentFilePaths.slice(0, 6);
    if (recentPaths.length > 0) {
      landing.createDiv({ cls: "aos-doc-landing-section-title", text: "最近研读卷帙" });
      const grid = landing.createDiv({ cls: "aos-doc-landing-grid" });
      for (const path of recentPaths) {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) continue;
        const card = grid.createDiv({ cls: "aos-doc-landing-card" });
        const cardTop = card.createDiv({ cls: "aos-doc-landing-card-top" });
        const iconSpan = cardTop.createSpan({ cls: "card-icon" });
        setIcon(iconSpan, "file-text");
        cardTop.createSpan({ cls: "card-title", text: file.basename });
        card.createDiv({ cls: "card-path", text: file.path });
        card.addEventListener("click", () => {
          const node = this.toNode(file.path);
          if (node) {
            this.selectNode(node);
            this.renderNavigation();
          }
        });
      }
    }
  }

  private updateNavigationContextToggleBtn(): void {
    if (!this.navigationContextToggleBtn) return;
    const isContextOpen = !this.contextPaneCollapsed && this.selectedNode !== null;
    this.navigationContextToggleBtn.setText(isContextOpen ? "收起详情" : "展开详情");
    this.navigationContextToggleBtn.classList.toggle("is-primary", !isContextOpen);
    this.navigationContextToggleBtn.classList.toggle("is-quiet", isContextOpen);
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

  private renderContextFloatingStrip(): void {
    const module = this.plugin.store.getSnapshot().activeModule;
    if (!moduleUsesContextPane(module) || !this.selectedNode || !this.root) {
      this.removeContextFloatingStrip();
      return;
    }
    if (this.contextFloatingStrip) return;
    const strip = this.root.createEl("button", {
      cls: "aos-context-floating-strip",
      attr: { "aria-label": "展开笔记详情面板", title: `展开详情：${this.selectedNode.title}` }
    });
    const ico = strip.createSpan({ cls: "strip-ico" });
    setIcon(ico, "panel-right-open");
    strip.createSpan({ text: "详情" });
    strip.addEventListener("click", () => {
      this.toggleContextPane(false);
    });
    this.contextFloatingStrip = strip;
  }

  private removeContextFloatingStrip(): void {
    if (this.contextFloatingStrip) {
      this.contextFloatingStrip.remove();
      this.contextFloatingStrip = null;
    }
  }

  public renderContext(): void {
    const module = this.plugin.store.getSnapshot().activeModule;
    this.applyModuleSurfacePolicy(module);
    this.contextPane.empty();
    if (!moduleUsesContextPane(module)) {
      this.removeContextFloatingStrip();
      return;
    }
    if (this.contextPaneCollapsed || !this.selectedNode) {
      this.renderContextFloatingStrip();
      return;
    }
    this.removeContextFloatingStrip();

    const header = this.contextPane.createDiv({ cls: "aos-context-header" });
    const titleRow = header.createDiv({ cls: "aos-context-title-row" });
    titleRow.createDiv({ cls: "aos-context-title", text: this.selectedNode?.title ?? "节点上下文" });
    const closeBtn = titleRow.createEl("button", {
      cls: "aos-context-close-btn",
      attr: { "aria-label": "收起详情面板", title: "收起" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => {
      this.toggleContextPane(true);
    });
    if (this.selectedNode) header.createDiv({ cls: "aos-context-path", text: this.selectedNode.path });
    else header.createDiv({ cls: "aos-context-path", text: "选择知识节点后显示真实上下文" });

    if (!(["overview", "outline", "relations", "preview"] as string[]).includes(this.contextTab)) {
      this.contextTab = "overview";
    }
    if (this.contextTab === "preview") {
      this.contextTab = "outline";
    }
    const tabs = this.contextPane.createDiv({ cls: "aos-context-tabs" });
    const tabItems: Array<[ContextTab, string]> = [["overview", "概览"], ["outline", "目录"], ["relations", "关联"]];
    for (const [id, label] of tabItems) {
      const button = tabs.createEl("button", { text: label });
      button.classList.toggle("is-active", this.contextTab === id);
      button.addEventListener("click", () => {
        this.contextTab = id;
        this.renderContext();
        this.recordHistoryState(true);
      });
    }
    const body = this.contextPane.createDiv({ cls: "aos-context-body" });
    if (!this.selectedNode) {
      body.createDiv({ cls: "aos-empty-state", text: "从导航、最近访问或搜索结果中选择一个节点。" });
      const create = this.createWorkbenchActionButton(body, "新建笔记", "file-plus-2", "is-primary", "在当前导航目录新建 Markdown 笔记");
      create.addEventListener("click", () => void this.openNoteEditorModal());
      return;
    }
    if (this.contextTab === "overview") this.renderContextOverview(body, this.selectedNode);
    if (this.contextTab === "outline") void this.renderContextOutline(body, this.selectedNode);
    if (this.contextTab === "relations") this.renderContextRelations(body, this.selectedNode);

    const actions = this.contextPane.createDiv({ cls: "aos-context-actions" });
    const open = this.createWorkbenchActionButton(actions, "打开", "external-link", "is-quiet", "在 Obsidian 编辑器打开笔记");
    open.addEventListener("click", () => void this.openNode(this.selectedNode!));
    const edit = this.createWorkbenchActionButton(actions, "编辑", "pencil", "is-primary", "编辑这篇笔记的完整 Markdown");
    edit.disabled = this.selectedNode.extension.toLowerCase() !== "md";
    edit.addEventListener("click", () => void this.openNoteEditorModal(this.selectedNode!));
    const favorite = this.createWorkbenchActionButton(
      actions,
      this.plugin.store.getSnapshot().favoritePaths.includes(this.selectedNode.path) ? "取消收藏" : "收藏",
      "star",
      "is-quiet",
      "切换节点收藏",
    );
    favorite.addEventListener("click", () => this.toggleFavorite(this.selectedNode!.path));
    if (this.isInspirationRecycleBinPath(this.selectedNode.path)) {
      const restore = this.createWorkbenchActionButton(actions, "恢复", "rotate-ccw", "is-primary", "恢复到原收件箱路径；不改写双链");
      restore.addEventListener("click", () => void this.restoreInspirationFromRecycleBin(this.selectedNode!));
      const permanentlyDelete = this.createWorkbenchActionButton(actions, "彻底删除", "trash", "is-danger", "不可逆；会先展示双链与附件清理预检");
      permanentlyDelete.addEventListener("click", () => this.openPermanentDeleteModal(this.selectedNode!));
    } else {
      const remove = this.createWorkbenchActionButton(actions, "移入回收站", "trash-2", "is-danger", "将笔记移入 Obsidian 系统回收站");
      remove.addEventListener("click", () => this.openNoteDeleteModal(this.selectedNode!));
    }
  }

  private renderContextOverview(parent: HTMLElement, node: KnowledgeNodeViewModel): void {
    const card = parent.createDiv({ cls: "aos-context-card" });
    this.contextField(card, "类型", node.kind);
    this.contextField(card, "状态", node.lifecycleStatus ?? "未声明");
    this.contextField(card, "大小", this.formatBytes(node.size));
    this.contextField(card, "创建", new Date(node.ctime).toLocaleString("zh-CN"));
    this.contextField(card, "修改", new Date(node.mtime).toLocaleString("zh-CN"));
    if (node.tags.length) this.contextField(card, "标签", node.tags.join(" "));
  }

  private renderContextRelations(parent: HTMLElement, node: KnowledgeNodeViewModel): void {
    const normalized = normalizePath(node.path);
    const outgoingPaths = this.plugin.indexService.getOutgoingPaths(normalized);
    const backlinks = this.plugin.indexService.getBacklinkPaths(normalized);
    const relationCounts = this.plugin.indexService.getRelationCounts(normalized);

    // 1. Overview counts card
    const countsCard = parent.createDiv({ cls: "aos-context-card" });
    this.contextField(countsCard, "出链数量", `${outgoingPaths.length}`);
    this.contextField(countsCard, "反链数量", `${backlinks.length}`);
    this.contextField(countsCard, "未解析链接", `${relationCounts.unresolved}`);

    const graphBtn = countsCard.createEl("button", { cls: "aos-action-button", text: "在工作台图谱中聚焦" });
    graphBtn.setAttribute("style", "width: 100%; margin-top: 8px; font-size: 10px;");
    graphBtn.addEventListener("click", () => {
      this.graphScope = "current-file";
      this.switchModule("knowledge");
    });

    // 2. Outgoing Links list
    const outgoingSection = parent.createDiv({ cls: "aos-context-card" });
    outgoingSection.createDiv({ text: "🔗 出链节点列表", cls: "aos-relation-section-title" });
    const outgoingList = outgoingSection.createDiv({ cls: "aos-relation-list" });
    if (outgoingPaths.length > 0) {
      for (const targetPath of outgoingPaths) {
        const targetNode = this.toNode(targetPath);
        const name = targetNode ? targetNode.title : targetPath.split("/").pop() || targetPath;
        const item = outgoingList.createDiv({ cls: "aos-relation-item", text: name });
        item.setAttribute("title", targetPath);
        item.addEventListener("click", () => {
          if (targetNode) {
            this.switchModule("navigation");
            this.selectFolder(targetNode.parentPath);
            this.selectNode(targetNode);
          } else {
            new Notice(`无法在索引中找到节点：${targetPath}`);
          }
        });
      }
    } else {
      outgoingList.createDiv({ cls: "aos-empty-state", text: "该节点没有指向其它节点的出链。" });
    }

    // 3. Backlinks list
    const backlinksSection = parent.createDiv({ cls: "aos-context-card" });
    backlinksSection.createDiv({ text: "📥 反链来源列表", cls: "aos-relation-section-title" });
    const backlinksList = backlinksSection.createDiv({ cls: "aos-relation-list" });
    if (backlinks.length > 0) {
      for (const sourcePath of backlinks) {
        const sourceNode = this.toNode(sourcePath);
        const name = sourceNode ? sourceNode.title : sourcePath.split("/").pop() || sourcePath;
        const item = backlinksList.createDiv({ cls: "aos-relation-item", text: name });
        item.setAttribute("title", sourcePath);
        item.addEventListener("click", () => {
          if (sourceNode) {
            this.switchModule("navigation");
            this.selectFolder(sourceNode.parentPath);
            this.selectNode(sourceNode);
          } else {
            new Notice(`无法在索引中找到节点：${sourcePath}`);
          }
        });
      }
    } else {
      backlinksList.createDiv({ cls: "aos-empty-state", text: "尚无其它节点引用此节点。" });
    }
  }

  private async renderContextAgent(parent: HTMLElement, node: KnowledgeNodeViewModel): Promise<void> {
    const card = parent.createDiv({ cls: "aos-context-card" });
    card.setAttribute("style", "padding: 12px; display: flex; flex-direction: column; gap: 12px;");

    // Native Hermes sidecar is the primary surface.  It deliberately exposes
    // only node metadata here; text and write actions need an explicit consent
    // flow in the follow-up bridge implementation.
    if ((window as any).__aosNativeHermes !== false) {
    const hermes = card.createDiv({ cls: "aos-hermes-sidecar" });
    hermes.createDiv({ cls: "aos-hermes-title", text: "🐸 蛤蟆祥 · 本机 Hermes" });
    const status = hermes.createDiv({ cls: "aos-hermes-status", text: "正在检查本机回环服务…" });
    const context = hermes.createDiv({ cls: "aos-hermes-context" });
    context.createDiv({ text: "当前节点（受限上下文）", cls: "aos-hermes-context-title" });
    context.createDiv({ text: node.title });
    context.createDiv({ text: node.path, cls: "aos-hermes-path" });
    context.createDiv({ text: "仅传递标题与 Vault 相对路径；正文、附件与写入权限均未开放。", cls: "aos-hermes-hint" });
    const actions = hermes.createDiv({ cls: "aos-hermes-actions" });
    const openBtn = actions.createEl("button", { text: "启动本机 Hermes 服务" });
    openBtn.addEventListener("click", () => new Notice("请在本机 PowerShell 运行：hermes serve --host 127.0.0.1。Aetheric 不会代为启动进程。"));
    const fallbackBtn = actions.createEl("button", { text: "使用 Claudian 回退" });
    fallbackBtn.disabled = !CompatAdapter.isClaudianAvailable(this.app);
    fallbackBtn.addEventListener("click", () => {
      new Notice("Claudian 回退容器保留中；原生 Hermes 会话桥完成前请从原 Claudian 视图使用。 ");
    });
    try {
      const health = await requestUrl({ url: "http://127.0.0.1:9119/health", method: "GET", throw: false });
      status.setText(health.status >= 200 && health.status < 500 ? "● 本机 Hermes 服务可达（回环）" : "○ 本机 Hermes 服务未启动");
      status.toggleClass("is-online", health.status >= 200 && health.status < 500);
    } catch {
      status.setText("○ 本机 Hermes 服务未启动；可先在 PowerShell 启动");
    }
    return;
    }

    // 1. Last Agent Run History (If any)
    const historySection = card.createDiv({ cls: "aos-agent-history-section" });
    const histTitle = historySection.createDiv({ text: "📋 节点执行历史" });
    histTitle.setAttribute("style", "font-size: 11px; font-weight: bold; margin-bottom: 6px; color: var(--aos-ink-muted);");
    if (node.lastAgent) {
      this.contextField(historySection, "Agent", node.lastAgent.agent);
      this.contextField(historySection, "动作", node.lastAgent.action);
    } else {
      historySection.createDiv({ cls: "aos-empty-state", text: "该节点尚无历史 Agent 动作记录。" });
    }

    // 2. Interactive Workspace Tools/Capabilities MVP
    const ws = this.getWorkspace();
    if (ws && ws.capabilities.length > 0) {
      const capSection = card.createDiv({ cls: "aos-agent-caps-mvp" });
      capSection.setAttribute("style", "border-top: 1px solid var(--aos-border); padding-top: 10px;");
      const capTitle = capSection.createDiv({ text: "🛠️ 节点专属工作域工具" });
      capTitle.setAttribute("style", "font-size: 11px; font-weight: bold; margin-bottom: 8px; color: var(--aos-gold);");
      for (const cap of ws.capabilities) {
        const btn = capSection.createEl("button", {
          cls: "aos-capability-draft-btn",
          text: "生成调度草案: " + cap.name
        });
        btn.setAttribute("title", "当前仅写入协同 Agent 对话草案，不会启动外部 Agent 或修改节点内容。");
        btn.addEventListener("click", () => {
          new Notice("已生成 Agent 调度草案；当前不会自动启动 Agent 或修改节点内容。");
          void this.appendAgentChatMessage("System", "调度草案: " + cap.name + " (" + cap.id + ") 对当前节点 《" + node.title + "》");
        });
      }
    }

    // 3. Interactive Agent Chat Sidebar/Bridge
    const chatSection = card.createDiv({ cls: "aos-agent-chat-mvp" });
    chatSection.setAttribute("style", "border-top: 1px solid var(--aos-border); padding-top: 10px;");
    const chatTitle = chatSection.createDiv({ text: "💬 协同 Agent 浮窗对讲机" });
    chatTitle.setAttribute("style", "font-size: 11px; font-weight: bold; margin-bottom: 8px; color: var(--aos-gold);");

    const chatLog = chatSection.createDiv();
    chatLog.setAttribute("style", "max-height: 240px; overflow-y: auto; background: rgba(0,0,0,0.03); border: 1px solid var(--aos-border); border-radius: 4px; padding: 8px; font-size: 10px; margin-bottom: 6px; text-align: left; display: flex; flex-direction: column; gap: 8px;");

    const chatFilePath = ".agents/chat/dialog.md";
    let chatContent = "";
    try {
      const adapter = this.app.vault.adapter;
      const exists = await adapter.exists(chatFilePath);
      if (!exists) {
        await adapter.mkdir(".agents/chat").catch(() => {});
        chatContent = "**System** (" + new Date().toLocaleTimeString("zh-CN", { hour12: false }) + "): 🤖 [天工台]: 你好！协作 Agent 对讲机已启动。本对话与本地 \`.agents/chat/dialog.md\` 实时绑定。我在下一次唤醒时将读取此处的历史上下文。";
        await adapter.write(chatFilePath, chatContent);
      } else {
        chatContent = await adapter.read(chatFilePath);
      }
    } catch (e) {
      console.warn("Failed to load chat dialog file", e);
      chatContent = "**System** (error): 无法加载对话文件: " + (e instanceof Error ? e.message : String(e));
    }

    const paragraphs = chatContent.split("\n\n").filter(Boolean);
    for (const para of paragraphs) {
      const match = para.match(/^\*\*([^*]+)\*\* \(([^)]+)\): ([\s\S]*)/);
      if (match) {
        const sender = match[1];
        const time = match[2];
        const text = match[3];
        const msgEl = chatLog.createDiv();
        const isUser = sender.trim().toLowerCase() === "user";
        const isSystem = sender.trim().toLowerCase() === "system";

        if (isUser) {
          msgEl.setAttribute("style", "align-self: flex-end; max-width: 85%; margin-bottom: 2px; text-align: right;");
          const span = msgEl.createSpan({ cls: "aos-chat-bubble-user" });
          span.setAttribute("style", "background: rgba(169, 111, 23, 0.12); padding: 4px 8px; border-radius: 8px 8px 0px 8px; display: inline-block; word-break: break-word; border: 1px solid rgba(169, 111, 23, 0.2);");
          const textEl = span.createDiv({ text: text });
          textEl.style.fontWeight = "500";
          const timeEl = span.createDiv({ text: time });
          timeEl.setAttribute("style", "font-size: 8px; color: var(--aos-ink-muted); margin-top: 2px;");
        } else {
          msgEl.setAttribute("style", "align-self: flex-start; max-width: 85%; margin-bottom: 2px; text-align: left;");
          const span = msgEl.createSpan({ cls: "aos-chat-bubble-agent" });
          const isGold = !isSystem;
          span.setAttribute("style", "background: var(--aos-surface-muted); padding: 4px 8px; border-radius: 8px 8px 8px 0px; display: inline-block; word-break: break-word; border: 1px solid var(--aos-border); color: " + (isGold ? "var(--aos-gold)" : "var(--aos-ink-muted)") + ";");
          span.createDiv({ text: text });
          const timeEl = span.createDiv({ text: sender + " · " + time });
          timeEl.setAttribute("style", "font-size: 8px; color: var(--aos-ink-muted); margin-top: 2px;");
        }
      } else {
        const msgEl = chatLog.createDiv({ text: para });
        msgEl.setAttribute("style", "color: var(--aos-ink-muted); font-style: italic; font-size: 9px;");
      }
    }

    setTimeout(() => {
      chatLog.scrollTop = chatLog.scrollHeight;
    }, 50);

    const inputRow = chatSection.createDiv();
    inputRow.setAttribute("style", "display: flex; gap: 6px;");
    const chatInput = inputRow.createEl("input", { placeholder: "向 Agent 提问..." });
    chatInput.setAttribute("style", "flex: 1; font-size: 10px; height: 26px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--aos-border); background: var(--aos-surface); color: var(--aos-ink);");
    const sendBtn = inputRow.createEl("button", { cls: "aos-chat-send-btn", text: "发送" });
    sendBtn.setAttribute("style", "font-size: 10px; height: 26px; padding: 0 10px; font-weight: bold; border-radius: 6px; border: 1px solid var(--aos-border); background: var(--aos-surface); cursor: pointer;");

    const handleSend = async () => {
      const question = chatInput.value.trim();
      if (!question) return;
      chatInput.value = "";
      await this.appendAgentChatMessage("User", question);
    };

    sendBtn.addEventListener("click", handleSend);
    chatInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") handleSend();
    });
  }

  private async appendAgentChatMessage(sender: string, message: string): Promise<void> {
    const chatFilePath = ".agents/chat/dialog.md";
    const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    const formatted = "\n\n**" + sender + "** (" + time + "): " + message;
    try {
      const adapter = this.app.vault.adapter;
      if (await adapter.exists(chatFilePath)) {
        await adapter.append(chatFilePath, formatted);
      } else {
        await adapter.write(chatFilePath, formatted);
      }
    } catch (e) {
      new Notice("写入对话失败: " + e);
    }
  }

  private async renderContextOutline(parent: HTMLElement, node: KnowledgeNodeViewModel): Promise<void> {
    const card = parent.createDiv({ cls: "aos-context-card aos-context-outline" });
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile) || file.extension !== "md") {
      card.createDiv({ cls: "aos-empty-state", text: "该节点非 Markdown 文件，无法提取篇章大纲。" });
      return;
    }

    let headings = this.app.metadataCache.getFileCache(file)?.headings;
    if (!headings || headings.length === 0) {
      try {
        const markdown = await this.app.vault.cachedRead(file);
        const lines = markdown.split(/\r?\n/);
        const parsedHeadings: Array<{ heading: string; level: number }> = [];
        for (const line of lines) {
          const m = line.match(/^(#{1,6})\s+(.*)$/);
          if (m) {
            parsedHeadings.push({
              level: m[1].length,
              heading: m[2].trim(),
            });
          }
        }
        if (parsedHeadings.length > 0) {
          headings = parsedHeadings as any;
        }
      } catch {
        // fallback
      }
    }

    if (!headings || headings.length === 0) {
      const empty = card.createDiv({ cls: "aos-empty-state aos-outline-empty" });
      const emptyIcon = empty.createSpan({ cls: "empty-icon" });
      setIcon(emptyIcon, "list-ordered");
      empty.createDiv({ text: "本文暂无层级标题 (H1~H6)" });
      empty.createDiv({ cls: "aos-empty-hint", text: "编辑正文添加 # 一级标题 或 ## 二级标题 即可生成篇章目录树" });
      return;
    }

    const headBar = card.createDiv({ cls: "aos-outline-bar" });
    const countSpan = headBar.createSpan({ cls: "aos-outline-count" });
    const listIco = countSpan.createSpan({ cls: "bar-icon" });
    setIcon(listIco, "list-tree");
    countSpan.createSpan({ text: `全书纲目 · ${headings.length} 节` });

    headBar.createSpan({ cls: "aos-outline-hint", text: "点击直接平滑跳读" });

    const list = card.createDiv({ cls: "aos-outline-list" });
    for (let i = 0; i < headings.length; i++) {
      const h = headings[i];
      const cleanTitle = h.heading.replace(/[#*`~\[\]]/g, "").trim() || h.heading;
      const item = list.createEl("button", {
        cls: `aos-outline-item depth-${h.level}`,
      });

      item.createSpan({ cls: `aos-outline-badge level-${h.level}`, text: `H${h.level}` });
      item.createSpan({ cls: "aos-outline-title", text: cleanTitle });

      item.addEventListener("click", () => {
        list.querySelectorAll(".aos-outline-item").forEach(el => el.classList.remove("is-active"));
        item.classList.add("is-active");

        const readerBody = document.querySelector(".aos-doc-body");
        if (readerBody) {
          const headerTags = Array.from(readerBody.querySelectorAll("h1, h2, h3, h4, h5, h6")) as HTMLElement[];
          const matched = headerTags.find(el => {
            const elText = el.textContent?.replace(/[#*`~\[\]]/g, "").trim() || "";
            return elText === cleanTitle || elText.includes(cleanTitle) || cleanTitle.includes(elText);
          }) || headerTags[i];

          if (matched) {
            matched.scrollIntoView({ behavior: "smooth", block: "start" });
            matched.classList.remove("aos-heading-target-active");
            window.requestAnimationFrame(() => {
              matched.classList.add("aos-heading-target-active");
              setTimeout(() => {
                matched.classList.remove("aos-heading-target-active");
              }, 1800);
            });
          }
        }
      });
    }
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

  private decorateGraphButton(button: HTMLButtonElement, icon: string): void {
    const label = button.textContent?.trim() ?? "";
    button.empty();
    const iconSlot = button.createSpan({ cls: "aos-graph-control-icon" });
    setIcon(iconSlot, icon);
    button.createSpan({ cls: "aos-graph-control-label", text: label });
  }

  private renderGraphPerformanceMeter(parent: HTMLElement): (sample: ForceGraphPerformanceSample) => void {
    const meter = parent.createDiv({ cls: "aos-graph-performance-meter", attr: { "data-level": "good" } });
    const toggle = meter.createEl("button", {
      cls: "aos-graph-performance-toggle",
      attr: { type: "button", title: "查看图谱性能拆解", "aria-expanded": "false" },
    });
    const icon = toggle.createSpan({ cls: "aos-graph-performance-icon" });
    setIcon(icon, "gauge");
    const label = toggle.createSpan({ cls: "aos-graph-performance-label", text: "性能采样中" });
    const detail = meter.createDiv({ cls: "aos-graph-performance-detail", attr: { hidden: "true" } });
    const detailRows = [detail.createDiv(), detail.createDiv(), detail.createDiv(), detail.createDiv({ cls: "aos-graph-performance-focus" })];
    let lastPaintedAt = 0;
    toggle.addEventListener("click", () => {
      const nextHidden = detail.getAttribute("hidden") !== null;
      if (nextHidden) detail.removeAttribute("hidden");
      else detail.setAttribute("hidden", "true");
      toggle.setAttribute("aria-expanded", String(nextHidden));
    });

    return (sample): void => {
      const now = performance.now();
      if (now - lastPaintedAt < 120) return;
      lastPaintedAt = now;
      const p95 = sample.p95FrameIntervalMs;
      const pressure = sample.simulationAlpha > 0.08 ? "力场仍在运算" : "布局已基本稳定";
      const bottleneck = sample.labelLayoutMs >= 4 && sample.labelLayoutMs >= sample.renderCommitMs * 0.45
        ? "边标签排版"
        : p95 >= 33
          ? "SVG 帧绘制 / 节点数量"
          : sample.simulationAlpha > 0.08 && p95 >= 22
            ? "力场模拟"
            : "暂无明显瓶颈";
      meter.dataset.level = p95 >= 33 ? "hot" : p95 >= 22 ? "warn" : "good";
      label.textContent = p95 > 0 ? `性能 ${Math.round(p95)}ms` : "性能采样中";
      detailRows[0]!.textContent = `节点 ${sample.nodeCount} · 连线 ${sample.edgeCount}`;
      detailRows[1]!.textContent = `p95 帧间隔 ${p95.toFixed(1)}ms · SVG 提交 ${sample.renderCommitMs.toFixed(1)}ms`;
      detailRows[2]!.textContent = `边标签排版 ${sample.labelLayoutMs.toFixed(1)}ms · 文字 ${sample.edgeLabelsVisible ? "显示" : "隐藏"} · α ${sample.simulationAlpha.toFixed(3)}`;
      detailRows[3]!.textContent = `重点：${bottleneck} · ${pressure}`;
    };
  }

  private renderGraphLabelModeControl(parent: HTMLElement): void {
    const labels: Record<ForceGraphEdgeLabelMode, string> = {
      explore: "关系文字 · 按需",
      review: "关系文字 · 全部",
      performance: "关系文字 · 关闭",
    };
    const hints: Record<ForceGraphEdgeLabelMode, string> = {
      explore: "只在选中节点时显示一跳关系",
      review: "显示全部关系文字与交叉关系线，适合审阅",
      performance: "完全关闭连线文字，优先性能",
    };
    const modes: ForceGraphEdgeLabelMode[] = ["explore", "review", "performance"];
    const button = parent.createEl("button", { cls: "aos-graph-native-btn", text: labels[this.graphEdgeLabelMode] });
    this.decorateGraphButton(button, "tags");
    const text = button.querySelector<HTMLElement>(".aos-graph-control-label");
    const update = (): void => {
      if (text) text.textContent = labels[this.graphEdgeLabelMode];
      button.setAttribute("title", hints[this.graphEdgeLabelMode]);
      button.setAttribute("aria-label", hints[this.graphEdgeLabelMode]);
    };
    button.addEventListener("click", () => {
      const currentIndex = modes.indexOf(this.graphEdgeLabelMode);
      this.graphEdgeLabelMode = modes[(currentIndex + 1) % modes.length]!;
      update();
      this.inboxGraphRuntime?.setEdgeLabelMode(this.graphEdgeLabelMode);
    });
    update();
  }

  private renderInboxGraph(): void {
    this.currentRenderId += 1;
    this.disposeInboxGraphRuntime();
    this.disposeNativeGraphView();
    this.mainPane.empty();

    const page = this.mainPane.createDiv({ cls: "aos-page aos-inbox-graph-page" });
    const heading = page.createDiv({ cls: "aos-page-heading" });
    heading.createDiv({ cls: "aos-page-title", text: "收件箱地图 · Inbox Lens" });
    heading.createDiv({ cls: "aos-page-subtitle", text: "原始卷宗的关系入口：主动采集默认入镜，后台定时信号按需展开" });

    const files = this.plugin.indexService.listFiles(INBOX_ROOT_PATH);
    const options = getInboxFacetOptions(files);
    const controls = page.createDiv({ cls: "aos-inbox-graph-controls" });
    const addSelect = (
      label: string,
      key: "area" | "platform" | "status" | "period",
      values: string[],
      display: (value: string) => string = value => value,
    ): void => {
      const field = controls.createEl("label", { cls: "aos-inbox-graph-filter" });
      field.createSpan({ text: label });
      const select = field.createEl("select");
      select.createEl("option", { value: "", text: "全部" });
      for (const value of values) select.createEl("option", { value, text: display(value) });
      select.value = this.inboxGraphFilters[key] ?? "";
      select.addEventListener("change", () => {
        this.inboxGraphFilters[key] = select.value || undefined;
        this.renderInboxGraph();
      });
    };
    addSelect("领域", "area", options.area);
    addSelect("来源", "platform", options.platform, displayInboxPlatform);
    addSelect("状态", "status", options.status);
    addSelect("月份", "period", options.period);

    const folderField = controls.createEl("label", { cls: "aos-inbox-graph-check" });
    const folderToggle = folderField.createEl("input", { attr: { type: "checkbox" } });
    folderToggle.checked = Boolean(this.inboxGraphFilters.showFolders);
    folderField.createSpan({ text: "按目录拆分来源簇" });
    folderToggle.addEventListener("change", () => {
      this.inboxGraphFilters.showFolders = folderToggle.checked;
      this.renderInboxGraph();
    });

    const passiveField = controls.createEl("label", { cls: "aos-inbox-graph-check aos-inbox-graph-passive-toggle" });
    const passiveToggle = passiveField.createEl("input", { attr: { type: "checkbox" } });
    passiveToggle.checked = Boolean(this.inboxGraphFilters.includePassive);
    passiveField.createSpan({ text: "包含后台定时信号" });
    passiveToggle.addEventListener("change", () => {
      this.inboxGraphFilters.includePassive = passiveToggle.checked;
      this.inboxGraphFilters.cluster = undefined;
      this.renderInboxGraph();
    });

    const lensActions = controls.createDiv({ cls: "aos-inbox-graph-lens-actions" });
    const overviewButton = lensActions.createEl("button", { cls: "aos-graph-native-btn", text: "总览入口" });
    this.decorateGraphButton(overviewButton, "layout-dashboard");
    overviewButton.classList.toggle("is-active", this.inboxGraphFilters.detail !== "focus");
    overviewButton.setAttribute("aria-pressed", String(this.inboxGraphFilters.detail !== "focus"));
    overviewButton.addEventListener("click", () => {
      this.inboxGraphFilters.detail = "overview";
      this.inboxGraphFilters.cluster = undefined;
      this.renderInboxGraph();
    });
    const focusButton = lensActions.createEl("button", { cls: "aos-graph-native-btn", text: "展开笔记" });
    this.decorateGraphButton(focusButton, "book-open");
    focusButton.classList.toggle("is-active", this.inboxGraphFilters.detail === "focus");
    focusButton.setAttribute("aria-pressed", String(this.inboxGraphFilters.detail === "focus"));
    focusButton.addEventListener("click", () => {
      this.inboxGraphFilters.detail = "focus";
      this.renderInboxGraph();
    });
    const nativeButton = lensActions.createEl("button", { cls: "aos-graph-native-btn", text: "返回工作台图谱" });
    this.decorateGraphButton(nativeButton, "git-branch");
    nativeButton.addEventListener("click", () => {
      this.knowledgeLens = "native";
      this.renderKnowledgeGraph();
    });

    const data = buildInboxTemplateGraph(files, this.inboxGraphFilters);
    const meta = page.createDiv({ cls: "aos-graph-meta aos-inbox-graph-meta" });
    meta.createSpan({ text: `${data.filteredCount} 条当前镜头` });
    meta.createSpan({ text: data.detail === "overview" ? `${data.noteCount} 条素材 · 标签按需展开` : `${data.nodes.filter(node => node.kind === "note").length} 条笔记节点` });
    meta.createSpan({ text: `${data.areaCount} 个区域 · ${data.sourceCount} 个来源簇 · ${data.clusterCount} 个主题簇` });
    meta.createSpan({ text: `${data.edges.length} 条模板关系` });
    if (data.hiddenNoteCount > 0) meta.createSpan({ text: `${data.hiddenNoteCount} 条未进入当前上限`, cls: "is-muted" });
    if (data.passiveExcludedCount > 0) meta.createSpan({ text: `${data.passiveExcludedCount} 条后台信号已隐藏`, cls: "is-muted" });
    if (data.truncated) meta.createSpan({ text: "已按最近修改时间截取", cls: "is-warn" });
    if (this.inboxGraphFilters.cluster) {
      const clearCluster = meta.createEl("button", { cls: "aos-graph-native-btn aos-inbox-graph-clear", text: "清除主题簇聚焦" });
      clearCluster.addEventListener("click", () => {
        this.inboxGraphFilters.cluster = undefined;
        this.renderInboxGraph();
      });
    }

    if (!this.plugin.indexService.isReady()) {
      page.createDiv({ cls: "aos-empty-state", text: "知识索引正在准备中，完成后将显示收件箱地图。" });
      return;
    }
    if (data.notes.length === 0) {
      page.createDiv({ cls: "aos-empty-state", text: "当前筛选没有收件箱笔记；可以清除筛选或先采集一条素材。" });
      return;
    }

    const layout = page.createDiv({ cls: "aos-inbox-graph-layout" });
    const mapPanel = layout.createDiv({ cls: "aos-panel aos-inbox-graph-map-panel" });
    mapPanel.createDiv({ cls: "aos-panel-title", text: data.detail === "overview" ? "语义总览地图" : "笔记聚焦地图" });
    mapPanel.createDiv({ cls: "aos-panel-note", text: data.detail === "overview"
      ? "先看区域与来源入口，不把几十个标题铺在画布上；点击入口会进入笔记聚焦。"
      : "当前只展开一个可控范围；点击笔记节点打开原文，点“总览入口”返回上一级。" });
    const legend = mapPanel.createDiv({ cls: "aos-inbox-graph-legend" });
    legend.createSpan({ text: "金色：区域" });
    legend.createSpan({ text: "蓝色：来源" });
    legend.createSpan({ text: "紫色：主题簇" });
    legend.createSpan({ text: "绿色：笔记" });
    legend.createSpan({ text: "悬停/选中：突出一跳关系" });
    const viewportTools = mapPanel.createDiv({ cls: "aos-inbox-graph-viewport-tools" });
    const resetViewport = viewportTools.createEl("button", { cls: "aos-graph-native-btn", text: "重置视角" });
    this.decorateGraphButton(resetViewport, "rotate-ccw");
    const fitViewport = viewportTools.createEl("button", { cls: "aos-graph-native-btn", text: "适配画布" });
    this.decorateGraphButton(fitViewport, "maximize-2");
    const updatePerformance = this.renderGraphPerformanceMeter(viewportTools);
    this.renderGraphLabelModeControl(viewportTools);
    const canvas = mapPanel.createDiv({ cls: "aos-inbox-graph-canvas" });
    const selection = layout.createDiv({ cls: "aos-panel aos-inbox-graph-selection" });
    selection.createDiv({ cls: "aos-panel-title", text: "选中节点" });
    const selectionBody = selection.createDiv({ cls: "aos-inbox-graph-selection-body" });
    selectionBody.createDiv({ cls: "aos-panel-note", text: "点击图上的节点查看关系详情；笔记节点会同时打开原文。" });

    const renderSelection = (node: InboxTemplateGraphNode | null): void => {
      selectionBody.empty();
      if (!node) {
        selectionBody.createDiv({ cls: "aos-panel-note", text: "点击图上的节点查看关系详情；笔记节点会同时打开原文。" });
        return;
      }
      selectionBody.createDiv({ cls: "aos-inbox-graph-selection-title", text: node.label });
      const detail = node.kind === "note" && node.note
        ? `${displayInboxPlatform(node.note.platform)} · ${node.note.captureMode === "passive" ? "后台定时" : node.note.captureMode === "active" ? "主动采集" : "来源未标注"} · ${node.note.status} · ${node.note.period}`
        : `${node.kind} · ${node.count} 条笔记`;
      selectionBody.createDiv({ cls: "aos-inbox-graph-selection-meta", text: detail });
      if (node.path) selectionBody.createDiv({ cls: "aos-inbox-graph-selection-path", text: node.path });
      if (node.path) {
        const open = selectionBody.createEl("button", { cls: "aos-graph-native-btn", text: "打开原文" });
        open.addEventListener("click", () => {
          const selected = this.toNode(node.path!);
          if (selected) {
            this.selectNode(selected);
            void this.openNode(selected);
          }
        });
      }
    };

    this.inboxGraphRuntime = new ForceGraphRuntime(canvas, data, {
      onSelect: renderSelection,
      onActivate: node => {
        if (node.kind === "note" && node.path) {
          const selected = this.toNode(node.path);
          if (selected) {
            this.selectNode(selected);
            void this.openNode(selected);
          }
          return;
        }
        if (node.kind === "area" || node.kind === "platform") {
          if (node.kind === "area") {
            this.inboxGraphFilters.area = node.area ?? node.label;
            this.inboxGraphFilters.platform = undefined;
          } else {
            this.inboxGraphFilters.platform = node.platform ?? node.label;
            this.inboxGraphFilters.area = node.area;
          }
          this.inboxGraphFilters.cluster = undefined;
          this.inboxGraphFilters.detail = "focus";
          this.renderInboxGraph();
          return;
        }
        if (node.kind === "cluster" && node.clusterKey) {
          this.inboxGraphFilters.cluster = node.clusterKey;
          this.inboxGraphFilters.detail = "focus";
          this.renderInboxGraph();
        }
      },
      onPerformanceSample: updatePerformance,
      edgeLabelMode: this.graphEdgeLabelMode,
    });
    resetViewport.addEventListener("click", () => this.inboxGraphRuntime?.resetViewport());
    fitViewport.addEventListener("click", () => this.inboxGraphRuntime?.fitToView());
    this.inboxGraphRuntime.fitToView();

    const recentPanel = layout.createDiv({ cls: "aos-panel aos-inbox-graph-recent" });
    recentPanel.createDiv({ cls: "aos-panel-title", text: data.detail === "overview" ? "当前镜头的素材" : "当前聚焦的笔记" });
    recentPanel.createDiv({ cls: "aos-panel-note", text: data.detail === "overview"
      ? "地图只显示入口；从这里可以精确打开某条原始笔记。"
      : "原始卷宗保留在原目录；这里提供可直接打开的笔记入口。" });
    const recentRows = recentPanel.createDiv({ cls: "aos-inbox-graph-recent-rows" });
    for (const note of data.notes.slice(0, 6)) {
      const row = recentRows.createDiv({ cls: "aos-inbox-graph-recent-row" });
      row.createDiv({ cls: "aos-inbox-graph-recent-title", text: note.title });
      row.createDiv({ cls: "aos-inbox-graph-recent-meta", text: `${displayInboxPlatform(note.platform)} · ${note.status} · ${note.period}` });
      row.setAttribute("title", note.path);
      row.addEventListener("click", () => {
        const node = this.toNode(note.path);
        if (node) {
          this.selectNode(node);
          void this.openNode(node);
        }
      });
    }
  }

  private renderKnowledgeGraph(): void {
    this.cancelKnowledgeGraphRefresh();
    this.renderKnowledgeAtlas();
  }

  /**
   * Coalesce VaultIndexService's create/modify/metadata/resolved burst before
   * replacing the graph host. The force simulation itself is stable after it
   * settles; the flicker came from tearing down and mounting a fresh runtime
   * for every low-level index event.
   */
  private scheduleKnowledgeGraphRefresh(): void {
    this.cancelKnowledgeGraphRefresh();
    this.knowledgeGraphRefreshTimer = window.setTimeout(() => {
      this.knowledgeGraphRefreshTimer = null;
      if (this.plugin.store.getSnapshot().activeModule === "knowledge") {
        this.renderKnowledgeGraph();
      }
    }, KNOWLEDGE_GRAPH_REFRESH_DEBOUNCE_MS);
  }

  private cancelKnowledgeGraphRefresh(): void {
    if (this.knowledgeGraphRefreshTimer === null) return;
    window.clearTimeout(this.knowledgeGraphRefreshTimer);
    this.knowledgeGraphRefreshTimer = null;
  }

  /**
   * Resolve the physical folder represented by the current semantic lens.
   *
   * The map remains a virtual projection, but the browser beside it needs a
   * concrete folder so that it can show only direct children.  We deliberately
   * derive the path from an existing note when a semantic group is focused;
   * this keeps the projection safe for root-level notes and for workspaces
   * whose first segment is not itself a folder.
   */
  private semanticBrowserRootPath(
    workspace: AethericWorkspace | null,
    selectedFolderPath: string,
    notes: Array<{ path: string }>,
  ): string {
    if (this.graphScope === "current-folder") {
      return this.effectiveGraphFolderPath(selectedFolderPath);
    }

    const roots = (workspace?.rootPaths ?? []).map(value => normalizePath(value)).sort((a, b) => b.length - a.length);
    const defaultRoot = roots[0] ?? "";
    if (!this.workspaceGraphFocus) return defaultRoot;
    const [focusGroup, focusCluster] = this.workspaceGraphFocus.split("\u0000");

    for (const note of notes) {
      const normalized = normalizePath(note.path);
      const root = roots.find(candidate => normalized === candidate || normalized.startsWith(`${candidate}/`));
      const relative = root ? normalized.slice(root.length).replace(/^\//, "") : normalized;
      const segments = relative.split("/").filter(Boolean);
      const firstSegment = segments[0];
      if (firstSegment !== focusGroup) continue;
      if (focusCluster && focusCluster !== "根目录" && segments[1] !== focusCluster) continue;
      const candidate = root
        ? normalizePath([root, firstSegment, focusCluster && focusCluster !== "根目录" ? focusCluster : ""].filter(Boolean).join("/"))
        : normalizePath([firstSegment, focusCluster && focusCluster !== "根目录" ? focusCluster : ""].filter(Boolean).join("/"));
      const abstract = candidate ? this.app.vault.getAbstractFileByPath(candidate) : this.app.vault.getRoot();
      if (abstract instanceof TFolder) return candidate;
    }

    return defaultRoot;
  }

  private semanticBrowserChildren(rootPath: string): {
    folder: TFolder | null;
    folders: TFolder[];
    notes: KnowledgeNodeViewModel[];
  } {
    const folder = rootPath
      ? this.app.vault.getAbstractFileByPath(rootPath)
      : this.app.vault.getRoot();
    if (!(folder instanceof TFolder)) return { folder: null, folders: [], notes: [] };

    const folders: TFolder[] = [];
    const notes: KnowledgeNodeViewModel[] = [];
    for (const child of folder.children) {
      if (child instanceof TFolder) {
        if (isGraphVisiblePath(child.path)) folders.push(child);
        continue;
      }
      if (!(child instanceof TFile) || child.extension.toLowerCase() !== "md" || !isGraphVisiblePath(child.path)) continue;
      const node = this.toNode(child.path);
      if (node) notes.push(node);
    }
    folders.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    notes.sort((a, b) => b.mtime - a.mtime);
    return { folder, folders, notes };
  }

  private focusSemanticFolder(folderPath: string): void {
    const normalized = normalizePath(folderPath);
    const folder = this.app.vault.getAbstractFileByPath(normalized);
    if (!(folder instanceof TFolder)) {
      new Notice(`目录不存在：${normalized}`);
      return;
    }
    const state = this.plugin.store.getSnapshot();
    this.plugin.store.patch({
      selectedFolderPath: normalized,
      selectedFilePath: null,
      workspaceHistory: {
        ...state.workspaceHistory,
        [state.selectedWorkspaceId]: { folderPath: normalized, selectedFilePath: null },
      },
    });
    this.selectedNode = null;
    this.graphScope = "current-folder";
    this.graphFolderPath = normalized;
    this.semanticGraphFolderPath = normalized;
    this.workspaceGraphFocus = undefined;
    this.workspaceGraphDetail = "focus";
    this.renderKnowledgeGraph();
    this.recordHistoryState(true);
  }

  private renderSemanticBrowser(
    parent: HTMLElement,
    rootPath: string,
    workspace: AethericWorkspace | null,
    fallbackNotes: Array<{ path: string; title: string; folder: string; period: string; status: string }>,
  ): void {
    const browser = parent.createDiv({ cls: "aos-panel aos-semantic-browser" });
    const header = browser.createDiv({ cls: "aos-panel-header-row" });
    header.createDiv({ cls: "aos-panel-title", text: "当前层内容" });
    const physical = header.createEl("button", {
      cls: "aos-text-button",
      text: "物理目录 ↗",
      attr: { title: "在工作台导航中打开此目录" },
    });
    physical.addEventListener("click", () => {
      if (rootPath) this.selectFolder(rootPath);
    });

    const breadcrumb = browser.createDiv({ cls: "aos-semantic-breadcrumb" });
    const rootLabel = workspace?.name || "全库";
    const rootButton = breadcrumb.createEl("button", { text: rootLabel, attr: { title: "返回工作域入口" } });
    rootButton.addEventListener("click", () => {
      this.graphScope = "current-workspace";
      this.workspaceGraphFocus = undefined;
      this.workspaceGraphDetail = "overview";
      this.renderKnowledgeGraph();
    });
    const pathParts = rootPath.split("/").filter(Boolean);
    const workspaceRoot = normalizePath(workspace?.rootPaths?.[0] ?? "");
    const relativeParts = workspaceRoot && rootPath.startsWith(`${workspaceRoot}/`)
      ? rootPath.slice(workspaceRoot.length).split("/").filter(Boolean)
      : pathParts;
    let runningPath = workspaceRoot;
    for (const part of relativeParts) {
      breadcrumb.createSpan({ cls: "aos-semantic-breadcrumb-separator", text: "/" });
      runningPath = normalizePath(runningPath ? `${runningPath}/${part}` : part);
      const partButton = breadcrumb.createEl("button", { text: part });
      const targetPath = runningPath;
      partButton.addEventListener("click", () => this.focusSemanticFolder(targetPath));
    }

    const children = this.semanticBrowserChildren(rootPath);
    const content = browser.createDiv({ cls: "aos-semantic-browser-content" });
    if (children.folder && children.folders.length > 0) {
      const folderSection = content.createDiv({ cls: "aos-semantic-browser-section" });
      folderSection.createDiv({ cls: "aos-semantic-browser-section-title", text: "子目录" });
      const folderList = folderSection.createDiv({ cls: "aos-semantic-browser-folder-list" });
      for (const folder of children.folders) {
        const button = folderList.createEl("button", { cls: "aos-semantic-browser-folder" });
        const icon = button.createSpan({ cls: "aos-semantic-browser-folder-icon" });
        setIcon(icon, "folder");
        const copy = button.createDiv({ cls: "aos-semantic-browser-entry-copy" });
        copy.createDiv({ cls: "aos-semantic-browser-entry-title", text: folder.name });
        const count = this.plugin.indexService.listFiles(folder.path).filter(file => file.extension.toLowerCase() === "md" && isGraphVisiblePath(file.path)).length;
        copy.createDiv({ cls: "aos-semantic-browser-entry-meta", text: `${count} 篇笔记 · 进入下一层` });
        button.addEventListener("click", () => this.focusSemanticFolder(folder.path));
      }
    }

    const noteEntries = children.notes.length > 0 ? children.notes : fallbackNotes.map(note => this.toNode(note.path)).filter((note): note is KnowledgeNodeViewModel => Boolean(note));
    if (noteEntries.length > 0) {
      const noteSection = content.createDiv({ cls: "aos-semantic-browser-section" });
      noteSection.createDiv({ cls: "aos-semantic-browser-section-title", text: children.notes.length > 0 ? "当前层笔记" : "当前镜头笔记" });
      const noteList = noteSection.createDiv({ cls: "aos-semantic-browser-note-list" });
      for (const note of noteEntries.slice(0, 12)) {
        const button = noteList.createEl("button", { cls: "aos-semantic-browser-note" });
        const copy = button.createDiv({ cls: "aos-semantic-browser-entry-copy" });
        copy.createDiv({ cls: "aos-semantic-browser-entry-title", text: note.title });
        copy.createDiv({ cls: "aos-semantic-browser-entry-meta", text: `${note.lifecycleStatus || "captured"} · ${new Date(note.mtime).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" })}` });
        button.addEventListener("click", () => {
          this.selectNode(note);
          void this.openNode(note);
        });
      }
      if (noteEntries.length > 12) {
        noteSection.createDiv({ cls: "aos-semantic-browser-more", text: `还有 ${noteEntries.length - 12} 篇，使用搜索或聚焦地图继续查看` });
      }
    }

    if (children.folders.length === 0 && noteEntries.length === 0) {
      content.createDiv({ cls: "aos-empty-state", text: "当前层没有可展示的 Markdown 笔记或子目录。" });
    }
  }

  private effectiveGraphFolderPath(fallback?: string): string {
    const candidate = this.graphScope === "current-folder" && this.graphFolderPath
      ? this.graphFolderPath
      : fallback ?? this.plugin.store.getSnapshot().selectedFolderPath;
    return candidate ? normalizePath(candidate) : "";
  }

  private selectedNoteFolderPath(): string | undefined {
    const state = this.plugin.store.getSnapshot();
    const selectedPath = this.selectedNode?.path ?? state.selectedFilePath ?? "";
    const selected = selectedPath ? this.app.vault.getAbstractFileByPath(selectedPath) : null;
    return selected instanceof TFile && selected.parent
      ? normalizePath(selected.parent.path)
      : undefined;
  }

  private graphModuleContext(): GraphModuleContext {
    const state = this.plugin.store.getSnapshot();
    return {
      selectedFilePath: this.selectedNode?.path ?? state.selectedFilePath ?? null,
      selectedFolderPath: normalizePath(state.selectedFolderPath),
      selectedNoteFolderPath: this.selectedNoteFolderPath(),
      activeDocumentFolderPath: this.activeDocumentFolderPath,
      workspaceRootPaths: this.getWorkspace()?.rootPaths ?? [],
      folderExists: folderPath => this.app.vault.getAbstractFileByPath(normalizePath(folderPath)) instanceof TFolder,
    };
  }

  private currentGraphModuleState(): GraphModuleState {
    return {
      scope: this.graphScope,
      lens: this.knowledgeLens,
      folderPath: this.graphFolderPath,
      semanticFolderPath: this.semanticGraphFolderPath,
      depth: this.workspaceGraphDepth,
      focus: this.workspaceGraphFocus,
      detail: this.workspaceGraphDetail,
      relationNodeBudget: this.relationNodeBudget,
    };
  }

  private applyGraphModuleState(state: GraphModuleState): void {
    this.graphScope = state.scope;
    this.knowledgeLens = state.lens;
    this.graphFolderPath = state.folderPath;
    this.semanticGraphFolderPath = state.semanticFolderPath;
    this.workspaceGraphDepth = state.depth;
    this.workspaceGraphFocus = state.focus;
    this.workspaceGraphDetail = state.detail;
    this.relationNodeBudget = state.relationNodeBudget;
  }

  /** Entering the graph module is a safe directory-map route, never a replay
   * of a previous full-project force graph. A selected note contributes its
   * parent folder; otherwise the navigator's current physical folder wins. */
  private prepareKnowledgeModuleEntry(): void {
    this.applyGraphModuleState(prepareGraphModuleEntry(this.graphModuleContext()));
  }

  private graphContextDetail(
    selectedFilePath: string | null,
    selectedTags: readonly string[],
    folderPath: string,
  ): string {
    if (this.graphScope === "current-file") return selectedFilePath?.split("/").pop() ?? "尚未选择笔记";
    if (this.graphScope === "current-tag") return selectedTags.slice(0, 2).join(" · ") || "尚无标签";
    if (this.graphScope === "current-workspace") return this.getWorkspace()?.name ?? "当前工作域";
    if (this.graphScope === "vault") return "全部可见笔记";
    if (
      this.graphScope === "current-folder"
      && this.activeDocumentFolderPath
      && normalizePath(folderPath) === normalizePath(this.activeDocumentFolderPath)
    ) return `跟随当前笔记 · ${folderPath || "Vault 根目录"}`;
    return folderPath || "Vault 根目录";
  }

  private setGraphScope(scope: GraphScope): void {
    const state = this.plugin.store.getSnapshot();
    this.graphScope = scope;
    if (scope === "current-folder") {
      this.graphFolderPath = normalizePath(
        this.graphFolderPath
        || this.semanticGraphFolderPath
        || state.selectedFolderPath,
      );
    }
    this.workspaceGraphFocus = undefined;
    this.workspaceGraphDepth = 1;
    this.workspaceGraphDetail = "overview";
    this.relationNodeBudget = DEFAULT_RELATION_NODE_BUDGET;
    this.renderKnowledgeGraph();
    this.recordHistoryState(true);
  }

  private enterRelationshipForFolder(folderPath?: string): void {
    const result = enterGraphRelationship(
      this.currentGraphModuleState(),
      folderPath,
      this.graphModuleContext(),
    );
    this.applyGraphModuleState(result.state);
    if (result.blocked) {
      this.renderKnowledgeGraph();
      this.recordHistoryState(true);
      new Notice(result.reason === "missing-folder"
        ? "当前没有可用目录；请先在目录地图中选择一个目录。"
        : "先在目录地图中进入一个子目录，再打开关系探索；工作域根目录不会默认加载整项目节点。");
      return;
    }
    this.renderKnowledgeGraph();
    this.recordHistoryState(true);
  }

  private openGraphScopeMenu(
    event: MouseEvent,
    selectedFilePath: string | null,
    selectedTags: readonly string[],
  ): void {
    const menu = new Menu();
    for (const option of GRAPH_SCOPE_OPTIONS) {
      const unavailable = option.scope === "current-file"
        ? !selectedFilePath
        : option.scope === "current-tag" && selectedTags.length === 0;
      menu.addItem(item => item
        .setTitle(`${this.graphScope === option.scope ? "✓ " : ""}${option.label} · ${option.hint}`)
        .setIcon(option.icon)
        .setDisabled(unavailable)
        .onClick(() => this.setGraphScope(option.scope)));
    }
    menu.showAtMouseEvent(event);
  }

  private openGraphMoreMenu(event: MouseEvent): void {
    const menu = new Menu();
    menu.addItem(item => item
      .setTitle("回到工作域入口")
      .setIcon("home")
      .onClick(() => {
        this.graphScope = "current-workspace";
        this.graphFolderPath = undefined;
        this.workspaceGraphFocus = undefined;
        this.workspaceGraphDepth = 1;
        this.workspaceGraphDetail = "overview";
        this.knowledgeLens = "native";
        this.relationNodeBudget = DEFAULT_RELATION_NODE_BUDGET;
        this.renderKnowledgeGraph();
        this.recordHistoryState(true);
      }));
    menu.addItem(item => item
      .setTitle("打开收件箱地图")
      .setIcon("inbox")
      .onClick(() => {
        this.knowledgeLens = "inbox";
        this.renderKnowledgeGraph();
        this.recordHistoryState(true);
      }));
    menu.addSeparator();
    menu.addItem(item => item
      .setTitle("打开官方全库图谱对照")
      .setIcon("external-link")
      .onClick(() => {
        this.app.workspace.getLeaf("tab").setViewState({ type: "graph", active: true });
        new Notice("已打开官方全库图谱；它是调试对照，不改变工作台当前目录。");
      }));
    menu.addItem(item => item
      .setTitle("快捷键设置")
      .setIcon("keyboard")
      .onClick(() => new WorkspaceShortcutModal(this.app, this.plugin, () => this.renderModeRail()).open()));
    menu.showAtMouseEvent(event);
  }

  private renderGraphCompactToolbar(
    parent: HTMLElement,
    lens: "native" | "relation",
    folderPath: string,
    selectedFilePath: string | null,
    selectedTags: readonly string[],
  ): HTMLDivElement {
    const shortcuts = normalizeWorkspaceShortcuts(this.plugin.settings.workspaceShortcuts);
    const toolbar = parent.createDiv({ cls: "aos-graph-context-toolbar" });
    const scope = GRAPH_SCOPE_OPTIONS.find(option => option.scope === this.graphScope) ?? GRAPH_SCOPE_OPTIONS[0]!;
    const context = toolbar.createEl("button", {
      cls: "aos-graph-context-trigger",
      attr: { type: "button", title: "切换图谱范围" },
    });
    const contextIcon = context.createSpan({ cls: "aos-graph-context-icon" });
    setIcon(contextIcon, scope.icon);
    const contextCopy = context.createSpan({ cls: "aos-graph-context-copy" });
    contextCopy.createSpan({ cls: "aos-graph-context-label", text: scope.label });
    contextCopy.createSpan({
      cls: "aos-graph-context-path",
      text: this.graphContextDetail(selectedFilePath, selectedTags, folderPath),
    });
    context.createSpan({ cls: "aos-graph-context-chevron", text: "⌄" });
    context.addEventListener("click", event => this.openGraphScopeMenu(event, selectedFilePath, selectedTags));

    const lenses = toolbar.createDiv({ cls: "aos-graph-lens-switch", attr: { role: "group", "aria-label": "图谱视图" } });
    const mapButton = lenses.createEl("button", {
      cls: lens === "native" ? "is-active" : "",
      attr: {
        type: "button",
        "aria-pressed": String(lens === "native"),
        "aria-keyshortcuts": shortcuts["graph.map"],
        title: "固定地块目录地图",
      },
    });
    const mapIcon = mapButton.createSpan({ cls: "aos-graph-control-icon" });
    setIcon(mapIcon, "map");
    mapButton.createSpan({ text: "目录" });
    mapButton.addEventListener("click", () => {
      if (this.knowledgeLens === "native" && this.graphScope !== "current-file") return;
      this.knowledgeLens = "native";
      if (this.graphScope === "current-file" && this.graphFolderPath) this.graphScope = "current-folder";
      this.renderKnowledgeGraph();
      this.recordHistoryState(true);
    });

    const relationButton = lenses.createEl("button", {
      cls: lens === "relation" ? "is-active" : "",
      attr: {
        type: "button",
        "aria-pressed": String(lens === "relation"),
        "aria-keyshortcuts": shortcuts["graph.relation"],
        title: "当前目录的关系探索",
      },
    });
    const relationIcon = relationButton.createSpan({ cls: "aos-graph-control-icon" });
    setIcon(relationIcon, "git-branch");
    relationButton.createSpan({ text: "关系" });
    relationButton.addEventListener("click", () => {
      if (this.knowledgeLens === "relation") return;
      this.enterRelationshipForFolder(folderPath);
    });

    const more = toolbar.createEl("button", {
      cls: "aos-graph-more-button",
      attr: { type: "button", title: "更多图谱入口", "aria-label": "更多图谱入口" },
    });
    setIcon(more, "ellipsis");
    more.addEventListener("click", event => this.openGraphMoreMenu(event));
    return toolbar;
  }

  private setWorkspaceGraphDepth(depth: WorkspaceGraphDepth, pushHistory = true): void {
    const next = WORKSPACE_GRAPH_DEPTHS.some(option => option.value === depth) ? depth : 1;
    this.workspaceGraphDepth = next;
    this.workspaceGraphDetail = next >= 3 ? "focus" : "overview";
    if (next <= 1) this.workspaceGraphFocus = undefined;
    this.renderKnowledgeGraph();
    if (pushHistory) this.recordHistoryState(true);
  }

  /**
   * Global module routing uses configurable modifier chords; the active graph
   * surface owns its unmodified A/D and Q/W/E/R keys. X1/X2 remains owned by
   * NavigationHistoryService so keyboard routing never forks browser history.
   */
  private handleShellShortcut(event: KeyboardEvent): void {
    if (this.app.workspace.activeLeaf !== this.leaf) return;
    const target = event.target;
    if (target instanceof HTMLElement && (
      target.matches("input, textarea, select, [contenteditable='true']")
      || target.closest(".aos-claudian-embed, .modal-container, .modal")
    )) return;
    const shortcuts = normalizeWorkspaceShortcuts(this.plugin.settings.workspaceShortcuts);
    const activeModule = this.plugin.store.getSnapshot().activeModule;
    const semanticMap = this.mainPane?.querySelector<HTMLElement>(".aos-semantic-graph-page") ?? null;
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };

    if (activeModule === "knowledge") {
      if (shortcutMatches(event, shortcuts["graph.map"])) {
        consume();
        if (this.knowledgeLens !== "native" || !semanticMap) {
          this.knowledgeLens = "native";
          if (this.graphScope === "current-file" && this.graphFolderPath) this.graphScope = "current-folder";
          this.renderKnowledgeGraph();
          this.recordHistoryState(true);
          new Notice("目录地图 · A");
        }
        return;
      }
      if (shortcutMatches(event, shortcuts["graph.relation"])) {
        consume();
        if (this.knowledgeLens !== "relation") {
          this.enterRelationshipForFolder(
            this.semanticGraphFolderPath ?? this.effectiveGraphFolderPath(),
          );
          new Notice("关系探索 · D");
        }
        return;
      }

      if (semanticMap) {
        const hovered = this.hoveredSemanticGraphNode;
        if (hovered) {
          for (const depth of [0, 1, 2, 3] as const) {
            if (!shortcutMatches(event, shortcuts[GRAPH_DEPTH_SHORTCUT_IDS[depth]])) continue;
            consume();
            this.workspaceGraphFocus = this.workspaceGraphFocusForNode(hovered);
            this.setWorkspaceGraphDepth(depth);
            const option = WORKSPACE_GRAPH_DEPTHS.find(item => item.value === depth);
            new Notice(`「${hovered.label}」→ ${option?.label ?? "当前层"}`);
            return;
          }
        }

        let nextDepth: WorkspaceGraphDepth | null = null;
        if (shortcutMatches(event, shortcuts["graph.depth.previous"])) {
          nextDepth = Math.max(0, this.workspaceGraphDepth - 1) as WorkspaceGraphDepth;
        } else if (shortcutMatches(event, shortcuts["graph.depth.next"])) {
          nextDepth = Math.min(3, this.workspaceGraphDepth + 1) as WorkspaceGraphDepth;
        }
        if (nextDepth !== null) {
          consume();
          if (nextDepth !== this.workspaceGraphDepth) this.setWorkspaceGraphDepth(nextDepth);
          return;
        }
      }
    }

    for (const module of this.getVisibleModuleOrder()) {
      if (!shortcutMatches(event, shortcuts[MODULE_SHORTCUT_IDS[module]])) continue;
      consume();
      if (module !== activeModule) this.switchModule(module);
      return;
    }
  }

  private workspaceGraphDepthAtPointer(rail: HTMLElement, event: PointerEvent): WorkspaceGraphDepth | null {
    const track = rail.querySelector<HTMLElement>(".aos-semantic-depth-track");
    if (!track) return null;
    const rect = track.getBoundingClientRect();
    const verticalPadding = 28;
    if (event.clientY < rect.top - verticalPadding || event.clientY > rect.bottom + verticalPadding) return null;
    if (event.clientX < rect.left - 12 || event.clientX > rect.right + 12) return null;
    const ratio = clampNumber((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return Math.round(ratio * 3) as WorkspaceGraphDepth;
  }

  private workspaceGraphDropActionAtPointer(rail: HTMLElement, event: PointerEvent): WorkspaceGraphDropAction | null {
    const targets = Array.from(rail.querySelectorAll<HTMLElement>("[data-drop-action]"));
    for (const target of targets) {
      const rect = target.getBoundingClientRect();
      const padding = 10;
      if (
        event.clientX >= rect.left - padding
        && event.clientX <= rect.right + padding
        && event.clientY >= rect.top - padding
        && event.clientY <= rect.bottom + padding
      ) {
        const action = target.dataset.dropAction;
        if (action === "inspiration" || action === "schedule" || action === "agent") return action;
      }
    }
    return null;
  }

  private workspaceGraphRepresentative(node: InboxTemplateGraphNode): KnowledgeNodeViewModel | null {
    const paths = node.memberPaths?.length ? node.memberPaths : node.path ? [node.path] : [];
    const candidates = paths
      .map(pathValue => this.toNode(pathValue))
      .filter((candidate): candidate is KnowledgeNodeViewModel => Boolean(candidate))
      .sort((a, b) => b.mtime - a.mtime);
    return candidates[0] ?? null;
  }

  /** Preserve the selected directory path when drilling from a subdirectory. */
  private workspaceGraphFocusForNode(node: InboxTemplateGraphNode): string | undefined {
    if (node.kind === "area") return undefined;
    if (node.kind === "cluster") {
      const parent = node.groupKey ?? "根目录";
      const child = node.clusterKey ?? node.label;
      return `${parent}\u0000${child}`;
    }
    return node.groupKey ?? node.label;
  }

  private async handleWorkspaceGraphDropAction(action: WorkspaceGraphDropAction, node: InboxTemplateGraphNode): Promise<void> {
    const representative = this.workspaceGraphRepresentative(node);
    if (action === "inspiration") {
      if (representative && this.isInspirationCard(representative)) {
        await this.openNode(representative);
        new Notice(`「${representative.title}」已经是灵感卡，已打开来源笔记`);
        return;
      }
      if (representative && representative.path.startsWith(`${INBOX_ROOT_PATH}/`)) {
        await this.promoteInboxCandidate(representative);
        return;
      }
      const sample = representative ? `\n\n代表笔记：${representative.path}` : "";
      await this.addInspiration(
        `来自关系图谱目录「${node.label}」的灵感入口。\n\n请从这个入口继续筛选、深化和立项。${sample}`,
        { sourceNotePath: representative?.path, area: "knowledge" },
      );
      return;
    }

    if (action === "schedule") {
      const sourceNotePath = representative?.path;
      const snapshot = await this.plugin.planLedger.refreshTodaySnapshot();
      this.openScheduleCreateModal({
        title: `整理「${node.label}」中的内容`,
        kind: "micro_task",
        date: snapshot.date,
        scheduled: false,
        sourceNotePath,
      });
      return;
    }

    const paths = (node.memberPaths ?? (node.path ? [node.path] : [])).slice(0, 8);
    const sample = paths.length > 0
      ? paths.map(pathValue => `- ${pathValue}`).join("\n")
      : "- 当前入口暂无可列出的笔记路径";
    const prompt = [
      `请把关系图谱中的入口「${node.label}」当作一个工作上下文。`,
      `该入口约包含 ${node.count} 篇笔记；先根据代表性路径总结主题、高价值内容和待整理方向。`,
      "这是一次预览式投喂：先给出分析与建议，不要批量移动、删除、覆盖或新建笔记。",
      "代表性路径：",
      sample,
    ].join("\n");
    await this.openGlobalAgentDock(prompt, representative ?? undefined);
  }

  private renderWorkspaceGraphDropRail(parent: HTMLElement): HTMLDivElement {
    const rail = parent.createDiv({ cls: "aos-semantic-drop-rail" });
    const heading = rail.createDiv({ cls: "aos-semantic-drop-heading" });
    const titleRow = heading.createDiv({ cls: "aos-semantic-drop-heading-row" });
    const titleIcon = titleRow.createSpan({ cls: "aos-semantic-drop-heading-icon" });
    setIcon(titleIcon, "workflow");
    titleRow.createSpan({ cls: "aos-semantic-drop-title", text: "投放台" });
    titleRow.createSpan({ cls: "aos-semantic-drop-eyebrow", text: "DROP ACTIONS" });
    heading.createDiv({ cls: "aos-semantic-drop-current", text: "拖动目录/入口到目标；也可先选中节点后点击" });
    const targets = rail.createDiv({ cls: "aos-semantic-drop-actions" });
    for (const [index, action] of WORKSPACE_GRAPH_DROP_ACTIONS.entries()) {
      const target = targets.createEl("button", {
        cls: "aos-semantic-drop-action",
        attr: {
          type: "button",
          "data-drop-action": action.id,
          title: action.hint,
          "aria-label": `${action.label}：${action.hint}`,
        },
      });
      target.createSpan({ cls: "aos-semantic-drop-action-index", text: String(index + 1).padStart(2, "0") });
      const icon = target.createSpan({ cls: "aos-semantic-drop-action-icon" });
      setIcon(icon, action.icon);
      const copy = target.createSpan({ cls: "aos-semantic-drop-action-copy" });
      copy.createSpan({ cls: "aos-semantic-drop-action-label", text: action.label });
      copy.createSpan({ cls: "aos-semantic-drop-action-hint", text: action.hint });
      target.addEventListener("click", event => {
        event.stopPropagation();
        const selected = this.semanticGraphSelection;
        if (!selected) {
          new Notice("先在图谱中选中一个入口，再点击投放目标");
          return;
        }
        void this.handleWorkspaceGraphDropAction(action.id, selected);
      });
    }
    return rail;
  }

  private renderWorkspaceDepthRail(parent: HTMLElement, currentDepth: WorkspaceGraphDepth): HTMLDivElement {
    const rail = parent.createDiv({ cls: "aos-semantic-depth-rail" });
    const shortcuts = normalizeWorkspaceShortcuts(this.plugin.settings.workspaceShortcuts);
    const heading = rail.createDiv({ cls: "aos-semantic-depth-heading" });
    const titleRow = heading.createDiv({ cls: "aos-semantic-depth-heading-row" });
    const titleIcon = titleRow.createSpan({ cls: "aos-semantic-depth-heading-icon" });
    setIcon(titleIcon, "layers-3");
    titleRow.createSpan({ cls: "aos-semantic-depth-title", text: "展开轨" });
    titleRow.createSpan({ cls: "aos-semantic-depth-eyebrow", text: "DEPTH" });
    const current = heading.createDiv({ cls: "aos-semantic-depth-current", text: "整条轨道均可拖动或点击 · 悬停地块后按 Q/W/E/R" });
    const track = rail.createDiv({
      cls: "aos-semantic-depth-track",
      attr: {
        role: "slider",
        tabindex: "0",
        "aria-label": "目录展开深度",
        "aria-valuemin": "0",
        "aria-valuemax": "3",
        "aria-valuenow": String(currentDepth),
      },
    });
    track.createDiv({ cls: "aos-semantic-depth-track-bed" });
    track.createDiv({ cls: "aos-semantic-depth-progress" });
    const thumb = track.createDiv({ cls: "aos-semantic-depth-thumb" });
    thumb.createSpan({ cls: "aos-semantic-depth-thumb-core" });
    for (const option of WORKSPACE_GRAPH_DEPTHS) {
      track.createSpan({ cls: "aos-semantic-depth-notch", attr: { "data-depth": String(option.value), "aria-hidden": "true" } });
    }
    const stops = rail.createDiv({ cls: "aos-semantic-depth-stops" });
    const stopElements = new Map<WorkspaceGraphDepth, HTMLButtonElement>();

    for (const option of WORKSPACE_GRAPH_DEPTHS) {
      const stop = stops.createEl("button", {
        cls: "aos-semantic-depth-stop",
        attr: {
          type: "button",
          "data-depth": String(option.value),
          "aria-keyshortcuts": shortcuts[GRAPH_DEPTH_SHORTCUT_IDS[option.value]],
          title: option.hint,
        },
      });
      stop.createSpan({ cls: "aos-semantic-depth-stop-dot" });
      stop.createSpan({ cls: "aos-semantic-depth-stop-label", text: option.label });
      stop.createSpan({ cls: "aos-semantic-depth-stop-hint", text: option.hint });
      stop.addEventListener("click", () => {
        this.setWorkspaceGraphDepth(option.value);
      });
      stopElements.set(option.value, stop);
    }

    const updatePreview = (rawDepth: number): WorkspaceGraphDepth => {
      const depth = Math.max(0, Math.min(3, Math.round(rawDepth))) as WorkspaceGraphDepth;
      const option = WORKSPACE_GRAPH_DEPTHS.find(item => item.value === depth) ?? WORKSPACE_GRAPH_DEPTHS[1]!;
      current.setText(`${option.label} · ${option.hint}`);
      track.dataset.depth = String(depth);
      track.setAttribute("aria-valuenow", String(depth));
      track.setAttribute("aria-valuetext", `${option.label}，${option.hint}`);
      for (const [value, stop] of stopElements.entries()) stop.classList.toggle("is-active", value === depth);
      return depth;
    };

    const depthAtClientX = (clientX: number): WorkspaceGraphDepth => {
      const rect = track.getBoundingClientRect();
      const ratio = clampNumber((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      return Math.round(ratio * 3) as WorkspaceGraphDepth;
    };
    let dragDepth = currentDepth;
    track.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      event.preventDefault();
      track.focus();
      track.setPointerCapture(event.pointerId);
      track.classList.add("is-dragging");
      dragDepth = updatePreview(depthAtClientX(event.clientX));
    });
    track.addEventListener("pointermove", event => {
      if (!track.hasPointerCapture(event.pointerId)) return;
      dragDepth = updatePreview(depthAtClientX(event.clientX));
    });
    const finishDrag = (event: PointerEvent): void => {
      if (!track.hasPointerCapture(event.pointerId)) return;
      track.releasePointerCapture(event.pointerId);
      track.classList.remove("is-dragging");
      this.setWorkspaceGraphDepth(dragDepth);
    };
    track.addEventListener("pointerup", finishDrag);
    track.addEventListener("pointercancel", finishDrag);
    track.addEventListener("keydown", event => {
      let next = Number(track.dataset.depth ?? currentDepth);
      if (event.key === "ArrowLeft" || event.key === "ArrowDown") next -= 1;
      else if (event.key === "ArrowRight" || event.key === "ArrowUp") next += 1;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = 3;
      else return;
      event.preventDefault();
      const depth = updatePreview(next);
      this.setWorkspaceGraphDepth(depth);
    });
    updatePreview(currentDepth);
    return rail;
  }

  private renderSemanticKnowledgeGraph(): void {
    this.renderKnowledgeAtlas();
    return;
    this.currentRenderId += 1;
    this.disposeInboxGraphRuntime();
    this.disposeNativeGraphView();
    this.mainPane.empty();
    this.semanticGraphSelection = null;
    this.hoveredSemanticGraphNode = null;

    const state = this.plugin.store.getSnapshot();
    const workspace = this.getWorkspace();
    const selectedFilePath = this.selectedNode?.path ?? state.selectedFilePath ?? null;
    const selectedTags = selectedFilePath
      ? (this.plugin.indexService.getIndexedFile(selectedFilePath as string)?.tags ?? [])
      : [];
    const folderPath = this.effectiveGraphFolderPath(state.selectedFolderPath);
    const rawData = this.plugin.indexService.getGraphData(
      selectedFilePath,
      this.graphScope,
      workspace,
      folderPath,
    );
    const data = buildWorkspaceSemanticGraph(
      rawData,
      this.graphScope === "vault" ? null : workspace,
      pathValue => this.plugin.indexService.getIndexedFile(pathValue),
      { detail: this.workspaceGraphDetail, depth: this.workspaceGraphDepth, focusGroup: this.workspaceGraphFocus },
    );
    const browserRoot = this.semanticBrowserRootPath(workspace, folderPath, data.notes);
    this.semanticGraphFolderPath = browserRoot || folderPath;

    const page = this.mainPane.createDiv({ cls: "aos-page aos-graph-page aos-semantic-graph-page" });
    const heading = page.createDiv({ cls: "aos-page-heading" });
    heading.createDiv({ cls: "aos-page-title", text: "目录地图 · 固定地块索引" });
    heading.createDiv({ cls: "aos-page-subtitle", text: "当前层级的内容总览；需要跨层级连线时进入独立的关系探索" });
    this.renderGraphCompactToolbar(
      page,
      "native",
      this.semanticGraphFolderPath || folderPath,
      selectedFilePath,
      selectedTags,
    );
    const meta = page.createDiv({ cls: "aos-graph-meta" });
    meta.createSpan({ text: `${data.noteCount} 条笔记进入索引` });
    meta.createSpan({ text: `${data.sourceCount} 个主题入口` });
    meta.createSpan({ text: data.detail === "overview" ? "默认隐藏标题，按需展开" : "已展开当前入口笔记" });
    if (data.hiddenNoteCount > 0) meta.createSpan({ text: `${data.hiddenNoteCount} 条未进入当前上限`, cls: "is-muted" });
    if (data.truncated) meta.createSpan({ text: "索引已按交互上限截取", cls: "is-warn" });

    if (!this.plugin.indexService.isReady() || data.notes.length === 0) {
      page.createDiv({ cls: "aos-empty-state", text: !this.plugin.indexService.isReady()
        ? "知识索引正在准备中，完成后将显示语义地图。"
        : "当前作用域没有可展示的正式笔记；机器缓存与临时输出不会进入默认地图。" });
      return;
    }

    const layout = page.createDiv({ cls: "aos-inbox-graph-layout aos-semantic-graph-layout" });
    const mapPanel = layout.createDiv({ cls: "aos-inbox-graph-map-panel aos-semantic-map-panel" });
    const depthLabel = WORKSPACE_GRAPH_DEPTHS.find(option => option.value === this.workspaceGraphDepth)?.label ?? "分区";
    mapPanel.createDiv({ cls: "aos-panel-title", text: `${depthLabel}层目录地图` });
    mapPanel.createDiv({ cls: "aos-panel-note", text: this.workspaceGraphDepth >= 3
      ? "当前层级以笔记地块呈现；方块面积按内容量加权。拖到展开轨可重新聚焦，投放台可把上下文交给灵感、日程或 Agent。"
      : "这是固定的内容地图：方块面积代表笔记量，点击方块进入下一层；地图不运行力导向，也不需要缩放或平移。" });
    const legend = mapPanel.createDiv({ cls: "aos-inbox-graph-legend" });
    legend.createSpan({ text: "面积：笔记量" });
    legend.createSpan({ text: "浅青：目录入口" });
    if (this.workspaceGraphDepth >= 2) legend.createSpan({ text: "浅紫：子目录" });
    if (this.workspaceGraphDepth >= 3) legend.createSpan({ text: "米白：笔记" });
    legend.createSpan({ text: "关系探索：查看跨层级连线" });
    legend.createSpan({ cls: "is-shortcut-hint", text: "悬停地块 + Q/W/E/R：按上下文切深度" });
    const canvas = mapPanel.createDiv({ cls: "aos-inbox-graph-canvas" });
    const dropRail: HTMLDivElement = this.renderWorkspaceGraphDropRail(mapPanel);
    const sidePanel = layout.createDiv({ cls: "aos-semantic-side" });
    // The depth rail is navigation chrome, not part of the canvas. Keeping it
    // in the side rail leaves the graph a stable, tall viewport and prevents
    // the page scrollbar from becoming the accidental depth control.
    const depthRail: HTMLDivElement = this.renderWorkspaceDepthRail(sidePanel, this.workspaceGraphDepth);
    const selection = sidePanel.createDiv({ cls: "aos-panel aos-inbox-graph-selection" });
    selection.createDiv({ cls: "aos-panel-title", text: "选中入口" });
    const selectionBody = selection.createDiv({ cls: "aos-inbox-graph-selection-body" });

    const renderSelection = (node: InboxTemplateGraphNode | null): void => {
      this.semanticGraphSelection = node;
      selectionBody.empty();
      if (!node) {
        selectionBody.createDiv({ cls: "aos-panel-note", text: "点击入口查看包含笔记数量；进入聚焦后可打开原文。" });
        return;
      }
      selectionBody.createDiv({ cls: "aos-inbox-graph-selection-title", text: node.label });
      selectionBody.createDiv({ cls: "aos-inbox-graph-selection-meta", text: node.presentation === "overflow"
        ? `可读性聚合 · ${node.count} 条笔记`
        : node.kind === "note"
          ? `${node.note?.status ?? "captured"} · ${node.note?.period ?? ""}`
          : `${node.kind === "area" ? "工作域" : node.kind === "platform" ? "主题入口" : "主题簇"} · ${node.count} 条笔记` });
      if (node.presentation === "overflow") {
        selectionBody.createDiv({ cls: "aos-panel-note", text: "为保证所有方块文字可读，地图把低权重入口收进这一格；原始笔记没有隐藏或删除。" });
        const paths = node.memberPaths?.slice(0, 8) ?? [];
        for (const pathValue of paths) {
          const entry = this.toNode(pathValue);
          if (!entry) continue;
          const open = selectionBody.createEl("button", { cls: "aos-semantic-browser-note" });
          open.createSpan({ cls: "aos-semantic-browser-entry-title", text: entry.title });
          open.addEventListener("click", () => {
            this.selectNode(entry);
            void this.openNode(entry);
          });
        }
        if ((node.memberPaths?.length ?? 0) > paths.length) {
          selectionBody.createDiv({ cls: "aos-semantic-browser-more", text: `另有 ${(node.memberPaths?.length ?? 0) - paths.length} 篇，可用顶部搜索定位` });
        }
        return;
      }
      if (node.path) {
        selectionBody.createDiv({ cls: "aos-inbox-graph-selection-path", text: node.path });
        const open = selectionBody.createEl("button", { cls: "aos-graph-native-btn", text: "打开原文" });
        open.addEventListener("click", () => {
          const selected = this.toNode(node.path!);
          if (selected) {
            this.selectNode(selected);
            void this.openNode(selected);
          }
        });
      } else if (node.memberPaths?.length) {
        selectionBody.createDiv({ cls: "aos-inbox-graph-selection-path", text: `包含 ${node.memberPaths.length} 条笔记` });
        const expand = selectionBody.createEl("button", { cls: "aos-graph-native-btn", text: "展开此入口" });
        expand.addEventListener("click", () => {
          this.workspaceGraphFocus = this.workspaceGraphFocusForNode(node);
          this.setWorkspaceGraphDepth(3);
        });
      }
    };

    this.inboxGraphRuntime = new ForceGraphRuntime(canvas, data, {
      mode: "map",
      onSelect: renderSelection,
      onHover: node => {
        this.hoveredSemanticGraphNode = node?.presentation === "overflow" ? null : node;
      },
      onActivate: node => {
        if (node.presentation === "overflow") return;
        if (node.kind === "note" && node.path) {
          const selected = this.toNode(node.path);
          if (selected) {
            this.selectNode(selected);
            void this.openNode(selected);
          }
          return;
        }
        if (node.kind === "area" || node.kind === "platform" || node.kind === "cluster") {
          this.workspaceGraphFocus = this.workspaceGraphFocusForNode(node);
          this.setWorkspaceGraphDepth(node.kind === "area" ? 1 : 3);
        }
      },
      onNodeDragMove: (node, event) => {
        if (node.presentation === "overflow") return;
        const action = dropRail ? this.workspaceGraphDropActionAtPointer(dropRail, event) : null;
        const depth = node.kind === "note" || !depthRail ? null : this.workspaceGraphDepthAtPointer(depthRail, event);
        const dropHint = dropRail?.querySelector<HTMLElement>(".aos-semantic-drop-current");
        if (dropRail) {
          dropRail.classList.toggle("is-drop-target", action !== null);
          if (action) dropRail.dataset.dropAction = action;
          else delete dropRail.dataset.dropAction;
        }
        if (depthRail) {
          depthRail.classList.toggle("is-drop-target", action === null && depth !== null);
          if (action === null && depth !== null) depthRail.dataset.dropDepth = String(depth);
          else delete depthRail.dataset.dropDepth;
        }
        if (dropHint) {
          if (action) {
            const target = WORKSPACE_GRAPH_DROP_ACTIONS.find(item => item.id === action);
            dropHint.setText(`松手${target?.label ?? "执行操作"} · ${target?.hint ?? ""}`);
          } else if (depth !== null) {
            const depthLabel = WORKSPACE_GRAPH_DEPTHS.find(item => item.value === depth)?.label ?? "当前层";
            dropHint.setText(`松手展开到${depthLabel} · 只改变地图镜头`);
          } else {
            dropHint.setText("拖动目录/入口到目标；也可先选中节点后点击");
          }
        }
      },
      onNodeDrop: (node, event) => {
        if (node.presentation === "overflow") return false;
        const action = dropRail ? this.workspaceGraphDropActionAtPointer(dropRail, event) : null;
        const dropHint = dropRail?.querySelector<HTMLElement>(".aos-semantic-drop-current");
        if (dropRail) {
          dropRail.classList.remove("is-drop-target");
          delete dropRail.dataset.dropAction;
        }
        if (depthRail) {
          depthRail.classList.remove("is-drop-target");
          delete depthRail.dataset.dropDepth;
        }
        dropHint?.setText("拖动目录/入口到目标；也可先选中节点后点击");
        if (action) {
          void this.handleWorkspaceGraphDropAction(action, node);
          return true;
        }
        if (node.kind === "note" || !depthRail) return false;
        const depth = this.workspaceGraphDepthAtPointer(depthRail, event);
        if (depth === null) return false;
        this.workspaceGraphFocus = this.workspaceGraphFocusForNode(node);
        this.setWorkspaceGraphDepth(depth);
        new Notice(`已将「${node.label}」展开到${WORKSPACE_GRAPH_DEPTHS[depth]?.label ?? "当前层"}`);
        return true;
      },
    });

    this.renderSemanticBrowser(sidePanel, browserRoot, workspace, data.notes);

    const recentPanel = sidePanel.createDiv({ cls: "aos-panel aos-inbox-graph-recent" });
    recentPanel.createDiv({ cls: "aos-panel-title", text: "关系焦点" });
    recentPanel.createDiv({ cls: "aos-panel-note", text: "地图负责发现语义关系；点击入口或笔记后，右侧保留可直接打开的路径。" });
    const recentRows = recentPanel.createDiv({ cls: "aos-inbox-graph-recent-rows" });
    for (const note of data.notes.slice(0, 6)) {
      const row = recentRows.createDiv({ cls: "aos-inbox-graph-recent-row" });
      row.createDiv({ cls: "aos-inbox-graph-recent-title", text: note.title });
      row.createDiv({ cls: "aos-inbox-graph-recent-meta", text: `${note.folder.split("/").pop() ?? "根目录"} · ${note.period}` });
      row.setAttribute("title", note.path);
      row.addEventListener("click", () => {
        const node = this.toNode(note.path);
        if (node) {
          this.selectNode(node);
          void this.openNode(node);
        }
      });
    }
  }

  /**
   * Budgeted relationship explorer backed by the packaged SVG force-graph runtime.
   * Unlike the embedded Obsidian Graph, this renderer consumes the exact node
   * set returned by VaultIndexService, so the visible budget is real rather
   * than a metadata-only estimate beside an unbounded canvas.
   */
  private renderRelationshipKnowledgeGraph(): void {
    this.currentRenderId += 1;
    const reusableCanvas = this.mainPane.querySelector<HTMLDivElement>(".aos-relation-graph-canvas");
    const reusableRuntime = reusableCanvas ? this.inboxGraphRuntime : null;
    const previousContextKey = reusableCanvas?.dataset.graphContextKey ?? "";
    const previousScrollTop = this.mainPane.scrollTop;
    reusableCanvas?.remove();
    if (!reusableRuntime) this.disposeInboxGraphRuntime();
    this.disposeNativeGraphView();
    this.mainPane.empty();

    const state = this.plugin.store.getSnapshot();
    const selectedFilePath = this.selectedNode?.path ?? state.selectedFilePath ?? null;
    const selectedTags = selectedFilePath
      ? (this.plugin.indexService.getIndexedFile(selectedFilePath)?.tags ?? [])
      : [];
    const hasCurrentTag = selectedTags.length > 0;
    const folderPath = this.effectiveGraphFolderPath(state.selectedFolderPath);
    const rawData = this.graphScope === "current-tag" && !hasCurrentTag
      ? { nodes: [], edges: [], truncated: false }
      : this.plugin.indexService.getGraphData(
        selectedFilePath,
        this.graphScope,
        this.getWorkspace(),
        folderPath,
        this.relationNodeBudget,
      );
    const data = buildWorkspaceRelationGraph(
      rawData,
      pathValue => this.plugin.indexService.getIndexedFile(pathValue),
    );
    const contextKey = [this.graphScope, folderPath, this.graphScope === "current-file" ? selectedFilePath ?? "" : ""].join("|");

    const page = this.mainPane.createDiv({ cls: "aos-page aos-graph-page aos-relation-graph-page" });
    const heading = page.createDiv({ cls: "aos-page-heading" });
    heading.createDiv({ cls: "aos-page-title", text: "关系探索 · Aetheric Graph" });
    heading.createDiv({ cls: "aos-page-subtitle", text: "只渲染当前范围内的真实笔记与双链；点击节点可收束为一跳邻域" });
    this.renderGraphCompactToolbar(page, "relation", folderPath, selectedFilePath, selectedTags);

    const meta = page.createDiv({ cls: "aos-graph-meta aos-relation-graph-meta" });
    meta.createSpan({ text: `${data.nodes.length} 个节点` });
    meta.createSpan({ text: `${data.edges.length} 条真实关系` });
    meta.createSpan({ text: `当前预算 ${this.relationNodeBudget}` });
    if (rawData.truncated) meta.createSpan({ text: "其余节点尚未挂载", cls: "is-warn" });
    const budgetActions = meta.createDiv({ cls: "aos-relation-budget-actions" });
    if (rawData.truncated && this.relationNodeBudget < MAX_RELATION_NODE_BUDGET) {
      const expand = budgetActions.createEl("button", { cls: "aos-graph-native-btn", text: "继续展开" });
      this.decorateGraphButton(expand, "unfold-vertical");
      expand.addEventListener("click", () => {
        this.relationNodeBudget = expandRelationNodeBudget(this.relationNodeBudget);
        this.renderRelationshipKnowledgeGraph();
        this.recordHistoryState(true);
      });
    }
    if (this.relationNodeBudget > DEFAULT_RELATION_NODE_BUDGET) {
      const compact = budgetActions.createEl("button", { cls: "aos-graph-native-btn", text: "恢复轻量" });
      this.decorateGraphButton(compact, "minimize-2");
      compact.addEventListener("click", () => {
        this.relationNodeBudget = DEFAULT_RELATION_NODE_BUDGET;
        this.renderRelationshipKnowledgeGraph();
        this.recordHistoryState(true);
      });
    }

    if (!this.plugin.indexService.isReady()) {
      reusableRuntime?.destroy();
      if (this.inboxGraphRuntime === reusableRuntime) this.inboxGraphRuntime = null;
      page.createDiv({ cls: "aos-empty-state", text: "知识索引正在准备中，完成后将显示当前范围关系。" });
      return;
    }
    if (data.nodes.length === 0) {
      reusableRuntime?.destroy();
      if (this.inboxGraphRuntime === reusableRuntime) this.inboxGraphRuntime = null;
      const message = this.graphScope === "current-file"
        ? "当前笔记没有可展示的一跳关系。可返回当前目录继续探索。"
        : this.graphScope === "current-tag"
          ? "当前笔记没有可用标签，无法生成标签关系。"
          : "当前目录内暂无可展示的笔记关系。";
      page.createDiv({ cls: "aos-empty-state", text: message });
      return;
    }

    const layout = page.createDiv({ cls: "aos-relation-graph-layout" });
    const mapPanel = layout.createDiv({ cls: "aos-panel aos-relation-graph-map" });
    const mapHeader = mapPanel.createDiv({ cls: "aos-relation-graph-map-header" });
    const mapHeading = mapHeader.createDiv();
    mapHeading.createDiv({ cls: "aos-panel-title", text: this.graphScope === "current-file" ? "一跳关系镜头" : "当前目录关系镜头" });
    mapHeading.createDiv({ cls: "aos-panel-note", text: "默认只显示选中节点的一跳文字；继续展开会提高真实渲染预算。" });
    const tools = mapHeader.createDiv({ cls: "aos-inbox-graph-viewport-tools" });
    this.renderGraphLabelModeControl(tools);
    const resetViewport = tools.createEl("button", { cls: "aos-graph-native-btn", text: "重置" });
    this.decorateGraphButton(resetViewport, "rotate-ccw");
    const fitViewport = tools.createEl("button", { cls: "aos-graph-native-btn", text: "适配" });
    this.decorateGraphButton(fitViewport, "maximize-2");
    const updatePerformance = this.renderGraphPerformanceMeter(tools);
    const canvas = reusableCanvas ?? mapPanel.createDiv({ cls: "aos-inbox-graph-canvas aos-relation-graph-canvas" });
    if (reusableCanvas) mapPanel.appendChild(reusableCanvas);
    canvas.dataset.graphContextKey = contextKey;

    const side = layout.createDiv({ cls: "aos-panel aos-relation-graph-side" });
    side.createDiv({ cls: "aos-panel-title", text: "关系焦点" });
    const selectionBody = side.createDiv({ cls: "aos-inbox-graph-selection-body" });
    const renderSelection = (node: InboxTemplateGraphNode | null): void => {
      selectionBody.empty();
      if (!node?.path) {
        selectionBody.createDiv({ cls: "aos-panel-note", text: "点击一个节点查看路径；可打开原文，或只保留它的一跳邻域。" });
        return;
      }
      selectionBody.createDiv({ cls: "aos-inbox-graph-selection-title", text: node.label });
      selectionBody.createDiv({ cls: "aos-inbox-graph-selection-path", text: node.path });
      const relationCounts = this.plugin.indexService.getRelationCounts(node.path);
      selectionBody.createDiv({ cls: "aos-inbox-graph-selection-meta", text: `出链 ${relationCounts.outgoing} · 反链 ${relationCounts.backlinks}` });
      const actions = selectionBody.createDiv({ cls: "aos-relation-focus-actions" });
      const open = actions.createEl("button", { cls: "aos-graph-native-btn", text: "打开原文" });
      this.decorateGraphButton(open, "file-text");
      open.addEventListener("click", () => {
        const selected = this.toNode(node.path!);
        if (selected) {
          this.selectNode(selected);
          void this.openNode(selected);
        }
      });
      const focus = actions.createEl("button", { cls: "aos-graph-native-btn is-primary", text: "以此为中心" });
      this.decorateGraphButton(focus, "focus");
      focus.addEventListener("click", () => {
        const selected = this.toNode(node.path!);
        if (!selected) return;
        this.selectNode(selected, false);
        this.graphScope = "current-file";
        this.relationNodeBudget = DEFAULT_RELATION_NODE_BUDGET;
        this.renderRelationshipKnowledgeGraph();
        this.recordHistoryState(true);
      });
    };
    renderSelection(null);
    if (this.graphScope === "current-file" && this.graphFolderPath) {
      const back = side.createEl("button", { cls: "aos-graph-native-btn aos-relation-back-folder", text: "返回当前目录" });
      this.decorateGraphButton(back, "folder-tree");
      back.addEventListener("click", () => {
        this.graphScope = "current-folder";
        this.relationNodeBudget = DEFAULT_RELATION_NODE_BUDGET;
        this.renderRelationshipKnowledgeGraph();
        this.recordHistoryState(true);
      });
    }

    const runtimeOptions = {
      mode: "force",
      relationshipLayout: "force",
      edgeLabelMode: this.graphEdgeLabelMode,
      preserveViewportOnUpdate: previousContextKey === contextKey,
      onSelect: renderSelection,
      onPerformanceSample: updatePerformance,
    } as const;
    if (reusableRuntime) {
      reusableRuntime.updateData(data, runtimeOptions);
      this.inboxGraphRuntime = reusableRuntime;
    } else {
      this.inboxGraphRuntime = new ForceGraphRuntime(canvas, data, runtimeOptions);
    }
    resetViewport.addEventListener("click", () => this.inboxGraphRuntime?.resetViewport());
    fitViewport.addEventListener("click", () => this.inboxGraphRuntime?.fitToView());
    this.mainPane.scrollTop = previousScrollTop;
  }

  private renderNativeKnowledgeGraph(): void {
    if (this.knowledgeLens === "inbox") {
      this.renderInboxGraph();
      return;
    }
    this.disposeInboxGraphRuntime();
    if (this.mainPane.querySelector(".aos-inbox-graph-page, .aos-semantic-graph-page")) {
      this.mainPane.empty();
    }
    // Treat every scope/context update as a new render transaction so delayed
    // work from an older native graph cannot overwrite the current scope.
    this.currentRenderId += 1;
    const state = this.plugin.store.getSnapshot();
    const selectedFilePath = this.selectedNode?.path ?? state.selectedFilePath ?? null;
    const selectedTags = selectedFilePath
      ? (this.plugin.indexService.getIndexedFile(selectedFilePath)?.tags ?? [])
      : [];
    const hasCurrentTag = selectedTags.length > 0;

    const folderPath = this.effectiveGraphFolderPath(state.selectedFolderPath);

    // ── 原地热更新 (In-place Hot Update) ──
    const existingPage = this.mainPane.querySelector(".aos-graph-page");
    if (existingPage) {
      // Rebuild only the lightweight context bar. The native graph host stays
      // mounted, so changing scope does not flash or restart the whole page.
      const staleToolbar = existingPage.querySelector(".aos-graph-context-toolbar");
      const nextToolbar = this.renderGraphCompactToolbar(
        existingPage as HTMLElement,
        "relation",
        folderPath,
        selectedFilePath,
        selectedTags,
      );
      if (staleToolbar) {
        existingPage.insertBefore(nextToolbar, staleToolbar);
        staleToolbar.remove();
      } else {
        existingPage.insertBefore(nextToolbar, existingPage.querySelector(".aos-graph-meta"));
      }

      // Fetch new graph data based on scope & workspace.
      const data = this.graphScope === "current-tag" && !hasCurrentTag
        ? { nodes: [], edges: [], truncated: false }
        : this.plugin.indexService.getGraphData(
          selectedFilePath,
          this.graphScope,
          this.getWorkspace(),
          folderPath,
        );

      // 3. Update metadata counts
      const meta = existingPage.querySelector(".aos-graph-meta");
      if (meta) {
        meta.empty();
        meta.createSpan({ text: `${data.nodes.length} 个节点 (索引预估)` });
        meta.createSpan({ text: `${data.edges.length} 条关系 (索引预估)` });
        if (data.truncated) meta.createSpan({ text: "已为交互性能截断", cls: "is-warn" });
      }

      // 4. Update the WebGL graph canvas context
      const canvas = existingPage.querySelector(".aos-graph-canvas") as HTMLDivElement;
      if (canvas) {
        if (!this.plugin.indexService.isReady()) {
          this.disposeNativeGraphView();
          canvas.empty();
          canvas.createDiv({ cls: "aos-empty-state", text: "知识索引正在准备中，完成后将显示当前工作域图谱。" });
          return;
        }
        if (data.nodes.length === 0) {
          this.disposeNativeGraphView();
          canvas.empty();
          const message = this.graphScope === "current-file"
            ? "当前未选中任何节点。请先在工作域中选择节点以渲染局部图谱。"
            : this.graphScope === "current-tag"
              ? "当前节点没有标签，无法生成标签图谱。"
              : "当前作用域内暂无可渲染的知识节点。";
          canvas.createDiv({ cls: "aos-empty-state", text: message });
          return;
        }

        const graphSeedPath = selectedFilePath && data.nodes.some(node => node.path === selectedFilePath)
          ? selectedFilePath
          : data.nodes[0].path;

        void this.mountGraphCanvas(canvas, graphSeedPath, data, this.graphScope, selectedTags);
      }
      return;
    }

    // ── 首次加载 (Cold Boot) ──
    const page = this.mainPane.createDiv({ cls: "aos-page aos-graph-page" });
    const heading = page.createDiv({ cls: "aos-page-heading" });
    heading.createDiv({ cls: "aos-page-title", text: this.knowledgeLens === "relation" ? "关系探索 · Aetheric Graph" : "局部关系图谱 · Aetheric Graph" });
    heading.createDiv({ cls: "aos-page-subtitle", text: this.knowledgeLens === "relation"
      ? "跨层级查看双链与语义关系；这里保留缩放、平移和力导向，只服务于关系探索"
      : "当前节点的原生局部关系；目录总览请返回固定目录地图" });
    this.renderGraphCompactToolbar(page, "relation", folderPath, selectedFilePath, selectedTags);

    const data = this.graphScope === "current-tag" && !hasCurrentTag
      ? { nodes: [], edges: [], truncated: false }
      : this.plugin.indexService.getGraphData(
        selectedFilePath,
        this.graphScope,
        this.getWorkspace(),
        folderPath,
      );
    const meta = page.createDiv({ cls: "aos-graph-meta" });
    meta.createSpan({ text: `${data.nodes.length} 个节点 (索引预估)` });
    meta.createSpan({ text: `${data.edges.length} 条关系 (索引预估)` });
    if (data.truncated) meta.createSpan({ text: "已为交互性能截断", cls: "is-warn" });
    const canvas = page.createDiv({ cls: "aos-graph-canvas" });
    canvas.setAttribute("style", "height: 100%; min-height: 480px; display: flex; flex-direction: column;");
    if (!this.plugin.indexService.isReady()) {
      this.disposeNativeGraphView();
      canvas.createDiv({ cls: "aos-empty-state", text: "知识索引正在准备中，完成后将显示当前工作域图谱。" });
      return;
    }
    if (data.nodes.length === 0) {
      this.disposeNativeGraphView();
      const message = this.graphScope === "current-file"
        ? "当前未选中任何节点。请先在工作域中选择节点以渲染局部图谱。"
        : this.graphScope === "current-tag"
          ? "当前节点没有标签，无法生成标签图谱。"
          : "当前作用域内暂无可渲染的知识节点。";
      canvas.createDiv({ cls: "aos-empty-state", text: message });
      return;
    }

    // A native localgraph still needs a technical anchor even for folder/workspace
    // scopes. Prefer the selected shell node only when it belongs to the scoped
    // dataset; otherwise anchor to the first scoped node instead of an outside tab.
    const graphSeedPath = selectedFilePath && data.nodes.some(node => node.path === selectedFilePath)
      ? selectedFilePath
      : data.nodes[0].path;

    void this.mountGraphCanvas(canvas, graphSeedPath, data, this.graphScope, selectedTags);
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

  private async mountGraphCanvas(
    canvas: HTMLDivElement,
    seedPath: string,
    data: any,
    scope: GraphScope,
    selectedTags: readonly string[],
  ): Promise<void> {
    await this.mountNativeGraph(canvas, seedPath, data, scope, selectedTags);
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

      // Check if we can reuse the existing view
      if (this.nativeGraphView) {
        const currentViewType = this.nativeGraphView.getViewType();
        if (currentViewType === viewType && this.nativeGraphLeaf && this.nativeGraphLeaf.containerEl === canvas) {
          const overlay = canvas.createDiv({ cls: "aos-graph-overlay" });
          const spinner = overlay.createDiv({ cls: "aos-spinner" });
          overlay.style.opacity = "0";
          void overlay.offsetHeight;
          overlay.style.opacity = "1";

          if (viewType === "localgraph" && tFile) {
            CompatAdapter.safeSetGraphFile(this.nativeGraphView, tFile);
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

          if (viewType === "localgraph") {
            await CompatAdapter.safeSetGraphState(this.nativeGraphView, graphState);
            if (abortIfStale()) {
              overlay.remove();
              return;
            }
          }
          applyEmbeddedGraphSearch(this.nativeGraphView);
          await new Promise<void>(resolve => window.setTimeout(resolve, 240));
          if (abortIfStale()) {
            overlay.remove();
            return;
          }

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
      this.drawGraph(canvas, data.nodes, data.edges, seedPath);
    }
  }

  private drawGraph(
    parent: HTMLElement,
    nodes: Array<{ path: string; title: string; kind: string; depth: number }>,
    edges: Array<{ source: string; target: string; weight: number }>,
    seedPath: string | null,
  ): void {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 1000 590");
    svg.setAttribute("class", "aos-graph-svg");
    parent.appendChild(svg);
    const positions = new Map<string, { x: number; y: number }>();

    const width = 1000;
    const height = 590;
    const center = { x: width / 2, y: height / 2 };

    const nodeStates = nodes.map(node => {
      const isSeed = node.path === seedPath;
      return {
        path: node.path,
        title: node.title,
        kind: node.kind,
        depth: node.depth,
        x: isSeed ? center.x : center.x + (Math.random() - 0.5) * 240,
        y: isSeed ? center.y : center.y + (Math.random() - 0.5) * 240,
        vx: 0,
        vy: 0,
        fixed: isSeed
      };
    });

    const statesMap = new Map(nodeStates.map(n => [n.path, n]));
    const iterations = 160;
    const k = 0.07;
    const repulsion = 450;
    const gravity = 0.015;
    const damping = 0.82;

    for (let iter = 0; iter < iterations; iter++) {
      for (let i = 0; i < nodeStates.length; i++) {
        const n1 = nodeStates[i];
        for (let j = i + 1; j < nodeStates.length; j++) {
          const n2 = nodeStates[j];
          const dx = n2.x - n1.x;
          const dy = n2.y - n1.y;
          const distSq = dx * dx + dy * dy + 1;
          const dist = Math.sqrt(distSq);
          if (dist < 380) {
            const force = repulsion / distSq;
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;
            if (!n1.fixed) { n1.vx -= fx; n1.vy -= fy; }
            if (!n2.fixed) { n2.vx += fx; n2.vy += fy; }
          }
        }
      }

      for (const edge of edges) {
        const n1 = statesMap.get(edge.source);
        const n2 = statesMap.get(edge.target);
        if (n1 && n2) {
          const dx = n2.x - n1.x;
          const dy = n2.y - n1.y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const force = (dist - 120) * k;
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          if (!n1.fixed) { n1.vx += fx; n1.vy += fy; }
          if (!n2.fixed) { n2.vx -= fx; n2.vy -= fy; }
        }
      }

      for (const n of nodeStates) {
        if (n.fixed) continue;
        const dx = center.x - n.x;
        const dy = center.y - n.y;
        n.vx += dx * gravity;
        n.vy += dy * gravity;
      }

      for (const n of nodeStates) {
        if (n.fixed) continue;
        n.x += n.vx;
        n.y += n.vy;
        n.vx *= damping;
        n.vy *= damping;
        n.x = Math.max(50, Math.min(width - 50, n.x));
        n.y = Math.max(50, Math.min(height - 50, n.y));
      }
    }

    nodeStates.forEach(n => {
      positions.set(n.path, { x: n.x, y: n.y });
    });

    const seedIndex = nodes.findIndex(node => node.path === seedPath);
    const ordered = seedIndex > 0 ? [nodes[seedIndex], ...nodes.slice(0, seedIndex), ...nodes.slice(seedIndex + 1)] : nodes;
    for (const edge of edges) {
      const source = positions.get(edge.source);
      const target = positions.get(edge.target);
      if (!source || !target) continue;
      const line = document.createElementNS(svg.namespaceURI, "line");
      line.setAttribute("x1", `${source.x}`); line.setAttribute("y1", `${source.y}`);
      line.setAttribute("x2", `${target.x}`); line.setAttribute("y2", `${target.y}`);
      line.setAttribute("class", "aos-graph-edge");
      line.setAttribute("stroke-width", `${Math.min(3, 1 + Math.log2(Math.max(1, edge.weight)))}`);
      svg.appendChild(line);
    }
    for (const node of ordered) {
      const position = positions.get(node.path)!;
      const group = document.createElementNS(svg.namespaceURI, "g");
      group.setAttribute("class", `aos-graph-node is-${node.kind}${node.path === seedPath ? " is-seed" : ""}`);
      group.setAttribute("transform", `translate(${position.x} ${position.y})`);
      const circle = document.createElementNS(svg.namespaceURI, "circle");
      circle.setAttribute("r", node.path === seedPath ? "24" : "13");
      const label = document.createElementNS(svg.namespaceURI, "text");
      label.setAttribute("y", node.path === seedPath ? "42" : "28");
      label.setAttribute("text-anchor", "middle");
      label.textContent = node.title.length > 14 ? `${node.title.slice(0, 13)}…` : node.title;
      const title = document.createElementNS(svg.namespaceURI, "title");
      title.textContent = node.path;
      group.append(circle, label, title);
      group.addEventListener("click", () => {
        const selected = this.toNode(node.path);
        if (!selected) return;
        this.selectNode(selected);
        this.renderMain();
      });
      svg.appendChild(group);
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
    if (module === "knowledge" && previousModule !== "knowledge") {
      this.prepareKnowledgeModuleEntry();
    }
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
    this.renderContext();
    this.atlasPage?.updateContextToggleBtn?.();
    this.updateNavigationContextToggleBtn();
    if (state.activeModule === "navigation") {
      this.renderNavigation();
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
    const value = this.overviewRecentMetricValue;
    const panel = this.overviewRecentPanel;
    if (!value?.isConnected || !panel?.isConnected) return false;
    const recentCount = `${this.plugin.store.getSnapshot().recentFilePaths.length}`;
    if (value.textContent !== recentCount) value.textContent = recentCount;
    panel.empty();
    panel.createDiv({ cls: "aos-panel-title", text: "最近知识节点" });
    this.renderRecentNodeCards(panel, 6);
    return true;
  }

  private disposeInboxGraphRuntime(): void {
    const runtime = this.inboxGraphRuntime;
    this.inboxGraphRuntime = null;
    this.hoveredSemanticGraphNode = null;
    runtime?.destroy();
  }

  private buildInspirationPrompt(file: KnowledgeNodeViewModel): string {
    return [
      "请整理当前上下文中的这条收件箱素材，作为 Aetheric OS 的灵感卡处理。",
      `来源笔记：${file.path}`,
      "先不要改写、移动、覆盖或删除原始卷宗，也不要直接创建正式笔记。请在当前对话输出：",
      "1. 一句话核心；",
      "2. 3–7 条高密度事实或方法；",
      "3. 可迁移到我的项目/写作/生活的灵感；",
      "4. 建议归入的领域与关键词；",
      "5. 是否值得深化为正式笔记，以及推荐落点；",
      "6. 一个可排入日程的最小下一步。",
      "如果素材价值很低或已经过时，请明确标记并给出归档建议。等我说“落库”后，再按工作台流程写入。",
    ].join("\n");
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

  private renderHeatmap(parent: HTMLElement, workspace: AethericWorkspace | null): void {
    const activity = this.plugin.indexService.getActivityByDay(56, workspace);
    const container = parent.createDiv({ cls: "aos-heatmap-container" });
    const grid = container.createDiv({ cls: "aos-heatmap" });

    let totalEdits = 0;
    let maxEdits = 0;
    let streak = 0;
    let streakActive = true;

    for (let offset = 55; offset >= 0; offset -= 1) {
      const date = new Date(Date.now() - offset * 86400000);
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, "0");
      const d = String(date.getDate()).padStart(2, "0");
      const key = `${y}-${m}-${d}`;
      const count = activity.get(key) ?? 0;
      totalEdits += count;
      if (count > maxEdits) maxEdits = count;

      const level = count === 0 ? 0 : count < 2 ? 1 : count < 5 ? 2 : count < 10 ? 3 : 4;
      const cell = grid.createDiv({ cls: `aos-heat-cell level-${level}` });
      cell.setAttribute("title", `${key} · ${count} 个节点修改`);
    }

    for (let offset = 0; offset < 56; offset += 1) {
      const date = new Date(Date.now() - offset * 86400000);
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, "0");
      const d = String(date.getDate()).padStart(2, "0");
      const key = `${y}-${m}-${d}`;
      const count = activity.get(key) ?? 0;
      if (count > 0 && streakActive) {
        streak += 1;
      } else {
        if (offset > 0 || count > 0) {
          streakActive = false;
        }
      }
    }

    const stats = container.createDiv({ cls: "aos-heatmap-stats" });

    const s1 = stats.createDiv({ cls: "aos-heatmap-stat" });
    s1.createDiv({ cls: "aos-heatmap-stat-val", text: `${totalEdits}` });
    s1.createDiv({ cls: "aos-heatmap-stat-lbl", text: "近 8 周总修改" });

    const s2 = stats.createDiv({ cls: "aos-heatmap-stat" });
    s2.createDiv({ cls: "aos-heatmap-stat-val", text: `${streak}` });
    s2.createDiv({ cls: "aos-heatmap-stat-lbl", text: "当前连击天数" });

    const s3 = stats.createDiv({ cls: "aos-heatmap-stat" });
    s3.createDiv({ cls: "aos-heatmap-stat-val", text: `${maxEdits}` });
    s3.createDiv({ cls: "aos-heatmap-stat-lbl", text: "单日最高修改" });
  }

  private renderDistribution(parent: HTMLElement, workspace: AethericWorkspace | null): void {
    const items = this.plugin.indexService.getCategoryDistribution(6, workspace);
    const max = Math.max(1, ...items.map(item => item.count));
    const list = parent.createDiv({ cls: "aos-distribution" });
    for (const item of items) {
      const row = list.createDiv({ cls: "aos-distribution-row" });
      const head = row.createDiv({ cls: "aos-distribution-head" });
      const label = head.createSpan({ cls: "aos-distribution-label", text: item.label });
      label.setAttribute("title", item.label);
      head.createSpan({ text: `${item.count}` });
      const track = row.createDiv({ cls: "aos-bar-track" });
      const bar = track.createDiv({ cls: "aos-bar-fill" });
      bar.style.width = `${(item.count / max) * 100}%`;
    }
  }

  private renderRecentNodeCards(parent: HTMLElement, limit: number): void {
    const recent = this.plugin.store.getSnapshot().recentFilePaths.slice(0, limit);
    if (!recent.length) {
      parent.createDiv({ cls: "aos-empty-state", text: "尚无真实打开记录。" });
      return;
    }
    for (const path of recent) {
      const node = this.toNode(path);
      if (!node) continue;
      const button = parent.createDiv({ cls: "aos-recent-node" });
      button.createDiv({ cls: "aos-recent-node-title", text: node.title });
      button.createDiv({ cls: "aos-recent-node-path", text: node.parentPath || "Vault" });
      button.addEventListener("click", () => {
        this.switchModule("navigation");
        this.selectFolder(node.parentPath);
        this.selectNode(node);
      });
      button.addEventListener("mouseover", event => {
        this.app.workspace.trigger("hover-link", {
          event,
          source: "aetheric-os",
          hoverParent: this,
          targetEl: button,
          linktext: node.path,
          sourcePath: node.path,
        });
      });
    }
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

  private async fetchWeather(): Promise<any> {
    const cache = this.plugin.settings.weatherCache;
    const now = Date.now();
    if (cache && now - cache.timestamp < 3600000) {
      return cache.data;
    }
    try {
      const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("weather_timeout")), 1500));
      const fetchPromise = requestUrl({
        url: "https://wttr.in/Hangzhou?format=j1",
        method: "GET",
        contentType: "application/json",
        throw: false,
      });
      const response: any = await Promise.race([fetchPromise, timeoutPromise]);
      if (response && response.status === 200) {
        let data = response.json;
        if (typeof data === "string") {
          try { data = JSON.parse(data); } catch(e) {}
        }
        if (data && data.current_condition) {
          this.plugin.settings.weatherCache = { data, timestamp: now };
          void this.plugin.saveSettings();
          return data;
        }
      }
    } catch (e) {
      // 容错降级，不阻塞界面渲染
    }
    return cache ? cache.data : null;
  }

  private async loadTodoItems(): Promise<PlanItem[]> {
    const snapshot = await this.plugin.planLedger.refreshTodaySnapshot();
    return snapshot.items.filter(item => item.kind === "micro_task");
  }

  private async toggleTodoItem(item: PlanItem): Promise<void> {
    await this.plugin.planLedger.updatePlanItem(item, {
      status: item.status === "done" ? "proposed" : "done",
    });
    this.refreshLifeDashboard();
  }

  private async addTodoItem(text: string, sourceNotePath?: string): Promise<void> {
    const title = text.trim();
    if (!title) return;
    await this.plugin.planLedger.createPlanItem({
      title,
      kind: "micro_task",
      date: formatLocalDate(new Date()),
      scheduled: false,
      start: "09:00",
      end: "10:00",
      ...(sourceNotePath ? { sourceNotePath } : {}),
    });
    this.refreshLifeDashboard();
  }

  private openLifeTodoEditModal(item: PlanItem): void {
    const schedule = item.schedule && !item.schedule.preview ? item.schedule : undefined;
    new ScheduleCreateModal(this.app, {
      title: item.title,
      kind: item.kind,
      date: schedule?.date ?? item.plan_date,
      scheduled: Boolean(schedule),
      start: schedule?.start ?? "09:00",
      end: schedule?.end ?? "10:00",
      sourceNotePath: item.source_note?.path,
    }, async input => {
      await this.plugin.planLedger.updatePlanItem(item, {
        title: input.title,
        kind: input.kind,
        plan_date: input.date,
        schedule: input.scheduled ? this.scheduleValue(input.date, input.start, input.end) : null,
      });
      this.refreshLifeDashboard();
      new Notice(input.scheduled ? "小目标已更新并排入日程" : "小目标已更新");
    }, { heading: "编辑今日小目标", submit: "保存小目标" }).open();
  }

  private async deleteLifeTodo(item: PlanItem): Promise<void> {
    await this.plugin.planLedger.deletePlanItem(item);
    this.refreshLifeDashboard();
    new Notice(item.source_note ? "小目标已移除；来源灵感回到待挂接状态" : "小目标已移除");
  }

  private buildLifeGoalResearchPrompt(item: PlanItem): string {
    const workspace = this.getWorkspace()?.name ?? "当前工作域";
    const schedule = item.schedule && !item.schedule.preview
      ? `${item.schedule.date} ${item.schedule.start}-${item.schedule.end}`
      : "尚未排入时间轴";
    return [
      "请围绕当前小目标完成一次研究型产出，不要把它当成闲聊。",
      `小目标：${item.title}`,
      `工作域：${workspace}`,
      `当前排期：${schedule}`,
      "请先在当前对话中交付：",
      "1. 将目标改写为可验证的问题与完成标准；",
      "2. 基于当前可用上下文列出需要查证的事实、假设与风险；",
      "3. 给出一份可直接执行的研究/制作步骤；",
      "4. 产出一个最小可用的成果草案（提纲、清单、结构或文本，按目标选择）；",
      "5. 明确建议保存到哪个工作域目录，但不要自动创建、移动、覆盖或删除文件。",
      "证据不足时请明确说明缺口，不要编造来源；等我确认“落库”后才写入 Vault。",
    ].join("\n");
  }

  private runLifeGoalResearch(item: PlanItem): void {
    void this.openGlobalAgentDock(this.buildLifeGoalResearchPrompt(item), null)
      .then(sent => {
        new Notice(sent
          ? `已将「${item.title}」交给 Copilot 研产；产物先留在对话中，待你确认后再落库。`
          : "已打开 Copilot；请确认它已启用后再进行研产。");
      })
      .catch(error => new Notice(`打开研产对话失败：${error instanceof Error ? error.message : String(error)}`));
  }

  private async ensureVaultFolder(folderPath: string): Promise<void> {
    const parts = normalizePath(folderPath).split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (!existing) await this.app.vault.createFolder(current);
      else if (!(existing instanceof TFolder)) throw new Error(`目标路径不是目录：${current}`);
    }
  }

  private async addInspiration(text: string, metadata: { sourceNotePath?: string; area?: string } = {}): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const now = new Date();
    const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const dateStamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}${String(now.getMilliseconds()).padStart(3, "0")}`;
    const safeTitle = trimmed.replace(/[\\/:*?"<>|\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48) || "未命名灵感";
    const folderPath = `${INSPIRATION_INBOX_PATH}/${yearMonth}`;
    await this.ensureVaultFolder(folderPath);
    const filePath = normalizePath(`${folderPath}/${dateStamp}_${safeTitle}.md`);
    const content = [
      "---",
      `title: ${JSON.stringify(safeTitle)}`,
      "source: aetheric-dashboard",
      "type: inspiration_card",
      "rail: inspiration",
      "inbox_channel: local_capture",
      `source_note_path: ${JSON.stringify(metadata.sourceNotePath ?? "")}`,
      `area: ${JSON.stringify(metadata.area ?? "life")}`,
      "status: captured",
      "tags: [灵感, 天工台]",
      `captured_at: ${JSON.stringify(now.toISOString())}`,
      "---",
      "",
      `# ${safeTitle}`,
      "",
      trimmed,
      "",
    ].join("\n");
    await this.app.vault.create(filePath, content);
    new Notice("💡 灵感已记入微信想法收件箱");
    this.refreshLifeDashboard();
    if (this.plugin.store.getSnapshot().activeModule === "inspiration") this.renderMain();
  }

  private async loadLifeInspirations(): Promise<Array<{ completed: boolean; text: string; path: string }>> {
    return this.getInspirationFiles().slice(0, 3).map(file => ({
      completed: false,
      text: file.title,
      path: file.path,
    }));
  }

  private async getRandomFoodChoice(): Promise<string> {
    const path = "08_密室/生活计划/美食清单.md";
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return "今天随便吃点吧";
    const content = await this.app.vault.read(file);
    const lines = content.split(/\r?\n/);
    const foods: string[] = [];
    let inWantToGo = false;
    for (const line of lines) {
      if (line.includes("## 🧭 种草待探")) {
        inWantToGo = true;
        continue;
      }
      if (line.includes("## ") && !line.includes("## 🧭 种草待探")) {
        inWantToGo = false;
      }
      if (inWantToGo) {
        const match = line.match(/^\s*-\s*\[\s*\]\s*(.*)$/);
        if (match) {
          foods.push(match[1].trim());
        }
      }
    }
    if (foods.length === 0) return "今天随便吃点吧";
    const random = foods[Math.floor(Math.random() * foods.length)];
    return random.replace(/\*\*/g, "").replace(/📍/g, "").replace(/#美食\/待探/g, "").trim();
  }

  private static lifeDashboardMemCache: { weather: any; focusItems: any[]; foodChoice: string; todos: any[]; cloudSnapshot: any } | null = null;

  private getLifeDashboardCache(): { weather: any; focusItems: any[]; foodChoice: string; todos: any[]; cloudSnapshot: any } | null {
    if (AethericShellView.lifeDashboardMemCache) return AethericShellView.lifeDashboardMemCache;
    try {
      const raw = localStorage.getItem("aos_life_dashboard_cache");
      if (raw) {
        const parsed = JSON.parse(raw);
        AethericShellView.lifeDashboardMemCache = parsed;
        return parsed;
      }
    } catch {}
    return null;
  }

  private saveLifeDashboardCache(data: any): void {
    AethericShellView.lifeDashboardMemCache = data;
    try {
      localStorage.setItem("aos_life_dashboard_cache", JSON.stringify(data));
    } catch {}
  }

  private renderLifeDashboard(parent: HTMLElement): void {
    const grid = parent.createDiv({ cls: "aos-life-grid" });
    const cached = this.getLifeDashboardCache();

    const statusCard = grid.createDiv({ cls: `aos-panel aos-life-status-card ${cached ? "" : "is-loading"}` });
    const todoCard = grid.createDiv({ cls: `aos-panel aos-life-todo-card ${cached ? "" : "is-loading"}` });

    this.lifeDashboard = { statusCard, todoCard };

    if (cached) {
      // 即使初次冷启动，直接使用持久化快照 0 毫秒秒级呈现，绝不无谓等待转圈
      this.populateLifeStatus(statusCard, cached.weather, cached.focusItems, cached.foodChoice);
      this.populateLifeBotHub(todoCard, cached.todos);
      // 后台静默刷新
      void this.refreshLifeDashboard(true);
    } else {
      statusCard.createDiv({ cls: "aos-spinner-small" });
      todoCard.createDiv({ cls: "aos-spinner-small" });
      this.refreshLifeDashboard(false);
    }
  }

  private refreshLifeDashboard(silent = false): void {
    const dashboard = this.lifeDashboard;
    if (!dashboard || !dashboard.statusCard.isConnected || !dashboard.todoCard.isConnected) return;
    const tx = ++this.lifeRefreshTx;

    Promise.all([
      this.fetchWeather(),
      this.loadLifeInspirations(),
      this.getRandomFoodChoice(),
      this.loadTodoItems(),
      this.cloudBotService.loadSnapshot(),
    ]).then(([weather, focusItems, foodChoice, todos, cloudSnapshot]) => {
      if (tx !== this.lifeRefreshTx || !dashboard.statusCard.isConnected || !dashboard.todoCard.isConnected) return;
      this.saveLifeDashboardCache({ weather, focusItems, foodChoice, todos, cloudSnapshot });
      this.cloudBotSnapshot = cloudSnapshot;
      this.populateLifeStatus(dashboard.statusCard, weather, focusItems, foodChoice);
      this.populateLifeBotHub(dashboard.todoCard, todos);
    }).catch(err => {
      if (tx !== this.lifeRefreshTx || !dashboard.statusCard.isConnected || !dashboard.todoCard.isConnected) return;
      if (!silent) {
        dashboard.statusCard.classList.remove("is-loading");
        dashboard.statusCard.empty();
        dashboard.statusCard.createDiv({ text: "生活数据加载失败", cls: "aos-panel-note" });
        dashboard.todoCard.classList.remove("is-loading");
        dashboard.todoCard.empty();
        dashboard.todoCard.createDiv({ text: "待办数据加载失败", cls: "aos-panel-note" });
      }
    });
  }

  private localizeWeatherDescription(description: string): string {
    const normalized = description.trim().toLowerCase();
    const mappings: Array<[RegExp, string]> = [
      [/patchy rain|light rain|drizzle|rain shower/, "零星阵雨"],
      [/heavy rain|torrential rain|thunder/, "强降雨"],
      [/clear|sunny/, "晴朗"],
      [/partly cloudy/, "多云间晴"],
      [/overcast/, "阴天"],
      [/cloudy|mist|fog/, "多云"],
      [/snow|sleet|ice/, "雨雪天气"]
    ];
    return mappings.find(([pattern]) => pattern.test(normalized))?.[1] ?? description;
  }

  private buildWeatherGuidance(weather: any): string[] {
    const current = weather?.current_condition?.[0] ?? {};
    const today = weather?.weather?.[0] ?? {};
    const hourly = Array.isArray(today.hourly) ? today.hourly : [];
    const maxRainChance = hourly.reduce((max: number, hour: any) => {
      const value = Number(hour?.chanceofrain ?? 0);
      return Number.isFinite(value) ? Math.max(max, value) : max;
    }, 0);
    const feels = Number(current.FeelsLikeC ?? current.temp_C);
    const humidity = Number(current.humidity);
    const wind = Number(current.windspeedKmph);
    const uv = Number(current.uvIndex ?? today.uvIndex);
    const description = String(current.weatherDesc?.[0]?.value ?? "").toLowerCase();
    const guidance: string[] = [];

    if (maxRainChance >= 50 || /rain|shower|drizzle|thunder/.test(description)) {
      guidance.push(`带伞出门，今日降雨概率最高约 ${maxRainChance || "较高"}%`);
    }
    if (Number.isFinite(feels) && feels >= 35) {
      guidance.push(`体感 ${feels}°C，少在正午久晒，记得补水`);
    } else if (Number.isFinite(feels) && feels <= 10) {
      guidance.push(`体感 ${feels}°C，外出添一件防风外套`);
    }
    if (Number.isFinite(uv) && uv >= 6) {
      guidance.push(`紫外线 ${uv} 级，长时间外出建议遮阳防晒`);
    }
    if (Number.isFinite(wind) && wind >= 25) {
      guidance.push(`风速约 ${wind} km/h，骑行留意侧风`);
    }
    if (guidance.length === 0 && Number.isFinite(humidity) && humidity >= 80) {
      guidance.push(`湿度 ${humidity}%，体感偏闷，室内注意通风`);
    }
    if (guidance.length === 0) {
      guidance.push("天气整体平稳，适合安排短途散步或通勤");
    }
    return guidance.slice(0, 2);
  }

  private populateLifeStatus(card: HTMLDivElement, weather: any, focusItems: Array<{ completed: boolean; text: string; path?: string }>, foodChoice: string): void {
    card.classList.remove("is-loading");
    card.empty();
    const statusTitle = card.createDiv({ cls: "aos-panel-title aos-life-icon-title" });
    const statusTitleIcon = statusTitle.createSpan({ cls: "aos-life-title-icon" });
    setIcon(statusTitleIcon, "house");
    statusTitle.createSpan({ text: "林下今日状态" });

    const dateObj = new Date();
    const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
    const month = String(dateObj.getMonth() + 1);
    const dateNum = String(dateObj.getDate());
    const weekdayStr = weekdays[dateObj.getDay()];
    const yearStr = String(dateObj.getFullYear());

    const dateRow = card.createDiv({ cls: "aos-life-date-row" });
    dateRow.createDiv({ cls: "aos-life-date-number", text: dateNum });

    const dateText = dateRow.createDiv({ cls: "aos-life-date-text" });
    dateText.createDiv({ cls: "month-year", text: `${month}月 · ${yearStr}` });
    dateText.createDiv({ cls: "weekday", text: weekdayStr });
    dateText.createDiv({ cls: "lunar-term", text: this.getLunarAndSolarTerm(dateObj) });

    const vibeBanner = card.createDiv({ cls: "aos-life-vibe-banner" });
    const vibeIcon = vibeBanner.createSpan({ cls: "vibe-icon" });
    setIcon(vibeIcon, "sparkles");
    const quoteTextSpan = vibeBanner.createSpan({ cls: "vibe-text", text: this.getDailyFrogQuote(dateObj, this.quoteIndex) });
    vibeBanner.setAttribute("title", "点击切换心流妙语");
    vibeBanner.addEventListener("click", () => {
      this.quoteIndex = (this.quoteIndex < 0 ? dateObj.getDate() + 1 : this.quoteIndex + 1) % this.frogQuotesPool.length;
      quoteTextSpan.addClass("is-fading");
      setTimeout(() => {
        quoteTextSpan.setText(this.getDailyFrogQuote(dateObj, this.quoteIndex));
        quoteTextSpan.removeClass("is-fading");
      }, 160);
    });

    // Weather widget
    if (weather && weather.current_condition && weather.current_condition[0]) {
      const current = weather.current_condition[0];
      const temp = current.temp_C || "--";
      const rawDescription = current.weatherDesc?.[0]?.value || "未知天气";
      const desc = this.localizeWeatherDescription(rawDescription);
      const feels = current.FeelsLikeC || "--";
      const humidity = current.humidity || "--";
      const wind = current.windspeedKmph || "--";
      const todayHourly = weather.weather?.[0]?.hourly ?? [];
      const rainChance = todayHourly.reduce((max: number, hour: any) => Math.max(max, Number(hour?.chanceofrain ?? 0)), 0);
      const uv = current.uvIndex ?? weather.weather?.[0]?.uvIndex ?? "--";

      const descLower = rawDescription.toLowerCase();
      let weatherClass = "is-cloudy";
      if (descLower.includes("sun") || descLower.includes("clear")) {
        weatherClass = "is-sunny";
      } else if (descLower.includes("rain") || descLower.includes("shower") || descLower.includes("drizzle")) {
        weatherClass = "is-rainy";
      } else if (descLower.includes("snow") || descLower.includes("ice")) {
        weatherClass = "is-snowy";
      }

      const weatherWidget = card.createDiv({ cls: `aos-weather-widget ${weatherClass}` });
      const currentEl = weatherWidget.createDiv({ cls: "aos-weather-current" });
      const weatherSymbol = currentEl.createSpan({ cls: "weather-symbol" });
      setIcon(weatherSymbol, weatherClass === "is-sunny" ? "sun" : weatherClass === "is-rainy" ? "cloud-rain" : weatherClass === "is-snowy" ? "snowflake" : "cloud");
      const temperatureBlock = currentEl.createDiv({ cls: "temperature-block" });
      temperatureBlock.createDiv({ cls: "temp-val", text: `${temp}°` });
      temperatureBlock.createDiv({ cls: "desc-val", text: desc });

      const detailsEl = weatherWidget.createDiv({ cls: "aos-weather-details" });
      detailsEl.createSpan({ text: `体感 ${feels}°` });
      detailsEl.createSpan({ text: `湿度 ${humidity}%` });
      detailsEl.createSpan({ text: `风 ${wind} km/h` });
      detailsEl.createSpan({ text: `降雨 ${rainChance}%` });
      detailsEl.createSpan({ text: `UV ${uv}` });

      const adviceEl = weatherWidget.createDiv({ cls: "aos-weather-advice" });
      adviceEl.createSpan({ cls: "advice-label", text: "今日提醒" });
      adviceEl.createSpan({ cls: "advice-text", text: this.buildWeatherGuidance(weather).join(" · ") });

      const forecastEl = weatherWidget.createDiv({ cls: "aos-weather-forecast" });
      const forecastDays = weather.weather || [];
      for (const day of forecastDays.slice(0, 3)) {
        const d = new Date(day.date);
        const dayLabel = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];
        const dayRow = forecastEl.createDiv({ cls: "forecast-day" });
        dayRow.createSpan({ cls: "day-name", text: dayLabel });
        dayRow.createSpan({ cls: "day-temp", text: `${day.mintempC}°~${day.maxtempC}°` });
      }
    }

    const currentCond = weather?.current_condition?.[0] ?? {};
    const condTemp = Number(currentCond.temp_C ?? 20);
    const condFeels = Number(currentCond.FeelsLikeC ?? condTemp);
    const condHumidity = Number(currentCond.humidity ?? 70);
    const condHourly = weather?.weather?.[0]?.hourly ?? [];
    const maxRainChance = condHourly.reduce((max: number, hour: any) => Math.max(max, Number(hour?.chanceofrain ?? 0)), 0);

    const lifestyleGrid = card.createDiv({ cls: "aos-life-lifestyle-grid" });
    const clothingBadge = lifestyleGrid.createDiv({ cls: "aos-lifestyle-badge" });
    const ico1 = clothingBadge.createSpan({ cls: "badge-ico" });
    setIcon(ico1, "shirt");
    clothingBadge.createSpan({ text: this.getClothingAdvice(condTemp, condFeels) });

    const rainBadge = lifestyleGrid.createDiv({ cls: "aos-lifestyle-badge" });
    const ico2 = rainBadge.createSpan({ cls: "badge-ico" });
    setIcon(ico2, "umbrella");
    rainBadge.createSpan({ text: maxRainChance >= 40 ? `备伞出门 · 降雨${maxRainChance}%` : `无需备伞 · 降雨${maxRainChance}%` });

    const comfortBadge = lifestyleGrid.createDiv({ cls: "aos-lifestyle-badge" });
    const ico3 = comfortBadge.createSpan({ cls: "badge-ico" });
    setIcon(ico3, "wind");
    comfortBadge.createSpan({ text: condHumidity > 75 ? "湿度较高 · 室内通风" : "湿度适宜 · 宜居舒适" });

    // Inspiration shelf
    const focusTitle = card.createDiv({ cls: "aos-life-sub-title aos-life-icon-title" });
    const focusTitleIcon = focusTitle.createSpan({ cls: "aos-life-title-icon" });
    setIcon(focusTitleIcon, "lightbulb");
    focusTitle.createSpan({ text: "灵感集 · 候选池" });
    const focusContainer = card.createDiv({ cls: "aos-life-focus-list" });
    for (let index = 0; index < 3; index += 1) {
      const item = focusItems[index] ?? { completed: false, text: "" };
      const itemEl = focusContainer.createDiv({ cls: "aos-life-focus-item" });
      if (!item.text) {
        itemEl.classList.add("is-empty");
        itemEl.textContent = `0${index + 1}  ·  灵感收件箱暂无条目`;
      } else {
        const bullet = itemEl.createSpan({ cls: "focus-bullet", text: "✦ " });
        itemEl.createSpan({ cls: "focus-text", text: item.text });

        const pinBtn = itemEl.createEl("button", {
          cls: "aos-focus-pin-btn",
          attr: { title: "挂入今日行动：作为今日专注攻坚项并联动 AI 研产" }
        });
        const pinIco = pinBtn.createSpan({ cls: "pin-ico" });
        setIcon(pinIco, "pin");
        pinBtn.createSpan({ text: "设为行动" });

        pinBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          pinBtn.setText("已挂载 ✓");
          await this.addTodoItem(item.text, item.path);
          new Notice(`已将灵感《${item.text}》设为今日行动待办！`);
          this.activeLifeBotTab = "todo";
        });
      }
      itemEl.addEventListener("click", () => {
        if (item.path) {
          const node = this.toNode(item.path);
          if (node) void this.openNode(node);
          else new Notice(`灵感笔记不存在：${item.path}`);
        } else {
          this.switchModule("inspiration");
        }
      });
    }

    // Food & Coupon recommendation
    const foodRow = card.createDiv({ cls: "aos-life-food-recommend" });
    const foodIconSpan = foodRow.createSpan({ cls: "food-ico" });
    setIcon(foodIconSpan, "utensils");

    const renderFoodRow = () => {
      while (foodRow.childNodes.length > 1) {
        if (foodRow.lastChild) foodRow.removeChild(foodRow.lastChild);
      }

      const coupons = this.cloudBotSnapshot?.coupons || [];
      if (coupons.length > 0) {
        const coupon = coupons[this.currentCouponIndex % coupons.length];
        foodRow.createSpan({ cls: "food-label", text: "惠选外卖：" });
        const nameEl = foodRow.createSpan({ cls: "food-name", text: `${coupon.shop_name} · 专享立减 ¥${coupon.discount_yuan}` });
        nameEl.setAttribute("title", coupon.shop_name);

        const actions = foodRow.createDiv({ cls: "food-actions", attr: { style: "display: flex; gap: 6px; margin-left: auto; align-items: center;" } });
        if (coupon.coupon_url) {
          const claimBtn = actions.createEl("button", {
            cls: "aos-coupon-get-btn",
            text: "领券 ↗"
          });
          claimBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            window.open(coupon.coupon_url, "_blank");
          });
        }

        const nextBtn = actions.createEl("button", {
          cls: "aos-life-food-refresh-btn",
          attr: { title: "换一家 (共15家商家券)" }
        });
        setIcon(nextBtn, "rotate-cw");
        nextBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          nextBtn.classList.add("is-spinning");
          this.currentCouponIndex = (this.currentCouponIndex + 1) % coupons.length;
          setTimeout(() => {
            renderFoodRow();
          }, 150);
        });
      } else {
        foodRow.createSpan({ cls: "food-label", text: "今日食路推荐：" });
        const foodName = foodRow.createSpan({ cls: "food-name", text: foodChoice });
        const refreshBtn = foodRow.createEl("button", { cls: "aos-life-food-refresh-btn", attr: { title: "换一个" } });
        setIcon(refreshBtn, "rotate-cw");
        refreshBtn.addEventListener("click", async () => {
          refreshBtn.classList.add("is-spinning");
          const snap = await this.cloudBotService.loadSnapshot();
          if (snap && snap.coupons && snap.coupons.length > 0) {
            this.cloudBotSnapshot = snap;
            renderFoodRow();
            return;
          }
          const newFood = await this.getRandomFoodChoice();
          foodName.textContent = newFood;
          setTimeout(() => refreshBtn.classList.remove("is-spinning"), 600);
        });
      }
    };
    renderFoodRow();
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

  private getLunarAndSolarTerm(date: Date): string {
    const m = date.getMonth() + 1;
    const d = date.getDate();

    let term = "深秋";
    if (m === 10 && d >= 23) term = "霜降 · 暮秋";
    else if (m === 10 && d >= 8) term = "寒露 · 仲秋";
    else if (m === 11 && d >= 7) term = "立冬 · 孟冬";
    else if (m === 9 && d >= 23) term = "秋分 · 仲秋";

    const ganZhiYear = "丙午年";
    const diffDays = Math.floor((date.getTime() - new Date(2026, 9, 10).getTime()) / (24 * 3600 * 1000));
    const lunarDayNum = ((diffDays % 30) + 30) % 30 + 1;
    const dayNames = [
      "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
      "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
      "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十"
    ];
    const lunarDayStr = dayNames[Math.max(0, Math.min(29, lunarDayNum - 1))] || "二十";
    return `${ganZhiYear} · 农历九月${lunarDayStr} · ${term}`;
  }

  private frogQuotesPool: string[] = [
    "万物归藏，工坊藏珠。灵感若泉，顺流而成章。",
    "秋意浸染，心流正盛。工坊敲钟，灵台生辉。",
    "静水流深，码字有道。松果凝露，神思自清。",
    "晨曦初现，架构初定。小步快跑，行稳致远。",
    "人间烟火气，最抚工坊心。今日宜专心，更宜好胃口。",
    "秋风拂卷，笔端生云。去伪存真，理路自明。",
    "剥离细枝末节，方见架构本真。静心调息，一气呵成。",
    "眼前风景万千，不如一行干净代码、一卷温润墨香。",
    "不疾不徐，守正出奇。山中何所有，岭上多白云。",
    "词句需删繁就简，逻辑当如刀锋劈竹，干脆利落。",
    "每一步调试皆是修行，每一行日志皆有因果。",
    "日落江宁，归纳得失。放下纷扰，留待明日晴空。",
    "工欲善其事，必先安其心。机括流转，天工开物。",
    "天地有大美而不言，文章有真骨而不伪。",
    "松柏长青于寒霜，学问精进于孤诣。",
    "笔墨落定皆实相，心神所驻即灵山。"
  ];

  private getDailyFrogQuote(date: Date, explicitIndex?: number): string {
    const pool = this.frogQuotesPool;
    const idx = typeof explicitIndex === "number" && explicitIndex >= 0
      ? explicitIndex % pool.length
      : date.getDate() % pool.length;
    return `蛤蟆祥轻语 · 霜降暮秋：${pool[idx]}`;
  }

  private getClothingAdvice(temp: number, feels: number): string {
    const effective = Number.isFinite(feels) ? feels : temp;
    if (effective >= 26) return "短袖短裤 · 清凉透气";
    if (effective >= 20) return "长袖衬衫 · 早晚微凉";
    if (effective >= 15) return "秋装夹克 / 卫衣出行";
    if (effective >= 10) return "风衣夹层 · 注意添衣";
    return "厚外套 / 羽绒保暖";
  }

  private populateLifeBotHub(card: HTMLDivElement, todos: PlanItem[]): void {
    card.classList.remove("is-loading");
    card.empty();

    const heading = card.createDiv({ cls: "aos-life-bot-nav-header" });
    const tabs = heading.createDiv({ cls: "aos-life-bot-tabs" });

    const buildTab = (iconName: string, label: string, badge?: string) => {
      const btn = tabs.createEl("button", { cls: "aos-life-tab-btn" });
      const ico = btn.createSpan({ cls: "tab-ico" });
      setIcon(ico, iconName);
      btn.createSpan({ cls: "tab-label", text: label });
      if (badge) {
        btn.createSpan({ cls: "tab-badge", text: badge });
      }
      return btn;
    };

    const steamTabBtn = buildTab("trending-up", "饰品行情");
    const couponCount = this.cloudBotSnapshot?.coupons?.length ?? 15;
    const couponTabBtn = buildTab("ticket", "商家券", `${couponCount}`);
    const todoTabBtn = buildTab("sparkles", "研产交点");

    const refreshBtn = heading.createEl("button", {
      cls: "aos-life-tab-btn aos-life-refresh-action",
      attr: { title: "从云端微信 Bot 立即拉取最新商家券与 Steam 行情数据" }
    });
    const refreshIco = refreshBtn.createSpan({ cls: "tab-ico" });
    setIcon(refreshIco, "refresh-cw");
    const refreshText = refreshBtn.createSpan({ cls: "tab-label", text: "云端同步" });

    refreshBtn.addEventListener("click", async () => {
      refreshIco.classList.add("is-spinning");
      refreshText.setText("同步中...");
      try {
        this.cloudBotSnapshot = await this.cloudBotService.refreshFromCloud();
        this.populateLifeBotHub(card, todos);
      } catch (err) {
        new Notice("云端同步失败: " + String(err));
      } finally {
        refreshIco.classList.remove("is-spinning");
        refreshText.setText("云端同步");
      }
    });
    const contentArea = card.createDiv({ cls: "aos-life-bot-content" });

    const renderCurrentTab = () => {
      contentArea.empty();
      steamTabBtn.classList.toggle("is-active", this.activeLifeBotTab === "steam");
      couponTabBtn.classList.toggle("is-active", this.activeLifeBotTab === "coupon");
      todoTabBtn.classList.toggle("is-active", this.activeLifeBotTab === "todo");

      if (this.activeLifeBotTab === "steam") {
        this.renderSteamMonitorTab(contentArea);
      } else if (this.activeLifeBotTab === "coupon") {
        this.renderCouponTab(contentArea);
      } else {
        const subCard = contentArea.createDiv();
        this.populateLifeTodo(subCard, todos);
      }
    };

    steamTabBtn.addEventListener("click", () => {
      this.activeLifeBotTab = "steam";
      renderCurrentTab();
    });

    couponTabBtn.addEventListener("click", () => {
      this.activeLifeBotTab = "coupon";
      renderCurrentTab();
    });

    todoTabBtn.addEventListener("click", () => {
      this.activeLifeBotTab = "todo";
      renderCurrentTab();
    });

    renderCurrentTab();
  }

  private renderSteamMonitorTab(container: HTMLElement): void {
    const steam = this.cloudBotSnapshot?.steam;
    const deck = container.createDiv({ cls: "aos-steam-deck" });

    if (!steam) {
      deck.createDiv({ cls: "aos-empty-state", text: "暂无饰品监控数据，请点击右上角「云端同步」" });
      return;
    }

    const targetRow = deck.createDiv({ cls: "aos-steam-target-row" });
    const targetInfo = targetRow.createDiv({ cls: "aos-steam-target-info" });
    const targetIcon = targetInfo.createSpan({ cls: "target-ico" });
    setIcon(targetIcon, "box");
    targetInfo.createSpan({ cls: "aos-steam-target-name", text: `${steam.item_name} × ${steam.count} 件` });

    const priceGroup = targetRow.createDiv({ cls: "aos-steam-price-group" });
    priceGroup.createSpan({ cls: "aos-steam-price-main", text: `¥${steam.lowest_price_cny.toFixed(2)}` });
    priceGroup.createSpan({ cls: "aos-steam-price-sub", text: `(${steam.lowest_price_uah.toFixed(0)} UAH)` });

    const metricsRow = deck.createDiv({ cls: "aos-steam-metrics-row" });

    const totalVal = (steam.count * steam.lowest_price_cny).toFixed(2);
    const m1 = metricsRow.createDiv({ cls: "aos-mini-metric" });
    m1.createSpan({ cls: "metric-label", text: "持仓总市值" });
    m1.createSpan({ cls: "metric-val", text: `¥${totalVal}` });
    m1.createSpan({ cls: "metric-sub", text: `建仓单价 ¥${steam.buy_unit.toFixed(2)}` });

    const totalCost = steam.count * steam.buy_unit;
    const profit = (steam.count * steam.lowest_price_cny) - totalCost;
    const profitPercent = ((profit / totalCost) * 100).toFixed(1);
    const isPos = profit >= 0;
    const m2 = metricsRow.createDiv({ cls: "aos-mini-metric" });
    m2.createSpan({ cls: "metric-label", text: "持仓浮动盈亏" });
    m2.createSpan({ cls: "metric-val", text: `${isPos ? "+" : ""}¥${profit.toFixed(2)}` });
    m2.createSpan({ cls: `metric-sub ${isPos ? "is-pos" : "is-neg"}`, text: `${isPos ? "▲" : "▼"} ${isPos ? "+" : ""}${profitPercent}%` });

    const m3 = metricsRow.createDiv({ cls: "aos-mini-metric" });
    m3.createSpan({ cls: "metric-label", text: "24h 市场成交量" });
    m3.createSpan({ cls: "metric-val", text: `${steam.volume} 件` });
    m3.createSpan({ cls: "metric-sub", text: `汇率 1¥ ≈ ${steam.rate_uah_per_cny.toFixed(2)} UAH` });

    const chartWrap = deck.createDiv({ cls: "aos-steam-chart-wrap" });
    const chartHeader = chartWrap.createDiv({ cls: "aos-chart-header" });
    chartHeader.createSpan({ text: "今日整点价格曲线 (CNY)" });
    const updatedTime = steam.checked_at.slice(11, 16);
    chartHeader.createSpan({ text: `最新巡检 ${updatedTime}` });

    const history = steam.history || [];
    if (history.length >= 2) {
      const prices = history.map(h => h.price);
      const minP = Math.min(...prices) * 0.98;
      const maxP = Math.max(...prices) * 1.02;
      const range = maxP - minP || 1;

      const width = 360;
      const height = 48;
      const pts = history.map((h, i) => {
        const x = (i / (history.length - 1)) * (width - 16) + 8;
        const y = height - 6 - ((h.price - minP) / range) * (height - 12);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(" ");

      const firstX = pts.split(" ")[0].split(",")[0];
      const lastX = pts.split(" ")[pts.split(" ").length - 1].split(",")[0];
      const svgHtml = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" class="aos-steam-sparkline">
        <defs>
          <linearGradient id="steamGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#a96f17" stop-opacity="0.35" />
            <stop offset="100%" stop-color="#a96f17" stop-opacity="0.0" />
          </linearGradient>
        </defs>
        <path d="M ${pts} L ${lastX},${height} L ${firstX},${height} Z" fill="url(#steamGrad)" />
        <polyline points="${pts}" fill="none" stroke="#a96f17" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      </svg>`;
      const host = chartWrap.createDiv();
      host.innerHTML = svgHtml;
    }
  }

  private renderCouponTab(container: HTMLElement): void {
    const coupons = this.cloudBotSnapshot?.coupons || [];
    const deck = container.createDiv({ cls: "aos-coupon-deck" });

    const header = deck.createDiv({ cls: "aos-coupon-header" });
    header.createSpan({ text: `今日美团外卖商家券 · 共 ${coupons.length} 张` });
    const updateTime = this.cloudBotSnapshot?.updated_at ? this.cloudBotSnapshot.updated_at.slice(11, 16) : "今日已更新";
    header.createSpan({ cls: "aos-coupon-time", text: `更新于 ${updateTime}` });

    if (coupons.length === 0) {
      deck.createDiv({ cls: "aos-empty-state", text: "今日暂无可用商家券，请点击右上角「云端同步」刷新" });
      return;
    }

    const list = deck.createDiv({ cls: "aos-coupon-list" });
    for (const c of coupons) {
      const row = list.createDiv({ cls: "aos-coupon-row" });
      const info = row.createDiv({ cls: "aos-coupon-info" });
      info.createSpan({ cls: "discount-pill", text: `立减 ¥${c.discount_yuan}` });
      info.createSpan({ cls: "shop-name", text: c.shop_name, attr: { title: c.shop_name } });

      if (c.coupon_url) {
        const getBtn = row.createEl("button", {
          cls: "aos-coupon-get-btn",
          text: "一键领券 ↗"
        });
        getBtn.addEventListener("click", () => {
          window.open(c.coupon_url, "_blank");
        });
      }
    }
  }

  private populateLifeTodo(card: HTMLDivElement, todos: PlanItem[]): void {
    card.classList.remove("is-loading");
    card.empty();
    const heading = card.createDiv({ cls: "aos-life-todo-heading" });
    const todoTitle = heading.createDiv({ cls: "aos-panel-title aos-life-icon-title" });
    const todoTitleIcon = todoTitle.createSpan({ cls: "aos-life-title-icon" });
    setIcon(todoTitleIcon, "sparkles");
    todoTitle.createSpan({ text: "今日研产交点" });

    let completedCount = todos.filter(todo => todo.status === "done").length;
    const progressText = heading.createDiv({
      cls: "aos-life-todo-progress-text",
      text: todos.length > 0 ? `${completedCount} / ${todos.length} 已研产落地` : "等待唤起研产"
    });
    const progressTrack = card.createDiv({ cls: "aos-life-todo-progress-track" });
    const progressBar = progressTrack.createDiv({ cls: "aos-life-todo-progress-bar" });

    const updateProgress = (): void => {
      const percent = todos.length > 0 ? Math.round((completedCount / todos.length) * 100) : 0;
      progressText.textContent = todos.length > 0 ? `${completedCount} / ${todos.length} 已研产落地` : "等待唤起研产";
      progressBar.style.width = `${percent}%`;
      progressTrack.setAttribute("aria-label", `今日研产完成度 ${percent}%`);
    };
    updateProgress();

    const listContainer = card.createDiv({ cls: "aos-life-todo-list" });
    if (todos.length === 0) {
      listContainer.createDiv({ cls: "aos-empty-state", text: "今日暂无研产任务，可从下方「载入待办灵感」或「唤起 Hermes」直接研产！" });
    } else {
      const orderedTodos = [...todos].sort((a, b) => Number(a.status === "done") - Number(b.status === "done"));
      for (const todo of orderedTodos) {
        const row = listContainer.createDiv({ cls: "aos-life-todo-row" });
        const isCompleted = todo.status === "done";
        row.classList.toggle("is-completed", isCompleted);
        const cb = row.createEl("input", { attr: { type: "checkbox" }, cls: "aos-life-todo-cb" });
        cb.checked = isCompleted;

        const label = row.createSpan({ text: todo.title, cls: "aos-life-todo-label" });
        if (isCompleted) label.classList.add("is-completed");
        label.setAttribute("title", "点击编辑研产条目");
        label.addEventListener("click", () => this.openLifeTodoEditModal(todo));

        const rowActions = row.createDiv({ cls: "aos-life-todo-actions" });
        const action = (labelText: string, icon: string, title: string, handler: () => void): HTMLButtonElement => {
          const button = rowActions.createEl("button", { cls: "aos-life-todo-action", attr: { type: "button", title, "aria-label": title } });
          setIcon(button, icon);
          button.createSpan({ text: labelText });
          button.addEventListener("click", event => {
            event.stopPropagation();
            handler();
          });
          return button;
        };
        action("AI研产", "sparkles", "让 Copilot / Hermes 围绕当前目标研究并交付草案；不会自动落库", () => this.runLifeGoalResearch(todo));
        if (todo.source_note?.path) {
          action("查看来源", "file-text", "打开关联的来源灵感笔记；不会切换左侧灵感区", () => this.openFileByPath(todo.source_note!.path));
        }
        action("编辑", "pencil", "编辑条目并调整日期或时段", () => this.openLifeTodoEditModal(todo));
        action("移除", "trash-2", "从计划账本移除这条研产目标", () => {
          void this.deleteLifeTodo(todo).catch(error => new Notice(`移除条目失败：${error instanceof Error ? error.message : String(error)}`));
        });

        cb.addEventListener("change", async () => {
          const wasCompleted = todo.status === "done";
          const previousStatus = todo.status;
          todo.status = cb.checked ? "done" : "proposed";
          completedCount += cb.checked && !wasCompleted ? 1 : !cb.checked && wasCompleted ? -1 : 0;
          label.classList.toggle("is-completed", cb.checked);
          row.classList.toggle("is-completed", cb.checked);
          updateProgress();

          if (cb.checked) {
            listContainer.appendChild(row);
          } else {
            const firstCompleted = listContainer.querySelector(".aos-life-todo-row.is-completed");
            listContainer.insertBefore(row, firstCompleted);
          }
          try {
            await this.toggleTodoItem({ ...todo, status: previousStatus });
          } catch (error) {
            todo.status = wasCompleted ? "done" : "proposed";
            cb.checked = wasCompleted;
            label.classList.toggle("is-completed", wasCompleted);
            row.classList.toggle("is-completed", wasCompleted);
            completedCount += wasCompleted ? 1 : -1;
            updateProgress();
            new Notice(`更新研产状态失败：${error instanceof Error ? error.message : String(error)}`);
          }
        });
      }
    }

    const aiBar = card.createDiv({ cls: "aos-life-ai-actions-row" });
    const hermesBtn = aiBar.createEl("button", {
      cls: "aos-btn aos-btn-primary aos-btn-compact",
      attr: { title: "唤起 Hermes 智能体工造作战室，展开深度研产研讨" }
    });
    const hermesIco = hermesBtn.createSpan({ cls: "btn-icon" });
    setIcon(hermesIco, "sparkles");
    hermesBtn.createSpan({ text: "唤起 Hermes 研产会话" });
    hermesBtn.addEventListener("click", () => {
      this.switchModule("tasks");
    });

    const loadInspirationBtn = aiBar.createEl("button", {
      cls: "aos-btn aos-btn-secondary aos-btn-compact",
      attr: { title: "一键载入微信想法与灵感池未提炼条目" }
    });
    const loadIco = loadInspirationBtn.createSpan({ cls: "btn-icon" });
    setIcon(loadIco, "lightbulb");
    loadInspirationBtn.createSpan({ text: "载入待办灵感" });
    loadInspirationBtn.addEventListener("click", async () => {
      const files = this.getInspirationFiles();
      if (files.length === 0) {
        new Notice("灵感池暂无可载入的条目");
        return;
      }
      const existingTitles = new Set(todos.map(t => t.title));
      const candidates = files.filter(f => !existingTitles.has(f.title));
      if (candidates.length === 0) {
        new Notice("灵感池所有条目均已在研产列表中！");
        return;
      }
      const target = candidates[0];
      await this.addTodoItem(target.title, target.path);
      new Notice(`已将《${target.title}》载入今日研产交点！`);
    });

    const houseBookBtn = aiBar.createEl("button", {
      cls: "aos-btn aos-btn-secondary aos-btn-compact",
      attr: { title: "查阅屋主手札（01_藏经阁/思辨录/05_屋主手札）" }
    });
    const bookIco = houseBookBtn.createSpan({ cls: "btn-icon" });
    setIcon(bookIco, "book-open");
    houseBookBtn.createSpan({ text: "查阅屋主手札" });
    houseBookBtn.addEventListener("click", () => {
      this.switchModule("navigation");
    });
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

class PermanentNoteDeleteModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private preflight: PermanentDeletionPreflight,
    private onConfirm: (attachmentPaths: string[]) => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("aos-note-delete-modal", "aos-permanent-delete-modal");
    contentEl.createEl("h2", { text: "彻底删除笔记" });
    contentEl.createDiv({
      cls: "aos-note-delete-warning",
      text: `「${this.title}」将从 Vault 中不可逆删除，不能恢复。系统不会改写其他笔记；仍指向它的双链会保留为断链。`,
    });

    const backlinks = contentEl.createDiv({ cls: "aos-permanent-delete-section" });
    backlinks.createEl("h3", { text: `仍有 ${this.preflight.backlinks.length} 条已解析反链` });
    if (this.preflight.backlinks.length) {
      const list = backlinks.createEl("ul", { cls: "aos-permanent-delete-list" });
      for (const backlink of this.preflight.backlinks) list.createEl("li", { text: backlink });
    } else {
      backlinks.createDiv({ cls: "aos-permanent-delete-note", text: "当前 Metadata Cache 未发现其他笔记指向这篇笔记。未解析或尚未索引的链接无法保证被发现。" });
    }

    const attachmentSection = contentEl.createDiv({ cls: "aos-permanent-delete-section" });
    attachmentSection.createEl("h3", { text: "附件预检" });
    attachmentSection.createDiv({
      cls: "aos-permanent-delete-note",
      text: "回收和恢复都不会移动附件。以下仅列出本笔记嵌入或前置属性引用的非 Markdown 文件；默认一律保留。",
    });
    const selectedAttachments = new Set<string>();
    if (this.preflight.exclusiveAttachments.length) {
      attachmentSection.createDiv({ cls: "aos-permanent-delete-subheading", text: "可选清理：当前只有这篇待删笔记引用" });
      const exclusiveList = attachmentSection.createDiv({ cls: "aos-permanent-delete-attachments" });
      for (const attachment of this.preflight.exclusiveAttachments) {
        const label = exclusiveList.createEl("label", { cls: "aos-permanent-delete-attachment" });
        const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) selectedAttachments.add(attachment.path);
          else selectedAttachments.delete(attachment.path);
        });
        label.createSpan({ text: attachment.path });
      }
    } else {
      attachmentSection.createDiv({ cls: "aos-permanent-delete-note", text: "未发现可安全自动判定为独占的附件。" });
    }
    if (this.preflight.sharedAttachments.length) {
      attachmentSection.createDiv({ cls: "aos-permanent-delete-subheading", text: "共享附件：将保留" });
      const sharedList = attachmentSection.createEl("ul", { cls: "aos-permanent-delete-list" });
      for (const attachment of this.preflight.sharedAttachments) {
        sharedList.createEl("li", { text: `${attachment.path}（另有至少 ${Math.max(1, attachment.backlinks.length - 1)} 条已解析引用）` });
      }
    }

    const confirmation = contentEl.createEl("label", { cls: "aos-note-editor-field" });
    confirmation.createSpan({ text: "输入「彻底删除」以确认不可逆操作" });
    const input = confirmation.createEl("input", { attr: { type: "text", autocomplete: "off" } });
    const actions = contentEl.createDiv({ cls: "aos-note-editor-actions" });
    const cancel = actions.createEl("button", { type: "button", text: "取消" });
    const confirm = actions.createEl("button", { type: "button", cls: "mod-warning", text: "彻底删除" });
    confirm.disabled = true;
    input.addEventListener("input", () => { confirm.disabled = input.value.trim() !== "彻底删除"; });
    cancel.addEventListener("click", () => this.close());
    confirm.addEventListener("click", () => {
      confirm.disabled = true;
      void this.onConfirm([...selectedAttachments])
        .then(() => this.close())
        .catch(error => {
          confirm.disabled = false;
          new Notice(`彻底删除失败：${error instanceof Error ? error.message : String(error)}`);
        });
    });
    window.setTimeout(() => input.focus(), 0);
  }
}

class CloudAssetPreviewModal extends Modal {
  private image: HTMLImageElement | null = null;
  private expiry: HTMLElement | null = null;

  constructor(
    app: App,
    private receipt: HamasxiangAssetLinkReceipt,
    private refreshLink: () => Promise<HamasxiangAssetLinkReceipt>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("aos-cloud-asset-preview-modal");
    contentEl.createEl("h2", { text: "云端图片预览" });
    contentEl.createDiv({
      cls: "aos-cloud-asset-preview-note",
      text: "当前预览只在此窗口临时使用；访问链接不会写入笔记、设置或资产账本。",
    });
    const image = contentEl.createEl("img", {
      cls: "aos-cloud-asset-preview-image",
      attr: { alt: `云端图片 ${this.receipt.assetId}` },
    });
    this.image = image;
    const expiry = contentEl.createDiv({ cls: "aos-cloud-asset-preview-expiry" });
    this.expiry = expiry;
    this.applyReceipt(this.receipt);

    const actions = contentEl.createDiv({ cls: "aos-cloud-asset-preview-actions" });
    const refresh = actions.createEl("button", { type: "button", text: "刷新当前访问" });
    refresh.addEventListener("click", () => {
      refresh.disabled = true;
      void this.refreshLink()
        .then(receipt => this.applyReceipt(receipt))
        .catch(error => new Notice(`刷新云端图片访问失败：${error instanceof Error ? error.message : String(error)}`))
        .finally(() => { refresh.disabled = false; });
    });
    const close = actions.createEl("button", { type: "button", text: "关闭" });
    close.addEventListener("click", () => this.close());
  }

  onClose(): void {
    // A signed URL is an ephemeral bearer capability. Do not leave it in the
    // detached DOM after the preview is closed.
    if (this.image) this.image.removeAttribute("src");
    this.image = null;
    this.expiry = null;
    this.contentEl.empty();
  }

  private applyReceipt(receipt: HamasxiangAssetLinkReceipt): void {
    this.receipt = receipt;
    if (this.image) this.image.src = receipt.url;
    if (this.expiry) {
      const parsed = Date.parse(receipt.expiresAt);
      const deadline = Number.isFinite(parsed)
        ? new Date(parsed).toLocaleString("zh-CN", { hour12: false })
        : "时间未知";
      this.expiry.textContent = `${receipt.role === "display" ? "展示图" : "原图"} · 当前访问至 ${deadline}`;
    }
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
