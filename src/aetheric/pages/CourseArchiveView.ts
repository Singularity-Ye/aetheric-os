import { App, TFile } from "obsidian";
import {
  filterCourseLectures,
  listCourseArchiveSubjects,
  type CourseLectureEntry,
  type CourseSeriesFilter,
} from "../CourseArchivePolicy";
import type { StudyCourseArchiveSessionState } from "../StudyProgressPolicy";
import type { StudyProgressService } from "../services/StudyProgressService";
import { AosUI } from "../ui/AosUI";
import { DocPaperRenderer } from "../ui/DocPaperRenderer";

export interface CourseArchiveViewOptions {
  initialSession?: StudyCourseArchiveSessionState;
  pendingNotePath?: string;
  onSessionChange?: (patch: Partial<StudyCourseArchiveSessionState>, opts?: { immediate?: boolean }) => void;
  onRecordHistory?: () => void;
  onPracticeLecture?: (entry: CourseLectureEntry) => void;
  onOpenNote?: (path: string, newTab?: boolean) => void;
}

/**
 * Study-embedded Lecture Archive Reader ("讲义原档").
 * Reuses DocPaperRenderer so archived transcripts, timestamps, and WebP frames
 * render identically to NavigationPage while staying inside the Study workflow.
 */
export class CourseArchiveView {
  private host: HTMLElement | null = null;
  private options: CourseArchiveViewOptions = {};
  private entries: CourseLectureEntry[] = [];
  private selectedSubjectDir = "";
  private seriesFilter: CourseSeriesFilter = "all";
  private selectedNotePath = "";
  private query = "";
  private listScrollTop = 0;
  private readerScrollTop = 0;
  private listWrapEl: HTMLElement | null = null;
  private detailPanelEl: HTMLElement | null = null;
  private paperRenderer: DocPaperRenderer;
  private listScrollTimer: number | null = null;
  private readerScrollTimer: number | null = null;

  constructor(private app: App, private studyService: StudyProgressService) {
    this.paperRenderer = new DocPaperRenderer(app);
  }

  mount(host: HTMLElement, options: CourseArchiveViewOptions = {}): void {
    this.unmount();
    this.host = host;
    this.options = options;

    if (options.initialSession) {
      this.selectedSubjectDir = options.initialSession.selectedSubjectDir;
      this.seriesFilter = options.initialSession.seriesFilter;
      this.selectedNotePath = options.initialSession.selectedNotePath;
      this.query = options.initialSession.query;
      this.listScrollTop = options.initialSession.listScrollTop;
      this.readerScrollTop = options.initialSession.readerScrollTop;
    }

    this.entries = this.studyService.listCourseArchiveEntries();

    if (options.pendingNotePath) {
      const target = this.entries.find(e => e.path === options.pendingNotePath);
      if (target) {
        this.selectedSubjectDir = target.subjectDir;
        this.seriesFilter = target.seriesKind;
        this.selectedNotePath = target.path;
        this.query = "";
        this.readerScrollTop = 0;
        this.persistSession(true);
      }
    }

    this.render();
  }

  unmount(): void {
    this.flushScrollTimers();
    this.paperRenderer.destroy();
    this.listWrapEl = null;
    this.detailPanelEl = null;
    this.host = null;
  }

  refresh(): void {
    if (!this.host?.isConnected) return;
    this.entries = this.studyService.listCourseArchiveEntries();
    this.render();
  }

  private flushScrollTimers(): void {
    if (this.listScrollTimer !== null) {
      window.clearTimeout(this.listScrollTimer);
      this.listScrollTimer = null;
    }
    if (this.readerScrollTimer !== null) {
      window.clearTimeout(this.readerScrollTimer);
      this.readerScrollTimer = null;
    }
    if (this.listWrapEl) {
      this.listScrollTop = Math.max(0, Math.floor(this.listWrapEl.scrollTop));
    }
    const readerEl = this.paperRenderer.getScrollEl();
    if (readerEl) {
      this.readerScrollTop = Math.max(0, Math.floor(readerEl.scrollTop));
    }
    this.persistSession(true);
  }

