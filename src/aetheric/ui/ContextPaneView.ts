import { App, Notice, TFile, normalizePath, setIcon } from "obsidian";
import type { KnowledgeNodeViewModel, ContextTab, AethericModule } from "../types";
import { moduleUsesContextPane } from "../ModuleSurfacePolicy";
import { attachMiddleClickOpen } from "./AosUI";
import type { StudyProgressService } from "../services/StudyProgressService";

export interface ContextPaneViewContext {
  app: App;
  plugin: any;
  getSelectedNode: () => KnowledgeNodeViewModel | null;
  setSelectedNode: (node: KnowledgeNodeViewModel | null) => void;
  getContextTab: () => ContextTab;
  setContextTab: (tab: ContextTab) => void;
  isCollapsed: () => boolean;
  toggleCollapsed: (force?: boolean) => void;
  openNode: (node: KnowledgeNodeViewModel, options?: { newTab?: boolean }) => Promise<void>;
  selectNode: (node: KnowledgeNodeViewModel) => void;
  selectFolder: (folderPath: string) => void;
  switchModule: (module: AethericModule) => void;
  setGraphScope?: (scope: any) => void;
  toggleFavorite: (path: string) => void;
  formatBytes: (bytes: number) => string;
  openNoteEditorModal: (node?: KnowledgeNodeViewModel) => void;
  openNoteDeleteModal: (node: KnowledgeNodeViewModel) => void;
  openPermanentDeleteModal: (node: KnowledgeNodeViewModel) => void;
  restoreInspirationFromRecycleBin: (node: KnowledgeNodeViewModel) => Promise<void>;
  isInspirationRecycleBinPath: (path: string) => boolean;
  createWorkbenchActionButton: (
    parent: HTMLElement,
    text: string,
    icon: string,
    variant?: "is-primary" | "is-quiet" | "is-danger",
    hint?: string,
  ) => HTMLButtonElement;
  contextField: (parent: HTMLElement, label: string, value: string) => void;
  toNode: (path: string) => KnowledgeNodeViewModel | null;
  recordHistoryState: (push?: boolean) => void;
  applyModuleSurfacePolicy: (module: AethericModule) => void;
  studyProgressService?: StudyProgressService;
  onStudyStageChanged?: () => void;
}

export class ContextPaneView {
  private floatingStrip: HTMLElement | null = null;

  constructor(private context: ContextPaneViewContext) {}

