import { App, Plugin, TFile } from "obsidian";
import { LogBus } from "./LogBus";
import type {
  ImageGovernanceSettings,
  PersistedImageGovernanceBatch,
} from "../settings";
import {
  classifyImageGovernanceCandidate,
  ImageSourceChangedError,
  ReferenceRewriteError,
  sortImageGovernanceCandidates,
  SUPPORTED_IMAGE_EXTENSIONS,
  type GovernSingleImageOptions,
  type ImageAssetRegistryClient,
  type ImageAssetRegistrySnapshot,
  type ImageCloudStoreSnapshot,
  type ImageFileIdentity,
  type ImageGovernanceBatchItemResult,
  type ImageGovernanceBatchManifest,
  type ImageGovernanceBatchReceipt,
  type ImageGovernanceCandidate,
  type ImageGovernanceSnapshot,
  type ImageOptimizationOutcome,
  type ImageRegistrationReceipt,
  type QueuedImage,
  type ReferenceUpdate,
} from "./ImageGovernanceTypes";
import {
  encodeImageToWebp,
  resolveVaultNoteReferences,
  rewriteVaultImageReferences,
  sameBytes,
  sameIdentity,
} from "./ImageReferenceRewriter";
import {
  buildInitialImageGovernanceSnapshot,
  refreshRegistryAndCloudSnapshots,
} from "./ImageCloudSyncHelper";

export * from "./ImageGovernanceTypes";

export const MAX_NEW_CONVERSIONS_PER_PASS = 10;
export const MAX_RECONCILIATIONS_PER_PASS = 20;
const AUTO_BATCH_PAUSE_MS = 1000;
const STARTUP_SCAN_IDLE_TIMEOUT_MS = 2500;
const READ_ONLY_SCAN_YIELD_INTERVAL = 128;

/**
 * Persistent, conservative image hygiene for the Vault.
 *
 * The service deliberately creates the compressed file first, rewrites all
 * known references, and retains the source image until a future Asset Registry
 * can attest its cloud backup. A failed conversion restores every note it
 * already touched and removes only the newly generated WebP.
 */
export class ImageGovernanceService {
  private timer: number | null = null;
  private startupScanHandle: number | null = null;
  private startupScanUsesIdleCallback = false;
  private queue = new Map<string, QueuedImage>();
  private running = false;
  private drainRequested = false;
  private reconciliationBudget = 0;
  private reconciliationSeen = new Set<string>();
  private reconciliationResumeAfter: string | null = null;
  private reconciliationRetryPaths = new Set<string>();
  private reconciliationRetryAttempts = new Map<string, number>();
  private listeners = new Set<(snapshot: ImageGovernanceSnapshot) => void>();
  private snapshot: ImageGovernanceSnapshot = buildInitialImageGovernanceSnapshot();

  constructor(
    private app: App,
    private owner: Plugin,
    private logBus: LogBus,
    private getSettings: () => ImageGovernanceSettings,
    private assetRegistry?: ImageAssetRegistryClient,
    private readBatchHistory: () => PersistedImageGovernanceBatch[] = () => [],
    private writeBatchHistory: (history: PersistedImageGovernanceBatch[]) => Promise<void> = async () => {},
  ) {}

  getBatchHistory(): PersistedImageGovernanceBatch[] {
    return this.readBatchHistory().map(batch => ({
      ...batch,
      paths: [...batch.paths],
      results: batch.results.map(item => ({ ...item })),
    }));
  }

  start(): void {
    this.syncSettings();
    this.owner.registerEvent(this.app.vault.on("create", file => this.handleVaultFile(file)));
    this.owner.registerEvent(this.app.vault.on("modify", file => this.handleVaultFile(file)));
    // Keep the startup metadata-only scan away from Obsidian's critical render path.
    this.scheduleStartupScan();
  }

  stop(): void {
    this.cancelStartupScan();
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    this.queue.clear();
    this.drainRequested = false;
    this.emit();
  }

