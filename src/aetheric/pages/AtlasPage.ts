import { App, Menu, TFile, normalizePath, setIcon } from "obsidian";
import { AosUI } from "../ui/AosUI";
import { CompatAdapter } from "../CompatAdapter";
import type { GraphScope, KnowledgeNodeViewModel } from "../types";

export interface AtlasPageContext {
  app: App;
  plugin: any;
  shell: any;
  getWorkspace: () => any;
  toNode: (path: string) => KnowledgeNodeViewModel | null;
  selectNode: (node: KnowledgeNodeViewModel, pushHistory?: boolean) => void;
  openNode: (node: KnowledgeNodeViewModel, options?: { newTab?: boolean }) => Promise<void>;
  selectFolder: (folderPath: string, pushHistory?: boolean) => void;
  toggleFavorite: (path: string) => void;
  openNoteEditorModal: () => Promise<void>;
}

/**
 * AtlasPage: The Unified Knowledge Atlas Workbench.
 * Integrates Note Stream (Column 2) and Native Obsidian Graph View (Column 3).
 * Fully decoupled from the main shell monolith.
 */
export class AtlasPage {
  private containerEl: HTMLElement | null = null;
  private filterQuery = "";
  private graphScope: "current-folder" | "current-file" = "current-folder";
  private currentFolderPath = "";
  private isStreamCollapsed = false;
  private graphToolsEl: HTMLElement | null = null;
  private streamToggleBtn: HTMLButtonElement | null = null;
  private nativeGraphView: any = null;
  private nativeGraphLeaf: any = null;
  private currentRenderId = 0;

  constructor(private context: AtlasPageContext) {}

  mount(parent: HTMLElement, folderPath: string): void {
    if (this.currentFolderPath !== folderPath) {
      this.isStreamCollapsed = false;
    }
    this.destroy();
    this.currentFolderPath = folderPath;
    this.containerEl = parent.createDiv({ cls: "aos-page aos-atlas-page" });
    if (this.isStreamCollapsed) {
      this.containerEl.addClass("is-stream-collapsed");
    }

    // Column 2: Note Stream
    const stream = this.containerEl.createDiv({ cls: "aos-atlas-stream" });
    this.renderNoteStream(stream, folderPath);

    // Column 3: Graph Viewport (Strictly Native Obsidian Graph)
    const graphCol = this.containerEl.createDiv({ cls: "aos-atlas-graph" });
    this.renderGraph(graphCol, folderPath);
  }

  disposeNativeGraphView(): void {
    const graphView = this.nativeGraphView;
    this.nativeGraphView = null;
    this.nativeGraphLeaf = null;
    if (!graphView) return;
    try {
      if (typeof graphView.unload === "function") graphView.unload();
    } catch (error) {
      console.warn("Unloading native graph view error", error);
    }
  }

  destroy(): void {
    this.disposeNativeGraphView();
    if (this.containerEl) {
      this.containerEl.empty();
      this.containerEl = null;
    }
    this.graphToolsEl = null;
    this.streamToggleBtn = null;
  }

  unmount(): void {
    this.destroy();
  }

  refresh(folderPath?: string): void {
    if (this.containerEl && this.containerEl.parentElement) {
      const parent = this.containerEl.parentElement;
      this.mount(parent, folderPath ?? this.currentFolderPath);
    }
  }

  onResize(): void {
    if (this.nativeGraphView && typeof this.nativeGraphView.onResize === "function") {
      this.nativeGraphView.onResize();
    }
  }

  public toggleStream(collapse?: boolean): void {
    this.isStreamCollapsed = collapse !== undefined ? collapse : !this.isStreamCollapsed;
    if (this.containerEl) {
      this.containerEl.classList.toggle("is-stream-collapsed", this.isStreamCollapsed);
    }
    if (this.graphToolsEl && this.currentFolderPath) {
      this.updateStreamToggleBtn(this.graphToolsEl, this.currentFolderPath);
    }
    setTimeout(() => {
      this.onResize();
      window.dispatchEvent(new Event("resize"));
    }, 240);
  }

