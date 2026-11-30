import { App, Notice, TFile, setIcon } from "obsidian";
import type { KnowledgeNodeViewModel } from "../types";
import { buildCourseLectureEntry, type CourseLectureEntry } from "../CourseArchivePolicy";
import {
  STUDY_STAGES,
  aggregateWeakConceptHotspots,
  buildDailyErrorReviewPlan,
  computeErrorReviewDecision,
  getStudyStageSpec,
  isErrorCardDue,
  isErrorCardFrontmatter,
  isStudyConceptHubExcluded,
  isStudyTrackableNote,
  normalizeStudySessionState,
  parseStudyStage,
  resolveStudyProfile,
  selectDueErrorCards,
  summarizeSubjectStudyProgress,
  toErrorCardSummary,
  type ConceptTargetRef,
  type DailyErrorReviewPlan,
  type ErrorCardConceptLinkInput,
  type ErrorCardSummary,
  type ErrorReviewDecision,
  type ErrorReviewProgression,
  type StudyProfileConfig,
  type StudySessionState,
  type StudyStageNumber,
  type SubjectStudySummary,
  type TodayErrorProgress,
  type WeakConceptHotspot,
} from "../StudyProgressPolicy";

export interface StudyStageStepperOptions {
  compact?: boolean;
  allowOptIn?: boolean;
  onChanged?: (stage: StudyStageNumber) => void;
}

/**
 * StudyProgressService encapsulates frontmatter reads/writes and shared UI controls
 * for 2028考研 4-stage mastery tracking and due error-card spaced repetition.
 */
export class StudyProgressService {
  private cachedIndexVersion = -1;
  private cachedStudyRoot = "";
  private candidateNodesCache: KnowledgeNodeViewModel[] | null = null;
  private todayErrorProgressCache: { key: string; value: TodayErrorProgress } | null = null;
  private sessionPersistTimer: number | null = null;
  private sessionDirty = false;

  constructor(private app: App, private plugin: any) {}

  invalidateCache(): void {
    this.cachedIndexVersion = -1;
    this.cachedStudyRoot = "";
    this.candidateNodesCache = null;
    this.todayErrorProgressCache = null;
  }

  getStudyProfile(): StudyProfileConfig {
    return resolveStudyProfile(this.plugin?.settings?.studyProfile);
  }

  getStudySessionState(): StudySessionState {
    const normalized = normalizeStudySessionState(this.plugin?.settings?.studySession);
    if (this.plugin?.settings) {
      this.plugin.settings.studySession = normalized;
    }
    return normalized;
  }

  updateStudySessionState(
    patch: {
      activeTab?: StudySessionState["activeTab"];
      questionBank?: Partial<StudySessionState["questionBank"]>;
      errorRecall?: Partial<StudySessionState["errorRecall"]>;
      courseArchive?: Partial<StudySessionState["courseArchive"]>;
    },
    options?: { immediate?: boolean },
  ): StudySessionState {
    const prev = this.getStudySessionState();
    const next = normalizeStudySessionState({
      activeTab: patch.activeTab ?? prev.activeTab,
      questionBank: patch.questionBank ? { ...prev.questionBank, ...patch.questionBank } : prev.questionBank,
      errorRecall: patch.errorRecall ? { ...prev.errorRecall, ...patch.errorRecall } : prev.errorRecall,
      courseArchive: patch.courseArchive ? { ...prev.courseArchive, ...patch.courseArchive } : prev.courseArchive,
    });
    if (this.plugin?.settings) {
      this.plugin.settings.studySession = next;
    }
    this.sessionDirty = true;
    if (options?.immediate) {
      this.flushStudySessionState();
    } else if (this.sessionPersistTimer === null) {
      this.sessionPersistTimer = window.setTimeout(() => {
        this.sessionPersistTimer = null;
        this.flushStudySessionState();
      }, 420);
    }
    return next;
  }

