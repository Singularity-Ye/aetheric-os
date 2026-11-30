import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import ScriptoriumPlugin from "./main";
import {
  AethericShellState,
  AethericWorkspace,
  DEFAULT_SHELL_STATE,
  DEFAULT_WORKSPACES,
  normalizeModuleLayout,
} from "./aetheric/types";
import {
  DEFAULT_WORKSPACE_SHORTCUTS,
  migrateLegacyWorkspaceShortcuts,
  normalizeWorkspaceShortcuts,
  type WorkspaceShortcutSettings,
} from "./aetheric/WorkspaceKeymap";
import {
  PATH_SLOT_DEFINITIONS,
  type PathSchemaSettings,
  type PathSlot,
} from "./aetheric/PathResolver";
import {
  type AgentGatewayMode,
  type AgentGatewaySettings,
  DEFAULT_AGENT_GATEWAY_SETTINGS,
} from "./aetheric/gateway/AgentGateway";
import {
  DEFAULT_STUDY_PROFILE,
  DEFAULT_STUDY_SESSION_STATE,
  normalizeStudySessionState,
  type StudyProfileConfig,
  type StudySessionState,
} from "./aetheric/StudyProgressPolicy";

export type { WorkspaceShortcutSettings } from "./aetheric/WorkspaceKeymap";
export type { PathSchemaSettings, PathSlot } from "./aetheric/PathResolver";
export type { AgentGatewayMode, AgentGatewaySettings } from "./aetheric/gateway/AgentGateway";

export interface ScheduleShortcutSettings {
  moveDayPrevious: string;
  moveDayNext: string;
  moveTimeEarlier: string;
  moveTimeLater: string;
  resizeShorter: string;
  resizeLonger: string;
  openDetails: string;
  toggleDone: string;
}

export interface ImageGovernanceSettings {
  /** Enable the watcher and expose the manual scan actions. */
  enabled: boolean;
  /** Compress newly created/modified images automatically. */
  autoCompress: boolean;
  /** Ignore tiny assets where the disk and render savings are negligible. */
  minBytes: number;
  /** WebP quality passed to the browser encoder. */
  quality: number;
  /** Downscale very large images before encoding. */
  maxDimension: number;
  /** Require at least this fraction of the original size to be saved. */
  minSavingsRatio: number;
  /** Coalesce bursts from screenshot/import tools. */
  debounceMs: number;
}

export interface PersistedImageGovernanceBatchItem {
  path: string;
  status: "converted" | "skipped" | "failed";
  beforeBytes: number;
  afterBytes?: number;
  rewrittenNoteCount?: number;
  rewrittenTokenCount?: number;
  error?: string;
}

export interface PersistedImageGovernanceBatch {
  manifestId: string;
  createdAt: number;
  finishedAt: number;
  paths: string[];
  totalBytes: number;
  converted: number;
  skipped: number;
  failed: number;
  bytesBefore: number;
  bytesAfter: number;
  results: PersistedImageGovernanceBatchItem[];
}

const IMAGE_GOVERNANCE_HISTORY_LIMIT = 20;
const IMAGE_GOVERNANCE_BATCH_LIMIT = 10;

function normalizeVaultRelativePath(value: unknown): string | null {
  const path = String(value ?? "").replace(/\\/g, "/").trim();
  if (!path || path.startsWith("/") || path.includes(":")
    || path.split("/").some(segment => !segment || segment === "." || segment === "..")) return null;
  return path;
}

function normalizeNonNegativeInteger(value: unknown): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.floor(numeric) : 0;
}

export function normalizeImageGovernanceHistory(value: unknown): PersistedImageGovernanceBatch[] {
  if (!Array.isArray(value)) return [];
  const normalized: PersistedImageGovernanceBatch[] = [];
  for (const raw of value.slice(0, IMAGE_GOVERNANCE_HISTORY_LIMIT)) {
    if (!raw || typeof raw !== "object") continue;
    const source = raw as Record<string, unknown>;
    const manifestId = String(source.manifestId ?? "").trim().slice(0, 96);
    if (!manifestId) continue;
    const paths = Array.isArray(source.paths)
      ? source.paths.map(normalizeVaultRelativePath).filter((path): path is string => path !== null).slice(0, IMAGE_GOVERNANCE_BATCH_LIMIT)
      : [];
    const rawResults = Array.isArray(source.results) ? source.results : [];
    const results: PersistedImageGovernanceBatchItem[] = [];
    for (const rawResult of rawResults.slice(0, IMAGE_GOVERNANCE_BATCH_LIMIT)) {
      if (!rawResult || typeof rawResult !== "object") continue;
      const item = rawResult as Record<string, unknown>;
      const path = normalizeVaultRelativePath(item.path);
      const status = item.status;
      if (!path || (status !== "converted" && status !== "skipped" && status !== "failed")) continue;
      const afterBytes = item.afterBytes === undefined ? undefined : normalizeNonNegativeInteger(item.afterBytes);
      const rewrittenNoteCount = item.rewrittenNoteCount === undefined
        ? undefined
        : normalizeNonNegativeInteger(item.rewrittenNoteCount);
      const rewrittenTokenCount = item.rewrittenTokenCount === undefined
        ? undefined
        : normalizeNonNegativeInteger(item.rewrittenTokenCount);
      const error = item.error === undefined ? undefined : String(item.error).slice(0, 300);
      results.push({
        path,
        status,
        beforeBytes: normalizeNonNegativeInteger(item.beforeBytes),
        ...(afterBytes === undefined ? {} : { afterBytes }),
        ...(rewrittenNoteCount === undefined ? {} : { rewrittenNoteCount }),
        ...(rewrittenTokenCount === undefined ? {} : { rewrittenTokenCount }),
        ...(error ? { error } : {}),
      });
    }
    const converted = results.filter(item => item.status === "converted").length;
    const skipped = results.filter(item => item.status === "skipped").length;
    const failed = results.filter(item => item.status === "failed").length;
    normalized.push({
      manifestId,
      createdAt: normalizeNonNegativeInteger(source.createdAt),
      finishedAt: normalizeNonNegativeInteger(source.finishedAt),
      paths,
      totalBytes: normalizeNonNegativeInteger(source.totalBytes),
      converted,
      skipped,
      failed,
      bytesBefore: normalizeNonNegativeInteger(source.bytesBefore),
      bytesAfter: normalizeNonNegativeInteger(source.bytesAfter),
      results,
    });
  }
  return normalized;
}