  private persistSession(immediate = false): void {
    this.options.onSessionChange?.(
      {
        selectedSubjectDir: this.selectedSubjectDir,
        seriesFilter: this.seriesFilter,
        selectedNotePath: this.selectedNotePath,
        query: this.query,
        listScrollTop: this.listScrollTop,
        readerScrollTop: this.readerScrollTop,
      },
      { immediate },
    );
  }

  private scheduleListScrollPersist(scrollTop: number): void {
    this.listScrollTop = Math.max(0, Math.floor(scrollTop));
    if (this.listScrollTimer !== null) window.clearTimeout(this.listScrollTimer);
    this.listScrollTimer = window.setTimeout(() => {
      this.listScrollTimer = null;
      this.persistSession(false);
    }, 420);
  }

  private scheduleReaderScrollPersist(scrollTop: number): void {
    this.readerScrollTop = Math.max(0, Math.floor(scrollTop));
    if (this.readerScrollTimer !== null) window.clearTimeout(this.readerScrollTimer);
    this.readerScrollTimer = window.setTimeout(() => {
      this.readerScrollTimer = null;
      this.persistSession(false);
    }, 420);
  }

  private render(): void {
    const host = this.host;
    if (!host) return;
    this.paperRenderer.destroy();
    this.listWrapEl = null;
    this.detailPanelEl = null;
    host.empty();

    const rootPath = this.studyService.getStudyProfile().courseArchiveRootPath;
    if (!rootPath || this.entries.length === 0) {
      const panel = AosUI.panel(host, {
        title: "讲义与网课原档尚未配置或暂无笔记",
        note: `当前目录：${rootPath || "（未设置）"}（可在设置 → 6. 研学与错题模块中更换或留空隐藏）`,
      }).panelEl;
      AosUI.emptyState(panel, "未扫描到归档课程笔记。请检查目录配置或等待网课归档脚本落盘。");
      return;
    }

    const subjects = listCourseArchiveSubjects(this.entries);
    if (!subjects.some(s => s.subjectDir === this.selectedSubjectDir)) {
      this.selectedSubjectDir = subjects[0]?.subjectDir ?? "";
    }

    const topBar = AosUI.panel(host, { className: "aos-qbank-topbar" }).panelEl;
    const subjRow = topBar.createDiv({ cls: "aos-qbank-subjects" });
    for (const s of subjects) {
      AosUI.chip(subjRow, {
        label: `${s.subjectDir} (${s.total})`,
        active: s.subjectDir === this.selectedSubjectDir,
        title: `知识点 ${s.knowledgeCount} · 习题课 ${s.exerciseCount} · 已看 ${s.watchedCount}`,
        onClick: () => {
          if (this.selectedSubjectDir === s.subjectDir) return;
          this.selectedSubjectDir = s.subjectDir;
          this.selectedNotePath = "";
          this.listScrollTop = 0;
          this.readerScrollTop = 0;
          this.persistSession(true);
          this.options.onRecordHistory?.();
          this.render();
        },
      });
    }

    const filterPanel = AosUI.panel(host, { className: "aos-qbank-filter-panel" }).panelEl;
    const filterTop = filterPanel.createDiv({ cls: "aos-qbank-filter-top" });
    AosUI.searchCapsule(filterTop, {
      placeholder: "搜讲义标题 / 分P（例：P008、死锁、VLAN、2.4）…",
      value: this.query,
      onInput: val => {
        this.query = val;
        this.listScrollTop = 0;
        this.persistSession(false);
        this.renderSplitContent();
      },
    });

    const activeSubjectMeta = subjects.find(s => s.subjectDir === this.selectedSubjectDir);
    const seriesRow = filterTop.createDiv({ cls: "aos-qbank-status-chips" });
    const seriesItems: Array<{ id: CourseSeriesFilter; label: string }> = [
      { id: "all", label: `全部 (${activeSubjectMeta?.total ?? 0})` },
      { id: "knowledge", label: `知识点精讲 (${activeSubjectMeta?.knowledgeCount ?? 0})` },
      { id: "exercise", label: `2027 习题讲解 (${activeSubjectMeta?.exerciseCount ?? 0})` },
    ];
    for (const item of seriesItems) {
      AosUI.chip(seriesRow, {
        label: item.label,
        active: this.seriesFilter === item.id,
        onClick: () => {
          if (this.seriesFilter === item.id) return;
          this.seriesFilter = item.id;
          this.listScrollTop = 0;
          this.persistSession(true);
          this.renderSplitContent();
        },
      });
    }

    const split = host.createDiv({ cls: "aos-qbank-split aos-archive-split" });
    this.listWrapEl = AosUI.panel(split, { className: "aos-qbank-list-panel" }).panelEl;
    this.detailPanelEl = AosUI.panel(split, { className: "aos-qbank-detail-panel aos-archive-reader-panel" }).panelEl;

    this.renderSplitContent();
  }

