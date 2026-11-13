import { Notice, setIcon } from "obsidian";
import type { GitStatusItem } from "../../operations/HamasxiangOperationsService";
import type { ProcessRegistryEntry } from "../../operations/ProcessRegistry";

export interface CollectionOperationsTabHost {
  plugin: any;
  rerender: () => void;
}

/**
 * Renders the Collection Operations & Workshop Control tab: manual URL grab,
 * platform ASR repair actions, local blog preview, safe Git archive backup,
 * and active managed-process monitor.
 */
export class CollectionOperationsTab {
  private isScanningGit = false;
  private gitChanges: GitStatusItem[] | null = [];
  private gitCommitMsg = "";
  private gitAcknowledgement = false;

  constructor(private readonly host: CollectionOperationsTabHost) {}

  render(page: HTMLDivElement): void {
    const grid = page.createDiv({ cls: "aos-collection-grid" });
    const leftPane = grid.createDiv({ cls: "aos-collection-left-pane" });
    const rightPane = grid.createDiv({ cls: "aos-collection-right-pane" });

    this.renderOpsPanel(leftPane);
    this.renderPreviewPanel(leftPane);
    this.renderGitBackupPanel(rightPane);
    this.renderProcessMonitorPanel(rightPane);
  }

  private renderOpsPanel(leftPane: HTMLDivElement): void {
    const opsPanel = leftPane.createDiv({ cls: "aos-panel" });
    const opsTitle = opsPanel.createDiv({ cls: "aos-panel-title aos-ops-title" });
    const opsTitleIcon = opsTitle.createSpan({ cls: "aos-ops-title-icon" });
    setIcon(opsTitleIcon, "wrench");
    opsTitle.createSpan({ text: "工造中枢" });
    opsPanel.createDiv({ cls: "aos-panel-note", text: "从采集到修复的本地执行入口。动作会进入真实进程队列，并在底部日志留下回执。" });

    const grabSection = opsPanel.createDiv({ cls: "aos-grab-section aos-ops-grab-section" });
    grabSection.createDiv({ cls: "aos-section-label aos-ops-section-label", text: "网页参悟" });
    grabSection.createDiv({ cls: "aos-ops-section-note", text: "把一个链接加入采集队列；只有明确需要重跑已有卷宗时，才勾选覆写。" });

    const grabRow = grabSection.createDiv({ cls: "aos-grab-row" });
    const grabInput = grabRow.createEl("input", {
      cls: "aos-grab-input",
      attr: { placeholder: "请输入网页 URL (支持抖音/B站/小红书/网页)" },
    });

    const forceLabel = grabRow.createEl("label");
    const forceCheck = forceLabel.createEl("input", { attr: { type: "checkbox" } });
    forceLabel.createSpan({ text: "覆写已有结果" });

    const grabBtn = grabRow.createEl("button", { cls: "aos-btn", text: "参悟" });
    grabBtn.style.cssText = "padding: 6px 12px; font-size: 12px;";
    grabBtn.addEventListener("click", () => {
      const url = grabInput.value.trim();
      if (!url) {
        new Notice("请输入需要参悟的网页链接！");
        return;
      }
      grabBtn.disabled = true;
      grabBtn.textContent = "入队中…";
      void this.host.plugin.hamasxiangOperations.runManualGrab(url, forceCheck.checked).then(() => {
        grabInput.value = "";
        this.host.rerender();
        new Notice("统一采集任务已入队");
      }).catch((err: unknown) => {
        new Notice(err instanceof Error ? err.message : String(err));
      }).finally(() => {
        grabBtn.disabled = false;
        grabBtn.textContent = "参悟";
      });
    });

    const btnGrid = opsPanel.createDiv({ cls: "aos-ops-action-grid" });

    const addOpButton = (label: string, onClick: () => void, cls = "aos-btn", title?: string) => {
      const btn = btnGrid.createEl("button", { cls, text: label });
      if (title) btn.title = title;
      btn.addEventListener("click", () => {
        try {
          onClick();
        } catch (err: any) {
          new Notice(err.message);
        }
      });
      return btn;
    };

    addOpButton("感应并拉取云端", () => {
      this.host.plugin.hamasxiangOperations.runSync();
      this.host.rerender();
    });
    addOpButton(
      "导出知识镜像",
      () => {
        this.host.plugin.hamasxiangOperations.runKnowledgeExport();
        new Notice("知识镜像已开始生成，完成后可在 hamaxiang-system/data/knowledge/export 检查。", 5000);
        this.host.rerender();
      },
      "aos-btn",
      "只导出允许的收件箱与松果天工台笔记，不自动 Git 推送",
    );
    addOpButton("全库 ASR 精修", () => {
      this.host.plugin.hamasxiangOperations.runRepair();
      this.host.rerender();
    });
    addOpButton("B站 ASR 修复", () => {
      this.host.plugin.hamasxiangOperations.runPlatformRepair("bilibili");
      this.host.rerender();
    });
    addOpButton("抖音 ASR 修复", () => {
      this.host.plugin.hamasxiangOperations.runPlatformRepair("douyin");
      this.host.rerender();
    });
    addOpButton("隔离异常卷宗", () => {
      this.host.plugin.hamasxiangOperations.runQuarantine();
      this.host.rerender();
    }, "aos-btn aos-ops-caution");
    addOpButton("还原隔离卷宗", () => {
      this.host.plugin.hamasxiangOperations.runRestore();
      this.host.rerender();
    }, "aos-btn aos-ops-caution");
  }

