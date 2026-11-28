import { App, Notice, setIcon, TFile } from "obsidian";
import type { KnowledgeNodeViewModel } from "../types";
import { attachMiddleClickOpen } from "../ui/AosUI";
import { DocPaperRenderer } from "../ui/DocPaperRenderer";
import { attachHorizontalDragScroll } from "../ui/DragScrollHelper";
import type { StudyProgressService } from "../services/StudyProgressService";

export interface NavigationPageContext {
  switchModule: (module: string) => void;
  selectFolder: (folderPath: string) => void;
  selectNode: (node: KnowledgeNodeViewModel) => void;
  toNode: (path: string) => KnowledgeNodeViewModel | null;
  openNode: (node: KnowledgeNodeViewModel, options?: { newTab?: boolean }) => Promise<void>;
  openNoteEditorModal: (node?: KnowledgeNodeViewModel) => Promise<void>;
  toggleFavorite: (path: string) => void;
  toggleContextPane: (forceCollapse?: boolean) => void;
  isContextPaneCollapsed: () => boolean;
  getSelectedNode: () => KnowledgeNodeViewModel | null;
  setSelectedNode: (node: KnowledgeNodeViewModel | null) => void;
  renderContext: () => void;
  registerDomEvent: (el: HTMLElement, type: string, handler: (event: any) => void) => void;
  studyProgressService?: StudyProgressService;
}

/**
 * NavigationPage: 林下书卷 · 本机原生知识导航与阅读器工作台
 * 
 * 性能根治方案（消除导航区卡顿）：
 * 1. 物理 DOM 瞬时复用（Instant DOM Re-attachment）：从其他功能区切回导航时，0ms append 原生纸张，不重复解析 Markdown；
 * 2. 滚动高度无损还原（Scroll Position Preservation）：切走切回阅读位置分毫不差；
 * 3. 异步并发防抖（Render Token Guard）：快速连点笔记时自动取消前置渲染任务，杜绝主线程排队阻塞；
 * 4. 大纲与反链分帧调度（De-prioritized Context Analytics）：正文优先秒现，重型反链分析延后 1 帧。
 */
export class NavigationPage {
  private app: App;
  private plugin: any;
  private ctx: NavigationPageContext;

  private container: HTMLElement | null = null;
  private cachedPageEl: HTMLDivElement | null = null;
  private lastRenderedPath: string | null = null;
  private cachedScrollTop = 0;
  private toolbarCollapsed = false;
  private navigationContextToggleBtn: HTMLButtonElement | null = null;
  private paperRenderer: DocPaperRenderer;

  constructor(app: App, plugin: any, context: NavigationPageContext) {
    this.app = app;
    this.plugin = plugin;
    this.ctx = context;
    this.paperRenderer = new DocPaperRenderer(app);
  }

  /**
   * 挂载导航视域
   */
  public mount(container: HTMLElement): void {
    this.container = container;
    const selectedNode = this.ctx.getSelectedNode();

    // 性能优化核心：如果已有渲染好的纸张 DOM，且当前笔记路径未变，直接 0ms 挂载，绝不重新走 MarkdownRenderer！
    if (this.cachedPageEl && selectedNode && this.lastRenderedPath === selectedNode.path) {
      container.empty();
      container.appendChild(this.cachedPageEl);
      const scrollEl = this.paperRenderer.getScrollEl();
      if (scrollEl && this.cachedScrollTop > 0) {
        scrollEl.scrollTop = this.cachedScrollTop;
      }
      this.updateNavigationContextToggleBtn();
      return;
    }

    // 否则（初次打开或换了笔记），清空并新建
    container.empty();
    const page = container.createDiv({ cls: "aos-page aos-navigation-page aos-doc-reader-view" });
    this.cachedPageEl = page;

    this.render();
  }

  /**
   * 卸载导航视域：切出到总览/日程时调用
   * 重点：只记录滚动条位置并取消未决请求，不销毁 cachedPageEl，保留给下次 0ms 秒开！
   */
  public unmount(): void {
    this.paperRenderer.cancelPending();
    const scrollEl = this.paperRenderer.getScrollEl();
    if (scrollEl) {
      this.cachedScrollTop = scrollEl.scrollTop;
    }
    this.container = null;
  }

  /** Full teardown when AethericShellView closes. */
  public destroy(): void {
    this.unmount();
    this.paperRenderer.destroy();
    this.cachedPageEl = null;
    this.lastRenderedPath = null;
  }

