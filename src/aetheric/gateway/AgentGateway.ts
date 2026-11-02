import { requestUrl } from "obsidian";
import { HermesClient, type HermesMessage, type HermesSession } from "../HermesClient";
import type { IVaultToolHandler } from "./VaultToolHandler";

export type { IVaultToolHandler, VaultToolDefinition } from "./VaultToolHandler";

export type AgentGatewayMode = "hermes" | "direct" | "ollama";

export interface AgentChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_call_id?: string;
  name?: string;
  tool_calls?: any[];
}

export interface AgentChatPayload {
  sessionId?: string;
  messages: AgentChatMessage[];
  prompt?: string;
  stream?: boolean;
}

export interface AgentChatResponse {
  sessionId?: string;
  content: string;
  role: "assistant";
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export interface AgentSession {
  id: string;
  title: string;
  updatedAt?: number;
  messageCount?: number;
  preview?: string;
}

export interface IAethericAgentGateway {
  readonly id: AgentGatewayMode;
  readonly name: string;
  getStatus(): Promise<"connected" | "connecting" | "offline">;
  chat(request: AgentChatPayload): Promise<AgentChatResponse>;
  listSessions(): Promise<AgentSession[]>;
  createSession(title: string): Promise<AgentSession>;
}

export interface AgentGatewaySettings {
  mode: AgentGatewayMode;
  hermes: {
    baseUrl: string;
    apiKey?: string;
  };
  direct: {
    baseUrl: string;
    apiKey: string;
    model: string;
  };
  ollama: {
    baseUrl: string;
    model: string;
  };
}

export const DEFAULT_AGENT_GATEWAY_SETTINGS: AgentGatewaySettings = {
  mode: "hermes",
  hermes: {
    baseUrl: "http://127.0.0.1:8642",
    apiKey: "",
  },
  direct: {
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "",
    model: "deepseek-chat",
  },
  ollama: {
    baseUrl: "http://127.0.0.1:11434",
    model: "qwen2.5:7b",
  },
};

/**
 * 1. HermesAgentGateway: Dedicated adapter for local Hermes steward daemon.
 */
export class HermesAgentGateway implements IAethericAgentGateway {
  public readonly id: AgentGatewayMode = "hermes";
  public readonly name = "Hermes 执事守护网关";
  private client: HermesClient;

  constructor(private config: AgentGatewaySettings["hermes"]) {
    this.client = new HermesClient(config.apiKey, config.baseUrl);
  }

  updateConfig(config: AgentGatewaySettings["hermes"]): void {
    this.config = config;
    this.client = new HermesClient(config.apiKey, config.baseUrl);
  }

  async getStatus(): Promise<"connected" | "connecting" | "offline"> {
    try {
      const isOnline = await this.client.isOnline();
      return isOnline ? "connected" : "offline";
    } catch {
      return "offline";
    }
  }

  async listSessions(): Promise<AgentSession[]> {
    const sessions = await this.client.listSessions();
    return sessions.map(s => ({
      id: s.id,
      title: s.title,
      updatedAt: s.last_active ?? s.started_at,
      messageCount: s.message_count,
      preview: s.preview,
    }));
  }

  async createSession(title: string): Promise<AgentSession> {
    const session = await this.client.createSession(title);
    if (!session) {
      throw new Error("Failed to create Hermes session");
    }
    return {
      id: session.id,
      title: session.title,
      updatedAt: session.last_active ?? session.started_at,
      messageCount: session.message_count,
      preview: session.preview,
    };
  }

  async chat(request: AgentChatPayload): Promise<AgentChatResponse> {
    let sessionId = request.sessionId;
    if (!sessionId) {
      const newSession = await this.createSession("新会话");
      sessionId = newSession.id;
    }

    const messageText = request.prompt ?? (request.messages.length ? request.messages[request.messages.length - 1].content : "");
    const response = await this.client.sendMessage(sessionId, messageText);
    if (!response) {
      throw new Error("Hermes did not return a response");
    }

    return {
      sessionId: response.session_id,
      content: response.message.content,
      role: "assistant",
      usage: response.usage ? {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        totalTokens: response.usage.total_tokens,
      } : undefined,
    };
  }
}

/**
 * 2. DirectAgentGateway: OpenAI-compatible Cloud API adapter (DeepSeek, OpenAI, Claude).
 */
export class DirectAgentGateway implements IAethericAgentGateway {
  public readonly id: AgentGatewayMode = "direct";
  public readonly name = "Direct Cloud API (DeepSeek/OpenAI)";
  private localSessions: Map<string, AgentSession> = new Map();