  private renderPreviewPanel(leftPane: HTMLDivElement): void {
    const previewPanel = leftPane.createDiv({ cls: "aos-panel aos-preview-panel" });
    previewPanel.createDiv({ cls: "aos-panel-title", text: "本地预览与发布" });
    previewPanel.createDiv({ cls: "aos-panel-note", text: "编译生成个人博客的图谱拓扑或启动本地开发服务器进行静态预览" });

    const previewGrid = previewPanel.createDiv({ cls: "aos-ops-action-grid" });

    const publishBtn = previewGrid.createEl("button", { cls: "aos-btn aos-preview-action", text: "编译图谱（Astro）" });
    publishBtn.addEventListener("click", () => {
      try {
        this.host.plugin.hamasxiangOperations.runPublish();
      } catch (err: any) {
        new Notice(err.message);
      }
    });

    const isPreviewRunning = this.host.plugin.processRegistry.isRunning("preview");
    const previewToggleBtn = previewGrid.createEl("button", {
      cls: `aos-btn aos-preview-action ${isPreviewRunning ? "is-danger" : ""}`,
      text: isPreviewRunning ? "关闭本地预览" : "开启本地预览",
    });
    if (isPreviewRunning) {
      previewToggleBtn.style.cssText = "background: rgba(239, 68, 68, 0.1) !important; border: 1px solid rgba(239, 68, 68, 0.4) !important; color: #ef4444 !important;";
    }
    previewToggleBtn.addEventListener("click", () => {
      try {
        this.host.plugin.hamasxiangOperations.toggleDevServer();
        this.host.rerender();
      } catch (err: any) {
        new Notice(err.message);
      }
    });
  }