  /**
   * 外部刷新（例如设置变动）
   */
  public refresh(): void {
    if (this.cachedPageEl && this.container?.contains(this.cachedPageEl)) {
      this.render();
    }
  }

  /**
   * 节点变更通知（左侧树选中新笔记时调用）
   */
  public onNodeSelected(node: KnowledgeNodeViewModel): void {
    // 如果点击的就是当前已经打开的笔记，无需任何重绘，消除冗余刷新
    if (this.lastRenderedPath === node.path && this.cachedPageEl && this.container?.contains(this.cachedPageEl)) {
      return;
    }
    this.cachedScrollTop = 0;
    if (this.cachedPageEl && this.container?.contains(this.cachedPageEl)) {
      this.render();
    }
  }

  /**
   * 内部完整渲染流程
   */
  private render(): void {
    if (!this.cachedPageEl) return;
    this.paperRenderer.destroy();
    this.cachedPageEl.empty();
    this.navigationContextToggleBtn = null;

    const folderPath = this.plugin.store.getSnapshot().selectedFolderPath;
    let selectedNode = this.ctx.getSelectedNode();

    // 若无选中节点，尝试拾取当前目录的主笔记 (README / index / 同名笔记)
    if (!selectedNode && folderPath) {
      const files = this.plugin.indexService.listFiles(folderPath);
      if (files.length > 0) {
        const primary = files.find((f: any) =>
          f.name.toLowerCase().startsWith("readme") ||
          f.name.toLowerCase().startsWith("index") ||
          f.name.toLowerCase() === folderPath.split("/").pop()?.toLowerCase()
        ) || files[0];
        const node = this.ctx.toNode(primary.path);
        if (node) {
          selectedNode = node;
          this.ctx.setSelectedNode(node);
          this.plugin.store.patch({ selectedFilePath: node.path });
          // 分帧调度右侧上下文更新，不卡死首屏
          requestAnimationFrame(() => this.ctx.renderContext());
        }
      }
    }

    // 1. 顶部面包屑与快捷动作栏（独立宿主容器，收起/展开不重绘正文）
    const toolbarHost = this.cachedPageEl.createDiv({ cls: "aos-doc-toolbar-host" });
    this.renderToolbar(toolbarHost, selectedNode, folderPath);

    // 2. 中央内容区：正文纸张阅读器 vs 未选文件落地引导页
    if (selectedNode) {
      this.lastRenderedPath = null;
      void this.renderDocumentPresentation(this.cachedPageEl, selectedNode);
    } else {
      this.lastRenderedPath = null;
      this.renderDocumentLanding(this.cachedPageEl, folderPath);
    }
  }

  /**
   * 渲染顶部工具栏与面包屑
   */
  private renderToolbar(host: HTMLElement, selectedNode: KnowledgeNodeViewModel | null, folderPath: string): void {
    host.empty();
    const toolbar = host.createDiv({
      cls: `aos-file-toolbar aos-doc-toolbar ${this.toolbarCollapsed ? "is-collapsed" : ""}`,
    });

    if (this.toolbarCollapsed) {
      const compactTitle = selectedNode?.title || folderPath.split("/").filter(Boolean).pop() || "林下书卷";
      toolbar.createSpan({ cls: "aos-doc-toolbar-collapsed-title", text: compactTitle });
      const expandToolbarBtn = this.createActionButton(
        toolbar,
        "展开顶栏",
        "chevrons-down",
        "is-quiet",
        "展开面包屑与笔记操作栏"
      );
      expandToolbarBtn.addEventListener("click", () => {
        this.toolbarCollapsed = false;
        this.renderToolbar(host, selectedNode, folderPath);
      });
      return;
    }

    const breadcrumbContainer = toolbar.createDiv({ cls: "aos-breadcrumb-container" });
    const breadcrumb = breadcrumbContainer.createDiv({ cls: "aos-breadcrumb" });
    const currentPath = selectedNode ? selectedNode.path : folderPath;
    const pathParts = currentPath.split("/").filter(Boolean);
    breadcrumbContainer.setAttribute("title", `${currentPath}（支持横向滚轮或拖拽查看完整路径）`);

    breadcrumb.createSpan({ text: "林下书卷" });
    for (let i = 0; i < pathParts.length; i++) {
      const part = pathParts[i];
      const isLast = i === pathParts.length - 1;
      const partEl = breadcrumb.createSpan({ cls: isLast ? "aos-breadcrumb-current" : "aos-breadcrumb-link", text: ` › ${part}` });
      if (!isLast) {
        const subFolder = pathParts.slice(0, i + 1).join("/");
        partEl.addEventListener("click", () => this.ctx.selectFolder(subFolder));
      }
    }
    attachHorizontalDragScroll(breadcrumbContainer);
    breadcrumbContainer.addEventListener("wheel", (event: WheelEvent) => {
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && breadcrumbContainer.scrollWidth > breadcrumbContainer.clientWidth) {
        event.preventDefault();
        breadcrumbContainer.scrollLeft += event.deltaY;
      }
    }, { passive: false });
    window.requestAnimationFrame(() => {
      if (breadcrumbContainer.isConnected) {
        breadcrumbContainer.scrollLeft = breadcrumbContainer.scrollWidth;
      }
    });