  private updateStreamToggleBtn(toolsEl: HTMLElement, folderPath: string): void {
    if (this.streamToggleBtn) {
      this.streamToggleBtn.remove();
      this.streamToggleBtn = null;
    }
    const noteCount = this.context.plugin.indexService.listFiles(folderPath).length;
    if (this.isStreamCollapsed) {
      this.streamToggleBtn = AosUI.button(toolsEl, {
        label: `${noteCount} 篇笔记 (展开)`,
        icon: "panel-left-open",
        variant: "primary",
        title: "展开笔记列表",
        onClick: () => this.toggleStream(false),
      });
    } else {
      this.streamToggleBtn = AosUI.button(toolsEl, {
        label: "◨ 收起列表",
        icon: "panel-left-close",
        variant: "secondary",
        title: "收起笔记列表以宽屏查看图谱",
        onClick: () => this.toggleStream(true),
      });
    }
    toolsEl.prepend(this.streamToggleBtn);
  }


  private renderNoteStream(parent: HTMLElement, folderPath: string): void {
    const state = this.context.plugin.store.getSnapshot();

    // 1. Breadcrumbs using AosUI with Collapse Drawer Action
    const { countBadgeEl } = AosUI.breadcrumbs(parent, {
      folderPath,
      countText: "… 篇",
      onSelectFolder: targetPath => this.context.selectFolder(targetPath),
      onCollapse: () => this.toggleStream(true),
      collapseTitle: "收起笔记列表以宽屏查看图谱",
    });

    // 2. Search & Filter bar using AosUI
    AosUI.searchBar(parent, {
      placeholder: "搜索过滤当前笔记…",
      value: this.filterQuery,
      actionIcon: "file-plus-2",
      actionTitle: "在此目录新建笔记",
      onInput: val => {
        this.filterQuery = val;
        renderList(val);
      },
      onActionClick: () => void this.context.openNoteEditorModal(),
    });

    // 3. Note List Container
    const listContainer = parent.createDiv({ cls: "aos-atlas-note-list" });

    const renderList = (filter = "") => {
      listContainer.empty();
      let allNotes = this.context.plugin.indexService.listFiles(folderPath);
      if (filter.trim()) {
        const needle = filter.trim().toLowerCase();
        allNotes = allNotes.filter((n: any) =>
          n.title.toLowerCase().includes(needle) ||
          n.path.toLowerCase().includes(needle) ||
          n.tags.some((t: string) => t.toLowerCase().includes(needle))
        );
      }

      countBadgeEl.textContent = `${allNotes.length} 篇`;

      if (allNotes.length === 0) {
        AosUI.empty(listContainer, "当前目录暂无笔记");
        return;
      }

      for (const node of allNotes) {
        const isSelected = (this.context.shell.getSelectedNodePath() === node.path) || (state.selectedFilePath === node.path);
        
        AosUI.noteCard(listContainer, {
          title: node.title,
          kind: node.kind,
          date: this.formatDate(node.mtime),
          relations: node.relationCount,
          tags: node.tags,
          isSelected,
          onClick: () => {
            this.context.selectNode(node);
            const nativeGv = this.nativeGraphView;
            if (nativeGv && this.graphScope === "current-file") {
              const tFile = this.context.app.vault.getAbstractFileByPath(node.path);
              if (tFile instanceof TFile) {
                CompatAdapter.safeSetGraphFile(nativeGv, tFile);
              }
            }
            listContainer.querySelectorAll(".aos-atlas-note-card").forEach(el => el.classList.remove("is-selected"));
          },
          onDblClick: () => void this.context.openNode(node),
          onMiddleClick: () => void this.context.openNode(node, { newTab: true }),
          onContextMenu: event => {
            event.preventDefault();
            event.stopPropagation();
            const menu = new Menu();
            menu.addItem(item => {
              item.setTitle("在编辑器中打开")
                .setIcon("file-edit")
                .onClick(() => void this.context.openNode(node));
            });
            menu.addItem(item => {
              const isFav = this.context.plugin.store.getSnapshot().favoritePaths.includes(node.path);
              item.setTitle(isFav ? "★ 取消收藏" : "☆ 收藏笔记")
                .setIcon("star")
                .onClick(() => this.context.toggleFavorite(node.path));
            });
            menu.showAtPosition({ x: event.clientX, y: event.clientY });
          },
        });
      }
    };

    renderList(this.filterQuery);
  }

