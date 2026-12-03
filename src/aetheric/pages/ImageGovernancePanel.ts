import { App, Notice } from "obsidian";
import { AosUI } from "../ui/AosUI";
import type {
  ImageGovernanceCandidate,
  ImageGovernanceCandidateSort,
  ImageRegistrationReceipt,
  ImageGovernanceBatchReceipt,
} from "../ImageGovernanceService";
import { sortImageGovernanceCandidates } from "../ImageGovernanceService";
import { CloudAssetPreviewModal } from "./InspirationModals";

export interface ImageGovernancePanelContext {
  app: App;
  plugin: any;
  renderMain: () => void;
  formatBytes: (bytes: number) => string;
  formatSnapshotTime: (timestamp: number) => string;
  metric: (parent: HTMLElement, label: string, value: string, detail: string) => HTMLDivElement;
  actionButton: (parent: HTMLElement, label: string, onClick: () => void | Promise<void>) => HTMLButtonElement;
}

export class ImageGovernancePanel {
  public imageGovernanceCandidates: ImageGovernanceCandidate[] | null = null;
  public imageGovernanceCandidateFilter: "all" | "recommended" | "unreferenced" | "attention" | "referenced" = "recommended";
  public imageGovernanceCandidateSort: ImageGovernanceCandidateSort = "largest";
  public imageRegistrationSelection = new Set<string>();
  public imageRegistrationRunning = false;
  public imageRegistrationReceipt: ImageRegistrationReceipt | null = null;
  public imageGovernanceBatchRunning = false;
  public imageGovernanceBatchReceipt: ImageGovernanceBatchReceipt | null = null;
  public imagePanelExpanded = {
    local: true,
    cloud: true,
    retention: false,
  };
  public selectedGovernancePaths = new Set<string>();

  constructor(private context: ImageGovernancePanelContext) {}

  showCandidates(): void {
    this.imagePanelExpanded.local = true;
    this.imageGovernanceCandidates = this.context.plugin.imageGovernance.listGovernanceCandidates(30);
    this.selectedGovernancePaths.clear();
  }