  constructor(
    private config: AgentGatewaySettings["direct"],
    private toolHandler?: IVaultToolHandler,
  ) {}

  updateConfig(config: AgentGatewaySettings["direct"]): void {
    this.config = config;
  }

  setToolHandler(toolHandler: IVaultToolHandler): void {
    this.toolHandler = toolHandler;
  }

  async getStatus(): Promise<"connected" | "connecting" | "offline"> {
    if (!this.config.apiKey) return "offline";
    try {
      // Lightweight models check endpoint
      const url = `${this.config.baseUrl.replace(/\/+$/, "")}/models`;
      const res = await requestUrl({
        url,
        method: "GET",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
        },
      });
      return res.status === 200 ? "connected" : "offline";
    } catch {
      return "offline";
    }
  }

  async listSessions(): Promise<AgentSession[]> {
    return Array.from(this.localSessions.values()).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }

  async createSession(title: string): Promise<AgentSession> {
    const session: AgentSession = {
      id: `direct_session_${Date.now()}`,
      title,
      updatedAt: Date.now(),
      messageCount: 0,
    };
    this.localSessions.set(session.id, session);
    return session;
  }

  async chat(request: AgentChatPayload): Promise<AgentChatResponse> {
    if (!this.config.apiKey) {
      throw new Error("Direct API key not configured");
    }

    const url = `${this.config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const currentMessages: any[] = request.messages.length > 0
      ? [...request.messages]
      : [{ role: "user" as const, content: request.prompt ?? "" }];

    const tools = this.toolHandler ? this.toolHandler.getTools() : undefined;
    const bodyPayload: Record<string, unknown> = {
      model: this.config.model,
      messages: currentMessages,
    };
    if (tools && tools.length > 0) {
      bodyPayload.tools = tools;
      bodyPayload.tool_choice = "auto";
    }

    let res = await requestUrl({
      url,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.apiKey}`,
      },
      body: JSON.stringify(bodyPayload),
    });

    if (res.status !== 200) {
      throw new Error(`Direct API returned HTTP ${res.status}: ${res.text}`);
    }

    let data = res.json;
    let choice = data.choices?.[0];
    const toolCalls = choice?.message?.tool_calls;

    // Handle Function Calling / Tool Calling
    if (Array.isArray(toolCalls) && toolCalls.length > 0 && this.toolHandler) {
      currentMessages.push({
        role: "assistant",
        content: choice.message.content || "",
        tool_calls: toolCalls,
      });

      for (const call of toolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = typeof call.function.arguments === "string"
            ? JSON.parse(call.function.arguments)
            : (call.function.arguments || {});
        } catch {
          args = {};
        }
        const toolResult = await this.toolHandler.executeTool(call.function.name, args);
        currentMessages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.function.name,
          content: toolResult,
        });
      }

      // Second round call for synthesized final response
      const followUpRes = await requestUrl({
        url,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          model: this.config.model,
          messages: currentMessages,
        }),
      });

      if (followUpRes.status === 200) {
        data = followUpRes.json;
        choice = data.choices?.[0];
      }
    }

    const content = choice?.message?.content ?? "";
    const usage = data.usage;

    if (request.sessionId && this.localSessions.has(request.sessionId)) {
      const sess = this.localSessions.get(request.sessionId)!;
      sess.updatedAt = Date.now();
      sess.messageCount = (sess.messageCount ?? 0) + 2;
      sess.preview = content.slice(0, 80);
    }

    return {
      sessionId: request.sessionId,
      content,
      role: "assistant",
      usage: usage ? {
        inputTokens: usage.prompt_tokens,
        outputTokens: usage.completion_tokens,
        totalTokens: usage.total_tokens,
      } : undefined,
    };
  }
}

/**
 * 3. OllamaAgentGateway: Local Ollama / LM Studio adapter (127.0.0.1:11434).
 */
export class OllamaAgentGateway implements IAethericAgentGateway {
  public readonly id: AgentGatewayMode = "ollama";
  public readonly name = "本地开源模型网关 (Ollama)";
  private localSessions: Map<string, AgentSession> = new Map();

