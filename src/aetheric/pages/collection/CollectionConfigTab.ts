import { Notice } from "obsidian";
import { AosUI } from "../../ui/AosUI";

export interface CollectionConfigTabHost {
  plugin: any;
  getEnvConfig: () => Record<string, string>;
  saveEnvConfig: (updates: Record<string, string>) => Promise<void>;
  onSaved: () => void;
}

/**
 * Renders the Ingest Engine `.env` configuration editor with masked secret inputs
 * and safe restart confirmation while capture jobs are running.
 */
export class CollectionConfigTab {
  constructor(private readonly host: CollectionConfigTabHost) {}

  render(page: HTMLDivElement): void {
    const owner = this.host.plugin.daemonOwnership;
    let restartNote = "保存配置并在下次启动时生效。";
    if (owner === "managed") {
      restartNote = "保存后工作台将自动重启 Ingest Daemon 使配置生效。";
    } else if (owner === "external") {
      restartNote = "配置已保存；当前服务由外部进程管理，请在原终端手动重启。";
    }

    const configPanel = AosUI.panel(page, {
      title: "Ingest Engine 环境配置 (.env)",
      note: `直接管理本地抓取服务配置文件；${restartNote}`,
      className: "aos-daemon-config-panel",
    }).panelEl;

    const env = this.host.getEnvConfig();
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
        AosUI.badge(statusContainer, { label: "已配置", tone: "success" });
        AosUI.workbenchButton(statusContainer, {
          label: "修改",
          tone: "quiet",
          onClick: () => {
            statusContainer.style.display = "none";
            inputEl.classList.remove("is-hidden");
            inputEl.focus();
          },
        });

        inputEl = row.createEl("input", {
          cls: "aos-config-input is-hidden",
          attr: { type: "password", placeholder: "输入新密钥以覆盖" },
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

    addConfigField("DEEPSEEK_API_KEY", "DeepSeek API 密钥", "用于内容提炼、标题规范化与摘要分类的模型凭证", true);
    addConfigField("GROQ_API_KEY", "Groq API 密钥", "用于抖音/视频音轨快速 ASR 语音识别的本地端点凭证", true);
    const handles = addConfigField("X_WATCH_HANDLES", "X / Twitter 巡逻账号", "定时巡逻目标句柄列表（半角逗号分隔）");
    const proxy = addConfigField("HTTP_PROXY", "本地 HTTP 代理", "访问海外平台或 Worker 时的本地代理地址（如 http://127.0.0.1:7897）");
    const browserWait = addConfigField("DOUYIN_BROWSER_WAIT_MS", "浏览器抓取等待阈值 (ms)", "Playwright 页面动态渲染加载的等待时长");

    const actionRow = configPanel.createDiv({ cls: "aos-action-row" });
    const saveBtn = AosUI.workbenchButton(actionRow, {
      label: "保存配置并重启 Daemon",
      icon: "save",
      tone: "primary",
      onClick: async () => {
        saveBtn.disabled = true;
        const labelEl = saveBtn.querySelector(".aos-workbench-action-label");
        if (labelEl) labelEl.textContent = "保存中...";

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
            new Notice("配置已写入 .env 文件");

            if (this.host.plugin.daemonOwnership === "managed") {
              const stopped = await this.host.plugin.stopDaemon();
              if (stopped) {
                await this.host.plugin.startDaemon();
                new Notice("Ingest Daemon 已重启并应用最新配置");
              } else {
                new Notice("配置已保存，但 Daemon 停止失败，请手动重启。");
              }
            } else if (this.host.plugin.daemonOwnership === "external") {
              new Notice("配置已保存；当前由外部进程管理，请在原终端重启。");
            } else {
              await this.host.plugin.startDaemon();
            }

            this.host.onSaved();
          } catch (e) {
            new Notice(`保存失败: ${e instanceof Error ? e.message : String(e)}`);
            saveBtn.disabled = false;
            if (labelEl) labelEl.textContent = "保存配置并重启 Daemon";
          }
        };

        const snapshot = this.host.plugin.hamasxiangAdapter.getSnapshot();
        const activeJobs = snapshot.activeJobs || 0;
        if (activeJobs > 0 && this.host.plugin.daemonOwnership === "managed") {
          const confirmDiv = configPanel.createDiv({ cls: "aos-confirm-block" });
          confirmDiv.createDiv({
            cls: "confirm-message",
            text: `当前有 ${activeJobs} 个抓取任务运行中，重启将中断正在进行的任务，是否继续？`,
          });
          const btns = confirmDiv.createDiv({ cls: "confirm-buttons" });
          AosUI.workbenchButton(btns, {
            label: "强制重启",
            tone: "danger",
            onClick: async () => {
              confirmDiv.remove();
              await doSaveAndRestart();
            },
          });
          AosUI.workbenchButton(btns, {
            label: "取消",
            tone: "quiet",
            onClick: () => {
              confirmDiv.remove();
              saveBtn.disabled = false;
              if (labelEl) labelEl.textContent = "保存配置并重启 Daemon";
            },
          });
          return;
        }

        await doSaveAndRestart();
      },
    });
  }
}