  private renderSplitContent(): void {
    const listPanel = this.listWrapEl;
    const detailPanel = this.detailPanelEl;
    if (!listPanel || !detailPanel) return;

    const filtered = filterCourseLectures(this.entries, {
      subjectDir: this.selectedSubjectDir,
      seriesFilter: this.seriesFilter,
      query: this.query,
    });

    let selected = filtered.find(e => e.path === this.selectedNotePath);
    if (!selected && filtered.length > 0) {
      selected = filtered[0];
      this.selectedNotePath = selected.path;
      this.readerScrollTop = 0;
    }

    listPanel.empty();
    listPanel.createDiv({ cls: "aos-panel-title", text: `匹配讲义 (${filtered.length})` });

    if (!filtered.length) {
      AosUI.emptyState(listPanel, "当前筛选下没有匹配的网课原档。");
      detailPanel.empty();
      AosUI.emptyState(detailPanel, "调整左侧筛选条件或切换学科以阅读网课原档与视频抽帧图。");
      return;
    }

    const listEl = listPanel.createDiv({ cls: "aos-qbank-list" });
    listEl.addEventListener("scroll", () => {
      this.scheduleListScrollPersist(listEl.scrollTop);
    });

    for (const entry of filtered) {
      const isSelected = entry.path === selected?.path;
      const row = listEl.createDiv({
        cls: `aos-qbank-item-row ${isSelected ? "is-selected" : ""}`,
        attr: { role: "button", tabindex: "0", "data-lecture-path": entry.path },
      });
      row.addEventListener("click", () => {
        if (this.selectedNotePath === entry.path) return;
        this.selectedNotePath = entry.path;
        this.readerScrollTop = 0;
        this.persistSession(true);
        this.options.onRecordHistory?.();
        listEl.querySelectorAll<HTMLElement>(".aos-qbank-item-row").forEach(el => {
          el.classList.toggle("is-selected", el.dataset.lecturePath === entry.path);
        });
        if (selected) void this.renderDetail(detailPanel, entry, filtered);
      });
      row.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          row.click();
        }
      });

      const head = row.createDiv({ cls: "aos-qbank-item-head" });
      const labelPrefix = [entry.seriesKind === "exercise" ? "习题课" : "精讲", entry.episodeCode].filter(Boolean).join(" · ");
      head.createSpan({ cls: "aos-qbank-item-id", text: labelPrefix });

      const statusTone = entry.reviewStatus === "已看"
        ? "success"
        : entry.reviewStatus === "已归档"
          ? "info"
          : "neutral";
      AosUI.badge(head, { label: entry.reviewStatus || "未看", tone: statusTone });

      row.createDiv({ cls: "aos-qbank-item-title", text: entry.title });
      if (entry.seriesDir) {
        row.createDiv({ cls: "aos-qbank-item-meta", text: entry.seriesDir });
      }
    }

    if (this.listScrollTop > 0) {
      window.requestAnimationFrame(() => {
        if (listEl.isConnected) listEl.scrollTop = this.listScrollTop;
      });
    }

    if (selected) {
      void this.renderDetail(detailPanel, selected, filtered);
    }
  }

  private async renderDetail(
    detailPanel: HTMLElement,
    entry: CourseLectureEntry,
    filtered: readonly CourseLectureEntry[],
  ): Promise<void> {
    detailPanel.empty();
    const abstract = this.app.vault.getAbstractFileByPath(entry.path);
    const file = abstract instanceof TFile ? abstract : null;
    const siblingFiles: TFile[] = [];
    const idx = filtered.findIndex(e => e.path === entry.path);
    const sliceStart = Math.max(0, idx - 6);
    for (const item of filtered.slice(sliceStart, sliceStart + 18)) {
      const f = this.app.vault.getAbstractFileByPath(item.path);
      if (f instanceof TFile) siblingFiles.push(f);
    }

    await this.paperRenderer.renderFile(detailPanel, file, {
      title: entry.title,
      parentPath: entry.seriesDir ? `${entry.subjectDir}/${entry.seriesDir}` : entry.subjectDir,
      siblingFiles,
      hoverParent: detailPanel,
      preservedScrollTop: this.readerScrollTop,
      onScroll: scrollTop => this.scheduleReaderScrollPersist(scrollTop),
      renderHeaderExtra: docHeader => {
        const actionsRow = docHeader.createDiv({ cls: "aos-archive-header-actions" });
        AosUI.workbenchButton(actionsRow, {
          label: "去刷本讲/本章习题",
          icon: "book-open-check",
          tone: "primary",
          onClick: () => this.options.onPracticeLecture?.(entry),
        });
        const isWatched = entry.reviewStatus !== "未看";
        AosUI.workbenchButton(actionsRow, {
          label: isWatched ? "标为未看" : "标为已看",
          icon: isWatched ? "rotate-ccw" : "check",
          tone: "quiet",
          onClick: async () => {
            const nextStatus = isWatched ? "未看" : "已看";
            const ok = await this.studyService.setCourseLectureReviewStatus(entry.path, nextStatus);
            if (!ok) return;
            entry.reviewStatus = nextStatus;
            const currentReaderTop = this.paperRenderer.getScrollTop();
            this.readerScrollTop = currentReaderTop;
            this.entries = this.studyService.listCourseArchiveEntries();
            this.renderSplitContent();
          },
        });
        AosUI.workbenchButton(actionsRow, {
          label: "新标签页打开",
          icon: "external-link",
          tone: "quiet",
          onClick: () => this.options.onOpenNote?.(entry.path, true),
        });
      },
      onSelectSibling: sib => {
        const nextEntry = filtered.find(e => e.path === sib.path);
        if (!nextEntry) return;
        this.selectedNotePath = nextEntry.path;
        this.readerScrollTop = 0;
        this.persistSession(true);
        this.options.onRecordHistory?.();
        this.renderSplitContent();
      },
      onMiddleClickSibling: sib => {
        this.options.onOpenNote?.(sib.path, true);
      },
      onOpenInternalPath: (destPath, newTab) => {
        const inArchive = this.entries.find(e => e.path === destPath);
        if (inArchive && !newTab) {
          this.selectedSubjectDir = inArchive.subjectDir;
          this.seriesFilter = inArchive.seriesKind;
          this.selectedNotePath = inArchive.path;
          this.readerScrollTop = 0;
          this.persistSession(true);
          this.options.onRecordHistory?.();
          this.render();
          return;
        }
        this.options.onOpenNote?.(destPath, newTab);
      },
    });
  }
}
