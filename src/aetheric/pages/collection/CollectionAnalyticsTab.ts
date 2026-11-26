import { App, Notice, TFile } from "obsidian";
import { AosUI } from "../../ui/AosUI";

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

const EVIDENCE_TONES: Record<string, "success" | "gold" | "danger" | "info" | "neutral"> = {
  subtitle_full: "success",
  subtitle_unstable: "gold",
  subtitle_suspect: "danger",
  toc_metadata: "info",
  asr_pending: "neutral",
  asr_failed: "danger",
};

/**
 * Renders the Inbox Evidence Health Audit & Searchable Capture Scroll Ledger
 * inside the Sources & Maintenance workspace using unified AosUI primitives.
 */
export class CollectionAnalyticsTab {
  private searchQuery = "";
  private displayLimit = 50;
  private tbodyEl: HTMLTableSectionElement | null = null;

  constructor(private readonly host: CollectionAnalyticsTabHost) {}

  render(page: HTMLDivElement): void {
    const snap = this.host.plugin.analyticsService.getSnapshot();
    this.renderAuditSummary(page, snap);
    this.renderLedgerPanel(page, snap);
  }

  private renderAuditSummary(parent: HTMLElement, snap: any): void {
    const statsPanel = AosUI.panel(parent, {
      title: "卷宗证据审计",
      note: "统计收件箱卷宗体量、字幕/ASR 证据健康度与分布。",
    }).panelEl;

    const kpiGrid = statsPanel.createDiv({ cls: "aos-ingest-kpi-triple" });
    AosUI.metric(kpiGrid, "池中卷宗", String(snap.totalNotes ?? 0), "收件箱累计");
    AosUI.metric(kpiGrid, "今日新增", String(snap.todayNotes ?? 0), "当天入池");
    const asrIssues = (snap.evidenceCounts?.asr_failed ?? 0) + (snap.evidenceCounts?.asr_pending ?? 0);
    AosUI.metric(kpiGrid, "ASR 异常/挂起", String(asrIssues), asrIssues > 0 ? "可在左侧执行 ASR 修复" : "全部正常");

    const badgeRow = statsPanel.createDiv({ cls: "aos-ingest-evidence-row" });
    const auditEntries: Array<[keyof typeof EVIDENCE_LABELS, string]> = [
      ["subtitle_full", "完整双轨"],
      ["subtitle_unstable", "不稳字幕"],
      ["subtitle_suspect", "低置信"],
      ["toc_metadata", "大纲目录"],
      ["asr_pending", "ASR 处理中"],
      ["asr_failed", "ASR 故障"],
    ];
    for (const [key, label] of auditEntries) {
      const count = snap.evidenceCounts?.[key] ?? 0;
      AosUI.badge(badgeRow, {
        label: `${label} ${count}`,
        tone: count > 0 ? EVIDENCE_TONES[key] : "neutral",
      });
    }

    const categories = Object.keys(snap.categoryCounts ?? {})
      .filter(cat => (snap.categoryCounts[cat] ?? 0) > 0)
      .sort((a, b) => snap.categoryCounts[b] - snap.categoryCounts[a])
      .slice(0, 6);

    if (categories.length > 0) {
      const distList = statsPanel.createDiv({ cls: "aos-ingest-dist-list" });
      for (const cat of categories) {
        const count = snap.categoryCounts[cat];
        const pct = snap.totalNotes > 0 ? Math.round((count / snap.totalNotes) * 100) : 0;
        const item = distList.createDiv({ cls: "aos-ingest-dist-item" });
        const head = item.createDiv({ cls: "aos-ingest-dist-head" });
        head.createSpan({ text: cat });
        head.createSpan({ text: `${count} (${pct}%)` });
        AosUI.progressBar(item, { value: pct, height: "sm" });
      }
    }
  }

