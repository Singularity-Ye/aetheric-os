import { App, TFile, normalizePath } from "obsidian";

const EXTERNAL_OR_RESOLVED_SCHEME = /^(?:https?|app|data|blob|capacitor):/i;
const IMAGE_EXTENSION_PATTERN = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif)$/i;

/** Safely decode URI segments without throwing on malformed percent escapes. */
function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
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
