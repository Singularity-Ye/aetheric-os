import { App, Menu, Notice, setIcon } from "obsidian";
import type ScriptoriumPlugin from "../../main";
import { WorkspaceShortcutModal } from "../pages/WorkspaceShortcutModal";
import { MODULE_SHORTCUT_IDS, formatShortcut, normalizeWorkspaceShortcuts } from "../WorkspaceKeymap";
import {
  AethericModule,
  CORE_MODULES,
  ModuleLayoutState,
  normalizeModuleLayout,
} from "../types";

export const MODULES: ReadonlyArray<{ id: AethericModule; label: string; icon: string }> = [
  { id: "overview", label: "总览", icon: "layout-dashboard" },
  { id: "schedule", label: "日程", icon: "calendar-days" },
  { id: "navigation", label: "导航", icon: "compass" },
  { id: "study", label: "研学", icon: "graduation-cap" },
  { id: "collection", label: "采集", icon: "radio-tower" },
  { id: "tasks", label: "任务", icon: "clipboard-list" },
  { id: "intelligence", label: "情报", icon: "chart-no-axes-combined" },
  { id: "inspiration", label: "灵感", icon: "lightbulb" },
  { id: "knowledge", label: "图谱", icon: "git-branch" },
  { id: "logs", label: "日志", icon: "file-terminal" },
];

export interface ModeRailViewContext {
  app: App;
  plugin: ScriptoriumPlugin;
  container: HTMLDivElement;
  switchModule: (module: AethericModule) => void;
  getInspirationRecycleCount: () => number;
  isInspirationRecycleOpen: () => boolean;
  openInspirationRecycleBin: () => void;
  getErrorReviewCount?: () => number;
  onHiddenActiveModule: () => void;
}

/**
 * ModeRailView manages the persistent left navigation rail: module routing,
 * recycle-bin entry, shortcut help modal, and drag-and-drop layout customization.
 */
export class ModeRailView {
  private moduleLayoutEditing = false;
  private draggedModule: AethericModule | null = null;
  private studyLabelEl: HTMLSpanElement | null = null;
  private studyButtonEl: HTMLButtonElement | null = null;
  private moduleButtons = new Map<AethericModule, HTMLButtonElement>();
  private recycleButtonEl: HTMLButtonElement | null = null;
  private recycleLabelEl: HTMLSpanElement | null = null;
  private renderedLayoutSignature: string | null = null;

  constructor(private readonly ctx: ModeRailViewContext) {}

  getVisibleModuleOrder(layout = normalizeModuleLayout(this.ctx.plugin.store.getSnapshot().moduleLayout)): AethericModule[] {
    return layout.order.filter(id => !layout.hidden.includes(id));
  }

  private buildLayoutSignature(visibleModules: readonly AethericModule[]): string {
    return `${this.moduleLayoutEditing ? "edit" : "view"}::${visibleModules.join(",")}`;
  }

  updateErrorReviewBadge(): void {
    if (!this.studyLabelEl || !this.studyButtonEl || !this.ctx.getErrorReviewCount) return;
    const dueCount = this.ctx.getErrorReviewCount();
    const nextText = dueCount > 0 ? `研学 ${dueCount}` : "研学";
    if (this.studyLabelEl.textContent !== nextText) {
      this.studyLabelEl.setText(nextText);
    }
    this.studyButtonEl.classList.toggle("has-due", dueCount > 0);
  }

  updateRecycleBadge(): void {
    if (!this.recycleButtonEl || !this.recycleLabelEl) return;
    const recycleCount = this.ctx.getInspirationRecycleCount();
    const nextText = recycleCount ? `回收站 ${recycleCount}` : "回收站";
    if (this.recycleLabelEl.textContent !== nextText) {
      this.recycleLabelEl.setText(nextText);
    }
    this.recycleButtonEl.setAttribute("aria-label", `回收站 · ${recycleCount} 条已回收灵感`);
  }

