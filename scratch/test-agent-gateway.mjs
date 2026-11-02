import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";

function compileModule(filePath) {
  const source = fs.readFileSync(filePath, "utf8");
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
}

const mockObsidian = {
  requestUrl: async (opts) => {
    if (opts.url.includes("/models")) {
      return { status: 200, json: { data: [{ id: "deepseek-chat" }] } };
    }
    if (opts.url.includes("/chat/completions")) {
      return {
        status: 200,
        json: {
          choices: [{ message: { role: "assistant", content: "你好，我是 Direct API 助手" } }],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        },
      };
    }
    if (opts.url.includes("/api/tags")) {
      return { status: 200, json: { models: [{ name: "qwen2.5:7b" }] } };
    }
    if (opts.url.includes("/api/chat")) {
      return {
        status: 200,
        json: {
          message: { role: "assistant", content: "你好，我是本地 Ollama 助手" },
          prompt_eval_count: 8,
          eval_count: 16,
        },
      };
    }
    return { status: 404, text: "Not found" };
  },
};

class MockHermesClient {
  constructor(apiKey, baseUrl) {
    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.online = true;
  }
  async isOnline() { return this.online; }
  async checkHealth() { return { online: this.online, sessionCount: 2, model: "gpt-5.6-luna" }; }
  async listSessions() {
    return [
      { id: "sess_01", title: "架构方案研讨", last_active: Date.now(), message_count: 4, preview: "AOS-19 开源演进..." },
    ];
  }
  async createSession(title = "新会话") {
    return { id: `sess_${Date.now()}`, title, started_at: Date.now(), message_count: 0 };
  }
  async sendMessage(sessionId, message) {
    return {
      session_id: sessionId,
      message: { role: "assistant", content: `收到：${message}。Hermes 执事已就绪。` },
      usage: { input_tokens: 15, output_tokens: 25, total_tokens: 40 },
    };
  }
}

const gatewayCompiled = compileModule("src/aetheric/gateway/AgentGateway.ts");
const gatewayMod = { exports: {} };

const requireStub = name => {
  if (name === "obsidian") return mockObsidian;
  if (name.includes("HermesClient")) return { HermesClient: MockHermesClient };
  if (name === "path" || name === "fs") return { join: (...args) => args.join("/"), existsSync: () => false };
  throw new Error(`Unexpected import: ${name}`);
};

new Function("module", "exports", "require", gatewayCompiled)(gatewayMod, gatewayMod.exports, requireStub);

const {
  DEFAULT_AGENT_GATEWAY_SETTINGS,
  AgentGatewayService,
  HermesAgentGateway,
  DirectAgentGateway,
  OllamaAgentGateway,
} = gatewayMod.exports;

// 1. Verify Default Settings
assert.equal(DEFAULT_AGENT_GATEWAY_SETTINGS.mode, "hermes");
assert.equal(DEFAULT_AGENT_GATEWAY_SETTINGS.hermes.baseUrl, "http://127.0.0.1:8642");
assert.equal(DEFAULT_AGENT_GATEWAY_SETTINGS.direct.model, "deepseek-chat");
assert.equal(DEFAULT_AGENT_GATEWAY_SETTINGS.ollama.model, "qwen2.5:7b");

// 2. Initialize AgentGatewayService and verify Hermes default mode
const service = new AgentGatewayService();
assert.equal(service.getMode(), "hermes");
const activeGateway = service.getActiveGateway();
assert.equal(activeGateway.id, "hermes");

// 3. Test Hermes Gateway Operations
{
  const status = await service.getStatus();
  assert.equal(status, "connected");

  const sessions = await service.listSessions();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].id, "sess_01");
  assert.equal(sessions[0].title, "架构方案研讨");

  const newSession = await service.createSession("灵感萃取");
  assert.ok(newSession.id.startsWith("sess_"));
  assert.equal(newSession.title, "灵感萃取");

  const chatRes = await service.chat({
    sessionId: newSession.id,
    prompt: "开始整理今日灵感",
    messages: [],
  });
  assert.equal(chatRes.sessionId, newSession.id);
  assert.match(chatRes.content, /收到：开始整理今日灵感/);
  assert.equal(chatRes.usage.totalTokens, 40);
}

