import { Notice, setIcon } from "obsidian";
import type {
  BilibiliCaptureProfile,
  HamasxiangCaptureReceipt,
  HamasxiangPlatformHealthSnapshot,
} from "../HamasxiangAdapter";
import { HamasxiangEnvManager } from "../HamasxiangEnvManager";
import { dedupeCaptureUrls, capturePlatformLabel } from "../CaptureUrlUtils";
import { taskStatusLabel } from "../ui/OperationTaskViews";
import { AosUI } from "../ui/AosUI";
import {
  BILIBILI_PROFILE_PRESETS,
  BilibiliCollectionModal,
  renderBilibiliProfileSelector,
} from "./collection/BilibiliCollectionModal";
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

type CollectionTabId = "capture" | "maintenance";
type TaskFilterId = "all" | "active" | "success" | "failed";

/**
 * CollectionPage ("采集 · Ingest Engine"):
 * Streamlined 2-tab multi-platform ingestion, local Vault delivery, and adapter maintenance console.
 */
export class CollectionPage {
  private collectionTab: CollectionTabId = "capture";
  private taskFilter: TaskFilterId = "all";
  private draftCaptureText = "";
  private forceOverwrite = false;
  private includeAiSummary = false;
  private captureProfile: BilibiliCaptureProfile = "standard";
  private advancedOpen = false;
  private collectionRenderToken = 0;
  private unsubscribeAnalytics?: () => void;
  private processPollTimer: number | null = null;
  private operationsTab: CollectionOperationsTab | null = null;
  private analyticsTab: CollectionAnalyticsTab | null = null;
  private configTab: CollectionConfigTab | null = null;
  private processHostEl: HTMLElement | null = null;
  private pageRootEl: HTMLElement | null = null;
  private tabButtons: Map<string, HTMLButtonElement> | null = null;
  private tabBodyEl: HTMLDivElement | null = null;

