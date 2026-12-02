import { App, TFile, normalizePath } from "obsidian";
import { ensureVaultFolder } from "../VaultFsUtils";
import {
  buildErrorCardMarkdown,
  buildErrorCardTargetPath,
  collectLinkedQuestionIds,
  normalizeQuestionBankManifest,
  normalizeQuestionBankShard,
  normalizeQuestionProgressLedger,
  resolveEffectiveProgressRecord,
  resolveQuestionImageVaultPath,
  type QuestionBankManifest,
  type QuestionBankManifestEntry,
  type QuestionItem,
  type QuestionProgressLedger,
  type QuestionProgressRecord,
  type QuestionStatus,
} from "../QuestionBankPolicy";
import { resolveStudyProfile, type StudyProfileConfig } from "../StudyProgressPolicy";

export interface QuestionBankAvailability {
  available: boolean;
  basePath: string;
  manifest: QuestionBankManifest | null;
  reason?: string;
}

/**
 * Lazy-loading cold-storage Question Bank & isolated Progress Ledger service.
 * Reads `.json` shards from a hidden Vault directory (default `.scriptorium-bank/2028考研题库`)
 * via `vault.adapter` so Obsidian/VaultIndexService/Graph stay completely unpolluted.
 */
export class QuestionBankService {
  private manifestCache: { basePath: string; manifest: QuestionBankManifest } | null = null;
  private shardCache = new Map<string, QuestionItem[]>();
  private progressCache: { basePath: string; ledger: QuestionProgressLedger } | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(private app: App, private plugin: any) {}

  getStudyProfile(): StudyProfileConfig {
    return resolveStudyProfile(this.plugin?.settings?.studyProfile);
  }

  getBankBasePath(): string {
    return this.getStudyProfile().questionBankPath.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  }

  isConfigured(): boolean {
    return Boolean(this.getBankBasePath());
  }

  clearCache(): void {
    this.manifestCache = null;
    this.shardCache.clear();
    this.progressCache = null;
  }

  private resolveBankFile(relativeFile: string): string {
    const base = this.getBankBasePath();
    const cleanRel = relativeFile.replace(/\\/g, "/").replace(/^\/+/, "");
    return normalizePath(base ? `${base}/${cleanRel}` : cleanRel);
  }

  private async ensureAdapterFolder(folderPath: string): Promise<void> {
    const parts = normalizePath(folderPath).split("/").filter(Boolean);
    let current = "";
    for (const part of parts) {
      current = current ? `${current}/${part}` : part;
      const exists = await this.app.vault.adapter.exists(current);
      if (!exists) {
        await this.app.vault.adapter.mkdir(current);
      }
    }
  }

