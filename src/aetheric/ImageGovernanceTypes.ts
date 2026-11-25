import type { TFile } from "obsidian";

export interface ImageGovernanceSnapshot {
  enabled: boolean;
  autoCompress: boolean;
  running: boolean;
  pending: number;
  scanned: number;
  candidates: number;
  converted: number;
  skipped: number;
  failures: number;
  bytesBefore: number;
  bytesAfter: number;
  lastRunAt: number | null;
  lastError: string | null;
  registry: ImageAssetRegistrySnapshot;
  cloud: ImageCloudStoreSnapshot;
  retention: ImageAssetRetentionSnapshot;
}

export interface ImageRegistrationReceipt {
  total: number;
  registered: number;
  failed: number;
  items: Array<{ path: string; assetId?: string; error?: string }>;
}

export type ImageGovernanceCandidateKind =
  | "recommended"
  | "unreferenced"
  | "retired_source"
  | "operational_evidence";

export type ImageGovernanceCandidateSort = "largest" | "newest" | "most-referenced";

export interface ImageGovernanceCandidate {
  path: string;
  name: string;
  bytes: number;
  modifiedAt: number;
  displayPath: string;
  referenceCount: number;
  area: string;
  kind: ImageGovernanceCandidateKind;
  selectableByDefault: boolean;
  reason: string;
}

export function classifyImageGovernanceCandidate(
  path: string,
  referenceCount: number,
): Pick<ImageGovernanceCandidate, "area" | "kind" | "selectableByDefault" | "reason"> {
  const normalized = path.replace(/\\/g, "/");
  const area = normalized.split("/")[0] || "根目录";
  if (normalized.startsWith("02_丹炉间（项目区）/松果天工台（Aetheric OS）/91_笔记内嵌图片/")) {
    return {
      area,
      kind: "operational_evidence",
      selectableByDefault: false,
      reason: "AOS 运维或验收截图，可能包含账户、服务器或会话证据",
    };
  }
  if (normalized.startsWith("00_松果池（收件箱）/小红书/")) {
    return {
      area,
      kind: "retired_source",
      selectableByDefault: false,
      reason: "退役小红书来源，默认不进入历史图片批次",
    };
  }
  if (referenceCount <= 0) {
    return {
      area,
      kind: "unreferenced",
      selectableByDefault: false,
      reason: "当前没有已解析的 Markdown 引用，先核验用途再处理",
    };
  }
  return {
    area,
    kind: "recommended",
    selectableByDefault: true,
    reason: `已有 ${referenceCount} 条明确引用，适合优先生成轻量显示版本`,
  };
}

export function sortImageGovernanceCandidates(
  candidates: ImageGovernanceCandidate[],
  sort: ImageGovernanceCandidateSort,
): ImageGovernanceCandidate[] {
  return [...candidates].sort((left, right) => {
    if (sort === "newest") {
      return right.modifiedAt - left.modifiedAt
        || right.bytes - left.bytes
        || left.path.localeCompare(right.path);
    }
    if (sort === "most-referenced") {
      return right.referenceCount - left.referenceCount
        || right.bytes - left.bytes
        || right.modifiedAt - left.modifiedAt
        || left.path.localeCompare(right.path);
    }
    return right.bytes - left.bytes
      || right.modifiedAt - left.modifiedAt
      || left.path.localeCompare(right.path);
  });
}

export interface ImageGovernanceBatchManifest {
  manifestId: string;
  createdAt: number;
  paths: string[];
  totalBytes: number;
}

export interface ImageGovernanceBatchItemResult {
  path: string;
  status: "converted" | "skipped" | "failed";
  beforeBytes: number;
  afterBytes?: number;
  rewrittenNoteCount?: number;
  rewrittenTokenCount?: number;
  error?: string;
}

export interface ImageGovernanceBatchReceipt {
  manifest: ImageGovernanceBatchManifest;
  results: ImageGovernanceBatchItemResult[];
  snapshot: ImageGovernanceSnapshot;
}

export interface ImageAssetRegistrySnapshot {
  available: boolean;
  discovered: number;
  derivativeReady: number;
  failed: number;
  uploaded: number;
  verified: number;
  total: number;
  checkedAt: number | null;
  lastError: string | null;
}

