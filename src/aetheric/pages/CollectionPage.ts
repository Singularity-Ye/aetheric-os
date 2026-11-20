import { Notice, setIcon } from "obsidian";
import type { HamasxiangCaptureReceipt, HamasxiangPlatformHealthSnapshot } from "../HamasxiangAdapter";
import { HamasxiangEnvManager } from "../HamasxiangEnvManager";
import { dedupeCaptureUrls, capturePlatformLabel } from "../CaptureUrlUtils";
import { taskStatusLabel } from "../ui/OperationTaskViews";
import { CollectionOperationsTab } from "./collection/CollectionOperationsTab";
import { CollectionAnalyticsTab } from "./collection/CollectionAnalyticsTab";
import { CollectionConfigTab } from "./collection/CollectionConfigTab";

export interface CollectionPageContext {
  plugin: any;
  app: any;
  mainPane: HTMLElement;
  isShellActive: () => boolean;
  getCurrentRenderId: () => number;
  metric: (parent: HTMLElement, label: string, value: string, detail: string) => HTMLElement;
  actionButton: (parent: HTMLElement, text: string, onClick: () => void) => HTMLElement;
  formatSnapshotTime: (timestamp?: number) => string;
  formatNextRun: (isoStr?: string | null) => string;
  xWatchLabel: (xWatch?: any) => string;
  getDriftWarningText?: (diskHandles: string, memHandles: string, activeJobs: number, owner: string) => string;
  normalizeHandlesStr?: (input?: string) => string;
  loadEnvConfig?: () => Promise<void>;
  saveEnvConfig?: (updates: Record<string, string>) => Promise<void>;
  getEnvConfig?: () => Record<string, string>;
  isEnvLoading?: () => boolean;
  isEnvLoaded?: () => boolean;
  setEnvLoaded?: (v: boolean) => void;
  renderTaskList: (parent: HTMLElement, tasks: any[], mini: boolean) => void;
  renderArtifactList: (parent: HTMLElement, artifacts: readonly any[]) => void;
  renderPlatformHealth?: (parent: HTMLElement, health: any) => void;
  renderCaptureReceipt?: (parent: HTMLElement, receipt: any) => void;
  runXWatch: () => void;
}

/**
 * CollectionPage: Decoupled Collection, Daemon control, analytics, and crawler workbench.
 */
export class CollectionPage {
  private collectionTab: string = "dashboard";
  private collectionRenderToken = 0;
  private collectionTabToken = 0;
  private isDedupEnabled: boolean | null = null;
  private isTogglingDedup = false;
  private unsubscribeAnalytics?: () => void;
  private operationsTab: CollectionOperationsTab | null = null;
  private analyticsTab: CollectionAnalyticsTab | null = null;
  private configTab: CollectionConfigTab | null = null;

  private get envManager(): HamasxiangEnvManager {
    return this.context.plugin.hamasxiangAdapter.envManager;
  }

  private normalizeHandlesStr(input?: string): string {
    return this.context.normalizeHandlesStr ? this.context.normalizeHandlesStr(input) : HamasxiangEnvManager.normalizeHandlesStr(input);
  }

  private getDriftWarningText(diskHandles: string, memHandles: string, activeJobs: number, owner: string): string {
    return this.context.getDriftWarningText ? this.context.getDriftWarningText(diskHandles, memHandles, activeJobs, owner) : HamasxiangEnvManager.getDriftWarningText(diskHandles, memHandles, activeJobs, owner);
  }

  private async loadEnvConfig(): Promise<void> {
    if (this.context.loadEnvConfig) {
      await this.context.loadEnvConfig();
    } else {
      await this.envManager.loadEnvConfig();
    }
  }

  private async saveEnvConfig(updates: Record<string, string>): Promise<void> {
    if (this.context.saveEnvConfig) {
      await this.context.saveEnvConfig(updates);
    } else {
      await this.envManager.saveEnvConfig(updates);
    }
  }

  private getEnvConfig(): Record<string, string> {
    return this.context.getEnvConfig ? this.context.getEnvConfig() : this.envManager.getEnvConfig();
  }

  private isEnvLoading(): boolean {
    return this.context.isEnvLoading ? this.context.isEnvLoading() : this.envManager.isEnvLoading();
  }

