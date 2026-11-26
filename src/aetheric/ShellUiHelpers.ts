import { Notice } from "obsidian";
import { CompatAdapter } from "./CompatAdapter";
import type ScriptoriumPlugin from "../main";
import type { OperationTask } from "./types";
import { AosUI } from "./ui/AosUI";

export function formatShellBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatShellSnapshotTime(value: number): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString("zh-CN", { hour12: false });
}

export function formatShellNextRun(value?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleTimeString("zh-CN", { hour12: false });
}

export function formatXWatchLabel(xWatch: { enabled?: boolean; running?: boolean; status?: string }): string {
  if (xWatch.enabled === false) return "已禁用";
  if (xWatch.running || xWatch.status === "running") return "巡逻中";
  if (xWatch.status === "error") return "异常";
  return xWatch.status || "待命";
}

export function renderContextField(parent: HTMLElement, label: string, value: string): void {
  const row = parent.createDiv({ cls: "aos-context-field" });
  row.createSpan({ text: label });
  row.createSpan({ text: value });
}

export function createShellAsyncActionButton(
  plugin: ScriptoriumPlugin,
  parent: HTMLElement,
  label: string,
  action: () => void | Promise<void>,
): HTMLButtonElement {
  const reportError = (error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    plugin.logBus.append("error", "shell.action", `${label}失败：${message}`);
    new Notice(`${label}失败：${message}`);
  };
  const button = parent.createEl("button", { cls: "aos-action-button", text: label });
  button.type = "button";
  button.addEventListener("click", () => {
    if (button.disabled) return;
    let result: void | Promise<void>;
    try {
      result = action();
    } catch (error) {
      reportError(error);
      return;
    }
    if (!result || typeof (result as Promise<void>).then !== "function") return;
    button.disabled = true;
    button.classList.add("is-running");
    button.setAttribute("aria-busy", "true");
    button.textContent = `${label}…`;
    void Promise.resolve(result)
      .catch(error => reportError(error))
      .finally(() => {
        button.disabled = false;
        button.classList.remove("is-running");
        button.removeAttribute("aria-busy");
        if (button.isConnected) button.textContent = label;
      });
  });
  return button;
}

export function renderShellErrorBoundary(
  mainPane: HTMLElement,
  err: any,
  callbacks: {
    app: any;
    onRetry: () => void;
    onOpenDiagnostics: () => void;
    onReturnHome: () => void;
  },
): void {
  mainPane.empty();
  const box = mainPane.createDiv({ cls: "aos-error-boundary" });
  const head = box.createDiv({ cls: "aos-error-boundary-head" });
  AosUI.badge(head, { label: "页面加载异常", tone: "danger" });
  head.createEl("h3", { cls: "aos-error-title", text: "当前工作台视图遇到意外错误" });
  box.createDiv({
    cls: "aos-error-desc",
    text: "外壳核心已拦截此局部异常以保护您的笔记数据与上下文。您可以重试、查看自检诊断，或打开控制台排查。",
  });
  const details = box.createDiv({ cls: "aos-error-details" });
  details.createDiv({ cls: "aos-error-msg", text: err?.message || String(err) });
  if (err?.stack) {
    const pre = details.createEl("pre", { cls: "aos-error-stack" });
    pre.textContent = String(err.stack);
  }
  const actions = box.createDiv({ cls: "aos-error-actions" });
  AosUI.workbenchButton(actions, { label: "重试加载", icon: "rotate-cw", tone: "primary", onClick: callbacks.onRetry });
  AosUI.workbenchButton(actions, { label: "故障自检与诊断", icon: "stethoscope", tone: "quiet", onClick: callbacks.onOpenDiagnostics });
  AosUI.workbenchButton(actions, {
    label: "复制错误详情",
    icon: "copy",
    tone: "quiet",
    onClick: () => {
      navigator.clipboard.writeText(`Error: ${err?.message}\n\nStack:\n${err?.stack || "No stack"}`).then(() => {
        new Notice("已复制错误详情到剪贴板。");
      });
    },
  });
  AosUI.workbenchButton(actions, { label: "打开 F12 控制台", icon: "terminal", tone: "quiet", onClick: () => CompatAdapter.toggleDevTools(callbacks.app) });
  AosUI.workbenchButton(actions, { label: "返回总览", icon: "home", tone: "quiet", onClick: callbacks.onReturnHome });
}

export function handleDaemonTaskAction(
  task: OperationTask,
  handlers: {
    app: any;
    refresh: () => void;
    runXWatch: () => void;
    openFileByPath: (path: string) => void;
    switchToTasks: () => void;
  },
): void {
  if (!task.action) return;
  const cmd = task.action.command;
  if (cmd === "refresh-hamasxiang") {
    handlers.refresh();
    return;
  }
  if (cmd === "run-x-watch") {
    handlers.runXWatch();
    return;
  }
  if (cmd === "open-hamasxiang-console") {
    if (task.vaultPath) {
      const basePath = (handlers.app.vault.adapter as { getBasePath?: () => string })?.getBasePath?.() || "";
      const normBase = basePath.replace(/\\/g, "/").replace(/\/+$/, "");
      const normTarget = task.vaultPath.replace(/\\/g, "/");
      const relPath = normBase && normTarget.toLowerCase().startsWith(normBase.toLowerCase() + "/")
        ? normTarget.slice(normBase.length + 1)
        : normTarget;
      handlers.openFileByPath(relPath);
      return;
    }
    if (task.sourceUrl) {
      window.open(task.sourceUrl, "_blank", "noopener");
      return;
    }
    handlers.switchToTasks();
  }
}
