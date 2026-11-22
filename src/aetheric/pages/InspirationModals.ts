import { App, Modal, Notice, setIcon } from "obsidian";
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

export type BatchDeleteTargetInfo = {
  summaryLabel: string;
  itemTitles: string[];
  confirmLabel: string;
};

function renderPermanentDeleteModalBody(
  modalEl: HTMLElement,
  contentEl: HTMLElement,
  headingText: string,
  warningText: string,
  confirmLabel: string,
  preflight: PermanentDeletionPreflight,
  itemTitles: readonly string[],
  onClose: () => void,
  onConfirm: (attachmentPaths: string[]) => Promise<void>,
): void {
  modalEl.addClass("aos-parchment-modal", "aos-permanent-delete-modal-shell");
  contentEl.empty();
  contentEl.addClass("aos-note-delete-modal", "aos-permanent-delete-modal");

  const header = contentEl.createDiv({ cls: "aos-permanent-delete-header" });
  const iconWrap = header.createSpan({ cls: "aos-permanent-delete-header-icon" });
  setIcon(iconWrap, "trash-2");
  header.createEl("h2", { cls: "aos-permanent-delete-title", text: headingText });

  contentEl.createDiv({ cls: "aos-note-delete-warning", text: warningText });

  if (itemTitles.length > 1) {
    const targetsCard = contentEl.createDiv({ cls: "aos-permanent-delete-card" });
    targetsCard.createDiv({
      cls: "aos-permanent-delete-card-title",
      text: `待彻底删除列表（共 ${itemTitles.length} 篇）`,
    });
    const list = targetsCard.createEl("ul", { cls: "aos-permanent-delete-list" });
    for (const itemTitle of itemTitles) list.createEl("li", { text: itemTitle });
  }

  const backlinksCard = contentEl.createDiv({ cls: "aos-permanent-delete-card" });
  backlinksCard.createDiv({
    cls: "aos-permanent-delete-card-title",
    text: preflight.backlinks.length > 0
      ? `受影响反链（${preflight.backlinks.length} 条）`
      : "反向链接检查",
  });
  if (preflight.backlinks.length) {
    const list = backlinksCard.createEl("ul", { cls: "aos-permanent-delete-list" });
    for (const backlink of preflight.backlinks) list.createEl("li", { text: backlink });
  } else {
    backlinksCard.createDiv({
      cls: "aos-permanent-delete-note",
      text: "未检测到指向待删笔记的已解析反链。",
    });
  }

  const selectedAttachments = new Set<string>();
  const attachmentCard = contentEl.createDiv({ cls: "aos-permanent-delete-card" });
  attachmentCard.createDiv({ cls: "aos-permanent-delete-card-title", text: "关联附件预检" });
  if (preflight.exclusiveAttachments.length) {
    attachmentCard.createDiv({
      cls: "aos-permanent-delete-note",
      text: "以下非 Markdown 附件仅由待删笔记引用（默认保留，可按需勾选顺带清理）：",
    });
    const exclusiveList = attachmentCard.createDiv({ cls: "aos-permanent-delete-attachments" });
    for (const attachment of preflight.exclusiveAttachments) {
      const label = exclusiveList.createEl("label", { cls: "aos-permanent-delete-attachment" });
      const checkbox = label.createEl("input", { attr: { type: "checkbox" } });
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedAttachments.add(attachment.path);
        else selectedAttachments.delete(attachment.path);
      });
      label.createSpan({ text: attachment.path });
    }
  } else {
    attachmentCard.createDiv({
      cls: "aos-permanent-delete-note",
      text: "无独占附件需要额外清理。",
    });
  }
  if (preflight.sharedAttachments.length) {
    attachmentCard.createDiv({
      cls: "aos-permanent-delete-subheading",
      text: `共享附件（${preflight.sharedAttachments.length} 项，将自动保留）`,
    });
    const sharedList = attachmentCard.createEl("ul", { cls: "aos-permanent-delete-list" });
    for (const attachment of preflight.sharedAttachments) {
      sharedList.createEl("li", { text: `${attachment.path}（另有引用）` });
    }
  }

  const actions = contentEl.createDiv({ cls: "aos-permanent-delete-actions" });
  const cancel = actions.createEl("button", {
    type: "button",
    cls: "aos-workbench-action is-quiet",
    text: "取消",
  });
  const confirm = actions.createEl("button", {
    type: "button",
    cls: "aos-workbench-action is-danger-solid",
    text: confirmLabel,
  });
  cancel.addEventListener("click", onClose);
  confirm.addEventListener("click", () => {
    confirm.disabled = true;
    cancel.disabled = true;
    confirm.textContent = "删除中…";
    void onConfirm([...selectedAttachments])
      .then(onClose)
      .catch(error => {
        confirm.disabled = false;
        cancel.disabled = false;
        confirm.textContent = confirmLabel;
        new Notice(`彻底删除失败：${error instanceof Error ? error.message : String(error)}`);
      });
  });
  window.setTimeout(() => confirm.focus(), 0);
}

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
    renderPermanentDeleteModalBody(
      this.modalEl,
      this.contentEl,
      "彻底删除笔记",
      `即将不可逆删除「${this.title}」，删除后无法恢复；其他笔记中指向它的双链会保留原文不改写。`,
      "确认彻底删除",
      this.preflight,
      [this.title],
      () => this.close(),
      this.onConfirm,
    );
  }
}

export class BatchPermanentDeleteModal extends Modal {
  constructor(
    app: App,
    private target: BatchDeleteTargetInfo,
    private preflight: PermanentDeletionPreflight,
    private onConfirm: (attachmentPaths: string[]) => Promise<void>,
  ) {
    super(app);
  }

  onOpen(): void {
    renderPermanentDeleteModalBody(
      this.modalEl,
      this.contentEl,
      this.target.summaryLabel,
      `即将从 Vault 中不可逆删除这 ${this.target.itemTitles.length} 篇笔记，删除后无法恢复；其他笔记中的双链保持原样不改写。`,
      this.target.confirmLabel,
      this.preflight,
      this.target.itemTitles,
      () => this.close(),
      this.onConfirm,
    );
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
