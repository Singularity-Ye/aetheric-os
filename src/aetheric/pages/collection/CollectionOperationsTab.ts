import { Notice, setIcon } from "obsidian";
import type { GitStatusItem } from "../../operations/HamasxiangOperationsService";
import type { ProcessRegistryEntry } from "../../operations/ProcessRegistry";
import { AosUI } from "../../ui/AosUI";

export interface CollectionOperationsTabHost {
  plugin: any;
  rerender: () => void;
}

/**
 * Provides Ingest maintenance actions (cloud sync, export, ASR repair, quarantine),
 * managed background process monitoring, and an optional collapsible workspace
 * engineering drawer (Astro static preview & Git backup).
 */
export class CollectionOperationsTab {
  private isScanningGit = false;
  private gitChanges: GitStatusItem[] | null = [];
  private gitCommitMsg = "";
  private gitAcknowledgement = false;
  private engineeringExpanded = false;

  constructor(private readonly host: CollectionOperationsTabHost) {}

  render(page: HTMLDivElement): void {
    const grid = page.createDiv({ cls: "aos-collection-grid" });
    const leftPane = grid.createDiv({ cls: "aos-collection-left-pane" });
    const rightPane = grid.createDiv({ cls: "aos-collection-right-pane" });

    this.renderMaintenancePanel(leftPane);
    this.renderProcessMonitorPanel(rightPane);
    this.renderEngineeringToolsDrawer(page);
  }

