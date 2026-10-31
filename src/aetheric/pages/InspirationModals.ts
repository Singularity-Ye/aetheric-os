import { App, Modal, Notice, TFile } from "obsidian";
import type { HamasxiangAssetLinkReceipt } from "../HamasxiangAdapter";

export type RecycleAttachmentCandidate = {
  path: string;
  name: string;
  backlinks: string[];
};

export type PermanentDeletionPreflight = {
  backlinks: string[];
  exclusiveAttachments: RecycleAttachmentCandidate[];
  sharedAttachments: RecycleAttachmentCandidate[];
};

export class PermanentNoteDeleteModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private preflight: PermanentDeletionPreflight,
    private onConfirm: (attachmentPaths: string[]) => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("aos-note-delete-modal", "aos-permanent-delete-modal");
    contentEl.createEl("h2", { text: "彻底删除笔记" });
    contentEl.createDiv({
      cls: "aos-note-delete-warning",
      text: `「${this.title}」将从 Vault 中不可逆删除，不能恢复。系统不会改写其他笔记；仍指向它的双链会保留为断链。`,
    });

    const backlinks = contentEl.createDiv({ cls: "aos-permanent-delete-section" });
    backlinks.createEl("h3", { text: `仍有 ${this.preflight.backlinks.length} 条已解析反链` });
    if (this.preflight.backlinks.length) {
      const list = backlinks.createEl("ul", { cls: "aos-permanent-delete-list" });
      for (const backlink of this.preflight.backlinks) list.createEl("li", { text: backlink });
    } else {
      backlinks.createDiv({
        cls: "aos-permanent-delete-note",
        text: "当前 Metadata Cache 未发现其他笔记指向这篇笔记。未解析或尚未索引的链接无法保证被发现。",
      });
    }

    const attachmentSection = contentEl.createDiv({ cls: "aos-permanent-delete-section" });
    attachmentSection.createEl("h3", { text: "附件预检" });
    attachmentSection.createDiv({
      cls: "aos-permanent-delete-note",
      text: "回收和恢复都不会移动附件。以下仅列出本笔记嵌入或前置属性引用的非 Markdown 文件；默认一律保留。",
    });
    const selectedAttachments = new Set<string>();
    if (this.preflight.exclusiveAttachments.length) {
      attachmentSection.createDiv({ cls: "aos-permanent-delete-subheading", text: "可选清理：当前只有这篇待删笔记引用" });
      const exclusiveList = attachmentSection.createDiv({ cls: "aos-permanent-delete-attachments" });
      for (const attachment of this.preflight.exclusiveAttachments) {
        const label = exclusiveList.createEl("label", { cls: "aos-permanent-delete-attachment" });
        const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
        checkbox.addEventListener("change", () => {
          if (checkbox.checked) selectedAttachments.add(attachment.path);
          else selectedAttachments.delete(attachment.path);
        });
        label.createSpan({ text: attachment.path });
      }
    } else {
      attachmentSection.createDiv({ cls: "aos-permanent-delete-note", text: "未发现可安全自动判定为独占的附件。" });
    }
    if (this.preflight.sharedAttachments.length) {
      attachmentSection.createDiv({ cls: "aos-permanent-delete-subheading", text: "共享附件：将保留" });
      const sharedList = attachmentSection.createEl("ul", { cls: "aos-permanent-delete-list" });
      for (const attachment of this.preflight.sharedAttachments) {
        sharedList.createEl("li", { text: `${attachment.path}（另有至少 ${Math.max(1, attachment.backlinks.length - 1)} 条已解析引用）` });
      }
    }

    const confirmation = contentEl.createEl("label", { cls: "aos-note-editor-field" });
    confirmation.createSpan({ text: "输入「彻底删除」以确认不可逆操作" });
    const input = confirmation.createEl("input", { attr: { type: "text", autocomplete: "off" } });
    const actions = contentEl.createDiv({ cls: "aos-note-editor-actions" });
    const cancel = actions.createEl("button", { type: "button", text: "取消" });
    const confirm = actions.createEl("button", { type: "button", cls: "mod-warning", text: "彻底删除" });
    confirm.disabled = true;
    input.addEventListener("input", () => { confirm.disabled = input.value.trim() !== "彻底删除"; });
    cancel.addEventListener("click", () => this.close());
    confirm.addEventListener("click", () => {
      confirm.disabled = true;
      void this.onConfirm([...selectedAttachments])
        .then(() => this.close())
        .catch(error => {
          confirm.disabled = false;
          new Notice(`彻底删除失败：${error instanceof Error ? error.message : String(error)}`);
        });
    });
    window.setTimeout(() => input.focus(), 0);
  }
}

export class CloudAssetPreviewModal extends Modal {
  private image: HTMLImageElement | null = null;
  private expiry: HTMLElement | null = null;

  constructor(
    app: App,
    private receipt: HamasxiangAssetLinkReceipt,
    private refreshLink: () => Promise<HamasxiangAssetLinkReceipt>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("aos-cloud-asset-preview-modal");
    contentEl.createEl("h2", { text: "云端图片预览" });
    contentEl.createDiv({
      cls: "aos-cloud-asset-preview-note",
      text: "当前预览只在此窗口临时使用；访问链接不会写入笔记、设置或资产账本。",
    });
    const image = contentEl.createEl("img", {
      cls: "aos-cloud-asset-preview-image",
      attr: { alt: `云端图片 ${this.receipt.assetId}` },
    });
    this.image = image;
    const expiry = contentEl.createDiv({ cls: "aos-cloud-asset-preview-expiry" });
    this.expiry = expiry;
    this.applyReceipt(this.receipt);

    const actions = contentEl.createDiv({ cls: "aos-cloud-asset-preview-actions" });
    const refresh = actions.createEl("button", { type: "button", text: "刷新当前访问" });
    refresh.addEventListener("click", () => {
      refresh.disabled = true;
      void this.refreshLink()
        .then(receipt => this.applyReceipt(receipt))
        .catch(error => new Notice(`刷新云端图片访问失败：${error instanceof Error ? error.message : String(error)}`))
        .finally(() => { refresh.disabled = false; });
    });
    const close = actions.createEl("button", { type: "button", text: "关闭" });
    close.addEventListener("click", () => this.close());
  }

  onClose(): void {
    if (this.image) this.image.removeAttribute("src");
    this.image = null;
    this.expiry = null;
    this.contentEl.empty();
  }

  private applyReceipt(receipt: HamasxiangAssetLinkReceipt): void {
    this.receipt = receipt;
    if (this.image) this.image.src = receipt.url;
    if (this.expiry) {
      const parsed = Date.parse(receipt.expiresAt);
      const deadline = Number.isFinite(parsed)
        ? new Date(parsed).toLocaleString("zh-CN", { hour12: false })
        : "时间未知";
      this.expiry.textContent = `${receipt.role === "display" ? "展示图" : "原图"} · 当前访问至 ${deadline}`;
    }
  }
}
