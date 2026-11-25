import { Notice, setIcon } from "obsidian";
import type ScriptoriumPlugin from "../../main";
import type { AethericModule, KnowledgeNodeViewModel } from "../types";

export function getWorkspaceSymbol(icon: string | undefined | null): string {
  if (!icon) return "◇";
  if (icon === "frog") return "◈";
  if (icon === "pinecone" || icon === "tree-pine") return "▲";
  if (icon === "feather") return "✎";
  if (icon === "book-open") return "▤";
  if (icon === "swords") return "⚔";
  return "◇";
}

export interface TopBarViewContext {
  plugin: ScriptoriumPlugin;
  registerDomEvent: (el: Document, type: keyof DocumentEventMap, cb: (evt: any) => any) => void;
  switchModule: (module: AethericModule) => void;
  selectWorkspace: (workspaceId: string) => void;
  selectFolder: (folderPath: string) => void;
  selectNode: (node: KnowledgeNodeViewModel) => void;
  openGlobalAgentDock: () => Promise<boolean>;
  openErrorReviewHub?: () => void;
  getErrorReviewStatus?: () => { text: string; hasDue: boolean };
  executeSearchQuery: (query: string) => void;
}

/**
 * TopBarView renders the workbench header: brand identity, workspace switcher,
 * quick command/search palette, system index badge, global Agent dock button,
 * and native Obsidian chrome toggle.
 */
export class TopBarView {
  private indexStatusEl!: HTMLSpanElement;
  private errorReviewBtnEl: HTMLButtonElement | null = null;
  private errorReviewLabelEl: HTMLSpanElement | null = null;
  private commandInputEl!: HTMLInputElement;
  private commandResultsEl!: HTMLDivElement;
  private commandMatches: KnowledgeNodeViewModel[] = [];
  private workspacePickerContainer!: HTMLDivElement;
  private workspaceTriggerBtn!: HTMLButtonElement;
  private workspaceDropdownEl!: HTMLDivElement;
  private isWorkspaceMenuOpen = false;

  constructor(private readonly ctx: TopBarViewContext) {}

