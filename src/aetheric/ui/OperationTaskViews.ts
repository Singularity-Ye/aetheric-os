import type { OperationArtifact, OperationTask } from "../types";

export function taskStatusLabel(status: OperationTask["status"] | string): string {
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

export function renderArtifactList(parent: HTMLElement, artifacts: readonly OperationArtifact[]): void {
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

export function renderTaskList(
  parent: HTMLElement,
  tasks: OperationTask[],
  mini: boolean,
  handleAction?: (task: OperationTask) => void,
): void {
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
    titleRow.createSpan({ cls: `aos-task-status-badge is-${task.status}`, text: taskStatusLabel(task.status) });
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
      meta.createSpan({ text: taskStatusLabel(task.status), cls: "aos-task-source" });
    }

    const actions = row.createDiv({ cls: "aos-task-actions" });
    if (task.action && handleAction) {
      const btn = actions.createEl("button", {
        cls: "aos-task-action-btn",
        text: task.action.label,
      });
      btn.addEventListener("click", event => {
        event.stopPropagation();
        handleAction(task);
      });
    }
  }
}