export const DEFAULT_IMAGE_GOVERNANCE: ImageGovernanceSettings = {
  enabled: true,
  // Deliberately opt-in until Asset Registry/cloud attestation exists.
  autoCompress: false,
  minBytes: 192 * 1024,
  quality: 0.82,
  maxDimension: 2400,
  minSavingsRatio: 0.88,
  debounceMs: 2500,
};

export const DEFAULT_SCHEDULE_SHORTCUTS: ScheduleShortcutSettings = {
  moveDayPrevious: "ArrowLeft",
  moveDayNext: "ArrowRight",
  moveTimeEarlier: "ArrowUp",
  moveTimeLater: "ArrowDown",
  resizeShorter: "Shift+ArrowUp",
  resizeLonger: "Shift+ArrowDown",
  openDetails: "Enter",
  toggleDone: "Space",
};

export interface ScriptoriumSettings {
  schemaVersion: number;
  workbenchTitle?: string;
  intelligenceGatewayName?: string;
  personalBlogPath: string;
  autoOpenShell: boolean;
  nativeUiHidden: boolean;
  hamasxiangDaemonToken: string;
  workspaces: AethericWorkspace[];
  shellState: AethericShellState;
  weatherCache?: { data: any; timestamp: number };
  hamasxiangSystemPath: string;
  daemonMode: "managed" | "external";
  stopDaemonOnUnload: boolean;
  hamasxiangWorkerToken: string;
  workspaceShortcuts: WorkspaceShortcutSettings;
  scheduleShortcuts: ScheduleShortcutSettings;
  imageGovernance: ImageGovernanceSettings;
  imageGovernanceHistory: PersistedImageGovernanceBatch[];
  pathSchema?: PathSchemaSettings;
  agentGateway?: AgentGatewaySettings;
  studyProfile?: Partial<StudyProfileConfig>;
  studySession?: StudySessionState;
}

export const DEFAULT_SETTINGS: ScriptoriumSettings = {
  schemaVersion: 9,
  workbenchTitle: "Aetheric OS",
  intelligenceGatewayName: "外部情报采集网关",
  personalBlogPath: "d:\\Yhx06\\Documents\\aetheric-workspace\\个人博客网站-松果阁\\personal-blog",
  autoOpenShell: true,
  nativeUiHidden: true,
  hamasxiangDaemonToken: "",
  workspaces: DEFAULT_WORKSPACES,
  shellState: DEFAULT_SHELL_STATE,
  weatherCache: undefined,
  hamasxiangSystemPath: "d:\\Yhx06\\Documents\\aetheric-workspace\\hamaxiang-system",
  daemonMode: "managed",
  stopDaemonOnUnload: false,
  hamasxiangWorkerToken: "",
  workspaceShortcuts: DEFAULT_WORKSPACE_SHORTCUTS,
  scheduleShortcuts: DEFAULT_SCHEDULE_SHORTCUTS,
  imageGovernance: DEFAULT_IMAGE_GOVERNANCE,
  imageGovernanceHistory: [],
  pathSchema: undefined,
  agentGateway: DEFAULT_AGENT_GATEWAY_SETTINGS,
  studySession: structuredClone(DEFAULT_STUDY_SESSION_STATE),
};