  subscribe(listener: (snapshot: ImageGovernanceSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): ImageGovernanceSnapshot {
    this.syncSettings();
    return {
      ...this.snapshot,
      pending: this.queue.size,
      registry: { ...this.snapshot.registry },
      cloud: {
        ...this.snapshot.cloud,
        lastError: this.snapshot.cloud.lastError ? { ...this.snapshot.cloud.lastError } : null,
        restore: {
          ...this.snapshot.cloud.restore,
          lastError: this.snapshot.cloud.restore.lastError
            ? { ...this.snapshot.cloud.restore.lastError }
            : null,
        },
        restoreSampler: {
          ...this.snapshot.cloud.restoreSampler,
          lastResult: this.snapshot.cloud.restoreSampler.lastResult
            ? {
                ...this.snapshot.cloud.restoreSampler.lastResult,
                error: this.snapshot.cloud.restoreSampler.lastResult.error
                  ? { ...this.snapshot.cloud.restoreSampler.lastResult.error }
                  : null,
              }
            : null,
          lastError: this.snapshot.cloud.restoreSampler.lastError
            ? { ...this.snapshot.cloud.restoreSampler.lastError }
            : null,
        },
      },
      retention: {
        ...this.snapshot.retention,
        byState: { ...this.snapshot.retention.byState },
        items: this.snapshot.retention.items.map(item => ({
          ...item,
          reasons: [...item.reasons],
          restoreOriginal: item.restoreOriginal ? { ...item.restoreOriginal } : undefined,
          restoreDisplay: item.restoreDisplay ? { ...item.restoreDisplay } : undefined,
        })),
      },
    };
  }

  async refreshRegistrySummary(): Promise<ImageAssetRegistrySnapshot> {
    if (!this.assetRegistry) return { ...this.snapshot.registry };
    const refreshed = await refreshRegistryAndCloudSnapshots(this.assetRegistry, this.snapshot);
    this.snapshot.registry = refreshed.registry;
    this.snapshot.cloud = refreshed.cloud;
    this.snapshot.retention = refreshed.retention;
    this.emit();
    return { ...this.snapshot.registry };
  }

  async runPendingUploads(limit = 20): Promise<ImageCloudStoreSnapshot> {
    if (!this.assetRegistry?.runAssetUpload) throw new Error("当前 Daemon 尚未提供图片上传动作");
    const cloud = this.snapshot.cloud;
    if (!cloud.available) throw new Error("图片云仓状态不可用，请先刷新");
    if (!cloud.enabled) throw new Error("图片云仓尚未启用");
    if (!cloud.configured) throw new Error("图片云仓凭据尚未配置");
    if (cloud.running) throw new Error("图片云仓已有上传任务在运行");
    if (cloud.restore.running) throw new Error("图片恢复抽检正在运行");
    if (cloud.queued + cloud.retryableFailed <= 0) throw new Error("当前没有待上传图片");
    try {
      const receipt = await this.assetRegistry.runAssetUpload(limit);
      this.logBus.append(
        "success",
        "image.cloud-store",
        `图片云仓任务已提交：${receipt.jobId}（${receipt.provider}，上限 ${receipt.limit}）`,
      );
    } catch (error) {
      this.recordCloudFailure("asset.upload.run", error);
      this.emit();
      throw error;
    }
    await this.refreshRegistrySummary();
    return { ...this.snapshot.cloud };
  }

  async registerFileImagesInPlace(file: TFile): Promise<{ total: number; registered: number; failed: number }> {
    if (this.running) throw new Error("图片治理任务正在运行，请稍后再试");
    if (!this.assetRegistry?.registerImageInPlace) throw new Error("当前 Daemon 尚未提供图片原位登记接口");
    const paths = this.isSupportedImage(file)
      ? [file.path]
      : file.extension.toLowerCase() === "md"
        ? Object.keys(this.app.metadataCache.resolvedLinks?.[file.path] ?? {})
          .filter(path => {
            const target = this.app.vault.getAbstractFileByPath(path);
            return target instanceof TFile && this.isSupportedImage(target);
          })
        : [];
    if (!paths.length) throw new Error("当前文件没有已解析的本地 PNG/JPEG/WebP 图片");
    if (paths.length > MAX_RECONCILIATIONS_PER_PASS) {
      throw new Error(`当前笔记引用 ${paths.length} 张图片，超过单次 20 张；请逐张打开图片登记`);
    }
    const { total, registered, failed } = await this.registerImagePathsInPlace(paths);
    return { total, registered, failed };
  }

  getLocalImageInventory(): Array<{ path: string; bytes: number; format: string; noteCount: number }> {
    const images = this.app.vault.getFiles().filter(file => this.isSupportedImage(file));
    const counts = new Map<string, number>();
    const paths = new Set(images.map(file => file.path));
    for (const links of Object.values(this.app.metadataCache.resolvedLinks ?? {})) {
      for (const path of Object.keys(links)) {
        if (paths.has(path)) counts.set(path, (counts.get(path) ?? 0) + 1);
      }
    }
    return images.map(file => ({
      path: file.path, bytes: file.stat.size, format: file.extension.toLowerCase(), noteCount: counts.get(file.path) ?? 0,
    })).sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
  }

  async registerImagePathsInPlace(selectedPaths: string[]): Promise<ImageRegistrationReceipt> {
    if (this.running) throw new Error("图片治理任务正在运行，请稍后再试");
    if (!this.assetRegistry?.registerImageInPlace) throw new Error("当前 Daemon 尚未提供图片原位登记接口");
    const paths = [...new Set(selectedPaths)];
    if (!paths.length || paths.length > MAX_RECONCILIATIONS_PER_PASS) throw new Error("原位登记单次需选择 1–20 张图片");
    for (const path of paths) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || !this.isSupportedImage(file)) throw new Error(`图片不可用或不在登记范围：${path}`);
    }
    this.running = true;
    this.snapshot.running = true;
    this.emit();
    let registered = 0;
    const items: ImageRegistrationReceipt["items"] = [];
    try {
      for (const path of paths) {
        try {
          const asset = await this.assetRegistry.registerImageInPlace(path, this.resolvedNoteReferences(path));
          if (!asset.asset_id) throw new Error("登记未返回资产 ID");
          registered += 1;
          items.push({ path, assetId: asset.asset_id });
          this.logBus.append("success", "image.asset-registry", `图片原位登记：${path} → ${asset.asset_id}`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          items.push({ path, error: message });
          this.logBus.append("error", "image.asset-registry", `图片原位登记失败：${path} · ${message}`);
        }
      }
    } finally {
      this.running = false;
      this.snapshot.running = false;
      this.emit();
    }
    await this.refreshRegistrySummary();
    return { total: paths.length, registered, failed: paths.length - registered, items };
  }