  render(root: HTMLElement): void {
    const topbar = root.createDiv({ cls: "aos-topbar" });
    const brand = topbar.createDiv({ cls: "aos-brand" });
    brand.createSpan({ cls: "aos-brand-mark", text: "♜" });
    const brandText = brand.createDiv();
    brandText.createDiv({ cls: "aos-brand-title", text: this.ctx.plugin.settings.workbenchTitle || "Aetheric OS" });
    brandText.createDiv({ cls: "aos-brand-subtitle", text: "Agent Operations & Knowledge System" });

    this.renderWorkspacePicker(topbar);

    const command = topbar.createDiv({ cls: "aos-command-center" });
    command.createSpan({ cls: "aos-command-icon", text: "⌕" });
    this.commandInputEl = command.createEl("input", {
      cls: "aos-command-input",
      attr: { placeholder: "搜索 / > 命令 / @ Agent / / Skill / # 范围" },
    });
    this.commandInputEl.addEventListener("input", () => this.handleCommandInput());
    this.commandInputEl.addEventListener("keydown", event => {
      if (event.key === "Escape") this.hideCommandResults();
      if (event.key === "Enter") {
        const value = this.commandInputEl.value.trim();
        if (this.commandMatches.length && value && !/^[>@/#]/.test(value)) {
          this.chooseCommandNode(this.commandMatches[0]);
        } else {
          this.executeCommandCenter(value);
        }
      }
    });
    const syntax = command.createDiv({ cls: "aos-command-syntax" });
    for (const token of [">命令", "@Agent", "/Skill", "#范围"]) syntax.createSpan({ text: token });
    this.commandResultsEl = command.createDiv({ cls: "aos-command-results is-hidden" });
    this.ctx.registerDomEvent(document, "pointerdown", event => {
      if (!command.contains(event.target as Node)) this.hideCommandResults();
    });

    const status = topbar.createDiv({ cls: "aos-system-status" });
    status.createSpan({ cls: "aos-status-dot" });
    status.createSpan({ text: "在线" });
    this.indexStatusEl = status.createSpan({ cls: "aos-index-status" });

    const actions = topbar.createDiv({ cls: "aos-topbar-actions" });
    if (this.ctx.openErrorReviewHub) {
      const errorButton = actions.createEl("button", {
        cls: "aos-topbar-button aos-error-review-top-btn",
        attr: {
          type: "button",
          "aria-label": "打开错题回炉台",
          title: "查看今日到期错题与关联薄弱考点，随时进入盲刷回忆",
        },
      });
      const errorIcon = errorButton.createSpan({ cls: "aos-topbar-button-icon" });
      setIcon(errorIcon, "brain");
      this.errorReviewLabelEl = errorButton.createSpan({ cls: "aos-topbar-button-label", text: "错题回炉" });
      this.errorReviewBtnEl = errorButton;
      errorButton.addEventListener("click", () => this.ctx.openErrorReviewHub?.());
      this.updateErrorReviewBadge();
    }

    const agentButton = actions.createEl("button", {
      cls: "aos-topbar-button aos-global-agent-button",
      attr: {
        type: "button",
        "aria-label": "打开全局蛤蟆祥 Agent",
        title: "打开当前选中笔记与 Copilot；未选中笔记时打开空白页和文件目录",
      },
    });
    const agentIcon = agentButton.createSpan({ cls: "aos-topbar-button-icon" });
    setIcon(agentIcon, "bot");
    agentButton.createSpan({ cls: "aos-topbar-button-label", text: "Agent" });
    agentButton.addEventListener("click", () => void this.ctx.openGlobalAgentDock());

    const nativeButton = actions.createEl("button", {
      cls: "aos-topbar-button",
      attr: { type: "button", title: "切换天工台外观与 Obsidian 原生界面" },
    });
    const nativeIcon = nativeButton.createSpan({ cls: "aos-topbar-button-icon" });
    const nativeLabel = nativeButton.createSpan({ cls: "aos-topbar-button-label" });
    const updateNativeButton = (applied: boolean): void => {
      nativeIcon.empty();
      setIcon(nativeIcon, applied ? "eye" : "eye-off");
      nativeLabel.setText(applied ? "恢复原生界面" : "隐藏原生界面");
      nativeButton.setAttribute("aria-label", applied ? "恢复原生界面" : "隐藏原生界面");
      nativeButton.classList.toggle("is-applied", applied);
    };
    updateNativeButton(this.ctx.plugin.nativeUi.isApplied());
    nativeButton.addEventListener("click", () => void this.ctx.plugin.toggleNativeUi().then(applied => {
      updateNativeButton(applied);
    }));
  }

  getIndexStatusEl(): HTMLSpanElement {
    return this.indexStatusEl;
  }

  updateErrorReviewBadge(): void {
    if (!this.errorReviewBtnEl || !this.errorReviewLabelEl || !this.ctx.getErrorReviewStatus) return;
    const status = this.ctx.getErrorReviewStatus();
    if (this.errorReviewLabelEl.textContent !== status.text) {
      this.errorReviewLabelEl.setText(status.text);
    }
    this.errorReviewBtnEl.classList.toggle("has-due", status.hasDue);
  }

  clearCommandInput(): void {
    if (this.commandInputEl) this.commandInputEl.value = "";
  }

  updateWorkspacePicker(workspaceId: string): void {
    if (!this.workspacePickerContainer) return;
    const workspace = this.ctx.plugin.settings.workspaces.find(w => w.id === workspaceId);
    if (!workspace) return;
    const iconEl = this.workspaceTriggerBtn.querySelector(".aos-workspace-trigger-icon");
    if (iconEl) iconEl.textContent = getWorkspaceSymbol(workspace.icon);
    const labelEl = this.workspaceTriggerBtn.querySelector(".aos-workspace-trigger-label");
    if (labelEl) labelEl.textContent = workspace.name;

    this.workspaceDropdownEl.querySelectorAll(".aos-workspace-option").forEach(el => {
      const id = el.getAttribute("data-workspace-id");
      const isSelected = id === workspaceId;
      el.classList.toggle("is-selected", isSelected);
      const check = el.querySelector(".aos-workspace-option-check");
      if (isSelected && !check) {
        el.createSpan({ cls: "aos-workspace-option-check", text: "✓" });
      } else if (!isSelected && check) {
        check.remove();
      }
    });
  }

  private renderWorkspacePicker(parent: HTMLElement): void {
    const currentId = this.ctx.plugin.store.getSnapshot().selectedWorkspaceId;
    const currentWorkspace = this.ctx.plugin.settings.workspaces.find(w => w.id === currentId) || this.ctx.plugin.settings.workspaces[0];

    this.workspacePickerContainer = parent.createDiv({ cls: "aos-workspace-picker" });

    this.workspaceTriggerBtn = this.workspacePickerContainer.createEl("button", {
      cls: "aos-workspace-trigger",
      attr: {
        type: "button",
        title: "切换工作空间（主仓 / 副仓）",
        "aria-label": "工作空间切换",
        "aria-haspopup": "true",
        "aria-expanded": "false",
      },
    });

    const triggerIcon = this.workspaceTriggerBtn.createSpan({ cls: "aos-workspace-trigger-icon" });
    triggerIcon.textContent = getWorkspaceSymbol(currentWorkspace?.icon);

    this.workspaceTriggerBtn.createSpan({
      cls: "aos-workspace-trigger-label",
      text: currentWorkspace?.name || "选择仓位",
    });

    this.workspaceTriggerBtn.createSpan({ cls: "aos-workspace-trigger-chevron", text: "▾" });

    this.workspaceDropdownEl = this.workspacePickerContainer.createDiv({ cls: "aos-workspace-dropdown" });

    for (const workspace of this.ctx.plugin.settings.workspaces) {
      const isSelected = workspace.id === currentId;
      const opt = this.workspaceDropdownEl.createDiv({
        cls: `aos-workspace-option ${isSelected ? "is-selected" : ""}`,
        attr: { "data-workspace-id": workspace.id },
      });
      const optIcon = opt.createSpan({ cls: "aos-workspace-option-icon" });
      optIcon.textContent = getWorkspaceSymbol(workspace.icon);

      opt.createSpan({ cls: "aos-workspace-option-name", text: workspace.name });

      if (workspace.id === "hamaxiang") {
        opt.createSpan({ cls: "aos-workspace-option-badge", text: "主仓" });
      } else {
        opt.createSpan({ cls: "aos-workspace-option-badge mod-sub", text: "副仓" });
      }

      if (isSelected) {
        opt.createSpan({ cls: "aos-workspace-option-check", text: "✓" });
      }

      opt.addEventListener("click", (e) => {
        e.stopPropagation();
        this.closeWorkspaceMenu();
        this.ctx.selectWorkspace(workspace.id);
      });
    }

    this.workspaceTriggerBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleWorkspaceMenu();
    });