  private renderGraph(parent: HTMLElement, folderPath: string): void {
    parent.empty();
    const state = this.context.plugin.store.getSnapshot();
    const folderName = folderPath.split("/").filter(Boolean).pop() || this.context.getWorkspace()?.name || "全库";

    // Scoped graph data using VaultIndexService
    const rawData = this.context.plugin.indexService.getGraphData(
      state.selectedFilePath,
      "current-folder",
      this.context.getWorkspace(),
      folderPath,
      64,
    );

    const allNotesCount = this.context.plugin.indexService.listFiles(folderPath).length;

    // 1. Toolbar using AosUI
    const { toolsEl } = AosUI.toolbar(parent, {
      title: `局部关系图谱 · ${folderName}`,
      icon: "git-fork",
      stats: `${rawData.nodes.length} 节点 · ${rawData.edges.length} 关联`,
    });
    this.graphToolsEl = toolsEl;

    // 2. Stream Drawer Toggle Button
    this.updateStreamToggleBtn(toolsEl, folderPath);

    // 3. Floating left-edge expand trigger when collapsed
    const floatingExpand = parent.createEl("button", {
      cls: "aos-atlas-stream-expand-strip",
      attr: { "aria-label": `展开笔记列表 (${allNotesCount} 篇)`, title: "展开笔记列表" },
    });
    const stripIcon = floatingExpand.createSpan({ cls: "aos-atlas-strip-icon" });
    setIcon(stripIcon, "panel-left-open");
    floatingExpand.createSpan({ text: `展开笔记 (${allNotesCount})` });
    floatingExpand.addEventListener("click", () => this.toggleStream(false));

    // 4. In Native mode: Scope toggle (Current Folder vs Focused File)
    if (state.selectedFilePath) {
      const isFileScope = this.graphScope === "current-file";
      AosUI.button(toolsEl, {
        label: isFileScope ? "目录图谱" : "焦点单篇",
        icon: isFileScope ? "folder" : "focus",
        isActive: isFileScope,
        title: isFileScope ? "切换为显示整目录关系图谱" : "切换为以当前选中文档为焦点的单篇局部图谱",
        onClick: () => {
          this.graphScope = isFileScope ? "current-folder" : "current-file";
          this.renderGraph(parent, folderPath);
        },
      });
    }


    // 6. Native Obsidian Graph Canvas Host
    const canvasHost = parent.createDiv({ cls: "aos-atlas-canvas-host" });
    const seedPath = (state.selectedFilePath && rawData.nodes.some((n: any) => n.path === state.selectedFilePath))
      ? state.selectedFilePath
      : (rawData.nodes[0]?.path || "");

    void this.mountNativeGraph(canvasHost, seedPath, rawData, this.graphScope, []);
  }

  private formatDate(timestamp: number): string {
    const d = new Date(timestamp);
    const now = new Date();
    const isThisYear = d.getFullYear() === now.getFullYear();
    const month = d.getMonth() + 1;
    const date = d.getDate();
    return isThisYear ? `${month}/${date}` : `${d.getFullYear()}/${month}/${date}`;
  }