  async reconcileExistingDerivativesNow(limit = MAX_RECONCILIATIONS_PER_PASS): Promise<ImageGovernanceSnapshot> {
    if (this.running) throw new Error("图片治理任务正在运行，请稍后再试");
    if (!this.assetRegistry) throw new Error("Asset Registry 尚未连接");
    const boundedLimit = Math.max(1, Math.min(MAX_RECONCILIATIONS_PER_PASS, Math.floor(Number(limit) || 1)));
    this.running = true;
    this.snapshot.running = true;
    this.beginReconciliationPass(boundedLimit);
    this.emit();
    try {
      const originals = this.orderFilesForReconciliation(
        this.app.vault.getFiles()
          .filter(file => this.isSupportedImage(file) && file.extension.toLowerCase() !== "webp"),
      );
      for (const original of originals) {
        if (this.reconciliationBudget <= 0) break;
        const displayPath = original.path.replace(/\.[^./]+$/, ".webp");
        const display = this.app.vault.getAbstractFileByPath(displayPath);
        if (!(display instanceof TFile) || display.extension.toLowerCase() !== "webp") continue;
        await this.reconcileExistingDerivative(original, display);
        await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      }
      this.logBus.append(
        "success",
        "image.asset-registry",
        `已有 WebP 补登记批次完成：本轮尝试 ${this.reconciliationSeen.size} 对，上限 ${boundedLimit}`,
      );
    } finally {
      this.running = false;
      this.snapshot.running = false;
      this.snapshot.lastRunAt = Date.now();
      this.endReconciliationPass();
      this.emit();
    }
    await this.refreshRegistrySummary();
    return this.getSnapshot();
  }

  async runRestoreDrill(
    role: "display" | "original" = "display",
    assetId?: string,
  ): Promise<ImageCloudStoreSnapshot> {
    if (!this.assetRegistry?.runAssetRestoreDrill) throw new Error("当前 Daemon 尚未提供图片恢复抽检");
    const cloud = this.snapshot.cloud;
    if (!cloud.available) throw new Error("图片云仓状态不可用，请先刷新");
    if (!cloud.enabled) throw new Error("图片云仓尚未启用");
    if (!cloud.configured) throw new Error("图片云仓尚未达到可用状态");
    if (cloud.running) throw new Error("图片云仓上传任务正在运行");
    if (cloud.restore.running) throw new Error("图片恢复抽检正在运行");
    if ((cloud.remoteVerifiedAssets ?? 0) <= 0) throw new Error("当前没有 COS 专属已验签资产可供恢复抽检");
    try {
      const receipt = await this.assetRegistry.runAssetRestoreDrill(role, assetId);
      this.logBus.append(
        "success",
        "image.cloud-store",
        `图片恢复抽检已提交：${receipt.jobId}（${receipt.role}${assetId ? ` · ${assetId}` : ""}）`,
      );
    } catch (error) {
      this.recordCloudFailure("asset.restore.drill", error);
      this.emit();
      throw error;
    }
    await this.refreshRegistrySummary();
    return { ...this.snapshot.cloud };
  }

  async runRestoreSampler(): Promise<ImageCloudStoreSnapshot> {
    if (!this.assetRegistry?.runAssetRestoreSampler) {
      throw new Error("当前 Daemon 尚未提供定期恢复抽样");
    }
    const sampler = this.snapshot.cloud.restoreSampler;
    const cloud = this.snapshot.cloud;
    if (!cloud.available) throw new Error("图片云仓状态不可用，请先刷新");
    if (!cloud.enabled) throw new Error("图片云仓尚未启用");
    if (!cloud.configured) throw new Error("图片云仓尚未达到可用状态");
    if (cloud.running || cloud.restore.running || sampler.running) {
      throw new Error("已有图片云端任务正在运行");
    }
    try {
      const receipt = await this.assetRegistry.runAssetRestoreSampler(1);
      this.logBus.append(
        "success",
        "image.cloud-store",
        receipt.queued
          ? `定期恢复抽样已提交：${receipt.jobId}`
          : `定期恢复抽样检查完成：${receipt.status}`,
      );
    } catch (error) {
      this.recordCloudFailure("asset.restore.sampler", error);
      this.emit();
      throw error;
    }
    await this.refreshRegistrySummary();
    return { ...this.snapshot.cloud };
  }

  async pauseRestoreSampler(paused: boolean): Promise<ImageCloudStoreSnapshot> {
    if (!this.assetRegistry?.pauseAssetRestoreSampler) {
      throw new Error("当前 Daemon 尚未提供恢复抽样暂停控制");
    }
    await this.assetRegistry.pauseAssetRestoreSampler(paused);
    await this.refreshRegistrySummary();
    return { ...this.snapshot.cloud };
  }

  async getRetentionManifest(assetIds?: string[]): Promise<Record<string, unknown>> {
    if (!this.assetRegistry?.getAssetRetentionManifest) {
      throw new Error("当前 Daemon 尚未提供保留候选 Manifest");
    }
    return this.assetRegistry.getAssetRetentionManifest(assetIds);
  }

