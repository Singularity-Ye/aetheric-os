import { App, Notice, TFile, TFolder, normalizePath } from "obsidian";
import type ScriptoriumPlugin from "../../main";
import {
  NoteDeleteModal,
  NoteEditorModal,
  type NoteEditorDraft,
} from "../pages/NoteActionModals";
import type { KnowledgeNodeViewModel } from "../types";

export interface NoteVaultActionsContext {
  app: App;
  plugin: ScriptoriumPlugin;
  getSelectedFolderPath: () => string;
  getFallbackRootPath: () => string;
  getSelectedNodePath: () => string | null;
  clearSelectedNode: () => void;
  toNode: (path: string) => KnowledgeNodeViewModel | null;
  setSelectedNode: (node: KnowledgeNodeViewModel) => void;
  refreshAfterMutation: () => void;
}

/**
 * NoteVaultActions handles modal-backed note creation, editing, trashing,
 * and path validation on behalf of the workbench shell.
 */
export class NoteVaultActions {
  constructor(private readonly ctx: NoteVaultActionsContext) {}

  async openNoteEditorModal(node?: KnowledgeNodeViewModel): Promise<void> {
    if (node && node.extension.toLowerCase() !== "md") {
      new Notice("当前节点不是 Markdown 笔记，暂不提供全文编辑。");
      return;
    }
    const defaultFolder = node?.parentPath || this.ctx.getSelectedFolderPath() || this.ctx.getFallbackRootPath() || "";
    const defaultPath = node?.path || normalizePath(`${defaultFolder}/未命名笔记.md`);
    let content = node
      ? ""
      : ["---", "title: \"未命名笔记\"", "tags: []", "---", "", "# 未命名笔记", "", "在这里开始记录。", ""].join("\n");
    if (node) {
      const file = this.ctx.app.vault.getAbstractFileByPath(node.path);
      if (!(file instanceof TFile)) {
        new Notice(`笔记不存在：${node.path}`);
        return;
      }
      try {
        content = await this.ctx.app.vault.cachedRead(file);
      } catch (error) {
        new Notice(`读取笔记失败：${error instanceof Error ? error.message : String(error)}`);
        return;
      }
    }
    new NoteEditorModal(this.ctx.app, {
      mode: node ? "edit" : "create",
      path: defaultPath,
      content,
      onSubmit: draft => this.saveNoteDraft(draft, node?.path ?? null),
    }).open();
  }

  openNoteDeleteModal(node: KnowledgeNodeViewModel): void {
    if (node.extension.toLowerCase() !== "md") {
      new Notice("当前节点不是 Markdown 笔记，暂不提供移入回收站操作。");
      return;
    }
    new NoteDeleteModal(this.ctx.app, node.title, () => this.deleteNote(node)).open();
  }

  openFileByPath(path: string): void {
    const file = this.ctx.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      const leaf = this.ctx.app.workspace.getLeaf(false);
      void leaf.openFile(file);
    } else {
      new Notice(`文件不存在: ${path}`);
    }
  }

  private normalizeNoteDraftPath(rawPath: string, originalPath: string | null): string {
    const trimmed = normalizePath(rawPath.trim());
    if (!trimmed || trimmed.includes("\0") || trimmed.startsWith("/") || /^[a-z]:[\\/]/i.test(trimmed)) {
      throw new Error("笔记路径必须是 Vault 内的相对路径");
    }
    const parts = trimmed.split("/").filter(Boolean);
    if (parts.some(part => part === "..")) throw new Error("笔记路径不能跳出 Vault");
    if (!trimmed.toLowerCase().endsWith(".md")) throw new Error("笔记路径必须以 .md 结尾");
    if (originalPath && normalizePath(originalPath) !== trimmed) throw new Error("编辑时不允许修改原笔记路径");
    return trimmed;
  }

  private async ensureVaultFolder(folderPath: string): Promise<void> {
    const parts = normalizePath(folderPath).split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const existing = this.ctx.app.vault.getAbstractFileByPath(current);
      if (!existing) await this.ctx.app.vault.createFolder(current);
      else if (!(existing instanceof TFolder)) throw new Error(`目标路径不是目录: ${current}`);
    }
  }

  private async saveNoteDraft(draft: NoteEditorDraft, originalPath: string | null): Promise<void> {
    const notePath = this.normalizeNoteDraftPath(draft.path, originalPath);
    const content = draft.content.replace(/^\uFEFF/, "");
    if (!content.trim()) throw new Error("笔记正文不能为空");
    const existing = this.ctx.app.vault.getAbstractFileByPath(notePath);
    if (originalPath) {
      if (!(existing instanceof TFile)) throw new Error("原笔记已不存在，请刷新导航后重试");
      await this.ctx.app.vault.modify(existing, content);
      new Notice(`笔记已更新：${notePath}`);
    } else {
      if (existing) throw new Error(`目标已存在：${notePath}；请改名后再新建，避免覆盖原文`);
      const parent = notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "";
      if (parent) await this.ensureVaultFolder(parent);
      await this.ctx.app.vault.create(notePath, content);
      new Notice(`笔记已新建：${notePath}`);
    }
    this.ctx.plugin.logBus.append("success", "vault.note", `${originalPath ? "updated" : "created"}: ${notePath}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    const nextNode = this.ctx.toNode(notePath);
    if (nextNode) {
      this.ctx.setSelectedNode(nextNode);
      this.ctx.plugin.store.patch({ selectedFilePath: notePath });
    }
    this.ctx.refreshAfterMutation();
  }

  private async deleteNote(node: KnowledgeNodeViewModel): Promise<void> {
    const file = this.ctx.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile)) throw new Error("笔记已不存在，请刷新导航");
    await this.ctx.app.vault.trash(file, true);
    if (this.ctx.getSelectedNodePath() === node.path) {
      this.ctx.clearSelectedNode();
      this.ctx.plugin.store.patch({ selectedFilePath: null });
    }
    this.ctx.plugin.logBus.append("info", "vault.note", `trashed: ${node.path}`);
    new Notice(`已移入系统回收站：${node.title}`);
    await new Promise(resolve => window.setTimeout(resolve, 140));
    this.ctx.refreshAfterMutation();
  }
}
