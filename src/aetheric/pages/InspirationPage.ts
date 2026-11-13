import {
  App,
  Notice,
  TFile,
  TFolder,
  normalizePath,
  setIcon,
} from "obsidian";
import type { KnowledgeNodeViewModel } from "../types";
import type { HamasxiangRefinementReceipt } from "../HamasxiangAdapter";
import { buildInspirationDecision } from "../InspirationDecisionPolicy";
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
  PermanentDeletionPreflight,
  PermanentNoteDeleteModal,
} from "./InspirationModals";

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

export interface InspirationMediaRef {
  value: string;
  remote: boolean;
  localPath?: string;
  alt?: string;
}

export interface InspirationMediaViewModel {
  refs: InspirationMediaRef[];
  cover: InspirationMediaRef | null;
}

export interface InspirationPageContext {
  openNode: (file: KnowledgeNodeViewModel) => Promise<void>;
  openFileByPath: (path: string) => void;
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
  public readonly attachInFlight = new Set<string>();
  private readonly refinementSyncInFlight = new Set<string>();

  constructor(
    private app: App,
    private plugin: any,
    private context: InspirationPageContext,
  ) {}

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
    const normalized = normalizePath(path);
    return normalized === this.recycleBinRoot || normalized.startsWith(`${this.recycleBinRoot}/`);
  }

  getInspirationRecycleFiles(): KnowledgeNodeViewModel[] {
    return this.plugin.indexService
      .listFiles(this.recycleBinRoot)
      .filter((file: KnowledgeNodeViewModel) => file.extension.toLowerCase() === "md")
      .sort((a: KnowledgeNodeViewModel, b: KnowledgeNodeViewModel) => b.mtime - a.mtime);
  }

  knownBacklinkPaths(file: TFile): string[] {
    const resolvedLinks = this.app.metadataCache.resolvedLinks;
    return Object.entries(resolvedLinks)
      .filter(([sourcePath, destinations]) => sourcePath !== file.path && (destinations[file.path] ?? 0) > 0)
      .map(([sourcePath]) => sourcePath)
      .sort((a, b) => a.localeCompare(b, "zh-CN"));
  }

  permanentDeletionPreflight(file: TFile): PermanentDeletionPreflight {
    const cache = this.app.metadataCache.getFileCache(file);
    const attachmentPaths = new Set<string>();
    for (const reference of [...(cache?.embeds ?? []), ...(cache?.frontmatterLinks ?? [])]) {
      const target = this.app.metadataCache.getFirstLinkpathDest(reference.link, file.path);
      if (target && target.extension.toLowerCase() !== "md") attachmentPaths.add(target.path);
    }
    const attachments = [...attachmentPaths]
      .map(pathValue => this.app.vault.getAbstractFileByPath(pathValue))
      .filter((candidate): candidate is TFile => candidate instanceof TFile)
      .map(attachment => ({
        path: attachment.path,
        name: attachment.name,
        backlinks: this.knownBacklinkPaths(attachment),
      }))
      .sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
    return {
      backlinks: this.knownBacklinkPaths(file),
      exclusiveAttachments: attachments.filter(attachment => attachment.backlinks.length === 0
        || (attachment.backlinks.length === 1 && attachment.backlinks[0] === file.path)),
      sharedAttachments: attachments.filter(attachment => attachment.backlinks.some(backlink => backlink !== file.path)),
    };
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
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("灵感笔记已不存在，请刷新后重试");
    if (!file.path.startsWith(`${this.inboxRoot}/`) || this.isInspirationRecycleBinPath(file.path)) {
      throw new Error("只有收件箱中的灵感笔记可以移入工作台回收站");
    }
    if (this.frontmatterText(node, "refinement_status") === "refining") {
      throw new Error("整理任务正在执行，请等待它结束后再移入回收站");
    }
    const relativePath = file.path.slice(`${this.inboxRoot}/`.length);
    const destination = normalizePath(`${this.recycleBinRoot}/${relativePath}`);
    if (this.app.vault.getAbstractFileByPath(destination)) {
      throw new Error(`回收站中已存在同路径笔记：${destination}`);
    }
    const parent = destination.includes("/") ? destination.slice(0, destination.lastIndexOf("/")) : "";
    if (parent) await this.ensureVaultFolder(parent);
    await this.app.vault.rename(file, destination);
    if (this.context.getSelectedNode()?.path === node.path) {
      this.context.setSelectedNode(null);
      this.plugin.store.patch({ selectedFilePath: null });
    }
    this.plugin.logBus.append("info", "inspiration.recycle", `moved: ${node.path} -> ${destination}`);
    new Notice(`已移入工作台回收站：${node.title}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.context.renderNavigator();
    this.context.renderMain();
    this.context.renderContext();
  }

  async restoreInspirationFromRecycleBin(node: KnowledgeNodeViewModel): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("回收站笔记已不存在，请刷新后重试");
    const prefix = `${this.recycleBinRoot}/`;
    if (!file.path.startsWith(prefix)) throw new Error("这不是工作台回收站中的灵感笔记");
    const destination = normalizePath(`${this.inboxRoot}/${file.path.slice(prefix.length)}`);
    if (this.app.vault.getAbstractFileByPath(destination)) {
      throw new Error(`原位置已存在同名笔记，拒绝覆盖：${destination}`);
    }
    const parent = destination.includes("/") ? destination.slice(0, destination.lastIndexOf("/")) : "";
    if (parent) await this.ensureVaultFolder(parent);
    await this.app.vault.rename(file, destination);
    this.plugin.logBus.append("info", "inspiration.recycle", `restored: ${node.path} -> ${destination}`);
    new Notice(`已恢复到原收件箱路径：${node.title}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.context.renderNavigator();
    this.context.renderMain();
    this.context.renderContext();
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
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("回收站笔记已不存在，请刷新后重试");
    if (!this.isInspirationRecycleBinPath(file.path)) throw new Error("彻底删除只允许在工作台回收站内进行");
    const latestPreflight = this.permanentDeletionPreflight(file);
    const safeAttachmentPaths = new Set(latestPreflight.exclusiveAttachments.map(attachment => attachment.path));
    const attachmentPaths = [...new Set(requestedAttachmentPaths)].filter(pathValue => safeAttachmentPaths.has(pathValue));
    await this.app.vault.delete(file);
    for (const attachmentPath of attachmentPaths) {
      const attachment = this.app.vault.getAbstractFileByPath(attachmentPath);
      if (attachment instanceof TFile) {
        try {
          // 独占附件转入回收区，防止因反链元数据缓存滞后造成无法挽回的误杀 (P1-03)
          await this.app.vault.trash(attachment, true);
        } catch {
          await this.app.vault.delete(attachment);
        }
      }
    }
    if (this.context.getSelectedNode()?.path === node.path) {
      this.context.setSelectedNode(null);
      this.plugin.store.patch({ selectedFilePath: null });
    }
    this.plugin.logBus.append("info", "inspiration.recycle", `permanently deleted: ${node.path}; exclusive attachments deleted: ${attachmentPaths.length}`);
    new Notice(`已彻底删除：${node.title}${attachmentPaths.length ? `；已清理 ${attachmentPaths.length} 个独占附件` : ""}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.context.renderNavigator();
    this.context.renderMain();
    this.context.renderContext();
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
    const value = file.frontmatter[key];
    if (typeof value === "string" || typeof value === "number") return String(value);
    return "";
  }

  frontmatterValue(file: KnowledgeNodeViewModel, key: string): unknown {
    return file.frontmatter[key];
  }

  normalizeInspirationMediaRef(value: unknown): InspirationMediaRef | null {
    const normalizeString = (candidate: unknown): { value: string; remote: boolean } | null => {
      if (typeof candidate !== "string") return null;
      const text = candidate.trim().replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim();
      if (!text || text.includes("\0")) return null;
      if (/^https?:\/\//i.test(text)) return { value: text, remote: true };
      if (/^(?:[a-z]:[\\/]|[\\/]{1,2})/i.test(text)) return null;
      const pathValue = normalizePath(text.replace(/^\.\//, ""));
      return pathValue ? { value: pathValue, remote: false } : null;
    };

    if (typeof value === "string") {
      const normalized = normalizeString(value);
      return normalized ? { ...normalized } : null;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;

    const record = value as Record<string, unknown>;
    const localCandidate = ["local_path", "localPath", "path"].map(key => record[key]).find(Boolean);
    const remoteCandidate = ["url", "src", "currentSrc", "urlDefault", "urlPre", "url_pre", "original", "originalUrl"]
      .map(key => record[key])
      .find(Boolean);
    const local = normalizeString(localCandidate);
    const remote = normalizeString(remoteCandidate);
    const selected = remote?.remote ? remote : local;
    if (!selected) return null;
    const alt = typeof record.alt === "string" ? record.alt.trim() : typeof record.title === "string" ? record.title.trim() : "";
    return {
      value: selected.value,
      remote: selected.remote,
      localPath: local && !local.remote ? local.value : undefined,
      alt: alt || undefined,
    };
  }

  inspirationMedia(file: KnowledgeNodeViewModel): InspirationMediaViewModel {
    const frontmatter = file.frontmatter as Record<string, unknown>;
    const refs: InspirationMediaRef[] = [];
    const coverRefs: InspirationMediaRef[] = [];
    const seen = new Set<string>();
    const addRef = (value: unknown, cover = false): void => {
      if (Array.isArray(value)) {
        value.forEach(item => addRef(item, cover));
        return;
      }
      const ref = this.normalizeInspirationMediaRef(value);
      if (!ref) return;
      const key = `${ref.remote ? "remote" : "vault"}:${ref.value}:${ref.localPath ?? ""}`;
      if (!seen.has(key)) {
        seen.add(key);
        refs.push(ref);
      }
      if (cover && !coverRefs.some(item => `${item.remote}:${item.value}` === `${ref.remote}:${ref.value}`)) coverRefs.push(ref);
    };
    const readPacket = (packet: unknown): void => {
      if (!packet || typeof packet !== "object" || Array.isArray(packet)) return;
      const record = packet as Record<string, unknown>;
      for (const key of ["cover_image", "coverImage", "cover"]) addRef(record[key], true);
      for (const key of ["images", "image_list", "imageList"]) addRef(record[key]);
      readPacket(record.media);
    };

    for (const key of ["cover_image", "coverImage", "cover"]) addRef(this.frontmatterValue(file, key), true);
    for (const key of ["images", "image_list", "imageList"]) addRef(this.frontmatterValue(file, key));
    for (const key of ["evidence_packet", "evidencePacket", "evidence"]) readPacket(frontmatter[key]);
    readPacket(frontmatter.media);

    const abstract = this.app.vault.getAbstractFileByPath(file.path);
    if (abstract instanceof TFile) {
      const cache = this.app.metadataCache.getFileCache(abstract);
      for (const embed of cache?.embeds ?? []) {
        if (typeof embed.link === "string") addRef(embed.link);
      }
    }

    return { refs, cover: coverRefs[0] ?? refs[0] ?? null };
  }

  resolveInspirationMediaSrc(file: KnowledgeNodeViewModel, ref: InspirationMediaRef): string | null {
    const rawPaths = (ref.remote ? [ref.value, ref.localPath] : [ref.localPath, ref.value])
      .filter((value): value is string => Boolean(value));
    const parentPath = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
    for (const rawPath of rawPaths) {
      const normalized = normalizePath(rawPath);
      const candidates = [
        parentPath ? normalizePath(`${parentPath}/${normalized}`) : normalized,
        normalized,
      ];
      for (const candidate of candidates) {
        const abstract = this.app.vault.getAbstractFileByPath(candidate);
        if (abstract instanceof TFile) return this.app.vault.getResourcePath(abstract);
      }
    }
    return ref.remote ? ref.value : null;
  }

  inspirationSourceUrl(file: KnowledgeNodeViewModel): string {
    for (const key of ["source_url", "sourceUrl", "url", "canonical_url", "canonicalUrl"]) {
      const value = this.frontmatterText(file, key).trim();
      if (/^https?:\/\//i.test(value)) return value;
    }
    return "";
  }

  inspirationStatus(file: KnowledgeNodeViewModel): { label: string; className: string } {
    const refinementStatus = this.frontmatterText(file, "refinement_status");
    const legacyStatus = this.frontmatterText(file, "status") || file.lifecycleStatus || "captured";
    const reviewState = this.frontmatterText(file, "review_state");
    if (reviewState === "historical") return { label: "历史资料", className: "is-captured" };
    if (reviewState === "duplicate") return { label: "来源证据", className: "is-captured" };
    if (!["archived", "refined", "reviewed", "scheduled"].includes(legacyStatus)
      && !["refined", "refining", "failed", "blocked", "interrupted"].includes(refinementStatus)) {
      if (reviewState === "awaiting_execution") return { label: "待落实", className: "is-pending" };
      if (reviewState === "awaiting_verification") return { label: "待复核", className: "is-pending" };
    }
    const status = legacyStatus === "archived"
      ? "archived"
      : ["refined", "refining", "failed", "blocked", "interrupted"].includes(refinementStatus)
        ? refinementStatus
        : legacyStatus;
    const labels: Record<string, string> = {
      captured: "已捕获",
      candidate: "待整理",
      refining: "整理中",
      refined: "已整理",
      failed: "整理失败",
      blocked: "整理受阻",
      interrupted: "整理中断",
      scheduled: "已挂接计划",
      archived: "已归档",
      pending: "待整理",
      reviewed: "已整理",
      draft_pending_confirm: "待确认",
      synced: "已入库",
      captured_local_ack_pending: "同步待确认",
      bridge_queued_local_captured: "本机已接收",
    };
    const className = ["failed", "blocked", "interrupted"].includes(status)
      ? "is-failed"
      : status === "archived"
      ? "is-captured"
      : ["candidate", "refining", "pending", "captured"].includes(status)
      ? "is-pending"
      : ["refined", "scheduled", "reviewed", "synced"].includes(status)
      ? "is-synced"
      : "is-captured";
    return { label: labels[status] ?? status, className };
  }

  inspirationCapturedTime(file: KnowledgeNodeViewModel): number {
    const value = this.frontmatterText(file, "captured_at") || this.frontmatterText(file, "created_at");
    const stamp = value ? Date.parse(value) : NaN;
    return Number.isFinite(stamp) ? stamp : file.mtime;
  }

  inspirationDate(file: KnowledgeNodeViewModel): string {
    const capturedAt = this.frontmatterText(file, "captured_at") || this.frontmatterText(file, "created_at");
    const date = capturedAt ? new Date(capturedAt) : new Date(file.mtime);
    if (Number.isNaN(date.getTime())) return "时间未知";
    return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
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
    const explicit = this.frontmatterText(file, "freshness").toLowerCase();
    if (explicit === "hot" || explicit === "fresh" || explicit === "新鲜") return { label: "新鲜", className: "is-fresh" };
    if (explicit === "warm" || explicit === "recent" || explicit === "近期") return { label: "近期", className: "is-recent" };
    if (explicit === "evergreen" || explicit === "常青") return { label: "常青", className: "is-evergreen" };
    if (explicit === "expired" || explicit === "stale" || explicit === "过期") return { label: "过期", className: "is-expired" };
    const capturedAt = this.frontmatterText(file, "captured_at") || this.frontmatterText(file, "created_at");
    const date = capturedAt ? new Date(capturedAt) : new Date(file.mtime);
    const ageDays = Number.isFinite(date.getTime()) ? Math.max(0, (Date.now() - date.getTime()) / 86400000) : Infinity;
    if (ageDays <= 3) return { label: "新鲜", className: "is-fresh" };
    if (ageDays <= 14) return { label: "近期", className: "is-recent" };
    return { label: "沉淀", className: "is-evergreen" };
  }

  inspirationValue(file: KnowledgeNodeViewModel): string {
    const raw = this.frontmatterText(file, "value_score") || this.frontmatterText(file, "priority");
    const score = Number(raw);
    return Number.isFinite(score) && raw.trim() ? `价值 ${score}` : "价值未评估";
  }

  inspirationSummary(file: KnowledgeNodeViewModel): string {
    for (const key of ["summary", "excerpt", "preview", "description"]) {
      const value = this.frontmatterText(file, key).replace(/\s+/g, " ").trim();
      if (value) return value.slice(0, 92);
    }
    const source = this.frontmatterText(file, "source");
    return source ? `来源：${source}` : "点击打开来源笔记，继续补充这张灵感卡";
  }

  inspirationDisplayTitle(file: KnowledgeNodeViewModel): string {
    const generic = /^(?:x\s*情报|x\s*动态|@?[\w.-]+\s+x\s*动态)$/iu;
    for (const key of ["title_zh", "topic_title", "title"]) {
      const value = this.frontmatterText(file, key).replace(/\s+/g, " ").trim();
      if (value && !generic.test(value)) return value;
    }
    if (file.title && !generic.test(file.title.trim())) return file.title;
    const summary = this.inspirationSummary(file).replace(/\s+/g, " ").trim();
    if (summary && !summary.startsWith("来源：") && !summary.startsWith("点击打开")) {
      return summary.slice(0, 56).replace(/[，。；;:,：\s]+$/u, "");
    }
    return file.basename;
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

  private attachInspirationRailDragScroll(scroller: HTMLDivElement): void {
    const DRAG_THRESHOLD_PX = 5;
    const VELOCITY_WINDOW_MS = 100;
    const RELEASE_PAUSE_CUTOFF_MS = 85;
    const MIN_GLIDE_VELOCITY = 0.08;
    const MAX_GLIDE_VELOCITY = 3.2;
    const STOP_VELOCITY = 0.025;
    const FRICTION_PER_FRAME = 0.925;

    let activePointerId: number | null = null;
    let startX = 0;
    let startY = 0;
    let startScrollLeft = 0;
    let pendingScrollLeft = 0;
    let isDragging = false;
    let hasDragged = false;
    let suppressClickUntil = 0;

    let samples: Array<{ x: number; t: number }> = [];
    let velocity = 0;
    let dragRafId: number | null = null;
    let momentumRafId: number | null = null;

    const cancelAnimations = (): void => {
      if (dragRafId !== null) {
        cancelAnimationFrame(dragRafId);
        dragRafId = null;
      }
      if (momentumRafId !== null) {
        cancelAnimationFrame(momentumRafId);
        momentumRafId = null;
      }
      scroller.classList.remove("is-gliding");
    };

    const maxScrollLeft = (): number => Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const clampScrollLeft = (value: number): number => Math.min(maxScrollLeft(), Math.max(0, value));

    const flushPendingScroll = (): void => {
      dragRafId = null;
      scroller.scrollLeft = clampScrollLeft(pendingScrollLeft);
    };

    const computeReleaseVelocity = (now: number): number => {
      if (samples.length < 2) return 0;
      const latest = samples[samples.length - 1];
      if (now - latest.t > RELEASE_PAUSE_CUTOFF_MS) return 0;
      const oldest = samples[0];
      const dt = latest.t - oldest.t;
      if (dt < 8) return 0;
      return Math.max(-MAX_GLIDE_VELOCITY, Math.min(MAX_GLIDE_VELOCITY, (oldest.x - latest.x) / dt));
    };

    const startMomentum = (): void => {
      let virtualScrollLeft = scroller.scrollLeft;
      let prevFrameTime = performance.now();
      scroller.classList.add("is-gliding");
      const step = (now: number): void => {
        if (!scroller.isConnected) {
          scroller.classList.remove("is-gliding");
          momentumRafId = null;
          return;
        }
        const dt = Math.min(34, Math.max(1, now - prevFrameTime));
        prevFrameTime = now;
        virtualScrollLeft = clampScrollLeft(virtualScrollLeft + velocity * dt);
        const hitEdge = (virtualScrollLeft <= 0 && velocity < 0) || (virtualScrollLeft >= maxScrollLeft() && velocity > 0);
        scroller.scrollLeft = virtualScrollLeft;
        velocity *= Math.pow(FRICTION_PER_FRAME, dt / 16.667);
        if (hitEdge || Math.abs(velocity) < STOP_VELOCITY) {
          velocity = 0;
          scroller.classList.remove("is-gliding");
          momentumRafId = null;
          return;
        }
        momentumRafId = requestAnimationFrame(step);
      };
      momentumRafId = requestAnimationFrame(step);
    };

    const finishDrag = (e: PointerEvent): void => {
      if (activePointerId !== e.pointerId) return;
      activePointerId = null;
      if (scroller.hasPointerCapture?.(e.pointerId)) {
        try {
          scroller.releasePointerCapture(e.pointerId);
        } catch {
          // 释放指针捕获失败时安全忽略
        }
      }
      scroller.classList.remove("is-dragging");
      if (hasDragged) {
        suppressClickUntil = performance.now() + 120;
        if (dragRafId !== null) {
          cancelAnimationFrame(dragRafId);
          flushPendingScroll();
        }
        velocity = computeReleaseVelocity(performance.now());
        if (Math.abs(velocity) >= MIN_GLIDE_VELOCITY) {
          startMomentum();
        } else {
          velocity = 0;
        }
      }
      samples = [];
      isDragging = false;
      hasDragged = false;
    };

    scroller.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.pointerType && e.pointerType !== "mouse") return;
      if (e.button !== 0) return;
      const target = e.target as Element | null;
      if (target?.closest?.("button, a, summary, input, textarea, select")) return;

      cancelAnimations();
      velocity = 0;
      activePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      samples = [{ x: e.clientX, t: performance.now() }];
      startScrollLeft = scroller.scrollLeft;
      pendingScrollLeft = startScrollLeft;
      isDragging = true;
      hasDragged = false;
    });

    scroller.addEventListener("pointermove", (e: PointerEvent) => {
      if (!isDragging || activePointerId !== e.pointerId) return;
      if (scroller.scrollWidth <= scroller.clientWidth) return;

      const dxTotal = e.clientX - startX;
      const dyTotal = e.clientY - startY;
      if (!hasDragged) {
        if (Math.hypot(dxTotal, dyTotal) < DRAG_THRESHOLD_PX) return;
        if (Math.abs(dyTotal) > Math.abs(dxTotal) * 1.4 && Math.abs(dxTotal) < 12) {
          activePointerId = null;
          isDragging = false;
          samples = [];
          return;
        }
        hasDragged = true;
        scroller.classList.add("is-dragging");
        scroller.setPointerCapture?.(e.pointerId);
      }

      const now = performance.now();
      samples.push({ x: e.clientX, t: now });
      while (samples.length > 2 && now - samples[0].t > VELOCITY_WINDOW_MS) {
        samples.shift();
      }

      pendingScrollLeft = startScrollLeft - dxTotal;
      if (dragRafId === null) {
        dragRafId = requestAnimationFrame(flushPendingScroll);
      }
    });

    scroller.addEventListener("pointerup", finishDrag);
    scroller.addEventListener("pointercancel", finishDrag);
    scroller.addEventListener("dragstart", (e: DragEvent) => {
      e.preventDefault();
    });
    scroller.addEventListener("click", (e: MouseEvent) => {
      if (performance.now() <= suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, { capture: true });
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
    const primaryActions = actions.createDiv({ cls: "aos-inspiration-card-primary-actions" });
    const deepen = primaryActions.createEl("button", {
      cls: "aos-inspiration-card-action is-primary",
      attr: {
        type: "button",
        title: lifecycleStatus === "refining"
          ? "整理任务正在执行"
          : refinementFailed
          ? `${refinementError || "上一轮整理未完成"}；点击重新提交`
          : "提交权威整理任务，生成正式笔记草稿、归类建议与下一步",
        "aria-label": lifecycleStatus === "refining" ? "灵感卡正在整理" : refinementFailed ? "重新整理这张灵感卡" : "整理这张灵感卡",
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
    const more = actions.createEl("details", { cls: "aos-inspiration-card-more" });
    more.setAttribute("aria-label", "灵感卡更多操作");
    const moreSummary = more.createEl("summary", {
      cls: "aos-inspiration-card-action aos-inspiration-card-more-toggle",
      attr: { title: "展开立项、状态和原帖操作", "aria-label": "展开灵感卡更多操作" },
    });
    this.appendInspirationActionContent(moreSummary, "更多", "more-horizontal");
    const secondaryActions = more.createDiv({ cls: "aos-inspiration-card-secondary-actions" });
    more.addEventListener("click", event => event.stopPropagation());

    const promote = secondaryActions.createEl("button", {
      cls: "aos-inspiration-card-action is-primary",
      attr: { type: "button", title: "打开来源笔记，准备进入对应工作台", "aria-label": "从灵感卡立项" },
    });
    this.appendInspirationActionContent(promote, "立项", "folder");
    promote.addEventListener("click", event => {
      event.stopPropagation();
      void this.context.openNode(file).then(() => new Notice(`已打开「${displayTitle}」，可以继续说“立项”`));
    });
    const discuss = secondaryActions.createEl("button", {
      cls: "aos-inspiration-card-action",
      attr: { type: "button", title: "只在 Copilot 中讨论，不提交第二个整理任务", "aria-label": "在 Copilot 中讨论" },
    });
    this.appendInspirationActionContent(discuss, "讨论", "message-circle");
    discuss.addEventListener("click", event => {
      event.stopPropagation();
      void this.context.openGlobalAgentDock(this.buildInspirationPrompt(file), file).then(sent => {
        new Notice(
          sent
            ? `已把「${displayTitle}」交给 Copilot 讨论；未重复提交整理任务`
            : `已打开「${displayTitle}」；请在 Copilot 侧栏继续讨论`,
          4500,
        );
      });
    });
    if (passiveRadarSignal) {
      const register = secondaryActions.createEl("button", {
        cls: "aos-inspiration-card-action is-primary",
        attr: { type: "button", title: "把这条高价值情报正式登记为灵感卡", "aria-label": "登记为灵感卡" },
      });
      this.appendInspirationActionContent(register, "挂入灵感", "lightbulb");
      register.addEventListener("click", event => {
        event.stopPropagation();
        void this.promoteInboxCandidate(file);
      });
      const dismiss = secondaryActions.createEl("button", {
        cls: "aos-inspiration-card-action",
        attr: { type: "button", title: "保留原始情报，但不再显示在高价值雷达轨", "aria-label": "忽略这条雷达信号" },
      });
      this.appendInspirationActionContent(dismiss, "忽略", "archive");
      dismiss.addEventListener("click", event => {
        event.stopPropagation();
        void this.updateInspirationStatus(file, "archived");
      });
    } else if (lifecycleStatus === "archived") {
      const restore = secondaryActions.createEl("button", {
        cls: "aos-inspiration-card-action",
        attr: { type: "button", title: "将灵感卡恢复到待整理轨", "aria-label": "恢复灵感卡" },
      });
      this.appendInspirationActionContent(restore, "恢复", "rotate-ccw");
      restore.addEventListener("click", event => {
        event.stopPropagation();
        void this.updateInspirationStatus(file, "candidate");
      });
    } else {
      const derivedNotePath = this.frontmatterText(effectiveFile, "derived_note_path").trim();
      if (derivedNotePath) {
        const openDraft = secondaryActions.createEl("button", {
          cls: "aos-inspiration-card-action is-primary",
          attr: { type: "button", title: "打开整理任务产出的正式笔记草稿", "aria-label": "查看整理成稿" },
        });
        this.appendInspirationActionContent(openDraft, "查看成稿", "file-check");
        openDraft.addEventListener("click", event => {
          event.stopPropagation();
          this.context.openFileByPath(derivedNotePath);
        });
      }
      const archive = secondaryActions.createEl("button", {
        cls: "aos-inspiration-card-action",
        attr: { type: "button", title: "保留原笔记，但从默认灵感轨和日程候选池移除", "aria-label": "归档灵感卡" },
      });
      this.appendInspirationActionContent(archive, "归档", "archive");
      archive.addEventListener("click", event => {
        event.stopPropagation();
        void this.updateInspirationStatus(file, "archived");
      });
    }
    const recycle = secondaryActions.createEl("button", {
      cls: "aos-inspiration-card-action is-danger",
      attr: {
        type: "button",
        title: "移入工作台回收站；保留双链与附件，可在回收站恢复",
        "aria-label": "将灵感卡移入工作台回收站",
      },
    });
    this.appendInspirationActionContent(recycle, "回收站", "trash-2");
    recycle.addEventListener("click", event => {
      event.stopPropagation();
      this.openInspirationRecycleModal(file);
    });
    const sourceUrl = this.inspirationSourceUrl(file);
    if (sourceUrl) {
      const sourceLink = secondaryActions.createEl("a", {
        cls: "aos-inspiration-card-action",
        attr: { title: "打开已记录的来源链接；不会触发新的采集任务", "aria-label": "打开原帖" },
      });
      this.appendInspirationActionContent(sourceLink, "原帖", "external-link");
      sourceLink.href = sourceUrl;
      sourceLink.target = "_blank";
      sourceLink.rel = "noopener noreferrer";
      sourceLink.addEventListener("click", event => event.stopPropagation());
      sourceLink.addEventListener("keydown", event => event.stopPropagation());
    }

    const open = (): void => void this.context.openNode(file);
    card.addEventListener("click", event => {
      if ((event.target as Element | null)?.closest("button, a")) return;
      open();
    });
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
      if (bucket.id === "radar" && allRadarTotal > 12) {
        heading.createSpan({
          cls: "aos-inspiration-rail-count",
          text: this.radarRailExpanded ? `${bucketFiles.length} 张 (全展开)` : `${bucketFiles.length} / ${allRadarTotal} 张`,
        });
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
      } else {
        heading.createSpan({ cls: "aos-inspiration-rail-count", text: `${bucketFiles.length} 张` });
      }
      const scroller = rail.createDiv({ cls: "aos-inspiration-rail-scroller" });
      const track = scroller.createDiv({ cls: "aos-inspiration-rail-track" });
      if (bucketFiles.length === 0) {
        track.createDiv({ cls: "aos-inspiration-rail-empty", text: "暂无卡片 · 等待新的灵感进入" });
      } else {
        bucketFiles.sort((a, b) => this.inspirationCapturedTime(b) - this.inspirationCapturedTime(a)).forEach(file => this.renderInspirationCard(track, file));
      }
      this.attachInspirationRailDragScroll(scroller);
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
    const refresh = this.createWorkbenchActionButton(actions, "刷新", "refresh-cw", "is-quiet", "重新读取灵感轨");
    refresh.addEventListener("click", () => this.context.renderMain());
    const openInbox = this.createWorkbenchActionButton(actions, "打开收件箱", "inbox", "is-quiet", "打开收件箱目录");
    openInbox.addEventListener("click", () => this.context.selectFolder(this.inboxRoot));

    const files = this.getInspirationFiles(true);
    const recycleFiles = this.getInspirationRecycleFiles();
    const openRecycleBin = this.createWorkbenchActionButton(
      actions,
      `回收站 (${recycleFiles.length})`,
      "trash-2",
      "is-quiet",
      "查看、恢复或彻底删除已回收的灵感笔记",
    );
    openRecycleBin.addEventListener("click", () => this.openRecycleBin());
    const candidates = this.getInboxCaptureCandidates();
    const railFiles = this.getRailFiles();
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
        }
      }
    }
    this.renderInboxCandidatePanel(panel, candidates);
  }

  private renderInspirationRecycleBinPage(page: HTMLDivElement): void {
    const recycleFiles = this.getInspirationRecycleFiles();
    const archivedFiles = this.getInspirationFiles(true)
      .filter(file => this.frontmatterText(file, "status") === "archived");
    const heading = page.createDiv({ cls: "aos-page-heading" });
    const headingText = heading.createDiv();
    headingText.createDiv({ cls: "aos-page-title", text: "回收站与归档" });
    headingText.createDiv({
      cls: "aos-page-subtitle",
      text: "回收站用于删除前恢复；归档仅隐藏于默认灵感轨，原笔记仍留在原路径。",
    });
    const actions = heading.createDiv({ cls: "aos-page-heading-actions" });
    const back = this.createWorkbenchActionButton(actions, "返回灵感区", "arrow-left", "is-quiet", "返回默认灵感轨");
    back.addEventListener("click", () => {
      this.inspirationRecycleOpen = false;
      this.context.renderModeRail();
      this.context.renderMain();
    });
    const refresh = this.createWorkbenchActionButton(actions, "刷新", "refresh-cw", "is-quiet", "重新读取回收站和归档状态");
    refresh.addEventListener("click", () => this.context.renderMain());

    const stats = page.createDiv({ cls: "aos-inspiration-stats" });
    this.context.metric(stats, "待恢复 / 待删", `${recycleFiles.length}`, recycleFiles.length ? "已实际移入工作台回收站" : "当前没有待删除笔记");
    this.context.metric(stats, "已归档", `${archivedFiles.length}`, archivedFiles.length ? "保留原文，可恢复到灵感轨" : "当前没有已归档灵感");

    const panel = page.createDiv({ cls: "aos-panel aos-inspiration-panel aos-inspiration-recycle-panel" });
    panel.createDiv({
      cls: "aos-panel-note",
      text: "不会自动把归档笔记移进回收站，也不会改写双链。归档和回收站是两条不同、可逆的生命周期。",
    });
    this.renderRecycleBinSection(panel, "待恢复 / 彻底删除", "trash-2", recycleFiles, file => {
      const itemActions = [
        { label: "打开", icon: "external-link", run: () => void this.context.openNode(file) },
        { label: "恢复", icon: "rotate-ccw", run: () => void this.restoreInspirationFromRecycleBin(file) },
        { label: "彻底删除", icon: "trash", danger: true, run: () => this.openPermanentDeleteModal(file) },
      ];
      return itemActions;
    }, "回收站为空：只有点击“回收站”操作后真正移入的灵感笔记会出现在这里。", true);
    this.renderRecycleBinSection(panel, "已归档灵感", "archive", archivedFiles, file => {
      const itemActions = [
        { label: "打开", icon: "external-link", run: () => void this.context.openNode(file) },
        { label: "恢复灵感", icon: "rotate-ccw", run: () => void this.updateInspirationStatus(file, "candidate") },
        { label: "移入回收站", icon: "trash-2", run: () => void this.moveInspirationToRecycleBin(file) },
        { label: "彻底删除", icon: "trash", danger: true, run: () => this.openPermanentDeleteModal(file) },
      ];
      return itemActions;
    }, "暂无已归档灵感。");
  }

  private async emptyRecycleBin(files: KnowledgeNodeViewModel[]): Promise<void> {
    if (!files.length) return;
    try {
      for (const f of files) {
        const abstractFile = this.app.vault.getAbstractFileByPath(f.path);
        if (abstractFile) {
          await this.app.vault.delete(abstractFile, true);
        }
      }
      new Notice(`已彻底清空回收站（已清理 ${files.length} 篇笔记）`);
      this.context.renderMain();
    } catch (e) {
      new Notice(`清空回收站失败：${e instanceof Error ? e.message : String(e)}`);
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
    const titleGroup = heading.createDiv({ cls: "aos-inspiration-recycle-title-group", attr: { style: "display: flex; align-items: center; gap: 8px;" } });
    const icon = titleGroup.createSpan({ cls: "aos-inspiration-recycle-heading-icon" });
    setIcon(icon, iconName);
    titleGroup.createSpan({ cls: "aos-panel-title", text: title });
    titleGroup.createSpan({ cls: "aos-inspiration-month-count", text: `${files.length} 条` });

    if (allowEmptyAll && files.length > 0) {
      const emptyBtn = heading.createEl("button", {
        cls: "aos-btn aos-btn-danger aos-btn-compact",
        text: "一键清空回收站",
        attr: { style: "margin-left: auto; font-size: 11px; padding: 3px 8px;" },
      });
      emptyBtn.addEventListener("click", () => void this.emptyRecycleBin(files));
    }
    if (!files.length) {
      section.createDiv({ cls: "aos-empty-state", text: emptyText });
      return;
    }
    const list = section.createDiv({ cls: "aos-inspiration-list" });
    for (const file of files) {
      const row = list.createDiv({ cls: "aos-inspiration-row aos-inspiration-recycle-row" });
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
        button.addEventListener("click", action.run);
      }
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
    return [
      "请整理当前上下文中的这条收件箱素材，作为 Aetheric OS 的灵感卡处理。",
      `来源笔记：${file.path}`,
      "先不要改写、移动、覆盖或删除原始卷宗，也不要直接创建正式笔记。请在当前对话输出：",
      "1. 一句话核心；",
      "2. 3–7 条高密度事实或方法；",
      "3. 可迁移到我的项目/写作/生活的灵感；",
      "4. 建议归入的领域与关键词；",
      "5. 是否值得深化为正式笔记，以及推荐落点；",
      "6. 一个可排入日程的最小下一步。",
      "如果素材价值很低或已经过时，请明确标记并给出归档建议。等我说“落库”后，再按工作台流程写入。",
    ].join("\n");
  }

  async addInspiration(text: string, metadata: { sourceNotePath?: string; area?: string } = {}): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    const now = new Date();
    const yearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const dateStamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}${String(now.getMilliseconds()).padStart(3, "0")}`;
    const safeTitle = trimmed.replace(/[\\/:*?"<>|\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48) || "未命名灵感";
    const folderPath = `${this.inspirationInbox}/${yearMonth}`;
    await this.ensureVaultFolder(folderPath);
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

  private async ensureVaultFolder(folderPath: string): Promise<void> {
    const parts = normalizePath(folderPath).split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (!existing) await this.app.vault.createFolder(current);
      else if (!(existing instanceof TFolder)) throw new Error(`目标路径不是目录: ${current}`);
    }
  }
}
