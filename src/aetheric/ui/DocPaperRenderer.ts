import { App, Component, MarkdownRenderer, Notice, TFile, setIcon } from "obsidian";
import { enhanceEmbeddedIframes, isVaultHtmlTarget, resolveRenderedVaultImages } from "../DocMediaResolver";
import { attachMiddleClickOpen } from "./AosUI";
import { attachHorizontalDragScroll } from "./DragScrollHelper";

export interface DocPaperRenderOptions {
  title?: string;
  parentPath?: string;
  siblingFiles?: TFile[];
  renderHeaderExtra?: (docHeaderEl: HTMLElement) => void;
  onSelectSibling?: (file: TFile) => void;
  onMiddleClickSibling?: (file: TFile) => void;
  onOpenInternalPath?: (path: string, newTab: boolean) => void;
  hoverParent?: HTMLElement | null;
  preservedScrollTop?: number;
  onScroll?: (scrollTop: number) => void;
  onAfterRender?: (file: TFile) => void;
}

/**
 * Shared paper-style Markdown reader ("林下书卷"纸张渲染器).
 * Used by both NavigationPage and StudyPage ("讲义原档") so Callouts,
 * WebP frame embeds, Bilibili iframes, and wikilinks behave identically.
 */
export class DocPaperRenderer {
  private readerWrapEl: HTMLDivElement | null = null;
  private docComponent: Component | null = null;
  private renderToken = 0;

  constructor(private app: App) {}

  getScrollEl(): HTMLDivElement | null {
    return this.readerWrapEl;
  }

  getScrollTop(): number {
    return this.readerWrapEl?.scrollTop ?? 0;
  }

  cancelPending(): void {
    this.renderToken += 1;
  }

  destroy(): void {
    this.cancelPending();
    this.unloadComponent();
    this.readerWrapEl = null;
  }

  private unloadComponent(): void {
    if (this.docComponent) {
      this.docComponent.unload();
      this.docComponent = null;
    }
  }

