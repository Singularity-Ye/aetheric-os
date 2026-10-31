import { App, normalizePath, TFolder } from "obsidian";

export type PathSlot = "inbox" | "knowledge" | "projects" | "lifestyle" | "attachments" | "recycle";

export type PathSchemaSettings = Partial<Record<PathSlot, string>>;

export interface PathSlotDefinition {
  slot: PathSlot;
  label: string;
  defaultPath: string;
  candidateNames: readonly string[];
}

export const PATH_SLOT_DEFINITIONS: Record<PathSlot, PathSlotDefinition> = {
  inbox: {
    slot: "inbox",
    label: "收件箱 / 收集池",
    defaultPath: "00_松果池（收件箱）",
    candidateNames: ["00_松果池（收件箱）", "00_松果池", "00_Inbox", "Inbox", "收件箱", "00_收件箱"],
  },
  knowledge: {
    slot: "knowledge",
    label: "藏经阁 / 知识库",
    defaultPath: "01_藏经阁（知识库）",
    candidateNames: ["01_藏经阁（知识库）", "01_藏经阁", "01_Knowledge", "Knowledge", "知识库", "Notes", "Wiki"],
  },
  projects: {
    slot: "projects",
    label: "丹炉间 / 项目区",
    defaultPath: "02_丹炉间（项目区）",
    candidateNames: ["02_丹炉间（项目区）", "02_丹炉间", "02_Projects", "Projects", "项目区", "项目", "02_项目区"],
  },
  lifestyle: {
    slot: "lifestyle",
    label: "生活簿 / 日常区",
    defaultPath: "03_生活簿（生活区）",
    candidateNames: ["03_生活簿（生活区）", "03_生活簿", "03_Journal", "Journal", "生活区", "Daily", "Life", "03_生活区"],
  },
  attachments: {
    slot: "attachments",
    label: "图库 / 媒体资产",
    defaultPath: "04_图库",
    candidateNames: ["04_图库", "04_Attachments", "Attachments", "assets", "attachments", "图库", "images", "media"],
  },
  recycle: {
    slot: "recycle",
    label: "残卷回收站",
    defaultPath: "00_松果池（收件箱）/00_残卷回收站",
    candidateNames: ["00_松果池（收件箱）/00_残卷回收站", "00_残卷回收站", ".trash", "Trash", "Recycle Bin", "回收站"],
  },
};

/**
 * PathResolver decouples hardcoded folder paths from the workbench engine.
 * Provides configurable semantic slots with intelligent auto-discovery.
 */
export class PathResolver {
  private cachedSlots: Partial<Record<PathSlot, string>> = {};
  private cacheValid = false;

  constructor(
    private app: App,
    private getSettingsSchema: () => PathSchemaSettings | undefined,
  ) {}

  invalidateCache(): void {
    this.cacheValid = false;
    this.cachedSlots = {};
  }

  getSlotPath(slot: PathSlot): string {
    if (this.cacheValid && this.cachedSlots[slot]) {
      return this.cachedSlots[slot]!;
    }

    const settings = this.getSettingsSchema() ?? {};
    const configured = settings[slot];
    if (configured && configured.trim()) {
      const normalized = normalizePath(configured.trim());
      this.cachedSlots[slot] = normalized;
      return normalized;
    }

    // Heuristic discovery: check if any candidate directory physically exists in Vault
    const def = PATH_SLOT_DEFINITIONS[slot];
    for (const candidate of def.candidateNames) {
      const normalized = normalizePath(candidate);
      if (this.folderExists(normalized)) {
        this.cachedSlots[slot] = normalized;
        return normalized;
      }
    }

    // Fallback to standard default
    const fallback = normalizePath(def.defaultPath);
    this.cachedSlots[slot] = fallback;
    return fallback;
  }

  resolve(slot: PathSlot, relativePath?: string): string {
    const root = this.getSlotPath(slot);
    if (!relativePath) return root;
    const cleanSub = normalizePath(relativePath).replace(/^\/+/, "");
    return `${root}/${cleanSub}`;
  }

  identifySlot(filePath: string): PathSlot | null {
    const normalized = normalizePath(filePath);
    // Recycle takes precedence if nested in inbox
    const recycleRoot = this.getSlotPath("recycle");
    if (normalized === recycleRoot || normalized.startsWith(recycleRoot + "/")) {
      return "recycle";
    }

    const slots: PathSlot[] = ["inbox", "knowledge", "projects", "lifestyle", "attachments"];
    for (const slot of slots) {
      const root = this.getSlotPath(slot);
      if (normalized === root || normalized.startsWith(root + "/")) {
        return slot;
      }
    }
    return null;
  }

  isInSlot(filePath: string, slot: PathSlot): boolean {
    const targetRoot = this.getSlotPath(slot);
    const normalized = normalizePath(filePath);
    return normalized === targetRoot || normalized.startsWith(targetRoot + "/");
  }

  getInboxRoot(): string {
    return this.getSlotPath("inbox");
  }

  getKnowledgeRoot(): string {
    return this.getSlotPath("knowledge");
  }

  getProjectsRoot(): string {
    return this.getSlotPath("projects");
  }

  getLifestyleRoot(): string {
    return this.getSlotPath("lifestyle");
  }

  getAttachmentsRoot(): string {
    return this.getSlotPath("attachments");
  }

  getRecycleBinRoot(): string {
    return this.getSlotPath("recycle");
  }

  getInspirationInbox(): string {
    return this.resolve("inbox", "微信想法");
  }

  private folderExists(path: string): boolean {
    try {
      const item = this.app.vault.getAbstractFileByPath(path);
      return item instanceof TFolder;
    } catch {
      return false;
    }
  }
}
