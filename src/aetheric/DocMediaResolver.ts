import { App, TFile, normalizePath } from "obsidian";

const EXTERNAL_OR_RESOLVED_SCHEME = /^(?:https?|app|data|blob|capacitor):/i;
const OBSIDIAN_APP_URL_PREFIX = /^app:\/\/obsidian\.md\//i;
const IMAGE_EXTENSION_PATTERN = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif)$/i;
const HTML_EXTENSION_PATTERN = /\.html?$/i;

export interface ResolvedVaultHtmlFile {
  path: string;
  title: string;
  read: () => Promise<string>;
}

export interface HtmlDemoPopoverController {
  scheduleHoverOpen: (anchor: HTMLElement, rawTarget: string, sourcePath: string, titleHint?: string) => void;
  scheduleHoverClose: () => void;
  openPinned: (anchor: HTMLElement, rawTarget: string, sourcePath: string, titleHint?: string) => Promise<void>;
}

/** Safely decode URI segments without throwing on malformed percent escapes. */
function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Normalize a raw anchor attribute (`href` or `data-href`) into a clean Vault target candidate. */
export function normalizeRawVaultTarget(rawTarget: string): string {
  let stripped = rawTarget.trim().replace(OBSIDIAN_APP_URL_PREFIX, "");
  if (stripped.startsWith("![[") && stripped.endsWith("]]")) {
    stripped = stripped.slice(3, -2);
  } else if (stripped.startsWith("[[") && stripped.endsWith("]]")) {
    stripped = stripped.slice(2, -2);
  }
  return safeDecodeUri(stripped)
    .split("|")[0]
    .split("#")[0]
    .split("?")[0]
    .trim();
}

/** Return true if the link points to a local Vault `.html` / `.htm` asset rather than a remote URL. */
export function isVaultHtmlTarget(rawTarget: string): boolean {
  const cleaned = normalizeRawVaultTarget(rawTarget);
  if (!cleaned || EXTERNAL_OR_RESOLVED_SCHEME.test(cleaned)) return false;
  return HTML_EXTENSION_PATTERN.test(cleaned);
}

/**
 * Find a Markdown link `[label](target.html)` or wikilink `[[target.html|label]]`
 * at character index `ch` inside a Live Preview source line.
 */
export function findHtmlLinkAtLineOffset(lineText: string, ch: number): { target: string; label: string } | null {
  if (!lineText || ch < 0) return null;

  const mdPattern = /!?\[([^\]]*)\]\(([^)\n]+)\)/g;
  for (const match of lineText.matchAll(mdPattern)) {
    const start = match.index ?? -1;
    if (start < 0) continue;
    const end = start + match[0].length;
    if (ch >= start && ch <= end) {
      const target = (match[2] || "").trim().replace(/^<|>$/g, "");
      if (isVaultHtmlTarget(target)) {
        return { target, label: (match[1] || "").trim() || target };
      }
    }
  }

  const wikiPattern = /!?\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/g;
  for (const match of lineText.matchAll(wikiPattern)) {
    const start = match.index ?? -1;
    if (start < 0) continue;
    const end = start + match[0].length;
    if (ch >= start && ch <= end) {
      const target = (match[1] || "").trim();
      if (isVaultHtmlTarget(target)) {
        return { target, label: (match[2] || "").trim() || target };
      }
    }
  }

  return null;
}

/**
 * Resolve a Vault `.html` / `.htm` interactive demo file.
 * Falls back to `vault.adapter.exists/read` when Obsidian's "Detect all file extensions"
 * core setting is disabled so HTML demos in `assets/` never appear missing.
 */