export function mergeSettings(raw: Partial<ScriptoriumSettings> | null | undefined): ScriptoriumSettings {
  const rawShell = raw?.shellState as Partial<AethericShellState> | undefined;
  const shellState = {
    ...structuredClone(DEFAULT_SHELL_STATE),
    ...rawShell,
    selectedWorkspaceId: rawShell?.selectedWorkspaceId ?? DEFAULT_SHELL_STATE.selectedWorkspaceId,
    moduleLayout: normalizeModuleLayout(raw?.shellState?.moduleLayout),
    logDock: {
      ...structuredClone(DEFAULT_SHELL_STATE.logDock),
      ...(raw?.shellState?.logDock ?? {}),
    },
  };
  // v2 changes the log dock from a permanently open panel to an opt-in drawer.
  if (!raw?.schemaVersion || raw.schemaVersion < 2) shellState.logDock.open = false;
  const imageGovernance = {
    ...DEFAULT_IMAGE_GOVERNANCE,
    ...(raw?.imageGovernance ?? {}),
  };
  // v7 makes automatic mutation explicitly opt-in. A pre-v7 persisted
  // `true` came from the former unsafe default, so it must not survive the
  // migration as apparent user consent.
  if (!raw?.schemaVersion || raw.schemaVersion < 7) imageGovernance.autoCompress = false;
  // v9 migrates default workspaces and ensures favoriteFolderPaths are populated
  if (!raw?.schemaVersion || raw.schemaVersion < 9) {
    if (!shellState.favoriteFolderPaths || shellState.favoriteFolderPaths.length === 0) {
      shellState.favoriteFolderPaths = [...(DEFAULT_SHELL_STATE.favoriteFolderPaths ?? [])];
    }
    if (!shellState.expandedFolderPaths || shellState.expandedFolderPaths.length === 0) {
      shellState.expandedFolderPaths = [...(DEFAULT_SHELL_STATE.expandedFolderPaths ?? [])];
    }
  }
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    ...(raw ?? {}),
    workspaces: (() => {
      const list = [...(raw?.workspaces ?? [])];
      for (const defaultWs of DEFAULT_WORKSPACES) {
        const idx = list.findIndex(ws => ws.id === defaultWs.id);
        if (idx >= 0) {
          list[idx] = structuredClone(defaultWs);
        } else {
          list.push(structuredClone(defaultWs));
        }
      }
      return list.length ? list : structuredClone(DEFAULT_WORKSPACES);
    })(),
    shellState,
    scheduleShortcuts: {
      ...DEFAULT_SCHEDULE_SHORTCUTS,
      ...(raw?.scheduleShortcuts ?? {}),
    },
    workspaceShortcuts: raw?.schemaVersion && raw.schemaVersion >= 6
      ? normalizeWorkspaceShortcuts(raw?.workspaceShortcuts)
      : migrateLegacyWorkspaceShortcuts(raw?.workspaceShortcuts),
    imageGovernance,
    imageGovernanceHistory: normalizeImageGovernanceHistory(raw?.imageGovernanceHistory),
    pathSchema: raw?.pathSchema ? { ...raw.pathSchema } : undefined,
    workbenchTitle: raw?.workbenchTitle !== undefined ? raw.workbenchTitle : DEFAULT_SETTINGS.workbenchTitle,
    intelligenceGatewayName: raw?.intelligenceGatewayName !== undefined ? raw.intelligenceGatewayName : DEFAULT_SETTINGS.intelligenceGatewayName,
    studySession: normalizeStudySessionState(raw?.studySession),
    agentGateway: {
      ...(DEFAULT_AGENT_GATEWAY_SETTINGS ?? { mode: "hermes" }),
      ...(raw?.agentGateway ?? {}),
      hermes: {
        ...(DEFAULT_AGENT_GATEWAY_SETTINGS?.hermes ?? { baseUrl: "http://127.0.0.1:8642", apiKey: "" }),
        ...(raw?.agentGateway?.hermes ?? {}),
      },
      direct: {
        ...(DEFAULT_AGENT_GATEWAY_SETTINGS?.direct ?? { baseUrl: "https://api.deepseek.com/v1", apiKey: "", model: "deepseek-chat" }),
        ...(raw?.agentGateway?.direct ?? {}),
      },
      ollama: {
        ...(DEFAULT_AGENT_GATEWAY_SETTINGS?.ollama ?? { baseUrl: "http://127.0.0.1:11434", model: "qwen2.5:7b" }),
        ...(raw?.agentGateway?.ollama ?? {}),
      },
    },
    schemaVersion: 9,
  };
}

