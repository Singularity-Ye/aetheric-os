import { App, Component, Notice, setIcon, TFile, MarkdownRenderer } from "obsidian";
import type { KnowledgeNodeViewModel } from "../types";
import { attachMiddleClickOpen } from "../ui/AosUI";
import { attachHorizontalDragScroll } from "../ui/DragScrollHelper";
import { enhanceEmbeddedIframes, resolveRenderedVaultImages } from "../DocMediaResolver";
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
  private readerWrapEl: HTMLDivElement | null = null;
  private lastRenderedPath: string | null = null;
  private cachedScrollTop = 0;
  private renderToken = 0;
  private docComponent: Component | null = null;
  private toolbarCollapsed = false;
  private navigationContextToggleBtn: HTMLButtonElement | null = null;

  constructor(app: App, plugin: any, context: NavigationPageContext) {
    this.app = app;
    this.plugin = plugin;
    this.ctx = context;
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
      if (this.readerWrapEl && this.cachedScrollTop > 0) {
        this.readerWrapEl.scrollTop = this.cachedScrollTop;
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
    this.renderToken++;
    if (this.readerWrapEl) {
      this.cachedScrollTop = this.readerWrapEl.scrollTop;
    }
    this.container = null;
  }

  /** Full teardown when AethericShellView closes. */
  public destroy(): void {
    this.unmount();
    this.unloadDocComponent();
    this.cachedPageEl = null;
    this.readerWrapEl = null;
    this.lastRenderedPath = null;
  }

  private unloadDocComponent(): void {
    if (this.docComponent) {
      this.docComponent.unload();
      this.docComponent = null;
    }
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
    this.unloadDocComponent();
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
        "源码编辑",
        "pencil",
        "is-quiet",
        "编辑此笔记 Markdown 源码"
      );
      editNote.addEventListener("click", () => void this.ctx.openNoteEditorModal(selectedNode));

      const isFav = this.plugin.store.getSnapshot().favoritePaths.includes(selectedNode.path);
      const favBtn = this.createActionButton(
        toolbarActions,
        isFav ? "已收藏" : "收藏",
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
        "复制路径",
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
      "新建笔记",
      "file-plus-2",
      "is-primary",
      "在当前目录新建 Markdown 笔记"
    );
    createNote.addEventListener("click", () => void this.ctx.openNoteEditorModal());

    const isContextOpen = !this.ctx.isContextPaneCollapsed() && selectedNode !== null;
    const toggleInfo = this.createActionButton(
      toolbarActions,
      isContextOpen ? "收起详情" : "展开详情",
      isContextOpen ? "panel-right-close" : "panel-right-open",
      isContextOpen ? "is-quiet" : "is-primary",
      "展开或收起右侧笔记详情面板"
    );
    this.navigationContextToggleBtn = toggleInfo;
    toggleInfo.addEventListener("click", () => {
      this.ctx.toggleContextPane();
      this.updateNavigationContextToggleBtn();
    });

    const collapseToolbarBtn = this.createActionButton(
      toolbarActions,
      "收起顶栏",
      "chevrons-up",
      "is-quiet",
      "收起面包屑与笔记操作栏，专注阅读正文"
    );
    collapseToolbarBtn.addEventListener("click", () => {
      this.toolbarCollapsed = true;
      this.renderToolbar(host, selectedNode, folderPath);
    });
  }

  /**
   * 渲染中央阅读器（核心正文）
   */
  private async renderDocumentPresentation(parent: HTMLElement, node: KnowledgeNodeViewModel): Promise<void> {
    const currentToken = ++this.renderToken;
    const readerWrap = parent.createDiv({ cls: "aos-doc-reader-scroll" });
    this.readerWrapEl = readerWrap;
    const paper = readerWrap.createDiv({ cls: "aos-doc-paper" });

    // 标题
    const docHeader = paper.createDiv({ cls: "aos-doc-header" });
    docHeader.createEl("h1", { cls: "aos-doc-title", text: node.title });

    // 元数据胶囊栏
    const metaBar = docHeader.createDiv({ cls: "aos-doc-meta-bar" });
    const file = this.app.vault.getAbstractFileByPath(node.path);
    if (file instanceof TFile) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter || {};

      if (node.parentPath) {
        const folderChip = metaBar.createSpan({ cls: "aos-doc-chip is-folder" });
        const fIcon = folderChip.createSpan({ cls: "chip-icon" });
        setIcon(fIcon, "folder");
        folderChip.createSpan({ text: node.parentPath.split("/").pop() || node.parentPath });
      }

      const rawTags = [...(cache?.tags?.map((t: any) => t.tag) || []), ...(Array.isArray(fm.tags) ? fm.tags.map((t: any) => `#${t}`) : [])];
      const uniqueTags = [...new Set(rawTags)];
      for (const tag of uniqueTags.slice(0, 5)) {
        const tagChip = metaBar.createSpan({ cls: "aos-doc-chip is-tag" });
        tagChip.setText(tag.startsWith("#") ? tag : `#${tag}`);
      }

      const timeChip = metaBar.createSpan({ cls: "aos-doc-chip is-time" });
      const tIcon = timeChip.createSpan({ cls: "chip-icon" });
      setIcon(tIcon, "clock");
      timeChip.createSpan({ text: new Date(file.stat.mtime).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) });

      const sizeChip = metaBar.createSpan({ cls: "aos-doc-chip is-size" });
      sizeChip.setText(`${(file.stat.size / 1024).toFixed(1)} KB`);
    }

    this.ctx.studyProgressService?.renderStudyStageStepper(docHeader, node, {
      onChanged: () => {
        this.ctx.renderContext();
      },
    });

    // 同卷目录快速水平切换胶囊
    if (node.parentPath) {
      const siblingFiles = this.plugin.indexService.listFiles(node.parentPath);
      if (siblingFiles.length > 1) {
        const switcherRow = paper.createDiv({ cls: "aos-doc-folder-switcher" });
        switcherRow.createSpan({ cls: "switcher-label", text: "本卷册目录：" });
        const switcherList = switcherRow.createDiv({ cls: "switcher-list" });
        let activePill: HTMLElement | null = null;
        for (const sib of siblingFiles.slice(0, 24)) {
          if (!sib.path.endsWith(".md")) continue;
          const isCurrent = sib.path === node.path;
          const pill = switcherList.createEl("button", {
            cls: `aos-doc-switch-pill ${isCurrent ? "is-active" : ""}`,
            text: sib.name.replace(/\.md$/, ""),
          });
          if (isCurrent) activePill = pill;
          if (!isCurrent) {
            pill.addEventListener("click", () => {
              const targetNode = this.ctx.toNode(sib.path);
              if (targetNode) {
                this.ctx.selectNode(targetNode);
                this.render();
              }
            });
          }
          attachMiddleClickOpen(pill, () => {
            const targetNode = this.ctx.toNode(sib.path);
            if (targetNode) void this.ctx.openNode(targetNode, { newTab: true });
          });
        }
        attachHorizontalDragScroll(switcherList);
        if (activePill) {
          requestAnimationFrame(() => activePill?.scrollIntoView({ inline: "center", block: "nearest" }));
        }
      }
    }

    // 正文内容容器
    const bodyEl = paper.createDiv({ cls: "aos-doc-body markdown-rendered markdown-preview-view" });

    if (!(file instanceof TFile) || file.extension !== "md") {
      bodyEl.createDiv({ cls: "aos-empty-hint", text: "当前节点非 Markdown 文件，无法渲染正文。" });
      return;
    }

    try {
      const markdown = await this.app.vault.cachedRead(file);
      // 若在异步读取期间又触发了新任务，丢弃过期的渲染，防止竞态冲突
      if (currentToken !== this.renderToken) return;

      this.unloadDocComponent();
      const docComponent = new Component();
      docComponent.load();
      this.docComponent = docComponent;

      await MarkdownRenderer.render(this.app, markdown, bodyEl, file.path, docComponent);
      if (currentToken !== this.renderToken) return;

      // 双链悬浮预览拦截（绑定至当次 docComponent，重渲染自动清理）
      docComponent.registerDomEvent(bodyEl, "mouseover", (event: any) => {
        const target = event.target as HTMLElement;
        if (target.tagName === "A" && target.classList.contains("internal-link")) {
          const linktext = target.getAttribute("data-href") || target.getAttribute("href");
          if (linktext) {
            this.app.workspace.trigger("hover-link", {
              event,
              source: "aetheric-os",
              hoverParent: this.cachedPageEl,
              targetEl: target,
              linktext: linktext,
              sourcePath: node.path,
            });
          }
        }
      });

      // 双链点击内联漫游拦截 + 中键新标签页打开
      const resolveInternalTarget = (target: Element | null): KnowledgeNodeViewModel | null => {
        if (!target) return null;
        const linktext = target.getAttribute("data-href") || target.getAttribute("href");
        if (!linktext) return null;
        const destFile = this.app.metadataCache.getFirstLinkpathDest(linktext, file.path);
        if (destFile instanceof TFile) return this.ctx.toNode(destFile.path);
        new Notice(`链接目标暂未创建：${linktext}`);
        return null;
      };
      docComponent.registerDomEvent(bodyEl, "click", (event: any) => {
        const target = (event.target as HTMLElement).closest("a.internal-link");
        if (target) {
          event.preventDefault();
          const targetNode = resolveInternalTarget(target);
          if (targetNode) {
            this.ctx.selectNode(targetNode);
            this.render();
          }
        }
      });
      docComponent.registerDomEvent(bodyEl, "mousedown", (event: MouseEvent) => {
        if (event.button !== 1) return;
        const target = (event.target as HTMLElement | null)?.closest("a.internal-link");
        if (target) event.preventDefault();
      });
      docComponent.registerDomEvent(bodyEl, "auxclick", (event: MouseEvent) => {
        if (event.button !== 1) return;
        const target = (event.target as HTMLElement | null)?.closest("a.internal-link");
        if (!target) return;
        event.preventDefault();
        event.stopPropagation();
        const targetNode = resolveInternalTarget(target);
        if (targetNode) void this.ctx.openNode(targetNode, { newTab: true });
      });

      // 相对路径图片与 .internal-embed 本地资源解析 + iframe 安全比例包装
      resolveRenderedVaultImages(this.app, bodyEl, file.path);
      enhanceEmbeddedIframes(bodyEl);

      // 异步渲染完全成功后，再更新确认的渲染路径 (解决 P1-06 竞态与虚假缓存)
      if (currentToken === this.renderToken) {
        this.lastRenderedPath = node.path;
      }

    } catch (err) {
      if (currentToken !== this.renderToken) return;
      bodyEl.createDiv({
        cls: "aos-doc-error",
        text: `正文渲染失败：${err instanceof Error ? err.message : String(err)}`,
      });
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
    this.navigationContextToggleBtn.setText(isContextOpen ? "收起详情" : "展开详情");
    this.navigationContextToggleBtn.classList.toggle("is-primary", !isContextOpen);
    this.navigationContextToggleBtn.classList.toggle("is-quiet", isContextOpen);
  }

  private createActionButton(
    parent: HTMLElement,
    label: string,
    icon: string,
    variant: "is-primary" | "is-quiet" | "is-danger" = "is-quiet",
    title?: string
  ): HTMLButtonElement {
    const btn = parent.createEl("button", {
      cls: `aos-btn aos-btn-compact ${variant}`,
      attr: title ? { title, "aria-label": title } : undefined,
    });
    const ico = btn.createSpan({ cls: "btn-icon" });
    setIcon(ico, icon);
    btn.createSpan({ text: label });
    return btn;
  }
}
