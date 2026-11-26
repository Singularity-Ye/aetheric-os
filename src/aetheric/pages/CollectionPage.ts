import { Notice, setIcon } from "obsidian";
import type { HamasxiangCaptureReceipt, HamasxiangPlatformHealthSnapshot } from "../HamasxiangAdapter";
import { HamasxiangEnvManager } from "../HamasxiangEnvManager";
import { dedupeCaptureUrls, capturePlatformLabel } from "../CaptureUrlUtils";
import { taskStatusLabel } from "../ui/OperationTaskViews";
import { AosUI } from "../ui/AosUI";
import { CollectionOperationsTab } from "./collection/CollectionOperationsTab";
import { CollectionAnalyticsTab } from "./collection/CollectionAnalyticsTab";
import { CollectionConfigTab } from "./collection/CollectionConfigTab";
import type { OperationTask } from "../types";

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

type CollectionTabId = "capture" | "sources" | "config";
type TaskFilterId = "all" | "active" | "success" | "failed";

/**
 * CollectionPage ("采集 · Ingest Engine"):
 * Unified 3-tab multi-platform ingestion, source/ASR maintenance, and engine config console.
 */
export class CollectionPage {
  private collectionTab: CollectionTabId = "capture";
  private taskFilter: TaskFilterId = "all";
  private draftCaptureText = "";
  private forceOverwrite = false;
  private advancedOpen = false;
  private collectionRenderToken = 0;
  private collectionTabToken = 0;
  private isDedupEnabled: boolean | null = null;
  private isTogglingDedup = false;
  private unsubscribeAnalytics?: () => void;
  private processPollTimer: number | null = null;
  private operationsTab: CollectionOperationsTab | null = null;
  private analyticsTab: CollectionAnalyticsTab | null = null;
  private configTab: CollectionConfigTab | null = null;
  private processHostEl: HTMLElement | null = null;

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
    if (this.processPollTimer !== null) {
      window.clearTimeout(this.processPollTimer);
      this.processPollTimer = null;
    }
    if (this.unsubscribeAnalytics) {
      this.unsubscribeAnalytics();
      this.unsubscribeAnalytics = undefined;
    }
    this.processHostEl = null;
  }

  mount(): void {
    this.renderCollection();
  }

  private clearProcessPoll(): void {
    if (this.processPollTimer !== null) {
      window.clearTimeout(this.processPollTimer);
      this.processPollTimer = null;
    }
  }

  private scheduleProcessPoll(isCurrentCollection: () => boolean): void {
    this.clearProcessPoll();
    const activeProcs = this.context.plugin.processRegistry.list().filter((p: any) => p.taskType !== "daemon");
    if (activeProcs.length === 0 || this.collectionTab !== "sources") return;

    this.processPollTimer = window.setTimeout(() => {
      this.processPollTimer = null;
      if (!isCurrentCollection() || this.collectionTab !== "sources") return;
      if (this.processHostEl?.isConnected) {
        this.getOperationsTab().populateProcessMonitor(this.processHostEl);
        this.scheduleProcessPoll(isCurrentCollection);
      }
    }, 1000);
  }

  private renderCollection(): void {
    if (this.context.plugin.store.getSnapshot().activeModule !== "collection") return;
    this.clearProcessPoll();
    this.processHostEl = null;

    // Avoid blowing away an active input field during background Daemon polling.
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLElement
      && (activeEl.matches("input, textarea") || activeEl.closest(".aos-ingest-page") !== null)
      && this.context.mainPane.querySelector(".aos-ingest-page")
      && (activeEl.tagName === "TEXTAREA" || activeEl.tagName === "INPUT")
    ) {
      return;
    }

    const renderToken = ++this.collectionRenderToken;
    const pageRenderId = this.context.getCurrentRenderId();
    const isCurrentCollection = (): boolean =>
      this.context.isShellActive()
      && this.context.plugin.store.getSnapshot().activeModule === "collection"
      && this.collectionRenderToken === renderToken
      && this.context.getCurrentRenderId() === pageRenderId;

    this.context.mainPane.empty();
    const snapshot = this.context.plugin.hamasxiangAdapter.getSnapshot();
    const page = this.context.mainPane.createDiv({ cls: "aos-page aos-ingest-page" });

    const heading = page.createDiv({ cls: "aos-page-heading" });
    const titleBlock = heading.createDiv();
    titleBlock.createDiv({ cls: "aos-page-title", text: "采集 · Ingest Engine" });
    titleBlock.createDiv({
      cls: "aos-page-subtitle",
      text: "多平台音视频字幕、图文卷宗与 X 巡逻摄取工作台（本地 Daemon HTTP 接口）",
    });

    const headingActions = heading.createDiv({ cls: "aos-page-heading-actions" });
    AosUI.segmentedControl(headingActions, {
      activeId: this.collectionTab,
      tabs: [
        { id: "capture", label: "采集台", icon: "radio-tower" },
        { id: "sources", label: "源站与维护", icon: "wrench" },
        { id: "config", label: "引擎配置", icon: "sliders" },
      ],
      onChange: async nextTab => {
        if (nextTab !== "capture" && nextTab !== "sources" && nextTab !== "config") return;
        if (this.collectionTab === nextTab) return;
        const tabToken = ++this.collectionTabToken;
        this.collectionTab = nextTab;

        if (nextTab === "sources") {
          this.context.plugin.analyticsService.setActive(true);
          if (!this.unsubscribeAnalytics) {
            this.unsubscribeAnalytics = this.context.plugin.analyticsService.subscribe(() => {
              if (isCurrentCollection() && this.collectionTab === "sources") {
                this.renderCollection();
              }
            });
          }
        } else {
          this.context.plugin.analyticsService.setActive(false);
        }

        if ((nextTab === "config" || nextTab === "sources") && !this.isEnvLoaded()) {
          await this.loadEnvConfig();
          this.setEnvLoaded(true);
        }
        if (tabToken === this.collectionTabToken && isCurrentCollection()) {
          this.renderCollection();
        }
      },
    });

    if (!this.isEnvLoading() && !this.isEnvLoaded()) {
      this.setEnvLoaded(true);
      const prevDrift = this.hasHandleDrift(snapshot);
      void this.loadEnvConfig().then(() => {
        if (isCurrentCollection() && (this.collectionTab !== "capture" || this.hasHandleDrift(snapshot) !== prevDrift)) {
          this.renderCollection();
        }
      });
    }

    if (this.collectionTab === "capture") {
      this.renderCaptureWorkspace(page, snapshot);
    } else if (this.collectionTab === "sources") {
      if (this.isEnvLoading()) {
        page.createDiv({ cls: "aos-spinner-small" });
      } else {
        this.renderSourcesAndMaintenance(page, snapshot, isCurrentCollection);
      }
    } else {
      if (this.isEnvLoading()) {
        page.createDiv({ cls: "aos-spinner-small" });
      } else {
        this.getConfigTab().render(page);
        this.getOperationsTab().renderEngineeringToolsDrawer(page);
      }
    }
  }

  private hasHandleDrift(snapshot: any): boolean {
    if (!snapshot?.online) return false;
    const diskHandles = this.normalizeHandlesStr(this.getEnvConfig()["X_WATCH_HANDLES"]);
    const memHandles = this.normalizeHandlesStr(snapshot.xWatch?.handles);
    return diskHandles !== memHandles;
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
          this.collectionTab = "capture";
          this.renderCollection();
        },
      });
    }
    return this.configTab;
  }

  private ensureDedupStatusProbe(snapshot: any): void {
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
  }

  private renderCaptureWorkspace(page: HTMLDivElement, snapshot: any): void {
    this.ensureDedupStatusProbe(snapshot);
    this.renderEngineStatusBar(page, snapshot);

    if (this.hasHandleDrift(snapshot)) {
      const diskHandles = this.normalizeHandlesStr(this.getEnvConfig()["X_WATCH_HANDLES"]);
      const memHandles = this.normalizeHandlesStr(snapshot.xWatch?.handles);
      const alertDiv = page.createDiv({ cls: "aos-confirm-block aos-drift-warning" });
      alertDiv.createDiv({
        cls: "confirm-message",
        text: this.getDriftWarningText(diskHandles, memHandles, snapshot.activeJobs, this.context.plugin.daemonOwnership),
      });
    }

    const dualGrid = page.createDiv({ cls: "aos-ingest-dual-grid" });
    const leftCol = dualGrid.createDiv({ cls: "aos-ingest-col" });
    const rightCol = dualGrid.createDiv({ cls: "aos-ingest-col" });

    this.renderCaptureInputCard(leftCol, snapshot);
    this.renderTaskQueuePanel(rightCol);
    this.renderCompactConsolePanel(rightCol);
  }

  private renderEngineStatusBar(page: HTMLDivElement, snapshot: any): void {
    const owner = this.context.plugin.daemonOwnership;
    const ownerText = owner === "managed"
      ? "单实例受控运行中"
      : owner === "external"
        ? "复用外部进程"
        : "等待拉起";

    const bar = page.createDiv({ cls: `aos-ingest-status-bar ${snapshot.online ? "is-online" : "is-offline"}` });

    const left = bar.createDiv({ cls: "aos-ingest-status-identity" });
    const emblem = left.createDiv({ cls: "aos-ingest-emblem" });
    setIcon(emblem, "radio-tower");

    const titleWrap = left.createDiv({ cls: "aos-ingest-status-text" });
    const titleTop = titleWrap.createDiv({ cls: "aos-ingest-status-title-row" });
    titleTop.createSpan({ cls: "aos-ingest-engine-name", text: "Ingest Daemon" });
    AosUI.statusBadge(titleTop, {
      online: Boolean(snapshot.online),
      onlineText: snapshot.version ? `:8765 · v${snapshot.version}` : ":8765 · 在线",
      offlineText: "服务离线",
    });
    AosUI.badge(titleTop, {
      label: `活跃 ${snapshot.activeJobs ?? 0}`,
      tone: (snapshot.activeJobs ?? 0) > 0 ? "info" : "neutral",
    });

    const subText = snapshot.checkedAt
      ? `${ownerText} · X Watch ${this.context.xWatchLabel(snapshot.xWatch)} · 检查于 ${this.context.formatSnapshotTime(snapshot.checkedAt)}`
      : `${ownerText} · 尚未完成健康检查`;
    titleWrap.createDiv({ cls: "aos-ingest-status-sub", text: subText });

    if (snapshot.online && snapshot.platformHealth?.platforms) {
      const strip = left.createDiv({ cls: "aos-ingest-platform-pills" });
      const labels: Array<[string, string]> = [
        ["bilibili", "B站"],
        ["douyin", "抖音"],
        ["xiaohongshu", "小红书"],
        ["x", "X"],
        ["youtube", "YT"],
      ];
      for (const [key, shortLabel] of labels) {
        const plat = snapshot.platformHealth.platforms[key];
        const status = plat?.status ?? "";
        const ready = ["ready", "fallback_ready", "sidecar_ready"].includes(status);
        const warn = ["degraded", "public_fallback_only", "login_unverified"].includes(status);
        const dotCls = ready ? "aos-status-dot" : warn ? "aos-status-dot is-queued" : "aos-status-dot is-error";
        AosUI.badge(strip, {
          label: shortLabel,
          dotClass: dotCls,
          title: `${shortLabel}: ${this.platformHealthStatusLabel(status)}`,
        });
      }
    }

    const actions = bar.createDiv({ cls: "aos-ingest-status-actions" });
    AosUI.workbenchButton(actions, {
      label: "刷新",
      icon: "refresh-cw",
      tone: "quiet",
      title: "刷新 Daemon 状态与本地 Vault 索引",
      onClick: async () => {
        await Promise.all([
          this.context.plugin.indexService.build(),
          this.context.plugin.hamasxiangAdapter.refresh(true),
        ]);
        new Notice("Ingest 状态与本地索引已刷新");
      },
    });
    AosUI.workbenchButton(actions, {
      label: "巡逻 X",
      icon: "radar",
      tone: "default",
      title: "立即触发一轮 X / Twitter 巡逻抓取",
      onClick: () => void this.context.runXWatch(),
    });

    const dedupText = !snapshot.online
      ? "去重锁"
      : this.isDedupEnabled === null
        ? "去重锁…"
        : this.isDedupEnabled
          ? "去重锁 · 开"
          : "去重锁 · 关";
    AosUI.workbenchButton(actions, {
      label: dedupText,
      icon: this.isDedupEnabled ? "shield-check" : "shield-off",
      tone: this.isDedupEnabled ? "primary" : "quiet",
      isDisabled: !snapshot.online || this.isDedupEnabled === null || this.isTogglingDedup,
      title: "切换 Worker 1 小时防重复抓取锁",
      onClick: async () => {
        if (!snapshot.online || this.isDedupEnabled === null || this.isTogglingDedup) return;
        this.isTogglingDedup = true;
        const originalState = this.isDedupEnabled;
        this.isDedupEnabled = !originalState;
        this.renderCollection();
        try {
          const newEnabled = await this.context.plugin.workerControl.toggleStatus(originalState);
          this.isDedupEnabled = newEnabled;
          new Notice(newEnabled ? "1h 去重锁已开启" : "1h 去重锁已关闭");
        } catch (err: any) {
          this.isDedupEnabled = originalState;
          new Notice(err?.message ?? String(err));
        } finally {
          this.isTogglingDedup = false;
          this.renderCollection();
        }
      },
    });

    if (!snapshot.online) {
      AosUI.workbenchButton(actions, {
        label: "启动引擎",
        icon: "play",
        tone: "primary",
        onClick: () => void this.context.plugin.startDaemon(),
      });
    } else if (owner === "managed") {
      AosUI.workbenchButton(actions, {
        label: "停止",
        icon: "square",
        tone: "danger",
        onClick: () => void this.context.plugin.stopDaemon(),
      });
    }

    const resourceErrors = this.context.plugin.hamasxiangAdapter.getResourceErrors();
    if (resourceErrors.length > 0) {
      AosUI.badge(bar, {
        label: `${resourceErrors.length} 项数据源告警`,
        tone: "danger",
        title: resourceErrors.map((e: any) => `${e.resource}: ${e.message}`).join("\n"),
      });
    }
  }

  private renderCaptureInputCard(parent: HTMLElement, _snapshot: any): void {
    const enqueuePanel = AosUI.panel(parent, {
      title: "统一链接投递",
      note: "粘贴 B站 / 抖音 / 小红书 / X / 普通网页链接，自动匹配适配器与字幕 ASR 流水线。",
      className: "aos-ingest-capture-card",
    }).panelEl;

    const urlInput = enqueuePanel.createEl("textarea", {
      cls: "aos-job-url-input aos-ingest-textarea",
      attr: {
        placeholder: "粘贴一个或多个链接（支持换行分隔、微信分享文案或 Markdown 链接）",
        rows: "6",
        spellcheck: "false",
      },
    });
    urlInput.value = this.draftCaptureText;

    const inputHint = enqueuePanel.createDiv({ cls: "aos-job-input-hint" });
    const updateInputHint = (): void => {
      const urls = dedupeCaptureUrls(urlInput.value);
      if (!urls.length) {
        inputHint.setText("等待粘贴链接；提交时自动去重并提取有效 HTTPS 页面。");
        inputHint.removeClass("has-links");
        return;
      }
      const platforms = [...new Set(urls.map(capturePlatformLabel))];
      inputHint.setText(`已识别 ${urls.length} 条有效链接 · ${platforms.join(" / ")}`);
      inputHint.addClass("has-links");
    };
    updateInputHint();

    urlInput.addEventListener("input", () => {
      this.draftCaptureText = urlInput.value;
      updateInputHint();
    });

    const footerRow = enqueuePanel.createDiv({ cls: "aos-ingest-capture-footer" });
    const leftControls = footerRow.createDiv({ cls: "aos-ingest-capture-options" });

    const advToggle = AosUI.workbenchButton(leftControls, {
      label: this.advancedOpen ? "收起选项" : "抓取选项",
      icon: "sliders-horizontal",
      tone: "quiet",
      onClick: () => {
        this.advancedOpen = !this.advancedOpen;
        advBox.classList.toggle("is-hidden", !this.advancedOpen);
      },
    });
    advToggle.setAttr("aria-expanded", String(this.advancedOpen));

    const submitBtn = AosUI.workbenchButton(footerRow, {
      label: "加入采集队列",
      icon: "send",
      tone: "primary",
    });

    const advBox = enqueuePanel.createDiv({
      cls: `aos-ingest-adv-box ${this.advancedOpen ? "" : "is-hidden"}`.trim(),
    });
    const forceLabel = advBox.createEl("label", { cls: "aos-ingest-checkbox-row" });
    const forceCheck = forceLabel.createEl("input", { attr: { type: "checkbox" } });
    forceCheck.checked = this.forceOverwrite;
    forceLabel.createSpan({ text: "覆写已有结果（仅重抓既有卷宗时勾选）" });
    forceCheck.addEventListener("change", () => {
      this.forceOverwrite = forceCheck.checked;
    });

    const receiptHost = enqueuePanel.createDiv({ cls: "aos-capture-receipt-host" });
    const previousReceipt = this.context.plugin.hamasxiangAdapter.getLastCaptureReceipt();
    if (previousReceipt) this.renderCaptureReceipt(receiptHost, previousReceipt);

    submitBtn.addEventListener("click", async () => {
      const urls = dedupeCaptureUrls(urlInput.value);
      if (!urls.length) {
        new Notice("没有识别到有效 HTTPS 页面链接");
        return;
      }
      submitBtn.disabled = true;
      const labelEl = submitBtn.querySelector(".aos-workbench-action-label");
      if (labelEl) labelEl.textContent = "入队中...";
      try {
        const receipt = await this.enqueueCaptureJob(urlInput.value, this.forceOverwrite);
        this.draftCaptureText = "";
        urlInput.value = "";
        updateInputHint();
        this.renderCaptureReceipt(receiptHost, receipt);
        new Notice(`已提交 ${receipt.sourceUrls.length || urls.length} 条链接；任务队列会自动更新。`);
      } catch (e) {
        new Notice(`采集未入队：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        submitBtn.disabled = false;
        if (labelEl) labelEl.textContent = "加入采集队列";
      }
    });
  }

  private renderTaskQueuePanel(parent: HTMLElement): void {
    const queuePanel = AosUI.panel(parent, {
      title: "采集队列",
      className: "aos-ingest-queue-panel",
    }).panelEl;

    const allTasks: OperationTask[] = this.context.plugin.hamasxiangAdapter.getTasks();
    const filterBar = queuePanel.createDiv({ cls: "aos-ingest-filter-chips" });
    const listHost = queuePanel.createDiv({ cls: "aos-ingest-queue-scroll" });

    const matchesFilter = (task: OperationTask, filter: TaskFilterId): boolean => {
      if (filter === "all") return true;
      if (filter === "active") return ["running", "queued", "awaiting_sync"].includes(task.status);
      if (filter === "success") return ["success", "online"].includes(task.status);
      return ["failed", "interrupted", "blocked", "insufficient_evidence", "offline"].includes(task.status);
    };

    const counts: Record<TaskFilterId, number> = {
      all: allTasks.length,
      active: allTasks.filter(t => matchesFilter(t, "active")).length,
      success: allTasks.filter(t => matchesFilter(t, "success")).length,
      failed: allTasks.filter(t => matchesFilter(t, "failed")).length,
    };

    const renderList = () => {
      listHost.empty();
      const visible = allTasks.filter(t => matchesFilter(t, this.taskFilter)).slice(0, 25);
      if (!visible.length) {
        AosUI.empty(listHost, "当前筛选条件下暂无任务。");
        return;
      }
      this.context.renderTaskList(listHost, visible, false);
    };

    const filters: Array<[TaskFilterId, string]> = [
      ["all", `全部 (${counts.all})`],
      ["active", `进行中 (${counts.active})`],
      ["success", `已完成 (${counts.success})`],
      ["failed", `异常/失败 (${counts.failed})`],
    ];
    for (const [id, label] of filters) {
      AosUI.chip(filterBar, {
        label,
        active: this.taskFilter === id,
        onClick: () => {
          this.taskFilter = id;
          filterBar.querySelectorAll(".aos-chip").forEach((el, idx) => {
            el.classList.toggle("is-active", filters[idx][0] === id);
          });
          renderList();
        },
      });
    }

    renderList();
  }

  private renderCompactConsolePanel(parent: HTMLElement): void {
    const logPanel = AosUI.panel(parent, {
      className: "aos-ingest-console-panel",
    }).panelEl;

    const logHeader = logPanel.createDiv({ cls: "aos-panel-header-row" });
    logHeader.createDiv({ cls: "aos-panel-title", text: "引擎实时事件流" });
    AosUI.workbenchButton(logHeader, {
      label: "展开底部日志坞",
      icon: "terminal",
      tone: "quiet",
      onClick: () => {
        const state = this.context.plugin.store.getSnapshot();
        this.context.plugin.store.patch({ logDock: { ...state.logDock, open: true } });
      },
    });

    const logsContainer = logPanel.createDiv({ cls: "aos-daemon-logs-console is-compact" });
    const allLogs = this.context.plugin.logBus.getEntries();
    const daemonLogs = allLogs.filter((entry: any) => entry.source.startsWith("hamaxiang") || entry.source.startsWith("hamasxiang"));

    if (daemonLogs.length === 0) {
      logsContainer.createDiv({ cls: "aos-empty-logs", text: "暂无 Ingest 事件流，待命中。" });
    } else {
      for (const log of daemonLogs.slice(-8)) {
        const line = logsContainer.createDiv({ cls: `aos-console-line is-${log.level}` });
        const time = new Date(log.timestamp).toLocaleTimeString("zh-CN", { hour12: false });
        line.createSpan({ cls: "console-time", text: `[${time}] ` });
        line.createSpan({ cls: "console-msg", text: log.message });
      }
      window.setTimeout(() => {
        if (logsContainer.isConnected) logsContainer.scrollTop = logsContainer.scrollHeight;
      }, 30);
    }
  }

  private async enqueueCaptureJob(rawValue: string, force = false): Promise<HamasxiangCaptureReceipt> {
    const urls = dedupeCaptureUrls(rawValue);
    if (!urls.length) throw new Error("没有识别到有效 HTTPS 页面链接");
    return await this.context.plugin.hamasxiangAdapter.submitCaptureJob({
      source_urls: urls,
      intent: "save",
      force,
      title: urls.length > 1 ? `统一采集 · ${urls.length} 条链接` : "手动采集任务",
      source: "aetheric-workbench",
    });
  }

  private renderSourcesAndMaintenance(
    page: HTMLDivElement,
    snapshot: any,
    isCurrentCollection: () => boolean,
  ): void {
    if (snapshot.online && snapshot.platformHealth) {
      this.renderPlatformHealth(page, snapshot.platformHealth);
    }

    const grid = page.createDiv({ cls: "aos-collection-grid" });
    const leftPane = grid.createDiv({ cls: "aos-collection-left-pane" });
    const rightPane = grid.createDiv({ cls: "aos-collection-right-pane" });

    this.renderXWatchSourcesPanel(leftPane, snapshot);
    this.getOperationsTab().renderMaintenancePanel(leftPane);

    const monitorPanel = AosUI.panel(leftPane, {
      title: "后台任务进程",
      note: "由工作台拉起的 ASR 修复或镜像导出进程状态。",
    }).panelEl;
    const processHost = monitorPanel.createDiv({ cls: "aos-ingest-process-host" });
    this.processHostEl = processHost;
    this.getOperationsTab().populateProcessMonitor(processHost);
    this.scheduleProcessPoll(isCurrentCollection);

    this.getAnalyticsTab().render(rightPane);

    const artPanel = AosUI.panel(rightPane, {
      title: "最近捕获产物",
      note: "最近入库的抓取摘要与来源链接。",
    }).panelEl;
    this.context.renderArtifactList(artPanel, this.context.plugin.hamasxiangAdapter.getArtifacts().slice(0, 8));
  }

  private renderXWatchSourcesPanel(parent: HTMLDivElement, snapshot: any): void {
    const env = this.getEnvConfig();
    const xPanel = AosUI.panel(parent, {
      title: "X / Twitter 巡逻数据源",
      note: "管理定时侦察的 X 账号句柄并支持单个句柄即时测试。",
    }).panelEl;

    const diskHandles = this.normalizeHandlesStr(env["X_WATCH_HANDLES"]);
    const memHandles = this.normalizeHandlesStr(snapshot.xWatch?.handles);
    if (snapshot.online && diskHandles !== memHandles) {
      const alertDiv = xPanel.createDiv({ cls: "aos-confirm-block aos-drift-warning" });
      alertDiv.createDiv({
        cls: "confirm-message",
        text: this.getDriftWarningText(diskHandles, memHandles, snapshot.activeJobs, this.context.plugin.daemonOwnership),
      });
    }

    const handlesStr = env["X_WATCH_HANDLES"] || "";
    const handles = handlesStr.split(",").map(h => h.trim()).filter(Boolean);
    const syncState = xPanel.createDiv({ cls: "aos-source-sync-state" });
    const diskState = syncState.createDiv({ cls: "aos-source-sync-item" });
    diskState.createSpan({ cls: "aos-source-sync-label", text: "已保存到 .env" });
    diskState.createSpan({
      cls: "aos-source-sync-value",
      text: handles.length ? `${handles.length} 个巡逻账号` : "尚未配置",
    });
    const runtimeState = syncState.createDiv({ cls: "aos-source-sync-item" });
    runtimeState.createSpan({ cls: "aos-source-sync-label", text: "Daemon 当前内存" });
    runtimeState.createSpan({
      cls: `aos-source-sync-value ${snapshot.online && diskHandles === memHandles ? "is-current" : "is-pending"}`,
      text: !snapshot.online
        ? "服务未运行，启动后读取"
        : diskHandles === memHandles
          ? "已与 .env 一致"
          : "仍在使用上一版配置",
    });

    const tagsContainer = xPanel.createDiv({ cls: "aos-x-handles-tags" });
    if (handles.length === 0) {
      AosUI.empty(tagsContainer, "当前未配置任何巡逻账号");
    } else {
      handles.forEach(handle => {
        const tag = tagsContainer.createDiv({ cls: "aos-x-handle-tag" });
        tag.createSpan({ text: `@${handle}` });

        const actions = tag.createDiv({ cls: "aos-x-handle-actions" });
        const testBtn = actions.createEl("button", {
          cls: "aos-x-handle-action aos-x-handle-test",
          text: "测试巡逻",
          attr: { type: "button", "aria-label": `测试单源抓取 @${handle}`, title: `仅为 @${handle} 发起一次测试巡逻` },
        });
        testBtn.addEventListener("click", async e => {
          e.stopPropagation();
          testBtn.classList.add("is-running");
          testBtn.disabled = true;
          testBtn.textContent = "测试中…";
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
          attr: { type: "button", "aria-label": `移除 @${handle}`, title: `从 .env 移除 @${handle}` },
        });
        removeBtn.addEventListener("click", async () => {
          env["X_WATCH_HANDLES"] = handles.filter(h => h !== handle).join(",");
          await this.saveEnvConfig(env);
          new Notice(`已移除 @${handle}`);
          this.renderCollection();
        });
      });
    }

    const addForm = xPanel.createDiv({ cls: "aos-add-handle-form" });
    const addInput = addForm.createEl("input", {
      cls: "aos-add-handle-input",
      attr: { placeholder: "新增巡逻账号句柄（如 karpathy）", "aria-label": "新增 X Watch 巡逻账号" },
    });
    AosUI.workbenchButton(addForm, {
      label: "添加",
      icon: "plus",
      tone: "primary",
      onClick: async () => {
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
        new Notice(`已添加巡逻账号 @${handle}`);
        this.renderCollection();
      },
    });
  }

  private renderPlatformHealth(parent: HTMLElement, health: HamasxiangPlatformHealthSnapshot): void {
    const panel = parent.createDiv({ cls: "aos-platform-health-panel" });
    const header = panel.createDiv({ cls: "aos-platform-health-header" });
    header.createDiv({ cls: "aos-panel-title", text: "平台适配器体检中心" });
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
      if (key === "bilibili") details.push(value.clipper_installed ? "Clipper 已装" : "Playwright 回退");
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
      footer.createSpan({ text: `断点缓存 ${cache.entries ?? 0}/${cache.max_entries ?? 0} · ${kilobytes} KB · TTL ${Math.round((cache.ttl_seconds ?? 0) / 60)}m` });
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
      ready: "登录态就绪",
      login_unverified: "已有 Profile 待验证",
      login_required: "未检测到专用登录态",
    };
    return labels[status] ?? status;
  }

  private renderCaptureReceipt(parent: HTMLElement, receipt: HamasxiangCaptureReceipt): void {
    parent.empty();
    const task = this.context.plugin.hamasxiangAdapter.getTasks().find((item: any) => item.id === `hamaxiang-job-${receipt.jobId}`);
    const status = task ? task.status : receipt.status;
    const row = parent.createDiv({ cls: `aos-capture-receipt ${status}` });
    const header = row.createDiv({ cls: "aos-capture-receipt-header" });
    header.createSpan({ cls: "aos-capture-receipt-title", text: "最近一次投递" });
    header.createSpan({ cls: "aos-task-status-badge", text: taskStatusLabel(status) });
    row.createDiv({
      cls: "aos-capture-receipt-detail",
      text: `${receipt.sourceUrls.length || 1} 条链接${receipt.platform ? ` · ${receipt.platform}` : ""} · 任务 ${receipt.jobId.slice(0, 8)}`,
    });
    const humanDetail = status === "success"
      ? "已完成；可在收件箱或灵感轨查看结果。"
      : status === "awaiting_sync"
        ? "内容已抓取，正在等待 Vault / 云端同步。"
        : status === "insufficient_evidence"
          ? "页面已访问，但正文、字幕或 ASR 证据不足，未写入正式笔记。"
          : status === "interrupted"
            ? "Daemon 已尝试从断点证据续跑，证据不足时可按原链接重试。"
            : status === "failed"
              ? "采集失败；可查看事件流或重试。"
              : "已进入采集队列，状态将实时刷新。";
    row.createDiv({ cls: "aos-capture-receipt-message", text: humanDetail });
  }
}