  private get envManager(): HamasxiangEnvManager {
    return this.context.plugin.hamasxiangAdapter.envManager;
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
    this.pageRootEl = null;
    this.tabButtons = null;
    this.tabBodyEl = null;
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
    if (activeProcs.length === 0 || this.collectionTab !== "maintenance") return;

    this.processPollTimer = window.setTimeout(() => {
      this.processPollTimer = null;
      if (!isCurrentCollection() || this.collectionTab !== "maintenance") return;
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
    const isCurrentCollection = (): boolean =>
      this.context.isShellActive()
      && this.context.plugin.store.getSnapshot().activeModule === "collection";

    if (!this.pageRootEl || this.pageRootEl.parentElement !== this.context.mainPane || !this.tabBodyEl?.isConnected) {
      this.context.mainPane.empty();
      const page = this.context.mainPane.createDiv({ cls: "aos-page aos-ingest-page" });
      this.pageRootEl = page;

      const heading = page.createDiv({ cls: "aos-page-heading" });
      const titleBlock = heading.createDiv();
      titleBlock.createDiv({ cls: "aos-page-title", text: "采集 · Ingest Engine" });
      titleBlock.createDiv({
        cls: "aos-page-subtitle",
        text: "多平台音视频字幕与图文卷宗摄取工作台（本地抓包、直写 Obsidian Vault）",
      });

      const tabsBar = page.createDiv({ cls: "aos-page-tabs-bar" });
      const segmented = AosUI.segmentedControl(tabsBar, {
        className: "aos-hermes-tabs--page",
        activeId: this.collectionTab,
        tabs: [
          { id: "capture", label: "采集台", icon: "radio-tower" },
          { id: "maintenance", label: "维护与诊断", icon: "wrench" },
        ],
        onChange: nextTab => {
          if (nextTab !== "capture" && nextTab !== "maintenance") return;
          if (this.collectionTab === nextTab) return;
          this.collectionTab = nextTab;
          this.syncTabButtons();

          if (nextTab === "maintenance") {
            let initialSubscribe = true;
            if (!this.unsubscribeAnalytics) {
              this.unsubscribeAnalytics = this.context.plugin.analyticsService.subscribe(() => {
                if (initialSubscribe) {
                  initialSubscribe = false;
                  return;
                }
                if (isCurrentCollection() && this.collectionTab === "maintenance") {
                  this.renderTabBody();
                }
              });
            }
            this.context.plugin.analyticsService.setActive(true);
            if (!this.isEnvLoaded() && !this.isEnvLoading()) {
              void this.loadEnvConfig().then(() => {
                this.setEnvLoaded(true);
                if (isCurrentCollection() && this.collectionTab === "maintenance") {
                  this.renderTabBody();
                }
              });
            }
          } else {
            this.context.plugin.analyticsService.setActive(false);
          }

          this.renderTabBody();
        },
      });
      this.tabButtons = segmented.buttons;
      this.tabBodyEl = page.createDiv({ cls: "aos-ingest-tab-body" });
    } else {
      this.syncTabButtons();
    }

    if (!this.isEnvLoading() && !this.isEnvLoaded()) {
      this.setEnvLoaded(true);
      void this.loadEnvConfig().then(() => {
        if (isCurrentCollection() && this.collectionTab === "maintenance") {
          this.renderTabBody();
        }
      });
    }

    if (renderToken === this.collectionRenderToken) {
      this.renderTabBody();
    }
  }

  private syncTabButtons(): void {
    if (!this.tabButtons) return;
    for (const [id, btn] of this.tabButtons.entries()) {
      btn.classList.toggle("is-active", id === this.collectionTab);
    }
  }

  private renderTabBody(): void {
    if (!this.tabBodyEl || !this.tabBodyEl.isConnected) return;
    const isCurrentCollection = (): boolean =>
      this.context.isShellActive()
      && this.context.plugin.store.getSnapshot().activeModule === "collection";

    this.clearProcessPoll();
    this.processHostEl = null;
    this.tabBodyEl.empty();

    const snapshot = this.context.plugin.hamasxiangAdapter.getSnapshot();
    if (this.collectionTab === "capture") {
      this.renderCaptureWorkspace(this.tabBodyEl, snapshot);
    } else {
      this.renderSourcesAndMaintenance(this.tabBodyEl, snapshot, isCurrentCollection);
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
          this.collectionTab = "capture";
          this.renderCollection();
        },
      });
    }
    return this.configTab;
  }

  private renderCaptureWorkspace(page: HTMLDivElement, snapshot: any): void {
    this.renderEngineStatusBar(page, snapshot);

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
      ? `${ownerText} · 本地直写 Vault · 检查于 ${this.context.formatSnapshotTime(snapshot.checkedAt)}`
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
    const footerRow = enqueuePanel.createDiv({ cls: "aos-ingest-capture-footer" });
    const leftControls = footerRow.createDiv({ cls: "aos-ingest-capture-options" });

    const advToggle = AosUI.workbenchButton(leftControls, {
      label: this.advancedOpen ? "收起选项" : "抓取选项",
      icon: "sliders-horizontal",
      tone: "quiet",
      onClick: () => {
        this.advancedOpen = !this.advancedOpen;
        advBox.classList.toggle("is-hidden", !this.advancedOpen);
        const lbl = advToggle.querySelector(".aos-workbench-action-label");
        if (lbl) lbl.textContent = this.advancedOpen ? "收起选项" : "抓取选项";
        advToggle.setAttr("aria-expanded", String(this.advancedOpen));
      },
    });
    advToggle.setAttr("aria-expanded", String(this.advancedOpen));

    const expandCollectionBtn = AosUI.workbenchButton(leftControls, {
      label: "展开合集选集",
      icon: "list-video",
      tone: "quiet",
      title: "解析 B 站多 P / 合集链接，勾选指定剧集批量入队",
    });

    const submitBtn = AosUI.workbenchButton(footerRow, {
      label: "加入采集队列",
      icon: "send",
      tone: "primary",
    });

    const findBilibiliUrl = (raw: string): string | undefined =>
      dedupeCaptureUrls(raw).find(u => capturePlatformLabel(u) === "B站");

    const updateInputHint = (): void => {
      const urls = dedupeCaptureUrls(urlInput.value);
      const hasBili = Boolean(findBilibiliUrl(urlInput.value));
      expandCollectionBtn.disabled = !hasBili;
      const presetLabel = BILIBILI_PROFILE_PRESETS.find(p => p.id === this.captureProfile)?.label ?? "标准 · 纯字幕";
      if (!urls.length) {
        inputHint.setText(`等待粘贴链接；提交时自动去重并提取有效 HTTPS 页面。（当前预设：${presetLabel}）`);
        inputHint.removeClass("has-links");
        return;
      }
      const platforms = [...new Set(urls.map(capturePlatformLabel))];
      inputHint.setText(
        hasBili
          ? `已识别 ${urls.length} 条有效链接 · ${platforms.join(" / ")} · 预设：${presetLabel}`
          : `已识别 ${urls.length} 条有效链接 · ${platforms.join(" / ")}`,
      );
      inputHint.addClass("has-links");
    };
    updateInputHint();

    urlInput.addEventListener("input", () => {
      this.draftCaptureText = urlInput.value;
      updateInputHint();
    });

    const advBox = enqueuePanel.createDiv({
      cls: `aos-ingest-adv-box ${this.advancedOpen ? "" : "is-hidden"}`.trim(),
    });
    renderBilibiliProfileSelector(advBox, this.captureProfile, profile => {
      this.captureProfile = profile;
      updateInputHint();
    });

    const forceLabel = advBox.createEl("label", { cls: "aos-ingest-checkbox-row" });
    const forceCheck = forceLabel.createEl("input", { attr: { type: "checkbox" } });
    forceCheck.checked = this.forceOverwrite;
    forceLabel.createSpan({ text: "覆写已有结果（仅重抓既有卷宗时勾选）" });
    forceCheck.addEventListener("change", () => {
      this.forceOverwrite = forceCheck.checked;
    });

    const aiSummaryLabel = advBox.createEl("label", { cls: "aos-ingest-checkbox-row" });
    const aiSummaryCheck = aiSummaryLabel.createEl("input", { attr: { type: "checkbox" } });
    aiSummaryCheck.checked = this.includeAiSummary;
    aiSummaryLabel.createSpan({ text: "附加本地 AI 简要概述（默认跳过，保留纯净字幕与原文直写 Vault）" });
    aiSummaryCheck.addEventListener("change", () => {
      this.includeAiSummary = aiSummaryCheck.checked;
    });

    const receiptHost = enqueuePanel.createDiv({ cls: "aos-capture-receipt-host" });
    const previousReceipt = this.context.plugin.hamasxiangAdapter.getLastCaptureReceipt();
    if (previousReceipt) this.renderCaptureReceipt(receiptHost, previousReceipt);

    expandCollectionBtn.addEventListener("click", async () => {
      const biliUrl = findBilibiliUrl(urlInput.value);
      if (!biliUrl) {
        new Notice("请先粘贴一条 B 站视频或合集链接");
        return;
      }
      expandCollectionBtn.disabled = true;
      const lbl = expandCollectionBtn.querySelector(".aos-workbench-action-label");
      if (lbl) lbl.textContent = "解析合集中...";
      try {
        const expanded = await this.context.plugin.hamasxiangAdapter.expandBilibiliCollection(biliUrl);
        if (expanded.items.length <= 1) {
          new Notice("该 B 站链接仅包含单集（P1），可直接点击「加入采集队列」。");
          return;
        }
        new BilibiliCollectionModal(
          this.context.app,
          expanded,
          this.captureProfile,
          this.includeAiSummary,
          async payload => {
            this.captureProfile = payload.captureProfile;
            this.includeAiSummary = payload.includeAiSummary;
            const receipt = await this.context.plugin.hamasxiangAdapter.submitCaptureJob({
              source_urls: payload.urls,
              intent: "save",
              force: this.forceOverwrite,
              skip_ai: !payload.includeAiSummary,
              capture_profile: payload.captureProfile,
              capture_first_frame: payload.captureProfile === "first_frame",
              title: `${payload.collectionTitle} · 选集 ${payload.urls.length} 集`,
              source: "aetheric-workbench",
            });
            this.draftCaptureText = "";
            urlInput.value = "";
            updateInputHint();
            this.renderCaptureReceipt(receiptHost, receipt);
            new Notice(`已将 ${payload.urls.length} 集《${payload.collectionTitle}》加入采集队列。`);
          },
        ).open();
      } catch (e) {
        new Notice(`解析 B 站合集失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        if (lbl) lbl.textContent = "展开合集选集";
        expandCollectionBtn.disabled = !findBilibiliUrl(urlInput.value);
      }
    });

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

    const allTasks: OperationTask[] = this.context.plugin.hamasxiangAdapter
      .getTasks()
      .filter((t: OperationTask) => t.kind === "capture-job");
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
        AosUI.empty(listHost, "当前筛选条件下暂无采集任务（工作台投递与微信 Bot 任务会在此汇总）。");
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
      skip_ai: !this.includeAiSummary,
      capture_profile: this.captureProfile,
      capture_first_frame: this.captureProfile === "first_frame",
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

    this.getOperationsTab().renderMaintenancePanel(leftPane);

    const monitorPanel = AosUI.panel(leftPane, {
      title: "后台任务进程",
      note: "由工作台拉起的字幕补抓或维护进程状态。",
    }).panelEl;
    const processHost = monitorPanel.createDiv({ cls: "aos-ingest-process-host" });
    this.processHostEl = processHost;
    this.getOperationsTab().populateProcessMonitor(processHost);
    this.scheduleProcessPoll(isCurrentCollection);

    this.getConfigTab().render(leftPane);

    this.getAnalyticsTab().render(rightPane);

    const artPanel = AosUI.panel(rightPane, {
      title: "最近捕获产物",
      note: "最近入库的抓取摘要与来源链接。",
    }).panelEl;
    this.context.renderArtifactList(artPanel, this.context.plugin.hamasxiangAdapter.getArtifacts().slice(0, 8));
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
      ? "已完成并直写 Obsidian Vault，可在收件箱打开查看。"
      : status === "awaiting_sync"
        ? "内容已抓取，正在写入本地 Vault。"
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
