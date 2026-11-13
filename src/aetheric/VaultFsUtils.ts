import { App, TFolder, normalizePath } from "obsidian";

/** Ensures every segment of a Vault-relative folder path exists. */
export async function ensureVaultFolder(app: App, folderPath: string): Promise<void> {
  const parts = normalizePath(folderPath).split("/").filter(Boolean);
  let current = "";
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    const existing = app.vault.getAbstractFileByPath(current);
    if (!existing) await app.vault.createFolder(current);
    else if (!(existing instanceof TFolder)) throw new Error(`目标路径不是目录: ${current}`);
  }
}