  async renderFile(
    parent: HTMLElement,
    file: TFile | null,
    options: DocPaperRenderOptions = {},
  ): Promise<boolean> {
    const currentToken = ++this.renderToken;
    const readerWrap = parent.createDiv({ cls: "aos-doc-reader-scroll" });
    this.readerWrapEl = readerWrap;

    if (options.onScroll) {
      const handler = options.onScroll;
      readerWrap.addEventListener("scroll", () => {
        handler(readerWrap.scrollTop);
      });
    }

    const paper = readerWrap.createDiv({ cls: "aos-doc-paper" });
    const title = options.title || file?.basename || "未命名文档";
    const docHeader = paper.createDiv({ cls: "aos-doc-header" });
    docHeader.createEl("h1", { cls: "aos-doc-title", text: title });

    const metaBar = docHeader.createDiv({ cls: "aos-doc-meta-bar" });
    if (file instanceof TFile) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter || {};
      const parentPath = options.parentPath ?? file.parent?.path ?? "";

      if (parentPath) {
        const folderChip = metaBar.createSpan({ cls: "aos-doc-chip is-folder" });
        const fIcon = folderChip.createSpan({ cls: "chip-icon" });
        setIcon(fIcon, "folder");
        folderChip.createSpan({ text: parentPath.split("/").pop() || parentPath });
      }

      const rawTags = [
        ...(cache?.tags?.map((t: any) => t.tag) || []),
        ...(Array.isArray(fm.tags) ? fm.tags.map((t: any) => `#${t}`) : []),
      ];
      const uniqueTags = [...new Set(rawTags)];
      for (const tag of uniqueTags.slice(0, 5)) {
        const tagChip = metaBar.createSpan({ cls: "aos-doc-chip is-tag" });
        tagChip.setText(tag.startsWith("#") ? tag : `#${tag}`);
      }

      const timeChip = metaBar.createSpan({ cls: "aos-doc-chip is-time" });
      const tIcon = timeChip.createSpan({ cls: "chip-icon" });
      setIcon(tIcon, "clock");
      timeChip.createSpan({
        text: new Date(file.stat.mtime).toLocaleString("zh-CN", {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
      });

      const sizeChip = metaBar.createSpan({ cls: "aos-doc-chip is-size" });
      sizeChip.setText(`${(file.stat.size / 1024).toFixed(1)} KB`);
    }

    options.renderHeaderExtra?.(docHeader);

    const siblings = options.siblingFiles ?? [];
    if (file && siblings.length > 1) {
      const switcherRow = paper.createDiv({ cls: "aos-doc-folder-switcher" });
      switcherRow.createSpan({ cls: "switcher-label", text: "本卷册目录：" });
      const switcherList = switcherRow.createDiv({ cls: "switcher-list" });
      let activePill: HTMLElement | null = null;
      for (const sib of siblings.slice(0, 24)) {
        if (!sib.path.endsWith(".md")) continue;
        const isCurrent = sib.path === file.path;
        const pill = switcherList.createEl("button", {
          cls: `aos-doc-switch-pill ${isCurrent ? "is-active" : ""}`,
          text: sib.basename,
        });
        if (isCurrent) activePill = pill;
        if (!isCurrent && options.onSelectSibling) {
          pill.addEventListener("click", () => options.onSelectSibling?.(sib));
        }
        if (options.onMiddleClickSibling) {
          attachMiddleClickOpen(pill, () => options.onMiddleClickSibling?.(sib));
        }
      }
      attachHorizontalDragScroll(switcherList);
      if (activePill) {
        window.requestAnimationFrame(() => activePill?.scrollIntoView({ inline: "center", block: "nearest" }));
      }
    }

    const bodyEl = paper.createDiv({ cls: "aos-doc-body markdown-rendered markdown-preview-view" });
    if (!(file instanceof TFile) || file.extension !== "md") {
      bodyEl.createDiv({ cls: "aos-empty-hint", text: "当前节点非 Markdown 文件，无法渲染正文。" });
      return false;
    }

    try {
      const markdown = await this.app.vault.cachedRead(file);
      if (currentToken !== this.renderToken || !bodyEl.isConnected) return false;

      this.unloadComponent();
      const docComponent = new Component();
      docComponent.load();
      this.docComponent = docComponent;

      await MarkdownRenderer.render(this.app, markdown, bodyEl, file.path, docComponent);
      if (currentToken !== this.renderToken || !bodyEl.isConnected) return false;

      docComponent.registerDomEvent(bodyEl, "mouseover", (event: any) => {
        const target = event.target as HTMLElement;
        if (target.tagName === "A" && target.classList.contains("internal-link")) {
          if (target.classList.contains("aos-html-demo-pill")) return;
          const linktext = target.getAttribute("data-href") || target.getAttribute("href");
          if (linktext && !isVaultHtmlTarget(linktext)) {
            this.app.workspace.trigger("hover-link", {
              event,
              source: "aetheric-os",
              hoverParent: options.hoverParent ?? readerWrap,
              targetEl: target,
              linktext,
              sourcePath: file.path,
            });
          }
        }
      });

      const resolveTargetPath = (target: Element | null): string | null => {
        if (!target) return null;
        const linktext = target.getAttribute("data-href") || target.getAttribute("href");
        if (!linktext) return null;
        const destFile = this.app.metadataCache.getFirstLinkpathDest(linktext, file.path);
        if (destFile instanceof TFile) return destFile.path;
        new Notice(`链接目标暂未创建：${linktext}`);
        return null;
      };

      docComponent.registerDomEvent(bodyEl, "click", (event: any) => {
        const target = (event.target as HTMLElement).closest("a.internal-link");
        if (!target) return;
        const linktext = target.getAttribute("data-href") || target.getAttribute("href") || "";
        if (target.classList.contains("aos-html-demo-pill") || isVaultHtmlTarget(linktext)) return;
        event.preventDefault();
        const destPath = resolveTargetPath(target);
        if (destPath) options.onOpenInternalPath?.(destPath, false);
      });

      docComponent.registerDomEvent(bodyEl, "mousedown", (event: MouseEvent) => {
        if (event.button !== 1) return;
        const target = (event.target as HTMLElement | null)?.closest("a.internal-link");
        if (!target) return;
        const linktext = target.getAttribute("data-href") || target.getAttribute("href") || "";
        if (target.classList.contains("aos-html-demo-pill") || isVaultHtmlTarget(linktext)) return;
        event.preventDefault();
      });

      docComponent.registerDomEvent(bodyEl, "auxclick", (event: MouseEvent) => {
        if (event.button !== 1) return;
        const target = (event.target as HTMLElement | null)?.closest("a.internal-link");
        if (!target) return;
        const linktext = target.getAttribute("data-href") || target.getAttribute("href") || "";
        if (target.classList.contains("aos-html-demo-pill") || isVaultHtmlTarget(linktext)) return;
        event.preventDefault();
        event.stopPropagation();
        const destPath = resolveTargetPath(target);
        if (destPath) options.onOpenInternalPath?.(destPath, true);
      });

      resolveRenderedVaultImages(this.app, bodyEl, file.path);
      enhanceEmbeddedIframes(bodyEl);

      if (options.preservedScrollTop && options.preservedScrollTop > 0) {
        const targetTop = options.preservedScrollTop;
        window.requestAnimationFrame(() => {
          if (readerWrap.isConnected) {
            readerWrap.scrollTop = targetTop;
          }
        });
      }

      options.onAfterRender?.(file);
      return true;
    } catch (err) {
      if (currentToken !== this.renderToken) return false;
      bodyEl.createDiv({
        cls: "aos-doc-error",
        text: `正文渲染失败：${err instanceof Error ? err.message : String(err)}`,
      });
      return false;
    }
  }
}