  syncActiveState(activeModule: AethericModule, isRecycleOpen = this.ctx.isInspirationRecycleOpen()): void {
    const visibleModules = this.getVisibleModuleOrder();
    const signature = this.buildLayoutSignature(visibleModules);
    if (this.renderedLayoutSignature !== signature || this.moduleButtons.size === 0 || !this.ctx.container.isConnected) {
      this.render();
      return;
    }
    const recycleExclusive = isRecycleOpen && activeModule === "inspiration";
    for (const [id, button] of this.moduleButtons.entries()) {
      if (!button.isConnected) {
        this.render();
        return;
      }
      button.classList.toggle("is-active", id === activeModule && !(id === "inspiration" && recycleExclusive));
    }
    this.recycleButtonEl?.classList.toggle("is-active", recycleExclusive);
    this.updateErrorReviewBadge();
    this.updateRecycleBadge();
  }

  render(): void {
    const modeRail = this.ctx.container;
    modeRail.empty();
    this.studyLabelEl = null;
    this.studyButtonEl = null;
    this.moduleButtons.clear();
    this.recycleButtonEl = null;
    this.recycleLabelEl = null;
    const state = this.ctx.plugin.store.getSnapshot();
    const layout = normalizeModuleLayout(state.moduleLayout);
    const active = state.activeModule;
    const recycleOpen = active === "inspiration" && this.ctx.isInspirationRecycleOpen();
    modeRail.classList.toggle("is-editing", this.moduleLayoutEditing);

    const modulesById = new Map(MODULES.map(module => [module.id, module]));
    const visibleModules = this.getVisibleModuleOrder(layout);
    this.renderedLayoutSignature = this.buildLayoutSignature(visibleModules);
    const shortcutSettings = normalizeWorkspaceShortcuts(this.ctx.plugin.settings.workspaceShortcuts);

    for (const id of visibleModules) {
      const module = modulesById.get(id);
      if (!module) continue;
      const item = modeRail.createDiv({ cls: "aos-mode-item" });
      item.dataset.moduleId = module.id;
      item.draggable = this.moduleLayoutEditing;
      item.classList.toggle("is-dragging", this.draggedModule === module.id);

      const button = item.createEl("button", { cls: "aos-mode-button" });
      this.moduleButtons.set(module.id, button);
      button.classList.toggle("is-active", module.id === active && !(module.id === "inspiration" && recycleOpen));
      const shortcut = shortcutSettings[MODULE_SHORTCUT_IDS[module.id]];
      const tooltip = shortcut ? `${module.label} · ${formatShortcut(shortcut)}` : module.label;
      button.setAttribute("aria-label", this.moduleLayoutEditing ? `${tooltip} · 拖动排序` : tooltip);
      button.setAttribute("data-tooltip-position", "right");
      if (shortcut) button.setAttribute("aria-keyshortcuts", shortcut);
      if (this.moduleLayoutEditing) {
        const handle = button.createSpan({ cls: "aos-mode-drag-handle", text: "⋮⋮" });
        handle.setAttribute("aria-hidden", "true");
      }
      const icon = button.createSpan({ cls: "aos-mode-icon" });
      setIcon(icon, module.icon);
      const labelSpan = button.createSpan({ cls: "aos-mode-label", text: module.label });
      if (module.id === "study") {
        button.classList.add("aos-mode-error-button");
        this.studyButtonEl = button;
        this.studyLabelEl = labelSpan;
        this.updateErrorReviewBadge();
      }
      button.addEventListener("click", () => this.ctx.switchModule(module.id));

      if (this.moduleLayoutEditing && !CORE_MODULES.includes(module.id)) {
        const hide = item.createEl("button", {
          cls: "aos-mode-action",
          attr: { "aria-label": `隐藏${module.label}`, title: `隐藏${module.label}` },
        });
        setIcon(hide, "eye-off");
        hide.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          this.setModuleHidden(module.id, true);
        });
      }

