import {
  App,
  Notice,
  TFile,
  normalizePath,
  setIcon,
} from "obsidian";
import type { KnowledgeNodeViewModel } from "../types";
import type { HamasxiangRefinementReceipt } from "../HamasxiangAdapter";
import { buildInspirationDecision } from "../InspirationDecisionPolicy";
import { ensureVaultFolder } from "../VaultFsUtils";
import { attachHorizontalDragScroll } from "../ui/DragScrollHelper";
import { attachMiddleClickOpen } from "../ui/AosUI";
import { InspirationRecycleService } from "../services/InspirationRecycleService";
import {
  buildInspirationPrompt as formatInspirationPrompt,
  collectInspirationMedia,
  getFrontmatterText,
  getFrontmatterValue,
  getInspirationCapturedTime,
  getInspirationDate,
  getInspirationDisplayTitle,
  getInspirationFreshness,
  getInspirationSourceUrl,
  getInspirationStatus,
  getInspirationSummary,
  getInspirationValue,
  normalizeInspirationMediaRef as parseInspirationMediaRef,
  resolveInspirationMediaSrc as resolveVaultInspirationMediaSrc,
  type InspirationMediaRef,
  type InspirationMediaViewModel,
} from "../InspirationMetadata";
import {
  buildInspirationRefinementProjection,
  copyInspirationRefinementFields,
  inspirationRefinementTerminalStatus,
  isCompletedInspirationRefinement,
  isTerminalInspirationRefinement,
  pickInspirationRefinementFields,
} from "../InspirationRefinementState";
import {
  captureIdeaIdentity,
  hasExplicitInspirationOptIn,
  inferInspirationAreaId,
  isInspirationEvidence,
  isScheduledWatcherCapture,
  passesScheduledWatcherValueGate,
  shouldAutoProjectCaptureToInspiration,
} from "../InspirationRailPolicy";
import {
  BatchPermanentDeleteModal,
  PermanentDeletionPreflight,
  PermanentNoteDeleteModal,
} from "./InspirationModals";

export type { InspirationMediaRef, InspirationMediaViewModel };

export const INBOX_ROOT_PATH = "00_松果池（收件箱）";
export const INSPIRATION_INBOX_PATH = `${INBOX_ROOT_PATH}/微信想法`;
export const INSPIRATION_RECYCLE_BIN_PATH = `${INBOX_ROOT_PATH}/00_残卷回收站`;

export const INBOX_SOURCE_LABELS: Record<string, { id: string; label: string; icon: string }> = {
  "B站": { id: "bilibili", label: "B站", icon: "video" },
  "抖音": { id: "douyin", label: "抖音", icon: "music-2" },
  "小红书": { id: "xiaohongshu", label: "小红书", icon: "book-heart" },
  "X情报": { id: "x", label: "X / 推特", icon: "radar" },
  "微信想法": { id: "weixin", label: "微信想法", icon: "message-circle" },
  "GitHub": { id: "github", label: "GitHub", icon: "github" },
  "大众点评": { id: "dianping", label: "大众点评", icon: "map-pin" },
  "其他": { id: "other", label: "其他网页", icon: "globe-2" },
};

export interface InspirationPageContext {
  openNode: (file: KnowledgeNodeViewModel, options?: { newTab?: boolean }) => Promise<void>;
  openFileByPath: (path: string, options?: { newTab?: boolean }) => void;
  selectFolder: (folderPath: string) => void;
  renderMain: () => void;
  renderModeRail: () => void;
  renderNavigator: () => void;
  renderContext: () => void;
  recordHistoryState: (pushHistory?: boolean) => void;
  openGlobalAgentDock: (prompt?: string, file?: KnowledgeNodeViewModel | null) => Promise<boolean>;
  openScheduleCreateModal: (options: { title: string; date: string; scheduled: boolean; sourceNotePath: string }) => void;
  metric: (parent: HTMLElement, label: string, value: string, detail: string) => HTMLElement;
  getSelectedNode: () => KnowledgeNodeViewModel | null;
  setSelectedNode: (node: KnowledgeNodeViewModel | null) => void;
}

/**
 * InspirationPage: Decoupled inspiration rails, candidate triage, and recycle bin governance.
 * Adheres to AOS-19 frontend decoupling and lifecycle standards.
 */
export class InspirationPage {
  readonly id = "inspiration";
  private containerEl: HTMLElement | null = null;
  public inspirationRecycleOpen = false;
  public radarRailExpanded = false;
  private batchSelectionMode = false;
  private selectedPaths = new Set<string>();
  private batchBarCountEl: HTMLElement | null = null;
  private batchBarSubmitEl: HTMLButtonElement | null = null;
  private recycleSelectedPaths = new Set<string>();
  private recycleBarCountEl: HTMLElement | null = null;
  private recycleBatchRestoreEl: HTMLButtonElement | null = null;
  private recycleBatchDeleteEl: HTMLButtonElement | null = null;
  public readonly attachInFlight = new Set<string>();
  private readonly refinementSyncInFlight = new Set<string>();
  private readonly recycleService: InspirationRecycleService;

  constructor(
    private app: App,
    private plugin: any,
    private context: InspirationPageContext,
  ) {
    this.recycleService = new InspirationRecycleService({
      app: this.app,
      plugin: this.plugin,
      getInboxRoot: () => this.inboxRoot,
      getRecycleBinRoot: () => this.recycleBinRoot,
      getSelectedNodePath: () => this.context.getSelectedNode()?.path ?? null,
      clearSelectedNode: () => this.context.setSelectedNode(null),
      refreshAfterChange: () => {
        this.context.renderNavigator();
        this.context.renderMain();
        this.context.renderContext();
      },
    });
  }

  mount(container: HTMLElement): void {
    this.containerEl = container;
    this.render(container);
  }

  unmount(): void {
    this.containerEl = null;
  }

  get isRecycleOpen(): boolean {
    return this.inspirationRecycleOpen;
  }

  set isRecycleOpen(value: boolean) {
    this.inspirationRecycleOpen = value;
  }

  get inboxRoot(): string {
    return this.plugin.pathResolver?.getInboxRoot() ?? INBOX_ROOT_PATH;
  }

  get recycleBinRoot(): string {
    return this.plugin.pathResolver?.getRecycleBinRoot() ?? INSPIRATION_RECYCLE_BIN_PATH;
  }

  get inspirationInbox(): string {
    return this.plugin.pathResolver?.getInspirationInbox() ?? INSPIRATION_INBOX_PATH;
  }

  openRecycleBin(): void {
    this.inspirationRecycleOpen = true;
    const activeModule = this.plugin.store.getSnapshot().activeModule;
    if (activeModule !== "inspiration") this.plugin.store.patch({ activeModule: "inspiration" });
    this.context.renderModeRail();
    this.context.renderMain();
    this.context.renderContext();
    this.plugin.logBus.append("info", "inspiration.recycle", "打开工作台回收站与归档浏览页");
    this.context.recordHistoryState(true);
  }

  getInspirationFiles(includeArchived = false): KnowledgeNodeViewModel[] {
    return this.plugin.indexService
      .listFiles(this.inboxRoot)
      .filter((file: KnowledgeNodeViewModel) => file.extension.toLowerCase() === "md")
      .filter((file: KnowledgeNodeViewModel) => !this.isInspirationRecycleBinPath(file.path))
      .filter((file: KnowledgeNodeViewModel) => this.isInspirationCard(file))
      .filter((file: KnowledgeNodeViewModel) => includeArchived || !isInspirationEvidence(file.frontmatter))
      .filter((file: KnowledgeNodeViewModel) => includeArchived || this.frontmatterText(file, "status") !== "archived")
      .sort((a: KnowledgeNodeViewModel, b: KnowledgeNodeViewModel) => b.mtime - a.mtime);
  }

  isInspirationRecycleBinPath(path: string): boolean {
    return this.recycleService.isRecycleBinPath(path);
  }

  getInspirationRecycleFiles(): KnowledgeNodeViewModel[] {
    return this.plugin.indexService
      .listFiles(this.recycleBinRoot)
      .filter((file: KnowledgeNodeViewModel) => file.extension.toLowerCase() === "md")
      .sort((a: KnowledgeNodeViewModel, b: KnowledgeNodeViewModel) => b.mtime - a.mtime);
  }

  knownBacklinkPaths(file: TFile): string[] {
    return this.recycleService.knownBacklinkPaths(file);
  }

  permanentDeletionPreflight(file: TFile): PermanentDeletionPreflight {
    return this.recycleService.permanentDeletionPreflight(file);
  }

  isInspirationCard(file: KnowledgeNodeViewModel): boolean {
    const type = this.frontmatterText(file, "type").toLowerCase();
    const rail = this.frontmatterText(file, "rail").toLowerCase();
    const tags = Array.isArray(file.frontmatter.tags)
      ? file.frontmatter.tags.filter(value => typeof value === "string").map(value => value.toLowerCase())
      : [];
    if (isScheduledWatcherCapture(file.frontmatter)) {
      return hasExplicitInspirationOptIn(file.frontmatter);
    }
    return type === "inspiration_card"
      || rail === "inspiration"
      || rail === "灵感"
      || this.inboxSource(file).id === "weixin"
      || tags.some(tag => tag === "灵感" || tag === "inspiration" || tag === "灵感卡");
  }