export async function resolveVaultHtmlFile(
  app: App,
  rawTarget: string,
  sourcePath: string,
): Promise<ResolvedVaultHtmlFile | null> {
  if (!isVaultHtmlTarget(rawTarget)) return null;
  const cleaned = normalizeRawVaultTarget(rawTarget);
  const direct = resolveVaultMediaFile(app, cleaned, sourcePath);
  if (direct instanceof TFile) {
    return {
      path: direct.path,
      title: direct.basename,
      read: () => app.vault.cachedRead(direct),
    };
  }

  const adapter = app.vault?.adapter;
  if (!adapter || typeof adapter.exists !== "function" || typeof adapter.read !== "function") {
    return null;
  }

  const cleanRel = cleaned.replace(/^\.\//, "").replace(/^\/+/, "");
  if (!cleanRel || cleanRel.split("/").includes("..")) return null;
  const parentDir = sourcePath.includes("/") ? sourcePath.slice(0, sourcePath.lastIndexOf("/")) : "";
  const candidates = [
    parentDir ? normalizePath(`${parentDir}/${cleanRel}`) : "",
    parentDir && !cleanRel.includes("/") ? normalizePath(`${parentDir}/assets/${cleanRel}`) : "",
    normalizePath(cleanRel),
  ].filter(Boolean);

  for (const candidate of [...new Set(candidates)]) {
    if (candidate.split("/").includes("..")) continue;
    try {
      if (await adapter.exists(candidate)) {
        const fileName = candidate.split("/").pop() || candidate;
        return {
          path: candidate,
          title: fileName.replace(HTML_EXTENSION_PATTERN, ""),
          read: () => adapter.read(candidate),
        };
      }
    } catch {
      // keep trying fallback candidates
    }
  }
  return null;
}

/**
 * Upgrade rendered links/embeds targeting local Vault `.html` demos into interactive
 * hover-preview & click-pin Popover pills, blocking native `hover-link` raw previews.
 */
export function attachInteractiveHtmlPopovers(
  app: App,
  containerEl: HTMLElement,
  sourcePath: string,
  popover: HtmlDemoPopoverController,
): void {
  const doc = containerEl.ownerDocument;
  const bindInteraction = (el: HTMLElement, rawTarget: string, labelText: string): void => {
    if (el.dataset.aosHtmlDemoBound === "1") return;
    el.dataset.aosHtmlDemoBound = "1";
    el.classList.add("aos-html-demo-pill");
    el.setAttribute("aria-haspopup", "dialog");
    el.setAttribute("title", "悬停预览交互图解 · 点击固定弹窗（断网单文件沙箱运行）");

    el.addEventListener("mouseover", event => {
      event.stopPropagation();
      popover.scheduleHoverOpen(el, rawTarget, sourcePath, labelText);
    });
    el.addEventListener("mouseleave", () => {
      popover.scheduleHoverClose();
    });
    el.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      void popover.openPinned(el, rawTarget, sourcePath, labelText);
    });
    el.addEventListener("auxclick", event => {
      if (event.button !== 1) return;
      event.preventDefault();
      event.stopPropagation();
      void popover.openPinned(el, rawTarget, sourcePath, labelText);
    });
  };

  containerEl.querySelectorAll<HTMLAnchorElement>("a").forEach(anchor => {
    const rawTarget = (anchor.getAttribute("data-href") || anchor.getAttribute("href") || "").trim();
    if (!isVaultHtmlTarget(rawTarget)) return;
    const label = (anchor.textContent || "").trim() || normalizeRawVaultTarget(rawTarget);
    bindInteraction(anchor, rawTarget, label);
  });

  containerEl.querySelectorAll<HTMLElement>(".internal-embed").forEach(embed => {
    const rawTarget = (embed.getAttribute("src") || "").trim();
    if (!isVaultHtmlTarget(rawTarget)) return;
    const cleanTarget = normalizeRawVaultTarget(rawTarget);
    const shortName = cleanTarget.split("/").pop()?.replace(HTML_EXTENSION_PATTERN, "") || cleanTarget;
    const button = doc.createElement("button");
    button.type = "button";
    button.textContent = `▶ 交互演示 · ${shortName}`;
    bindInteraction(button, rawTarget, shortName);
    embed.replaceChildren(button);
  });
}

