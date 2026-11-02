import { App, Modal, Notice } from "obsidian";
import type ScriptoriumPlugin from "../../main";
import { CompatAdapter } from "../CompatAdapter";
import { LogEntry } from "../types";

export class AethericDiagnosticsModal extends Modal {
  constructor(app: App, private plugin: ScriptoriumPlugin) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.modalEl.addClass("aos-diagnostics-shell");
    contentEl.empty();
    contentEl.addClass("aos-diagnostics-modal");

    // Header
    const header = contentEl.createDiv({ cls: "aos-diagnostics-header" });
    header.createEl("h2", { text: "🛠 松果天工台 · 故障自检与系统诊断中心" });
    header.createDiv({
      cls: "aos-diagnostics-subtitle",
      text: "实时探测工作台运行健康度、排查异常报错，并提供一键式自愈工具与 F12 控制台入口。",
    });

    const entries = this.plugin.logBus.getEntries();
    const errorEntries = entries.filter(e => e.level === "error");
    const warnEntries = entries.filter(e => e.level === "warn");

    // Section 1: Health Status Cards
    const healthSection = contentEl.createDiv({ cls: "aos-diagnostics-section" });
    healthSection.createDiv({ cls: "aos-diagnostics-section-title", text: "📊 运行环境与健康体检" });
    const grid = healthSection.createDiv({ cls: "aos-diagnostics-grid" });

    const pluginVer = this.plugin.manifest?.version || "1.3.10";
    const obsVer = CompatAdapter.getObsidianVersion(this.app);
    const totalFiles = this.plugin.indexService?.getFileCount() ?? this.app.vault.getMarkdownFiles().length;

    this.renderMetric(grid, "核心外壳版本", `Aetheric v${pluginVer}`, "插件发行版本");
    this.renderMetric(grid, "Obsidian 宿主", `API v${obsVer}`, "运行时环境");
    this.renderMetric(grid, "知识库笔记", `${totalFiles} 篇文档`, "当前活动仓库");
    this.renderMetric(
      grid,
      "异常警报统计",
      errorEntries.length > 0 ? `${errorEntries.length} 处错误` : "0 错误 (健康)",
      warnEntries.length > 0 ? `${warnEntries.length} 条警告` : "运转正常",
      errorEntries.length > 0 ? "is-error" : "is-healthy"
    );

    // Section 2: Virtual Taxonomy & Gateway
    const taxonomySection = contentEl.createDiv({ cls: "aos-diagnostics-section" });
    taxonomySection.createDiv({ cls: "aos-diagnostics-section-title", text: "🗂️ 虚拟分类与 Agent 网关路由" });
    const slotList = taxonomySection.createDiv({ cls: "aos-diagnostics-slots" });

    const slots: Array<{ key: "inbox" | "knowledge" | "projects" | "lifestyle" | "attachments"; label: string }> = [
      { key: "inbox", label: "收件箱" },
      { key: "knowledge", label: "知识库" },
      { key: "projects", label: "项目区" },
      { key: "lifestyle", label: "生活区" },
      { key: "attachments", label: "图库/附件" },
    ];

    for (const slot of slots) {
      const resolved = this.plugin.pathResolver.getSlotPath(slot.key);
      const configured = this.plugin.settings.pathSchema?.[slot.key];
      const isCustom = !!(configured && configured.trim());
      const row = slotList.createDiv({ cls: "aos-diagnostics-slot-row" });
      row.createSpan({ cls: "aos-slot-name", text: slot.label });
      row.createSpan({ cls: "aos-slot-path", text: resolved || "（未检测到对应目录）" });
      row.createSpan({
        cls: `aos-slot-tag ${isCustom ? "is-custom" : "is-inferred"}`,
        text: isCustom ? "手动指定" : "启发推断",
      });
    }