  inboxSource(file: KnowledgeNodeViewModel): { id: string; label: string; icon: string } {
    const prefix = `${this.inboxRoot}/`;
    const relative = file.path.startsWith(prefix) ? file.path.slice(prefix.length) : "";
    const folder = relative.split("/").filter(Boolean)[0] ?? "";
    return INBOX_SOURCE_LABELS[folder] ?? { id: "other", label: folder || "其他网页", icon: "globe-2" };
  }

  getInboxCaptureCandidates(): KnowledgeNodeViewModel[] {
    return this.plugin.indexService
      .listFiles(this.inboxRoot)
      .filter((file: KnowledgeNodeViewModel) => file.extension.toLowerCase() === "md")
      .filter((file: KnowledgeNodeViewModel) => !this.isInspirationCard(file))
      .filter((file: KnowledgeNodeViewModel) => !isInspirationEvidence(file.frontmatter))
      .filter((file: KnowledgeNodeViewModel) => shouldAutoProjectCaptureToInspiration(file.frontmatter))
      .filter((file: KnowledgeNodeViewModel) => this.frontmatterText(file, "status") !== "archived")
      .filter((file: KnowledgeNodeViewModel) => {
        const prefix = `${this.inboxRoot}/`;
        const relative = file.path.startsWith(prefix) ? file.path.slice(prefix.length) : "";
        const parts = relative.split("/").filter(Boolean);
        return parts.length >= 2 && !this.isInspirationRecycleBinPath(file.path);
      })
      .sort((a: KnowledgeNodeViewModel, b: KnowledgeNodeViewModel) => b.mtime - a.mtime);
  }

  getHighValueRadarSignals(): KnowledgeNodeViewModel[] {
    return this.plugin.indexService
      .listFiles(this.inboxRoot)
      .filter((file: KnowledgeNodeViewModel) => file.extension.toLowerCase() === "md")
      .filter((file: KnowledgeNodeViewModel) => isScheduledWatcherCapture(file.frontmatter))
      .filter((file: KnowledgeNodeViewModel) => !hasExplicitInspirationOptIn(file.frontmatter))
      .filter((file: KnowledgeNodeViewModel) => passesScheduledWatcherValueGate(file.frontmatter))
      .filter((file: KnowledgeNodeViewModel) => this.frontmatterText(file, "status") !== "archived")
      .sort((a: KnowledgeNodeViewModel, b: KnowledgeNodeViewModel) => b.mtime - a.mtime);
  }

  inspirationIdentity(file: KnowledgeNodeViewModel): string {
    const ideaIdentity = captureIdeaIdentity(file.frontmatter);
    if (ideaIdentity) return ideaIdentity;
    const platform = this.frontmatterText(file, "source_platform").toLowerCase() || this.inboxSource(file).id;
    const sourceId = this.frontmatterText(file, "source_id")
      || this.frontmatterText(file, "tweet_id")
      || this.frontmatterText(file, "note_id")
      || this.frontmatterText(file, "video_id");
    if (sourceId) return `source:${platform}:${sourceId.toLowerCase()}`;

    const sourceUrl = this.inspirationSourceUrl(file);
    if (sourceUrl) {
      try {
        const parsed = new URL(sourceUrl);
        const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
        const statusId = parsed.pathname.match(/\/(?:i\/web\/)?status\/(\d+)/u)?.[1];
        if (statusId && ["x.com", "twitter.com", "mobile.twitter.com"].includes(host)) {
          return `source:x:${statusId}`;
        }
        const pathname = parsed.pathname.replace(/\/+$/u, "") || "/";
        return `url:${host}${pathname}`;
      } catch {
        return `url:${sourceUrl.trim().toLowerCase()}`;
      }
    }

    const captureId = this.frontmatterText(file, "capture_id")
      || this.frontmatterText(file, "capture_request_id");
    if (captureId) return `capture:${captureId.toLowerCase()}`;
    return `path:${file.path.toLowerCase()}`;
  }

  dedupeInspirationFiles(files: KnowledgeNodeViewModel[]): KnowledgeNodeViewModel[] {
    const byIdentity = new Map<string, KnowledgeNodeViewModel>();
    for (const file of files) {
      const identity = this.inspirationIdentity(file);
      const existing = byIdentity.get(identity);
      if (!existing) {
        byIdentity.set(identity, file);
        continue;
      }
      const fileIsExplicit = this.isInspirationCard(file);
      const existingIsExplicit = this.isInspirationCard(existing);
      const priority = (item: KnowledgeNodeViewModel): number =>
        item.frontmatter.record_role === "primary" ? 2 : isInspirationEvidence(item.frontmatter) ? -1 : 0;
      if (priority(file) > priority(existing)
        || (priority(file) === priority(existing) && ((fileIsExplicit && !existingIsExplicit)
          || (fileIsExplicit === existingIsExplicit && file.mtime > existing.mtime)))) {
        byIdentity.set(identity, file);
      }
    }
    return [...byIdentity.values()].sort((a, b) => this.inspirationCapturedTime(b) - this.inspirationCapturedTime(a));
  }

  getRailFiles(): KnowledgeNodeViewModel[] {
    const explicitCards = this.getInspirationFiles();
    const recentCandidates = this.dedupeInspirationFiles(this.getInboxCaptureCandidates());
    const allRadarSignals = this.getHighValueRadarSignals();
    const radarSignals = this.radarRailExpanded ? allRadarSignals : allRadarSignals.slice(0, 12);
    return this.dedupeInspirationFiles([...explicitCards, ...recentCandidates, ...radarSignals]);
  }

  async promoteInboxCandidate(file: KnowledgeNodeViewModel): Promise<void> {
    const abstract = this.app.vault.getAbstractFileByPath(file.path);
    if (!(abstract instanceof TFile)) {
      new Notice(`收件箱笔记不存在：${file.path}`);
      return;
    }
    const source = this.inboxSource(file);
    const area = this.inspirationArea(file);
    await this.app.fileManager.processFrontMatter(abstract, frontmatter => {
      frontmatter.contract_version = frontmatter.contract_version || "aos-capture/v1";
      frontmatter.type = "inspiration_card";
      frontmatter.rail = "inspiration";
      frontmatter.inbox_channel = frontmatter.inbox_channel || (source.id === "weixin" ? "weixin_hermes" : source.id === "x" ? "x_watch" : "local_capture");
      frontmatter.source_platform = frontmatter.source_platform || (source.id === "bilibili" ? "bilibili" : source.id === "douyin" ? "douyin" : source.id === "xiaohongshu" ? "xiaohongshu" : source.id === "x" ? "x" : source.id === "weixin" ? "weixin" : "manual");
      frontmatter.source_url = frontmatter.source_url || this.inspirationSourceUrl(file) || null;
      frontmatter.source_note_path = frontmatter.source_note_path || file.path;
      frontmatter.capture_id = frontmatter.capture_id || null;
      frontmatter.capture_request_id = frontmatter.capture_request_id || null;
      frontmatter.evidence_level = frontmatter.evidence_level || null;
      frontmatter.area = frontmatter.area || area.id;
      frontmatter.value_score = frontmatter.value_score ?? null;
      frontmatter.freshness = frontmatter.freshness || "warm";
      frontmatter.next_action = frontmatter.next_action || "review";
      frontmatter.derived_note_path = frontmatter.derived_note_path || null;
      frontmatter.agent_status = frontmatter.agent_status || "idle";
      frontmatter.refinement_status = frontmatter.refinement_status
        || (frontmatter.derived_note_path ? "refined" : frontmatter.status === "refining" ? "refining" : "idle");
      frontmatter.plan_link_status = frontmatter.plan_link_status
        || (frontmatter.status === "scheduled" ? "linked" : "unlinked");
      frontmatter.status = ["captured", "candidate", "refining", "refined", "scheduled", "archived"].includes(frontmatter.status)
        ? frontmatter.status
        : "candidate";
      frontmatter.captured_at = frontmatter.captured_at || frontmatter.created_at || frontmatter.date || new Date(file.mtime).toISOString();
      const tags = Array.isArray(frontmatter.tags) ? frontmatter.tags.filter((value: unknown) => typeof value === "string") : [];
      if (!tags.some((tag: string) => tag === "灵感")) tags.push("灵感");
      frontmatter.tags = tags;
    });
    new Notice(`已将${source.label}素材挂入${area.label}`);
    await new Promise(resolve => window.setTimeout(resolve, 120));
    this.context.renderMain();
  }

