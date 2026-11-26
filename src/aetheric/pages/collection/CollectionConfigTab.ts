import { Notice } from "obsidian";
import { AosUI } from "../../ui/AosUI";

export interface CollectionConfigTabHost {
  plugin: any;
  getEnvConfig: () => Record<string, string>;
  saveEnvConfig: (updates: Record<string, string>) => Promise<void>;
  onSaved: () => void;
}

/**
 * Renders streamlined local runtime settings (no redundant API key inputs)
 * and safe Daemon restart confirmation while capture jobs are running.
 */
export class CollectionConfigTab {
  constructor(private readonly host: CollectionConfigTabHost) {}

  render(page: HTMLDivElement): void {
    const owner = this.host.plugin.daemonOwnership;
    let restartNote = "保存后在下次启动引擎时生效。";
    if (owner === "managed") {
      restartNote = "保存后工作台将自动重启 Ingest Daemon 使配置生效。";
    } else if (owner === "external") {
      restartNote = "配置已保存；当前由外部进程管理，请在原终端手动重启。";
    }

    const configPanel = AosUI.panel(page, {
      title: "本地引擎运行参数 (.env)",
      note: `原始证据直写本机 Vault，分析扩展交由 Antigravity / Hermes 处理；${restartNote}`,
      className: "aos-daemon-config-panel",
    }).panelEl;

    const env = this.host.getEnvConfig();
    const capabilityStrip = configPanel.createDiv({ cls: "aos-ingest-platform-pills" });
    AosUI.badge(capabilityStrip, {
      label: env["GROQ_API_KEY"] ? "本地音轨 ASR (Groq): 就绪" : "本地音轨 ASR (Groq): 未配置",
      tone: env["GROQ_API_KEY"] ? "success" : "neutral",
      title: "如需更改底层语音转写凭证，请直接编辑 hamaxiang-system/.env 中的 GROQ_API_KEY",
    });
    AosUI.badge(capabilityStrip, {
      label: "入库模式: 本机直写 Vault",
      tone: "info",
    });

    const form = configPanel.createDiv({ cls: "aos-config-form" });

    const addConfigField = (key: string, name: string, desc: string) => {
      const row = form.createDiv({ cls: "aos-config-row" });
      const info = row.createDiv({ cls: "aos-config-info" });
      info.createDiv({ cls: "aos-config-name", text: name });
      info.createDiv({ cls: "aos-config-desc", text: desc });

      const inputEl = row.createEl("input", {
        cls: "aos-config-input",
        attr: { type: "text", value: env[key] || "" },
      });
      return inputEl;
    };

    const proxy = addConfigField("HTTP_PROXY", "本地网络代理", "抓取海外页面时的本地 HTTP 代理地址（如 http://127.0.0.1:7897）");
    const browserWait = addConfigField("DOUYIN_BROWSER_WAIT_MS", "浏览器渲染等待阈值 (ms)", "Playwright 页面动态内容加载等待时长");

    const actionRow = configPanel.createDiv({ cls: "aos-action-row" });
    const saveBtn = AosUI.workbenchButton(actionRow, {
      label: "保存参数并重启引擎",
      icon: "save",
      tone: "primary",
      onClick: async () => {
        saveBtn.disabled = true;
        const labelEl = saveBtn.querySelector(".aos-workbench-action-label");
        if (labelEl) labelEl.textContent = "保存中...";

        const updates: Record<string, string> = {
          HTTP_PROXY: proxy.value.trim(),
          HTTPS_PROXY: proxy.value.trim(),
          DOUYIN_BROWSER_WAIT_MS: browserWait.value.trim(),
        };

        const doSaveAndRestart = async () => {
          try {
            await this.host.saveEnvConfig(updates);
            new Notice("运行参数已写入 .env");

            if (this.host.plugin.daemonOwnership === "managed") {
              const stopped = await this.host.plugin.stopDaemon();
              if (stopped) {
                await this.host.plugin.startDaemon();
                new Notice("Ingest Daemon 已重启并应用最新参数");
              } else {
                new Notice("参数已保存，但 Daemon 停止失败，请手动重启。");
              }
            } else if (this.host.plugin.daemonOwnership === "external") {
              new Notice("参数已保存；当前由外部进程管理，请在原终端重启。");
            } else {
              await this.host.plugin.startDaemon();
            }

            this.host.onSaved();
          } catch (e) {
            new Notice(`保存失败: ${e instanceof Error ? e.message : String(e)}`);
            saveBtn.disabled = false;
            if (labelEl) labelEl.textContent = "保存参数并重启引擎";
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
              if (labelEl) labelEl.textContent = "保存参数并重启引擎";
            },
          });
          return;
        }

        await doSaveAndRestart();
      },
    });
  }
}