  private renderGitBackupPanel(rightPane: HTMLDivElement): void {
    const gitPanel = rightPane.createDiv({ cls: "aos-panel aos-git-backup-panel" });
    gitPanel.createDiv({ cls: "aos-panel-title", text: "Git 安全归档备份" });
    gitPanel.createDiv({ cls: "aos-panel-note", text: "扫描仓库变更，预防敏感密钥泄漏，执行二次确认安全提交与备份" });
    gitPanel.createDiv({ cls: "aos-git-flow-note", text: "先扫描工作区；确认无敏感项后再本地提交。远端同步独立执行，不会替代本地备份。" });

    const gitActionsRow = gitPanel.createDiv({ cls: "aos-git-action-row" });

    const scanBtn = gitActionsRow.createEl("button", {
      cls: `aos-btn aos-git-action aos-git-scan ${this.isScanningGit ? "is-loading" : ""}`,
      text: this.isScanningGit ? "正在扫描…" : "扫描工作区",
    });
    scanBtn.addEventListener("click", async () => {
      this.isScanningGit = true;
      this.host.rerender();
      try {
        this.gitChanges = await this.host.plugin.hamasxiangOperations.checkGitStatus();
        this.gitAcknowledgement = false;
        this.gitCommitMsg = `卷宗入藏与工造备份 ${new Date().toLocaleString()}`;
      } catch (err: any) {
        new Notice(`扫描失败: ${err.message}`);
      } finally {
        this.isScanningGit = false;
        this.host.rerender();
      }
    });

    const isRunningGit = this.host.plugin.processRegistry.isRunning("git");
    const remoteSyncBtn = gitActionsRow.createEl("button", {
      cls: "aos-btn aos-git-action aos-git-remote",
      text: "同步远端",
    });
    if (isRunningGit) remoteSyncBtn.setAttribute("disabled", "true");
    remoteSyncBtn.addEventListener("click", async () => {
      try {
        new Notice("开始远端 Git 同步 (pull & push)...");
        await this.host.plugin.hamasxiangOperations.runGitSyncRemote();
      } catch (err: any) {
        new Notice(err.message);
      } finally {
        this.host.rerender();
      }
    });

    if (this.gitChanges === null) {
      const errorBlock = gitPanel.createDiv();
      errorBlock.style.cssText = "margin-bottom: 12px; padding: 8px 12px; background: rgba(239, 68, 68, 0.1); border-left: 3px solid #ef4444; border-radius: 4px; font-size: 11px; color: #ef4444; line-height: 1.4;";
      errorBlock.createDiv({ text: "[!] 扫描失败：Git 状态检查异常退出。" }).style.cssText = "font-weight: bold; margin-bottom: 4px;";
      errorBlock.createDiv({ text: "可能是当前目录非 Git 仓库，或者包含未决冲突，亦或是网络原因无法连接远端 origin。请在终端解决冲突或检查配置。" });
    } else if (this.gitChanges.length > 0) {
      const changeHeader = gitPanel.createDiv();
      changeHeader.style.cssText = "font-size: 11px; font-weight: bold; margin-bottom: 6px; color: var(--aos-ink-muted);";
      changeHeader.setText(`工作区检出 ${this.gitChanges.length} 处变更:`);

      const listDiv = gitPanel.createDiv();
      listDiv.style.cssText = "max-height: 150px; overflow-y: auto; border: 1px solid var(--aos-border); border-radius: 6px; padding: 4px; background: rgba(0,0,0,0.05); margin-bottom: 12px;";

      let hasSensitive = false;
      this.gitChanges.forEach(item => {
        const row = listDiv.createDiv();
        row.style.cssText = "display: flex; justify-content: space-between; align-items: center; font-size: 11px; padding: 3px 6px; border-bottom: 1px solid rgba(0,0,0,0.03);";
        if (item.isSensitive) {
          hasSensitive = true;
          row.style.cssText += "background: rgba(239, 68, 68, 0.08); border: 1px dashed rgba(239, 68, 68, 0.3); border-radius: 4px; margin-bottom: 2px;";
        }

        const left = row.createSpan();
        const statSpan = left.createSpan();
        statSpan.style.cssText = `font-weight: bold; margin-right: 6px; color: ${item.status === "??" ? "#0369a1" : item.status === "D" ? "#ef4444" : "#28583a"};`;
        statSpan.setText(item.status);
        left.createSpan({ text: item.path });

        if (item.isSensitive) {
          const badge = row.createSpan({ cls: "aos-badge is-error", text: `[!] 敏感警告: ${item.reason}` });
          badge.style.cssText = "font-size: 9px; padding: 1px 4px; border-radius: 3px; background: rgba(239, 68, 68, 0.2); color: #ef4444;";
        }
      });

      if (hasSensitive) {
        const warnBlock = gitPanel.createDiv();
        warnBlock.style.cssText = "margin-bottom: 12px; padding: 8px 12px; background: rgba(239, 68, 68, 0.1); border-left: 3px solid #ef4444; border-radius: 4px; font-size: 11px; color: #ef4444; line-height: 1.4;";
        warnBlock.createDiv({ text: "[!] 警告：检测到未提交的敏感文件（如 .env 或临时测试垃圾）。" }).style.cssText = "font-weight: bold; margin-bottom: 4px;";
        warnBlock.createDiv({ text: "为了您的数据与隐私安全，已锁定一键备份功能。请先通过终端或 Git 工具处理敏感文件，或在排除列表 (.gitignore) 中将其屏蔽后再行备份。" });
      } else {
        const msgDiv = gitPanel.createDiv();
        msgDiv.style.cssText = "margin-bottom: 10px;";
        msgDiv.createDiv({ text: "提交说明:" }).style.cssText = "font-size: 11px; margin-bottom: 3px; font-weight: bold; color: var(--aos-ink-muted);";
        const msgInput = msgDiv.createEl("input", {
          attr: { type: "text", value: this.gitCommitMsg },
        });
        msgInput.style.cssText = "width: 100%; padding: 6px; font-size: 12px;";
        msgInput.addEventListener("input", () => {
          this.gitCommitMsg = msgInput.value;
        });

        const ackLabel = gitPanel.createEl("label");
        ackLabel.style.cssText = "font-size: 11px; display: flex; align-items: flex-start; gap: 6px; margin-bottom: 12px; cursor: pointer; line-height: 1.3; color: var(--aos-ink-muted);";
        const ackCheck = ackLabel.createEl("input", { attr: { type: "checkbox" } });
        ackCheck.checked = this.gitAcknowledgement;
        ackLabel.createSpan({ text: "我已确认待暂存的变更不含任何敏感密钥/测试垃圾，且当前网络状态健康。" });

        const backupBtn = gitPanel.createEl("button", {
          cls: "aos-btn aos-git-backup-action",
          text: "确认后创建本地备份提交",
        });
        backupBtn.toggle(this.gitAcknowledgement && !isRunningGit);

        ackCheck.addEventListener("change", () => {
          this.gitAcknowledgement = ackCheck.checked;
          backupBtn.toggle(this.gitAcknowledgement && !isRunningGit);
        });

        backupBtn.addEventListener("click", async () => {
          try {
            const files = (this.gitChanges || []).map(c => c.path);
            new Notice("正在启动本地 Git 备份归档...");
            const ok = await this.host.plugin.hamasxiangOperations.runGitBackup(files, this.gitCommitMsg);
            if (ok) {
              new Notice("本地 Git 备份归档完成！");
              this.gitChanges = [];
              this.gitAcknowledgement = false;
            }
          } catch (err: any) {
            new Notice(err.message);
          } finally {
            this.host.rerender();
          }
        });
      }
    } else {
      const emptyDiv = gitPanel.createDiv({ cls: "aos-empty-state" });
      emptyDiv.style.cssText = "font-size: 11px; text-align: center; color: var(--aos-ink-muted); padding: 20px 0;";
      emptyDiv.setText("已完成工作区扫描，暂未发现变更。工作区干净。");
    }
  }

