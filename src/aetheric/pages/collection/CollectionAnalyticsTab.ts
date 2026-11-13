import { App, Notice, TFile } from "obsidian";

export interface CollectionAnalyticsTabHost {
  app: App;
  plugin: any;
  rerender: () => void;
}

const EVIDENCE_LABELS: Record<string, string> = {
  subtitle_full: "完整双轨",
  subtitle_unstable: "不稳字幕",
  subtitle_suspect: "低置信度",
  toc_metadata: "大纲目录",
  asr_pending: "ASR 处理中",
  asr_failed: "ASR 故障",
};

/**
 * Renders the Collection Analytics tab: inbox scroll health metrics,
 * evidence audit breakdown, routing/platform distributions, and searchable ledger.
 */
export class CollectionAnalyticsTab {
  private searchQuery = "";
  private displayLimit = 50;

  constructor(private readonly host: CollectionAnalyticsTabHost) {}

  render(page: HTMLDivElement): void {
    const snap = this.host.plugin.analyticsService.getSnapshot();

    const grid = page.createDiv({ cls: "aos-collection-grid" });
    const leftPane = grid.createDiv({ cls: "aos-collection-left-pane" });
    const rightPane = grid.createDiv({ cls: "aos-collection-right-pane" });

    this.renderAuditCards(leftPane, snap);
    this.renderLedgerPanel(rightPane, snap);
  }

  private renderAuditCards(leftPane: HTMLDivElement, snap: any): void {
    const statsCard = leftPane.createDiv({ cls: "aos-panel" });
    statsCard.createDiv({ cls: "aos-panel-title", text: "卷宗体量与审计" });
    statsCard.createDiv({ cls: "aos-panel-note", text: "收件箱中待整理卷宗的总体审计与健康度指标" });

    const statGrid = statsCard.createDiv();
    statGrid.style.cssText = "display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 10px; margin-top: 10px; margin-bottom: 14px;";

    const makeStatBox = (label: string, val: string | number, borderCol = "var(--aos-border)") => {
      const box = statGrid.createDiv();
      box.style.cssText = `border: 1px solid ${borderCol}; border-radius: 6px; padding: 10px; text-align: center; background: rgba(0,0,0,0.01);`;
      box.createDiv({ text: label }).style.cssText = "font-size: 10px; font-weight: bold; color: var(--aos-ink-muted); margin-bottom: 4px;";
      box.createDiv({ text: String(val) }).style.cssText = "font-size: 18px; font-weight: 800; color: var(--aos-ink);";
    };

    makeStatBox("池中卷宗总数", snap.totalNotes, "var(--aos-border-blueprint)");
    makeStatBox("今日新增卷宗", snap.todayNotes, "var(--aos-border-green)");
    makeStatBox(
      "ASR 故障挂起",
      snap.evidenceCounts.asr_failed + snap.evidenceCounts.asr_pending,
      snap.evidenceCounts.asr_failed > 0 ? "rgba(239, 68, 68, 0.4)" : "var(--aos-border)",
    );

    statsCard.createDiv({ text: "证据等级健康审计:" }).style.cssText = "font-size: 11px; font-weight: bold; margin-bottom: 6px; color: var(--aos-ink-muted);";
    const auditRow = statsCard.createDiv();
    auditRow.style.cssText = "display: grid; grid-template-columns: 1fr; gap: 4px; font-size: 11px;";

    const toneStyles: Record<string, string> = {
      green: "background: rgba(40, 88, 58, 0.15); color: #28583a;",
      amber: "background: rgba(197, 139, 43, 0.15); color: #c58b2b;",
      red: "background: rgba(239, 68, 68, 0.15); color: #ef4444;",
      blue: "background: rgba(3, 105, 161, 0.15); color: #0369a1;",
      gray: "background: rgba(0,0,0,0.05); color: var(--aos-ink-muted);",
    };

    const makeAuditLabel = (text: string, count: number, tone: string) => {
      const row = auditRow.createDiv();
      row.style.cssText = "display: flex; justify-content: space-between; padding: 4px 6px; border-bottom: 1px solid rgba(0,0,0,0.02);";
      row.createSpan({ text });
      const badge = row.createSpan({ text: String(count) });
      badge.style.cssText = `font-weight: bold; border-radius: 3px; padding: 1px 4px;${toneStyles[tone] ?? toneStyles.gray}`;
    };

    makeAuditLabel("完整双轨字幕 (subtitle_full)", snap.evidenceCounts.subtitle_full, "green");
    makeAuditLabel("不稳双轨字幕 (subtitle_unstable)", snap.evidenceCounts.subtitle_unstable, "amber");
    makeAuditLabel("低置信双轨字幕 (subtitle_suspect)", snap.evidenceCounts.subtitle_suspect, "red");
    makeAuditLabel("元数据大纲 (toc_metadata)", snap.evidenceCounts.toc_metadata, "blue");
    makeAuditLabel("ASR 等待中 (asr_pending)", snap.evidenceCounts.asr_pending, "gray");
    makeAuditLabel("ASR 故障挂死 (asr_failed)", snap.evidenceCounts.asr_failed, "red");

    const distCard = leftPane.createDiv({ cls: "aos-panel" });
    distCard.style.cssText = "margin-top: 14px;";
    distCard.createDiv({ cls: "aos-panel-title", text: "分流与数据源结构" });

    distCard.createDiv({ text: "分流建议方向分布:" }).style.cssText = "font-size: 11px; font-weight: bold; margin-bottom: 8px; margin-top: 6px; color: var(--aos-ink-muted);";
    const catList = distCard.createDiv();
    catList.style.cssText = "display: flex; flex-direction: column; gap: 6px;";

    const categories = Object.keys(snap.categoryCounts).sort((a, b) => snap.categoryCounts[b] - snap.categoryCounts[a]);
    categories.forEach(cat => {
      const count = snap.categoryCounts[cat];
      if (count === 0) return;
      const pct = snap.totalNotes > 0 ? Math.round((count / snap.totalNotes) * 100) : 0;

      const row = catList.createDiv();
      row.style.cssText = "font-size: 11px; display: flex; flex-direction: column; gap: 2px;";

      const top = row.createDiv();
      top.style.cssText = "display: flex; justify-content: space-between;";
      top.createSpan({ text: cat });
      top.createSpan({ text: `${count} 篇 (${pct}%)` }).style.cssText = "font-weight: bold;";

      const barWrap = row.createDiv();
      barWrap.style.cssText = "height: 4px; background: rgba(0,0,0,0.06); border-radius: 2px; overflow: hidden;";
      const barInner = barWrap.createDiv();
      barInner.style.cssText = `height: 100%; background: var(--aos-blueprint); width: ${pct}%;`;
    });

    distCard.createDiv({ text: "数据源平台分布:" }).style.cssText = "font-size: 11px; font-weight: bold; margin-bottom: 8px; margin-top: 12px; color: var(--aos-ink-muted);";
    const platRow = distCard.createDiv();
    platRow.style.cssText = "display: flex; gap: 8px; justify-content: space-between; font-size: 11px;";

    Object.keys(snap.platformCounts).forEach(plat => {
      const count = snap.platformCounts[plat];
      const box = platRow.createDiv();
      box.style.cssText = "flex: 1; border: 1px solid var(--aos-border); border-radius: 4px; padding: 6px; text-align: center;";
      box.createDiv({ text: plat }).style.cssText = "color: var(--aos-ink-muted); font-size: 10px; margin-bottom: 2px;";
      box.createDiv({ text: String(count) }).style.cssText = "font-weight: bold;";
    });
  }