/** Resolve an `obsidian://aetheric-open` note path, relative target, or wikilink to a Vault TFile. */
export function resolveProtocolNoteFile(app: App, rawTarget: string): TFile | null {
  const cleaned = safeDecodeUri(String(rawTarget || ""))
    .replace(/^[\\/]+/, "")
    .replace(/\\/g, "/")
    .split("#")[0]
    .split("?")[0]
    .trim();
  if (!cleaned || EXTERNAL_OR_RESOLVED_SCHEME.test(cleaned)) return null;
  if (cleaned.split("/").includes("..")) return null;

  const normalized = normalizePath(cleaned);
  for (const candidate of [normalized, normalized.toLowerCase().endsWith(".md") ? "" : `${normalized}.md`].filter(Boolean)) {
    const direct = app.vault?.getAbstractFileByPath?.(candidate);
    if (direct instanceof TFile) return direct;
  }

  const byCache = app.metadataCache?.getFirstLinkpathDest?.(normalized.replace(/\.md$/i, ""), "");
  return byCache instanceof TFile ? byCache : null;
}

/** Synthesize a KnowledgeNodeViewModel when opening a newly created note prior to re-indexing. */
export function buildFallbackKnowledgeNode(app: App, file: TFile, parentPath: string) {
  const fm = (app.metadataCache?.getFileCache?.(file)?.frontmatter as Record<string, any>) ?? {};
  return {
    path: file.path,
    name: file.name,
    basename: file.basename,
    extension: file.extension,
    parentPath,
    mtime: file.stat.mtime,
    ctime: file.stat.ctime,
    size: file.stat.size,
    tags: [] as string[],
    frontmatter: fm,
    title: typeof fm.title === "string" ? fm.title : file.basename,
    kind: (file.extension === "md" ? "note" : "other") as "note" | "other",
    relationCount: 0,
  };
}

/** Resolve a relative Markdown image path or wikilink target to a Vault TFile. */
export function resolveVaultMediaFile(app: App, rawTarget: string, sourcePath: string): TFile | null {
  const cleaned = safeDecodeUri(rawTarget.trim())
    .split("#")[0]
    .split("?")[0]
    .trim();
  if (!cleaned || EXTERNAL_OR_RESOLVED_SCHEME.test(cleaned)) return null;

  const byCache = app.metadataCache?.getFirstLinkpathDest?.(cleaned, sourcePath);
  if (byCache instanceof TFile) return byCache;

  const parentDir = sourcePath.includes("/") ? sourcePath.slice(0, sourcePath.lastIndexOf("/")) : "";
  const candidates = [
    parentDir ? normalizePath(`${parentDir}/${cleaned.replace(/^\.\//, "")}`) : "",
    normalizePath(cleaned.replace(/^\/+/, "")),
  ].filter(Boolean);

  for (const candidate of candidates) {
    const file = app.vault?.getAbstractFileByPath?.(candidate);
    if (file instanceof TFile) return file;
  }
  return null;
}

/**
 * Rewrite relative `<img src="...">` paths and unresolved image `.internal-embed` spans
 * inside `MarkdownRenderer` output into real Obsidian `app://` resource paths.
 */