  private renderProcessMonitorPanel(rightPane: HTMLDivElement): void {
    const monitorPanel = rightPane.createDiv({ cls: "aos-panel" });
    monitorPanel.style.cssText = "margin-top: 14px;";
    monitorPanel.createDiv({ cls: "aos-panel-title", text: "法阵运行监控" });
    monitorPanel.createDiv({ cls: "aos-panel-note", text: "实时查看天工台托管进程的进度、状态及控制" });

    const activeProcesses = this.host.plugin.processRegistry.list();
    const userProcesses = activeProcesses.filter((p: ProcessRegistryEntry) => p.taskType !== "daemon");

    if (userProcesses.length === 0) {
      const emptyDiv = monitorPanel.createDiv({ cls: "aos-empty-state" });
      emptyDiv.style.cssText = "font-size: 11px; text-align: center; color: var(--aos-ink-muted); padding: 20px 0;";
      emptyDiv.setText("当前无任何活动仙术法阵在运行中");
      return;
    }

    const procList = monitorPanel.createDiv();
    procList.style.cssText = "display: flex; flex-direction: column; gap: 10px; margin-top: 10px;";

    userProcesses.forEach((proc: ProcessRegistryEntry) => {
      const pCard = procList.createDiv();
      pCard.style.cssText = "border: 1px solid var(--aos-border); border-radius: 6px; padding: 10px; background: rgba(0,0,0,0.02);";

      const topRow = pCard.createDiv();
      topRow.style.cssText = "display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;";

      const titleDiv = topRow.createDiv();
      const typeBadge = titleDiv.createSpan();
      typeBadge.style.cssText = "font-size: 9px; font-weight: bold; text-transform: uppercase; background: #0369a1; color: white; padding: 2px 5px; border-radius: 3px; margin-right: 6px;";
      typeBadge.setText(proc.taskType);

      titleDiv.createSpan({ text: `PID: ${proc.process.pid}` }).style.cssText = "font-size: 11px; color: var(--aos-ink-muted);";

      const elapsed = Math.round((Date.now() - proc.startedAt) / 1000);
      const timeSpan = topRow.createSpan({ text: `已运行 ${elapsed} 秒` });
      timeSpan.style.cssText = "font-size: 11px; color: var(--aos-ink-muted);";

      const prog = this.host.plugin.hamasxiangOperations.getLastProgress(proc.taskType);
      const barContainer = pCard.createDiv();
      barContainer.style.cssText = "height: 6px; background: rgba(0,0,0,0.1); border-radius: 3px; overflow: hidden; margin: 8px 0;";

      const bar = barContainer.createDiv();
      bar.style.cssText = "height: 100%; background: var(--aos-blueprint); width: 0%; transition: width 0.3s ease;";

      const descRow = pCard.createDiv();
      descRow.style.cssText = "display: flex; justify-content: space-between; align-items: center; font-size: 11px;";

      const desc = descRow.createSpan();
      desc.style.cssText = "color: var(--aos-ink-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 70%;";

      if (prog) {
        const pct = Math.round((prog.current / prog.total) * 100);
        bar.style.width = `${pct}%`;
        desc.setText(`${prog.stage}: ${prog.current}/${prog.total}`);
        descRow.createSpan({ text: `${pct}%` }).style.cssText = "font-weight: bold; color: var(--aos-ink);";
      } else {
        bar.style.width = "40%";
        bar.style.background = "repeating-linear-gradient(45deg, var(--aos-blueprint), var(--aos-blueprint) 10px, rgba(3,105,161,0.5) 10px, rgba(3,105,161,0.5) 20px)";
        desc.setText("正在执行中，等待流式输出...");
      }

      const controlRow = pCard.createDiv();
      controlRow.style.cssText = "margin-top: 8px; text-align: right;";
      const killBtn = controlRow.createEl("button", {
        cls: "aos-btn",
        text: "中止法阵",
      });
      killBtn.style.cssText = "padding: 3px 8px; font-size: 10px; background: rgba(239, 68, 68, 0.08) !important; border: 1px solid rgba(239, 68, 68, 0.3) !important; color: #ef4444 !important;";
      killBtn.addEventListener("click", async () => {
        new Notice(`正在中止 PID ${proc.process.pid} (${proc.taskType})...`);
        await this.host.plugin.processRegistry.kill(proc.taskType);
        this.host.rerender();
      });
    });
  }
}