  private renderLedgerPanel(rightPane: HTMLDivElement, snap: any): void {
    const ledgerPanel = rightPane.createDiv({ cls: "aos-panel" });
    ledgerPanel.createDiv({ cls: "aos-panel-title", text: "采集卷宗台账" });
    ledgerPanel.createDiv({ cls: "aos-panel-note", text: "模糊匹配和查看收件箱的所有流转卷宗，点击直接翻阅" });

    const searchForm = ledgerPanel.createDiv();
    searchForm.style.cssText = "display: flex; gap: 8px; margin-top: 10px; margin-bottom: 10px;";
    const searchInput = searchForm.createEl("input", {
      cls: "aos-search-input",
      attr: { type: "text", value: this.searchQuery, placeholder: "输入关键词过滤卷宗列表..." },
    });
    searchInput.style.cssText = "flex: 1; padding: 6px; font-size: 12px;";
    searchInput.addEventListener("input", () => {
      this.searchQuery = searchInput.value;
      this.displayLimit = 50;
      this.host.rerender();
    });

    const resetBtn = searchForm.createEl("button", { cls: "aos-btn", text: "重置" });
    resetBtn.addEventListener("click", () => {
      this.searchQuery = "";
      this.displayLimit = 50;
      searchInput.value = "";
      this.host.rerender();
    });

    const tableDiv = ledgerPanel.createDiv();
    tableDiv.style.cssText = "max-height: 480px; overflow-y: auto; border: 1px solid var(--aos-border); border-radius: 6px; background: rgba(0,0,0,0.01);";

    const tbl = tableDiv.createEl("table");
    tbl.style.cssText = "width: 100%; border-collapse: collapse; font-size: 11px; text-align: left;";

    const thead = tbl.createEl("thead");
    const headerRow = thead.createEl("tr");
    headerRow.style.cssText = "background: rgba(0,0,0,0.03); border-bottom: 1px solid var(--aos-border); font-weight: bold;";
    headerRow.createEl("th", { text: "卷宗题名" }).style.cssText = "padding: 6px;";
    headerRow.createEl("th", { text: "来源" }).style.cssText = "padding: 6px; width: 60px;";
    headerRow.createEl("th", { text: "建议分流" }).style.cssText = "padding: 6px; width: 110px;";
    headerRow.createEl("th", { text: "审计" }).style.cssText = "padding: 6px; width: 90px;";

    const tbody = tbl.createEl("tbody");

    const filterText = this.searchQuery.toLowerCase().trim();
    const filteredScrolls = snap.scrollsList.filter((s: any) => {
      if (!filterText) return true;
      return s.title.toLowerCase().includes(filterText)
        || s.filePath.toLowerCase().includes(filterText)
        || s.platform.toLowerCase().includes(filterText)
        || s.category.toLowerCase().includes(filterText);
    });

    if (filteredScrolls.length === 0) {
      const tr = tbody.createEl("tr");
      const td = tr.createEl("td", { attr: { colspan: 4 }, text: "暂无符合条件的卷宗记载。" });
      td.style.cssText = "padding: 12px; text-align: center; color: var(--aos-ink-muted);";
      return;
    }

    const evStyles: Record<string, string> = {
      subtitle_full: "background: rgba(40, 88, 58, 0.12); color: #28583a;",
      subtitle_unstable: "background: rgba(197, 139, 43, 0.12); color: #c58b2b;",
      subtitle_suspect: "background: rgba(239, 68, 68, 0.12); color: #ef4444;",
      asr_failed: "background: rgba(239, 68, 68, 0.15); color: #ef4444; font-weight: bold;",
      asr_pending: "background: rgba(0,0,0,0.06); color: var(--aos-ink-muted);",
    };

    filteredScrolls.slice(0, this.displayLimit).forEach((item: any) => {
      const tr = tbody.createEl("tr");
      tr.style.cssText = "border-bottom: 1px solid rgba(0,0,0,0.02); cursor: pointer; transition: background 0.1s ease;";
      tr.addEventListener("mouseenter", () => { tr.style.background = "rgba(119,157,116,0.05)"; });
      tr.addEventListener("mouseleave", () => { tr.style.background = "transparent"; });
      tr.addEventListener("click", () => {
        const file = this.host.app.vault.getAbstractFileByPath(item.filePath);
        if (file instanceof TFile) {
          void this.host.app.workspace.getLeaf(false).openFile(file);
        } else {
          new Notice(`无法找到该卷宗文件: ${item.filePath}`);
        }
      });

      const tdTitle = tr.createEl("td");
      tdTitle.style.cssText = "padding: 6px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px;";
      tdTitle.createSpan({ text: item.title });

      const tdPlat = tr.createEl("td");
      tdPlat.style.cssText = "padding: 6px; color: var(--aos-ink-muted);";
      tdPlat.setText(item.platform);

      const tdRoute = tr.createEl("td");
      tdRoute.style.cssText = "padding: 6px;";
      tdRoute.setText(item.category);

      const tdEv = tr.createEl("td");
      tdEv.style.cssText = "padding: 6px;";
      const evBadge = tdEv.createSpan({ text: EVIDENCE_LABELS[item.evidence] ?? item.evidence });
      evBadge.style.cssText = `font-size: 9px; padding: 1px 4px; border-radius: 3px;${evStyles[item.evidence] ?? "background: rgba(3, 105, 161, 0.12); color: #0369a1;"}`;
    });

    if (filteredScrolls.length > this.displayLimit) {
      const moreRow = tbody.createEl("tr");
      const moreTd = moreRow.createEl("td", { attr: { colspan: 4 } });
      moreTd.style.cssText = "padding: 8px; text-align: center;";
      const moreBtn = moreTd.createEl("button", { cls: "aos-btn", text: `显示更多 (还有 ${filteredScrolls.length - this.displayLimit} 条)...` });
      moreBtn.style.cssText = "font-size: 10px; padding: 2px 8px; cursor: pointer;";
      moreBtn.addEventListener("click", () => {
        this.displayLimit += 100;
        this.host.rerender();
      });
    }
  }
}