  visibleCandidates(): ImageGovernanceCandidate[] {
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

  public visibleImageGovernanceCandidates(): ImageGovernanceCandidate[] {
    return this.visibleCandidates();
  }

  public renderImageGovernancePanel(parent: HTMLElement): void {
    this.render(parent);
  }

  render(parent: HTMLElement): void {
    const settings = this.context.plugin.settings.imageGovernance;
    const snapshot = this.context.plugin.imageGovernance.getSnapshot();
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
      ? `${this.context.formatBytes(Math.max(0, snapshot.bytesBefore - snapshot.bytesAfter))} 已释放`
      : "尚未产生压缩回执";
    local.createDiv({ cls: "aos-panel-note", text: `${savings}；仅处理超过 ${this.context.formatBytes(settings.minBytes)} 的 PNG/JPEG，WebP 作为显示版本，原图继续保留。` });
    local.createDiv({
      cls: "aos-panel-note",
      text: "安全批次：每次最多编码 10 张新图；已有 PNG/JPG + WebP 每次最多补登记 20 对；.source-png 等隐藏原稿目录永不进入治理队列。",
    });
    if (snapshot.lastError) {
      local.createDiv({ cls: "aos-panel-note is-warning", text: `最近一次本地失败：${snapshot.lastError}` });
    }
    const localActions = local.createDiv({ cls: "aos-action-row" });
    this.context.actionButton(localActions, "扫描本地图片", async () => {
      await this.context.plugin.imageGovernance.scanNow(false);
      this.imageGovernanceCandidates = null;
      this.selectedGovernancePaths.clear();
      this.context.renderMain();
    });
    this.context.actionButton(localActions, "加载候选清单", () => {
      this.imageGovernanceCandidates = this.context.plugin.imageGovernance.listGovernanceCandidates(100);
      const available = new Set((this.imageGovernanceCandidates ?? []).map(item => item.path));
      this.selectedGovernancePaths = new Set(
        [...this.selectedGovernancePaths].filter(path => available.has(path)).slice(0, 10),
      );
      this.context.renderMain();
    });
    this.context.actionButton(localActions, settings.autoCompress ? "暂停自动治理" : "开启自动治理", async () => {
      settings.autoCompress = !settings.autoCompress;
      await this.context.plugin.saveSettings();
      this.context.renderMain();
    });

    if (this.imageGovernanceCandidates !== null) {
      const visible = this.visibleCandidates();
      const candidatePanel = local.createDiv({ cls: "aos-image-governance-candidates" });
      const candidateHeading = candidatePanel.createDiv({ cls: "aos-image-governance-candidate-heading" });
      const headingCopy = candidateHeading.createDiv();
      headingCopy.createDiv({ cls: "aos-image-governance-section-title", text: "历史图片候选 · 显式小批次" });
      headingCopy.createDiv({
        cls: "aos-panel-note",
        text: `当前可见 ${visible.length} / 全部 ${this.imageGovernanceCandidates.length} 张；仅会处理勾选项，单批上限 10 张。`,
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
          this.context.renderMain();
        });
      }
      AosUI.select(filterRow, {
        className: "aos-image-governance-sort",
        ariaLabel: "候选图片排序",
        searchable: false,
        value: this.imageGovernanceCandidateSort,
        options: [
          { value: "largest", label: "体积最大" },
          { value: "newest", label: "最近更新" },
          { value: "most-referenced", label: "引用最多" },
        ],
        onChange: value => {
          this.imageGovernanceCandidateSort = value as ImageGovernanceCandidateSort;
          this.context.renderMain();
        },
      });

      const selectionActions = candidatePanel.createDiv({ cls: "aos-action-row aos-image-governance-selection-actions" });
      this.context.actionButton(selectionActions, "选择前 10 张", () => {
        this.selectedGovernancePaths = new Set(
          this.visibleCandidates()
            .filter(item => item.selectableByDefault)
            .slice(0, 10)
            .map(item => item.path),
        );
        this.context.renderMain();
      });
      this.context.actionButton(selectionActions, "清空选择", () => {
        this.selectedGovernancePaths.clear();
        this.context.renderMain();
      });
      const governSelected = this.context.actionButton(
        selectionActions,
        this.imageGovernanceBatchRunning
          ? "正在治理…"
          : `治理已选（${this.selectedGovernancePaths.size}）`,
        async () => {
          if (this.imageGovernanceBatchRunning || this.selectedGovernancePaths.size === 0) return;
          this.imageGovernanceBatchRunning = true;
          this.context.renderMain();
          try {
            const receipt: ImageGovernanceBatchReceipt = await this.context.plugin.imageGovernance.governSelectedImagesNow(
              [...this.selectedGovernancePaths],
            );
            this.imageGovernanceBatchReceipt = receipt;
            const converted = new Set(
              receipt.results
                .filter(item => item.status === "converted")
                .map(item => item.path),
            );
            this.selectedGovernancePaths = new Set(
              [...this.selectedGovernancePaths].filter(path => !converted.has(path)),
            );
            this.imageGovernanceCandidates = this.context.plugin.imageGovernance.listGovernanceCandidates(100);
            new Notice(`图片批次完成：${receipt.results.filter(item => item.status === "converted").length} 张已转换`);
          } catch (error) {
            new Notice(error instanceof Error ? error.message : String(error));
          } finally {
            this.imageGovernanceBatchRunning = false;
            this.context.renderMain();
          }
        },
      );
      governSelected.disabled = this.imageGovernanceBatchRunning || this.selectedGovernancePaths.size === 0;

      if (visible.length === 0) {
        candidatePanel.createDiv({ cls: "aos-panel-note", text: "当前筛选下没有满足体积门槛且尚无同名 WebP 的候选图片。" });
      } else {
        const candidateList = candidatePanel.createDiv({ cls: "aos-image-governance-candidate-list" });
        const kindLabel = {
          recommended: "推荐",
          unreferenced: "无引用",
          retired_source: "退役来源",
          operational_evidence: "运维证据",
        } as const;
        for (const candidate of visible) {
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
            this.context.renderMain();
          });
          const copy = row.createDiv({ cls: "aos-image-governance-candidate-copy" });
          const title = copy.createDiv({ cls: "aos-image-governance-candidate-title" });
          title.createSpan({ cls: `aos-image-governance-candidate-kind is-${candidate.kind}`, text: kindLabel[candidate.kind] });
          title.createSpan({ cls: "aos-image-governance-candidate-name", text: candidate.name });
          copy.createDiv({ cls: "aos-image-governance-candidate-path", text: candidate.path });
          copy.createDiv({ cls: "aos-image-governance-candidate-reason", text: candidate.reason });
          row.createDiv({
            cls: "aos-image-governance-candidate-meta",
            text: `${this.context.formatBytes(candidate.bytes)} · ${candidate.referenceCount} 条引用 · ${candidate.area} · ${this.context.formatSnapshotTime(candidate.modifiedAt)}`,
          });
        }
      }
    }

    const batchHistory = this.context.plugin.imageGovernance.getBatchHistory().slice(0, 5);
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
          text: this.context.formatSnapshotTime(batch.finishedAt || batch.createdAt),
        });
        const saved = Math.max(0, batch.bytesBefore - batch.bytesAfter);
        batchBlock.createDiv({
          cls: "aos-panel-note",
          text: `${batch.paths.length} 张合法候选 · 原始体积 ${this.context.formatBytes(batch.totalBytes)}${saved > 0 ? ` · 节省 ${this.context.formatBytes(saved)}` : ""}`,
        });
        const resultList = batchBlock.createDiv({ cls: "aos-image-governance-result-list" });
        for (const result of batch.results) {
          const row = resultList.createDiv({ cls: `aos-image-governance-result is-${result.status}` });
          row.createSpan({ cls: "aos-image-governance-result-status", text: (statusLabel as Record<string, string>)[result.status] ?? result.status });
          row.createSpan({ cls: "aos-image-governance-result-path", text: result.path });
          const delta = result.afterBytes !== undefined
            ? `${this.context.formatBytes(result.beforeBytes)} → ${this.context.formatBytes(result.afterBytes)}`
            : result.error || this.context.formatBytes(result.beforeBytes);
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
    const daemonOnline = this.context.plugin.hamasxiangAdapter.getSnapshot().online;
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
        ? this.context.formatSnapshotTime(lastProductionVerification)
        : "尚无",
      hasProductionVerification
        ? `${cloud.provider || "tencent_cos"} · 状态刷新 ${cloud.checkedAt ? this.context.formatSnapshotTime(cloud.checkedAt) : "—"}`
        : `尚无生产验签 · ${cloudStateLabel[cloud.state] ?? cloud.state} · 状态刷新 ${cloud.checkedAt ? this.context.formatSnapshotTime(cloud.checkedAt) : "—"}`,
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
    const refreshCloud = this.context.actionButton(cloudActions, "刷新云仓状态", async () => {
      await this.context.plugin.imageGovernance.refreshRegistrySummary();
      this.context.renderMain();
    });
    refreshCloud.disabled = !daemonOnline;
    if (!daemonOnline) refreshCloud.title = "本机 Daemon 离线，无法读取云仓状态";

    const refreshCloudImageLinks = this.context.actionButton(cloudActions, "刷新云端笔记图片链接", async () => {
      const receipt = await this.context.plugin.hamasxiangAdapter.requestCloudImageLinkRefresh();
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

    const reconcileExisting = this.context.actionButton(cloudActions, "补登记已有 WebP（最多 20 对）", async () => {
      await this.context.plugin.imageGovernance.reconcileExistingDerivativesNow(20);
      this.context.renderMain();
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

    const uploadPending = this.context.actionButton(cloudActions, cloud.running ? "云上传进行中" : "上传待办", async () => {
      await this.context.plugin.imageGovernance.runPendingUploads(20);
      this.context.renderMain();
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

    const restoreDrill = this.context.actionButton(cloudActions, cloud.restore.running ? "恢复抽检进行中" : "恢复抽检", async () => {
      await this.context.plugin.imageGovernance.runRestoreDrill("display");
      this.context.renderMain();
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
    const runSampler = this.context.actionButton(samplerActions, sampler.running ? "抽样进行中" : "立即抽样 1 项", async () => {
      await this.context.plugin.imageGovernance.runRestoreSampler();
      this.context.renderMain();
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
    const pauseSampler = this.context.actionButton(
      samplerActions,
      sampler.paused ? "恢复自动抽样" : "暂停自动抽样",
      async () => {
        await this.context.plugin.imageGovernance.pauseRestoreSampler(!sampler.paused);
        this.context.renderMain();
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
          return Number.isFinite(parsed) ? this.context.formatSnapshotTime(parsed) : "时间无效";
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
              .map((reason: string) => retentionReasonLabels[reason] ?? reason)
              .join(" · "),
          });
        }
        const rowActions = row.createDiv({ cls: "aos-image-retention-actions" });
        const runExactRestore = async (role: "original" | "display"): Promise<void> => {
          await this.context.plugin.imageGovernance.runRestoreDrill(role, item.assetId);
          this.context.renderMain();
        };
        const previewCloud = this.context.actionButton(rowActions, "云端预览", async () => {
          try {
            const receipt = await this.context.plugin.hamasxiangAdapter.issueAssetLink(item.assetId, "display");
            new CloudAssetPreviewModal(this.context.app, receipt, () => this.context.plugin.hamasxiangAdapter.issueAssetLink(item.assetId, "display")).open();
          } catch (error) {
            new Notice(`云端预览暂不可用：${error instanceof Error ? error.message : String(error)}`);
          }
        });
        const exactBlockedReason = !daemonOnline
          ? "本机 Daemon 离线"
          : !cloud.available || !cloud.configured
            ? "云仓尚未达到可用状态"
            : cloud.running || cloud.restore.running
              ? "已有云端图片任务正在运行"
              : item.state === "verification_pending"
                ? "该资产尚未完成云端双角色验签"
                : "";
        const originalDrill = this.context.actionButton(rowActions, "抽检原图", () => runExactRestore("original"));
        const displayDrill = this.context.actionButton(rowActions, "抽检展示图", () => runExactRestore("display"));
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
    const copyManifest = this.context.actionButton(retentionActions, "复制候选 Manifest", async () => {
      const manifest = await this.context.plugin.imageGovernance.getRetentionManifest();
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

  public renderImageCatalog(parent: HTMLElement): void {
    const inventory: Array<{ path: string; bytes: number; format: string; noteCount: number }> =
      this.context.plugin.imageGovernance.getLocalImageInventory();
    const snapshot = this.context.plugin.imageGovernance.getSnapshot();
    const online = this.context.plugin.hamasxiangAdapter.getSnapshot().online;
    const availablePaths = new Set(inventory.map(item => item.path));
    this.imageRegistrationSelection = new Set([...this.imageRegistrationSelection].filter(path => availablePaths.has(path)));
    const section = parent.createDiv({ cls: "aos-image-catalog" });
    section.createDiv({ cls: "aos-image-catalog-policy", text: "图片留在原处 · 统一登记身份与引用 · 按需备份到云端" });
    const metrics = section.createDiv({ cls: "aos-image-cloud-metrics" });
    this.context.metric(metrics, "本地图片文件", `${inventory.length}`, this.context.formatBytes(inventory.reduce((sum, item) => sum + item.bytes, 0)));
    this.context.metric(metrics, "WebP 文件", `${inventory.filter(item => item.format === "webp").length}`, "包含已存在的展示图和独立图片");
    this.context.metric(metrics, "账本资产", snapshot.registry.available ? `${snapshot.registry.total}` : "未连接", "按内容身份计数，与文件数不是同一口径");
    this.context.metric(metrics, "COS 已验签资产", snapshot.cloud.available ? `${snapshot.cloud.remoteVerifiedAssets ?? "未知"}` : "未连接", "云端读取接线待完成");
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
    const register = this.context.actionButton(actions, "原位登记所选", async () => {
      if (this.imageRegistrationRunning || !this.imageRegistrationSelection.size) return;
      this.imageRegistrationRunning = true;
      this.context.renderMain();
      try {
        const receipt: ImageRegistrationReceipt = await this.context.plugin.imageGovernance.registerImagePathsInPlace([...this.imageRegistrationSelection]);
        this.imageRegistrationReceipt = receipt;
        for (const item of receipt.items) {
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
        this.context.renderMain();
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
        copy.createDiv({ cls: "aos-panel-note", text: `${item.format.toUpperCase()} · ${this.context.formatBytes(item.bytes)} · ${item.noteCount} 篇笔记引用` });
      }
      updateSelection();
    };
    const clear = this.context.actionButton(actions, "清空选择", () => { this.imageRegistrationSelection.clear(); drawList(); });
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

  unmount(): void {
    this.imageRegistrationSelection.clear();
    this.selectedGovernancePaths.clear();
  }
}
