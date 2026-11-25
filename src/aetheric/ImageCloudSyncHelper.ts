import type {
  ImageAssetRegistryClient,
  ImageAssetRegistrySnapshot,
  ImageAssetRetentionSnapshot,
  ImageCloudStoreSnapshot,
  ImageGovernanceSnapshot,
} from "./ImageGovernanceTypes";

export function buildInitialImageGovernanceSnapshot(): ImageGovernanceSnapshot {
  return {
    enabled: false,
    autoCompress: false,
    running: false,
    pending: 0,
    scanned: 0,
    candidates: 0,
    converted: 0,
    skipped: 0,
    failures: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    lastRunAt: null,
    lastError: null,
    registry: {
      available: false,
      discovered: 0,
      derivativeReady: 0,
      failed: 0,
      uploaded: 0,
      verified: 0,
      total: 0,
      checkedAt: null,
      lastError: null,
    },
    cloud: {
      available: false,
      provider: "tencent_cos",
      enabled: false,
      configured: false,
      running: false,
      activeJobId: null,
      state: "unknown",
      lastSuccessAt: null,
      queued: 0,
      leased: 0,
      failed: 0,
      succeeded: 0,
      due: 0,
      retryableFailed: 0,
      terminalFailed: 0,
      expiredLeases: 0,
      nextAttemptAt: null,
      remoteTotal: 0,
      remotePending: 0,
      remoteUploaded: 0,
      remoteVerified: 0,
      remoteVerifiedAssets: null,
      remoteFailed: 0,
      checkedAt: null,
      lastError: null,
      restore: {
        running: false,
        lastSuccessAt: null,
        lastRole: null,
        lastError: null,
      },
      restoreSampler: {
        enabled: false,
        paused: false,
        running: false,
        intervalSeconds: 604800,
        nextRunAt: null,
        lastCheckedAt: null,
        lastStartedAt: null,
        lastAssetId: null,
        lastRole: null,
        lastJobId: null,
        lastResult: null,
        lastError: null,
        deleteActionsAvailable: false,
      },
    },
    retention: {
      available: false,
      checkedAt: null,
      total: 0,
      byState: {},
      eligibleForReview: 0,
      minimumLocalRetentionDays: 30,
      restoreSlaMaxAgeDays: 7,
      deleteActionsAvailable: false,
      items: [],
      lastError: null,
    },
  };
}

