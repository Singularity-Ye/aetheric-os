import { App, TFile } from "obsidian";
import type { ImageGovernanceSettings } from "../settings";
import {
  ReferenceRewriteError,
  type EncodedImage,
  type ImageFileIdentity,
  type ReferenceUpdate,
} from "./ImageGovernanceTypes";
import type { LogBus } from "./LogBus";

function replaceLiteral(value: string, from: string, to: string): string {
  return from ? value.split(from).join(to) : value;
}

function parentPath(filePath: string): string {
  const index = filePath.lastIndexOf("/");
  return index === -1 ? "" : filePath.slice(0, index);
}

function relativePath(fromFolder: string, toPath: string): string {
  const from = fromFolder.split("/").filter(Boolean);
  const to = toPath.split("/").filter(Boolean);
  let common = 0;
  while (common < from.length && common < to.length && from[common] === to[common]) common += 1;
  const prefix = Array.from({ length: from.length - common }, () => "..");
  return [...prefix, ...to.slice(common)].join("/") || toPath;
}

export function sameIdentity(left: ImageFileIdentity, right: ImageFileIdentity): boolean {
  return left.size === right.size && left.mtime === right.mtime;
}

export function sameBytes(left: ArrayBuffer, right: ArrayBuffer): boolean {
  if (left.byteLength !== right.byteLength) return false;
  const leftBytes = new Uint8Array(left);
  const rightBytes = new Uint8Array(right);
  for (let index = 0; index < leftBytes.length; index += 1) {
    if (leftBytes[index] !== rightBytes[index]) return false;
  }
  return true;
}

