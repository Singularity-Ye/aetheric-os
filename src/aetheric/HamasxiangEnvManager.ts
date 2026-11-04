import * as fs from "fs";
import * as path from "path";

/**
 * HamasxiangEnvManager
 * 
 * Manages reading, atomic writing, concurrency conflict detection,
 * and handle drift analysis for the Hamasxiang daemon's .env configuration file.
 */
export class HamasxiangEnvManager {
  private envConfig: Record<string, string> = {};
  private envLastModified = 0;
  private envLoading = false;
  private envLoaded = false;
  private saveQueue: Promise<void> = Promise.resolve();

  constructor(private readonly getSystemPath: () => string) {}

  public getEnvConfig(): Record<string, string> {
    return this.envConfig;
  }

  public isEnvLoading(): boolean {
    return this.envLoading;
  }

  public isEnvLoaded(): boolean {
    return this.envLoaded;
  }

  public setEnvLoaded(loaded: boolean): void {
    this.envLoaded = loaded;
  }

  public async loadEnvConfig(): Promise<Record<string, string>> {
    const systemPath = this.getSystemPath()?.trim();
    if (!systemPath) {
      this.envConfig = {};
      this.envLastModified = 0;
      this.envLoading = false;
      return this.envConfig;
    }

    const envPath = path.join(systemPath, ".env");
    this.envLoading = true;
    try {
      if (!fs.existsSync(envPath)) {
        this.envConfig = {};
        this.envLastModified = 0;
        return this.envConfig;
      }
      const stat = await fs.promises.stat(envPath);
      this.envLastModified = stat.mtimeMs;

      const content = await fs.promises.readFile(envPath, "utf-8");
      const config: Record<string, string> = {};
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const index = trimmed.indexOf("=");
        if (index > 0) {
          const key = trimmed.substring(0, index).trim();
          const val = trimmed.substring(index + 1).trim();
          config[key] = val;
        }
      }
      this.envConfig = config;
      return this.envConfig;
    } catch (e) {
      console.error("Failed to read env config", e);
      this.envConfig = {};
      return this.envConfig;
    } finally {
      this.envLoading = false;
    }
  }

  public async saveEnvConfig(updates: Record<string, string>): Promise<void> {
    const operation = this.saveQueue.then(() => this.executeSaveEnvConfig(updates));
    this.saveQueue = operation.catch(() => {});
    return operation;
  }

  private async executeSaveEnvConfig(updates: Record<string, string>): Promise<void> {
    const systemPath = this.getSystemPath()?.trim();
    if (!systemPath) {
      throw new Error("未配置外部采集系统本地工程路径，无法保存 .env 配置文件。请先在插件设置中填写路径。");
    }

    const envPath = path.join(systemPath, ".env");
    const timestamp = Date.now();
    const pid = process.pid;
    const nonce = Math.random().toString(36).slice(2, 8);
    const tempPath = path.join(systemPath, `.env.tmp-${pid}-${timestamp}-${nonce}`);

    try {
      if (fs.existsSync(envPath)) {
        const stat = await fs.promises.stat(envPath);
        if (stat.mtimeMs > this.envLastModified) {
          throw new Error("检测到配置文件冲突：该文件已被外部修改，为了防止覆盖，已中止本次保存。请刷新页面后重试！");
        }
      }

      let content = "";
      if (fs.existsSync(envPath)) {
        content = await fs.promises.readFile(envPath, "utf-8");
      }
      const lines = content.split(/\r?\n/);

      const whitelist = new Set([
        "X_WATCH_HANDLES",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "DOUYIN_BROWSER_WAIT_MS",
        "DEEPSEEK_API_KEY",
        "GROQ_API_KEY",
      ]);

      const keysToUpdate = new Set(Object.keys(updates).filter(k => whitelist.has(k)));

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith("#")) {
          const index = trimmed.indexOf("=");
          if (index > 0) {
            const key = trimmed.substring(0, index).trim();
            if (keysToUpdate.has(key)) {
              if ((key === "DEEPSEEK_API_KEY" || key === "GROQ_API_KEY") && !updates[key]) {
                keysToUpdate.delete(key);
                continue;
              }
              lines[i] = `${key}=${updates[key]}`;
              keysToUpdate.delete(key);
            }
          }
        }
      }

      for (const key of keysToUpdate) {
        if ((key === "DEEPSEEK_API_KEY" || key === "GROQ_API_KEY") && !updates[key]) {
          continue;
        }
        lines.push(`${key}=${updates[key]}`);
      }

      await fs.promises.writeFile(tempPath, lines.join("\n"), "utf-8");
      await fs.promises.rename(tempPath, envPath);

      const newStat = await fs.promises.stat(envPath);
      this.envLastModified = newStat.mtimeMs;

      for (const key of Object.keys(updates)) {
        if (updates[key] || !(key === "DEEPSEEK_API_KEY" || key === "GROQ_API_KEY")) {
          this.envConfig[key] = updates[key];
        }
      }
    } catch (e) {
      if (fs.existsSync(tempPath)) {
        await fs.promises.unlink(tempPath).catch(() => {});
      }
      throw e;
    }
  }

  public static normalizeHandlesStr(str: string | undefined): string {
    if (!str) return "";
    return str
      .split(",")
      .map(s => s.trim().replace(/^@/, ""))
      .filter(Boolean)
      .sort()
      .join(",");
  }

  public static getDriftWarningText(
    diskHandles: string,
    memHandles: string,
    activeJobs: number,
    owner: string
  ): string {
    const memList = memHandles ? memHandles.split(",") : [];
    const diskList = diskHandles ? diskHandles.split(",") : [];
    const addedInDisk = diskList.filter(h => !memList.includes(h));
    const removedInDisk = memList.filter(h => !diskList.includes(h));

    const parts: string[] = [];
    if (addedInDisk.length > 0) {
      parts.push(`新增监测: @${addedInDisk.join(", @")}`);
    }
    if (removedInDisk.length > 0) {
      parts.push(`已停用: @${removedInDisk.join(", @")}`);
    }

    const diffDesc = parts.length > 0 ? parts.join("；") : "名单顺序或格式存在差异";

    let advice = "";
    if (activeJobs > 0) {
      advice = `当前有 ${activeJobs} 个任务正在抓取中，建议等待当前批次结束后再重启服务。`;
    } else if (owner === "daemon") {
      advice = "当前无正在运行的抓取任务，可随时重启后台服务以使改动生效。";
    } else {
      advice = "建议在下一次手动运行采集前重启后台服务以使新配置生效。";
    }

    return `检测到配置文件与内存状态不一致（${diffDesc}）。\n后台服务（Daemon）当前仍在使用旧的配置列表运行。\n${advice}`;
  }
}