  async loadManifest(forceReload = false): Promise<QuestionBankAvailability> {
    const basePath = this.getBankBasePath();
    if (!basePath) {
      return {
        available: false,
        basePath: "",
        manifest: null,
        reason: "未配置题库目录（可在「设置 → 研学与错题模块」填入冷仓题库路径）。",
      };
    }

    if (!forceReload && this.manifestCache?.basePath === basePath) {
      return { available: true, basePath, manifest: this.manifestCache.manifest };
    }

    const manifestPath = this.resolveBankFile("manifest.json");
    try {
      const exists = await this.app.vault.adapter.exists(manifestPath);
      if (!exists) {
        return {
          available: false,
          basePath,
          manifest: null,
          reason: `尚未检测到冷仓索引 \`${manifestPath}\`，等待题库切分完成或检查目录配置。`,
        };
      }
      const rawText = await this.app.vault.adapter.read(manifestPath);
      const manifest = normalizeQuestionBankManifest(JSON.parse(rawText));
      this.manifestCache = { basePath, manifest };
      return { available: true, basePath, manifest };
    } catch (error) {
      return {
        available: false,
        basePath,
        manifest: null,
        reason: `读取题库索引失败：${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async loadSubjectQuestions(entry: QuestionBankManifestEntry, forceReload = false): Promise<QuestionItem[]> {
    const basePath = this.getBankBasePath();
    const cacheKey = `${basePath}::${entry.file}`;
    if (!forceReload && this.shardCache.has(cacheKey)) {
      return this.shardCache.get(cacheKey)!;
    }
    const shardPath = this.resolveBankFile(entry.file);
    const exists = await this.app.vault.adapter.exists(shardPath);
    if (!exists) {
      this.shardCache.set(cacheKey, []);
      return [];
    }
    const rawText = await this.app.vault.adapter.read(shardPath);
    const shard = normalizeQuestionBankShard(JSON.parse(rawText));
    const normalized = shard.questions.map(q => ({
      ...q,
      subject: q.subject || entry.subject,
      error_folder: q.error_folder || entry.error_folder || entry.subject,
    }));
    this.shardCache.set(cacheKey, normalized);
    return normalized;
  }

  async loadProgress(forceReload = false): Promise<QuestionProgressLedger> {
    const basePath = this.getBankBasePath();
    if (!basePath) {
      return { schema_version: "1.0", records: {} };
    }
    if (!forceReload && this.progressCache?.basePath === basePath) {
      return this.progressCache.ledger;
    }
    const progressPath = this.resolveBankFile("progress.json");
    try {
      const exists = await this.app.vault.adapter.exists(progressPath);
      if (!exists) {
        const emptyLedger: QuestionProgressLedger = { schema_version: "1.0", records: {} };
        this.progressCache = { basePath, ledger: emptyLedger };
        return emptyLedger;
      }
      const rawText = await this.app.vault.adapter.read(progressPath);
      const ledger = normalizeQuestionProgressLedger(JSON.parse(rawText));
      this.progressCache = { basePath, ledger };
      return ledger;
    } catch {
      const fallback: QuestionProgressLedger = { schema_version: "1.0", records: {} };
      this.progressCache = { basePath, ledger: fallback };
      return fallback;
    }
  }

  async recordAttempt(
    target: string | Pick<QuestionItem, "question_id" | "linked_question_ids">,
    patch: { status: QuestionStatus; last_choice?: string; error_card_path?: string },
  ): Promise<QuestionProgressLedger> {
    const basePath = this.getBankBasePath();
    if (!basePath) return { schema_version: "1.0", records: {} };

    const targetIds = collectLinkedQuestionIds(target);
    if (!targetIds.length) return this.loadProgress();

    let latestLedger: QuestionProgressLedger = await this.loadProgress();
    const task = this.writeQueue.then(async () => {
      const current = await this.loadProgress();
      const prev = resolveEffectiveProgressRecord(target, current.records);
      const nextRecord: QuestionProgressRecord = {
        status: patch.status,
        updated_at: new Date().toISOString(),
        ...(patch.last_choice !== undefined
          ? { last_choice: patch.last_choice }
          : prev?.last_choice
            ? { last_choice: prev.last_choice }
            : {}),
        ...(patch.error_card_path !== undefined
          ? { error_card_path: patch.error_card_path }
          : prev?.error_card_path
            ? { error_card_path: prev.error_card_path }
            : {}),
      };
      const mergedRecords: Record<string, QuestionProgressRecord> = { ...current.records };
      for (const qid of targetIds) {
        mergedRecords[qid] = { ...nextRecord };
      }
      const updatedLedger: QuestionProgressLedger = {
        schema_version: current.schema_version || "1.0",
        records: mergedRecords,
      };
      await this.ensureAdapterFolder(basePath);
      await this.app.vault.adapter.write(
        this.resolveBankFile("progress.json"),
        `${JSON.stringify(updatedLedger, null, 2)}\n`,
      );
      this.progressCache = { basePath, ledger: updatedLedger };
      latestLedger = updatedLedger;
    });
    this.writeQueue = task.catch(() => {});
    await task;
    return latestLedger;
  }

  resolveQuestionImageUrl(relativeImagePath: string): string {
    const fullPath = normalizePath(resolveQuestionImageVaultPath(relativeImagePath, this.getBankBasePath()));
    return this.app.vault.adapter.getResourcePath(fullPath);
  }

  async saveToErrorCard(
    question: QuestionItem,
    opts: { todayIso: string; chosenAnswer?: string; errorType?: string },
  ): Promise<{ path: string; created: boolean }> {
    const progress = await this.loadProgress();
    const existingRecorded = resolveEffectiveProgressRecord(question, progress.records)?.error_card_path;
    if (existingRecorded) {
      const existingFile = this.app.vault.getAbstractFileByPath(existingRecorded);
      if (existingFile instanceof TFile) {
        await this.recordAttempt(question, {
          status: "errored",
          last_choice: opts.chosenAnswer,
          error_card_path: existingRecorded,
        });
        return { path: existingRecorded, created: false };
      }
    }

    const profile = this.getStudyProfile();
    let targetPath = buildErrorCardTargetPath(profile.errorCardsRootPath, question, opts.todayIso);
    if (this.app.vault.getAbstractFileByPath(targetPath)) {
      const suffix = question.question_id.replace(/[^a-zA-Z0-9_-]+/g, "-");
      targetPath = targetPath.replace(/\.md$/i, `_${suffix}.md`);
    }

    const slashIdx = targetPath.lastIndexOf("/");
    if (slashIdx > 0) {
      await ensureVaultFolder(this.app, targetPath.slice(0, slashIdx));
    }

    const markdown = buildErrorCardMarkdown(question, {
      todayIso: opts.todayIso,
      chosenAnswer: opts.chosenAnswer,
      errorType: opts.errorType,
      errorCardPath: targetPath,
      bankBasePath: this.getBankBasePath(),
    });

    if (!this.app.vault.getAbstractFileByPath(targetPath)) {
      await this.app.vault.create(targetPath, markdown);
    }

    await this.recordAttempt(question, {
      status: "errored",
      last_choice: opts.chosenAnswer,
      error_card_path: targetPath,
    });
    return { path: targetPath, created: true };
  }
}