export async function encodeImageToWebp(
  source: ArrayBuffer,
  settings: ImageGovernanceSettings,
): Promise<EncodedImage | null> {
  const bitmap = await createImageBitmap(new Blob([source]));
  try {
    const scale = Math.min(1, settings.maxDimension / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>(resolve => {
      canvas.toBlob(resolve, "image/webp", settings.quality);
    });
    if (!blob) return null;
    return { data: await blob.arrayBuffer(), mime: "image/webp", width, height };
  } finally {
    bitmap.close();
  }
}

export function resolveVaultNoteReferences(app: App, ...assetPaths: string[]): string[] {
  const references: string[] = [];
  const resolvedLinks = app.metadataCache.resolvedLinks ?? {};
  for (const [notePath, links] of Object.entries(resolvedLinks)) {
    if (assetPaths.some(path => links[path] !== undefined)) references.push(notePath);
    if (references.length >= 2000) break;
  }
  return references;
}

/**
 * Rewrite all exact, relative, Wiki-link, and Markdown references pointing to `oldFile`
 * onto `newPath` with atomic multi-note rollback if any write fails mid-batch.
 */
export async function rewriteVaultImageReferences(
  app: App,
  logBus: LogBus,
  oldFile: TFile,
  newPath: string,
): Promise<ReferenceUpdate[]> {
  const allNotes = app.vault.getMarkdownFiles();
  const oldPath = oldFile.path;
  const oldName = oldFile.name;
  const newName = newPath.split("/").pop() ?? newPath;
  const uniqueName = app.vault.getFiles().filter(file => file.name === oldName).length === 1;
  const changed: ReferenceUpdate[] = [];

  for (const note of allNotes) {
    const before = await app.vault.read(note);
    const noteFolder = parentPath(note.path);
    const relativeOld = relativePath(noteFolder, oldPath);
    const relativeNew = relativePath(noteFolder, newPath);
    const resolved = app.metadataCache.resolvedLinks[note.path]?.[oldPath] !== undefined;
    const hasExactPath = before.includes(oldPath) || before.includes(encodeURI(oldPath));
    const hasRelativePath = before.includes(relativeOld) || before.includes(encodeURI(relativeOld));
    const hasWikiName = uniqueName && /!?\[\[[^\]]+\]\]/.test(before) && before.includes(oldName);
    if (!resolved && !hasExactPath && !hasRelativePath && !hasWikiName) continue;

    let after = before;
    let rewrittenTokens = 0;
    for (const [from, to] of [
      [oldPath, newPath],
      [encodeURI(oldPath), encodeURI(newPath)],
      [relativeOld, relativeNew],
      [encodeURI(relativeOld), encodeURI(relativeNew)],
    ] as Array<[string, string]>) {
      rewrittenTokens += from ? after.split(from).length - 1 : 0;
      after = replaceLiteral(after, from, to);
    }
    if (uniqueName) {
      const escapedName = oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const wikiNamePattern = new RegExp(`(\\!?\\[\\[)${escapedName}(?=[|\\]])`, "g");
      after = after.replace(wikiNamePattern, (_whole, open) => {
        rewrittenTokens += 1;
        return `${open}${newName}`;
      });
    }
    const resolveLink = app.metadataCache.getFirstLinkpathDest?.bind(app.metadataCache);
    if (resolved && resolveLink) {
      after = after.replace(/(!?\[\[)([^\]]+)(\]\])/g, (whole, open, inner, close) => {
        const aliasAt = inner.indexOf("|");
        const destination = aliasAt >= 0 ? inner.slice(0, aliasAt) : inner;
        const alias = aliasAt >= 0 ? inner.slice(aliasAt) : "";
        const subpathAt = destination.search(/[#^]/);
        const linkpath = subpathAt >= 0 ? destination.slice(0, subpathAt) : destination;
        const subpath = subpathAt >= 0 ? destination.slice(subpathAt) : "";
        let decodedLinkpath = linkpath;
        try {
          decodedLinkpath = decodeURI(linkpath);
        } catch {
          // Leave malformed escapes to Obsidian's resolver, which fails closed.
        }
        const destinationFile = resolveLink(decodedLinkpath, note.path);
        if (!(destinationFile instanceof TFile) || destinationFile.path !== oldPath) return whole;
        rewrittenTokens += 1;
        const rewrittenLinkpath = /\.[^./\\]+$/.test(linkpath)
          ? linkpath.replace(/\.[^./\\]+$/, ".webp")
          : `${linkpath}.webp`;
        return `${open}${rewrittenLinkpath}${subpath}${alias}${close}`;
      });
      after = after.replace(
        /(!?\[[^\]\r\n]*\]\()(<[^>\r\n]+>|[^)\s]+)([^)\r\n]*\))/g,
        (whole, open, rawDestination, suffix) => {
          const angled = rawDestination.startsWith("<") && rawDestination.endsWith(">");
          const linkpath = angled ? rawDestination.slice(1, -1) : rawDestination;
          let decodedLinkpath = linkpath;
          try {
            decodedLinkpath = decodeURI(linkpath);
          } catch {
            // Malformed escapes fail closed through Obsidian's resolver.
          }
          const destinationFile = resolveLink(decodedLinkpath, note.path);
          if (!(destinationFile instanceof TFile) || destinationFile.path !== oldPath) return whole;
          rewrittenTokens += 1;
          const rewrittenLinkpath = /\.[^./\\]+$/.test(linkpath)
            ? linkpath.replace(/\.[^./\\]+$/, ".webp")
            : `${linkpath}.webp`;
          const rewrittenDestination = angled ? `<${rewrittenLinkpath}>` : rewrittenLinkpath;
          return `${open}${rewrittenDestination}${suffix}`;
        },
      );
    }
    if (after === before) continue;
    try {
      await app.vault.modify(note, after);
      changed.push({ file: note, before, rewrittenTokens });
    } catch (error) {
      let rollbackIncomplete = false;
      for (const update of [...changed].reverse()) {
        try {
          await app.vault.modify(update.file, update.before);
        } catch (rollbackError) {
          rollbackIncomplete = true;
          const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
          logBus.append("error", "image.governance", `图片引用回滚失败：${update.file.path}；${rollbackMessage}`);
        }
      }
      if (rollbackIncomplete) {
        throw new ReferenceRewriteError(
          `写入 ${note.path} 失败且已有引用未能完整回滚`,
          true,
        );
      }
      throw error;
    }
  }
  return changed;
}