    const toolbarActions = toolbar.createDiv({ cls: "aos-file-toolbar-actions" });

    if (selectedNode) {
      const openNative = this.createActionButton(
        toolbarActions,
        "原生打开",
        "external-link",
        "is-quiet",
        "在系统默认原生标签页中打开"
      );
      openNative.addEventListener("click", () => void this.ctx.openNode(selectedNode));
      attachMiddleClickOpen(openNative, () => void this.ctx.openNode(selectedNode, { newTab: true }));

      const editNote = this.createActionButton(
        toolbarActions,
        "编辑",
        "pencil",
        "is-quiet",
        "编辑此笔记 Markdown 源码"
      );
      editNote.addEventListener("click", () => void this.ctx.openNoteEditorModal(selectedNode));

      const isFav = this.plugin.store.getSnapshot().favoritePaths.includes(selectedNode.path);
      const favBtn = this.createActionButton(
        toolbarActions,
        "",
        "star",
        isFav ? "is-primary" : "is-quiet",
        isFav ? "取消收藏" : "收藏此笔记"
      );
      favBtn.addEventListener("click", () => {
        this.ctx.toggleFavorite(selectedNode.path);
        this.render();
      });

      const copyPathBtn = this.createActionButton(
        toolbarActions,
        "",
        "copy",
        "is-quiet",
        "复制笔记路径到剪贴板"
      );
      copyPathBtn.addEventListener("click", () => {
        void navigator.clipboard.writeText(selectedNode.path);
        new Notice("已复制笔记路径");
      });
    }

    const createNote = this.createActionButton(
      toolbarActions,
      "",
      "file-plus-2",
      "is-quiet",
      "在当前目录新建 Markdown 笔记"
    );
    createNote.addEventListener("click", () => void this.ctx.openNoteEditorModal());

    const isContextOpen = !this.ctx.isContextPaneCollapsed() && selectedNode !== null;
    const toggleInfo = this.createActionButton(
      toolbarActions,
      isContextOpen ? "收起详情" : "详情",
      isContextOpen ? "panel-right-close" : "panel-right-open",
      isContextOpen ? "is-primary" : "is-quiet",
      "展开或收起右侧笔记详情面板"
    );
    this.navigationContextToggleBtn = toggleInfo;
    toggleInfo.addEventListener("click", () => {
      this.ctx.toggleContextPane();
      this.updateNavigationContextToggleBtn();
    });

