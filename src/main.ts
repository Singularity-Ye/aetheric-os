import { FileSystemAdapter, Notice, Plugin, TFile, TFolder, WorkspaceLeaf, addIcon } from "obsidian";
import { AethericShellView, AETHERIC_SHELL_VIEW } from "./aetheric/AethericShellView";
import { AethericStore } from "./aetheric/AethericStore";
import { LogBus } from "./aetheric/LogBus";
import { NativeUiService } from "./aetheric/NativeUiService";
import { LayoutCoordinator } from "./aetheric/LayoutCoordinator";
import { PlanLedgerService } from "./aetheric/PlanLedgerService";
import { VaultIndexService } from "./aetheric/VaultIndexService";
import { HamasxiangAdapter } from "./aetheric/HamasxiangAdapter";
import { CompatAdapter } from "./aetheric/CompatAdapter";
import { AethericShellState } from "./aetheric/types";
import {
  ScriptoriumSettings,
  DEFAULT_SETTINGS,
  DEFAULT_IMAGE_GOVERNANCE,
  ScriptoriumSettingTab,
  mergeSettings,
  normalizeImageGovernanceHistory,
} from "./settings";
import { ChildProcess, spawn, execFile } from "child_process";
import * as path from "path";
import * as fs from "fs";
import { ProcessRegistry } from "./aetheric/operations/ProcessRegistry";
import { WorkerControlAdapter } from "./aetheric/operations/WorkerControlAdapter";
import { AnalyticsService } from "./aetheric/operations/AnalyticsService";
import { HamasxiangOperationsService } from "./aetheric/operations/HamasxiangOperationsService";
import { NavigationHistoryService } from "./aetheric/NavigationHistoryService";
import { ImageGovernanceService } from "./aetheric/ImageGovernanceService";
import { PathResolver } from "./aetheric/PathResolver";
import { AgentGatewayService } from "./aetheric/gateway/AgentGateway";
import { VaultToolHandler } from "./aetheric/gateway/VaultToolHandler";
import { AethericDiagnosticsModal } from "./aetheric/pages/AethericDiagnosticsModal";
import { HtmlDemoPopover } from "./aetheric/ui/HtmlDemoPopover";
import { resolveProtocolNoteFile } from "./aetheric/DocMediaResolver";


export interface DaemonProbe {
  online: boolean;
  service?: string;
  version?: string;
  activeJobs: number;
  pid?: number;
  instance_id?: string;
  error?: string;
}

export type DaemonOwnership = "offline" | "managed" | "external";

export default class ScriptoriumPlugin extends Plugin {
  settings: ScriptoriumSettings = structuredClone(DEFAULT_SETTINGS);
  store!: AethericStore;
  logBus = new LogBus();
  nativeUi = new NativeUiService();
  layoutCoordinator!: LayoutCoordinator;
  planLedger!: PlanLedgerService;
  htmlDemoPopover!: HtmlDemoPopover;
  navigationHistory!: NavigationHistoryService;
  indexService!: VaultIndexService;
  hamasxiangAdapter!: HamasxiangAdapter;
  daemonProcess: ChildProcess | null = null;
  daemonOwnership: DaemonOwnership = "offline";
  daemonState: "idle" | "starting" | "stopping" = "idle";
  currentInstanceId: string | null = null;

  getVaultPath(): string {
    const adapter = this.app.vault.adapter;
    if (adapter instanceof FileSystemAdapter) {
      return adapter.getBasePath();
    }
    return "";
  }

  processRegistry!: ProcessRegistry;
  workerControl!: WorkerControlAdapter;
  analyticsService!: AnalyticsService;
  hamasxiangOperations!: HamasxiangOperationsService;
  imageGovernance!: ImageGovernanceService;
  pathResolver!: PathResolver;
  agentGateway!: AgentGatewayService;

  openDiagnosticsModal(): void {
    new AethericDiagnosticsModal(this.app, this).open();
  }

  toggleDevTools(): void {
    CompatAdapter.toggleDevTools(this.app);
  }

  private handleGlobalError = (event: ErrorEvent): void => {
    const msg = event?.message || "运行时未捕获错误";
    const file = event?.filename ? event.filename.split(/[\\/]/).pop() : "";
    const loc = file ? ` (${file}:${event.lineno}:${event.colno})` : "";
    this.logBus.append("error", "Runtime", `${msg}${loc}`);
  };

  private handleUnhandledRejection = (event: PromiseRejectionEvent): void => {
    const reason = event?.reason;
    const msg = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
    this.logBus.append("error", "Async", `未捕获异步异常: ${msg}`);
  };

  private saveTimer: number | null = null;
  private pollTimeout: number | null = null;
  private scheduleLedgerRefreshTimer: number | null = null;