  private isEnvLoaded(): boolean {
    return this.context.isEnvLoaded ? this.context.isEnvLoaded() : this.envManager.isEnvLoaded();
  }

  private setEnvLoaded(v: boolean): void {
    if (this.context.setEnvLoaded) {
      this.context.setEnvLoaded(v);
    } else {
      this.envManager.setEnvLoaded(v);
    }
  }

  constructor(private context: CollectionPageContext) {}

  dispose(): void {
    if (this.unsubscribeAnalytics) {
      this.unsubscribeAnalytics();
      this.unsubscribeAnalytics = undefined;
    }
  }

  mount(): void {
    this.renderCollection();
  }

  private renderCollection(): void {
    if (this.context.plugin.store.getSnapshot().activeModule !== "collection") return;
    const renderToken = ++this.collectionRenderToken;
    const pageRenderId = this.context.getCurrentRenderId();
    const isCurrentCollection = (): boolean =>
      this.context.isShellActive()
      && this.context.plugin.store.getSnapshot().activeModule === "collection"
      && this.collectionRenderToken === renderToken
      && this.context.getCurrentRenderId() === pageRenderId;
    this.context.mainPane.empty();
    const snapshot = this.context.plugin.hamasxiangAdapter.getSnapshot();
    const page = this.context.mainPane.createDiv({ cls: "aos-page aos-hamasxiang-page" });
    const heading = page.createDiv({ cls: "aos-page-heading" });
    heading.createDiv({ cls: "aos-page-title", text: "采集 · 蛤蟆祥系统" });
    heading.createDiv({ cls: "aos-page-subtitle", text: "通过本地 Daemon 公共端点接入，不复制爬虫后端" });

    const tabRow = page.createDiv({ cls: "aos-collection-tab-row" });
    const tabs = [
      { id: "dashboard", icon: "gauge", label: "运行看板" },
      { id: "sources", icon: "radio", label: "数据源与任务" },
      { id: "operations", icon: "wrench", label: "工造中枢" },
      { id: "analytics", icon: "line-chart", label: "卷宗分析" },
      { id: "config", icon: "sliders", label: "环境配置" }
    ];

    tabs.forEach(tab => {
      const btn = tabRow.createEl("button", {
        cls: `aos-collection-tab-btn ${this.collectionTab === tab.id ? "is-active" : ""}`
      });
      const iconBadge = btn.createDiv({ cls: `aos-tab-icon-badge is-${tab.id}` });
      setIcon(iconBadge, tab.icon);
      btn.createSpan({ cls: "aos-tab-label", text: tab.label });
      btn.addEventListener("click", async () => {
        const tabToken = ++this.collectionTabToken;
        this.collectionTab = tab.id;

        // Toggle Analytics active state
        if (tab.id === "analytics") {
          this.context.plugin.analyticsService.setActive(true);
          // Subscribe if not subscribed
          if (!this.unsubscribeAnalytics) {
            this.unsubscribeAnalytics = this.context.plugin.analyticsService.subscribe(() => {
              if (isCurrentCollection() && this.collectionTab === "analytics") {
                this.renderCollection();
              }
            });
          }
        } else {
          this.context.plugin.analyticsService.setActive(false);
        }

        if (tab.id === "config" || tab.id === "sources") {
          await this.loadEnvConfig();
        }
        if (tabToken === this.collectionTabToken && isCurrentCollection()) this.renderCollection();
      });
    });

    if (!this.isEnvLoading() && !this.isEnvLoaded()) {
      this.setEnvLoaded(true);
      void this.loadEnvConfig().then(() => {
        if (isCurrentCollection()) this.renderCollection();
      });
    }

    // Auto-polling re-render if background tasks are running
    const activeProcs = this.context.plugin.processRegistry.list();
    if (activeProcs.length > 0) {
      window.setTimeout(() => {
        if (isCurrentCollection() && (this.collectionTab === "operations" || this.collectionTab === "analytics")) {
          this.renderCollection();
        }
      }, 1000);
    }

    if (this.collectionTab === "dashboard") {
      this.renderCollectionDashboard(page, snapshot);
    } else if (this.collectionTab === "sources") {
      if (this.isEnvLoading()) {
        page.createDiv({ cls: "aos-spinner-small" });
      } else {
        this.renderCollectionSources(page, snapshot);
      }
    } else if (this.collectionTab === "operations") {
      this.getOperationsTab().render(page);
    } else if (this.collectionTab === "analytics") {
      this.getAnalyticsTab().render(page);
    } else {
      if (this.isEnvLoading()) {
        page.createDiv({ cls: "aos-spinner-small" });
      } else {
        this.getConfigTab().render(page);
      }
    }
  }