  private async refreshWorkbenchIndexAndView(button: HTMLButtonElement, label: string): Promise<void> {
    if (button.disabled) return;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try {
      await Promise.all([
        this.plugin.indexService?.build?.(),
        Promise.resolve(this.plugin.hamasxiangAdapter?.refresh?.(true)).catch(() => undefined),
      ]);
      this.context.renderMain();
      new Notice(`${label}已刷新（索引 ${this.plugin.indexService?.getFileCount?.() ?? ""} 节点）`);
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        button.removeAttribute("aria-busy");
      }
    }
  }

  async updateInspirationStatus(
    file: KnowledgeNodeViewModel,
    status: "captured" | "candidate" | "refining" | "refined" | "scheduled" | "archived",
  ): Promise<void> {
    const abstract = this.app.vault.getAbstractFileByPath(file.path);
    if (!(abstract instanceof TFile)) {
      new Notice(`灵感笔记不存在：${file.path}`);
      return;
    }
    await this.app.fileManager.processFrontMatter(abstract, frontmatter => {
      frontmatter.type = frontmatter.type || "inspiration_card";
      const completedRefinement = isCompletedInspirationRefinement(frontmatter);
      frontmatter.status = status === "candidate" && completedRefinement ? "refined" : status;
      if (status === "refined" || completedRefinement) frontmatter.refinement_status = "refined";
      if (status === "scheduled") frontmatter.plan_link_status = "linked";
      else if (status === "candidate") frontmatter.plan_link_status = "unlinked";
      if (!completedRefinement || status === "archived") {
        frontmatter.next_action = status === "archived" ? "archive" : status === "scheduled" ? "execute" : "review";
      }
      frontmatter.updated_at = new Date().toISOString();
    });
    new Notice(status === "archived" ? `已归档灵感：${file.title}` : `已更新灵感状态：${file.title}`);
    this.context.renderMain();
  }

  openInspirationRecycleModal(file: KnowledgeNodeViewModel): void {
    if (this.isInspirationRecycleBinPath(file.path)) {
      new Notice("这条笔记已在工作台回收站中。");
      return;
    }
    void this.moveInspirationToRecycleBin(file);
  }

  async moveInspirationToRecycleBin(node: KnowledgeNodeViewModel): Promise<void> {
    await this.recycleService.moveToRecycleBin(node);
  }

  private updateBatchSelectionUI(): void {
    const count = this.selectedPaths.size;
    if (this.batchBarCountEl?.isConnected) {
      this.batchBarCountEl.textContent = `已选 ${count} 张`;
    }
    if (this.batchBarSubmitEl?.isConnected) {
      this.batchBarSubmitEl.disabled = count === 0;
      const label = this.batchBarSubmitEl.querySelector<HTMLElement>(".aos-inspiration-button-label");
      if (label) label.textContent = count > 0 ? `移入回收站 (${count})` : "移入回收站";
    }
  }

  private toggleCardSelection(file: KnowledgeNodeViewModel, card: HTMLElement, checkboxEl: HTMLElement | null): void {
    const nextSelected = !this.selectedPaths.has(file.path);
    if (nextSelected) this.selectedPaths.add(file.path);
    else this.selectedPaths.delete(file.path);
    card.toggleClass("is-selected", nextSelected);
    card.setAttribute("aria-pressed", nextSelected ? "true" : "false");
    if (checkboxEl) {
      checkboxEl.toggleClass("is-checked", nextSelected);
      checkboxEl.empty();
      if (nextSelected) setIcon(checkboxEl, "check");
    }
    this.updateBatchSelectionUI();
  }

  async moveSelectedToRecycleBin(railFiles: KnowledgeNodeViewModel[]): Promise<void> {
    const targets = railFiles.filter(file => this.selectedPaths.has(file.path));
    if (targets.length === 0) {
      new Notice("请先勾选要移入回收站的卡片");
      return;
    }
    const { moved } = await this.recycleService.moveManyToRecycleBin(targets);
    if (moved > 0) {
      this.selectedPaths.clear();
      if (railFiles.length === moved) this.batchSelectionMode = false;
    }
  }

  async restoreInspirationFromRecycleBin(node: KnowledgeNodeViewModel): Promise<void> {
    await this.recycleService.restoreFromRecycleBin(node);
  }

  openPermanentDeleteModal(node: KnowledgeNodeViewModel): void {
    if (!this.isInspirationRecycleBinPath(node.path)) {
      new Notice("彻底删除只允许在工作台回收站内进行。");
      return;
    }
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) {
      new Notice("回收站笔记已不存在，请刷新后重试。");
      return;
    }
    const preflight = this.permanentDeletionPreflight(file);
    new PermanentNoteDeleteModal(this.app, node.title, preflight, attachmentPaths => this.permanentlyDeleteInspiration(node, attachmentPaths)).open();
  }

  async permanentlyDeleteInspiration(node: KnowledgeNodeViewModel, requestedAttachmentPaths: readonly string[]): Promise<void> {
    await this.recycleService.permanentlyDelete(node, requestedAttachmentPaths);
  }

  async submitInspirationRefinement(file: KnowledgeNodeViewModel): Promise<boolean> {
    const declaredSourcePath = this.frontmatterText(file, "source_note_path").trim();
    const sourceNotePath = normalizePath(declaredSourcePath || file.path);
    const sourceNote = this.app.vault.getAbstractFileByPath(sourceNotePath);
    if (!(sourceNote instanceof TFile)) {
      const message = `来源笔记不存在：${sourceNotePath}`;
      this.plugin.logBus.append("error", "agent.refinement", message);
      new Notice(`无法整理：${message}`);
      return false;
    }

    let receipt: HamasxiangRefinementReceipt;
    try {
      receipt = await this.plugin.hamasxiangAdapter.submitRefinement(sourceNotePath);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.plugin.logBus.append("error", "agent.refinement", `${sourceNotePath} · ${message}`);
      new Notice(`整理未提交：${message}`, 5500);
      return false;
    }

    const submittedAt = new Date(receipt.submittedAt).toISOString();
    const queuedFields: Record<string, unknown> = {
      agent_status: "agent_sent",
      refinement_status: "refining",
      refinement_protocol: receipt.protocolVersion,
      refinement_job_id: receipt.jobId,
      refinement_request_id: receipt.requestId,
      refinement_submitted_at: submittedAt,
      agent_updated_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    let sourceAlreadyRefined = false;
    let sourceTerminalForReceipt = false;
    let sourceTerminalStatus = "";
    const sourceState: Record<string, unknown> = {};
    try {
      await this.app.fileManager.processFrontMatter(sourceNote, frontmatter => {
        sourceAlreadyRefined = isCompletedInspirationRefinement(frontmatter);
        sourceTerminalStatus = inspirationRefinementTerminalStatus(frontmatter) ?? "";
        const sameTerminalReceipt = Boolean(sourceTerminalStatus)
          && frontmatter.refinement_job_id === receipt.jobId
          && frontmatter.refinement_request_id === receipt.requestId;
        sourceTerminalForReceipt = sourceAlreadyRefined || sameTerminalReceipt;
        if (!sourceTerminalForReceipt) {
          copyInspirationRefinementFields(frontmatter, queuedFields);
          if (frontmatter.status !== "scheduled" && frontmatter.status !== "archived") {
            frontmatter.status = "refining";
          }
        }
        Object.assign(sourceState, pickInspirationRefinementFields(frontmatter));
      });

      const cardNote = normalizePath(file.path) === sourceNotePath
        ? sourceNote
        : this.app.vault.getAbstractFileByPath(normalizePath(file.path));
      if (cardNote instanceof TFile && cardNote.path !== sourceNote.path) {
        await this.app.fileManager.processFrontMatter(cardNote, frontmatter => {
          if (isCompletedInspirationRefinement(frontmatter)) return;
          frontmatter.source_note_path = sourceNotePath;
          copyInspirationRefinementFields(frontmatter, sourceTerminalForReceipt ? sourceState : queuedFields);
          if (!sourceTerminalForReceipt && frontmatter.status !== "scheduled" && frontmatter.status !== "archived") {
            frontmatter.status = "refining";
          }
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.plugin.logBus.append(
        "error",
        "agent.refinement",
        `任务 ${receipt.jobId} 已入队，但来源笔记状态回写失败：${message}`,
      );
      new Notice(`整理任务已入队，但卡片状态回写失败：${message}`, 6000);
      return true;
    }

    this.plugin.logBus.append("success", "agent.refinement", `${sourceNotePath} → ${receipt.jobId}`);
    new Notice(
      sourceAlreadyRefined
        ? `整理成稿已存在：「${this.inspirationDisplayTitle(file)}」`
        : sourceTerminalForReceipt
        ? `整理未完成（${sourceTerminalStatus === "interrupted" ? "已中断" : sourceTerminalStatus === "blocked" ? "受阻" : "失败"}）：「${this.inspirationDisplayTitle(file)}」`
        : `已进入整理队列：「${this.inspirationDisplayTitle(file)}」`,
      4200,
    );
    await new Promise(resolve => window.setTimeout(resolve, 120));
    this.context.renderMain();
    return true;
  }

  refinementSourceState(file: KnowledgeNodeViewModel): { sourcePath: string; frontmatter: Record<string, unknown> } | null {
    const declaredSourcePath = this.frontmatterText(file, "source_note_path").trim();
    if (!declaredSourcePath) return null;
    const sourcePath = normalizePath(declaredSourcePath);
    if (!sourcePath || sourcePath === normalizePath(file.path)) return null;
    const source = this.app.vault.getAbstractFileByPath(sourcePath);
    if (!(source instanceof TFile)) return null;
    const sourceFrontmatter = this.app.metadataCache.getFileCache(source)?.frontmatter;
    if (!sourceFrontmatter || !isTerminalInspirationRefinement(sourceFrontmatter)) return null;
    return { sourcePath, frontmatter: sourceFrontmatter };
  }

  syncRefinementStateToIndexCard(
    file: KnowledgeNodeViewModel,
    sourcePath: string,
    fields: Record<string, unknown>,
  ): void {
    const cardPath = normalizePath(file.path);
    if (!cardPath || cardPath === sourcePath || this.refinementSyncInFlight.has(cardPath)) return;
    const cachedProjection = buildInspirationRefinementProjection(file.frontmatter, fields);
    if (!cachedProjection.syncFields) return;
    const card = this.app.vault.getAbstractFileByPath(cardPath);
    if (!(card instanceof TFile)) return;
    this.refinementSyncInFlight.add(cardPath);
    void this.app.fileManager.processFrontMatter(card, frontmatter => {
      const projection = buildInspirationRefinementProjection(frontmatter, fields);
      if (!projection.syncFields) return;
      frontmatter.source_note_path = sourcePath;
      copyInspirationRefinementFields(frontmatter, projection.syncFields);
    }).catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      this.plugin.logBus.append("warn", "agent.refinement", `索引卡终态同步失败：${cardPath} · ${message}`);
    }).finally(() => {
      this.refinementSyncInFlight.delete(cardPath);
    });
  }

  frontmatterText(file: KnowledgeNodeViewModel, key: string): string {
    return getFrontmatterText(file, key);
  }

  frontmatterValue(file: KnowledgeNodeViewModel, key: string): unknown {
    return getFrontmatterValue(file, key);
  }

  normalizeInspirationMediaRef(value: unknown): InspirationMediaRef | null {
    return parseInspirationMediaRef(value);
  }

  inspirationMedia(file: KnowledgeNodeViewModel): InspirationMediaViewModel {
    return collectInspirationMedia(this.app, file);
  }

  resolveInspirationMediaSrc(file: KnowledgeNodeViewModel, ref: InspirationMediaRef): string | null {
    return resolveVaultInspirationMediaSrc(this.app, file, ref);
  }

  inspirationSourceUrl(file: KnowledgeNodeViewModel): string {
    return getInspirationSourceUrl(file);
  }

  inspirationStatus(file: KnowledgeNodeViewModel): { label: string; className: string } {
    return getInspirationStatus(file);
  }

  inspirationCapturedTime(file: KnowledgeNodeViewModel): number {
    return getInspirationCapturedTime(file);
  }

  inspirationDate(file: KnowledgeNodeViewModel): string {
    return getInspirationDate(file);
  }

  inspirationArea(file: KnowledgeNodeViewModel): { id: string; label: string; icon: string } {
    const area = inferInspirationAreaId(file.frontmatter, file.path, file.title);
    const labels = {
      radar: { id: "radar", label: "信息雷达轨", icon: "radar" },
      life: { id: "life", label: "生活轨", icon: "leaf" },
      knowledge: { id: "knowledge", label: "知识轨", icon: "book-open" },
      project: { id: "project", label: "项目轨", icon: "layers" },
      inbox: { id: "inbox", label: "待分区轨", icon: "inbox" },
    } as const;
    return labels[area];
  }

  inspirationFreshness(file: KnowledgeNodeViewModel): { label: string; className: string } {
    return getInspirationFreshness(file);
  }

  inspirationValue(file: KnowledgeNodeViewModel): string {
    return getInspirationValue(file);
  }

  inspirationSummary(file: KnowledgeNodeViewModel): string {
    return getInspirationSummary(file);
  }

  inspirationDisplayTitle(file: KnowledgeNodeViewModel): string {
    return getInspirationDisplayTitle(file);
  }

  private appendInspirationActionContent(target: HTMLElement, label: string, icon: string): void {
    const iconSlot = target.createSpan({ cls: "aos-inspiration-button-icon" });
    iconSlot.setAttribute("aria-hidden", "true");
    setIcon(iconSlot, icon);
    target.createSpan({ cls: "aos-inspiration-button-label", text: label });
  }

  private createWorkbenchActionButton(
    parent: HTMLElement,
    label: string,
    icon: string,
    cls = "",
    title = label,
  ): HTMLButtonElement {
    const button = parent.createEl("button", {
      cls: `aos-workbench-action ${cls}`.trim(),
      attr: { type: "button", title, "aria-label": title },
    });
    const iconSlot = button.createSpan({ cls: "aos-workbench-action-icon" });
    iconSlot.setAttribute("aria-hidden", "true");
    setIcon(iconSlot, icon);
    button.createSpan({ cls: "aos-workbench-action-label", text: label });
    return button;
  }

  private renderInspirationCard(track: HTMLDivElement, file: KnowledgeNodeViewModel): void {
    const card = track.createDiv({ cls: "aos-inspiration-card" });
    const sourceRefinement = this.refinementSourceState(file);
    const refinementProjection = sourceRefinement
      ? buildInspirationRefinementProjection(file.frontmatter, sourceRefinement.frontmatter)
      : null;
    if (sourceRefinement && refinementProjection?.syncFields) {
      this.syncRefinementStateToIndexCard(file, sourceRefinement.sourcePath, sourceRefinement.frontmatter);
    }
    const effectiveFile = refinementProjection
      ? {
          ...file,
          frontmatter: refinementProjection.effectiveFrontmatter,
          lifecycleStatus: typeof refinementProjection.effectiveFrontmatter.status === "string"
            ? refinementProjection.effectiveFrontmatter.status
            : file.lifecycleStatus,
        }
      : file;
    const displayTitle = this.inspirationDisplayTitle(effectiveFile);
    const passiveRadarSignal = isScheduledWatcherCapture(file.frontmatter)
      && !hasExplicitInspirationOptIn(file.frontmatter);
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `打开卡片：${displayTitle}`);
    const area = this.inspirationArea(effectiveFile);
    const status = passiveRadarSignal
      ? { label: "高价值信号", className: "is-synced" }
      : this.inspirationStatus(effectiveFile);
    const freshness = this.inspirationFreshness(effectiveFile);
    const decision = buildInspirationDecision(effectiveFile.frontmatter, passiveRadarSignal, freshness.label);
    const refinementStatus = this.frontmatterText(effectiveFile, "refinement_status");
    const legacyLifecycleStatus = this.frontmatterText(effectiveFile, "status");
    const lifecycleStatus = legacyLifecycleStatus === "archived"
      ? "archived"
      : ["refined", "refining", "failed", "blocked", "interrupted"].includes(refinementStatus)
        ? refinementStatus
        : legacyLifecycleStatus;
    const refinementFailed = ["failed", "blocked", "interrupted"].includes(lifecycleStatus);
    const refinementError = this.frontmatterText(effectiveFile, "refinement_error");
    const media = this.inspirationMedia(effectiveFile);

    const header = card.createDiv({ cls: "aos-inspiration-card-header" });
    let checkboxEl: HTMLElement | null = null;
    if (this.batchSelectionMode) {
      const checked = this.selectedPaths.has(file.path);
      card.toggleClass("is-selected", checked);
      card.setAttribute("aria-pressed", checked ? "true" : "false");
      checkboxEl = header.createSpan({ cls: `aos-inspiration-card-checkbox ${checked ? "is-checked" : ""}`.trim() });
      checkboxEl.setAttribute("aria-hidden", "true");
      if (checked) setIcon(checkboxEl, "check");
    }
    const icon = header.createSpan({ cls: "aos-inspiration-card-icon" });
    setIcon(icon, area.icon);
    header.createSpan({ cls: "aos-inspiration-card-area", text: area.label });
    header.createSpan({ cls: `aos-inspiration-card-status ${status.className}`, text: status.label });
    if (this.frontmatterText(effectiveFile, "sync_status") === "synced") {
      header.createSpan({ cls: "aos-inspiration-card-status is-synced", text: "已同步" });
    } else if (this.frontmatterText(effectiveFile, "sync_status") === "pending_confirmation") {
      header.createSpan({ cls: "aos-inspiration-card-status is-captured", text: "同步未确认" });
    }

    if (media.refs.length > 0) {
      card.addClass("has-media");
      const mediaBlock = card.createDiv({ cls: "aos-inspiration-card-media" });
      const placeholder = mediaBlock.createDiv({ cls: "aos-inspiration-card-media-placeholder" });
      const placeholderIcon = placeholder.createSpan({ cls: "aos-inspiration-card-media-placeholder-icon" });
      setIcon(placeholderIcon, "image");
      placeholder.createSpan({ text: media.cover ? "媒体已捕获" : "媒体字段已记录" });
      let cover = media.cover;
      let previewSrc = cover ? this.resolveInspirationMediaSrc(file, cover) : null;
      if (!previewSrc) {
        const fallback = media.refs
          .map(ref => ({ ref, src: this.resolveInspirationMediaSrc(file, ref) }))
          .find(item => Boolean(item.src));
        cover = fallback?.ref ?? null;
        previewSrc = fallback?.src ?? null;
      }
      if (cover && previewSrc) {
        const image = mediaBlock.createEl("img", {
          cls: "aos-inspiration-card-media-image",
          attr: { alt: cover.alt || `${displayTitle} 媒体预览`, loading: "lazy", decoding: "async", draggable: "false" },
        });
        image.src = previewSrc;
        image.addEventListener("load", () => placeholder.remove());
        image.addEventListener("error", () => {
          image.remove();
          mediaBlock.addClass("is-missing");
        });
      } else {
        mediaBlock.addClass("is-missing");
      }
      const mediaBadge = mediaBlock.createSpan({
        cls: "aos-inspiration-card-media-badge",
        text: media.refs.length > 1 ? `图集 · ${media.refs.length} 张` : "单张媒体",
      });
      mediaBadge.setAttribute("aria-label", `${media.refs.length} 个媒体引用`);
    }

    const content = card.createDiv({ cls: "aos-inspiration-card-content" });
    content.createDiv({ cls: "aos-inspiration-card-title", text: displayTitle });
    content.createDiv({ cls: "aos-inspiration-card-summary", text: this.inspirationSummary(effectiveFile) });

    const decisionBand = content.createDiv({ cls: `aos-inspiration-decision is-${decision.level}` });
    decisionBand.tabIndex = 0;
    decisionBand.setAttribute("role", "button");
    decisionBand.setAttribute(
      "aria-label",
      `打开「${displayTitle}」并在 Copilot 中查看当前笔记上下文`,
    );
    decisionBand.setAttribute("title", "打开来源笔记和 Copilot；不会自动发送模型请求");
    const decisionHeading = decisionBand.createDiv({ cls: "aos-inspiration-decision-heading" });
    decisionHeading.createSpan({ cls: "aos-inspiration-value-badge", text: decision.scoreLabel });
    decisionHeading.createSpan({
      cls: `aos-inspiration-decision-freshness ${freshness.className}`,
      text: decision.freshness,
    });
    const reasonLine = decisionBand.createDiv({ cls: "aos-inspiration-decision-line" });
    reasonLine.createSpan({ cls: "aos-inspiration-decision-label", text: `${decision.reasonLabel}：` });
    reasonLine.createSpan({ cls: "aos-inspiration-decision-text", text: decision.reason });
    const nextLine = decisionBand.createDiv({ cls: "aos-inspiration-decision-line is-next" });
    nextLine.createSpan({ cls: "aos-inspiration-decision-label", text: "建议：" });
    nextLine.createSpan({ cls: "aos-inspiration-decision-text", text: decision.nextAction });

    const openDecisionContext = (): void => {
      if (this.batchSelectionMode) {
        this.toggleCardSelection(file, card, checkboxEl);
        return;
      }
      void this.context.openGlobalAgentDock(undefined, file).catch(error => {
        new Notice(`打开来源笔记与 Copilot 失败：${error instanceof Error ? error.message : String(error)}`);
      });
    };
    decisionBand.addEventListener("click", event => {
      event.stopPropagation();
      openDecisionContext();
    });
    decisionBand.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      openDecisionContext();
    });

    const meta = content.createDiv({ cls: "aos-inspiration-card-meta" });
    meta.createSpan({ text: this.inboxSource(file).label });
    meta.createSpan({ text: " · " });
    meta.createSpan({ text: this.inspirationDate(file) });

    const actions = content.createDiv({ cls: "aos-inspiration-card-actions" });
    const sourceUrl = this.inspirationSourceUrl(file);
    if (passiveRadarSignal) {
      const primaryActions = actions.createDiv({ cls: "aos-inspiration-card-primary-actions" });
      const register = primaryActions.createEl("button", {
        cls: "aos-inspiration-card-action is-primary",
        attr: { type: "button", title: "把这条高价值情报正式登记为灵感卡", "aria-label": "登记为灵感卡" },
      });
      this.appendInspirationActionContent(register, "挂入灵感", "lightbulb");
      register.addEventListener("click", event => {
        event.stopPropagation();
        void this.promoteInboxCandidate(file);
      });
    } else if (lifecycleStatus === "archived") {
      const primaryActions = actions.createDiv({ cls: "aos-inspiration-card-primary-actions" });
      const restore = primaryActions.createEl("button", {
        cls: "aos-inspiration-card-action",
        attr: { type: "button", title: "将灵感卡恢复到待整理轨", "aria-label": "恢复灵感卡" },
      });
      this.appendInspirationActionContent(restore, "恢复", "rotate-ccw");
      restore.addEventListener("click", event => {
        event.stopPropagation();
        void this.updateInspirationStatus(file, "candidate");
      });
    } else {
      const primaryActions = actions.createDiv({ cls: "aos-inspiration-card-primary-actions" });
      const deepen = primaryActions.createEl("button", {
        cls: "aos-inspiration-card-action is-primary",
        attr: {
          type: "button",
          title: lifecycleStatus === "refining"
            ? "Hermes 后台整理正在执行"
            : refinementFailed
            ? `${refinementError || "上一轮整理未完成"}；点击重新提交`
            : "交给本机 Hermes 转译并生成正式笔记草稿",
          "aria-label": lifecycleStatus === "refining" ? "灵感卡正在整理" : refinementFailed ? "重新整理这张灵感卡" : "交给 Hermes 整理这张灵感卡",
        },
      });
      this.appendInspirationActionContent(deepen, lifecycleStatus === "refining" ? "整理中" : refinementFailed ? "重试整理" : "整理", "sparkles");
      deepen.disabled = lifecycleStatus === "refining";
      if (lifecycleStatus !== "refining") {
        deepen.addEventListener("click", async event => {
          event.stopPropagation();
          deepen.disabled = true;
          deepen.addClass("is-loading");
          const label = deepen.querySelector<HTMLElement>(".aos-inspiration-button-label");
          if (label) label.textContent = "排队中";
          const submitted = await this.submitInspirationRefinement(file);
          if (!submitted && deepen.isConnected) {
            deepen.disabled = false;
            deepen.removeClass("is-loading");
            if (label) label.textContent = "整理";
          }
        });
      }
      const schedule = primaryActions.createEl("button", {
        cls: "aos-inspiration-card-action",
        attr: { type: "button", title: "以当前卡片为来源创建日程项", "aria-label": "将灵感卡排入日程" },
      });
      this.appendInspirationActionContent(schedule, "排入日程", "calendar-plus");
      schedule.addEventListener("click", event => {
        event.stopPropagation();
        void this.plugin.planLedger.refreshTodaySnapshot()
          .then((snapshot: any) => this.context.openScheduleCreateModal({ title: displayTitle, date: snapshot.date, scheduled: false, sourceNotePath: file.path }))
          .catch((error: any) => new Notice(`打开日程失败：${error instanceof Error ? error.message : String(error)}`));
      });
      const derivedNotePath = this.frontmatterText(effectiveFile, "derived_note_path").trim();
      if (derivedNotePath) {
        const openDraft = actions.createEl("button", {
          cls: "aos-inspiration-card-action is-primary is-icon-only",
          attr: { type: "button", title: "查看整理成稿", "aria-label": "查看整理成稿" },
        });
        this.appendInspirationActionContent(openDraft, "", "file-check");
        openDraft.addEventListener("click", event => {
          event.stopPropagation();
          this.context.openFileByPath(derivedNotePath);
        });
        attachMiddleClickOpen(openDraft, () => this.context.openFileByPath(derivedNotePath, { newTab: true }));
      }
    }
    if (sourceUrl) {
      const sourceLink = actions.createEl("a", {
        cls: "aos-inspiration-card-action is-icon-only",
        attr: { title: "打开原帖链接", "aria-label": "打开原帖" },
      });
      this.appendInspirationActionContent(sourceLink, "", "external-link");
      sourceLink.href = sourceUrl;
      sourceLink.target = "_blank";
      sourceLink.rel = "noopener noreferrer";
      sourceLink.addEventListener("click", event => event.stopPropagation());
      sourceLink.addEventListener("keydown", event => event.stopPropagation());
    }
    const recycle = actions.createEl("button", {
      cls: "aos-inspiration-card-action is-icon-only is-danger",
      attr: {
        type: "button",
        title: "直接移入工作台回收站（可恢复 / 可批量清空）",
        "aria-label": "将灵感卡移入工作台回收站",
      },
    });
    this.appendInspirationActionContent(recycle, "", "trash-2");
    recycle.addEventListener("click", event => {
      event.stopPropagation();
      this.openInspirationRecycleModal(file);
    });

    const open = (): void => {
      if (this.batchSelectionMode) {
        this.toggleCardSelection(file, card, checkboxEl);
        return;
      }
      void this.context.openNode(file);
    };
    card.addEventListener("click", event => {
      if ((event.target as Element | null)?.closest("button, a")) return;
      open();
    });
    attachMiddleClickOpen(
      card,
      () => void this.context.openNode(file, { newTab: true }),
      { ignoreInteractiveChildren: true },
    );
    card.addEventListener("keydown", event => {
      if ((event.target as Element | null)?.closest("button, a")) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        open();
      }
    });
  }

  private renderInspirationRails(parent: HTMLDivElement, files: KnowledgeNodeViewModel[]): void {
    const railHeader = parent.createDiv({ cls: "aos-inspiration-rails-heading" });
    railHeader.createDiv({ cls: "aos-panel-title", text: "灵感轨 · Inspiration Rails" });
    railHeader.createDiv({ cls: "aos-panel-note", text: "主动采集先进入对应内容轨；后台监控只有通过高价值门才投影到信息雷达轨，并且不计入灵感总数。按住卡片区左右拖拽即可丝滑浏览。" });
    const railGrid = parent.createDiv({ cls: "aos-inspiration-rails" });
    const buckets = [
      { id: "knowledge", label: "知识轨", icon: "book-open" },
      { id: "life", label: "生活轨", icon: "leaf" },
      { id: "project", label: "项目轨", icon: "layers" },
      { id: "radar", label: "信息雷达轨", icon: "radar" },
      { id: "inbox", label: "待分区轨", icon: "inbox" },
    ];
    const allRadarTotal = this.getHighValueRadarSignals().length;
    for (const bucket of buckets) {
      const bucketFiles = files.filter(file => this.inspirationArea(file).id === bucket.id);
      const rail = railGrid.createDiv({ cls: "aos-inspiration-rail" });
      const heading = rail.createDiv({ cls: "aos-inspiration-rail-heading" });
      const headingIcon = heading.createSpan({ cls: "aos-inspiration-rail-icon" });
      setIcon(headingIcon, bucket.icon);
      heading.createSpan({ cls: "aos-inspiration-rail-title", text: bucket.label });
      const showRadarExpand = bucket.id === "radar" && allRadarTotal > 12;
      heading.createSpan({
        cls: "aos-inspiration-rail-count",
        text: showRadarExpand
          ? (this.radarRailExpanded ? `${bucketFiles.length} 张 (全展开)` : `${bucketFiles.length} / ${allRadarTotal} 张`)
          : `${bucketFiles.length} 张`,
      });
      if (this.batchSelectionMode && bucketFiles.length > 0) {
        const allRailSelected = bucketFiles.every(file => this.selectedPaths.has(file.path));
        const railSelectBtn = heading.createEl("button", {
          cls: "aos-rail-expand-btn aos-rail-batch-btn",
          text: allRailSelected ? `取消本轨 (${bucketFiles.length})` : `全选本轨 (${bucketFiles.length})`,
          attr: { type: "button", title: allRailSelected ? "取消勾选当前轨道全部卡片" : "一键勾选当前轨道全部卡片" },
        });
        railSelectBtn.addEventListener("click", e => {
          e.stopPropagation();
          if (allRailSelected) {
            bucketFiles.forEach(file => this.selectedPaths.delete(file.path));
          } else {
            bucketFiles.forEach(file => this.selectedPaths.add(file.path));
          }
          this.context.renderMain();
        });
      }
      if (showRadarExpand) {
        const toggleBtn = heading.createEl("button", {
          cls: "aos-rail-expand-btn",
          text: this.radarRailExpanded ? "收起至 12 条" : `展开全部 (${allRadarTotal} 条)`,
          attr: {
            type: "button",
            title: this.radarRailExpanded ? "收起信息雷达轨" : "展开全部高价值雷达情报",
          },
        });
        toggleBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.radarRailExpanded = !this.radarRailExpanded;
          this.context.renderMain();
        });
      }
      const scroller = rail.createDiv({ cls: "aos-inspiration-rail-scroller" });
      const track = scroller.createDiv({ cls: "aos-inspiration-rail-track" });
      if (bucketFiles.length === 0) {
        track.createDiv({ cls: "aos-inspiration-rail-empty", text: "暂无卡片 · 等待新的灵感进入" });
      } else {
        bucketFiles.sort((a, b) => this.inspirationCapturedTime(b) - this.inspirationCapturedTime(a)).forEach(file => this.renderInspirationCard(track, file));
      }
      attachHorizontalDragScroll(scroller);
    }
  }

  render(container: HTMLElement): void {
    const page = container.createDiv({ cls: "aos-page aos-inspiration-page" });
    if (this.inspirationRecycleOpen) {
      this.renderInspirationRecycleBinPage(page);
      return;
    }
    const heading = page.createDiv({ cls: "aos-page-heading" });
    const headingText = heading.createDiv();
    headingText.createDiv({ cls: "aos-page-title", text: "灵感区 Inspiration" });
    headingText.createDiv({ cls: "aos-page-subtitle", text: "微信想法与各平台采集卷宗的统一灵感索引" });
    const actions = heading.createDiv({ cls: "aos-page-heading-actions" });
    const refresh = this.createWorkbenchActionButton(actions, "刷新", "refresh-cw", "is-quiet", "重建 Vault 索引并重新读取灵感轨");
    refresh.addEventListener("click", () => void this.refreshWorkbenchIndexAndView(refresh, "灵感轨"));
    const openInbox = this.createWorkbenchActionButton(actions, "打开收件箱", "inbox", "is-quiet", "打开收件箱目录");
    openInbox.addEventListener("click", () => this.context.selectFolder(this.inboxRoot));

    const files = this.getInspirationFiles(true);
    const recycleFiles = this.getInspirationRecycleFiles();
    const candidates = this.getInboxCaptureCandidates();
    const railFiles = this.getRailFiles();
    const visiblePathSet = new Set(railFiles.map(file => file.path));
    for (const selected of [...this.selectedPaths]) {
      if (!visiblePathSet.has(selected)) this.selectedPaths.delete(selected);
    }

    const batchToggle = this.createWorkbenchActionButton(
      actions,
      this.batchSelectionMode ? "退出批量" : "批量清理",
      "check-square",
      this.batchSelectionMode ? "is-primary" : "is-quiet",
      this.batchSelectionMode ? "退出多选批量清理模式" : "开启多选模式，批量移入回收站",
    );
    batchToggle.addEventListener("click", () => {
      this.batchSelectionMode = !this.batchSelectionMode;
      if (!this.batchSelectionMode) this.selectedPaths.clear();
      this.context.renderMain();
    });
    const openRecycleBin = this.createWorkbenchActionButton(
      actions,
      `回收站 (${recycleFiles.length})`,
      "trash-2",
      "is-quiet",
      "查看、恢复或彻底删除已回收的灵感笔记",
    );
    openRecycleBin.addEventListener("click", () => this.openRecycleBin());
    const activeFiles = this.dedupeInspirationFiles(this.getInspirationFiles());
    const pending = activeFiles.filter(file => this.inspirationStatus(file).className === "is-pending").length;
    const archived = files.filter(file => this.frontmatterText(file, "status") === "archived"
      || this.frontmatterText(file, "review_state") === "historical").length;
    const evidenceCount = files.filter(file => file.frontmatter.record_role === "evidence").length;
    const independentCount = this.dedupeInspirationFiles(files.filter(file => file.frontmatter.record_role !== "evidence")).length;
    const stats = page.createDiv({ cls: "aos-inspiration-stats" });
    this.context.metric(stats, "独立想法", `${independentCount}`, "按来源身份去重，包含历史记录");
    this.context.metric(stats, "待处理", `${pending}`, pending ? "整理、落实或复核" : "当前没有待处理项");
    this.context.metric(stats, "历史与归档", `${archived}`, "保留原文，可在时间归档回看");
    this.context.metric(stats, "来源证据", `${evidenceCount}`, "同源旧稿保留，不重复占用卡片");
    this.context.metric(stats, "待挂灵感", `${candidates.length}`, candidates.length ? "主动采集候选" : "暂无候选素材");

    const panel = page.createDiv({ cls: "aos-panel aos-inspiration-panel" });
    panel.createDiv({ cls: "aos-panel-note", text: `数据源：${this.inboxRoot}/ · 内容归属由 area/分流建议决定，平台只表示来源；后台定时监控仅在评为高价值后显示于信息雷达轨，明确挂卡后才进入灵感生命周期。` });
    this.batchBarCountEl = null;
    this.batchBarSubmitEl = null;
    if (this.batchSelectionMode) {
      const batchBar = panel.createDiv({ cls: "aos-inspiration-batch-bar" });
      this.batchBarCountEl = batchBar.createSpan({
        cls: "aos-inspiration-batch-count",
        text: `已选 ${this.selectedPaths.size} 张`,
      });
      batchBar.createSpan({ cls: "aos-panel-note", text: "点击任意卡片勾选或取消勾选" });
      const batchActions = batchBar.createDiv({ cls: "aos-inspiration-batch-actions" });
      const selectAllBtn = this.createWorkbenchActionButton(batchActions, "全选可见", "check-circle-2", "is-quiet", "勾选当前灵感轨可见的全部卡片");
      selectAllBtn.addEventListener("click", () => {
        railFiles.forEach(file => this.selectedPaths.add(file.path));
        this.context.renderMain();
      });
      const clearBtn = this.createWorkbenchActionButton(batchActions, "清空勾选", "x-circle", "is-quiet", "取消当前所有勾选");
      clearBtn.addEventListener("click", () => {
        this.selectedPaths.clear();
        this.context.renderMain();
      });
      const batchTrashBtn = this.createWorkbenchActionButton(
        batchActions,
        this.selectedPaths.size > 0 ? `移入回收站 (${this.selectedPaths.size})` : "移入回收站",
        "trash-2",
        "is-danger",
        "将勾选项批量移入工作台回收站",
      );
      batchTrashBtn.disabled = this.selectedPaths.size === 0;
      batchTrashBtn.addEventListener("click", () => void this.moveSelectedToRecycleBin(railFiles));
      this.batchBarSubmitEl = batchTrashBtn;
    }
    if (railFiles.length === 0) {
      panel.createDiv({ cls: "aos-empty-state", text: "灵感轨暂无内容；发送链接、微信想法或手动采集后会出现待整理卡片。" });
    } else {
      this.renderInspirationRails(panel, railFiles);
    }
    if (files.length > 0) {
      const archiveHeading = panel.createDiv({ cls: "aos-inspiration-archive-heading" });
      archiveHeading.createDiv({ cls: "aos-panel-title", text: "时间归档" });
      archiveHeading.createDiv({ cls: "aos-panel-note", text: "保留原有按月份浏览方式，方便从灵感轨回看完整收件箱。" });

      const groups = new Map<string, KnowledgeNodeViewModel[]>();
      for (const file of files) {
        const month = file.path.match(/(\d{4}-\d{2})\//)?.[1] ?? "未分组";
        const group = groups.get(month) ?? [];
        group.push(file);
        groups.set(month, group);
      }
      for (const [month, group] of groups) {
        const section = panel.createDiv({ cls: "aos-inspiration-month" });
        const sectionHeader = section.createDiv({ cls: "aos-inspiration-month-heading" });
        sectionHeader.createSpan({ cls: "aos-inspiration-month-title", text: month });
        sectionHeader.createSpan({ cls: "aos-inspiration-month-count", text: `${group.length} 条` });
        const list = section.createDiv({ cls: "aos-inspiration-list" });
        for (const file of group) {
          const row = list.createEl("button", { cls: "aos-inspiration-row" });
          const icon = row.createSpan({ cls: "aos-inspiration-row-icon" });
          setIcon(icon, this.inboxSource(file).icon);
          const content = row.createDiv({ cls: "aos-inspiration-row-content" });
          content.createDiv({ cls: "aos-inspiration-row-title", text: file.title });
          const meta = content.createDiv({ cls: "aos-inspiration-row-meta" });
          meta.createSpan({ text: `${this.inboxSource(file).label} · ${this.frontmatterText(file, "source") || "本地记录"}` });
          meta.createSpan({ text: " · " });
          meta.createSpan({ text: this.inspirationDate(file) });
          const mediaCount = this.inspirationMedia(file).refs.length;
          if (mediaCount > 0) meta.createSpan({ text: ` · 媒体 ${mediaCount}` });
          const tags = Array.isArray(file.frontmatter.tags) ? file.frontmatter.tags.filter(value => typeof value === "string").slice(0, 3) : [];
          if (tags.length) meta.createSpan({ text: ` · ${tags.join(" · ")}` });
          const status = this.inspirationStatus(file);
          const badge = row.createSpan({ cls: `aos-inspiration-status ${status.className}`, text: status.label });
          badge.setAttribute("aria-label", `状态：${status.label}`);
          row.addEventListener("click", () => void this.context.openNode(file));
          attachMiddleClickOpen(row, () => void this.context.openNode(file, { newTab: true }));
        }
      }
    }
    this.renderInboxCandidatePanel(panel, candidates);
  }

  private openBatchPermanentDeleteModal(
    targets: KnowledgeNodeViewModel[],
    summaryLabel: string,
    confirmLabel: string,
  ): void {
    const validTargets = targets.filter(node => this.isInspirationRecycleBinPath(node.path));
    if (!validTargets.length) {
      new Notice("当前没有可彻底删除的回收站笔记。");
      return;
    }
    const preflight = this.recycleService.batchDeletionPreflight(validTargets);
    new BatchPermanentDeleteModal(
      this.app,
      {
        summaryLabel,
        itemTitles: validTargets.map(node => node.title),
        confirmLabel,
      },
      preflight,
      async attachmentPaths => {
        const { deleted } = await this.recycleService.permanentlyDeleteMany(validTargets, attachmentPaths);
        if (deleted > 0) {
          for (const node of validTargets) this.recycleSelectedPaths.delete(node.path);
        }
      },
    ).open();
  }

  private renderInspirationRecycleBinPage(page: HTMLDivElement): void {
    const recycleFiles = this.getInspirationRecycleFiles();
    const visibleRecycleSet = new Set(recycleFiles.map(file => file.path));
    for (const pathValue of [...this.recycleSelectedPaths]) {
      if (!visibleRecycleSet.has(pathValue)) this.recycleSelectedPaths.delete(pathValue);
    }

    const heading = page.createDiv({ cls: "aos-page-heading" });
    const headingText = heading.createDiv();
    headingText.createDiv({ cls: "aos-page-title", text: "工作台回收站" });
    headingText.createDiv({
      cls: "aos-page-subtitle",
      text: "暂存已移入的收件箱残卷；支持单个或批量恢复，点按确认后直接彻底删除。",
    });
    const actions = heading.createDiv({ cls: "aos-page-heading-actions" });
    const back = this.createWorkbenchActionButton(actions, "返回灵感区", "arrow-left", "is-quiet", "返回默认灵感轨");
    back.addEventListener("click", () => {
      this.inspirationRecycleOpen = false;
      this.context.renderModeRail();
      this.context.renderMain();
    });
    const refresh = this.createWorkbenchActionButton(actions, "刷新", "refresh-cw", "is-quiet", "重建 Vault 索引并重新读取回收站列表");
    refresh.addEventListener("click", () => void this.refreshWorkbenchIndexAndView(refresh, "回收站"));

    const stats = page.createDiv({ cls: "aos-inspiration-stats" });
    this.context.metric(stats, "待恢复 / 彻底删除", `${recycleFiles.length}`, recycleFiles.length ? "已移入工作台回收站的残卷" : "当前回收站已清空");
    this.context.metric(stats, "已勾选待处理", `${this.recycleSelectedPaths.size}`, this.recycleSelectedPaths.size ? "可执行批量恢复或彻底删除" : "点击下方条目即可多选");

    const panel = page.createDiv({ cls: "aos-panel aos-inspiration-panel aos-inspiration-recycle-panel" });
    this.renderRecycleBinSection(panel, "待恢复 / 彻底删除", "trash-2", recycleFiles, file => [
      { label: "打开", icon: "external-link", run: () => void this.context.openNode(file) },
      { label: "恢复", icon: "rotate-ccw", run: () => void this.restoreInspirationFromRecycleBin(file) },
      { label: "彻底删除", icon: "trash", danger: true, run: () => this.openPermanentDeleteModal(file) },
    ], "回收站为空：收件箱卡片移入回收站后会暂存于此。", true);
  }

  private updateRecycleBatchUI(totalCount: number): void {
    const selectedCount = this.recycleSelectedPaths.size;
    if (this.recycleBarCountEl?.isConnected) {
      this.recycleBarCountEl.textContent = selectedCount > 0
        ? `已选 ${selectedCount} / ${totalCount} 篇`
        : `点击条目可多选（共 ${totalCount} 篇）`;
    }
    if (this.recycleBatchRestoreEl?.isConnected) {
      this.recycleBatchRestoreEl.disabled = selectedCount === 0;
      const label = this.recycleBatchRestoreEl.querySelector<HTMLElement>(".aos-workbench-action-label");
      if (label) label.textContent = selectedCount > 0 ? `批量恢复 (${selectedCount})` : "批量恢复";
    }
    if (this.recycleBatchDeleteEl?.isConnected) {
      this.recycleBatchDeleteEl.disabled = selectedCount === 0;
      const label = this.recycleBatchDeleteEl.querySelector<HTMLElement>(".aos-workbench-action-label");
      if (label) label.textContent = selectedCount > 0 ? `批量彻底删除 (${selectedCount})` : "批量彻底删除";
    }
  }

  private renderRecycleBinSection(
    parent: HTMLElement,
    title: string,
    iconName: string,
    files: KnowledgeNodeViewModel[],
    buildActions: (file: KnowledgeNodeViewModel) => Array<{ label: string; icon: string; danger?: boolean; run: () => void }>,
    emptyText: string,
    allowEmptyAll = false,
  ): void {
    const section = parent.createDiv({ cls: "aos-inspiration-recycle-section" });
    const heading = section.createDiv({ cls: "aos-inspiration-recycle-heading" });
    const titleGroup = heading.createDiv({ cls: "aos-inspiration-recycle-title-group" });
    const icon = titleGroup.createSpan({ cls: "aos-inspiration-recycle-heading-icon" });
    setIcon(icon, iconName);
    titleGroup.createSpan({ cls: "aos-panel-title", text: title });
    titleGroup.createSpan({ cls: "aos-inspiration-month-count", text: `${files.length} 条` });

    if (allowEmptyAll && files.length > 0) {
      const headingActions = heading.createDiv({ cls: "aos-inspiration-recycle-heading-actions" });
      const allSelected = files.every(file => this.recycleSelectedPaths.has(file.path));
      const selectAllBtn = this.createWorkbenchActionButton(
        headingActions,
        allSelected ? "取消全选" : "全选",
        allSelected ? "square" : "check-square",
        "is-quiet",
        allSelected ? "取消勾选全部回收站笔记" : "全选当前回收站全部笔记",
      );
      selectAllBtn.addEventListener("click", () => {
        if (allSelected) files.forEach(file => this.recycleSelectedPaths.delete(file.path));
        else files.forEach(file => this.recycleSelectedPaths.add(file.path));
        this.context.renderMain();
      });

      const emptyBtn = this.createWorkbenchActionButton(
        headingActions,
        "一键清空回收站",
        "flame",
        "is-danger",
        "弹出确认后不可逆清空回收站内全部笔记",
      );
      emptyBtn.addEventListener("click", () => {
        this.openBatchPermanentDeleteModal(
          files,
          "一键清空工作台回收站",
          `确认清空全部 (${files.length})`,
        );
      });
    }

    if (!files.length) {
      section.createDiv({ cls: "aos-empty-state", text: emptyText });
      return;
    }

    this.recycleBarCountEl = null;
    this.recycleBatchRestoreEl = null;
    this.recycleBatchDeleteEl = null;
    const batchBar = section.createDiv({ cls: "aos-inspiration-batch-bar aos-recycle-batch-bar" });
    this.recycleBarCountEl = batchBar.createSpan({ cls: "aos-inspiration-batch-count" });
    const batchActions = batchBar.createDiv({ cls: "aos-inspiration-batch-actions" });
    const restoreSelectedBtn = this.createWorkbenchActionButton(
      batchActions,
      "批量恢复",
      "rotate-ccw",
      "is-quiet",
      "将已勾选的笔记恢复回原收件箱目录",
    );
    restoreSelectedBtn.addEventListener("click", () => {
      const targets = files.filter(file => this.recycleSelectedPaths.has(file.path));
      if (!targets.length) return;
      void this.recycleService.restoreManyFromRecycleBin(targets).then(({ restored }) => {
        if (restored > 0) targets.forEach(file => this.recycleSelectedPaths.delete(file.path));
      });
    });
    const deleteSelectedBtn = this.createWorkbenchActionButton(
      batchActions,
      "批量彻底删除",
      "trash",
      "is-danger",
      "将已勾选的笔记统一预检并不可逆彻底删除",
    );
    deleteSelectedBtn.addEventListener("click", () => {
      const targets = files.filter(file => this.recycleSelectedPaths.has(file.path));
      this.openBatchPermanentDeleteModal(
        targets,
        `批量彻底删除笔记（${targets.length} 篇）`,
        `确认彻底删除 (${targets.length})`,
      );
    });
    this.recycleBatchRestoreEl = restoreSelectedBtn;
    this.recycleBatchDeleteEl = deleteSelectedBtn;
    this.updateRecycleBatchUI(files.length);

    const list = section.createDiv({ cls: "aos-inspiration-list" });
    for (const file of files) {
      const checked = this.recycleSelectedPaths.has(file.path);
      const row = list.createDiv({
        cls: `aos-inspiration-row aos-inspiration-recycle-row ${checked ? "is-selected" : ""}`.trim(),
      });
      const checkboxEl = row.createSpan({
        cls: `aos-inspiration-card-checkbox ${checked ? "is-checked" : ""}`.trim(),
      });
      checkboxEl.setAttribute("aria-hidden", "true");
      if (checked) setIcon(checkboxEl, "check");

      const rowIcon = row.createSpan({ cls: "aos-inspiration-row-icon" });
      setIcon(rowIcon, this.inboxSource(file).icon);
      const content = row.createDiv({ cls: "aos-inspiration-row-content" });
      content.createDiv({ cls: "aos-inspiration-row-title", text: file.title });
      const meta = content.createDiv({ cls: "aos-inspiration-row-meta" });
      meta.createSpan({ text: file.path });
      meta.createSpan({ text: " · " });
      meta.createSpan({ text: this.inspirationDate(file) });
      const actions = row.createDiv({ cls: "aos-inspiration-recycle-actions" });
      for (const action of buildActions(file)) {
        const button = this.createWorkbenchActionButton(actions, action.label, action.icon, action.danger ? "is-danger" : "is-quiet");
        button.addEventListener("click", event => {
          event.stopPropagation();
          action.run();
        });
      }
      row.addEventListener("click", event => {
        if ((event.target as Element | null)?.closest("button, a")) return;
        const nextChecked = !this.recycleSelectedPaths.has(file.path);
        if (nextChecked) this.recycleSelectedPaths.add(file.path);
        else this.recycleSelectedPaths.delete(file.path);
        row.toggleClass("is-selected", nextChecked);
        checkboxEl.toggleClass("is-checked", nextChecked);
        checkboxEl.empty();
        if (nextChecked) setIcon(checkboxEl, "check");
        this.updateRecycleBatchUI(files.length);
      });
    }
  }

  private renderInboxCandidatePanel(parent: HTMLDivElement, candidates: KnowledgeNodeViewModel[]): void {
    const section = parent.createDiv({ cls: "aos-inspiration-candidate-panel" });
    const heading = section.createDiv({ cls: "aos-inspiration-candidate-heading" });
    const headingText = heading.createDiv();
    headingText.createDiv({ cls: "aos-panel-title", text: "来源候选池 · Inbox Candidates" });
    headingText.createDiv({ cls: "aos-panel-note", text: "主动采集的原始卷宗留在原地并进入候选池；后台监控原文全部保留，只有高价值信号进入雷达轨，明确挂卡后才进入正式日程候选池。" });

    const counts = new Map<string, { label: string; count: number }>();
    for (const file of candidates) {
      const source = this.inboxSource(file);
      const current = counts.get(source.id) ?? { label: source.label, count: 0 };
      current.count += 1;
      counts.set(source.id, current);
    }
    const sourceSummary = section.createDiv({ cls: "aos-inspiration-source-summary" });
    if (counts.size === 0) {
      sourceSummary.createSpan({ cls: "aos-inspiration-source-empty", text: "暂无未挂卡的平台素材" });
      return;
    }
    for (const item of counts.values()) {
      sourceSummary.createSpan({ cls: "aos-inspiration-source-chip", text: `${item.label} ${item.count}` });
    }

    const list = section.createDiv({ cls: "aos-inspiration-candidate-list" });
    for (const file of candidates.slice(0, 12)) {
      const source = this.inboxSource(file);
      const row = list.createDiv({ cls: "aos-inspiration-candidate-row" });
      const icon = row.createSpan({ cls: "aos-inspiration-candidate-icon" });
      setIcon(icon, source.icon);
      const content = row.createDiv({ cls: "aos-inspiration-candidate-content" });
      content.createDiv({ cls: "aos-inspiration-candidate-title", text: file.title });
      content.createDiv({ cls: "aos-inspiration-candidate-meta", text: `${source.label} · ${this.inspirationArea(file).label} · ${this.inspirationDate(file)}` });
      const actions = row.createDiv({ cls: "aos-inspiration-candidate-actions" });
      const open = actions.createEl("button", { cls: "aos-compact-button", text: "查看" });
      open.addEventListener("click", event => {
        event.stopPropagation();
        void this.context.openNode(file);
      });
      attachMiddleClickOpen(open, () => void this.context.openNode(file, { newTab: true }));
      attachMiddleClickOpen(
        row,
        () => void this.context.openNode(file, { newTab: true }),
        { ignoreInteractiveChildren: true },
      );
      const promote = actions.createEl("button", { cls: "aos-compact-button mod-cta", text: "登记正式卡" });
      promote.addEventListener("click", event => {
        event.stopPropagation();
        promote.disabled = true;
        promote.textContent = "挂入中…";
        void this.promoteInboxCandidate(file).finally(() => {
          if (promote.isConnected) {
            promote.disabled = false;
            promote.textContent = "已登记";
          }
        });
      });
    }
    if (candidates.length > 12) {
      section.createDiv({ cls: "aos-panel-note aos-inspiration-candidate-more", text: `还有 ${candidates.length - 12} 条候选素材；可按来源目录打开收件箱继续挑选。` });
    }
  }

  buildInspirationPrompt(file: KnowledgeNodeViewModel): string {
    return formatInspirationPrompt(file);
  }

  async addInspiration(text: string, metadata: { sourceNotePath?: string; area?: string } = {}): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const now = new Date();
    const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const dateStamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}${String(now.getMilliseconds()).padStart(3, "0")}`;
    const safeTitle = trimmed.replace(/[\\/:*?"<>|\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48) || "未命名灵感";
    const folderPath = `${this.inspirationInbox}/${yearMonth}`;
    await ensureVaultFolder(this.app, folderPath);
    const filePath = normalizePath(`${folderPath}/${dateStamp}_${safeTitle}.md`);
    const content = [
      "---",
      `title: ${JSON.stringify(safeTitle)}`,
      "source: aetheric-dashboard",
      "type: inspiration_card",
      "rail: inspiration",
      "inbox_channel: local_capture",
      `source_note_path: ${JSON.stringify(metadata.sourceNotePath ?? "")}`,
      `area: ${JSON.stringify(metadata.area ?? "life")}`,
      "status: captured",
      "tags: [灵感, 天工台]",
      `captured_at: ${JSON.stringify(now.toISOString())}`,
      "---",
      "",
      `# ${safeTitle}`,
      "",
      trimmed,
      "",
    ].join("\n");
    await this.app.vault.create(filePath, content);
    new Notice("灵感已记入微信想法收件箱");
  }
}