  async onload(): Promise<void> {
    window.addEventListener("error", this.handleGlobalError);
    window.addEventListener("unhandledrejection", this.handleUnhandledRejection);
    // Register custom minimalist Lucide frog icon (mathematically centered & scaled)
    addIcon("frog", `<g transform="translate(8, 8) scale(3.5)" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M3 12a9 9 0 0 1 15 0"/><path d="M5 18a3 3 0 0 1 6 0"/><path d="M13 18a3 3 0 0 1 6 0"/><path d="M8 12a4 4 0 0 1 8 0"/><path d="M12 4v4"/><path d="M10 8h4"/><path d="M4 12V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4"/><path d="M3 14v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/></g>`);

    // Register custom minimalist Lucide pinecone icon (mathematically centered & scaled)
    addIcon("pinecone", `<g transform="translate(8, 8) scale(3.5)" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="M12 2C11 3 9 6 9 9c0 4 3 8 3 11 0-3 3-7 3-11 0-3-2-6-3-7z" /><path d="M12 6c-2 1-4 3-5 5.5.8.5 1.7.5 2.5 0" /><path d="M12 6c2 1 4 3 5 5.5-.8.5-1.7.5-2.5 0" /><path d="M12 10c-3 1.5-5 4-5.5 7 1.2.3 2.5-.2 3.5-1" /><path d="M12 10c3 1.5 5 4 5.5 7-1.2.3-2.5-.2-3.5-1" /><path d="M12 14c-2 1-3.5 2.5-4 4.5 1.3 0 2.5-.8 3-1.5" /><path d="M12 14c2 1 3.5 2.5 4 4.5-1.3 0-2.5-.8-3-1.5" /></g>`);

    await this.loadSettings();
    this.pathResolver = new PathResolver(this.app, () => this.settings.pathSchema);
    const vaultToolHandler = new VaultToolHandler(this.app, this.pathResolver);
    this.agentGateway = new AgentGatewayService(this.settings.agentGateway, vaultToolHandler);
    this.registerEvent(this.app.vault.on("create", () => this.pathResolver.invalidateCache()));
    this.registerEvent(this.app.vault.on("delete", () => this.pathResolver.invalidateCache()));
    this.registerEvent(this.app.vault.on("rename", () => this.pathResolver.invalidateCache()));
    this.layoutCoordinator = new LayoutCoordinator(this.app, this.nativeUi);
    this.planLedger = new PlanLedgerService(this.app);
    this.htmlDemoPopover = new HtmlDemoPopover(this.app);
    this.htmlDemoPopover.registerGlobalHooks(this);
    this.registerObsidianProtocolHandler("aetheric-open", async params => {
      const target = String(params.path ?? params.file ?? "").trim();
      await this.openNoteInAetheric(target, {
        mode: typeof params.mode === "string" ? params.mode : undefined,
        newTab: params.newTab === "true" || params.newTab === "1",
      });
    });
    this.store = new AethericStore(this.settings.shellState, state => {
      this.settings.shellState = state;
      this.scheduleSave();
    });
    this.navigationHistory = new NavigationHistoryService(this.app);
    this.navigationHistory.start();
    this.indexService = new VaultIndexService(this.app, this);
    this.indexService.start();

    this.processRegistry = new ProcessRegistry();
    this.workerControl = new WorkerControlAdapter(this);
    this.analyticsService = new AnalyticsService(this);
    this.analyticsService.start();
    this.hamasxiangOperations = new HamasxiangOperationsService(this, this.processRegistry);
    this.hamasxiangAdapter = new HamasxiangAdapter(
      this.logBus,
      "http://127.0.0.1:8765",
      this.settings.hamasxiangDaemonToken,
      () => this.settings.hamasxiangSystemPath,
    );
    this.imageGovernance = new ImageGovernanceService(
      this.app,
      this,
      this.logBus,
      () => this.settings.imageGovernance,
      this.hamasxiangAdapter,
      () => this.settings.imageGovernanceHistory,
      async history => {
        this.settings.imageGovernanceHistory = normalizeImageGovernanceHistory(history);
        await this.saveSettings();
      },
    );
    this.imageGovernance.start();

    void this.cleanupExpiredTempFiles();
    void this.startDaemon();

    let currentInterval = 15000;
    const poll = async () => {
      try {
        const snapshot = await this.hamasxiangAdapter.refresh(false);
        if (snapshot.online) {
          currentInterval = 15000;
        } else {
          currentInterval = Math.min(currentInterval * 1.5, 120000);
        }
      } catch (e) {
        currentInterval = Math.min(currentInterval * 1.5, 120000);
      }
      this.pollTimeout = window.setTimeout(() => void poll(), currentInterval);
    };
    void poll();

    this.addSettingTab(new ScriptoriumSettingTab(this.app, this));
    this.registerView(AETHERIC_SHELL_VIEW, leaf => new AethericShellView(leaf, this));

    this.addRibbonIcon("sparkles", "松果天工台 · Aetheric OS", () => void this.activateView());

    this.addCommand({
      id: "open-aetheric-os",
      name: "打开松果天工台 · Aetheric OS",
      callback: () => void this.activateView(),
    });
    this.addCommand({
      id: "restore-native-obsidian-ui",
      name: "安全恢复 Obsidian 原生界面",
      callback: () => void this.restoreNativeUi(),
    });
    this.addCommand({
      id: "enable-aetheric-shell-ui",
      name: "重新启用 Aetheric OS 统一外壳",
      callback: () => void this.enableAethericUi(),
    });
    this.addCommand({
      id: "reload-obsidian-app",
      name: "重新加载 Obsidian 窗口 (Reload Window)",
      callback: () => {
        CompatAdapter.reloadObsidianWindow(this.app);
      },
    });
    this.addCommand({
      id: "toggle-developer-tools",
      name: "打开/关闭开发者工具 (Toggle DevTools / F12)",
      callback: () => {
        this.toggleDevTools();
      },
    });
    this.addCommand({
      id: "open-system-diagnostics",
      name: "天工台：打开故障自检与系统诊断中心",
      callback: () => {
        this.openDiagnosticsModal();
      },
    });
    this.addCommand({
      id: "refresh-plan-ledger-snapshot",
      name: "Refresh Aetheric plan ledger snapshot",
      callback: async () => {
        const snapshot = await this.planLedger.refreshTodaySnapshot();
        this.logBus.append("success", "plan.ledger", `Plan snapshot refreshed: ${snapshot.items.length} items`);
        new Notice(`Plan snapshot refreshed: ${snapshot.items.length} items`);
      },
    });
    this.addCommand({
      id: "image-governance-scan",
      name: "图片治理：扫描仓库",
      callback: () => void this.imageGovernance.scanNow(false),
    });
    this.addCommand({
      id: "image-governance-compress",
      name: "图片治理：打开历史图片候选清单",
      callback: () => void (async () => {
        await this.activateView();
        const leaf = this.app.workspace.getLeavesOfType(AETHERIC_SHELL_VIEW)[0];
        if (leaf?.view instanceof AethericShellView) leaf.view.showImageGovernanceCandidates();
      })(),
    });
    this.addCommand({
      id: "image-governance-compress-active-image",
      name: "图片治理：压缩当前图片（单张）并修复引用",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!(file instanceof TFile)
          || !["png", "jpg", "jpeg"].includes(file.extension.toLowerCase())) return false;
        if (!checking) {
          void this.imageGovernance
            .governSingleImageNow(file.path, { ignoreMinBytes: true })
            .then(snapshot => {
              if (snapshot.converted > 0) {
                new Notice("当前图片已压缩、修复引用并保留原图；云仓登记已提交");
              } else {
                new Notice("当前图片未生成 WebP：压缩收益不足或目标路径被占用");
              }
            })
            .catch(error => {
              const message = error instanceof Error ? error.message : String(error);
              new Notice(`单图治理失败：${message}`);
            });
        }
        return true;
      },
    });
    this.addCommand({
      id: "image-governance-reconcile-existing",
      name: "图片治理：补登记已有 WebP（最多 20 对）",
      callback: () => void this.imageGovernance.reconcileExistingDerivativesNow(20),
    });
    this.addCommand({
      id: "image-governance-register-in-place",
      name: "图片治理：原位登记当前图片或笔记配图（不转换、不上传）",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!(file instanceof TFile) || !["md", "png", "jpg", "jpeg", "webp"].includes(file.extension.toLowerCase())) return false;
        if (!checking) {
          void this.imageGovernance.registerFileImagesInPlace(file).then(receipt => {
            new Notice(`图片原位登记：成功 ${receipt.registered}/${receipt.total}，失败 ${receipt.failed}；详情见日志`);
          }).catch(error => new Notice(`图片登记失败：${error instanceof Error ? error.message : String(error)}`));
        }
        return true;
      },
    });
    this.addCommand({
      id: "aetheric-history-back",
      name: "Aetheric 历史导航：后退",
      hotkeys: [{ modifiers: ["Alt"], key: "ArrowLeft" }],
      checkCallback: checking => {
        if (!this.navigationHistory?.isNavigationSurfaceActive()) return false;
        if (!checking) void this.navigationHistory.navigate(-1);
        return true;
      },
    });
    this.addCommand({
      id: "aetheric-history-forward",
      name: "Aetheric 历史导航：前进",
      hotkeys: [{ modifiers: ["Alt"], key: "ArrowRight" }],
      checkCallback: checking => {
        if (!this.navigationHistory?.isNavigationSurfaceActive()) return false;
        if (!checking) void this.navigationHistory.navigate(1);
        return true;
      },
    });
    this.addCommand({
      id: "copy-selected-node-relative-path",
      name: "复制当前节点的 Vault 相对路径",
      hotkeys: [{ modifiers: ["Ctrl", "Shift"], key: "C" }],
      checkCallback: checking => {
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement && (
          activeElement.matches("input, textarea, [contenteditable='true']")
        )) return false;

        const view = this.app.workspace.getLeavesOfType(AETHERIC_SHELL_VIEW)
          .map(leaf => leaf.view)
          .find(candidate => candidate instanceof AethericShellView) as AethericShellView | undefined;
        const path = view?.getSelectedCopyPath() ?? view?.getSelectedNodePath();
        if (!path) return false;
        if (!checking) void this.copySelectedNodePath(path);
        return true;
      },
    });

    this.registerEvent(this.app.workspace.on("file-open", file => this.recordRecentFile(file)));
    this.registerEvent(this.app.workspace.on("active-leaf-change", leaf => {
      if (!leaf || !this.store) return;
      const leafContainer = (leaf as any).containerEl as HTMLElement | undefined;
      if (leafContainer?.closest(".mod-left-split, .mod-right-split")) return;
      this.layoutCoordinator.handleActiveView(leaf.view.getViewType(), this.settings.nativeUiHidden);
      if (leaf.view instanceof AethericShellView) leaf.view.handleShellActivated();
    }));

    this.app.workspace.onLayoutReady(() => {
      void this.initializeShell();
    });

    const triggerExternalLedgerRefresh = (file: unknown): void => {
      if (!(file instanceof TFile)) return;
      if (!file.path.startsWith("08_密室/生活计划/_events/") || file.extension !== "jsonl") return;
      if (Date.now() - this.planLedger.lastLocalLedgerWriteAt < 400) return;
      if (this.scheduleLedgerRefreshTimer !== null) window.clearTimeout(this.scheduleLedgerRefreshTimer);
      this.scheduleLedgerRefreshTimer = window.setTimeout(() => {
        this.scheduleLedgerRefreshTimer = null;
        const leaves = this.app.workspace.getLeavesOfType(AETHERIC_SHELL_VIEW);
        for (const leaf of leaves) {
          if (leaf.view instanceof AethericShellView) {
            leaf.view.refreshScheduleIfActive();
          }
        }
      }, 240);
    };

    this.registerEvent(this.app.vault.on("create", file => triggerExternalLedgerRefresh(file)));
    this.registerEvent(this.app.vault.on("modify", file => {
      if (file instanceof TFile && file.path === ".agents/chat/dialog.md") {
        const leaves = this.app.workspace.getLeavesOfType(AETHERIC_SHELL_VIEW);
        for (const leaf of leaves) {
          if (leaf.view instanceof AethericShellView) {
            leaf.view.renderContext();
          }
        }
      }
      triggerExternalLedgerRefresh(file);
    }));
  }

  onunload(): void {
    window.removeEventListener("error", this.handleGlobalError);
    window.removeEventListener("unhandledrejection", this.handleUnhandledRejection);
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    if (this.pollTimeout !== null) window.clearTimeout(this.pollTimeout);
    if (this.scheduleLedgerRefreshTimer !== null) window.clearTimeout(this.scheduleLedgerRefreshTimer);
    this.hamasxiangAdapter?.dispose();
    this.navigationHistory?.destroy();
    this.htmlDemoPopover?.destroy();
    this.imageGovernance?.stop();
    this.layoutCoordinator?.restore();
    if (this.analyticsService) {
      this.analyticsService.destroy();
    }
    if (this.processRegistry) {
      // Stop only temporary preview developer servers when unloading the plugin
      void this.processRegistry.kill("preview");
    }
    if (this.settings.stopDaemonOnUnload) {
      void this.stopDaemon();
    }
  }

  async probeDaemonHealth(timeoutMs = 2000): Promise<DaemonProbe> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    const token = this.settings.hamasxiangDaemonToken;
    const headers = new Headers();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    try {
      const response = await fetch("http://127.0.0.1:8765/health", {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      window.clearTimeout(timer);
      if (!response.ok) {
        return { online: false, activeJobs: 0, error: `HTTP ${response.status}` };
      }
      const data = await response.json() as any;
      if (data && data.ok === true && data.service === "hamaxiang-daemon") {
        return {
          online: true,
          service: data.service,
          version: data.version,
          activeJobs: typeof data.active_jobs === "number" ? data.active_jobs : 0,
          pid: typeof data.pid === "number" ? data.pid : undefined,
          instance_id: typeof data.instance_id === "string" ? data.instance_id : undefined,
        };
      }
      return { online: false, activeJobs: 0, error: "未知服务类型" };
    } catch (e) {
      window.clearTimeout(timer);
      return { online: false, activeJobs: 0, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async startDaemon(): Promise<boolean> {
    if (this.daemonState !== "idle") {
      new Notice("正在处理其他进程状态，请稍后...");
      return false;
    }
    this.daemonState = "starting";
    try {
      let savedJson: { pid?: number; instance_id?: string; started_at?: number } | null = null;
      try {
        const vaultPath = this.getVaultPath();
        const pPath = path.join(vaultPath, ".obsidian", "plugins", "obsidian-scriptorium", ".managed-daemon.pid");
        if (fs.existsSync(pPath)) {
          savedJson = JSON.parse(fs.readFileSync(pPath, "utf-8").trim());
        }
      } catch (e) {}

      const probe = await this.probeDaemonHealth(2000);
      if (probe.online) {
        if (savedJson && probe.pid === savedJson.pid && probe.instance_id === savedJson.instance_id) {
          this.daemonOwnership = "managed";
          this.currentInstanceId = savedJson.instance_id || null;
          this.daemonState = "idle";
          this.logBus.append("success", "hamaxiang.lifecycle", `接管已在后台运行的天工台托管 Daemon 进程 (PID: ${probe.pid}, 实例: ${probe.instance_id})`);
          return true;
        } else {
          this.daemonOwnership = "external";
          this.daemonState = "idle";
          this.logBus.append("success", "hamaxiang.lifecycle", `发现活动中的外部 Daemon (PID: ${probe.pid})，直接复用连接`);
          return true;
        }
      }
      if (this.settings.daemonMode === "external") {
        this.daemonOwnership = "offline";
        this.daemonState = "idle";
        this.logBus.append("info", "hamaxiang.lifecycle", "当前设为外部常驻模式且服务离线，跳过自动拉起");
        return false;
      }
      if (this.daemonProcess) {
        this.daemonOwnership = "managed";
        this.daemonState = "idle";
        return true;
      }
      const systemPath = this.settings.hamasxiangSystemPath;
      if (!fs.existsSync(systemPath)) {
        throw new Error(`配置的系统目录不存在: ${systemPath}`);
      }
      const scriptPath = path.join(systemPath, "hamaxiang_daemon.py");
      if (!fs.existsSync(scriptPath)) {
        throw new Error(`启动脚本未找到: ${scriptPath}`);
      }

      // Generate a random instance ID for this launch
      const randomInstanceId = Math.random().toString(36).substring(2) + Date.now().toString(36);
      this.currentInstanceId = randomInstanceId;

      const env = { ...process.env, HAMAXIANG_INSTANCE_ID: randomInstanceId };
      // ``python.exe`` creates a visible console host on some Windows builds
      // even when Electron requests windowsHide.  Use the no-console sibling
      // for this long-lived local service; macOS/Linux retain their normal
      // interpreter command.
      const daemonPython = process.platform === "win32" ? "pythonw.exe" : "python";
      this.daemonProcess = spawn(daemonPython, [scriptPath], {
        cwd: systemPath,
        detached: false,
        stdio: "ignore",
        windowsHide: true,
        env,
      });

      // Wait for it to become online and verify instance identity
      let spawnedOnline = false;
      let spawnedPid: number | undefined;
      for (let i = 0; i < 15; i++) {
        await new Promise((resolve) => window.setTimeout(resolve, 300));
        const checkProbe = await this.probeDaemonHealth(600);
        if (checkProbe.online && checkProbe.pid && checkProbe.instance_id === randomInstanceId) {
          spawnedOnline = true;
          spawnedPid = checkProbe.pid;
          // Write lock metadata atomically
          try {
            const vaultPath = this.getVaultPath();
            const pPath = path.join(vaultPath, ".obsidian", "plugins", "obsidian-scriptorium", ".managed-daemon.pid");
            fs.writeFileSync(pPath, JSON.stringify({
              pid: checkProbe.pid,
              instance_id: randomInstanceId,
              started_at: Date.now()
            }, null, 2));
          } catch (e) {}
          break;
        }
      }

      if (!spawnedOnline) {
        if (this.daemonProcess) {
          try {
            this.daemonProcess.kill("SIGKILL");
          } catch (e) {}
          this.daemonProcess = null;
        }
        throw new Error("启动 Daemon 后无法在限时内连通服务或实例身份不吻合。");
      }

      this.processRegistry.register("daemon", this.daemonProcess, daemonPython, [scriptPath], systemPath);
      this.daemonProcess.on("close", (code) => {
        console.log(`[Hamasxiang Daemon] Process exited with code ${code}`);
        this.daemonProcess = null;
        this.daemonOwnership = "offline";
        this.currentInstanceId = null;
        try {
          const vaultPath = this.getVaultPath();
          const pPath = path.join(vaultPath, ".obsidian", "plugins", "obsidian-scriptorium", ".managed-daemon.pid");
          if (fs.existsSync(pPath)) fs.unlinkSync(pPath);
        } catch (e) {}
        this.hamasxiangAdapter.refresh(true);
      });
      this.daemonOwnership = "managed";
      this.daemonState = "idle";
      this.logBus.append("success", "hamaxiang.lifecycle", `天工台托管：本地 Daemon 成功拉起并绑定受控 (PID: ${spawnedPid}, 实例: ${randomInstanceId})`);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logBus.append("error", "hamaxiang.lifecycle", `启动 Daemon 失败：${msg}`);
      new Notice(`启动 Daemon 失败: ${msg}`);
      this.daemonProcess = null;
      this.currentInstanceId = null;
      this.daemonOwnership = "offline";
      this.daemonState = "idle";
      return false;
    }
  }

  async stopDaemon(): Promise<boolean> {
    if (this.daemonState !== "idle") {
      new Notice("正在处理其他进程状态，请稍后...");
      return false;
    }
    this.daemonState = "stopping";
    if (this.daemonOwnership !== "managed") {
      this.daemonState = "idle";
      return true;
    }

    let savedJson: { pid?: number; instance_id?: string; started_at?: number } | null = null;
    try {
      const vaultPath = this.getVaultPath();
      const pPath = path.join(vaultPath, ".obsidian", "plugins", "obsidian-scriptorium", ".managed-daemon.pid");
      if (fs.existsSync(pPath)) {
        savedJson = JSON.parse(fs.readFileSync(pPath, "utf-8").trim());
      }
    } catch (e) {}

    const probe = await this.probeDaemonHealth(1000);
    // Double check instance identity before stop
    if (!probe.online || !savedJson || probe.pid !== savedJson.pid || probe.instance_id !== savedJson.instance_id) {
      this.daemonState = "idle";
      this.logBus.append("error", "hamaxiang.lifecycle", "停止 Daemon 校验失败：活动服务 PID / 实例 ID 与托管记录不符，拒绝终止");
      new Notice("停止 Daemon 失败：当前服务所有权校验不符");
      return false;
    }

    const procEntry = this.processRegistry.get("daemon");
    const pid = probe.pid;

    this.daemonProcess = null;
    this.logBus.append("warn", "hamaxiang.lifecycle", `正在尝试停止天工台托管进程 (PID: ${pid}, 实例: ${probe.instance_id})...`);
    try {
      if (procEntry) {
        await this.processRegistry.kill("daemon");
      } else if (pid) {
        // Adopted process: kill it manually
        if (process.platform === "win32") {
          await new Promise<void>((resolve) => {
            execFile("taskkill", ["/PID", String(pid), "/T", "/F"], (err) => {
              if (err) console.error("[taskkill] error:", err);
              resolve();
            });
          });
        } else {
          try {
            process.kill(pid, "SIGKILL");
          } catch (e) {}
        }
      }

      let exited = false;
      for (let i = 0; i < 6; i++) {
        await new Promise((resolve) => window.setTimeout(resolve, 500));
        const probeCheck = await this.probeDaemonHealth(800);
        if (!probeCheck.online) {
          exited = true;
          break;
        }
      }
      if (!exited && pid) {
        this.logBus.append("warn", "hamaxiang.lifecycle", `托管进程 (PID: ${pid}) 未按时退出，执行强制进程树清理...`);
        if (process.platform === "win32") {
          await new Promise<void>((resolve) => {
            execFile("taskkill", ["/PID", String(pid), "/T", "/F"], (err) => {
              if (err) console.error("[taskkill] error:", err);
              resolve();
            });
          });
        } else {
          try {
            process.kill(pid, "SIGKILL");
          } catch (e) {}
        }
        await new Promise((resolve) => window.setTimeout(resolve, 500));
      }
      const finalProbe = await this.probeDaemonHealth(1000);
      if (finalProbe.online) {
        this.logBus.append("error", "hamaxiang.lifecycle", "端口 8765 依然被占用，停止操作判定失败");
        new Notice("停止 Daemon 失败，端口依然被占用");
        this.daemonOwnership = "external";
        this.daemonState = "idle";
        return false;
      }

      // Cleanup saved PID file
      try {
        const vaultPath = this.getVaultPath();
        const pPath = path.join(vaultPath, ".obsidian", "plugins", "obsidian-scriptorium", ".managed-daemon.pid");
        if (fs.existsSync(pPath)) fs.unlinkSync(pPath);
      } catch (e) {}

      this.daemonOwnership = "offline";
      this.currentInstanceId = null;
      this.daemonState = "idle";
      this.logBus.append("success", "hamaxiang.lifecycle", "已成功终止本地 Daemon 进程及子进程树");
      this.hamasxiangAdapter.refresh(true);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.logBus.append("error", "hamaxiang.lifecycle", `停止 Daemon 异常: ${msg}`);
      this.daemonState = "idle";
      return false;
    }
  }

  async cleanupExpiredTempFiles(): Promise<void> {
    const systemPath = this.settings.hamasxiangSystemPath;
    try {
      if (!fs.existsSync(systemPath)) return;
      const files = await fs.promises.readdir(systemPath);
      const prefix = ".env.tmp-";
      const now = Date.now();
      for (const file of files) {
        if (file.startsWith(prefix)) {
          const filePath = path.join(systemPath, file);
          const stat = await fs.promises.stat(filePath);
          if (now - stat.mtimeMs > 24 * 3600 * 1000) {
            await fs.promises.unlink(filePath).catch(() => {});
          }
        }
      }
    } catch (e) {
      console.warn("Failed to cleanup expired temp files", e);
    }
  }

  async loadSettings(): Promise<void> {
    const raw = await this.loadData() as Partial<ScriptoriumSettings> | null;
    let configFromFile: Partial<ScriptoriumSettings> | null = null;
    try {
      const configFile = this.app.vault.getAbstractFileByPath(".aetheric/config.json");
      if (configFile instanceof TFile) {
        const text = await this.app.vault.read(configFile);
        const parsed = JSON.parse(text);
        configFromFile = {
          workbenchTitle: parsed.workbenchTitle,
          intelligenceGatewayName: parsed.intelligenceGatewayName,
          pathSchema: parsed.virtualTaxonomy,
          agentGateway: parsed.agentGateway,
          imageGovernance: parsed.imageGovernance ? {
            ...DEFAULT_IMAGE_GOVERNANCE,
            ...parsed.imageGovernance,
          } : undefined,
          autoOpenShell: parsed.shell?.autoOpen !== undefined ? parsed.shell.autoOpen : undefined,
          nativeUiHidden: parsed.shell?.immersiveMode !== undefined ? parsed.shell.immersiveMode : undefined,
        };
      }
    } catch {
      // Non-fatal if .aetheric/config.json is absent or invalid
    }

    this.settings = mergeSettings({
      ...(raw ?? {}),
      ...(configFromFile ?? {}),
      pathSchema: {
        ...(raw?.pathSchema ?? {}),
        ...(configFromFile?.pathSchema ?? {}),
      },
      agentGateway: (raw?.agentGateway || configFromFile?.agentGateway) ? {
        ...(raw?.agentGateway ?? {}),
        ...(configFromFile?.agentGateway ?? {}),
      } as any : undefined,
    });

    // Persist safety migrations immediately.  Otherwise a pre-v7
    // `autoCompress: true` remains on disk forever and every startup has to
    // rely on an in-memory interpretation of stale, unsafe configuration.
    if ((raw?.schemaVersion ?? 0) !== this.settings.schemaVersion
      || raw?.imageGovernance?.autoCompress !== this.settings.imageGovernance.autoCompress) {
      await this.saveData(this.settings);
    }
  }

  async saveSettings(): Promise<void> {
    if (this.store) this.settings.shellState = structuredClone(this.store.getSnapshot()) as AethericShellState;
    await this.saveData(this.settings);

    // Two-way sync to .aetheric/config.json if the directory exists
    try {
      const dir = this.app.vault.getAbstractFileByPath(".aetheric");
      if (dir instanceof TFolder) {
        const targetPath = ".aetheric/config.json";
        const file = this.app.vault.getAbstractFileByPath(targetPath);
        const payload = {
          "$schema": "https://raw.githubusercontent.com/antigravity/aetheric-os/main/schema/config.schema.json",
          version: 1,
          workbenchTitle: this.settings.workbenchTitle,
          intelligenceGatewayName: this.settings.intelligenceGatewayName,
          virtualTaxonomy: this.settings.pathSchema ?? {},
          agentGateway: this.settings.agentGateway,
          imageGovernance: {
            enabled: this.settings.imageGovernance.enabled,
            autoCompress: this.settings.imageGovernance.autoCompress,
            minBytes: this.settings.imageGovernance.minBytes,
            quality: this.settings.imageGovernance.quality,
          },
          shell: {
            autoOpen: this.settings.autoOpenShell,
            immersiveMode: this.settings.nativeUiHidden,
          },
        };
        const serialized = JSON.stringify(payload, null, 2);
        if (file instanceof TFile) {
          await this.app.vault.modify(file, serialized);
        } else {
          await this.app.vault.create(targetPath, serialized);
        }
      }
    } catch {
      // Non-fatal if .aetheric sync fails
    }
  }

  async activateView(): Promise<void> {
    const leaves = this.app.workspace.getLeavesOfType(AETHERIC_SHELL_VIEW);
    let leaf: WorkspaceLeaf;
    if (leaves.length) leaf = leaves[0];
    else {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: AETHERIC_SHELL_VIEW, active: true });
    }
    this.app.workspace.revealLeaf(leaf);
  }

  async openFolderInAetheric(folderPath: string): Promise<void> {
    await this.activateView();
    const leaf = this.app.workspace.getLeavesOfType(AETHERIC_SHELL_VIEW)[0];
    if (leaf?.view instanceof AethericShellView) leaf.view.selectFolder(folderPath);
  }

  async openNoteInAetheric(
    rawTarget: string,
    options: { mode?: string; newTab?: boolean } = {},
  ): Promise<void> {
    const file = resolveProtocolNoteFile(this.app, rawTarget);
    if (!file) {
      new Notice(`未找到目标笔记：${rawTarget}`);
      return;
    }
    if (options.mode === "native") {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.openFile(file);
      this.app.workspace.setActiveLeaf(leaf, { focus: true });
      return;
    }
    if (options.newTab) {
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: AETHERIC_SHELL_VIEW, active: true });
      this.app.workspace.revealLeaf(leaf);
      if (leaf.view instanceof AethericShellView) leaf.view.openNoteInReader(file);
      return;
    }
    await this.activateView();
    const leaf = this.app.workspace.getLeavesOfType(AETHERIC_SHELL_VIEW)[0];
    if (leaf?.view instanceof AethericShellView) leaf.view.openNoteInReader(file);
  }

  async restoreNativeUi(): Promise<void> {
    this.settings.nativeUiHidden = false;
    this.nativeUi.restore();
    await this.saveSettings();
    this.logBus.append("warn", "shell.native-ui", "已安全恢复 Obsidian 原生界面");
    new Notice("已恢复 Obsidian 原生界面");
  }

  private async copySelectedNodePath(path: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(path);
      this.logBus.append("success", "navigation.clipboard", `已复制 Vault 相对路径：${path}`);
      new Notice(`已复制相对路径：${path}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logBus.append("error", "navigation.clipboard", `复制失败：${message}`);
      new Notice(`复制路径失败：${message}`);
    }
  }

  async enableAethericUi(): Promise<void> {
    this.settings.nativeUiHidden = true;
    this.nativeUi.apply(true);
    await this.saveSettings();
    this.logBus.append("success", "shell.native-ui", "已重新启用 Aetheric OS 统一外壳");
  }

  async toggleNativeUi(): Promise<boolean> {
    if (this.nativeUi.isApplied()) await this.restoreNativeUi();
    else await this.enableAethericUi();
    return this.nativeUi.isApplied();
  }

  private async initializeShell(): Promise<void> {
    try {
      const startedAt = performance.now();
      const indexBuild = await this.indexService.build();
      this.logBus.append("success", "vault.index", `Vault 轻量索引完成：${this.indexService.getFileCount()} 个节点`, Math.round(performance.now() - startedAt));
      this.logBus.append(
        "info",
        "vault.index.phases",
        `loaded ${indexBuild.loadedEntries} · indexed ${indexBuild.indexedFiles} files/${indexBuild.indexedFolders} folders · scan ${indexBuild.scanMs.toFixed(1)}ms · folders ${indexBuild.folderLookupMs.toFixed(1)}ms · relations ${indexBuild.relationsMs.toFixed(1)}ms · emit ${indexBuild.emitMs.toFixed(1)}ms`,
        Math.round(indexBuild.totalMs),
      );
      this.nativeUi.apply(this.settings.nativeUiHidden);
      void this.hamasxiangAdapter.refresh(false);
      if (this.settings.autoOpenShell) await this.activateView();
    } catch (error) {
      this.nativeUi.restore();
      console.error("Aetheric OS 初始化失败", error);
      new Notice("Aetheric OS 初始化失败，已恢复原生界面");
    }
  }

  private recordRecentFile(file: TFile | null): void {
    if (!file || !this.store) return;
    const state = this.store.getSnapshot();
    const recentFilePaths = [file.path, ...state.recentFilePaths.filter(path => path !== file.path)]
      .filter(path => this.app.vault.getAbstractFileByPath(path) instanceof TFile)
      .slice(0, 80);
    this.store.patch({ recentFilePaths });
    for (const leaf of this.app.workspace.getLeavesOfType(AETHERIC_SHELL_VIEW)) {
      if (leaf.view instanceof AethericShellView) {
        leaf.view.handleActiveDocument(file);
        leaf.view.refreshRecent();
      }
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.saveSettings();
    }, 250);
  }
}
