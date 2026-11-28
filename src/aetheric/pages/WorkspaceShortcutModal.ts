import { App, Modal, Notice } from "obsidian";
import type ScriptoriumPlugin from "../../main";
import {
  DEFAULT_WORKSPACE_SHORTCUTS,
  WORKSPACE_SHORTCUT_DEFINITIONS,
  formatShortcut,
  normalizeWorkspaceShortcuts,
  serializeShortcutEvent,
  type WorkspaceShortcutId,
  type WorkspaceShortcutSettings,
} from "../WorkspaceKeymap";

export class WorkspaceShortcutModal extends Modal {
  constructor(
    app: App,
    private plugin: ScriptoriumPlugin,
    private onSaved: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.modalEl.addClass("aos-workspace-shortcut-shell");
    contentEl.empty();
    contentEl.addClass("aos-workspace-shortcut-modal");
    contentEl.createEl("h2", { text: "工作台快捷键" });
    contentEl.createDiv({
      cls: "aos-workspace-shortcut-note",
      text: "Alt + QWE / ASD / ZXC 与 Alt+R 快速切换模块；点击键位即可改键，鼠标侧键（与 Alt+←/→）负责历史前进/后退。",
    });

    let draft: WorkspaceShortcutSettings = normalizeWorkspaceShortcuts(this.plugin.settings.workspaceShortcuts);
    let capturing: WorkspaceShortcutId | null = null;
    const captureButtons = new Map<WorkspaceShortcutId, HTMLButtonElement>();
    const setCaptureText = (id: WorkspaceShortcutId, text?: string): void => {
      const button = captureButtons.get(id);
      if (!button) return;
      button.empty();
      button.createSpan({ text: text ?? formatShortcut(draft[id]) });
    };
    const stopCapturing = (): void => {
      if (capturing) setCaptureText(capturing);
      capturing = null;
    };

    const groups = new Map<string, typeof WORKSPACE_SHORTCUT_DEFINITIONS[number][]>();
    for (const definition of WORKSPACE_SHORTCUT_DEFINITIONS) {
      const definitions = groups.get(definition.group) ?? [];
      definitions.push(definition);
      groups.set(definition.group, definitions);
    }
    const list = contentEl.createDiv({ cls: "aos-workspace-shortcut-list" });
    for (const [group, definitions] of groups) {
      const isModuleGroup = group === "模块切换";
      const section = list.createDiv({
        cls: `aos-workspace-shortcut-group ${isModuleGroup ? "is-modules" : "is-graph"}`,
      });
      section.createDiv({ cls: "aos-workspace-shortcut-group-title", text: group });
      const grid = section.createDiv({ cls: "aos-workspace-shortcut-grid" });
      for (const definition of definitions) {
        const item = grid.createDiv({ cls: "aos-workspace-shortcut-row" });
        item.dataset.shortcutId = definition.id;
        const copy = item.createDiv({ cls: "aos-workspace-shortcut-description" });
        copy.createDiv({ cls: "aos-workspace-shortcut-label", text: definition.label });
        copy.createDiv({ cls: "aos-workspace-shortcut-help", text: definition.description });
        const capture = item.createEl("button", {
          cls: "aos-workspace-shortcut-key aos-workspace-shortcut-capture",
          attr: { type: "button", "aria-label": `设置${definition.label}快捷键` },
        });
        captureButtons.set(definition.id, capture);
        setCaptureText(definition.id);
        capture.addEventListener("click", () => {
          if (capturing && capturing !== definition.id) setCaptureText(capturing);
          capturing = definition.id;
          capture.empty();
          capture.createSpan({ cls: "is-capturing", text: "按下组合键…" });
          capture.focus();
        });
        capture.addEventListener("keydown", event => {
          if (capturing !== definition.id) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Escape") {
            stopCapturing();
            return;
          }
          const next = serializeShortcutEvent(event);
          if (!next) return;
          draft[definition.id] = next;
          setCaptureText(definition.id);
          capturing = null;
        });
      }
    }

    const footer = contentEl.createDiv({ cls: "aos-workspace-shortcut-actions" });
    const reset = footer.createEl("button", { type: "button", text: "恢复默认" });
    reset.addEventListener("click", () => {
      stopCapturing();
      draft = { ...DEFAULT_WORKSPACE_SHORTCUTS };
      for (const definition of WORKSPACE_SHORTCUT_DEFINITIONS) setCaptureText(definition.id);
    });
    const cancel = footer.createEl("button", { type: "button", text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const save = footer.createEl("button", { type: "button", cls: "mod-cta", text: "保存快捷键" });
    save.addEventListener("click", () => {
      stopCapturing();
      const duplicates = new Map<string, string>();
      for (const definition of WORKSPACE_SHORTCUT_DEFINITIONS) {
        const binding = draft[definition.id];
        const previous = duplicates.get(binding);
        if (previous) {
          new Notice(`快捷键冲突：${previous} 与 ${definition.label} 都是 ${formatShortcut(binding)}`);
          return;
        }
        duplicates.set(binding, definition.label);
      }
      this.plugin.settings.workspaceShortcuts = normalizeWorkspaceShortcuts(draft);
      void this.plugin.saveSettings().then(() => {
        new Notice("工作台快捷键已保存");
        this.onSaved();
        this.close();
      });
    });
  }
}
