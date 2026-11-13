import { Notice } from "obsidian";

export interface CollectionConfigTabHost {
  plugin: any;
  getEnvConfig: () => Record<string, string>;
  saveEnvConfig: (updates: Record<string, string>) => Promise<void>;
  onSaved: () => void;
}

/**
 * Renders the Hamasxiang Daemon `.env` editor tab with masked secret inputs
 * and safe restart confirmation while crawl jobs are running.
 */
export class CollectionConfigTab {
  constructor(private readonly host: CollectionConfigTabHost) {}

  render(page: HTMLDivElement): void {
    const env = this.host.getEnvConfig();
    const configPanel = page.createDiv({ cls: "aos-panel aos-daemon-config-panel" });
    configPanel.createDiv({ cls: "aos-panel-title", text: "蛤蟆祥 Daemon 环境配置编辑器" });

    const owner = this.host.plugin.daemonOwnership;
    let restartNote = "";
    if (owner === "managed") {
      restartNote = "保存后天工台将自动重启 Daemon 生效。";
    } else if (owner === "external") {
      restartNote = "配置已保存；当前 Daemon 由外部进程管理，请到原启动位置手动重启。";
    } else {
      restartNote = "保存配置并在下次启动时生效。";
    }

    configPanel.createDiv({
      cls: "aos-panel-note",
      text: `直接读取并安全回写 hamaxiang-system/.env 配置文件；${restartNote}`,
    });

    const form = configPanel.createDiv({ cls: "aos-config-form" });
    const overrides: Record<string, string> = {};

    const addConfigField = (key: string, name: string, desc: string, isPassword = false) => {
      const row = form.createDiv({ cls: "aos-config-row" });
      const info = row.createDiv({ cls: "aos-config-info" });
      info.createDiv({ cls: "aos-config-name", text: name });
      info.createDiv({ cls: "aos-config-desc", text: desc });

      let inputEl: HTMLInputElement;
      const value = env[key] || "";

      if (isPassword && value) {
        const statusContainer = row.createDiv({ cls: "aos-config-pwd-status" });
        statusContainer.createSpan({ cls: "aos-pwd-configured-tag", text: "已配置" });
        const modifyBtn = statusContainer.createEl("button", { cls: "aos-pwd-modify-btn", text: "修改" });

        inputEl = row.createEl("input", {
          cls: "aos-config-input is-hidden",
          attr: { type: "password", placeholder: "输入新密钥以覆盖" },
        });

        modifyBtn.addEventListener("click", () => {
          statusContainer.style.display = "none";
          inputEl.classList.remove("is-hidden");
          inputEl.focus();
        });
      } else {
        inputEl = row.createEl("input", {
          cls: "aos-config-input",
          attr: { type: isPassword ? "password" : "text", value },
        });
      }

      inputEl.addEventListener("input", () => {
        overrides[key] = inputEl.value;
      });

      return inputEl;
    };

    addConfigField("DEEPSEEK_API_KEY", "DeepSeek API 密钥", "本地大语言模型智能分析与提炼卡片摘要所用接口 Key", true);
    addConfigField("GROQ_API_KEY", "Groq API 密钥", "用于快速进行 Douyin 音频 ASR 转换的本地端点凭证", true);
    const handles = addConfigField("X_WATCH_HANDLES", "X Watch 巡逻账号", "Twitter 定时侦查目标（半角逗号分隔）");
    const proxy = addConfigField("HTTP_PROXY", "本地 HTTP 代理", "解决国内网络连接 Worker 超时问题（例如 http://127.0.0.1:7897）");
    const browserWait = addConfigField("DOUYIN_BROWSER_WAIT_MS", "抖音浏览器抓取等待时间 (ms)", "Playwright 模拟浏览页面加载的延迟阈值");

    const saveBtn = configPanel.createEl("button", {
      cls: "aos-config-save-btn",
      text: "保存配置并重启 Daemon",
    });

    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = "保存中...";

      const updates: Record<string, string> = {
        X_WATCH_HANDLES: handles.value.trim(),
        HTTP_PROXY: proxy.value.trim(),
        HTTPS_PROXY: proxy.value.trim(),
        DOUYIN_BROWSER_WAIT_MS: browserWait.value.trim(),
      };

      if (overrides["DEEPSEEK_API_KEY"] !== undefined) updates["DEEPSEEK_API_KEY"] = overrides["DEEPSEEK_API_KEY"].trim();
      if (overrides["GROQ_API_KEY"] !== undefined) updates["GROQ_API_KEY"] = overrides["GROQ_API_KEY"].trim();

      const doSaveAndRestart = async () => {
        try {
          await this.host.saveEnvConfig(updates);
          new Notice("配置已成功写入 .env 文件！");

          if (this.host.plugin.daemonOwnership === "managed") {
            const stopped = await this.host.plugin.stopDaemon();
            if (stopped) {
              await this.host.plugin.startDaemon();
              new Notice("蛤蟆祥 Daemon 进程已成功重新拉起生效！");
            } else {
              new Notice("配置已保存；但 Daemon 停止失败，请手动重启进程。");
            }
          } else if (this.host.plugin.daemonOwnership === "external") {
            new Notice("配置已保存；当前 Daemon 由外部进程管理，请在原启动位置重启。");
          } else {
            await this.host.plugin.startDaemon();
          }

          this.host.onSaved();
        } catch (e) {
          new Notice(`保存失败: ${e instanceof Error ? e.message : String(e)}`);
          saveBtn.disabled = false;
          saveBtn.textContent = "保存配置并重启 Daemon";
        }
      };

      const snapshot = this.host.plugin.hamasxiangAdapter.getSnapshot();
      const activeJobs = snapshot.activeJobs || 0;
      if (activeJobs > 0 && this.host.plugin.daemonOwnership === "managed") {
        const confirmDiv = configPanel.createDiv({ cls: "aos-confirm-block" });
        confirmDiv.createDiv({
          cls: "confirm-message",
          text: `当前有 ${activeJobs} 个任务运行中。强制重启会截断正在进行的 ASR 或巡逻任务，是否继续强制重启？`,
        });
        const btns = confirmDiv.createDiv({ cls: "confirm-buttons" });
        const yesBtn = btns.createEl("button", { cls: "btn-confirm-yes", text: "强制重启" });
        const noBtn = btns.createEl("button", { cls: "btn-confirm-no", text: "取消" });

        yesBtn.addEventListener("click", async () => {
          confirmDiv.remove();
          await doSaveAndRestart();
        });

        noBtn.addEventListener("click", () => {
          confirmDiv.remove();
          saveBtn.disabled = false;
          saveBtn.textContent = "保存配置并重启 Daemon";
        });
        return;
      }

      await doSaveAndRestart();
    });
  }
}
