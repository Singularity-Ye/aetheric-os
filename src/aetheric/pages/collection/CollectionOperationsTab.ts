import { Notice } from "obsidian";
import type { ProcessRegistryEntry } from "../../operations/ProcessRegistry";
import { AosUI } from "../../ui/AosUI";

export interface CollectionOperationsTabHost {
  plugin: any;
  rerender: () => void;
}

/**
 * Provides local Ingest maintenance actions (ASR repair and quarantine)
 * alongside live managed background process monitoring.
 */
export class CollectionOperationsTab {
  constructor(private readonly host: CollectionOperationsTabHost) {}

  render(page: HTMLDivElement): void {
    const grid = page.createDiv({ cls: "aos-collection-grid" });
    const leftPane = grid.createDiv({ cls: "aos-collection-left-pane" });
    const rightPane = grid.createDiv({ cls: "aos-collection-right-pane" });

    this.renderMaintenancePanel(leftPane);
    this.renderProcessMonitorPanel(rightPane);
  }

  renderMaintenancePanel(parent: HTMLDivElement): void {
    const panel = AosUI.panel(parent, {
      title: "字幕补抓与卷宗维护",
      note: "针对未取得完整字幕/ASR 的历史笔记执行本地补抓精修，或隔离损坏残卷。",
    }).panelEl;

    const btnGrid = panel.createDiv({ cls: "aos-ops-action-grid aos-ingest-ops-grid" });
    const addAction = (
      label: string,
      icon: string,
      onClick: () => void,
      tone: "default" | "quiet" | "danger" = "default",
      title?: string,
    ) => {
      AosUI.workbenchButton(btnGrid, {
        label,
        icon,
        tone,
        title,
        onClick: () => {
          try {
            onClick();
          } catch (err: any) {
            new Notice(err?.message ?? String(err));
          }
        },
      });
    };

    addAction("全库 ASR 精修", "wand-2", () => {
      this.host.plugin.hamasxiangOperations.runRepair();
      this.host.rerender();
    });
    addAction("B站 ASR 修复", "tv", () => {
      this.host.plugin.hamasxiangOperations.runPlatformRepair("bilibili");
      this.host.rerender();
    });
    addAction("抖音 ASR 修复", "music-2", () => {
      this.host.plugin.hamasxiangOperations.runPlatformRepair("douyin");
      this.host.rerender();
    });
    addAction(
      "隔离异常卷宗",
      "shield-alert",
      () => {
        this.host.plugin.hamasxiangOperations.runQuarantine();
        this.host.rerender();
      },
      "danger",
    );
    addAction(
      "还原隔离卷宗",
      "rotate-ccw",
      () => {
        this.host.plugin.hamasxiangOperations.runRestore();
        this.host.rerender();
      },
      "quiet",
    );
  }

  renderProcessMonitorPanel(parent: HTMLDivElement): void {
    const monitorPanel = AosUI.panel(parent, {
      title: "后台任务进程",
      note: "实时查看由工作台拉起的修复、导出或构建进程。",
      className: "aos-ingest-process-panel",
    }).panelEl;

    const hostEl = monitorPanel.createDiv({ cls: "aos-ingest-process-host" });
    this.populateProcessMonitor(hostEl);
  }

  populateProcessMonitor(container: HTMLElement): void {
    container.empty();
    const activeProcesses = this.host.plugin.processRegistry.list();
    const userProcesses = activeProcesses.filter((p: ProcessRegistryEntry) => p.taskType !== "daemon");

    if (userProcesses.length === 0) {
      AosUI.empty(container, "当前无活动后台任务进程。");
      return;
    }

    const procList = container.createDiv({ cls: "aos-ingest-proc-list" });
    userProcesses.forEach((proc: ProcessRegistryEntry) => {
      const pCard = procList.createDiv({ cls: "aos-ingest-proc-card" });
      const topRow = pCard.createDiv({ cls: "aos-ingest-proc-head" });
      const titleGroup = topRow.createDiv({ cls: "aos-ingest-proc-title-group" });
      AosUI.badge(titleGroup, { label: proc.taskType.toUpperCase(), tone: "info" });
      titleGroup.createSpan({ cls: "aos-ingest-proc-pid", text: `PID ${proc.process.pid}` });

      const elapsed = Math.round((Date.now() - proc.startedAt) / 1000);
      topRow.createSpan({ cls: "aos-ingest-proc-elapsed", text: `${elapsed}s` });

      const prog = this.host.plugin.hamasxiangOperations.getLastProgress(proc.taskType);
      const pct = prog ? Math.round((prog.current / Math.max(1, prog.total)) * 100) : 35;
      AosUI.progressBar(pCard, { value: pct, height: "sm" });

      const foot = pCard.createDiv({ cls: "aos-ingest-proc-foot" });
      foot.createSpan({
        cls: "aos-ingest-proc-stage",
        text: prog ? `${prog.stage}: ${prog.current}/${prog.total} (${pct}%)` : "执行中，等待输出...",
      });
      AosUI.workbenchButton(foot, {
        label: "中止",
        icon: "square",
        tone: "danger",
        onClick: async () => {
          new Notice(`正在中止 PID ${proc.process.pid} (${proc.taskType})...`);
          await this.host.plugin.processRegistry.kill(proc.taskType);
          this.host.rerender();
        },
      });
    });
  }
}