    const gatewayMode = this.plugin.settings.agentGateway?.mode || "hermes";
    const gatewayRow = slotList.createDiv({ cls: "aos-diagnostics-slot-row" });
    gatewayRow.createSpan({ cls: "aos-slot-name", text: "智能体网关" });
    gatewayRow.createSpan({
      cls: "aos-slot-path",
      text: gatewayMode === "direct" ? "公有云大模型直连 (Direct API)" : gatewayMode === "ollama" ? "本地 Ollama" : "本地守护进程 (Hermes Daemon)",
    });
    gatewayRow.createSpan({ cls: "aos-slot-tag is-custom", text: gatewayMode.toUpperCase() });

    // Section 3: Recent Errors & Logs
    const logSection = contentEl.createDiv({ cls: "aos-diagnostics-section" });
    const logHeader = logSection.createDiv({ cls: "aos-diagnostics-section-head" });
    logHeader.createDiv({ cls: "aos-diagnostics-section-title", text: "🔴 异常与运行警报日志" });
    const logCountSpan = logHeader.createSpan({
      cls: "aos-panel-note",
      text: `最近 ${errorEntries.length} 处错误 · ${warnEntries.length} 处警告`,
    });

    const logBox = logSection.createDiv({ cls: "aos-diagnostics-log-box" });
    const recentIssues = entries.filter(e => e.level === "error" || e.level === "warn").slice(-15).reverse();

    if (recentIssues.length === 0) {
      const emptyCard = logBox.createDiv({ cls: "aos-diagnostics-empty" });
      emptyCard.createSpan({ text: "✅ 暂无任何运行异常记录，系统处于健康运行状态。" });
    } else {
      for (const item of recentIssues) {
        const row = logBox.createDiv({ cls: `aos-diagnostics-log-row is-${item.level}` });
        row.createSpan({
          cls: "aos-log-time",
          text: new Date(item.timestamp).toLocaleTimeString("zh-CN", { hour12: false }),
        });
        row.createSpan({ cls: `aos-log-level is-${item.level}`, text: item.level.toUpperCase() });
        row.createSpan({ cls: "aos-log-source", text: item.source });
        row.createSpan({ cls: "aos-log-message", text: item.message });
      }
    }

    // Section 4: Self-Healing & Troubleshooting Toolbox
    const toolSection = contentEl.createDiv({ cls: "aos-diagnostics-section" });
    toolSection.createDiv({ cls: "aos-diagnostics-section-title", text: "🧰 一键自愈与排障工具箱" });
    const btnGroup = toolSection.createDiv({ cls: "aos-diagnostics-btn-group" });

    // 1. Copy Diagnostic Report
    const copyBtn = btnGroup.createEl("button", {
      cls: "aos-diag-btn is-primary",
      text: "📋 复制完整诊断报告",
    });
    copyBtn.addEventListener("click", () => {
      const report = this.generateDiagnosticReport(errorEntries, warnEntries);
      navigator.clipboard.writeText(report).then(() => {
        new Notice("已复制完整系统诊断报告到剪贴板，可直接发送给开发者或智能体协助排查！");
      }).catch(() => {
        new Notice("复制失败，请检查剪贴板权限。");
      });
    });

    // 2. Open F12 DevTools
    const f12Btn = btnGroup.createEl("button", {
      cls: "aos-diag-btn",
      text: "⚡ 打开 F12 开发者控制台",
    });
    f12Btn.addEventListener("click", () => {
      CompatAdapter.toggleDevTools(this.app);
      this.close();
    });

    // 3. Rebuild Knowledge Index
    const rebuildIndexBtn = btnGroup.createEl("button", {
      cls: "aos-diag-btn",
      text: "🔄 重建知识库索引缓存",
    });
    rebuildIndexBtn.addEventListener("click", async () => {
      rebuildIndexBtn.disabled = true;
      rebuildIndexBtn.setText("索引重建中…");
      try {
        await this.plugin.indexService.build();
        new Notice("知识库索引重建完毕！");
        this.close();
      } catch (err: any) {
        new Notice(`索引重建失败: ${err?.message || err}`);
      } finally {
        rebuildIndexBtn.disabled = false;
        rebuildIndexBtn.setText("🔄 重建知识库索引缓存");
      }
    });