export async function refreshRegistryAndCloudSnapshots(
  assetRegistry: ImageAssetRegistryClient,
  current: ImageGovernanceSnapshot,
): Promise<{
  registry: ImageAssetRegistrySnapshot;
  cloud: ImageCloudStoreSnapshot;
  retention: ImageAssetRetentionSnapshot;
}> {
  const results = await Promise.allSettled([
    assetRegistry.getAssetRegistrySummary(),
    assetRegistry.getAssetUploadStatus
      ? assetRegistry.getAssetUploadStatus()
      : Promise.reject(new Error("当前 Daemon 尚未提供图片云仓状态接口")),
    assetRegistry.getAssetRetentionStatus
      ? assetRegistry.getAssetRetentionStatus(50)
      : Promise.reject(new Error("当前 Daemon 尚未提供原图保留与恢复 SLA 状态接口")),
    assetRegistry.getAssetRestoreSamplerStatus
      ? assetRegistry.getAssetRestoreSamplerStatus()
      : Promise.reject(new Error("当前 Daemon 尚未提供定期恢复抽样状态接口")),
  ]);

  const registryResult = results[0];
  let registry: ImageAssetRegistrySnapshot;
  if (registryResult.status === "fulfilled") {
    const summary = registryResult.value;
    const count = (status: string): number => Math.max(0, Number(summary.by_status?.[status] ?? 0));
    registry = {
      available: true,
      discovered: count("discovered"),
      derivativeReady: count("derivative_ready"),
      failed: count("failed"),
      uploaded: count("uploaded"),
      verified: count("verified"),
      total: Math.max(0, Number(summary.total ?? 0)),
      checkedAt: Date.now(),
      lastError: null,
    };
  } else {
    const error = registryResult.reason;
    registry = {
      ...current.registry,
      available: false,
      checkedAt: Date.now(),
      lastError: error instanceof Error ? error.message : String(error),
    };
  }

  const cloudResult = results[1];
  let cloud: ImageCloudStoreSnapshot;
  if (cloudResult.status === "fulfilled") {
    const status = cloudResult.value;
    const restore = status.restore ?? { running: false };
    cloud = {
      available: true,
      provider: status.provider || "tencent_cos",
      enabled: status.enabled,
      configured: status.configured,
      running: status.running,
      activeJobId: status.activeJobId ?? null,
      state: status.state || "unknown",
      lastSuccessAt: status.lastSuccessAt ?? null,
      queued: Math.max(0, status.queued),
      leased: Math.max(0, status.leased),
      failed: Math.max(0, status.failed),
      succeeded: Math.max(0, status.succeeded),
      due: Math.max(0, status.due),
      retryableFailed: Math.max(0, status.retryableFailed),
      terminalFailed: Math.max(0, status.terminalFailed),
      expiredLeases: Math.max(0, status.expiredLeases),
      nextAttemptAt: status.nextAttemptAt ?? null,
      remoteTotal: Math.max(0, status.remoteTotal),
      remotePending: Math.max(0, status.remotePending),
      remoteUploaded: Math.max(0, status.remoteUploaded),
      remoteVerified: Math.max(0, status.remoteVerified),
      remoteVerifiedAssets: typeof status.remoteVerifiedAssets === "number"
        ? Math.max(0, status.remoteVerifiedAssets)
        : null,
      remoteFailed: Math.max(0, status.remoteFailed),
      checkedAt: status.checkedAt || Date.now(),
      lastError: status.lastError
        ? {
            layer: status.lastError.layer,
            code: status.lastError.code,
            message: status.lastError.message,
            retryable: status.lastError.retryable,
            updatedAt: status.lastError.updated_at,
          }
        : null,
      restore: {
        running: restore.running,
        lastSuccessAt: restore.lastSuccessAt ?? null,
        lastRole: restore.lastRole ?? null,
        lastError: restore.lastError
          ? {
              layer: restore.lastError.layer,
              code: restore.lastError.code,
              message: restore.lastError.message,
              retryable: restore.lastError.retryable,
              updatedAt: restore.lastError.updated_at,
            }
          : null,
      },
      restoreSampler: current.cloud.restoreSampler,
    };
  } else {
    const error = cloudResult.reason;
    cloud = {
      ...current.cloud,
      available: false,
      checkedAt: Date.now(),
      lastError: {
        layer: "asset.upload.status",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }

  const retentionResult = results[2];
  let retention: ImageAssetRetentionSnapshot;
  if (retentionResult.status === "fulfilled") {
    const status = retentionResult.value;
    retention = {
      available: true,
      checkedAt: status.checkedAt || Date.now(),
      total: Math.max(0, status.total),
      byState: { ...status.byState },
      eligibleForReview: Math.max(0, status.eligibleForReview),
      minimumLocalRetentionDays: Math.max(1, status.minimumLocalRetentionDays || 30),
      restoreSlaMaxAgeDays: Math.max(1, status.restoreSlaMaxAgeDays || 7),
      deleteActionsAvailable: false,
      items: status.items.map(item => ({
        ...item,
        reasons: [...item.reasons],
        restoreOriginal: item.restoreOriginal ? { ...item.restoreOriginal } : undefined,
        restoreDisplay: item.restoreDisplay ? { ...item.restoreDisplay } : undefined,
      })),
      lastError: null,
    };
  } else {
    const error = retentionResult.reason;
    retention = {
      ...current.retention,
      available: false,
      checkedAt: Date.now(),
      lastError: error instanceof Error ? error.message : String(error),
    };
  }

  const samplerResult = results[3];
  if (samplerResult.status === "fulfilled") {
    const sampler = samplerResult.value;
    const lastResult = sampler.lastResult;
    cloud.restoreSampler = {
      enabled: sampler.enabled === true,
      paused: sampler.paused === true,
      running: sampler.running === true,
      intervalSeconds: Math.max(60, Number(sampler.intervalSeconds) || 604800),
      nextRunAt: sampler.nextRunAt ?? null,
      lastCheckedAt: sampler.lastCheckedAt ?? null,
      lastStartedAt: sampler.lastStartedAt ?? null,
      lastAssetId: sampler.lastAssetId ?? null,
      lastRole: sampler.lastRole ?? null,
      lastJobId: sampler.lastJobId ?? null,
      lastResult: lastResult
        ? { ...lastResult, error: lastResult.error ? { ...lastResult.error } : null }
        : null,
      lastError: sampler.lastError ? { ...sampler.lastError } : null,
      deleteActionsAvailable: false,
    };
  } else {
    const error = samplerResult.reason;
    cloud.restoreSampler = {
      ...cloud.restoreSampler,
      lastError: {
        layer: "asset.restore.sampler.status",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }

  return { registry, cloud, retention };
}