  private renderLedgerPanel(parent: HTMLElement, snap: any): void {
    const ledgerPanel = AosUI.panel(parent, {
      title: "收件箱卷宗台账",
      note: "实时筛选入池笔记并查看证据状态，点击条目直接打开。",
    }).panelEl;

    const searchRow = ledgerPanel.createDiv({ cls: "aos-ingest-ledger-toolbar" });
    AosUI.searchCapsule(searchRow, {
      placeholder: "输入关键词、平台或分流方向筛选...",
      value: this.searchQuery,
      onInput: val => {
        this.searchQuery = val;
        this.displayLimit = 50;
        this.populateLedgerRows(snap);
      },
    });
    AosUI.workbenchButton(searchRow, {
      label: "清空",
      tone: "quiet",
      onClick: () => {
        this.searchQuery = "";
        this.displayLimit = 50;
        this.host.rerender();
      },
    });

    const tableWrap = ledgerPanel.createDiv({ cls: "aos-ingest-ledger-scroll" });
    const table = tableWrap.createEl("table", { cls: "aos-ingest-ledger-table" });
    const thead = table.createEl("thead");
    const trHead = thead.createEl("tr");
    trHead.createEl("th", { text: "卷宗题名" });
    trHead.createEl("th", { text: "来源", attr: { style: "width: 68px;" } });
    trHead.createEl("th", { text: "分流", attr: { style: "width: 96px;" } });
    trHead.createEl("th", { text: "证据审计", attr: { style: "width: 84px;" } });

    this.tbodyEl = table.createEl("tbody");
    this.populateLedgerRows(snap);
  }

  private populateLedgerRows(snap: any): void {
    const tbody = this.tbodyEl;
    if (!tbody) return;
    tbody.empty();

    const filterText = this.searchQuery.toLowerCase().trim();
    const scrolls = Array.isArray(snap.scrollsList) ? snap.scrollsList : [];
    const filteredScrolls = scrolls.filter((s: any) => {
      if (!filterText) return true;
      return String(s.title || "").toLowerCase().includes(filterText)
        || String(s.filePath || "").toLowerCase().includes(filterText)
        || String(s.platform || "").toLowerCase().includes(filterText)
        || String(s.category || "").toLowerCase().includes(filterText);
    });

    if (filteredScrolls.length === 0) {
      const tr = tbody.createEl("tr");
      tr.createEl("td", {
        cls: "aos-ingest-ledger-empty",
        attr: { colspan: "4" },
        text: "暂无符合条件的卷宗记录。",
      });
      return;
    }

    for (const item of filteredScrolls.slice(0, this.displayLimit)) {
      const tr = tbody.createEl("tr", { cls: "aos-ingest-ledger-row" });
      tr.addEventListener("click", () => {
        const file = this.host.app.vault.getAbstractFileByPath(item.filePath);
        if (file instanceof TFile) {
          void this.host.app.workspace.getLeaf(false).openFile(file);
        } else {
          new Notice(`无法找到该卷宗文件: ${item.filePath}`);
        }
      });

      tr.createEl("td", { cls: "aos-ingest-ledger-title", text: item.title, attr: { title: item.filePath } });
      tr.createEl("td", { cls: "aos-ingest-ledger-muted", text: item.platform });
      tr.createEl("td", { text: item.category });

      const tdEv = tr.createEl("td");
      AosUI.badge(tdEv, {
        label: EVIDENCE_LABELS[item.evidence] ?? item.evidence,
        tone: EVIDENCE_TONES[item.evidence] ?? "info",
      });
    }

    if (filteredScrolls.length > this.displayLimit) {
      const moreRow = tbody.createEl("tr");
      const moreTd = moreRow.createEl("td", { attr: { colspan: "4" }, cls: "aos-ingest-ledger-more" });
      AosUI.workbenchButton(moreTd, {
        label: `加载更多（剩余 ${filteredScrolls.length - this.displayLimit} 条）`,
        tone: "quiet",
        onClick: () => {
          this.displayLimit += 100;
          this.populateLedgerRows(snap);
        },
      });
    }
  }
}
