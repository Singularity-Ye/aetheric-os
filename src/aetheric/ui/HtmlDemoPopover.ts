import { App, MarkdownView, Notice, Plugin, setIcon } from "obsidian";
import {
  attachInteractiveHtmlPopovers,
  findHtmlLinkAtLineOffset,
  isVaultHtmlTarget,
  normalizeRawVaultTarget,
  resolveVaultHtmlFile,
  type HtmlDemoPopoverController,
} from "../DocMediaResolver";

/**
 * HtmlDemoPopover provides a lazy-loaded, sandboxed floating viewer for local Vault
 * `.html` interactive diagrams (e.g., TCP state machines, CPU pipelines, OS Banker).
 *
 * Security & performance guarantees:
 * - Zero background DOM/memory overhead until hovered or clicked;
 * - Uses `<iframe sandbox="allow-scripts" srcdoc="...">` WITHOUT `allow-same-origin`,
 *   isolating Obsidian / Node / Vault access inside an opaque origin.
 */
export class HtmlDemoPopover implements HtmlDemoPopoverController {
  private rootEl: HTMLDivElement | null = null;
  private titleEl: HTMLDivElement | null = null;
  private pinBtn: HTMLButtonElement | null = null;
  private expandBtn: HTMLButtonElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private statusEl: HTMLDivElement | null = null;
  private iframeEl: HTMLIFrameElement | null = null;

  private hoverOpenTimer: number | null = null;
  private hoverCloseTimer: number | null = null;
  private isPinned = false;
  private isExpanded = false;
  private hasCustomBounds = false;
  private activeAnchor: HTMLElement | null = null;
  private activeRequestSeq = 0;
  private currentTarget: { rawTarget: string; sourcePath: string; titleHint?: string } | null = null;

  constructor(private app: App) {}

  registerGlobalHooks(plugin: Plugin): void {
    // 1. Reading View & Workbench MarkdownRenderer.render outputs
    plugin.registerMarkdownPostProcessor((el, ctx) => {
      attachInteractiveHtmlPopovers(this.app, el, ctx.sourcePath ?? "", this);
    });

    // 2. Native Live Preview (CM6) delegated hover & click handling
    plugin.registerDomEvent(
      document,
      "mouseover",
      (event: MouseEvent) => {
        const hit = this.resolveLivePreviewTarget(event);
        if (!hit) return;
        event.stopPropagation();
        this.scheduleHoverOpen(hit.anchor, hit.target, hit.sourcePath, hit.label);
      },
      true,
    );

    plugin.registerDomEvent(document, "mouseout", (event: MouseEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!target) return;
      if (target.closest(".markdown-source-view.mod-cm6 .cm-link, .markdown-source-view.mod-cm6 .cm-hmd-internal-link, .markdown-source-view.mod-cm6 a")) {
        this.scheduleHoverClose();
      }
    });

    plugin.registerDomEvent(
      document,
      "click",
      (event: MouseEvent) => {
        if (event.altKey) return; // Alt+Click preserves native cursor editing inside Markdown link
        const hit = this.resolveLivePreviewTarget(event);
        if (!hit) return;
        event.preventDefault();
        event.stopPropagation();
        void this.openPinned(hit.anchor, hit.target, hit.sourcePath, hit.label);
      },
      true,
    );

    // 3. Global dismiss handlers (outside pointerdown + Escape)
    plugin.registerDomEvent(document, "pointerdown", (event: PointerEvent) => {
      if (!this.rootEl || !this.rootEl.isConnected || this.isPinned) return;
      const target = event.target instanceof Node ? event.target : null;
      if (target && (this.rootEl.contains(target) || this.activeAnchor?.contains(target))) return;
      this.close();
    });