// 4. Test Switching to Direct Cloud API Gateway
{
  service.setMode("direct");
  assert.equal(service.getMode(), "direct");
  const directGw = service.getActiveGateway();
  assert.equal(directGw.id, "direct");

  // Offline when no apiKey
  service.updateSettings({
    ...DEFAULT_AGENT_GATEWAY_SETTINGS,
    mode: "direct",
    direct: { baseUrl: "https://api.deepseek.com/v1", apiKey: "", model: "deepseek-chat" },
  });
  assert.equal(await service.getStatus(), "offline");

  // Connected when apiKey provided and ping succeeds
  service.updateSettings({
    ...DEFAULT_AGENT_GATEWAY_SETTINGS,
    mode: "direct",
    direct: { baseUrl: "https://api.deepseek.com/v1", apiKey: "sk-test-valid", model: "deepseek-chat" },
  });
  assert.equal(await service.getStatus(), "connected");

  const directSession = await service.createSession("代码重构讨论");
  assert.equal(directSession.title, "代码重构讨论");

  const chatRes = await service.chat({
    sessionId: directSession.id,
    prompt: "解耦方案如何？",
    messages: [{ role: "user", content: "解耦方案如何？" }],
  });
  assert.equal(chatRes.role, "assistant");
  assert.equal(chatRes.content, "你好，我是 Direct API 助手");
  assert.equal(chatRes.usage.totalTokens, 30);

  const directSessions = await service.listSessions();
  assert.equal(directSessions.length, 1);
  assert.equal(directSessions[0].id, directSession.id);
}

// 5. Test Switching to Ollama Gateway
{
  service.setMode("ollama");
  assert.equal(service.getMode(), "ollama");
  const ollamaGw = service.getActiveGateway();
  assert.equal(ollamaGw.id, "ollama");

  assert.equal(await service.getStatus(), "connected");

  const ollamaSession = await service.createSession("本地推理");
  assert.equal(ollamaSession.title, "本地推理");

  const chatRes = await service.chat({
    sessionId: ollamaSession.id,
    prompt: "本地模型运行正常吗？",
    messages: [{ role: "user", content: "本地模型运行正常吗？" }],
  });
  assert.equal(chatRes.content, "你好，我是本地 Ollama 助手");
  assert.equal(chatRes.usage.totalTokens, 24);
}

// 6. Test Vault Tool Calling in DirectAgentGateway
{
  service.setMode("direct");
  let toolExecuted = false;
  const mockToolHandler = {
    getTools: () => [{
      type: "function",
      function: {
        name: "search_vault",
        description: "搜索笔记",
        parameters: { type: "object", properties: { query: { type: "string" } } },
      },
    }],
    executeTool: async (name, args) => {
      if (name === "search_vault") {
        toolExecuted = true;
        return JSON.stringify({ matches: [{ path: "01_Knowledge/Aetheric.md" }] });
      }
      return JSON.stringify({ error: "unknown" });
    },
  };

  service.setToolHandler(mockToolHandler);

  let callCount = 0;
  mockObsidian.requestUrl = async (opts) => {
    if (opts.url.includes("/chat/completions")) {
      callCount++;
      if (callCount === 1) {
        return {
          status: 200,
          json: {
            choices: [{
              message: {
                role: "assistant",
                content: "",
                tool_calls: [{
                  id: "call_abc",
                  type: "function",
                  function: { name: "search_vault", arguments: JSON.stringify({ query: "Aetheric" }) },
                }],
              },
            }],
          },
        };
      } else {
        return {
          status: 200,
          json: {
            choices: [{
              message: {
                role: "assistant",
                content: "已帮您找到相关笔记：01_Knowledge/Aetheric.md",
              },
            }],
            usage: { total_tokens: 45 },
          },
        };
      }
    }
    return { status: 200, json: {} };
  };

  const res = await service.chat({ prompt: "帮我搜搜天工台笔记", messages: [] });
  assert.equal(toolExecuted, true, "Local vault tool must be executed when requested by model");
  assert.equal(callCount, 2, "Must perform follow-up call with tool output");
  assert.match(res.content, /01_Knowledge\/Aetheric\.md/);
}

console.log("Agent Gateway Interface contract: passed");