      if (this.moduleLayoutEditing) this.bindModuleDrag(item, module.id);
    }

    const recycleCount = this.ctx.getInspirationRecycleCount();
    const recycleItem = modeRail.createDiv({ cls: "aos-mode-item aos-mode-recycle-item" });
    const recycleButton = recycleItem.createEl("button", {
      cls: "aos-mode-button aos-mode-recycle-button",
      attr: {
        "aria-label": `回收站 · ${recycleCount} 条已回收灵感`,
        "data-tooltip-position": "right",
        title: "打开工作台回收站；可恢复或彻底删除已回收灵感",
      },
    });
    recycleButton.classList.toggle("is-active", recycleOpen);
    const recycleIcon = recycleButton.createSpan({ cls: "aos-mode-icon" });
    setIcon(recycleIcon, "trash-2");
    this.recycleButtonEl = recycleButton;
    this.recycleLabelEl = recycleButton.createSpan({ cls: "aos-mode-label", text: recycleCount ? `回收站 ${recycleCount}` : "回收站" });
    recycleButton.addEventListener("click", () => this.ctx.openInspirationRecycleBin());

    const spacer = modeRail.createDiv({ cls: "aos-mode-spacer" });
    spacer.setAttribute("aria-hidden", "true");

    if (this.moduleLayoutEditing) {
      const editHint = modeRail.createDiv({ cls: "aos-mode-edit-hint", text: "拖动排序 · 隐藏模块" });
      editHint.setAttribute("aria-live", "polite");
      const restore = modeRail.createEl("button", {
        cls: "aos-mode-button aos-mode-edit-button",
        attr: { title: "恢复隐藏模块" },
      });
      const restoreIcon = restore.createSpan({ cls: "aos-mode-icon" });
      setIcon(restoreIcon, "eye");
      restore.createSpan({ cls: "aos-mode-label", text: layout.hidden.length ? `恢复 (${layout.hidden.length})` : "无隐藏" });
      restore.disabled = layout.hidden.length === 0;
      restore.addEventListener("click", event => this.openRestoreMenu(event, layout.hidden));

      const reset = modeRail.createEl("button", {
        cls: "aos-mode-button aos-mode-edit-button",
        attr: { title: "恢复默认顺序并显示全部模块" },
      });
      const resetIcon = reset.createSpan({ cls: "aos-mode-icon" });
      setIcon(resetIcon, "rotate-ccw");
      reset.createSpan({ cls: "aos-mode-label", text: "默认" });
      reset.addEventListener("click", () => this.resetModuleLayout());
    }

    const shortcutHelp = modeRail.createEl("button", {
      cls: "aos-mode-button aos-mode-shortcut-help",
      attr: { title: "查看工作台快捷键说明" },
    });
    const shortcutIcon = shortcutHelp.createSpan({ cls: "aos-mode-icon" });
    setIcon(shortcutIcon, "keyboard");
    shortcutHelp.createSpan({ cls: "aos-mode-label", text: "快捷键" });
    shortcutHelp.addEventListener("click", () => {
      new WorkspaceShortcutModal(this.ctx.app, this.ctx.plugin, () => this.render()).open();
    });

    const settings = modeRail.createEl("button", { cls: "aos-mode-button aos-mode-settings-button" });
    const icon = settings.createSpan({ cls: "aos-mode-icon" });
    setIcon(icon, this.moduleLayoutEditing ? "check" : "settings-2");
    settings.createSpan({ cls: "aos-mode-label", text: this.moduleLayoutEditing ? "完成" : "编辑布局" });
    settings.setAttribute("aria-label", this.moduleLayoutEditing ? "完成布局编辑" : "编辑左侧模块布局");
    settings.addEventListener("click", () => {
      this.moduleLayoutEditing = !this.moduleLayoutEditing;
      this.draggedModule = null;
      this.render();
    });
  }

  private bindModuleDrag(item: HTMLDivElement, module: AethericModule): void {
    item.addEventListener("dragstart", event => {
      if (!this.moduleLayoutEditing) return;
      this.draggedModule = module;
      item.classList.add("is-dragging");
      const dragEvent = event as DragEvent;
      if (dragEvent.dataTransfer) {
        dragEvent.dataTransfer.effectAllowed = "move";
        dragEvent.dataTransfer.setData("text/plain", module);
      }
    });
    item.addEventListener("dragover", event => {
      if (!this.moduleLayoutEditing || !this.draggedModule || this.draggedModule === module) return;
      event.preventDefault();
      const rect = item.getBoundingClientRect();
      item.classList.toggle("is-drop-before", (event as DragEvent).clientY < rect.top + rect.height / 2);
      item.classList.toggle("is-drop-after", (event as DragEvent).clientY >= rect.top + rect.height / 2);
    });
    item.addEventListener("dragleave", () => {
      item.classList.remove("is-drop-before", "is-drop-after");
    });
    item.addEventListener("drop", event => {
      if (!this.moduleLayoutEditing || !this.draggedModule || this.draggedModule === module) return;
      event.preventDefault();
      const rect = item.getBoundingClientRect();
      const after = (event as DragEvent).clientY >= rect.top + rect.height / 2;
      this.reorderModule(this.draggedModule, module, after);
      this.clearModuleDragState();
    });
    item.addEventListener("dragend", () => this.clearModuleDragState());
  }

  private clearModuleDragState(): void {
    this.draggedModule = null;
    this.ctx.container.querySelectorAll(".aos-mode-item").forEach(element => {
      element.classList.remove("is-dragging", "is-drop-before", "is-drop-after");
    });
  }

  private updateModuleLayout(mutator: (layout: ModuleLayoutState) => ModuleLayoutState): void {
    const next = normalizeModuleLayout(mutator(normalizeModuleLayout(this.ctx.plugin.store.getSnapshot().moduleLayout)));
    this.ctx.plugin.store.patch({ moduleLayout: next });
    this.render();
  }

  private reorderModule(source: AethericModule, target: AethericModule, after: boolean): void {
    this.updateModuleLayout(layout => {
      const order = layout.order.filter(id => id !== source);
      const targetIndex = order.indexOf(target);
      if (targetIndex < 0) order.push(source);
      else order.splice(targetIndex + (after ? 1 : 0), 0, source);
      return { ...layout, order };
    });
  }

  private setModuleHidden(module: AethericModule, hidden: boolean): void {
    if (CORE_MODULES.includes(module)) {
      new Notice("总览与导航是工作台锚点，不能隐藏");
      return;
    }
    const active = this.ctx.plugin.store.getSnapshot().activeModule;
    this.updateModuleLayout(layout => ({
      ...layout,
      hidden: hidden ? [...layout.hidden, module] : layout.hidden.filter(id => id !== module),
    }));
    if (hidden && active === module) {
      this.ctx.plugin.store.patch({ activeModule: "overview" });
      this.ctx.onHiddenActiveModule();
    }
  }

  private openRestoreMenu(event: MouseEvent, hidden: AethericModule[]): void {
    if (!hidden.length) return;
    const menu = new Menu();
    for (const moduleId of hidden) {
      const module = MODULES.find(candidate => candidate.id === moduleId);
      if (!module) continue;
      menu.addItem(item => item
        .setTitle(`恢复 ${module.label}`)
        .setIcon(module.icon)
        .onClick(() => this.setModuleHidden(module.id, false)));
    }
    menu.addSeparator();
    menu.addItem(item => item.setTitle("恢复全部模块").setIcon("eye").onClick(() => this.resetModuleLayout()));
    menu.showAtMouseEvent(event);
  }

  private resetModuleLayout(): void {
    this.ctx.plugin.store.patch({
      moduleLayout: normalizeModuleLayout({
        order: MODULES.map(module => module.id),
        hidden: [],
      }),
    });
    this.render();
    new Notice("左侧模块布局已恢复默认");
  }
}
