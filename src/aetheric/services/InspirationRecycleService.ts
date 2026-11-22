import { App, Notice, TFile, normalizePath } from "obsidian";
import { getFrontmatterText } from "../InspirationMetadata";
import type {
  PermanentDeletionPreflight,
  RecycleAttachmentCandidate,
} from "../pages/InspirationModals";
import type { KnowledgeNodeViewModel } from "../types";
import { ensureVaultFolder } from "../VaultFsUtils";

export interface InspirationRecycleServiceHost {
  app: App;
  plugin: any;
  getInboxRoot: () => string;
  getRecycleBinRoot: () => string;
  getSelectedNodePath: () => string | null;
  clearSelectedNode: () => void;
  refreshAfterChange: () => void;
}

/**
 * InspirationRecycleService owns safe move/restore/preflight/permanent-delete
 * Vault operations for Inspiration inbox notes.
 */
export class InspirationRecycleService {
  constructor(private readonly host: InspirationRecycleServiceHost) {}

  isRecycleBinPath(path: string): boolean {
    const normalized = normalizePath(path);
    const root = this.host.getRecycleBinRoot();
    return normalized === root || normalized.startsWith(`${root}/`);
  }

  knownBacklinkPaths(file: TFile): string[] {
    const resolvedLinks = this.host.app.metadataCache.resolvedLinks;
    return Object.entries(resolvedLinks)
      .filter(([sourcePath, destinations]) => sourcePath !== file.path && (destinations[file.path] ?? 0) > 0)
      .map(([sourcePath]) => sourcePath)
      .sort((a, b) => a.localeCompare(b, "zh-CN"));
  }