    // 4. Reload Workbench Leaf
    const reloadShellBtn = btnGroup.createEl("button", {
      cls: "aos-diag-btn",
      text: "🔁 重新加载天工台视图",
    });
    reloadShellBtn.addEventListener("click", async () => {
      this.close();
      await this.plugin.activateView();
      new Notice("天工台工作台已重新加载。");
    });

    // 5. Hard Reload Window (Ctrl+R)
    const reloadWinBtn = btnGroup.createEl("button", {
      cls: "aos-diag-btn",
      text: "🛑 重载 Obsidian 窗口 (Ctrl+R)",
    });
    reloadWinBtn.addEventListener("click", () => {
      CompatAdapter.reloadObsidianWindow(this.app);
    });

    // 6. Clear Logs
    const clearLogBtn = btnGroup.createEl("button", {
      cls: "aos-diag-btn",
      text: "🧹 清空日志",
    });
    clearLogBtn.addEventListener("click", () => {
      this.plugin.logBus.clear();
      new Notice("运行时日志已清空。");
      this.onOpen();
    });
  }

  private renderMetric(parent: HTMLElement, label: string, val: string, note: string, extraCls = ""): void {
    const card = parent.createDiv({ cls: `aos-diagnostics-metric ${extraCls}` });
    card.createDiv({ cls: "aos-metric-val", text: val });
    card.createDiv({ cls: "aos-metric-lbl", text: label });
    card.createDiv({ cls: "aos-metric-note", text: note });
  }

  private generateDiagnosticReport(errorEntries: readonly LogEntry[], warnEntries: readonly LogEntry[]): string {
    const pluginVer = this.plugin.manifest?.version || "1.3.10";
    const obsVer = CompatAdapter.getObsidianVersion(this.app);
    const dateStr = new Date().toLocaleString("zh-CN");
    const activeModule = this.plugin.store.getSnapshot().activeModule;
    const totalFiles = this.app.vault.getMarkdownFiles().length;

    let report = `## 松果天工台 (Aetheric OS) 系统诊断报告\n`;
    report += `- **报告生成时间**: ${dateStr}\n`;
    report += `- **插件版本**: v${pluginVer}\n`;
    report += `- **Obsidian 版本**: API v${obsVer}\n`;
    report += `- **当前活动模块**: ${activeModule}\n`;
    report += `- **文档总数**: ${totalFiles} 篇 Markdown\n`;
    report += `- **虚拟分类槽位**:\n`;
    const slots = ["inbox", "knowledge", "projects", "lifestyle", "attachments"] as const;
    for (const slot of slots) {
      const configured = this.plugin.settings.pathSchema?.[slot];
      const isCustom = !!(configured && configured.trim());
      report += `  - ${slot}: ${this.plugin.pathResolver.getSlotPath(slot)} (${isCustom ? "自定义" : "自动推断"})\n`;
    }
    report += `- **Agent 网关模式**: ${this.plugin.settings.agentGateway?.mode || "hermes"}\n\n`;

    report += `### 异常日志 (最近 ${errorEntries.length} 条错误):\n`;
    if (errorEntries.length === 0) {
      report += `*无运行时错误记录*\n`;
    } else {
      report += `\`\`\`text\n`;
      for (const err of errorEntries.slice(-10)) {
        const time = new Date(err.timestamp).toLocaleTimeString("zh-CN");
        report += `[${time}] [${err.source}] ${err.message}\n`;
      }
      report += `\`\`\`\n`;
    }

    if (warnEntries.length > 0) {
      report += `\n### 警告日志 (最近 ${warnEntries.length} 条警告):\n`;
      report += `\`\`\`text\n`;
      for (const w of warnEntries.slice(-5)) {
        const time = new Date(w.timestamp).toLocaleTimeString("zh-CN");
        report += `[${time}] [${w.source}] ${w.message}\n`;
      }
      report += `\`\`\`\n`;
    }

    return report;
  }
}