  private async mountNativeGraph(
    canvas: HTMLDivElement,
    seedPath: string,
    data: any,
    scope: GraphScope,
    selectedTags: readonly string[],
  ): Promise<void> {
    this.currentRenderId += 1;
    const renderId = this.currentRenderId;
    let ownedGraphView: any = null;
    const disposeOwnedView = (): void => {
      if (!ownedGraphView) return;
      try {
        if (typeof ownedGraphView.unload === "function") ownedGraphView.unload();
      } catch (error) {
        console.warn("Failed to unload stale native graph view", error);
      }
      if (this.nativeGraphView === ownedGraphView) {
        this.nativeGraphView = null;
        this.nativeGraphLeaf = null;
      }
      ownedGraphView = null;
    };
    const abortIfStale = (): boolean => {
      if (this.currentRenderId !== renderId) {
        disposeOwnedView();
        return true;
      }
      return false;
    };

    try {
      const viewType = scope === "current-file" ? "localgraph" : "graph";
      const viewCreator = (this.context.app as any).viewRegistry.getViewCreatorByType(viewType);
      if (!viewCreator) throw new Error(`No view creator for ${viewType}`);

      const nextGraphLeaf = {
        app: this.context.app,
        workspace: this.context.app.workspace,
        containerEl: canvas,
        view: null as any,
        getDisplayText: () => viewType === "localgraph" ? "Local Graph" : "Graph",
        getViewState: () => ({ type: viewType, state: {} }),
        setViewState: () => Promise.resolve(),
        getIcon: () => "graph",
        history: {
          backHistory: [],
          forwardHistory: [],
          back: () => {},
          forward: () => {},
          go: () => {},
          pushState: () => {},
          replaceState: () => {},
        },
        tabHeaderEl: document.createElement("div"),
        tabHeaderInnerIconEl: document.createElement("div"),
        tabHeaderTitleEl: document.createElement("div"),
        tabHeaderCloseEl: document.createElement("div"),
        parent: this.context.app.workspace.rootSplit,
        on: () => ({}),
        off: () => {},
        trigger: () => {},
        onResize: () => {
          if (ownedGraphView && typeof ownedGraphView.onResize === "function") {
            ownedGraphView.onResize();
          }
        },
        updateHeader: () => {},
      } as any;

      let currentOptions: any = {};
      const folderPath = this.currentFolderPath;
      let searchQuery = "";

      const applyEmbeddedGraphSearch = (gv: any): void => {
        if (viewType !== "graph") return;
        CompatAdapter.safeApplyGraphSearch(gv, searchQuery, scope === "current-tag");
      };

      if (scope === "current-folder" && folderPath) {
        searchQuery = `path:"${normalizePath(folderPath)}"`;
      } else if (scope === "current-workspace") {
        const ws = this.context.getWorkspace();
        if (ws && ws.rootPaths && ws.rootPaths.length > 0) {
          searchQuery = ws.rootPaths.map((p: string) => `path:"${normalizePath(p)}"`).join(" OR ");
        }
      } else if (scope === "current-tag") {
        if (selectedTags.length > 0) {
          searchQuery = selectedTags.map(t => {
            const name = t.startsWith("#") ? t : `#${t}`;
            return `tag:${name}`;
          }).join(" OR ");
        }
      }

      if (viewType === "graph") {
        delete currentOptions["localJumps"];
        delete currentOptions["localBacklinks"];
        delete currentOptions["localForelinks"];
      }

      let tFile = this.context.app.vault.getAbstractFileByPath(seedPath);
      if (viewType === "localgraph" && !(tFile instanceof TFile)) {
        throw new Error(`Graph seed is not a file: ${seedPath}`);
      }

      if (this.nativeGraphView) {
        const currentViewType = this.nativeGraphView.getViewType();
        if (currentViewType === viewType && this.nativeGraphLeaf) {
          if (this.nativeGraphLeaf.containerEl !== canvas) {
            canvas.empty();
            if (this.nativeGraphView.containerEl) {
              canvas.appendChild(this.nativeGraphView.containerEl);
            }
            this.nativeGraphLeaf.containerEl = canvas;
          }

          if (viewType === "localgraph" && tFile) {
            CompatAdapter.safeSetGraphFile(this.nativeGraphView, tFile);
            const localGraphState = {
              file: tFile ? tFile.path : seedPath,
              options: {
                "collapse-filter": true,
                "localJumps": 1,
                "localBacklinks": true,
                "localForelinks": true,
                ...currentOptions,
                "showTags": false,
                "search": searchQuery,
              },
            };
            await CompatAdapter.safeSetGraphState(this.nativeGraphView, localGraphState);
          } else {
            applyEmbeddedGraphSearch(this.nativeGraphView);
          }

          if (typeof this.nativeGraphView.onResize === "function") {
            this.nativeGraphView.onResize();
          }
          return;
        }

        const previousGraphView = this.nativeGraphView;
        const state = CompatAdapter.safeGetGraphState(previousGraphView);
        if (state && state.options) {
          currentOptions = state.options;
        }

        try {
          if (typeof previousGraphView.unload === "function") {
            previousGraphView.unload();
          }
        } catch (e) {
          console.warn("Failed to unload previous graph view", e);
        }
        if (this.nativeGraphView === previousGraphView) {
          this.nativeGraphView = null;
          this.nativeGraphLeaf = null;
        }
      }
      if (abortIfStale()) return;

      canvas.empty();
      const overlay = canvas.createDiv({ cls: "aos-graph-overlay" });
      overlay.createDiv({ cls: "aos-spinner" });

      const graphView = viewCreator(nextGraphLeaf);
      ownedGraphView = graphView;
      nextGraphLeaf.view = graphView;
      this.nativeGraphLeaf = nextGraphLeaf;
      this.nativeGraphView = graphView;

      graphView.load();
      if (typeof graphView.onOpen === "function") {
        await graphView.onOpen();
        if (abortIfStale()) {
          overlay.remove();
          return;
        }
      }

      if (viewType === "localgraph" && tFile) {
        CompatAdapter.safeSetGraphFile(graphView, tFile);
      }

      const graphState = viewType === "localgraph" ? {
        file: tFile ? tFile.path : seedPath,
        options: {
          "collapse-filter": true,
          "localJumps": 1,
          "localBacklinks": true,
          "localForelinks": true,
          ...currentOptions,
          "showTags": false,
          "search": searchQuery,
        },
      } : {
        "collapse-filter": true,
        ...currentOptions,
        "showTags": scope === "current-tag",
        "search": searchQuery,
        options: {
          "collapse-filter": true,
          ...currentOptions,
          "showTags": scope === "current-tag",
          "search": searchQuery,
        },
      };

      await CompatAdapter.safeSetGraphState(graphView, graphState);
      if (abortIfStale()) {
        overlay.remove();
        return;
      }

      await new Promise<void>(resolve => window.setTimeout(resolve, 160));
      if (abortIfStale()) {
        overlay.remove();
        return;
      }
      if (graphView && typeof graphView.onResize === "function") {
        graphView.onResize();
      }
      await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
      if (abortIfStale()) {
        overlay.remove();
        return;
      }
      const nativeCanvas = canvas.querySelector("canvas");
      const nativeBounds = nativeCanvas?.getBoundingClientRect();
      if (
        !nativeCanvas
        || !nativeBounds
        || nativeBounds.width < 2
        || nativeBounds.height < 2
        || nativeCanvas.width < 2
        || nativeCanvas.height < 2
      ) {
        throw new Error(`Native ${viewType} mounted without a renderable canvas`);
      }

      applyEmbeddedGraphSearch(graphView);

      overlay.style.opacity = "0";
      let removed = false;
      const cleanup = () => {
        if (removed) return;
        removed = true;
        overlay.remove();
      };
      overlay.addEventListener("transitionend", cleanup);
      window.setTimeout(cleanup, 300);

    } catch (err) {
      if (abortIfStale()) return;
      console.warn("Failed to load native localgraph", err);
      this.context.plugin.logBus?.append(
        "error",
        "graph.render",
        err instanceof Error ? err.message : String(err),
      );
      disposeOwnedView();
      canvas.empty();
      canvas.createDiv({ cls: "aos-empty-state", text: "未能加载原生图谱视图。" });
    }
  }
}