  async scanNow(compress = true): Promise<ImageGovernanceSnapshot> {
    this.cancelStartupScan();
    if (this.running) return this.getSnapshot();
    const startedAt = performance.now();
    this.running = true;
    this.snapshot.running = true;
    this.snapshot.scanned = 0;
    this.snapshot.candidates = 0;
    this.snapshot.converted = 0;
    this.snapshot.skipped = 0;
    this.snapshot.failures = 0;
    this.snapshot.bytesBefore = 0;
    this.snapshot.bytesAfter = 0;
    this.snapshot.lastError = null;
    this.beginReconciliationPass(compress ? MAX_RECONCILIATIONS_PER_PASS : 0);
    this.emit();

    try {
      this.syncSettings();
      const settings = this.getSettings();
      let newConversionAttempts = 0;
      let deferredNewConversions = 0;
      let files = this.app.vault.getFiles().filter(file => this.isSupportedImage(file));
      files = compress
        ? this.orderFilesForReconciliation(files)
        : files.sort((left, right) => left.path.localeCompare(right.path));
      for (const file of files) {
        this.snapshot.scanned += 1;
        if (!compress || !settings.enabled) {
          if (file.extension.toLowerCase() !== "webp"
            && file.stat.size >= settings.minBytes
            && this.app.vault.getAbstractFileByPath(this.displayPathFor(file.path)) === null) {
            this.snapshot.candidates += 1;
          }
          if (this.snapshot.scanned % READ_ONLY_SCAN_YIELD_INTERVAL === 0) {
            await new Promise<void>(resolve => window.setTimeout(resolve, 0));
          }
          continue;
        }
        const extension = file.extension.toLowerCase();
        const targetPath = extension === "webp" ? file.path : this.displayPathFor(file.path);
        const targetExists = extension === "webp"
          || this.app.vault.getAbstractFileByPath(targetPath) !== null;
        if (extension !== "webp" && file.stat.size >= settings.minBytes && !targetExists) {
          if (newConversionAttempts >= MAX_NEW_CONVERSIONS_PER_PASS) {
            this.snapshot.candidates += 1;
            deferredNewConversions += 1;
            continue;
          }
          newConversionAttempts += 1;
        }
        try {
          await this.optimizeFile(file);
        } catch (error) {
          this.recordFailure(error);
        }
        await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      }
      if (deferredNewConversions > 0) {
        this.logBus.append(
          "info",
          "image.governance",
          `本批已达到 ${MAX_NEW_CONVERSIONS_PER_PASS} 张新图编码上限，另有 ${deferredNewConversions} 张保留到下批；原图未改动`,
        );
      }
      this.snapshot.lastRunAt = Date.now();
    } finally {
      this.running = false;
      this.snapshot.running = false;
      this.endReconciliationPass();
      this.emit();
      this.scheduleDrain();
    }
    if (!compress) {
      this.logBus.append(
        "info",
        "image.governance.scan",
        `metadata scan ${this.snapshot.scanned} images · ${this.snapshot.candidates} candidates`,
        Math.round(performance.now() - startedAt),
      );
    }
    await this.refreshRegistrySummary();
    return this.getSnapshot();
  }

  private scheduleStartupScan(): void {
    if (this.startupScanHandle !== null) return;
    const run = (): void => {
      this.startupScanHandle = null;
      this.startupScanUsesIdleCallback = false;
      void this.scanNow(false);
    };
    if (typeof window.requestIdleCallback === "function") {
      this.startupScanUsesIdleCallback = true;
      this.startupScanHandle = window.requestIdleCallback(run, { timeout: STARTUP_SCAN_IDLE_TIMEOUT_MS });
      return;
    }
    this.startupScanHandle = window.setTimeout(run, 500);
  }

  private cancelStartupScan(): void {
    if (this.startupScanHandle === null) return;
    if (this.startupScanUsesIdleCallback && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(this.startupScanHandle);
    } else {
      window.clearTimeout(this.startupScanHandle);
    }
    this.startupScanHandle = null;
    this.startupScanUsesIdleCallback = false;
  }

  async governSingleImageNow(
    filePath: string,
    options: GovernSingleImageOptions = {},
  ): Promise<ImageGovernanceSnapshot> {
    if (this.running) throw new Error("图片治理任务正在运行，请稍后再试");
    const file = this.resolveGovernableImage(filePath, "单图治理");

    this.syncSettings();
    if (!this.getSettings().enabled) throw new Error("图片治理器当前未启用");
    this.running = true;
    this.snapshot.running = true;
    this.snapshot.scanned = 1;
    this.snapshot.candidates = 0;
    this.snapshot.converted = 0;
    this.snapshot.skipped = 0;
    this.snapshot.failures = 0;
    this.snapshot.bytesBefore = 0;
    this.snapshot.bytesAfter = 0;
    this.snapshot.lastError = null;
    this.beginReconciliationPass(0);
    this.emit();

    try {
      const expectedIdentity = this.fileIdentity(file);
      await this.optimizeFile(file, expectedIdentity, {
        ignoreMinBytes: options.ignoreMinBytes === true,
      });
      this.snapshot.lastRunAt = Date.now();
    } catch (error) {
      this.recordFailure(error);
      throw error;
    } finally {
      this.running = false;
      this.snapshot.running = false;
      this.endReconciliationPass();
      this.emit();
      this.scheduleDrain();
    }
    await this.refreshRegistrySummary();
    return this.getSnapshot();
  }

  listGovernanceCandidates(limit = 50): ImageGovernanceCandidate[] {
    this.syncSettings();
    const settings = this.getSettings();
    const boundedLimit = Math.max(1, Math.min(100, Math.floor(limit) || 50));
    const candidates = this.app.vault.getFiles()
      .filter(file => this.isSupportedImage(file))
      .filter(file => file.extension.toLowerCase() !== "webp")
      .filter(file => file.stat.size >= settings.minBytes)
      .filter(file => this.app.vault.getAbstractFileByPath(this.displayPathFor(file.path)) === null)
      .map(file => {
        const referenceCount = this.resolvedNoteReferences(file.path).length;
        return {
          path: file.path,
          name: file.name,
          bytes: file.stat.size,
          modifiedAt: file.stat.mtime,
          displayPath: this.displayPathFor(file.path),
          referenceCount,
          ...classifyImageGovernanceCandidate(file.path, referenceCount),
        };
      });
    return sortImageGovernanceCandidates(candidates, "largest").slice(0, boundedLimit);
  }