  flushStudySessionState(): void {
    if (this.sessionPersistTimer !== null) {
      window.clearTimeout(this.sessionPersistTimer);
      this.sessionPersistTimer = null;
    }
    if (!this.sessionDirty || !this.plugin?.settings) return;
    this.sessionDirty = false;
    // Persist directly to plugin data.json without touching .aetheric/config.json in Vault.
    if (typeof this.plugin.saveData === "function") {
      void this.plugin.saveData(this.plugin.settings);
    }
  }

  listCourseArchiveEntries(): CourseLectureEntry[] {
    const rootPath = this.getStudyProfile().courseArchiveRootPath;
    if (!rootPath) return [];
    const prefix = `${rootPath}/`;
    const entries: CourseLectureEntry[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (!file.path.startsWith(prefix)) continue;
      const fm = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
      const entry = buildCourseLectureEntry(file.path, rootPath, fm);
      if (entry) entries.push(entry);
    }
    return entries;
  }

  async setCourseLectureReviewStatus(path: string, status: "未看" | "已看" | "已归档"): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice(`讲义原档不存在：${path}`);
      return false;
    }
    await this.app.fileManager.processFrontMatter(file, frontmatter => {
      frontmatter.review_status = status;
      frontmatter.updated_at = new Date().toISOString();
    });
    this.invalidateCache();
    new Notice(`已将本讲标记为「${status}」`);
    return true;
  }

  private listCandidateNodes(): KnowledgeNodeViewModel[] {
    const index = this.plugin?.indexService;
    if (!index) return [];
    const profile = this.getStudyProfile();
    const version = typeof index.getVersion === "function" ? index.getVersion() : -1;
    if (
      version >= 0
      && version === this.cachedIndexVersion
      && this.cachedStudyRoot === profile.studyRootPath
      && this.candidateNodesCache
    ) {
      return this.candidateNodesCache;
    }
    const nodes: KnowledgeNodeViewModel[] = typeof index.listAllIndexedFiles === "function"
      ? index.listAllIndexedFiles()
      : index.listFilesRecursive([profile.studyRootPath]).map((file: any) => ({
          path: file.path,
          title: file.basename,
          frontmatter: file.frontmatter,
        }));
    if (version >= 0) {
      this.cachedIndexVersion = version;
      this.cachedStudyRoot = profile.studyRootPath;
      this.candidateNodesCache = nodes;
      this.todayErrorProgressCache = null;
    }
    return nodes;
  }

  getNoteFrontmatter(node: Pick<KnowledgeNodeViewModel, "path" | "frontmatter">): Record<string, unknown> {
    const abstract = this.app.vault.getAbstractFileByPath(node.path);
    if (abstract instanceof TFile) {
      const liveFm = this.app.metadataCache.getFileCache(abstract)?.frontmatter;
      if (liveFm && typeof liveFm === "object") return liveFm as Record<string, unknown>;
    }
    return node.frontmatter ?? {};
  }

  getStudyStageBadge(node: Pick<KnowledgeNodeViewModel, "path" | "frontmatter"> | null | undefined): string | null {
    if (!node) return null;
    const stage = parseStudyStage(this.getNoteFrontmatter(node));
    return getStudyStageSpec(stage)?.badge ?? null;
  }

  async setNoteStudyStage(path: string, stage: StudyStageNumber): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice(`笔记不存在：${path}`);
      return;
    }
    await this.app.fileManager.processFrontMatter(file, frontmatter => {
      frontmatter.study_stage = stage;
      frontmatter.updated_at = new Date().toISOString();
    });
    this.invalidateCache();
    const spec = getStudyStageSpec(stage);
    new Notice(`已更新通关进度：${spec?.badge ?? `阶段 ${stage}`}`);
    await new Promise(resolve => window.setTimeout(resolve, 90));
  }

  renderStudyStageStepper(
    parent: HTMLElement,
    node: KnowledgeNodeViewModel,
    options: StudyStageStepperOptions = {},
  ): HTMLElement | null {
    const frontmatter = this.getNoteFrontmatter(node);
    const currentStage = parseStudyStage(frontmatter);
    const trackable = isStudyTrackableNote(node.path, frontmatter, node.tags, this.getStudyProfile());

    if (!trackable && !options.allowOptIn) return null;

    const wrap = parent.createDiv({
      cls: `aos-study-stage-stepper ${options.compact ? "is-compact" : ""}`.trim(),
    });

    if (!trackable && options.allowOptIn) {
      const optIn = wrap.createEl("button", {
        cls: "aos-study-stage-optin",
        attr: {
          type: "button",
          title: "为当前笔记启用「听课 → 基础题 → 二刷 → 真题」四阶通关追踪",
        },
      });
      const iconSpan = optIn.createSpan({ cls: "aos-study-stage-icon" });
      setIcon(iconSpan, "graduation-cap");
      optIn.createSpan({ text: "启用四阶通关追踪" });
      optIn.addEventListener("click", () => {
        optIn.disabled = true;
        void this.setNoteStudyStage(node.path, 1)
          .then(() => {
            node.frontmatter = { ...node.frontmatter, study_stage: 1 };
            wrap.remove();
            this.renderStudyStageStepper(parent, node, { ...options, allowOptIn: false });
            options.onChanged?.(1);
          })
          .catch(error => {
            optIn.disabled = false;
            new Notice(`更新失败：${error instanceof Error ? error.message : String(error)}`);
          });
      });
      return wrap;
    }

    const header = wrap.createDiv({ cls: "aos-study-stage-header" });
    const titleSpan = header.createSpan({ cls: "aos-study-stage-title" });
    const ico = titleSpan.createSpan({ cls: "aos-study-stage-icon" });
    setIcon(ico, "graduation-cap");
    titleSpan.createSpan({ text: "四阶通关" });

    const activeSpec = getStudyStageSpec(currentStage);
    const statusLabel = header.createSpan({
      cls: `aos-study-stage-status ${currentStage ? `is-stage-${currentStage}` : "is-unset"}`,
      text: activeSpec ? activeSpec.badge : "待标定阶段",
    });

    const pills = wrap.createDiv({ cls: "aos-study-stage-pills", attr: { role: "group", "aria-label": "知识点四阶通关进度" } });
    const buttons: Array<{ stage: StudyStageNumber; el: HTMLButtonElement }> = [];
    let busy = false;

    const applyVisualState = (stage: StudyStageNumber | null): void => {
      const spec = getStudyStageSpec(stage);
      statusLabel.className = `aos-study-stage-status ${stage ? `is-stage-${stage}` : "is-unset"}`;
      statusLabel.textContent = spec ? spec.badge : "待标定阶段";
      for (const item of buttons) {
        const isCurrent = stage === item.stage;
        const isReached = stage !== null && item.stage <= stage;
        item.el.classList.toggle("is-current", isCurrent);
        item.el.classList.toggle("is-reached", isReached);
        item.el.setAttribute("aria-pressed", isCurrent ? "true" : "false");
      }
    };

    for (const spec of STUDY_STAGES) {
      const btn = pills.createEl("button", {
        cls: "aos-study-stage-pill",
        attr: {
          type: "button",
          title: `设为「阶段 ${spec.stage}/4 · ${spec.label}」`,
          "aria-label": `阶段 ${spec.stage}：${spec.label}`,
        },
      });
      btn.createSpan({ text: options.compact ? spec.shortLabel : `${spec.stage} ${spec.label}` });
      buttons.push({ stage: spec.stage, el: btn });

      btn.addEventListener("click", () => {
        if (busy) return;
        busy = true;
        applyVisualState(spec.stage);
        void this.setNoteStudyStage(node.path, spec.stage)
          .then(() => {
            node.frontmatter = { ...node.frontmatter, study_stage: spec.stage };
            options.onChanged?.(spec.stage);
          })
          .catch(error => {
            applyVisualState(currentStage);
            new Notice(`更新阶段失败：${error instanceof Error ? error.message : String(error)}`);
          })
          .finally(() => {
            busy = false;
          });
      });
    }

    applyVisualState(currentStage);
    return wrap;
  }

  private collectConceptTargetRefs(cardPath: string): ConceptTargetRef[] {
    const refs: ConceptTargetRef[] = [];
    const resolvedMap = this.app.metadataCache.resolvedLinks?.[cardPath] ?? {};
    for (const targetPath of Object.keys(resolvedMap)) {
      const targetFile = this.app.vault.getAbstractFileByPath(targetPath);
      const fm = targetFile instanceof TFile
        ? (this.app.metadataCache.getFileCache(targetFile)?.frontmatter as Record<string, unknown> | undefined)
        : undefined;
      const title = targetFile instanceof TFile
        ? targetFile.basename
        : targetPath.split("/").pop()?.replace(/\.md$/i, "") ?? targetPath;
      refs.push({ title, path: targetPath, frontmatter: fm });
    }
    const unresolvedMap = this.app.metadataCache.unresolvedLinks?.[cardPath] ?? {};
    for (const unresolvedName of Object.keys(unresolvedMap)) {
      refs.push({ title: unresolvedName, path: null });
    }
    return refs;
  }

  getAtomicConceptTargetsForCard(cardPath: string): ConceptTargetRef[] {
    const profile = this.getStudyProfile();
    return this.collectConceptTargetRefs(cardPath).filter(
      target => !isStudyConceptHubExcluded(target.path || target.title, target.frontmatter, profile),
    );
  }

  private getAtomicConceptTitlesForCard(cardPath: string): string[] {
    return this.getAtomicConceptTargetsForCard(cardPath).map(target => target.title);
  }

  getWeakConceptHotspots(todayDateStr: string, limit = 8): WeakConceptHotspot[] {
    const profile = this.getStudyProfile();
    const nodes = this.listCandidateNodes();
    const records: ErrorCardConceptLinkInput[] = [];
    for (const node of nodes) {
      const fm = this.getNoteFrontmatter(node);
      if (!isErrorCardFrontmatter(fm, node.path)) continue;
      records.push({
        cardPath: node.path,
        subject: typeof fm.subject === "string" && fm.subject.trim() ? fm.subject.trim() : "未分科",
        masteryStatus: typeof fm.mastery_status === "string" && fm.mastery_status.trim() ? fm.mastery_status.trim() : "待二刷",
        isDue: isErrorCardDue(fm, todayDateStr, node.path),
        targets: this.collectConceptTargetRefs(node.path),
      });
    }
    return aggregateWeakConceptHotspots(records, limit, profile);
  }

  getAllDueErrorCards(todayDateStr: string): ErrorCardSummary[] {
    const enriched = this.listCandidateNodes().map(node => ({
      ...node,
      frontmatter: this.getNoteFrontmatter(node),
    }));
    return selectDueErrorCards(enriched, todayDateStr, path => this.getAtomicConceptTitlesForCard(path));
  }

  getDailyErrorReviewPlan(todayDateStr: string): DailyErrorReviewPlan {
    const profile = this.getStudyProfile();
    const enriched = this.listCandidateNodes().map(node => ({
      ...node,
      frontmatter: this.getNoteFrontmatter(node),
    }));
    return buildDailyErrorReviewPlan(
      enriched,
      todayDateStr,
      profile,
      path => this.getAtomicConceptTitlesForCard(path),
    );
  }

  getDueErrorCards(todayDateStr: string): ErrorCardSummary[] {
    return this.getDailyErrorReviewPlan(todayDateStr).todayBatch;
  }

  getAllErrorCards(todayDateStr: string): ErrorCardSummary[] {
    return this.listCandidateNodes()
      .filter(node => isErrorCardFrontmatter(this.getNoteFrontmatter(node), node.path))
      .map(node =>
        toErrorCardSummary(
          { ...node, frontmatter: this.getNoteFrontmatter(node) },
          todayDateStr,
          this.getAtomicConceptTitlesForCard(node.path),
        ),
      );
  }

  getSubjectStudySummaries(): SubjectStudySummary[] {
    const profile = this.getStudyProfile();
    const nodes = this.listCandidateNodes().map(node => ({
      path: node.path,
      frontmatter: this.getNoteFrontmatter(node),
    }));
    return summarizeSubjectStudyProgress(nodes, profile.studyRootPath);
  }

  getTodayErrorProgress(todayDateStr: string): TodayErrorProgress {
    const index = this.plugin?.indexService;
    const version = index && typeof index.getVersion === "function" ? index.getVersion() : -1;
    const profile = this.getStudyProfile();
    const cacheKey = `${version}::${todayDateStr}::${profile.studyRootPath}::${profile.errorCardsRootPath}::${profile.dailyErrorReviewLimit}::${profile.maxErrorCardsPerConceptPerDay}`;
    if (version >= 0 && this.todayErrorProgressCache?.key === cacheKey) {
      return this.todayErrorProgressCache.value;
    }
    const plan = this.getDailyErrorReviewPlan(todayDateStr);
    const progress: TodayErrorProgress = {
      clearedCount: plan.clearedTodayCount,
      dueCount: plan.todayBatch.length,
      totalCount: plan.clearedTodayCount + plan.todayBatch.length,
      totalBacklogCount: plan.totalDueCount,
    };
    if (version >= 0) {
      this.todayErrorProgressCache = { key: cacheKey, value: progress };
    }
    return progress;
  }

  async toggleErrorCardChecklistItem(path: string, itemText: string, checked: boolean): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return false;
    let updated = false;
    await this.app.vault.process(file, content => {
      const lines = content.split(/\r?\n/);
      const eol = content.includes("\r\n") ? "\r\n" : "\n";
      const nextLines = lines.map(line => {
        if (updated) return line;
        const m = line.match(/^(\s*[-*+]\s+\[)([ xX])(\]\s+)(.+)$/);
        if (m && m[4].trim() === itemText.trim()) {
          updated = true;
          return `${m[1]}${checked ? "x" : " "}${m[3]}${m[4]}`;
        }
        return line;
      });
      return updated ? nextLines.join(eol) : content;
    });
    if (updated) this.invalidateCache();
    return updated;
  }

  async advanceErrorCardReview(path: string, todayDateStr: string): Promise<void> {
    await this.applyErrorCardReviewDecision(path, todayDateStr, "normal");
  }

  async applyErrorCardReviewDecision(
    path: string,
    todayDateStr: string,
    decision: ErrorReviewDecision,
  ): Promise<ErrorReviewProgression | null> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice(`错题笔记不存在：${path}`);
      return null;
    }
    const cacheFm = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
    const progression = computeErrorReviewDecision(cacheFm, todayDateStr, decision, this.getStudyProfile());
    await this.app.fileManager.processFrontMatter(file, frontmatter => {
      frontmatter.review_count = progression.review_count;
      frontmatter.mastery_status = progression.mastery_status;
      frontmatter.last_reviewed = progression.last_reviewed;
      if (progression.next_review) {
        frontmatter.next_review = progression.next_review;
      } else {
        delete frontmatter.next_review;
      }
      frontmatter.updated_at = new Date().toISOString();
    });
    this.invalidateCache();
    if (decision === "again") {
      new Notice(`已记为「再卡一次」：阶段已重置，排期明天 (${progression.next_review}) 再刷`);
    } else if (decision === "mastered") {
      new Notice(`已秒杀！错题标为「已掌握」（累计复盘 ${progression.review_count} 次）`);
    } else if (progression.next_review) {
      new Notice(`已完成本轮复盘：下次复习 ${progression.next_review} (+${progression.interval_days}天 · ${progression.mastery_status})`);
    } else {
      new Notice(`错题已标记为「已掌握」（累计复盘 ${progression.review_count} 次）`);
    }
    await new Promise(resolve => window.setTimeout(resolve, 110));
    return progression;
  }
}
