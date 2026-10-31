import { App, FuzzySuggestModal, Modal, Notice } from "obsidian";

export interface NoteEditorDraft {
  path: string;
  content: string;
}

export class NoteEditorModal extends Modal {
  constructor(
    app: App,
    private initial: { mode: "create" | "edit"; path: string; content: string; onSubmit: (draft: NoteEditorDraft) => Promise<void> },
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("aos-note-editor-modal");
    contentEl.createEl("h2", { text: this.initial.mode === "create" ? "新建 Markdown 笔记" : "编辑 Markdown 笔记" });
    contentEl.createDiv({
      cls: "aos-note-editor-note",
      text: this.initial.mode === "create"
        ? "写入当前 Vault 的相对路径；目标已存在时会拒绝覆盖。"
        : "直接编辑完整 Markdown；保存会写回当前笔记，不移动附件。",
    });
    const form = contentEl.createEl("form", { cls: "aos-note-editor-form" });
    const pathLabel = form.createEl("label", { cls: "aos-note-editor-field" });
    pathLabel.createSpan({ text: "Vault 相对路径" });
    const pathInput = pathLabel.createEl("input", { attr: { type: "text", required: "true" } });
    pathInput.value = this.initial.path;
    pathInput.disabled = this.initial.mode === "edit";
    const contentLabel = form.createEl("label", { cls: "aos-note-editor-field aos-note-editor-content-field" });
    contentLabel.createSpan({ text: "Markdown 正文" });
    const contentInput = contentLabel.createEl("textarea", { attr: { required: "true", spellcheck: "false" } });
    contentInput.value = this.initial.content;
    const actions = form.createDiv({ cls: "aos-note-editor-actions" });
    const cancel = actions.createEl("button", { type: "button", text: "取消" });
    const submit = actions.createEl("button", { type: "submit", cls: "mod-cta", text: this.initial.mode === "create" ? "写入笔记" : "保存修改" });
    cancel.addEventListener("click", () => this.close());
    form.addEventListener("submit", event => {
      event.preventDefault();
      const pathValue = pathInput.value.trim();
      const contentValue = contentInput.value;
      submit.disabled = true;
      void this.initial.onSubmit({ path: pathValue, content: contentValue })
        .then(() => this.close())
        .catch(error => {
          submit.disabled = false;
          new Notice(`笔记保存失败：${error instanceof Error ? error.message : String(error)}`);
        });
    });
    window.setTimeout(() => (this.initial.mode === "create" ? pathInput : contentInput).focus(), 0);
  }
}

export type NoteDeleteModalOptions = {
  heading?: string;
  warning?: string;
  confirmLabel?: string;
};

export class NoteDeleteModal extends Modal {
  constructor(
    app: App,
    private title: string,
    private onConfirm: () => Promise<void>,
    private options: NoteDeleteModalOptions = {},
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    const heading = this.options.heading ?? "移入系统回收站";
    const confirmLabel = this.options.confirmLabel ?? "移入回收站";
    const warning = this.options.warning ?? `确定将「${this.title}」移入 Obsidian 系统回收站吗？原文不会被永久删除。`;
    contentEl.empty();
    contentEl.addClass("aos-note-delete-modal");
    contentEl.createEl("h2", { text: heading });
    contentEl.createDiv({ cls: "aos-note-delete-warning", text: warning });
    const actions = contentEl.createDiv({ cls: "aos-note-editor-actions" });
    const cancel = actions.createEl("button", { type: "button", text: "取消" });
    const confirm = actions.createEl("button", { type: "button", cls: "mod-warning", text: confirmLabel });
    cancel.addEventListener("click", () => this.close());
    confirm.addEventListener("click", () => {
      confirm.disabled = true;
      void this.onConfirm()
        .then(() => this.close())
        .catch(error => {
          confirm.disabled = false;
          new Notice(`${heading}失败：${error instanceof Error ? error.message : String(error)}`);
        });
    });
  }
}

export class FolderSuggestModal extends FuzzySuggestModal<string> {
  constructor(app: App, private folders: string[], private onSelect: (folder: string) => void) {
    super(app);
    this.setPlaceholder("选择要添加的快捷目录…");
  }

  getItems(): string[] {
    return this.folders;
  }

  getItemText(item: string): string {
    return item;
  }

  onChooseItem(item: string, evt: MouseEvent | KeyboardEvent): void {
    this.onSelect(item);
  }
}