  async governSelectedImagesNow(filePaths: string[]): Promise<ImageGovernanceBatchReceipt> {
    if (this.running) throw new Error("图片治理任务正在运行，请稍后再试");
    if (!Array.isArray(filePaths) || filePaths.length === 0) throw new Error("请先选择至少一张候选图片");
    const uniqueInputs = [...new Set(filePaths.map(value => String(value ?? "").trim()))];
    if (uniqueInputs.length > MAX_NEW_CONVERSIONS_PER_PASS) {
      throw new Error(`单批最多治理 ${MAX_NEW_CONVERSIONS_PER_PASS} 张图片；本次收到 ${uniqueInputs.length} 张，未执行任何写入`);
    }

    this.syncSettings();
    if (!this.getSettings().enabled) throw new Error("图片治理器当前未启用");

    const createdAt = Date.now();
    const resolved: Array<{ file: TFile; identity: ImageFileIdentity }> = [];
    const results: ImageGovernanceBatchItemResult[] = [];
    for (const input of uniqueInputs) {
      try {
        const file = this.resolveGovernableImage(input, "批次治理");
        resolved.push({ file, identity: this.fileIdentity(file) });
      } catch (error) {
        results.push({
          path: input,
          status: "failed",
          beforeBytes: 0,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const manifestPaths = resolved.map(item => item.file.path);
    const manifest: ImageGovernanceBatchManifest = {
      manifestId: this.createBatchManifestId(createdAt, manifestPaths),
      createdAt,
      paths: manifestPaths,
      totalBytes: resolved.reduce((sum, item) => sum + item.identity.size, 0),
    };

    this.running = true;
    this.snapshot.running = true;
    this.snapshot.scanned = uniqueInputs.length;
    this.snapshot.candidates = 0;
    this.snapshot.converted = 0;
    this.snapshot.skipped = 0;
    this.snapshot.failures = results.length;
    this.snapshot.bytesBefore = 0;
    this.snapshot.bytesAfter = 0;
    this.snapshot.lastError = results.length ? results[results.length - 1].error ?? null : null;
    this.beginReconciliationPass(0);
    this.emit();

    try {
      for (const item of resolved) {
        const convertedBefore = this.snapshot.converted;
        const skippedBefore = this.snapshot.skipped;
        try {
          const outcome = await this.optimizeFile(item.file, item.identity);
          const converted = this.snapshot.converted > convertedBefore;
          const target = this.app.vault.getAbstractFileByPath(this.displayPathFor(item.file.path));
          results.push({
            path: item.file.path,
            status: converted ? "converted" : "skipped",
            beforeBytes: item.identity.size,
            afterBytes: converted && target instanceof TFile ? target.stat.size : undefined,
            rewrittenNoteCount: converted ? outcome?.rewrittenNoteCount ?? 0 : undefined,
            rewrittenTokenCount: converted ? outcome?.rewrittenTokenCount ?? 0 : undefined,
            error: converted
              ? undefined
              : this.snapshot.skipped > skippedBefore
                ? "未达到压缩收益门，或同名 WebP 已存在"
                : "图片未发生转换",
          });
        } catch (error) {
          this.recordFailure(error);
          results.push({
            path: item.file.path,
            status: "failed",
            beforeBytes: item.identity.size,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        this.emit();
        await new Promise<void>(resolve => window.setTimeout(resolve, 0));
      }
      this.snapshot.lastRunAt = Date.now();
      this.logBus.append(
        results.some(item => item.status === "failed") ? "warn" : "success",
        "image.governance.batch",
        `显式图片批次 ${manifest.manifestId} 已完成：${results.filter(item => item.status === "converted").length} 转换、${results.filter(item => item.status === "skipped").length} 跳过、${results.filter(item => item.status === "failed").length} 失败；原图全部保留`,
      );
    } finally {
      this.running = false;
      this.snapshot.running = false;
      this.endReconciliationPass();
      this.emit();
      this.scheduleDrain();
    }
    await this.refreshRegistrySummary();
    const receipt = { manifest, results, snapshot: this.getSnapshot() };
    await this.persistBatchReceipt(receipt);
    return receipt;
  }

  private async persistBatchReceipt(receipt: ImageGovernanceBatchReceipt): Promise<void> {
    const finishedAt = Date.now();
    const convertedResults = receipt.results.filter(item => item.status === "converted");
    const entry: PersistedImageGovernanceBatch = {
      manifestId: receipt.manifest.manifestId,
      createdAt: receipt.manifest.createdAt,
      finishedAt,
      paths: [...receipt.manifest.paths],
      totalBytes: receipt.manifest.totalBytes,
      converted: convertedResults.length,
      skipped: receipt.results.filter(item => item.status === "skipped").length,
      failed: receipt.results.filter(item => item.status === "failed").length,
      bytesBefore: convertedResults.reduce((sum, item) => sum + item.beforeBytes, 0),
      bytesAfter: convertedResults.reduce((sum, item) => sum + (item.afterBytes ?? item.beforeBytes), 0),
      results: receipt.results.map(item => ({ ...item })),
    };
    try {
      await this.writeBatchHistory([entry, ...this.getBatchHistory()].slice(0, 20));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logBus.append(
        "error",
        "image.governance.history",
        `图片批次已安全完成，但持久回执写入失败：${message}`,
      );
    }
  }

  private syncSettings(): void {
    const settings = this.getSettings();
    this.snapshot.enabled = settings.enabled;
    this.snapshot.autoCompress = settings.enabled && settings.autoCompress;
  }

  private resolveGovernableImage(filePath: string, actionLabel: string): TFile {
    const path = String(filePath || "").replace(/\\/g, "/").trim();
    if (!path || path.startsWith("/") || path.includes(":")
      || path.split("/").some(segment => segment === "" || segment === "." || segment === "..")) {
      throw new Error(`${actionLabel}只接受 Vault 内的规范相对路径`);
    }
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) throw new Error(`没有找到要治理的 Vault 图片：${path}`);
    if (!this.isSupportedImage(file)) throw new Error(`该图片类型或目录不允许进入图片治理：${path}`);
    if (file.extension.toLowerCase() === "webp") throw new Error(`当前图片已经是 WebP，无需再次编码：${path}`);
    return file;
  }

  private createBatchManifestId(createdAt: number, paths: string[]): string {
    let hash = 2166136261;
    for (const character of paths.join("\n")) {
      hash ^= character.charCodeAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return `igb_${createdAt.toString(36)}_${(hash >>> 0).toString(16).padStart(8, "0")}`;
  }

  private isSupportedImage(file: TFile): boolean {
    return SUPPORTED_IMAGE_EXTENSIONS.has(file.extension.toLowerCase())
      && !this.hasHiddenDirectorySegment(file.path);
  }

  private hasHiddenDirectorySegment(filePath: string): boolean {
    const segments = filePath.replace(/\\/g, "/").split("/").filter(Boolean);
    return segments.slice(0, -1).some(segment => segment.startsWith("."));
  }

  private displayPathFor(filePath: string): string {
    return filePath.replace(/\.[^./]+$/, ".webp");
  }

  private handleVaultFile(file: unknown): void {
    if (!(file instanceof TFile) || !this.isSupportedImage(file)) return;
    if (file.extension.toLowerCase() === "webp") return;
    this.syncSettings();
    if (!this.snapshot.autoCompress) return;
    this.queue.set(file.path, {
      identity: this.fileIdentity(file),
      readyAt: Date.now() + Math.max(0, this.getSettings().debounceMs),
    });
    this.emit();
    this.scheduleDrain();
  }

  private async drainQueue(): Promise<void> {
    if (this.running) {
      this.drainRequested = true;
      return;
    }
    this.syncSettings();
    if (!this.snapshot.autoCompress) {
      this.queue.clear();
      this.drainRequested = false;
      this.emit();
      return;
    }

    const now = Date.now();
    const ready = [...this.queue.entries()]
      .filter(([, item]) => item.readyAt <= now)
      .sort((left, right) => left[1].readyAt - right[1].readyAt || left[0].localeCompare(right[0]));
    if (!ready.length) {
      this.scheduleDrain();
      return;
    }
    const batch = ready.slice(0, MAX_NEW_CONVERSIONS_PER_PASS);
    for (const [path] of batch) this.queue.delete(path);

    this.beginReconciliationPass(Math.min(MAX_RECONCILIATIONS_PER_PASS, batch.length));
    this.running = true;
    this.snapshot.running = true;
    this.emit();
    try {
      for (const [path, queued] of batch) {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) continue;
        if (!sameIdentity(this.fileIdentity(file), queued.identity)) {
          this.deferUntilStable(file);
          continue;
        }
        try {
          await this.optimizeFile(file, queued.identity);
        } catch (error) {
          if (error instanceof ImageSourceChangedError) {
            const current = this.app.vault.getAbstractFileByPath(path);
            if (current instanceof TFile && this.isSupportedImage(current)) this.deferUntilStable(current);
          } else {
            this.recordFailure(error);
          }
        }
        this.emit();
      }
    } finally {
      this.running = false;
      this.snapshot.running = false;
      this.endReconciliationPass();
      this.snapshot.lastRunAt = Date.now();
      this.emit();
      this.drainRequested = false;
      this.scheduleDrain(this.queue.size > 0 ? AUTO_BATCH_PAUSE_MS : 0);
    }
    await this.refreshRegistrySummary();
  }

  private async optimizeFile(
    file: TFile,
    expectedIdentity?: ImageFileIdentity,
    options: GovernSingleImageOptions = {},
  ): Promise<ImageOptimizationOutcome> {
    if (!this.isSupportedImage(file)) {
      return { status: "skipped", rewrittenNoteCount: 0, rewrittenTokenCount: 0 };
    }
    const settings = this.getSettings();
    if (!options.ignoreMinBytes && file.stat.size < settings.minBytes) {
      this.snapshot.skipped += 1;
      return { status: "skipped", rewrittenNoteCount: 0, rewrittenTokenCount: 0 };
    }
    if (file.extension.toLowerCase() === "webp") {
      this.snapshot.skipped += 1;
      return { status: "skipped", rewrittenNoteCount: 0, rewrittenTokenCount: 0 };
    }

    const newPath = this.displayPathFor(file.path);
    const existingTarget = this.app.vault.getAbstractFileByPath(newPath);
    if (existingTarget) {
      this.snapshot.skipped += 1;
      if (existingTarget instanceof TFile && existingTarget.extension.toLowerCase() === "webp") {
        this.logBus.append(
          "info",
          "image.governance",
          `检测到同名 WebP，未自动认定衍生关系：${file.path} → ${newPath}；请使用“补登记已有 WebP”显式处理`,
        );
      } else {
        this.logBus.append("warn", "image.governance", `跳过图片转换：目标路径已被占用 ${newPath}`);
      }
      return { status: "skipped", rewrittenNoteCount: 0, rewrittenTokenCount: 0 };
    }

    this.snapshot.candidates += 1;
    const beforeEncode = this.fileIdentity(file);
    if (expectedIdentity && !sameIdentity(beforeEncode, expectedIdentity)) {
      throw new ImageSourceChangedError(file.path);
    }
    const source = await this.app.vault.readBinary(file);
    if (source.byteLength !== beforeEncode.size) {
      throw new ImageSourceChangedError(file.path);
    }
    const encoded = await this.encodeWebp(source, settings);
    this.assertSourceIdentity(file.path, beforeEncode);
    if (!encoded || encoded.data.byteLength >= source.byteLength * settings.minSavingsRatio) {
      this.snapshot.skipped += 1;
      return { status: "skipped", rewrittenNoteCount: 0, rewrittenTokenCount: 0 };
    }

    let created: TFile | null = null;
    const updates: ReferenceUpdate[] = [];
    const expectedReferences = this.resolvedNoteReferences(file.path);
    try {
      created = await this.app.vault.createBinary(newPath, encoded.data);
      const persisted = await this.app.vault.readBinary(created);
      if (!sameBytes(encoded.data, persisted)) {
        throw new Error(`WebP 写入后字节校验失败：${newPath}`);
      }
      this.assertSourceIdentity(file.path, beforeEncode);
      const changed = await this.rewriteReferences(file, newPath);
      updates.push(...changed);
      const rewrittenTokenCount = changed.reduce(
        (sum, update) => sum + (Number.isFinite(update.rewrittenTokens) ? update.rewrittenTokens : 0),
        0,
      );
      if (expectedReferences.length > 0 && (changed.length === 0 || rewrittenTokenCount === 0)) {
        throw new Error(
          `引用完整性门失败：采集前有 ${expectedReferences.length} 篇已解析引用，但没有实际改写任何笔记 token：${file.path}`,
        );
      }
      this.assertSourceIdentity(file.path, beforeEncode);
      try {
        await this.registerAssetDerivative(
          file.path,
          newPath,
          [...new Set(changed.map(update => update.file.path))],
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.snapshot.lastError = `Asset Registry 登记失败：${message}`;
        this.snapshot.registry = {
          ...this.snapshot.registry,
          available: false,
          checkedAt: Date.now(),
          lastError: message,
        };
        this.logBus.append(
          "error",
          "image.asset-registry",
          `图片已安全保留，但 Asset Registry 登记失败：${file.path} → ${newPath}；${message}`,
        );
      }
      this.snapshot.converted += 1;
      this.snapshot.bytesBefore += source.byteLength;
      this.snapshot.bytesAfter += encoded.data.byteLength;
      this.logBus.append(
        "success",
        "image.governance",
        `图片已压缩并更新引用：${file.path} → ${newPath} (${source.byteLength} → ${encoded.data.byteLength} B，${changed.length} 篇笔记 / ${rewrittenTokenCount} 个 token)；原图保留待 Asset Registry 云端验签`,
      );
      return {
        status: "converted",
        rewrittenNoteCount: changed.length,
        rewrittenTokenCount,
      };
    } catch (error) {
      let rollbackIncomplete = error instanceof ReferenceRewriteError && error.rollbackIncomplete;
      for (const update of [...updates].reverse()) {
        try {
          await this.app.vault.modify(update.file, update.before);
        } catch (rollbackError) {
          rollbackIncomplete = true;
          const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
          this.logBus.append("error", "image.governance", `图片引用回滚失败：${update.file.path}；${rollbackMessage}`);
        }
      }
      if (created && created.path === newPath && created.path !== file.path) {
        if (rollbackIncomplete) {
          this.logBus.append("error", "image.governance", `引用回滚不完整，已保留 WebP 防止形成断链：${newPath}`);
        } else {
          try {
            await this.app.vault.trash(created, false);
          } catch {
            // Surface the original conversion error.
          }
        }
      }
      if (rollbackIncomplete) {
        throw new ReferenceRewriteError(
          `图片引用回滚不完整；为避免断链已保留 WebP：${newPath}`,
          true,
        );
      }
      throw error;
    }
  }

  private fileIdentity(file: TFile): ImageFileIdentity {
    return { size: file.stat.size, mtime: file.stat.mtime };
  }

  private beginReconciliationPass(limit: number): void {
    this.reconciliationBudget = Math.max(0, Math.min(MAX_RECONCILIATIONS_PER_PASS, Math.floor(limit)));
    this.reconciliationSeen.clear();
  }

  private endReconciliationPass(): void {
    this.reconciliationBudget = 0;
    this.reconciliationSeen.clear();
  }

  private orderFilesForReconciliation(files: TFile[]): TFile[] {
    let ordered = [...files].sort((left, right) => left.path.localeCompare(right.path));
    if (this.reconciliationResumeAfter && ordered.length > 1) {
      const resumeIndex = ordered.findIndex(file => file.path === this.reconciliationResumeAfter);
      if (resumeIndex >= 0) ordered = [...ordered.slice(resumeIndex + 1), ...ordered.slice(0, resumeIndex + 1)];
    }
    if (this.reconciliationRetryPaths.size) {
      const retries = ordered.filter(file => this.reconciliationRetryPaths.has(file.path));
      const retrySet = new Set(retries.map(file => file.path));
      ordered = [...retries, ...ordered.filter(file => !retrySet.has(file.path))];
    }
    return ordered;
  }

  private async reconcileExistingDerivative(original: TFile, display: TFile): Promise<void> {
    const key = `${original.path}\u0000${display.path}`;
    if (this.reconciliationBudget <= 0 || this.reconciliationSeen.has(key)) return;
    this.reconciliationSeen.add(key);
    this.reconciliationBudget -= 1;
    this.reconciliationResumeAfter = original.path;
    this.reconciliationRetryPaths.delete(original.path);
    try {
      const enqueued = await this.registerAssetDerivative(
        original.path,
        display.path,
        this.resolvedNoteReferences(original.path, display.path),
      );
      if (!enqueued) {
        this.logBus.append("warn", "image.cloud-store", `已有 WebP 已补登记，但云上传排队仍待重试：${original.path}`);
        return;
      }
      this.logBus.append("success", "image.asset-registry", `已有 WebP 已完成补登记与云上传排队：${original.path} → ${display.path}`);
    } catch (error) {
      this.queueReconciliationRetry(original.path);
      const message = error instanceof Error ? error.message : String(error);
      this.snapshot.registry = {
        ...this.snapshot.registry,
        available: false,
        checkedAt: Date.now(),
        lastError: message,
      };
      this.logBus.append("error", "image.asset-registry", `已有 WebP 补登记失败，下轮可重试：${original.path} → ${display.path}；${message}`);
    }
  }

  private resolvedNoteReferences(...assetPaths: string[]): string[] {
    return resolveVaultNoteReferences(this.app, ...assetPaths);
  }

  private async registerAssetDerivative(
    originalPath: string,
    displayPath: string,
    noteRefs: string[],
  ): Promise<boolean> {
    if (!this.assetRegistry) return false;
    const original = await this.assetRegistry.discoverImageAsset(originalPath, noteRefs);
    if (!original.asset_id) throw new Error("discover 没有返回 asset_id");
    const derivative = await this.assetRegistry.registerImageDerivative(original.asset_id, displayPath);
    if (!derivative.asset_id || !derivative.status) {
      throw new Error("register-derivative 没有返回有效状态");
    }
    this.logBus.append(
      "success",
      "image.asset-registry",
      `图片资产已登记：${originalPath} → ${displayPath}（${derivative.status}，引用 ${original.note_ref_count}）`,
    );
    if (!this.assetRegistry.enqueueImageAssetUpload) {
      this.queueReconciliationRetry(originalPath);
      this.recordCloudFailure("asset.upload.enqueue", new Error("当前 Daemon 尚未提供图片上传排队接口"));
      return false;
    }
    try {
      const upload = await this.assetRegistry.enqueueImageAssetUpload(original.asset_id, originalPath, displayPath);
      this.logBus.append(
        "success",
        "image.cloud-store",
        `图片已进入云上传队列：${originalPath}（${upload.status}${upload.reused ? "，复用既有任务" : ""}）`,
      );
      this.reconciliationRetryPaths.delete(originalPath);
      this.reconciliationRetryAttempts.delete(originalPath);
      return true;
    } catch (error) {
      // Never throw it into the conversion rollback.
      this.queueReconciliationRetry(originalPath);
      this.recordCloudFailure("asset.upload.enqueue", error);
      return false;
    }
  }

  private recordCloudFailure(layer: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.snapshot.cloud = { ...this.snapshot.cloud, lastError: { layer, message } };
    this.logBus.append("error", "image.cloud-store", `图片云仓失败：${message}`);
  }

  private queueReconciliationRetry(originalPath: string): void {
    const attempts = (this.reconciliationRetryAttempts.get(originalPath) ?? 0) + 1;
    this.reconciliationRetryAttempts.set(originalPath, attempts);
    if (attempts <= 2) this.reconciliationRetryPaths.add(originalPath);
    else this.reconciliationRetryPaths.delete(originalPath);
  }

  private assertSourceIdentity(path: string, expected: ImageFileIdentity): void {
    const current = this.app.vault.getAbstractFileByPath(path);
    if (!(current instanceof TFile) || !sameIdentity(this.fileIdentity(current), expected)) {
      throw new ImageSourceChangedError(path);
    }
  }

  private deferUntilStable(file: TFile): void {
    this.queue.set(file.path, {
      identity: this.fileIdentity(file),
      readyAt: Date.now() + Math.max(0, this.getSettings().debounceMs),
    });
    this.drainRequested = true;
    this.logBus.append("info", "image.governance", `图片仍在写入，已延后自动处理：${file.path}`);
  }

  private scheduleDrain(minimumDelayMs = 0): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    if (!this.queue.size) {
      this.drainRequested = false;
      return;
    }
    if (this.running) {
      this.drainRequested = true;
      return;
    }
    const nextReadyAt = Math.min(...[...this.queue.values()].map(item => item.readyAt));
    const delay = Math.max(0, minimumDelayMs, nextReadyAt - Date.now());
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.drainQueue();
    }, delay);
  }

  private recordFailure(error: unknown): void {
    this.snapshot.failures += 1;
    this.snapshot.lastError = error instanceof Error ? error.message : String(error);
    this.logBus.append("error", "image.governance", `图片治理失败：${this.snapshot.lastError}`);
  }

  private encodeWebp(source: ArrayBuffer, settings: ImageGovernanceSettings) {
    return encodeImageToWebp(source, settings);
  }

  private rewriteReferences(oldFile: TFile, newPath: string) {
    return rewriteVaultImageReferences(this.app, this.logBus, oldFile, newPath);
  }

  private emit(): void {
    this.syncSettings();
    const current = this.getSnapshot();
    for (const listener of this.listeners) listener(current);
  }
}