    const collapseToolbarBtn = this.createActionButton(
      toolbarActions,
      "",
      "chevrons-up",
      "is-quiet",
      "收起顶栏，专注阅读正文"
    );
    collapseToolbarBtn.addEventListener("click", () => {
      this.toolbarCollapsed = true;
      this.renderToolbar(host, selectedNode, folderPath);
    });
  }

  /**
   * 渲染中央阅读器（核心正文：委托共享 DocPaperRenderer）
   */
  private async renderDocumentPresentation(parent: HTMLElement, node: KnowledgeNodeViewModel): Promise<void> {
    const abstract = this.app.vault.getAbstractFileByPath(node.path);
    const file = abstract instanceof TFile ? abstract : null;
    const siblingFiles: TFile[] = [];
    if (node.parentPath) {
      for (const sib of this.plugin.indexService.listFiles(node.parentPath)) {
        if (!sib.path.endsWith(".md")) continue;
        const f = this.app.vault.getAbstractFileByPath(sib.path);
        if (f instanceof TFile) siblingFiles.push(f);
      }
    }

    const ok = await this.paperRenderer.renderFile(parent, file, {
      title: node.title,
      parentPath: node.parentPath,
      siblingFiles,
      hoverParent: this.cachedPageEl,
      renderHeaderExtra: docHeader => {
        this.ctx.studyProgressService?.renderStudyStageStepper(docHeader, node, {
          onChanged: () => this.ctx.renderContext(),
        });
      },
      onSelectSibling: sib => {
        const targetNode = this.ctx.toNode(sib.path);
        if (targetNode) {
          this.ctx.selectNode(targetNode);
          this.render();
        }
      },
      onMiddleClickSibling: sib => {
        const targetNode = this.ctx.toNode(sib.path);
        if (targetNode) void this.ctx.openNode(targetNode, { newTab: true });
      },
      onOpenInternalPath: (destPath, newTab) => {
        const targetNode = this.ctx.toNode(destPath);
        if (!targetNode) return;
        if (newTab) {
          void this.ctx.openNode(targetNode, { newTab: true });
        } else {
          this.ctx.selectNode(targetNode);
          this.render();
        }
      },
    });
    if (ok) {
      this.lastRenderedPath = node.path;
    }
  }

  /**
   * 渲染未选文档时的落地引导页
   */
  private renderDocumentLanding(parent: HTMLElement, folderPath: string): void {
    const landing = parent.createDiv({ cls: "aos-doc-landing" });
    const hero = landing.createDiv({ cls: "aos-doc-landing-hero" });
    const heroIcon = hero.createSpan({ cls: "aos-doc-landing-icon" });
    setIcon(heroIcon, "book-open");
    hero.createEl("h2", { text: folderPath ? `卷帙书斋 · ${folderPath.split("/").pop()}` : "林下书卷 · 本机卷帙" });
    hero.createEl("p", {
      text: "从左侧导航树选择任意知识节点，即可在此舒心研读。支持 Callout 警示框、Mermaid 流程图、KaTeX 算式与双链漫游。",
    });

    const recentPaths = this.plugin.store.getSnapshot().recentFilePaths.slice(0, 6);
    if (recentPaths.length > 0) {
      landing.createDiv({ cls: "aos-doc-landing-section-title", text: "最近研读卷宗" });
      const grid = landing.createDiv({ cls: "aos-doc-landing-grid" });
      for (const path of recentPaths) {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) continue;
        const card = grid.createDiv({ cls: "aos-doc-landing-card" });
        const cardTop = card.createDiv({ cls: "aos-doc-landing-card-top" });
        const iconSpan = cardTop.createSpan({ cls: "card-icon" });
        setIcon(iconSpan, "file-text");
        cardTop.createSpan({ cls: "card-title", text: file.basename });
        card.createDiv({ cls: "card-path", text: file.path });
        card.addEventListener("click", () => {
          const node = this.ctx.toNode(file.path);
          if (node) {
            this.ctx.selectNode(node);
            this.render();
          }
        });
      }
    }
  }

  /**
   * 更新右侧面板切换按钮外观
   */
  public updateNavigationContextToggleBtn(): void {
    if (!this.navigationContextToggleBtn) return;
    const isContextOpen = !this.ctx.isContextPaneCollapsed() && this.ctx.getSelectedNode() !== null;
    const iconEl = this.navigationContextToggleBtn.querySelector<HTMLElement>(".btn-icon");
    if (iconEl) {
      setIcon(iconEl, isContextOpen ? "panel-right-close" : "panel-right-open");
    }
    const labelEl = this.navigationContextToggleBtn.querySelector<HTMLElement>(".btn-label");
    if (labelEl) {
      labelEl.setText(isContextOpen ? "收起详情" : "详情");
    }
    this.navigationContextToggleBtn.classList.toggle("is-primary", isContextOpen);
    this.navigationContextToggleBtn.classList.toggle("is-quiet", !isContextOpen);
  }

  private createActionButton(
    parent: HTMLElement,
    label: string,
    icon: string,
    variant: "is-primary" | "is-quiet" | "is-danger" = "is-quiet",
    title?: string
  ): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: `aos-btn aos-btn-compact ${label ? "" : "is-icon-only"} ${variant}`.trim(),
      attr: title ? { title, "aria-label": title } : undefined,
    });
    const ico = btn.createSpan({ cls: "btn-icon" });
    setIcon(ico, icon);
    if (label) {
      btn.createSpan({ cls: "btn-label", text: label });
    }
    return btn;
  }
}