export interface ImageCloudStoreError {
  layer?: string;
  code?: string;
  message: string;
  retryable?: boolean;
  updatedAt?: string;
}

export interface ImageCloudStoreSnapshot {
  available: boolean;
  provider: string;
  enabled: boolean;
  configured: boolean;
  running: boolean;
  activeJobId: string | null;
  state: string;
  lastSuccessAt: string | null;
  queued: number;
  leased: number;
  failed: number;
  succeeded: number;
  due: number;
  retryableFailed: number;
  terminalFailed: number;
  expiredLeases: number;
  nextAttemptAt: string | null;
  remoteTotal: number;
  remotePending: number;
  remoteUploaded: number;
  remoteVerified: number;
  remoteVerifiedAssets: number | null;
  remoteFailed: number;
  checkedAt: number | null;
  lastError: ImageCloudStoreError | null;
  restore: {
    running: boolean;
    lastSuccessAt: string | null;
    lastRole: string | null;
    lastError: ImageCloudStoreError | null;
  };
  restoreSampler: ImageRestoreSamplerSnapshot;
}

export interface ImageRestoreSamplerSnapshot {
  enabled: boolean;
  paused: boolean;
  running: boolean;
  intervalSeconds: number;
  nextRunAt: string | null;
  lastCheckedAt: string | null;
  lastStartedAt: string | null;
  lastAssetId: string | null;
  lastRole: "display" | "original" | null;
  lastJobId: string | null;
  lastResult: {
    jobId?: string;
    assetId?: string;
    role?: string;
    status?: string;
    stage?: string;
    finishedAt?: string;
    error?: ImageCloudStoreError | null;
  } | null;
  lastError: ImageCloudStoreError | null;
  deleteActionsAvailable: false;
}

export type ImageAssetRetentionState =
  | "retained"
  | "verification_pending"
  | "restore_evidence_missing"
  | "restore_evidence_stale"
  | "grace_period"
  | "eligible_for_review"
  | "blocked";

export interface ImageAssetRetentionItem {
  assetId: string;
  state: ImageAssetRetentionState;
  reasons: string[];
  retentionStartedAt?: string;
  eligibleAt?: string;
  originalPath?: string;
  displayPath?: string;
  activeNoteRefCount: number;
  restoreOriginal?: { status: string; finishedAt?: string; elapsedMs?: number };
  restoreDisplay?: { status: string; finishedAt?: string; elapsedMs?: number };
}

export interface ImageAssetRetentionSnapshot {
  available: boolean;
  checkedAt: number | null;
  total: number;
  byState: Record<string, number>;
  eligibleForReview: number;
  minimumLocalRetentionDays: number;
  restoreSlaMaxAgeDays: number;
  deleteActionsAvailable: false;
  items: ImageAssetRetentionItem[];
  lastError: string | null;
}

export interface ImageAssetRetentionStatusContract {
  checkedAt: number;
  total: number;
  byState: Record<string, number>;
  eligibleForReview: number;
  minimumLocalRetentionDays: number;
  restoreSlaMaxAgeDays: number;
  deleteActionsAvailable: false;
  items: ImageAssetRetentionItem[];
}

export interface ImageAssetUploadStatusContract {
  checkedAt: number;
  provider: string;
  enabled: boolean;
  configured: boolean;
  running: boolean;
  activeJobId?: string;
  state: string;
  lastSuccessAt?: string;
  queued: number;
  leased: number;
  failed: number;
  succeeded: number;
  due: number;
  retryableFailed: number;
  terminalFailed: number;
  expiredLeases: number;
  nextAttemptAt?: string;
  remoteTotal: number;
  remotePending: number;
  remoteUploaded: number;
  remoteVerified: number;
  remoteVerifiedAssets?: number;
  remoteFailed: number;
  lastError?: {
    layer?: string;
    code?: string;
    message: string;
    retryable?: boolean;
    updated_at?: string;
  };
  restore: {
    running: boolean;
    lastSuccessAt?: string;
    lastRole?: string;
    lastError?: {
      layer?: string;
      code?: string;
      message: string;
      retryable?: boolean;
      updated_at?: string;
    };
  };
}