  constructor(private config: AgentGatewaySettings["ollama"]) {}

  updateConfig(config: AgentGatewaySettings["ollama"]): void {
    this.config = config;
  }

  async getStatus(): Promise<"connected" | "connecting" | "offline"> {
    try {
      const url = `${this.config.baseUrl.replace(/\/+$/, "")}/api/tags`;
      const res = await requestUrl({ url, method: "GET" });
      return res.status === 200 ? "connected" : "offline";
    } catch {
      return "offline";
    }
  }

  async listSessions(): Promise<AgentSession[]> {
    return Array.from(this.localSessions.values()).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }

  async createSession(title: string): Promise<AgentSession> {
    const session: AgentSession = {
      id: `ollama_session_${Date.now()}`,
      title,
      updatedAt: Date.now(),
      messageCount: 0,
    };
    this.localSessions.set(session.id, session);
    return session;
  }

  async chat(request: AgentChatPayload): Promise<AgentChatResponse> {
    const url = `${this.config.baseUrl.replace(/\/+$/, "")}/api/chat`;
    const messages = request.messages.length > 0
      ? request.messages
      : [{ role: "user" as const, content: request.prompt ?? "" }];

    const res = await requestUrl({
      url,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: this.config.model,
        messages,
        stream: false,
      }),
    });

    if (res.status !== 200) {
      throw new Error(`Ollama returned HTTP ${res.status}: ${res.text}`);
    }

    const data = res.json;
    const content = data.message?.content ?? "";

    if (request.sessionId && this.localSessions.has(request.sessionId)) {
      const sess = this.localSessions.get(request.sessionId)!;
      sess.updatedAt = Date.now();
      sess.messageCount = (sess.messageCount ?? 0) + 2;
      sess.preview = content.slice(0, 80);
    }

    return {
      sessionId: request.sessionId,
      content,
      role: "assistant",
      usage: data.prompt_eval_count !== undefined ? {
        inputTokens: data.prompt_eval_count,
        outputTokens: data.eval_count,
        totalTokens: (data.prompt_eval_count ?? 0) + (data.eval_count ?? 0),
      } : undefined,
    };
  }
}

/**
 * 4. AgentGatewayService: Unified manager dispatching to active gateway.
 */
export class AgentGatewayService {
  private hermesGateway: HermesAgentGateway;
  private directGateway: DirectAgentGateway;
  private ollamaGateway: OllamaAgentGateway;

  constructor(
    private settings: AgentGatewaySettings = DEFAULT_AGENT_GATEWAY_SETTINGS,
    private toolHandler?: IVaultToolHandler,
  ) {
    this.hermesGateway = new HermesAgentGateway(this.settings.hermes);
    this.directGateway = new DirectAgentGateway(this.settings.direct, this.toolHandler);
    this.ollamaGateway = new OllamaAgentGateway(this.settings.ollama);
  }

  setToolHandler(toolHandler: IVaultToolHandler): void {
    this.toolHandler = toolHandler;
    this.directGateway.setToolHandler(toolHandler);
  }

  updateSettings(settings: AgentGatewaySettings): void {
    this.settings = settings;
    this.hermesGateway.updateConfig(settings.hermes);
    this.directGateway.updateConfig(settings.direct);
    this.ollamaGateway.updateConfig(settings.ollama);
  }

  getMode(): AgentGatewayMode {
    return this.settings.mode;
  }

  setMode(mode: AgentGatewayMode): void {
    this.settings.mode = mode;
  }

  getActiveGateway(): IAethericAgentGateway {
    switch (this.settings.mode) {
      case "hermes":
        return this.hermesGateway;
      case "direct":
        return this.directGateway;
      case "ollama":
        return this.ollamaGateway;
      default:
        return this.hermesGateway;
    }
  }

  async getStatus(): Promise<"connected" | "connecting" | "offline"> {
    return this.getActiveGateway().getStatus();
  }

  async chat(request: AgentChatPayload): Promise<AgentChatResponse> {
    return this.getActiveGateway().chat(request);
  }

  async listSessions(): Promise<AgentSession[]> {
    return this.getActiveGateway().listSessions();
  }

  async createSession(title: string): Promise<AgentSession> {
    return this.getActiveGateway().createSession(title);
  }
}