  private getOperationsTab(): CollectionOperationsTab {
    if (!this.operationsTab) {
      this.operationsTab = new CollectionOperationsTab({
        plugin: this.context.plugin,
        rerender: () => this.renderCollection(),
      });
    }
    return this.operationsTab;
  }

  private getAnalyticsTab(): CollectionAnalyticsTab {
    if (!this.analyticsTab) {
      this.analyticsTab = new CollectionAnalyticsTab({
        app: this.context.app,
        plugin: this.context.plugin,
        rerender: () => this.renderCollection(),
      });
    }
    return this.analyticsTab;
  }

  private getConfigTab(): CollectionConfigTab {
    if (!this.configTab) {
      this.configTab = new CollectionConfigTab({
        plugin: this.context.plugin,
        getEnvConfig: () => this.getEnvConfig(),
        saveEnvConfig: updates => this.saveEnvConfig(updates),
        onSaved: () => {
          this.collectionTab = "dashboard";
          this.renderCollection();
        },
      });
    }
    return this.configTab;
  }

  private renderCollectionDashboard(page: HTMLDivElement, snapshot: any): void {
    const hero = page.createDiv({ cls: "aos-hamasxiang-hero" });
    hero.createDiv({ cls: "aos-hamasxiang-mark", text: "[HM]" });
    const intro = hero.createDiv();
    intro.createDiv({ cls: "aos-panel-title", text: "蛤蟆祥 · 本地 Daemon 托管面板" });

    const owner = this.context.plugin.daemonOwnership;
    let daemonDetailText = "服务离线";
    if (owner === "managed") daemonDetailText = "天工台单实例进程守护中";
    else if (owner === "external") daemonDetailText = "复用外部活动进程运行中";

    intro.createDiv({ cls: "aos-panel-note", text: `Daemon 状态: ${daemonDetailText}` });

    const badge = hero.createSpan({ cls: `aos-service-badge ${snapshot.online ? "is-online" : "is-offline"}` });
    badge.createSpan({ cls: "aos-badge-dot" });
    badge.createSpan({ text: snapshot.online ? "本地 Daemon 在线" : "本地 Daemon 离线" });

    const resourceErrors = this.context.plugin.hamasxiangAdapter.getResourceErrors();
    const health = page.createDiv({ cls: `aos-capture-health ${snapshot.online ? "is-online" : "is-offline"}` });
    health.createSpan({ cls: "aos-capture-health-dot" });
    health.createSpan({
      cls: "aos-capture-health-main",
      text: snapshot.online ? "采集入口可用" : "采集入口暂不可用",
    });
    health.createSpan({
      cls: "aos-capture-health-detail",
      text: snapshot.checkedAt ? `最近检查 ${this.context.formatSnapshotTime(snapshot.checkedAt)}` : "尚未完成健康检查",
    });
    if (resourceErrors.length) {
      health.createSpan({
        cls: "aos-capture-health-warning",
        text: `${resourceErrors.length} 个附属数据源暂时不可读`,
        attr: { title: resourceErrors.map((error: any) => `${error.resource}: ${error.message}`).join("\n") },
      });
    }
    if (snapshot.online && snapshot.platformHealth) {
      this.renderPlatformHealth(page, snapshot.platformHealth);
    }

    // Configuration drift detection warning banner
    const diskHandles = this.normalizeHandlesStr(this.getEnvConfig()["X_WATCH_HANDLES"]);
    const memHandles = this.normalizeHandlesStr(snapshot.xWatch?.handles);
    if (snapshot.online && diskHandles !== memHandles) {
      const alertDiv = page.createDiv({ cls: "aos-confirm-block aos-drift-warning" });
      alertDiv.createDiv({
        cls: "confirm-message",
        text: this.getDriftWarningText(diskHandles, memHandles, snapshot.activeJobs, owner)
      });
    }

    const controlRow = page.createDiv({ cls: "aos-action-row aos-daemon-controls" });
    this.context.actionButton(controlRow, "刷新炉火", async () => {
      await Promise.all([
        this.context.plugin.indexService.build(),
        this.context.plugin.hamasxiangAdapter.refresh(true),
      ]);
      new Notice("Daemon 状态与本地索引已刷新");
    });
    this.context.actionButton(controlRow, "立即巡逻 X", () => void this.context.runXWatch());

    if (!snapshot.online) {
      this.context.actionButton(controlRow, "启动 Daemon", () => void this.context.plugin.startDaemon());
    } else if (owner === "managed") {
      this.context.actionButton(controlRow, "停止 Daemon", () => void this.context.plugin.stopDaemon());
    }

    // Dedup Lock Status loading
    if (this.isDedupEnabled === null && !this.isTogglingDedup && snapshot.online) {
      this.isTogglingDedup = true;
      this.context.plugin.workerControl.fetchStatus()
        .then((enabled: any) => {
          this.isDedupEnabled = enabled;
          this.isTogglingDedup = false;
          this.renderCollection();
        })
        .catch((err: any) => {
          this.isTogglingDedup = false;
          console.error("[Dedup Lock]", err.message);
        });
    }

    let dedupLabelText = "去重锁 · 离线";
    if (snapshot.online) {
      if (this.isDedupEnabled === null) {
        dedupLabelText = "去重锁 · 检查中...";
      } else {
        dedupLabelText = this.isDedupEnabled ? "去重锁 · 已开启" : "去重锁 · 已禁用";
      }
    }

    const dedupBtn = controlRow.createEl("button", {
      cls: "aos-action-button",
      text: dedupLabelText
    });
    if (!snapshot.online || this.isDedupEnabled === null || this.isTogglingDedup) {
      dedupBtn.setAttribute("disabled", "true");
    }

    if (snapshot.online && this.isDedupEnabled === true) {
      dedupBtn.style.cssText = "background: rgba(40, 88, 58, 0.1) !important; border-color: rgba(40, 88, 58, 0.3) !important; color: #28583a !important;";
    }

    dedupBtn.addEventListener("click", async () => {
      if (!snapshot.online || this.isDedupEnabled === null || this.isTogglingDedup) return;
      this.isTogglingDedup = true;
      const originalState = this.isDedupEnabled;
      // Optimistic UI update
      this.isDedupEnabled = !originalState;
      this.renderCollection();

      try {
        const newEnabled = await this.context.plugin.workerControl.toggleStatus(originalState);
        this.isDedupEnabled = newEnabled;
        new Notice(newEnabled ? "1h 去重锁已成功开启" : "1h 去重锁已成功禁用");
      } catch (err: any) {
        // Rollback on error
        this.isDedupEnabled = originalState;
        new Notice(err.message);
      } finally {
        this.isTogglingDedup = false;
        this.renderCollection();
      }
    });

    const metrics = page.createDiv({ cls: "aos-metric-grid aos-adapter-metrics" });
    this.context.metric(metrics, "端口", snapshot.online ? "8765" : "未连接", snapshot.online ? "127.0.0.1 · hamaxiang-daemon" : "服务离线");
    this.context.metric(metrics, "服务版本", snapshot.version ? `v${snapshot.version}` : "--", "GET /health");
    this.context.metric(metrics, "活跃任务数", `${snapshot.activeJobs}`, "排队或抓取中");
    this.context.metric(metrics, "X Watch 状态", this.context.xWatchLabel(snapshot.xWatch), "定时任务循环");
    this.context.metric(metrics, "下次巡逻时间", this.context.formatNextRun(snapshot.xWatch.next_run_at), "X Watch");

    const grid = page.createDiv({ cls: "aos-collection-grid" });
    const leftPane = grid.createDiv({ cls: "aos-collection-left-pane" });

    // Top-row: Left card Tasks
    const taskPanel = leftPane.createDiv({ cls: "aos-panel" });
    taskPanel.createDiv({ cls: "aos-panel-title", text: "采集任务快照" });
    this.context.renderTaskList(taskPanel, this.context.plugin.hamasxiangAdapter.getTasks(), false);

    // Top-row: Right card Enqueue Form
    const rightPane = grid.createDiv({ cls: "aos-collection-right-pane" });
    const enqueuePanel = rightPane.createDiv({ cls: "aos-panel" });
    enqueuePanel.createDiv({ cls: "aos-panel-title", text: "统一链接采集" });
    enqueuePanel.createDiv({ cls: "aos-panel-note", text: "B站 / 抖音 / 小红书 / X / 普通网页自动选择适配器；视频正式保存必须拿到可信字幕或 ASR。" });
    const form = enqueuePanel.createDiv({ cls: "aos-job-enqueue-form" });
    const urlInput = form.createEl("textarea", {
      cls: "aos-job-url-input",
      attr: { placeholder: "粘贴一个或多个链接（换行分隔）", rows: "3", spellcheck: "false" }
    });
    const inputHint = enqueuePanel.createDiv({ cls: "aos-job-input-hint", text: "等待粘贴链接" });
    const updateInputHint = (): void => {
      const urls = dedupeCaptureUrls(urlInput.value);
      if (!urls.length) {
        inputHint.setText("支持微信分享文案、Markdown 和多条链接；只提交有效 HTTPS 页面。");
        inputHint.removeClass("has-links");
        return;
      }
      const platforms = [...new Set(urls.map(capturePlatformLabel))];
      inputHint.setText(`已识别 ${urls.length} 条 · ${platforms.join(" / ")} · 提交后只会创建一份任务`);
      inputHint.addClass("has-links");
    };
    urlInput.addEventListener("input", updateInputHint);
    const submitBtn = form.createEl("button", {
      cls: "aos-job-submit-btn",
      text: "加入采集队列"
    });
    const receiptHost = enqueuePanel.createDiv({ cls: "aos-capture-receipt-host" });
    const previousReceipt = this.context.plugin.hamasxiangAdapter.getLastCaptureReceipt();
    if (previousReceipt) this.renderCaptureReceipt(receiptHost, previousReceipt);
    submitBtn.addEventListener("click", async () => {
      const urls = dedupeCaptureUrls(urlInput.value);
      if (!urls.length) {
        new Notice("没有有效 HTTPS 页面链接");
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = "入队中...";
      try {
        const receipt = await this.enqueueCaptureJob(urlInput.value);
        urlInput.value = "";
        updateInputHint();
        this.renderCaptureReceipt(receiptHost, receipt);
        new Notice(`已提交 ${receipt.sourceUrls.length || urls.length} 条链接；任务状态会自动更新。`);
      } catch (e) {
        new Notice(`采集未入队：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "加入采集队列";
      }
    });

    // Bottom-row: Daemon Event Stream
    const logPanel = page.createDiv({ cls: "aos-panel aos-daemon-logs-panel" });
    const logHeader = logPanel.createDiv({ cls: "aos-panel-header-row" });
    logHeader.createDiv({ cls: "aos-panel-title", text: "Daemon 实时事件流" });
    const expandLogBtn = logHeader.createEl("button", { cls: "aos-logs-expand-btn", text: "展开完整日志坞" });
    expandLogBtn.addEventListener("click", () => {
      const state = this.context.plugin.store.getSnapshot();
      this.context.plugin.store.patch({ logDock: { ...state.logDock, open: true } });
    });

    const logsContainer = logPanel.createDiv({ cls: "aos-daemon-logs-console" });
    const allLogs = this.context.plugin.logBus.getEntries();
    const daemonLogs = allLogs.filter((entry: any) => entry.source.startsWith("hamaxiang") || entry.source.startsWith("hamasxiang"));

    if (daemonLogs.length === 0) {
      logsContainer.createDiv({ cls: "aos-empty-logs", text: "暂无 Daemon 事件日志，等待后台触发或启动服务。" });
    } else {
      // Only show top 5 latest event streams
      for (const log of daemonLogs.slice(-5)) {
        const line = logsContainer.createDiv({ cls: `aos-console-line is-${log.level}` });
        const time = new Date(log.timestamp).toLocaleTimeString("zh-CN", { hour12: false });
        line.createSpan({ cls: "console-time", text: `[${time}] ` });
        line.createSpan({ cls: "console-msg", text: log.message });
      }
      window.setTimeout(() => {
        logsContainer.scrollTop = logsContainer.scrollHeight;
      }, 50);
    }
  }

  private async enqueueCaptureJob(rawValue: string): Promise<HamasxiangCaptureReceipt> {
    const urls = dedupeCaptureUrls(rawValue);
    if (!urls.length) throw new Error("没有识别到有效 HTTPS 页面链接");
    return await this.context.plugin.hamasxiangAdapter.submitCaptureJob({
      source_urls: urls,
      intent: "save",
      title: urls.length > 1 ? `统一采集 · ${urls.length} 条链接` : "手动采集任务",
      source: "aetheric-workbench",
    });
  }

  private renderCollectionSources(page: HTMLDivElement, snapshot: any): void {
    const env = this.getEnvConfig();
    const grid = page.createDiv({ cls: "aos-collection-grid" });
    const leftPane = grid.createDiv({ cls: "aos-collection-left-pane" });

    const xPanel = leftPane.createDiv({ cls: "aos-panel" });
    xPanel.createDiv({ cls: "aos-panel-title", text: "Twitter/X 情报数据源" });
    xPanel.createDiv({ cls: "aos-panel-note", text: "配置要巡逻的 X 账号句柄列表（从 Daemon .env 读取）" });

    // Add config drift alert warning
    const diskHandles = this.normalizeHandlesStr(env["X_WATCH_HANDLES"]);
    const memHandles = this.normalizeHandlesStr(snapshot.xWatch?.handles);
    if (snapshot.online && diskHandles !== memHandles) {
      const alertDiv = xPanel.createDiv({ cls: "aos-confirm-block aos-drift-warning" });
      alertDiv.style.cssText = "margin: 10px 0 15px 0; padding: 10px;";
      alertDiv.createDiv({
        cls: "confirm-message",
        text: this.getDriftWarningText(diskHandles, memHandles, snapshot.activeJobs, this.context.plugin.daemonOwnership)
      });
    }

    const handlesStr = env["X_WATCH_HANDLES"] || "";
    const handles = handlesStr.split(",").map(h => h.trim()).filter(Boolean);
    const syncState = xPanel.createDiv({ cls: "aos-source-sync-state" });
    const diskState = syncState.createDiv({ cls: "aos-source-sync-item" });
    diskState.createSpan({ cls: "aos-source-sync-label", text: "已保存到 .env" });
    diskState.createSpan({
      cls: "aos-source-sync-value",
      text: handles.length ? `${handles.length} 个巡逻账号` : "尚未配置"
    });
    const runtimeState = syncState.createDiv({ cls: "aos-source-sync-item" });
    runtimeState.createSpan({ cls: "aos-source-sync-label", text: "Daemon 当前内存" });
    runtimeState.createSpan({
      cls: `aos-source-sync-value ${snapshot.online && diskHandles === memHandles ? "is-current" : "is-pending"}`,
      text: !snapshot.online
        ? "Daemon 未运行，启动后读取配置"
        : diskHandles === memHandles
          ? "已与 .env 一致"
          : "仍在使用上一版配置"
    });
    const tagsContainer = xPanel.createDiv({ cls: "aos-x-handles-tags" });

    if (handles.length === 0) {
      tagsContainer.createDiv({ cls: "aos-empty-state", text: "当前未配置任何巡逻账号" });
    } else {
      handles.forEach(handle => {
        const tag = tagsContainer.createDiv({ cls: "aos-x-handle-tag" });
        tag.createSpan({ text: `@${handle}` });

        const actions = tag.createDiv({ cls: "aos-x-handle-actions" });
        const testBtn = actions.createEl("button", {
          cls: "aos-x-handle-action aos-x-handle-test",
          text: "测试巡逻",
          attr: { type: "button", "aria-label": `测试单源抓取 @${handle}` }
        });
        testBtn.setAttribute("title", `仅为 @${handle} 发起一次测试巡逻`);
        testBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          testBtn.classList.add("is-running");
          testBtn.disabled = true;
          testBtn.textContent = "测试中…";
          new Notice(`开始单源测试巡逻：@${handle}`);
          try {
            await this.context.plugin.hamasxiangAdapter.runXWatch(handle);
            new Notice(`@${handle} 单源测试巡逻已入队`);
          } catch (err) {
            new Notice(`测试失败：${err instanceof Error ? err.message : String(err)}`);
          } finally {
            testBtn.classList.remove("is-running");
            testBtn.disabled = false;
            testBtn.textContent = "测试巡逻";
          }
        });

        const removeBtn = actions.createEl("button", {
          cls: "aos-x-handle-action aos-x-handle-remove",
          text: "移除",
          attr: { type: "button", "aria-label": `从 .env 配置中移除 @${handle}` }
        });
        removeBtn.setAttribute("title", `从 .env 配置中移除 @${handle}`);
        removeBtn.addEventListener("click", async () => {
          const updated = handles.filter(h => h !== handle).join(",");
          env["X_WATCH_HANDLES"] = updated;
          await this.saveEnvConfig(env);
          new Notice(`已从 .env 配置移除 @${handle}`);
          this.renderCollection();
        });
      });
    }

    const addForm = xPanel.createDiv({ cls: "aos-add-handle-form" });
    const addInput = addForm.createEl("input", {
      cls: "aos-add-handle-input",
      attr: { placeholder: "新增巡逻账号句柄（如 thsottiaux）", "aria-label": "新增 X Watch 巡逻账号" }
    });
    const addBtn = addForm.createEl("button", { cls: "aos-add-handle-btn", text: "添加账号", attr: { type: "button" } });
    addBtn.addEventListener("click", async () => {
      const handle = addInput.value.trim().replace(/^@/, "");
      if (!handle) return;
      if (handles.includes(handle)) {
        new Notice("此账号已在列表中");
        return;
      }
      handles.push(handle);
      env["X_WATCH_HANDLES"] = handles.join(",");
      await this.saveEnvConfig(env);
      addInput.value = "";
      new Notice(`已添加巡逻账号 @${handle} 到 .env 配置`);
      this.renderCollection();
    });

    const artPanel = leftPane.createDiv({ cls: "aos-panel" });
    artPanel.createDiv({ cls: "aos-panel-title", text: "最近情报与采集产物" });
    this.context.renderArtifactList(artPanel, this.context.plugin.hamasxiangAdapter.getArtifacts().slice(0, 10));

    const rightPane = grid.createDiv({ cls: "aos-collection-right-pane" });
    const guideCard = rightPane.createDiv({ cls: "aos-panel" });
    guideCard.createDiv({ cls: "aos-panel-title", text: "来源与运行说明" });

    const infoList = guideCard.createEl("ul", { cls: "aos-guide-list" });
    infoList.createEl("li", { text: "本页增删账号会先写入 Daemon 的 .env 配置文件。" });
    infoList.createEl("li", { text: "运行中的 Daemon 不会自动改写内存配置；出现“上一版配置”提示时，按页面指引重启后生效。" });
    infoList.createEl("li", { text: "X Watch 以本地浏览器会话巡逻；入库产物会显示在“最近情报与采集产物”。" });
  }

  private renderPlatformHealth(parent: HTMLElement, health: HamasxiangPlatformHealthSnapshot): void {
    const panel = parent.createDiv({ cls: "aos-platform-health-panel" });
    const header = panel.createDiv({ cls: "aos-platform-health-header" });
    header.createDiv({ cls: "aos-panel-title", text: "平台体检中心" });
    header.createDiv({
      cls: "aos-panel-note",
      text: `只读本机检查 · ${this.context.formatSnapshotTime(health.checkedAt)} · 不访问平台、不启动浏览器`,
    });

    const platformMeta: Array<[string, string, string]> = [
      ["bilibili", "B站", "Bili"],
      ["douyin", "抖音", "Douyin"],
      ["xiaohongshu", "小红书", "XHS"],
      ["x", "X / Twitter", "X"],
      ["youtube", "YouTube", "YT"],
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

  private renderCaptureReceipt(parent: HTMLElement, receipt: HamasxiangCaptureReceipt): void {
    parent.empty();
    const task = this.context.plugin.hamasxiangAdapter.getTasks().find((item: any) => item.id === `hamaxiang-job-${receipt.jobId}`);
    const status = task ? task.status : receipt.status;
    const row = parent.createDiv({ cls: `aos-capture-receipt ${status}` });
    const header = row.createDiv({ cls: "aos-capture-receipt-header" });
    header.createSpan({ cls: "aos-capture-receipt-title", text: "最近一次采集" });
    header.createSpan({ cls: "aos-task-status-badge", text: taskStatusLabel(status) });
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
}