export interface ImageAssetRegistryClient {
  registerImageInPlace?(
    path: string,
    noteRefs: string[],
  ): Promise<{ asset_id: string; status: string; note_ref_count: number }>;
  discoverImageAsset(
    originalPath: string,
    noteRefs: string[],
  ): Promise<{ asset_id: string; status: string; note_ref_count: number }>;
  registerImageDerivative(
    assetId: string,
    displayPath: string,
  ): Promise<{ asset_id: string; status: string; note_ref_count: number }>;
  getAssetRegistrySummary(): Promise<{
    total: number;
    by_status: Record<string, number>;
  }>;
  enqueueImageAssetUpload?(
    assetId: string,
    originalPath: string,
    displayPath: string,
  ): Promise<{ upload_id: string; asset_id: string; provider: string; status: string; reused: boolean }>;
  getAssetUploadStatus?(): Promise<ImageAssetUploadStatusContract>;
  runAssetUpload?(limit?: number): Promise<{ jobId: string; status: string; provider: string; limit: number }>;
  runAssetRestoreDrill?(
    role?: "display" | "original",
    assetId?: string,
  ): Promise<{ jobId: string; status: string; provider: string; role: "display" | "original" }>;
  getAssetRestoreSamplerStatus?(): Promise<{
    enabled: boolean;
    paused: boolean;
    running: boolean;
    intervalSeconds: number;
    nextRunAt?: string;
    lastCheckedAt?: string;
    lastStartedAt?: string;
    lastAssetId?: string;
    lastRole?: "display" | "original";
    lastJobId?: string;
    lastResult?: ImageRestoreSamplerSnapshot["lastResult"];
    lastError?: ImageCloudStoreError | null;
    deleteActionsAvailable: false;
  }>;
  runAssetRestoreSampler?(limit?: number): Promise<{
    jobId: string;
    status: string;
    provider: string;
    limit: number;
    queued: boolean;
    candidate?: { asset_id?: string; role?: string; state?: string };
  }>;
  pauseAssetRestoreSampler?(paused: boolean): Promise<{
    enabled: boolean;
    paused: boolean;
    running: boolean;
    intervalSeconds: number;
    nextRunAt?: string;
    lastCheckedAt?: string;
    lastStartedAt?: string;
    lastAssetId?: string;
    lastRole?: "display" | "original";
    lastJobId?: string;
    lastResult?: ImageRestoreSamplerSnapshot["lastResult"];
    lastError?: ImageCloudStoreError | null;
    deleteActionsAvailable: false;
  }>;
  getAssetRetentionStatus?(limit?: number): Promise<ImageAssetRetentionStatusContract>;
  getAssetRetentionManifest?(assetIds?: string[]): Promise<Record<string, unknown>>;
}

export interface ReferenceUpdate {
  file: TFile;
  before: string;
  rewrittenTokens: number;
}

export interface ImageOptimizationOutcome {
  status: "converted" | "skipped";
  rewrittenNoteCount: number;
  rewrittenTokenCount: number;
}

export interface EncodedImage {
  data: ArrayBuffer;
  mime: "image/webp";
  width: number;
  height: number;
}

export interface ImageFileIdentity {
  size: number;
  mtime: number;
}

export interface QueuedImage {
  identity: ImageFileIdentity;
  readyAt: number;
}

export interface GovernSingleImageOptions {
  /**
   * A deliberate one-file action may ignore the global size threshold.
   * The encoded file must still pass the configured savings ratio, and every
   * other safety gate remains active.
   */
  ignoreMinBytes?: boolean;
}

export class ImageSourceChangedError extends Error {
  constructor(readonly sourcePath: string) {
    super(`图片在压缩期间仍被写入：${sourcePath}`);
    this.name = "ImageSourceChangedError";
  }
}

export class ReferenceRewriteError extends Error {
  constructor(message: string, readonly rollbackIncomplete: boolean) {
    super(message);
    this.name = "ReferenceRewriteError";
  }
}

export const SUPPORTED_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp"]);