export function resolveRenderedVaultImages(app: App, bodyEl: HTMLElement, sourcePath: string): void {
  const doc = bodyEl.ownerDocument;

  bodyEl.querySelectorAll("img").forEach(img => {
    const rawSrc = (img.getAttribute("src") || "").trim();
    if (rawSrc && !EXTERNAL_OR_RESOLVED_SCHEME.test(rawSrc)) {
      const target = resolveVaultMediaFile(app, rawSrc, sourcePath);
      if (target) {
        img.src = app.vault.getResourcePath(target);
      }
    }

    if (!img.dataset.aosImgFallbackBound) {
      img.dataset.aosImgFallbackBound = "1";
      img.addEventListener("error", () => {
        if (img.dataset.aosFallbackShown === "1") return;
        img.dataset.aosFallbackShown = "1";
        img.style.display = "none";
        const fallback = doc.createElement("div");
        fallback.className = "aos-img-fallback";
        const iconSpan = doc.createElement("span");
        iconSpan.className = "fallback-icon";
        iconSpan.textContent = "[图片]";
        const textSpan = doc.createElement("span");
        textSpan.textContent = ` 本地资源离线或尚未下载：${img.getAttribute("alt") || rawSrc || "图片"}`;
        fallback.appendChild(iconSpan);
        fallback.appendChild(textSpan);
        img.parentElement?.appendChild(fallback);
      });
    }
  });

  bodyEl.querySelectorAll<HTMLElement>(".internal-embed").forEach(embed => {
    if (embed.querySelector("img")) return;
    const targetRef = (embed.getAttribute("src") || "").trim();
    if (!targetRef) return;
    const cleanRef = safeDecodeUri(targetRef).split("|")[0].split("#")[0].trim();
    if (!IMAGE_EXTENSION_PATTERN.test(cleanRef)) return;
    const target = resolveVaultMediaFile(app, cleanRef, sourcePath);
    if (!target) return;

    const img = doc.createElement("img");
    img.className = "aos-resolved-embed-img";
    img.alt = embed.getAttribute("alt") || target.basename;
    img.src = app.vault.getResourcePath(target);
    embed.replaceChildren(img);
  });
}

/**
 * Constrain embedded `<iframe>` elements (e.g. Bilibili player embeds with inline height:100%)
 * into a bounded 16:9 wrapper with collapse & external-open controls.
 */
export function enhanceEmbeddedIframes(bodyEl: HTMLElement): void {
  const doc = bodyEl.ownerDocument;
  bodyEl.querySelectorAll("iframe").forEach(iframe => {
    if (iframe.closest(".aos-doc-iframe-shell")) return;

    // Strip unconstrained inline height:100% that causes tall black voids inside flex/flow readers
    iframe.style.removeProperty("height");
    iframe.style.width = "100%";

    const src = (iframe.getAttribute("src") || "").trim();
    let hostLabel = "嵌入媒体";
    let safeExternalUrl = "";
    if (/^https?:\/\//i.test(src)) {
      try {
        const parsed = new URL(src);
        hostLabel = parsed.hostname;
        safeExternalUrl = parsed.toString();
      } catch {
        // ignore invalid URL
      }
    }

    const shell = doc.createElement("div");
    shell.className = "aos-doc-iframe-shell";

    const bar = doc.createElement("div");
    bar.className = "aos-doc-iframe-bar";

    const label = doc.createElement("span");
    label.className = "aos-doc-iframe-label";
    label.textContent = `外链播放器 · ${hostLabel}`;
    bar.appendChild(label);

    const controls = doc.createElement("div");
    controls.className = "aos-doc-iframe-controls";

    if (safeExternalUrl) {
      const openBtn = doc.createElement("button");
      openBtn.type = "button";
      openBtn.className = "aos-doc-iframe-btn";
      openBtn.textContent = "外链打开";
      openBtn.addEventListener("click", () => {
        window.open(safeExternalUrl, "_blank", "noopener,noreferrer");
      });
      controls.appendChild(openBtn);
    }

    const toggleBtn = doc.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "aos-doc-iframe-btn";
    toggleBtn.textContent = "收起画面";
    toggleBtn.addEventListener("click", () => {
      const collapsed = shell.classList.toggle("is-collapsed");
      toggleBtn.textContent = collapsed ? "展开画面" : "收起画面";
    });
    controls.appendChild(toggleBtn);

    bar.appendChild(controls);

    const frameBox = doc.createElement("div");
    frameBox.className = "aos-doc-iframe-frame";

    iframe.parentNode?.insertBefore(shell, iframe);
    frameBox.appendChild(iframe);
    shell.appendChild(bar);
    shell.appendChild(frameBox);
  });
}