    plugin.registerDomEvent(document, "keydown", (event: KeyboardEvent) => {
      if (event.key === "Escape" && this.rootEl?.isConnected) {
        event.preventDefault();
        this.close();
      }
    });
  }

  scheduleHoverOpen(anchor: HTMLElement, rawTarget: string, sourcePath: string, titleHint?: string): void {
    this.clearTimers();
    if (this.isPinned && this.rootEl?.isConnected) return;
    if (
      this.rootEl?.isConnected
      && this.currentTarget?.rawTarget === rawTarget
      && this.currentTarget?.sourcePath === sourcePath
    ) {
      return;
    }
    this.hoverOpenTimer = window.setTimeout(() => {
      this.hoverOpenTimer = null;
      void this.open(anchor, rawTarget, sourcePath, { pinned: false, titleHint });
    }, 180);
  }

  scheduleHoverClose(): void {
    if (this.hoverOpenTimer !== null) {
      window.clearTimeout(this.hoverOpenTimer);
      this.hoverOpenTimer = null;
    }
    if (this.isPinned) return;
    if (this.hoverCloseTimer !== null) window.clearTimeout(this.hoverCloseTimer);
    this.hoverCloseTimer = window.setTimeout(() => {
      this.hoverCloseTimer = null;
      if (!this.isPinned) this.close();
    }, 320);
  }

  async openPinned(anchor: HTMLElement, rawTarget: string, sourcePath: string, titleHint?: string): Promise<void> {
    this.clearTimers();
    await this.open(anchor, rawTarget, sourcePath, { pinned: true, titleHint });
  }

  close(): void {
    this.clearTimers();
    this.activeRequestSeq += 1;
    this.isPinned = false;
    this.hasCustomBounds = false;
    this.activeAnchor = null;
    this.currentTarget = null;
    this.disposeIframe();
    if (this.rootEl) {
      this.rootEl.remove();
      this.rootEl = null;
    }
    this.titleEl = null;
    this.pinBtn = null;
    this.expandBtn = null;
    this.bodyEl = null;
    this.statusEl = null;
  }

  destroy(): void {
    this.close();
  }

  private clearTimers(): void {
    if (this.hoverOpenTimer !== null) {
      window.clearTimeout(this.hoverOpenTimer);
      this.hoverOpenTimer = null;
    }
    if (this.hoverCloseTimer !== null) {
      window.clearTimeout(this.hoverCloseTimer);
      this.hoverCloseTimer = null;
    }
  }

  private async open(
    anchor: HTMLElement | null,
    rawTarget: string,
    sourcePath: string,
    options: { pinned: boolean; titleHint?: string; preserveBounds?: boolean },
  ): Promise<void> {
    const seq = ++this.activeRequestSeq;
    const resolved = await resolveVaultHtmlFile(this.app, rawTarget, sourcePath);
    if (seq !== this.activeRequestSeq) return;
    if (!resolved) {
      if (options.pinned) {
        new Notice(`未找到交互 HTML 文件：${normalizeRawVaultTarget(rawTarget)}`);
      }
      return;
    }

    this.ensureDom();
    if (!this.rootEl || !this.titleEl || !this.statusEl || !this.bodyEl) return;

    if (anchor) {
      this.activeAnchor = anchor;
    }
    this.currentTarget = { rawTarget, sourcePath, titleHint: options.titleHint };
    this.setPinned(options.pinned);

    const displayLabel = options.titleHint?.replace(/^▶\s*/, "").trim() || resolved.title;
    this.titleEl.textContent = `${displayLabel} · ${resolved.path.split("/").pop() || ""}`;
    this.statusEl.textContent = "正在沙箱中装载交互示意图…";
    this.statusEl.style.display = "block";
    // Recreating the sandbox iframe guarantees Chromium/Electron re-runs inline scripts and paints on reload.
    this.disposeIframe();

    if (!options.preserveBounds && !this.hasCustomBounds) {
      this.positionNearAnchor(anchor ?? this.activeAnchor);
    } else {
      this.clampBoundsToViewport();
    }

    try {
      const html = await resolved.read();
      if (seq !== this.activeRequestSeq || !this.bodyEl || !this.statusEl) return;
      this.mountSandboxedHtml(html);
      this.statusEl.style.display = "none";
    } catch (error) {
      if (seq !== this.activeRequestSeq || !this.statusEl) return;
      this.statusEl.textContent = `加载 HTML 失败：${error instanceof Error ? error.message : String(error)}`;
      this.statusEl.style.display = "block";
    }
  }

  private disposeIframe(): void {
    if (!this.iframeEl) return;
    this.iframeEl.removeAttribute("srcdoc");
    this.iframeEl.remove();
    this.iframeEl = null;
  }

  private mountSandboxedHtml(html: string): void {
    if (!this.bodyEl) return;
    this.disposeIframe();
    const iframe = this.bodyEl.createEl("iframe", {
      cls: "aos-html-demo-frame",
      attr: {
        sandbox: "allow-scripts",
        title: "交互示意图沙箱画布",
      },
    });
    iframe.srcdoc = html;
    this.iframeEl = iframe;
  }

  private ensureDom(): void {
    if (this.rootEl?.isConnected) return;

    const root = document.createElement("div");
    root.className = `aos-html-demo-popover ${this.isExpanded ? "is-expanded" : ""}`.trim();
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "交互 HTML 示意图浮窗");
    root.addEventListener("mouseenter", () => {
      if (this.hoverCloseTimer !== null) {
        window.clearTimeout(this.hoverCloseTimer);
        this.hoverCloseTimer = null;
      }
    });
    root.addEventListener("mouseleave", () => {
      this.scheduleHoverClose();
    });

    const header = root.createDiv({ cls: "aos-html-demo-header" });
    const titleGroup = header.createDiv({ cls: "aos-html-demo-title-group" });
    const badge = titleGroup.createSpan({ cls: "aos-html-demo-badge", text: "HTML 交互" });
    badge.setAttribute("title", "sandbox=allow-scripts 隔离沙箱");
    const title = titleGroup.createDiv({ cls: "aos-html-demo-title", text: "交互示意图" });
    this.titleEl = title;

    const actions = header.createDiv({ cls: "aos-html-demo-actions" });

    const reloadBtn = actions.createEl("button", {
      cls: "aos-html-demo-btn",
      attr: { type: "button", title: "重置并重新加载状态机", "aria-label": "重置交互状态" },
    });
    setIcon(reloadBtn, "rotate-cw");
    reloadBtn.addEventListener("click", () => {
      if (this.currentTarget) {
        void this.open(this.activeAnchor, this.currentTarget.rawTarget, this.currentTarget.sourcePath, {
          pinned: this.isPinned,
          titleHint: this.currentTarget.titleHint,
          preserveBounds: true,
        });
      }
    });

    const pinBtn = actions.createEl("button", {
      cls: "aos-html-demo-btn",
      attr: { type: "button", title: "图钉固定：切页或滑出鼠标时不自动关闭", "aria-label": "固定浮窗" },
    });
    setIcon(pinBtn, "pin");
    pinBtn.addEventListener("click", () => this.setPinned(!this.isPinned));
    this.pinBtn = pinBtn;

    const expandBtn = actions.createEl("button", {
      cls: "aos-html-demo-btn",
      attr: { type: "button", title: "切换大视野画布", "aria-label": "放大或还原浮窗" },
    });
    setIcon(expandBtn, this.isExpanded ? "minimize-2" : "maximize-2");
    expandBtn.addEventListener("click", () => this.toggleExpanded());
    this.expandBtn = expandBtn;

    const closeBtn = actions.createEl("button", {
      cls: "aos-html-demo-btn is-close",
      attr: { type: "button", title: "关闭 (Esc)", "aria-label": "关闭交互浮窗" },
    });
    setIcon(closeBtn, "x");
    closeBtn.addEventListener("click", () => this.close());

    this.attachHeaderDrag(header, root);

    const body = root.createDiv({ cls: "aos-html-demo-body" });
    this.bodyEl = body;
    const status = body.createDiv({ cls: "aos-html-demo-status" });
    this.statusEl = status;

    const resizer = root.createDiv({
      cls: "aos-html-demo-resizer",
      attr: { title: "拖拽调整浮窗大小", "aria-label": "拖拽调整浮窗大小" },
    });
    this.attachResizeHandle(resizer, root);

    document.body.appendChild(root);
    this.rootEl = root;
  }

  private setPinned(pinned: boolean): void {
    this.isPinned = pinned;
    this.pinBtn?.classList.toggle("is-active", pinned);
    this.rootEl?.classList.toggle("is-pinned", pinned);
  }

  private toggleExpanded(): void {
    this.isExpanded = !this.isExpanded;
    this.hasCustomBounds = false;
    this.rootEl?.classList.toggle("is-expanded", this.isExpanded);
    if (this.expandBtn) {
      this.expandBtn.empty();
      setIcon(this.expandBtn, this.isExpanded ? "minimize-2" : "maximize-2");
    }
    this.positionNearAnchor(this.activeAnchor);
  }

  private positionNearAnchor(anchor: HTMLElement | null): void {
    if (!this.rootEl) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = this.isExpanded ? Math.min(1120, Math.round(vw * 0.94)) : Math.min(780, Math.round(vw * 0.84));
    const height = this.isExpanded ? Math.min(760, Math.round(vh * 0.86)) : Math.min(540, Math.round(vh * 0.74));
    this.rootEl.style.width = `${width}px`;
    this.rootEl.style.height = `${height}px`;

    if (anchor && anchor.isConnected) {
      const rect = anchor.getBoundingClientRect();
      let top = rect.bottom + 10;
      if (top + height > vh - 14) {
        const aboveTop = rect.top - height - 10;
        top = aboveTop >= 14 ? aboveTop : Math.max(14, vh - height - 14);
      }
      const left = Math.min(Math.max(14, rect.left), Math.max(14, vw - width - 14));
      this.rootEl.style.left = `${left}px`;
      this.rootEl.style.top = `${top}px`;
      return;
    }

    const left = Math.max(14, Math.round((vw - width) / 2));
    const top = Math.max(14, Math.round((vh - height) / 2));
    this.rootEl.style.left = `${left}px`;
    this.rootEl.style.top = `${top}px`;
  }

  private clampBoundsToViewport(): void {
    if (!this.rootEl) return;
    const rect = this.rootEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(Math.max(380, rect.width || 780), vw - 24);
    const height = Math.min(Math.max(260, rect.height || 540), vh - 24);
    const left = Math.min(Math.max(12, rect.left), Math.max(12, vw - width - 12));
    const top = Math.min(Math.max(12, rect.top), Math.max(12, vh - height - 12));
    this.rootEl.style.width = `${Math.round(width)}px`;
    this.rootEl.style.height = `${Math.round(height)}px`;
    this.rootEl.style.left = `${Math.round(left)}px`;
    this.rootEl.style.top = `${Math.round(top)}px`;
  }

  private attachHeaderDrag(header: HTMLElement, root: HTMLElement): void {
    header.addEventListener("pointerdown", (event: PointerEvent) => {
      if (event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest("button")) return;
      event.preventDefault();
      this.setPinned(true);
      this.hasCustomBounds = true;
      root.classList.add("is-interacting");
      const startX = event.clientX;
      const startY = event.clientY;
      const rect = root.getBoundingClientRect();
      const onMove = (moveEvt: PointerEvent): void => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const nextLeft = Math.min(Math.max(8, rect.left + (moveEvt.clientX - startX)), vw - 120);
        const nextTop = Math.min(Math.max(8, rect.top + (moveEvt.clientY - startY)), vh - 60);
        root.style.left = `${nextLeft}px`;
        root.style.top = `${nextTop}px`;
      };
      const onUp = (): void => {
        root.classList.remove("is-interacting");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }

  private attachResizeHandle(resizer: HTMLElement, root: HTMLElement): void {
    resizer.addEventListener("pointerdown", (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      this.setPinned(true);
      this.hasCustomBounds = true;
      root.classList.add("is-interacting");
      const startX = event.clientX;
      const startY = event.clientY;
      const rect = root.getBoundingClientRect();
      const onMove = (moveEvt: PointerEvent): void => {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const maxW = Math.max(380, vw - rect.left - 12);
        const maxH = Math.max(260, vh - rect.top - 12);
        const nextW = Math.min(Math.max(380, rect.width + (moveEvt.clientX - startX)), maxW);
        const nextH = Math.min(Math.max(260, rect.height + (moveEvt.clientY - startY)), maxH);
        root.style.width = `${Math.round(nextW)}px`;
        root.style.height = `${Math.round(nextH)}px`;
      };
      const onUp = (): void => {
        root.classList.remove("is-interacting");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });
  }

  private resolveLivePreviewTarget(
    event: MouseEvent,
  ): { anchor: HTMLElement; target: string; sourcePath: string; label?: string } | null {
    const rawTargetEl = event.target instanceof HTMLElement ? event.target : null;
    if (!rawTargetEl) return null;
    const cmSource = rawTargetEl.closest<HTMLElement>(".markdown-source-view.mod-cm6");
    if (!cmSource) return null;

    const anchor = rawTargetEl.closest<HTMLElement>("a, .cm-link, .cm-hmd-internal-link, .cm-url");
    if (!anchor) return null;

    const mdView = this.findMarkdownViewForElement(cmSource);
    const sourcePath = mdView?.file?.path ?? "";
    if (!sourcePath) return null;

    const domTarget = (anchor.getAttribute("data-href") || anchor.getAttribute("href") || "").trim();
    if (isVaultHtmlTarget(domTarget)) {
      return {
        anchor,
        target: domTarget,
        sourcePath,
        label: (anchor.textContent || "").trim() || normalizeRawVaultTarget(domTarget),
      };
    }

    const cmEditor: any = (mdView?.editor as any)?.cm;
    if (!cmEditor || typeof cmEditor.posAtCoords !== "function") return null;
    const offset = cmEditor.posAtCoords({ x: event.clientX, y: event.clientY });
    if (typeof offset !== "number" || offset < 0) return null;

    const docObj = cmEditor.state?.doc;
    if (!docObj || typeof docObj.lineAt !== "function") return null;
    const lineInfo = docObj.lineAt(offset);
    const ch = offset - lineInfo.from;
    const found = findHtmlLinkAtLineOffset(String(lineInfo.text || ""), ch);
    if (!found) return null;

    return {
      anchor,
      target: found.target,
      sourcePath,
      label: found.label,
    };
  }

  private findMarkdownViewForElement(el: HTMLElement): MarkdownView | null {
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.containerEl.contains(el)) {
        return view;
      }
    }
    return null;
  }
}