    this.ctx.registerDomEvent(document, "pointerdown", (e) => {
      if (this.isWorkspaceMenuOpen && !this.workspacePickerContainer.contains(e.target as Node)) {
        this.closeWorkspaceMenu();
      }
    });
  }

  private toggleWorkspaceMenu(): void {
    if (this.isWorkspaceMenuOpen) {
      this.closeWorkspaceMenu();
    } else {
      this.openWorkspaceMenu();
    }
  }

  private openWorkspaceMenu(): void {
    this.isWorkspaceMenuOpen = true;
    this.workspacePickerContainer?.addClass("is-open");
    this.workspaceTriggerBtn?.setAttribute("aria-expanded", "true");
  }

  private closeWorkspaceMenu(): void {
    this.isWorkspaceMenuOpen = false;
    this.workspacePickerContainer?.removeClass("is-open");
    this.workspaceTriggerBtn?.setAttribute("aria-expanded", "false");
  }

  private handleCommandInput(): void {
    const value = this.commandInputEl.value.trim();
    this.commandMatches = [];
    if (!value) {
      this.hideCommandResults();
      return;
    }
    if (value.startsWith(">")) {
      const needle = value.slice(1).trim();
      const commands = [
        ["总览", "切换到系统总览", () => this.ctx.switchModule("overview")],
        ["导航", "打开知识节点导航", () => this.ctx.switchModule("navigation")],
        ["灵感", "打开灵感收件箱", () => this.ctx.switchModule("inspiration")],
        ["图谱", "打开上下文动态图谱", () => this.ctx.switchModule("knowledge")],
        [this.ctx.plugin.nativeUi.isApplied() ? "恢复原生界面" : "隐藏原生界面", "切换 Obsidian 原生外观", () => void this.ctx.plugin.toggleNativeUi()],
      ] as Array<[string, string, () => void]>;
      this.showCommandItems(
        commands
          .filter(item => !needle || item[0].includes(needle))
          .map(([primary, secondary, action]) => ({ primary, secondary, action })),
      );
      return;
    }
    if (value.startsWith("#")) {
      const needle = value.slice(1).trim().toLocaleLowerCase("zh-CN");
      this.showCommandItems(
        this.ctx.plugin.settings.workspaces
          .filter(workspace => !needle || workspace.name.toLocaleLowerCase("zh-CN").includes(needle))
          .map(workspace => ({
            primary: `${getWorkspaceSymbol(workspace.icon)} ${workspace.name}`,
            secondary: "切换工作域",
            action: () => this.ctx.selectWorkspace(workspace.id),
          })),
      );
      return;
    }
    if (value.startsWith("@")) {
      this.showCommandItems([{ primary: "Agent 路由尚未接入", secondary: "不会虚构 Agent 执行；当前可在蛤蟆祥控制台使用现有能力", action: () => this.ctx.switchModule("tasks") }]);
      return;
    }
    if (value.startsWith("/")) {
      this.showCommandItems([{ primary: "Skill 路由尚未接入", secondary: "统一任务契约完成后在此列出真实 Skill", action: () => new Notice("当前没有已接入的 Aetheric Skill") }]);
      return;
    }
    this.commandMatches = this.ctx.plugin.indexService.search(value, null, "", "vault").slice(0, 8);
    this.showCommandItems(this.commandMatches.map(node => ({
      primary: node.title,
      secondary: `${node.parentPath || "Vault"}${node.tags.length ? ` · ${node.tags.slice(0, 2).join(" ")}` : ""}`,
      action: () => this.chooseCommandNode(node),
    })));
  }

  private showCommandItems(items: Array<{ primary: string; secondary: string; action: () => void }>): void {
    this.commandResultsEl.empty();
    this.commandResultsEl.classList.remove("is-hidden");
    if (!items.length) {
      this.commandResultsEl.createDiv({ cls: "aos-command-empty", text: "没有匹配结果" });
      return;
    }
    for (const item of items) {
      const button = this.commandResultsEl.createEl("button", { cls: "aos-command-result" });
      button.createSpan({ cls: "aos-command-result-title", text: item.primary });
      button.createSpan({ cls: "aos-command-result-meta", text: item.secondary });
      button.addEventListener("click", () => {
        this.hideCommandResults();
        item.action();
      });
    }
  }

  private hideCommandResults(): void {
    this.commandResultsEl?.classList.add("is-hidden");
  }

  private chooseCommandNode(node: KnowledgeNodeViewModel): void {
    this.hideCommandResults();
    this.ctx.selectFolder(node.parentPath);
    this.ctx.selectNode(node);
  }

  private executeCommandCenter(raw: string): void {
    const value = raw.trim();
    if (!value) return;
    if (value.startsWith(">")) {
      const command = value.slice(1).trim();
      if (command.includes("总览")) this.ctx.switchModule("overview");
      else if (command.includes("导航")) this.ctx.switchModule("navigation");
      else if (command.includes("图谱")) this.ctx.switchModule("knowledge");
      else if (command.includes("恢复") || command.includes("隐藏")) void this.ctx.plugin.toggleNativeUi();
      else new Notice(`未找到 Aetheric 命令：${command}`);
      return;
    }
    if (value.startsWith("#")) {
      const scope = value.slice(1).trim().toLocaleLowerCase("zh-CN");
      const workspace = this.ctx.plugin.settings.workspaces.find(item => item.name.toLocaleLowerCase("zh-CN").includes(scope));
      if (workspace) this.ctx.selectWorkspace(workspace.id);
      else new Notice(`未找到工作域：${scope}`);
      return;
    }
    if (value.startsWith("@")) {
      new Notice("Agent 路由将在 Agent 工作页接入；当前不会虚构执行任务");
      return;
    }
    if (value.startsWith("/")) {
      new Notice("Skill 路由将在 Agent 工作页接入");
      return;
    }
    this.ctx.executeSearchQuery(value);
    this.hideCommandResults();
  }
}