  renderMaintenancePanel(parent: HTMLDivElement): void {
    const panel = AosUI.panel(parent, {
      title: "字幕修复与卷宗维护",
      note: "调用本地 Ingest 引擎执行字幕精修、异常卷宗隔离与知识镜像同步。",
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
    addAction("拉取云端同步", "cloud-download", () => {
      this.host.plugin.hamasxiangOperations.runSync();
      this.host.rerender();
    });
    addAction(
      "导出知识镜像",
      "folder-output",
      () => {
        this.host.plugin.hamasxiangOperations.runKnowledgeExport();
        new Notice("知识镜像已开始生成，完成后可在配置的导出目录检查。", 5000);
        this.host.rerender();
      },
      "quiet",
      "只导出允许的收件箱与天工台笔记，不自动 Git 推送",
    );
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

  renderEngineeringToolsDrawer(parent: HTMLDivElement): void {
    const wrapper = parent.createDiv({ cls: "aos-ingest-engineering-drawer" });
    const headerRow = wrapper.createDiv({ cls: "aos-ingest-engineering-header" });
    const titleWrap = headerRow.createDiv({ cls: "aos-ingest-engineering-title" });
    const ico = titleWrap.createSpan({ cls: "aos-ops-title-icon" });
    setIcon(ico, "git-branch");
    titleWrap.createSpan({ text: "工作区发布与 Git 安全归档（可选工程工具）" });

    const body = wrapper.createDiv({
      cls: `aos-ingest-engineering-body ${this.engineeringExpanded ? "" : "is-hidden"}`.trim(),
    });

    const toggleBtn = AosUI.workbenchButton(headerRow, {
      label: this.engineeringExpanded ? "收起工具 ▲" : "展开工程工具 ▼",
      tone: "quiet",
      onClick: () => {
        this.engineeringExpanded = !this.engineeringExpanded;
        body.classList.toggle("is-hidden", !this.engineeringExpanded);
        const label = toggleBtn.querySelector(".aos-workbench-action-label");
        if (label) label.textContent = this.engineeringExpanded ? "收起工具 ▲" : "展开工程工具 ▼";
        if (this.engineeringExpanded && body.childElementCount === 0) {
          this.renderEngineeringContent(body);
        }
      },
    });

    if (this.engineeringExpanded) {
      this.renderEngineeringContent(body);
    }
  }

  private renderEngineeringContent(body: HTMLDivElement): void {
    const grid = body.createDiv({ cls: "aos-collection-grid" });
    const leftPane = grid.createDiv({ cls: "aos-collection-left-pane" });
    const rightPane = grid.createDiv({ cls: "aos-collection-right-pane" });

    this.renderPreviewPanel(leftPane);
    this.renderGitBackupPanel(rightPane);
  }

  private renderPreviewPanel(leftPane: HTMLDivElement): void {
    const previewPanel = AosUI.panel(leftPane, {
      title: "站点构建与本地预览",
      note: "编译生成个人博客的图谱拓扑或启动本地 Astro 开发预览服务。",
      className: "aos-preview-panel",
    }).panelEl;

    const previewGrid = previewPanel.createDiv({ cls: "aos-ops-action-grid" });
    AosUI.workbenchButton(previewGrid, {
      label: "编译图谱（Astro）",
      icon: "hammer",
      onClick: () => {
        try {
          this.host.plugin.hamasxiangOperations.runPublish();
        } catch (err: any) {
          new Notice(err?.message ?? String(err));
        }
      },
    });

    const isPreviewRunning = this.host.plugin.processRegistry.isRunning("preview");
    AosUI.workbenchButton(previewGrid, {
      label: isPreviewRunning ? "关闭本地预览" : "开启本地预览",
      icon: isPreviewRunning ? "square" : "play",
      tone: isPreviewRunning ? "danger" : "default",
      onClick: () => {
        try {
          this.host.plugin.hamasxiangOperations.toggleDevServer();
          this.host.rerender();
        } catch (err: any) {
          new Notice(err?.message ?? String(err));
        }
      },
    });
  }

  private renderGitBackupPanel(rightPane: HTMLDivElement): void {
    const gitPanel = AosUI.panel(rightPane, {
      title: "Git 安全归档备份",
      note: "先扫描工作区变更与敏感文件检查，确认后再创建本地备份提交。",
      className: "aos-git-backup-panel",
    }).panelEl;

    const gitActionsRow = gitPanel.createDiv({ cls: "aos-git-action-row" });
    AosUI.workbenchButton(gitActionsRow, {
      label: this.isScanningGit ? "正在扫描…" : "扫描工作区",
      icon: "search-check",
      isDisabled: this.isScanningGit,
      onClick: async () => {
        this.isScanningGit = true;
        this.engineeringExpanded = true;
        this.host.rerender();
        try {
          this.gitChanges = await this.host.plugin.hamasxiangOperations.checkGitStatus();
          this.gitAcknowledgement = false;
          this.gitCommitMsg = `卷宗入藏与工程备份 ${new Date().toLocaleString()}`;
        } catch (err: any) {
          new Notice(`扫描失败: ${err.message}`);
        } finally {
          this.isScanningGit = false;
          this.host.rerender();
        }
      },
    });

    const isRunningGit = this.host.plugin.processRegistry.isRunning("git");
    AosUI.workbenchButton(gitActionsRow, {
      label: "同步远端",
      icon: "refresh-cw",
      tone: "quiet",
      isDisabled: isRunningGit,
      onClick: async () => {
        try {
          new Notice("开始远端 Git 同步 (pull & push)...");
          await this.host.plugin.hamasxiangOperations.runGitSyncRemote();
        } catch (err: any) {
          new Notice(err.message);
        } finally {
          this.host.rerender();
        }
      },
    });

    if (this.gitChanges === null) {
      const errorBlock = gitPanel.createDiv({ cls: "aos-confirm-block" });
      errorBlock.createDiv({ cls: "confirm-message", text: "扫描失败：Git 状态检查异常退出，请确认当前仓库状态。" });
      return;
    }

    if (this.gitChanges.length === 0) {
      AosUI.empty(gitPanel, "已完成工作区扫描，暂未发现未提交变更。");
      return;
    }

    const changeHeader = gitPanel.createDiv({
      cls: "aos-panel-note",
      text: `工作区检出 ${this.gitChanges.length} 处变更：`,
    });
    changeHeader.setAttr("data-aos-git-count", String(this.gitChanges.length));

    const listDiv = gitPanel.createDiv({ cls: "aos-ingest-git-list" });
    let hasSensitive = false;
    this.gitChanges.forEach(item => {
      const row = listDiv.createDiv({ cls: `aos-ingest-git-row ${item.isSensitive ? "is-sensitive" : ""}`.trim() });
      const left = row.createSpan({ cls: "aos-ingest-git-path" });
      left.createSpan({ cls: "aos-ingest-git-stat", text: item.status });
      left.createSpan({ text: item.path });
      if (item.isSensitive) {
        hasSensitive = true;
        AosUI.badge(row, { label: `敏感警告: ${item.reason}`, tone: "danger" });
      }
    });

    if (hasSensitive) {
      const warnBlock = gitPanel.createDiv({ cls: "aos-confirm-block" });
      warnBlock.createDiv({
        cls: "confirm-message",
        text: "检测到未提交的敏感文件（如 .env 或临时文件），已锁定一键备份功能。请先清理或加入 .gitignore。",
      });
      return;
    }

    const msgInput = gitPanel.createEl("input", {
      cls: "aos-config-input aos-ingest-git-msg",
      attr: { type: "text", value: this.gitCommitMsg, placeholder: "提交说明" },
    });
    msgInput.addEventListener("input", () => {
      this.gitCommitMsg = msgInput.value;
    });

    const ackLabel = gitPanel.createEl("label", { cls: "aos-ingest-checkbox-row" });
    const ackCheck = ackLabel.createEl("input", { attr: { type: "checkbox" } });
    ackCheck.checked = this.gitAcknowledgement;
    ackLabel.createSpan({ text: "我已确认待暂存变更不含敏感密钥或临时文件。" });

    const backupBtn = AosUI.workbenchButton(gitPanel, {
      label: "确认创建本地备份提交",
      icon: "archive",
      tone: "primary",
      isDisabled: !this.gitAcknowledgement || isRunningGit,
      onClick: async () => {
        try {
          const files = (this.gitChanges || []).map(c => c.path);
          new Notice("正在创建本地 Git 备份提交...");
          const ok = await this.host.plugin.hamasxiangOperations.runGitBackup(files, this.gitCommitMsg);
          if (ok) {
            new Notice("本地 Git 备份提交完成！");
            this.gitChanges = [];
            this.gitAcknowledgement = false;
          }
        } catch (err: any) {
          new Notice(err.message);
        } finally {
          this.host.rerender();
        }
      },
    });

    ackCheck.addEventListener("change", () => {
      this.gitAcknowledgement = ackCheck.checked;
      backupBtn.disabled = !this.gitAcknowledgement || isRunningGit;
    });
  }
}