  render(container: HTMLElement, root: HTMLElement): void {
    const activeModule = this.context.plugin.store.getSnapshot().activeModule as AethericModule;
    this.context.applyModuleSurfacePolicy(activeModule);
    container.empty();

    if (!moduleUsesContextPane(activeModule)) {
      this.removeFloatingStrip();
      return;
    }

    const selectedNode = this.context.getSelectedNode();
    if (this.context.isCollapsed() || !selectedNode) {
      this.renderFloatingStrip(root, selectedNode);
      return;
    }

    this.removeFloatingStrip();

    const header = container.createDiv({ cls: "aos-context-header" });
    const titleRow = header.createDiv({ cls: "aos-context-title-row" });
    titleRow.createDiv({ cls: "aos-context-title", text: selectedNode?.title ?? "节点上下文" });
    const closeBtn = titleRow.createEl("button", {
      cls: "aos-context-close-btn",
      attr: { "aria-label": "收起详情面板", title: "收起" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => {
      this.context.toggleCollapsed(true);
    });
    if (selectedNode) header.createDiv({ cls: "aos-context-path", text: selectedNode.path });
    else header.createDiv({ cls: "aos-context-path", text: "选择知识节点后显示真实上下文" });

    let currentTab = this.context.getContextTab();
    if (!(["overview", "outline", "relations", "preview"] as string[]).includes(currentTab)) {
      currentTab = "overview";
      this.context.setContextTab("overview");
    }
    if (currentTab === "preview") {
      currentTab = "outline";
      this.context.setContextTab("outline");
    }

    const tabs = container.createDiv({ cls: "aos-context-tabs" });
    const tabItems: Array<[ContextTab, string]> = [["overview", "概览"], ["outline", "目录"], ["relations", "关联"]];
    for (const [id, label] of tabItems) {
      const button = tabs.createEl("button", { text: label });
      button.classList.toggle("is-active", currentTab === id);
      button.addEventListener("click", () => {
        this.context.setContextTab(id);
        this.render(container, root);
        this.context.recordHistoryState(true);
      });
    }

    const body = container.createDiv({ cls: "aos-context-body" });
    if (!selectedNode) {
      body.createDiv({ cls: "aos-empty-state", text: "从导航、最近访问或搜索结果中选择一个节点。" });
      const create = this.context.createWorkbenchActionButton(body, "新建笔记", "file-plus-2", "is-primary", "在当前导航目录新建 Markdown 笔记");
      create.addEventListener("click", () => void this.context.openNoteEditorModal());
      return;
    }

    if (currentTab === "overview") this.renderContextOverview(body, selectedNode);
    if (currentTab === "outline") void this.renderContextOutline(body, selectedNode);
    if (currentTab === "relations") this.renderContextRelations(body, selectedNode);

    const actions = container.createDiv({ cls: "aos-context-actions" });
    const open = this.context.createWorkbenchActionButton(actions, "打开", "external-link", "is-quiet", "在 Obsidian 编辑器打开笔记");
    open.addEventListener("click", () => void this.context.openNode(selectedNode));
    attachMiddleClickOpen(open, () => void this.context.openNode(selectedNode, { newTab: true }));
    const edit = this.context.createWorkbenchActionButton(actions, "编辑", "pencil", "is-primary", "编辑这篇笔记的完整 Markdown");
    edit.disabled = selectedNode.extension.toLowerCase() !== "md";
    edit.addEventListener("click", () => void this.context.openNoteEditorModal(selectedNode));
    const favorite = this.context.createWorkbenchActionButton(
      actions,
      this.context.plugin.store.getSnapshot().favoritePaths.includes(selectedNode.path) ? "取消收藏" : "收藏",
      "star",
      "is-quiet",
      "切换节点收藏",
    );
    favorite.addEventListener("click", () => this.context.toggleFavorite(selectedNode.path));

    if (this.context.isInspirationRecycleBinPath(selectedNode.path)) {
      const restore = this.context.createWorkbenchActionButton(actions, "恢复", "rotate-ccw", "is-primary", "恢复到原收件箱路径；不改写双链");
      restore.addEventListener("click", () => void this.context.restoreInspirationFromRecycleBin(selectedNode));
      const permanentlyDelete = this.context.createWorkbenchActionButton(actions, "彻底删除", "trash", "is-danger", "不可逆；会先展示双链与附件清理预检");
      permanentlyDelete.addEventListener("click", () => this.context.openPermanentDeleteModal(selectedNode));
    } else {
      const remove = this.context.createWorkbenchActionButton(actions, "移入回收站", "trash-2", "is-danger", "将笔记移入 Obsidian 系统回收站");
      remove.addEventListener("click", () => this.context.openNoteDeleteModal(selectedNode));
    }
  }

  renderFloatingStrip(root: HTMLElement, selectedNode: KnowledgeNodeViewModel | null): void {
    const activeModule = this.context.plugin.store.getSnapshot().activeModule as AethericModule;
    if (!moduleUsesContextPane(activeModule) || !selectedNode || !root) {
      this.removeFloatingStrip();
      return;
    }
    if (this.floatingStrip) return;
    const strip = root.createEl("button", {
      cls: "aos-context-floating-strip",
      attr: { "aria-label": "展开笔记详情面板", title: `展开详情：${selectedNode.title}` }
    });
    const ico = strip.createSpan({ cls: "strip-ico" });
    setIcon(ico, "panel-right-open");
    strip.createSpan({ text: "详情" });
    strip.addEventListener("click", () => {
      this.context.toggleCollapsed(false);
    });
    this.floatingStrip = strip;
  }

  removeFloatingStrip(): void {
    if (this.floatingStrip) {
      this.floatingStrip.remove();
      this.floatingStrip = null;
    }
  }

  private renderContextOverview(parent: HTMLElement, node: KnowledgeNodeViewModel): void {
    const card = parent.createDiv({ cls: "aos-context-card" });
    this.context.contextField(card, "类型", node.kind);
    this.context.contextField(card, "状态", node.lifecycleStatus ?? "未声明");
    this.context.contextField(card, "大小", this.context.formatBytes(node.size));
    this.context.contextField(card, "创建", new Date(node.ctime).toLocaleString("zh-CN"));
    this.context.contextField(card, "修改", new Date(node.mtime).toLocaleString("zh-CN"));
    if (node.tags.length) this.context.contextField(card, "标签", node.tags.join(" "));
    this.context.studyProgressService?.renderStudyStageStepper(parent, node, {
      compact: true,
      allowOptIn: true,
      onChanged: () => {
        this.context.onStudyStageChanged?.();
      },
    });
  }

  private renderContextRelations(parent: HTMLElement, node: KnowledgeNodeViewModel): void {
    const normalized = normalizePath(node.path);
    const outgoingPaths = this.context.plugin.indexService.getOutgoingPaths(normalized);
    const backlinks = this.context.plugin.indexService.getBacklinkPaths(normalized);
    const relationCounts = this.context.plugin.indexService.getRelationCounts(normalized);

    // 1. Overview counts card
    const countsCard = parent.createDiv({ cls: "aos-context-card" });
    this.context.contextField(countsCard, "出链数量", `${outgoingPaths.length}`);
    this.context.contextField(countsCard, "反链数量", `${backlinks.length}`);
    this.context.contextField(countsCard, "未解析链接", `${relationCounts.unresolved}`);

    const graphBtn = countsCard.createEl("button", { cls: "aos-action-button", text: "在工作台图谱中聚焦" });
    graphBtn.setAttribute("style", "width: 100%; margin-top: 8px; font-size: 10px;");
    graphBtn.addEventListener("click", () => {
      if (this.context.setGraphScope) this.context.setGraphScope("current-file");
      this.context.switchModule("knowledge");
    });

    // 2. Outgoing Links list
    const outgoingSection = parent.createDiv({ cls: "aos-context-card" });
    outgoingSection.createDiv({ text: "出链节点列表", cls: "aos-relation-section-title" });
    const outgoingList = outgoingSection.createDiv({ cls: "aos-relation-list" });
    if (outgoingPaths.length > 0) {
      for (const targetPath of outgoingPaths) {
        const targetNode = this.context.toNode(targetPath);
        const name = targetNode ? targetNode.title : targetPath.split("/").pop() || targetPath;
        const item = outgoingList.createDiv({ cls: "aos-relation-item", text: name });
        item.setAttribute("title", targetPath);
        item.addEventListener("click", () => {
          if (targetNode) {
            this.context.switchModule("navigation");
            this.context.selectFolder(targetNode.parentPath);
            this.context.selectNode(targetNode);
          } else {
            new Notice(`无法在索引中找到节点：${targetPath}`);
          }
        });
      }
    } else {
      outgoingList.createDiv({ cls: "aos-empty-state", text: "该节点没有指向其它节点的出链。" });
    }

    // 3. Backlinks list
    const backlinksSection = parent.createDiv({ cls: "aos-context-card" });
    backlinksSection.createDiv({ text: "反链来源列表", cls: "aos-relation-section-title" });
    const backlinksList = backlinksSection.createDiv({ cls: "aos-relation-list" });
    if (backlinks.length > 0) {
      for (const sourcePath of backlinks) {
        const sourceNode = this.context.toNode(sourcePath);
        const name = sourceNode ? sourceNode.title : sourcePath.split("/").pop() || sourcePath;
        const item = backlinksList.createDiv({ cls: "aos-relation-item", text: name });
        item.setAttribute("title", sourcePath);
        item.addEventListener("click", () => {
          if (sourceNode) {
            this.context.switchModule("navigation");
            this.context.selectFolder(sourceNode.parentPath);
            this.context.selectNode(sourceNode);
          } else {
            new Notice(`无法在索引中找到节点：${sourcePath}`);
          }
        });
      }
    } else {
      backlinksList.createDiv({ cls: "aos-empty-state", text: "尚无其它节点引用此节点。" });
    }
  }

  private async renderContextOutline(parent: HTMLElement, node: KnowledgeNodeViewModel): Promise<void> {
    const card = parent.createDiv({ cls: "aos-context-card aos-context-outline" });
    const file = this.context.app.vault.getAbstractFileByPath(node.path);
    if (!(file instanceof TFile) || file.extension !== "md") {
      card.createDiv({ cls: "aos-empty-state", text: "该节点非 Markdown 文件，无法提取篇章大纲。" });
      return;
    }

    let headings = this.context.app.metadataCache.getFileCache(file)?.headings;
    if (!headings || headings.length === 0) {
      try {
        const markdown = await this.context.app.vault.cachedRead(file);
        const lines = markdown.split(/\r?\n/);
        const parsedHeadings: Array<{ heading: string; level: number }> = [];
        for (const line of lines) {
          const m = line.match(/^(#{1,6})\s+(.*)$/);
          if (m) {
            parsedHeadings.push({
              level: m[1].length,
              heading: m[2].trim(),
            });
          }
        }
        if (parsedHeadings.length > 0) {
          headings = parsedHeadings as any;
        }
      } catch {
        // fallback
      }
    }

    if (!headings || headings.length === 0) {
      const empty = card.createDiv({ cls: "aos-empty-state aos-outline-empty" });
      const emptyIcon = empty.createSpan({ cls: "empty-icon" });
      setIcon(emptyIcon, "list-ordered");
      empty.createDiv({ text: "本文暂无层级标题 (H1~H6)" });
      empty.createDiv({ cls: "aos-empty-hint", text: "编辑正文添加 # 一级标题 或 ## 二级标题 即可生成篇章目录树" });
      return;
    }

    const headBar = card.createDiv({ cls: "aos-outline-bar" });
    const countSpan = headBar.createSpan({ cls: "aos-outline-count" });
    const listIco = countSpan.createSpan({ cls: "bar-icon" });
    setIcon(listIco, "list-tree");
    countSpan.createSpan({ text: `全书纲目 · ${headings.length} 节` });

    headBar.createSpan({ cls: "aos-outline-hint", text: "点击直接平滑跳读" });

    const list = card.createDiv({ cls: "aos-outline-list" });
    for (let i = 0; i < headings.length; i++) {
      const h = headings[i];
      const cleanTitle = h.heading.replace(/[#*`~\[\]]/g, "").trim() || h.heading;
      const item = list.createEl("button", {
        cls: `aos-outline-item depth-${h.level}`,
      });

      item.createSpan({ cls: `aos-outline-badge level-${h.level}`, text: `H${h.level}` });
      item.createSpan({ cls: "aos-outline-title", text: cleanTitle });

      item.addEventListener("click", () => {
        list.querySelectorAll(".aos-outline-item").forEach(el => el.classList.remove("is-active"));
        item.classList.add("is-active");

        const readerBody = document.querySelector(".aos-doc-body");
        if (readerBody) {
          const headerTags = Array.from(readerBody.querySelectorAll("h1, h2, h3, h4, h5, h6")) as HTMLElement[];
          const matched = headerTags.find(el => {
            const elText = el.textContent?.replace(/[#*`~\[\]]/g, "").trim() || "";
            return elText === cleanTitle || elText.includes(cleanTitle) || cleanTitle.includes(elText);
          }) || headerTags[i];

          if (matched) {
            matched.scrollIntoView({ behavior: "smooth", block: "start" });
            matched.classList.remove("aos-heading-target-active");
            window.requestAnimationFrame(() => {
              matched.classList.add("aos-heading-target-active");
              setTimeout(() => {
                matched.classList.remove("aos-heading-target-active");
              }, 1800);
            });
          }
        }
      });
    }
  }

  unmount(): void {
    this.removeFloatingStrip();
  }
}