  permanentDeletionPreflight(file: TFile): PermanentDeletionPreflight {
    const cache = this.host.app.metadataCache.getFileCache(file);
    const attachmentPaths = new Set<string>();
    for (const reference of [...(cache?.embeds ?? []), ...(cache?.frontmatterLinks ?? [])]) {
      const target = this.host.app.metadataCache.getFirstLinkpathDest(reference.link, file.path);
      if (target && target.extension.toLowerCase() !== "md") attachmentPaths.add(target.path);
    }
    const attachments = [...attachmentPaths]
      .map(pathValue => this.host.app.vault.getAbstractFileByPath(pathValue))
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

  private async moveSingleToRecycleBin(node: KnowledgeNodeViewModel): Promise<string> {
    const file = this.host.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("灵感笔记已不存在，请刷新后重试");
    const inboxRoot = this.host.getInboxRoot();
    const recycleBinRoot = this.host.getRecycleBinRoot();
    if (!file.path.startsWith(`${inboxRoot}/`) || this.isRecycleBinPath(file.path)) {
      throw new Error("只有收件箱中的灵感笔记可以移入工作台回收站");
    }
    if (getFrontmatterText(node, "refinement_status") === "refining") {
      throw new Error("整理任务正在执行，请等待它结束后再移入回收站");
    }
    const relativePath = file.path.slice(`${inboxRoot}/`.length);
    const destination = normalizePath(`${recycleBinRoot}/${relativePath}`);
    if (this.host.app.vault.getAbstractFileByPath(destination)) {
      throw new Error(`回收站中已存在同路径笔记：${destination}`);
    }
    const parent = destination.includes("/") ? destination.slice(0, destination.lastIndexOf("/")) : "";
    if (parent) await ensureVaultFolder(this.host.app, parent);
    await this.host.app.vault.rename(file, destination);
    if (this.host.getSelectedNodePath() === node.path) {
      this.host.clearSelectedNode();
      this.host.plugin.store.patch({ selectedFilePath: null });
    }
    this.host.plugin.logBus.append("info", "inspiration.recycle", `moved: ${node.path} -> ${destination}`);
    return destination;
  }

  async moveToRecycleBin(node: KnowledgeNodeViewModel): Promise<void> {
    await this.moveSingleToRecycleBin(node);
    new Notice(`已移入工作台回收站：${node.title}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.host.refreshAfterChange();
  }

  async moveManyToRecycleBin(nodes: readonly KnowledgeNodeViewModel[]): Promise<{ moved: number; failed: number }> {
    let moved = 0;
    let failed = 0;
    for (const node of nodes) {
      try {
        await this.moveSingleToRecycleBin(node);
        moved += 1;
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        this.host.plugin.logBus.append("warn", "inspiration.recycle", `batch skip ${node.path}: ${message}`);
      }
    }
    if (moved > 0) {
      new Notice(
        failed > 0
          ? `已批量移入回收站 ${moved} 张（跳过 ${failed} 张）`
          : `已批量移入工作台回收站：${moved} 张`,
      );
      await new Promise(resolve => window.setTimeout(resolve, 140));
      this.host.refreshAfterChange();
    } else if (failed > 0) {
      new Notice(`未能移入回收站（${failed} 张跳过，可能正在整理中或路径冲突）`);
    }
    return { moved, failed };
  }

  batchDeletionPreflight(nodes: readonly KnowledgeNodeViewModel[]): PermanentDeletionPreflight {
    const targetPaths = new Set(nodes.map(node => normalizePath(node.path)));
    const backlinkSet = new Set<string>();
    const exclusiveMap = new Map<string, RecycleAttachmentCandidate>();
    const sharedMap = new Map<string, RecycleAttachmentCandidate>();
    for (const node of nodes) {
      const file = this.host.app.vault.getAbstractFileByPath(node.path);
      if (!(file instanceof TFile)) continue;
      const single = this.permanentDeletionPreflight(file);
      for (const link of single.backlinks) {
        if (!targetPaths.has(normalizePath(link))) backlinkSet.add(link);
      }
      for (const candidate of [...single.exclusiveAttachments, ...single.sharedAttachments]) {
        const externalRefs = candidate.backlinks.filter(b => !targetPaths.has(normalizePath(b)));
        if (externalRefs.length === 0) {
          exclusiveMap.set(candidate.path, candidate);
          sharedMap.delete(candidate.path);
        } else if (!exclusiveMap.has(candidate.path)) {
          sharedMap.set(candidate.path, candidate);
        }
      }
    }
    return {
      backlinks: [...backlinkSet].sort((a, b) => a.localeCompare(b, "zh-CN")),
      exclusiveAttachments: [...exclusiveMap.values()].sort((a, b) => a.path.localeCompare(b.path, "zh-CN")),
      sharedAttachments: [...sharedMap.values()].sort((a, b) => a.path.localeCompare(b.path, "zh-CN")),
    };
  }

  private async restoreSingleFromRecycleBin(node: KnowledgeNodeViewModel): Promise<string> {
    const file = this.host.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("回收站笔记已不存在，请刷新后重试");
    const prefix = `${this.host.getRecycleBinRoot()}/`;
    if (!file.path.startsWith(prefix)) throw new Error("这不是工作台回收站中的灵感笔记");
    const destination = normalizePath(`${this.host.getInboxRoot()}/${file.path.slice(prefix.length)}`);
    if (this.host.app.vault.getAbstractFileByPath(destination)) {
      throw new Error(`原位置已存在同名笔记，拒绝覆盖：${destination}`);
    }
    const parent = destination.includes("/") ? destination.slice(0, destination.lastIndexOf("/")) : "";
    if (parent) await ensureVaultFolder(this.host.app, parent);
    await this.host.app.vault.rename(file, destination);
    this.host.plugin.logBus.append("info", "inspiration.recycle", `restored: ${node.path} -> ${destination}`);
    return destination;
  }

  async restoreFromRecycleBin(node: KnowledgeNodeViewModel): Promise<void> {
    await this.restoreSingleFromRecycleBin(node);
    new Notice(`已恢复到原收件箱路径：${node.title}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.host.refreshAfterChange();
  }

  async restoreManyFromRecycleBin(nodes: readonly KnowledgeNodeViewModel[]): Promise<{ restored: number; failed: number }> {
    let restored = 0;
    let failed = 0;
    for (const node of nodes) {
      try {
        await this.restoreSingleFromRecycleBin(node);
        restored += 1;
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        this.host.plugin.logBus.append("warn", "inspiration.recycle", `batch restore skip ${node.path}: ${message}`);
      }
    }
    if (restored > 0) {
      new Notice(failed > 0 ? `已批量恢复 ${restored} 篇（跳过 ${failed} 篇）` : `已批量恢复到原收件箱：${restored} 篇`);
      await new Promise(resolve => window.setTimeout(resolve, 140));
      this.host.refreshAfterChange();
    } else if (failed > 0) {
      new Notice(`批量恢复失败（${failed} 篇与原位置重名或已不存在）`);
    }
    return { restored, failed };
  }

  private async permanentlyDeleteSingle(
    node: KnowledgeNodeViewModel,
    allowedAttachmentPaths: ReadonlySet<string>,
  ): Promise<number> {
    const file = this.host.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("回收站笔记已不存在，请刷新后重试");
    if (!this.isRecycleBinPath(file.path)) throw new Error("彻底删除只允许在工作台回收站内进行");
    const preflight = this.permanentDeletionPreflight(file);
    const localAttachmentPaths = [...preflight.exclusiveAttachments, ...preflight.sharedAttachments]
      .map(item => item.path)
      .filter(pathValue => allowedAttachmentPaths.has(pathValue));
    await this.host.app.vault.delete(file);
    let cleanedAttachments = 0;
    for (const attachmentPath of [...new Set(localAttachmentPaths)]) {
      const attachment = this.host.app.vault.getAbstractFileByPath(attachmentPath);
      if (attachment instanceof TFile) {
        try {
          // 独占附件转入回收区，防止因反链元数据缓存滞后造成无法挽回的误杀 (P1-03)
          await this.host.app.vault.trash(attachment, true);
        } catch {
          await this.host.app.vault.delete(attachment);
        }
        cleanedAttachments += 1;
      }
    }
    if (this.host.getSelectedNodePath() === node.path) {
      this.host.clearSelectedNode();
      this.host.plugin.store.patch({ selectedFilePath: null });
    }
    this.host.plugin.logBus.append("info", "inspiration.recycle", `permanently deleted: ${node.path}; exclusive attachments deleted: ${cleanedAttachments}`);
    return cleanedAttachments;
  }

  async permanentlyDelete(node: KnowledgeNodeViewModel, requestedAttachmentPaths: readonly string[]): Promise<void> {
    const file = this.host.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("回收站笔记已不存在，请刷新后重试");
    const latestPreflight = this.permanentDeletionPreflight(file);
    const safeAttachmentPaths = new Set(latestPreflight.exclusiveAttachments.map(attachment => attachment.path));
    const allowed = new Set(requestedAttachmentPaths.filter(pathValue => safeAttachmentPaths.has(pathValue)));
    const cleaned = await this.permanentlyDeleteSingle(node, allowed);
    new Notice(`已彻底删除：${node.title}${cleaned ? `；已清理 ${cleaned} 个独占附件` : ""}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.host.refreshAfterChange();
  }

  async permanentlyDeleteMany(
    nodes: readonly KnowledgeNodeViewModel[],
    requestedAttachmentPaths: readonly string[],
  ): Promise<{ deleted: number; failed: number }> {
    const aggregatePreflight = this.batchDeletionPreflight(nodes);
    const safeSet = new Set(aggregatePreflight.exclusiveAttachments.map(item => item.path));
    const allowed = new Set(requestedAttachmentPaths.filter(pathValue => safeSet.has(pathValue)));
    let deleted = 0;
    let failed = 0;
    let totalCleaned = 0;
    for (const node of nodes) {
      try {
        totalCleaned += await this.permanentlyDeleteSingle(node, allowed);
        deleted += 1;
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        this.host.plugin.logBus.append("warn", "inspiration.recycle", `batch permanent delete skip ${node.path}: ${message}`);
      }
    }
    if (deleted > 0) {
      const suffix = totalCleaned > 0 ? `（含 ${totalCleaned} 个独占附件）` : "";
      new Notice(
        failed > 0
          ? `已彻底清理 ${deleted} 篇笔记${suffix}（跳过 ${failed} 篇）`
          : `已彻底删除 ${deleted} 篇笔记${suffix}`,
      );
      await new Promise(resolve => window.setTimeout(resolve, 140));
      this.host.refreshAfterChange();
    } else if (failed > 0) {
      new Notice(`批量彻底删除失败（${failed} 篇无法删除）`);
    }
    return { deleted, failed };
  }
}