export class ScriptoriumSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: ScriptoriumPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const titleText = this.plugin.settings.workbenchTitle
      ? `${this.plugin.settings.workbenchTitle} 设置`
      : "Aetheric OS 设置";
    containerEl.createEl("h2", { text: titleText });

    const introEl = containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Aetheric OS 采用微内核设计，提供沉浸式工作台视图、解耦式虚拟路径映射、三模态智能体网关与资产治理。",
    });
    introEl.style.marginBottom = "20px";

    // ----------------------------------------------------
    // 1. 核心外观与交互体验
    // ----------------------------------------------------
    containerEl.createEl("h3", { text: "1. 核心外观与交互体验" });

    new Setting(containerEl)
      .setName("工作台定制名称 (Workbench Title)")
      .setDesc("工作台顶部品牌栏、标签页与标题的显示名称。留空默认为 Aetheric OS，支持按个人或团队品牌自由定制（例如 松果天工台、Personal OS 等）。")
      .addText(text => text
        .setPlaceholder("Aetheric OS")
        .setValue(this.plugin.settings.workbenchTitle || "")
        .onChange(async value => {
          this.plugin.settings.workbenchTitle = value.trim() || undefined;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("启动后自动打开 Aetheric OS")
      .setDesc("Obsidian 布局就绪后自动唤起全景工作台外壳 (Aetheric Shell)。")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.autoOpenShell)
        .onChange(async value => {
          this.plugin.settings.autoOpenShell = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("默认沉浸独占外壳 (Immersive Shell Mode)")
      .setDesc("开启后隐藏原生 Ribbon 与侧栏以进入极客沉浸心流；关闭后与原有侧栏及其他插件（如 Dataview, Excalidraw）在原生多标签页中和平共存。")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.nativeUiHidden)
        .onChange(async value => {
          this.plugin.settings.nativeUiHidden = value;
          this.plugin.nativeUi.apply(value);
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("立即恢复 Obsidian 原生界面")
      .setDesc("移除 Aetheric 原生 UI 覆盖样式，作为故障灭火器。")
      .addButton(button => button
        .setButtonText("安全恢复")
        .onClick(() => void this.plugin.restoreNativeUi()));

    new Setting(containerEl)
      .setName("故障自检与系统诊断中心")
      .setDesc("查看运行健康度、排查异常报错日志，并使用一键自愈与 F12 控制台工具。")
      .addButton(button => button
        .setButtonText("打开诊断中心")
        .setCta()
        .onClick(() => {
          (this.plugin as any).openDiagnosticsModal?.();
        }))
      .addButton(button => button
        .setButtonText("打开 F12 控制台")
        .onClick(() => {
          (this.plugin as any).toggleDevTools?.();
        }));

    // ----------------------------------------------------
    // 2. 虚拟分类与路径架构 (Virtual Taxonomy)
    // ----------------------------------------------------
    containerEl.createEl("h3", { text: "2. 虚拟分类与语义槽位 (Virtual Taxonomy)" });
    const taxonomyDesc = containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "天工台采用非侵入式语义槽位，无论您的 Vault 如何命名（甚至完全平铺），均可无缝映射。若输入框留空，将自动智能推断最佳路径。",
    });
    taxonomyDesc.style.marginBottom = "14px";

    const slotKeys: PathSlot[] = ["inbox", "knowledge", "projects", "lifestyle", "attachments", "recycle"];
    const currentSchema = this.plugin.settings.pathSchema || {};

    for (const slot of slotKeys) {
      const def = PATH_SLOT_DEFINITIONS?.[slot] || {
        slot,
        label: slot,
        defaultPath: slot,
        candidateNames: [],
      };
      const resolved = this.plugin.pathResolver
        ? this.plugin.pathResolver.getSlotPath(slot)
        : def.defaultPath;
      const configuredValue = currentSchema[slot] ?? "";

      new Setting(containerEl)
        .setName(`${def.label} [${slot}]`)
        .setDesc(`当前探测生效: "${resolved}"。留空则启用自动探测。`)
        .addText(text => text
          .setPlaceholder(`自动推断 (${resolved})`)
          .setValue(configuredValue)
          .onChange(async (val: string) => {
            const clean = val.trim();
            if (!this.plugin.settings.pathSchema) {
              this.plugin.settings.pathSchema = {};
            }
            if (clean) {
              this.plugin.settings.pathSchema[slot] = clean;
            } else {
              delete this.plugin.settings.pathSchema[slot];
            }
            this.plugin.pathResolver?.invalidateCache();
            await this.plugin.saveSettings();
          }));
    }

    new Setting(containerEl)
      .setName("配置蓝图导入与导出 (.aetheric/config.json)")
      .setDesc("在当前知识库根目录下导出或导入声明式配置蓝图，便于多设备同步或开源分享。")
      .addButton(button => button
        .setButtonText("导出蓝图")
        .onClick(async () => {
          try {
            const blueprint = {
              $schema: "https://raw.githubusercontent.com/antigravity/aetheric-os/main/schema/config.schema.json",
              version: 1,
              workbenchTitle: this.plugin.settings.workbenchTitle || "Aetheric OS",
              intelligenceGatewayName: this.plugin.settings.intelligenceGatewayName || "外部情报网关",
              virtualTaxonomy: this.plugin.settings.pathSchema || {},
              agentGateway: this.plugin.settings.agentGateway,
              imageGovernance: {
                enabled: this.plugin.settings.imageGovernance.enabled,
                autoCompress: this.plugin.settings.imageGovernance.autoCompress,
                minBytes: this.plugin.settings.imageGovernance.minBytes,
                quality: this.plugin.settings.imageGovernance.quality,
              },
              shell: {
                autoOpen: this.plugin.settings.autoOpenShell,
                immersiveMode: this.plugin.settings.nativeUiHidden,
              },
            };
            const adapter = this.app.vault.adapter;
            if (!(await adapter.exists(".aetheric"))) {
              await adapter.mkdir(".aetheric");
            }
            await adapter.write(".aetheric/config.json", JSON.stringify(blueprint, null, 2));
            new Notice("配置蓝图已成功导出至 .aetheric/config.json");
          } catch (e: any) {
            new Notice(`导出失败: ${e?.message || String(e)}`);
          }
        }))
      .addButton(button => button
        .setButtonText("从蓝图导入")
        .onClick(async () => {
          try {
            const adapter = this.app.vault.adapter;
            if (!(await adapter.exists(".aetheric/config.json"))) {
              new Notice("未在知识库中找到 .aetheric/config.json，请先导出或创建模板");
              return;
            }
            const content = await adapter.read(".aetheric/config.json");
            const data = JSON.parse(content);
            if (data.workbenchTitle) this.plugin.settings.workbenchTitle = String(data.workbenchTitle);
            if (data.intelligenceGatewayName) this.plugin.settings.intelligenceGatewayName = String(data.intelligenceGatewayName);
            if (data.virtualTaxonomy && typeof data.virtualTaxonomy === "object") {
              this.plugin.settings.pathSchema = { ...data.virtualTaxonomy };
            }
            if (data.agentGateway && typeof data.agentGateway === "object") {
              this.plugin.settings.agentGateway = { ...this.plugin.settings.agentGateway, ...data.agentGateway };
            }
            if (data.imageGovernance && typeof data.imageGovernance === "object") {
              this.plugin.settings.imageGovernance = { ...this.plugin.settings.imageGovernance, ...data.imageGovernance };
            }
            if (data.shell && typeof data.shell === "object") {
              if (typeof data.shell.autoOpen === "boolean") this.plugin.settings.autoOpenShell = data.shell.autoOpen;
              if (typeof data.shell.immersiveMode === "boolean") {
                this.plugin.settings.nativeUiHidden = data.shell.immersiveMode;
                this.plugin.nativeUi.apply(data.shell.immersiveMode);
              }
            }
            this.plugin.pathResolver?.invalidateCache();
            await this.plugin.saveSettings();
            new Notice("已成功从 .aetheric/config.json 应用配置蓝图！");
            this.display();
          } catch (e: any) {
            new Notice(`导入失败: ${e?.message || String(e)}`);
          }
        }));

    // ----------------------------------------------------
    // 3. 智能体统一网关 (AI Agent Gateway)
    // ----------------------------------------------------
    containerEl.createEl("h3", { text: "3. 智能体统一网关 (AI Agent Gateway)" });
    const gatewayDesc = containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "统一解耦核心 AI 能力，支持本地 Hermes 执事、公有云大模型直连 (DeepSeek/OpenAI/Claude)、以及本地开源大模型 (Ollama)。",
    });
    gatewayDesc.style.marginBottom = "14px";

    const gatewaySettings = this.plugin.settings.agentGateway ?? structuredClone(DEFAULT_AGENT_GATEWAY_SETTINGS);
    this.plugin.settings.agentGateway = gatewaySettings;

    new Setting(containerEl)
      .setName("网关工作模式")
      .setDesc("选择天工台侧边栏与执事服务所连接的推理网关。")
      .addDropdown(dropdown => dropdown
        .addOption("hermes", "Hermes 执事守护 (本地全能·推荐)")
        .addOption("direct", "公有云大模型直连 (DeepSeek / OpenAI 兼容)")
        .addOption("ollama", "本地开源大模型 (Ollama / LM Studio)")
        .setValue(gatewaySettings.mode)
        .onChange(async (mode: string) => {
          gatewaySettings.mode = mode as AgentGatewayMode;
          this.plugin.agentGateway?.updateSettings(gatewaySettings);
          await this.plugin.saveSettings();
          this.display();
        }));

    if (gatewaySettings.mode === "hermes") {
      new Setting(containerEl)
        .setName("Hermes 守护地址 (Base URL)")
        .setDesc("本地 Hermes 执事进程监听地址，默认 http://127.0.0.1:8642")
        .addText(text => text
          .setPlaceholder("http://127.0.0.1:8642")
          .setValue(gatewaySettings.hermes.baseUrl)
          .onChange(async val => {
            gatewaySettings.hermes.baseUrl = val.trim() || "http://127.0.0.1:8642";
            this.plugin.agentGateway?.updateSettings(gatewaySettings);
            await this.plugin.saveSettings();
          }));

      new Setting(containerEl)
        .setName("Hermes 鉴权密钥 (API Key)")
        .setDesc("若本地 Hermes 开启了安全 Token 校验，请在此输入；纯内网无鉴权可留空。")
        .addText(text => {
          text.inputEl.type = "password";
          text.setPlaceholder(gatewaySettings.hermes.apiKey ? "•••••••• (已配置)" : "无鉴权留空");
          text.setValue("");
          text.onChange(async val => {
            gatewaySettings.hermes.apiKey = val.trim();
            this.plugin.agentGateway?.updateSettings(gatewaySettings);
            await this.plugin.saveSettings();
            text.setPlaceholder(gatewaySettings.hermes.apiKey ? "•••••••• (已配置)" : "无鉴权留空");
            text.setValue("");
          });
        });
    } else if (gatewaySettings.mode === "direct") {
      new Setting(containerEl)
        .setName("API 端点 (Base URL)")
        .setDesc("兼容 OpenAI 格式的推理接口端点（如 DeepSeek, OpenAI, 智谱, Kimi 等）。")
        .addText(text => text
          .setPlaceholder("https://api.deepseek.com/v1")
          .setValue(gatewaySettings.direct.baseUrl)
          .onChange(async val => {
            gatewaySettings.direct.baseUrl = val.trim() || "https://api.deepseek.com/v1";
            this.plugin.agentGateway?.updateSettings(gatewaySettings);
            await this.plugin.saveSettings();
          }));

      new Setting(containerEl)
        .setName("API 密钥 (API Key)")
        .setDesc("公有云提供商的 API Key。仅保存在本地插件数据中，绝对脱敏。")
        .addText(text => {
          text.inputEl.type = "password";
          const hasKey = !!gatewaySettings.direct.apiKey;
          text.setPlaceholder(hasKey ? "•••••••• (已配置)" : "sk-...");
          text.setValue("");
          text.onChange(async val => {
            const trimmed = val.trim();
            if (trimmed) {
              gatewaySettings.direct.apiKey = trimmed;
              this.plugin.agentGateway?.updateSettings(gatewaySettings);
              await this.plugin.saveSettings();
              text.setPlaceholder("•••••••• (已配置)");
              text.setValue("");
            }
          });
        });

      new Setting(containerEl)
        .setName("模型标识 (Model Name)")
        .setDesc("调用的具体大模型名称，例如 deepseek-chat, gpt-4o, claude-3-5-sonnet。")
        .addText(text => text
          .setPlaceholder("deepseek-chat")
          .setValue(gatewaySettings.direct.model)
          .onChange(async val => {
            gatewaySettings.direct.model = val.trim() || "deepseek-chat";
            this.plugin.agentGateway?.updateSettings(gatewaySettings);
            await this.plugin.saveSettings();
          }));
    } else if (gatewaySettings.mode === "ollama") {
      new Setting(containerEl)
        .setName("Ollama 服务地址 (Base URL)")
        .setDesc("本地 Ollama 或 LM Studio 的 HTTP 根地址，默认 http://127.0.0.1:11434")
        .addText(text => text
          .setPlaceholder("http://127.0.0.1:11434")
          .setValue(gatewaySettings.ollama.baseUrl)
          .onChange(async val => {
            gatewaySettings.ollama.baseUrl = val.trim() || "http://127.0.0.1:11434";
            this.plugin.agentGateway?.updateSettings(gatewaySettings);
            await this.plugin.saveSettings();
          }));

      new Setting(containerEl)
        .setName("本地模型标签 (Model Tag)")
        .setDesc("已在本地拉取的模型标签，如 qwen2.5:7b, llama3.1:8b, deepseek-r1:8b。")
        .addText(text => text
          .setPlaceholder("qwen2.5:7b")
          .setValue(gatewaySettings.ollama.model)
          .onChange(async val => {
            gatewaySettings.ollama.model = val.trim() || "qwen2.5:7b";
            this.plugin.agentGateway?.updateSettings(gatewaySettings);
            await this.plugin.saveSettings();
          }));
    }

    const gatewayStatusSetting = new Setting(containerEl)
      .setName("网关连通性诊断")
      .setDesc("验证当前所选模式的端点连通性与响应健康状态。")
      .addButton(button => button
        .setButtonText("测试连通性")
        .onClick(async () => {
          button.setDisabled(true);
          button.setButtonText("正在连接...");
          try {
            const status = this.plugin.agentGateway
              ? await this.plugin.agentGateway.getStatus()
              : "offline";
            if (status === "connected") {
              gatewayStatusSetting.setDesc("[连通正常] 网关响应健康。");
            } else {
              gatewayStatusSetting.setDesc("[连接离线] 无法连接，请检查服务是否开启或密钥配置。");
            }
          } catch (err: any) {
            gatewayStatusSetting.setDesc(`[探测异常] ${err?.message || "网络错误"}`);
          } finally {
            button.setDisabled(false);
            button.setButtonText("测试连通性");
          }
        }));

    // ----------------------------------------------------
    // 4. 图片治理 · 自动压缩与引用修复
    // ----------------------------------------------------
    containerEl.createEl("h3", { text: "4. 图片治理 · 自动压缩与引用修复" });

    new Setting(containerEl)
      .setName("启用图片治理器")
      .setDesc("监听新图片并提供工作台扫描入口；只处理超过阈值的 PNG/JPEG，输出 WebP。")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.imageGovernance.enabled)
        .onChange(async value => {
          this.plugin.settings.imageGovernance.enabled = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("新图片自动压缩")
      .setDesc("默认关闭。开启后仅在图片稳定且写入校验通过时生成 WebP、更新引用；原图继续保留，等待 Asset Registry 云端验签，当前绝不自动删除或移入回收站。")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.imageGovernance.autoCompress)
        .onChange(async value => {
          this.plugin.settings.imageGovernance.autoCompress = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("最小图片大小")
      .setDesc("小于该大小的图片不处理，默认 192 KB；自动治理仍需单独开启。")
      .addText(text => text
        .setValue(String(Math.round(this.plugin.settings.imageGovernance.minBytes / 1024)))
        .onChange(async (value: string) => {
          const kb = Number(value);
          if (!Number.isFinite(kb) || kb < 1) return;
          this.plugin.settings.imageGovernance.minBytes = Math.round(kb * 1024);
          await this.plugin.saveSettings();
        }));

    // ----------------------------------------------------
    // 5. 外部集成与情报自动化 (高级)
    // ----------------------------------------------------
    containerEl.createEl("h3", { text: "5. 外部集成与情报自动化 (高级)" });
    const advancedDesc = containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "为全网情报矩阵爬虫与静态博客等高级专属工作流提供本地路径与凭证绑定。一般开源用户若未使用可保持留空。",
    });
    advancedDesc.style.marginBottom = "14px";

    const gatewayLabel = this.plugin.settings.intelligenceGatewayName || "外部情报网关";

    new Setting(containerEl)
      .setName("情报网关显示标识 (Gateway Label)")
      .setDesc("外部采集守护服务的显示名称（例如 外部情报网关、蛤蟆祥、NewsIngester 等）。")
      .addText(text => text
        .setPlaceholder("外部情报网关")
        .setValue(this.plugin.settings.intelligenceGatewayName || "")
        .onChange(async value => {
          this.plugin.settings.intelligenceGatewayName = value.trim() || undefined;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName(`${gatewayLabel} 守护启动模式`)
      .setDesc("托管模式下由工作台自动守护拉起，外部常驻模式下仅连网检测状态。")
      .addDropdown(dropdown => dropdown
        .addOption("managed", "工作台托管")
        .addOption("external", "外部常驻")
        .setValue(this.plugin.settings.daemonMode)
        .onChange(async value => {
          this.plugin.settings.daemonMode = value as "managed" | "external";
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName(`${gatewayLabel} 守护 Daemon Token`)
      .setDesc("用于本地情报采集守护进程的写操作鉴权凭证；仅保存在本机插件配置中。")
      .addText(text => {
        text.inputEl.type = "password";
        const hasToken = !!this.plugin.settings.hamasxiangDaemonToken;
        text.setPlaceholder(hasToken ? "•••••••• (已配置，隐藏)" : "与本地系统 .env 保持一致");
        text.setValue("");
        text.onChange(async value => {
          const val = value.trim();
          if (val) {
            this.plugin.settings.hamasxiangDaemonToken = val;
            this.plugin.hamasxiangAdapter?.setAuthToken(val);
            await this.plugin.saveSettings();
            text.setPlaceholder("•••••••• (已配置，隐藏)");
            text.setValue("");
          }
        });
      });

    new Setting(containerEl)
      .setName("静态博客工程本地路径")
      .setDesc("本地静态博客项目目录，运行博客构建与预览命令时使用。")
      .addText(text => text
        .setPlaceholder("留空或输入本地绝对路径")
        .setValue(this.plugin.settings.personalBlogPath)
        .onChange(async value => {
          this.plugin.settings.personalBlogPath = value;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName(`${gatewayLabel} 系统本地工程路径`)
      .setDesc("外部采集系统的本地绝对路径（选填）。用于加载和管理 .env 配置文件，未接入外部爬虫时可留空。")
      .addText(text => text
        .setPlaceholder("留空或输入本地绝对路径")
        .setValue(this.plugin.settings.hamasxiangSystemPath)
        .onChange(async value => {
          this.plugin.settings.hamasxiangSystemPath = value.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("卸载插件时终止托管守护")
      .setDesc("工作台卸载/重载时是否自动杀掉外部后台守护进程，默认关闭防止截断后台采集。")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.stopDaemonOnUnload)
        .onChange(async value => {
          this.plugin.settings.stopDaemonOnUnload = value;
          await this.plugin.saveSettings();
        }));

    // ----------------------------------------------------
    // 6. 研学与错题模块 (可定制 / 开源适配)
    // ----------------------------------------------------
    containerEl.createEl("h3", { text: "6. 研学与错题模块 (个人预设 / 开源适配)" });
    const studyDesc = containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "将「研学」页面的学科目录、触发标签与枢纽白名单与开源内核解耦；不需要此模块时也可在左侧导航「编辑布局」中直接隐藏。",
    });
    studyDesc.style.marginBottom = "14px";

    const currentStudy = {
      ...DEFAULT_STUDY_PROFILE,
      ...(this.plugin.settings.studyProfile ?? {}),
    };

    new Setting(containerEl)
      .setName("学科研学根目录")
      .setDesc("用于统计四阶通关进度与自动启用通关步进条的 Vault 目录前缀。")
      .addText(text => text
        .setPlaceholder(DEFAULT_STUDY_PROFILE.studyRootPath)
        .setValue(currentStudy.studyRootPath)
        .onChange(async value => {
          const next = { ...(this.plugin.settings.studyProfile ?? {}), studyRootPath: value.trim() || DEFAULT_STUDY_PROFILE.studyRootPath };
          this.plugin.settings.studyProfile = next;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("研学触发标签 (逗号分隔)")
      .setDesc("目录外笔记包含这些标签时也会展示四阶通关追踪。")
      .addText(text => text
        .setPlaceholder(DEFAULT_STUDY_PROFILE.studyTags.join(", "))
        .setValue((currentStudy.studyTags ?? []).join(", "))
        .onChange(async value => {
          const tags = value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
          this.plugin.settings.studyProfile = {
            ...(this.plugin.settings.studyProfile ?? {}),
            studyTags: tags.length ? tags : [...DEFAULT_STUDY_PROFILE.studyTags],
          };
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("薄弱考点聚合排除枢纽 (逗号分隔)")
      .setDesc("保留中心枢纽页在图谱与导航中的跳转，但不在高频错题考点里统计这些索引/总控台页。")
      .addText(text => text
        .setPlaceholder(DEFAULT_STUDY_PROFILE.excludedHubNames.join(", "))
        .setValue((currentStudy.excludedHubNames ?? []).join(", "))
        .onChange(async value => {
          const names = value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
          this.plugin.settings.studyProfile = {
            ...(this.plugin.settings.studyProfile ?? {}),
            excludedHubNames: names.length ? names : [...DEFAULT_STUDY_PROFILE.excludedHubNames],
          };
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("非 Markdown 冷仓题库目录")
      .setDesc("存放分科 JSON 题库与 progress.json 的 Vault 相对路径（推荐点号隐藏目录以避免污染索引/图谱；留空可隐藏真题刷题）。")
      .addText(text => text
        .setPlaceholder(DEFAULT_STUDY_PROFILE.questionBankPath)
        .setValue(currentStudy.questionBankPath ?? DEFAULT_STUDY_PROFILE.questionBankPath)
        .onChange(async value => {
          this.plugin.settings.studyProfile = {
            ...(this.plugin.settings.studyProfile ?? {}),
            questionBankPath: value.trim(),
          };
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("错题卡导出根目录")
      .setDesc("刷题答错或点击「收入错题库」时，自动按科目 error_folder 落盘到该 Vault 目录。")
      .addText(text => text
        .setPlaceholder(DEFAULT_STUDY_PROFILE.errorCardsRootPath)
        .setValue(currentStudy.errorCardsRootPath || DEFAULT_STUDY_PROFILE.errorCardsRootPath)
        .onChange(async value => {
          this.plugin.settings.studyProfile = {
            ...(this.plugin.settings.studyProfile ?? {}),
            errorCardsRootPath: value.trim() || DEFAULT_STUDY_PROFILE.errorCardsRootPath,
          };
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("讲义 / 网课原档根目录")
      .setDesc("在研学「讲义原档」Tab 中按学科浏览与联动阅读的 Vault 目录（留空可隐藏该 Tab，开源部署时可一键置空）。")
      .addText(text => text
        .setPlaceholder(DEFAULT_STUDY_PROFILE.courseArchiveRootPath)
        .setValue(currentStudy.courseArchiveRootPath ?? DEFAULT_STUDY_PROFILE.courseArchiveRootPath)
        .onChange(async value => {
          this.plugin.settings.studyProfile = {
            ...(this.plugin.settings.studyProfile ?? {}),
            courseArchiveRootPath: value.trim(),
          };
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("错题盲刷间隔天数（逗号分隔）")
      .setDesc("盲刷点「[2] 有点印象」后的推迟天数序列（新错题默认 +1 天首刷；走完序列即标为「已掌握」出队）。例如 14, 30 表示：一刷后 +14 天、二刷后 +30 天、三刷后出队。")
      .addText(text => text
        .setPlaceholder(DEFAULT_STUDY_PROFILE.reviewIntervalsDays.join(", "))
        .setValue((currentStudy.reviewIntervalsDays ?? DEFAULT_STUDY_PROFILE.reviewIntervalsDays).join(", "))
        .onChange(async value => {
          const trimmed = value.trim();
          const parsed = trimmed
            ? trimmed
                .split(/[,，\s]+/)
                .map(token => Math.floor(Number(token)))
                .filter(num => Number.isFinite(num) && num >= 1)
            : [...DEFAULT_STUDY_PROFILE.reviewIntervalsDays];
          if (trimmed && parsed.length === 0) return;
          this.plugin.settings.studyProfile = {
            ...(this.plugin.settings.studyProfile ?? {}),
            reviewIntervalsDays: parsed.length > 0 ? parsed : [...DEFAULT_STUDY_PROFILE.reviewIntervalsDays],
          };
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("每日错题盲刷配额上限")
      .setDesc("防止到期错题堆积雪崩：每日「今日待刷清单」至多推送指定道数，超额部分自动放入折叠顺延池（填 0 表示不限制）。")
      .addText(text => text
        .setPlaceholder(String(DEFAULT_STUDY_PROFILE.dailyErrorReviewLimit))
        .setValue(String(currentStudy.dailyErrorReviewLimit ?? DEFAULT_STUDY_PROFILE.dailyErrorReviewLimit))
        .onChange(async value => {
          const trimmed = value.trim();
          const num = trimmed === "" ? DEFAULT_STUDY_PROFILE.dailyErrorReviewLimit : Math.floor(Number(trimmed));
          if (!Number.isFinite(num) || num < 0) return;
          this.plugin.settings.studyProfile = {
            ...(this.plugin.settings.studyProfile ?? {}),
            dailyErrorReviewLimit: num,
          };
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("同科同考点每日去重上限")
      .setDesc("跨学科轮询混排时，同一天同一学科同一个主考点最多抽取几道代表题（默认 1 道，填 0 表示不去重）。")
      .addText(text => text
        .setPlaceholder(String(DEFAULT_STUDY_PROFILE.maxErrorCardsPerConceptPerDay))
        .setValue(String(currentStudy.maxErrorCardsPerConceptPerDay ?? DEFAULT_STUDY_PROFILE.maxErrorCardsPerConceptPerDay))
        .onChange(async value => {
          const trimmed = value.trim();
          const num = trimmed === "" ? DEFAULT_STUDY_PROFILE.maxErrorCardsPerConceptPerDay : Math.floor(Number(trimmed));
          if (!Number.isFinite(num) || num < 0) return;
          this.plugin.settings.studyProfile = {
            ...(this.plugin.settings.studyProfile ?? {}),
            maxErrorCardsPerConceptPerDay: num,
          };
          await this.plugin.saveSettings();
        }));
  }
}
