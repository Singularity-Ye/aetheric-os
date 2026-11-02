import { App, normalizePath, TFile } from "obsidian";
import type { PathResolver } from "../PathResolver";

export interface VaultToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
}

export interface IVaultToolHandler {
  getTools(): VaultToolDefinition[];
  executeTool(name: string, args: Record<string, unknown>): Promise<string>;
}

export class VaultToolHandler implements IVaultToolHandler {
  constructor(
    private app: App,
    private pathResolver?: PathResolver,
  ) {}

  getTools(): VaultToolDefinition[] {
    return [
      {
        type: "function",
        function: {
          name: "search_vault",
          description: "在知识库中检索笔记。支持按文件名、标题或关键词检索相关的笔记列表。",
          parameters: {
            type: "object",
            properties: {
              query: {
                type: "string",
                description: "搜索关键词或笔记名称",
              },
              limit: {
                type: "number",
                description: "返回的最大笔记数量，默认为 5",
              },
            },
            required: ["query"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "read_note",
          description: "读取指定笔记的完整 Markdown 正文内容。",
          parameters: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "笔记的路径或文件名（如 '00_Inbox/Welcome.md' 或 'Welcome'）",
              },
            },
            required: ["path"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "create_note",
          description: "在知识库中创建一篇新的 Markdown 笔记。",
          parameters: {
            type: "object",
            properties: {
              title: {
                type: "string",
                description: "新笔记的文件标题（不含 .md 后缀）",
              },
              content: {
                type: "string",
                description: "笔记的 Markdown 正文内容",
              },
              slot: {
                type: "string",
                description: "可选存放的语义槽位：inbox, knowledge, projects, lifestyle，默认为 inbox",
              },
            },
            required: ["title", "content"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "list_recent_notes",
          description: "获取最近修改过的 Markdown 笔记列表。",
          parameters: {
            type: "object",
            properties: {
              limit: {
                type: "number",
                description: "返回的笔记条数，默认为 5",
              },
            },
          },
        },
      },
    ];
  }

  async executeTool(name: string, args: Record<string, unknown>): Promise<string> {
    try {
      switch (name) {
        case "search_vault": {
          const query = String(args.query || "").trim().toLowerCase();
          const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20);
          if (!query) return JSON.stringify({ error: "Query parameter cannot be empty" });

          const files = this.app.vault.getMarkdownFiles();
          const matches = files
            .filter(f => f.path.toLowerCase().includes(query) || f.basename.toLowerCase().includes(query))
            .slice(0, limit)
            .map(f => ({
              path: f.path,
              basename: f.basename,
              modified: f.stat.mtime,
            }));

          return JSON.stringify({ count: matches.length, matches });
        }

        case "read_note": {
          let reqPath = String(args.path || "").trim();
          if (!reqPath) return JSON.stringify({ error: "Path parameter cannot be empty" });
          if (!reqPath.endsWith(".md")) reqPath = `${reqPath}.md`;

          let file = this.app.vault.getAbstractFileByPath(normalizePath(reqPath));
          if (!file || !(file instanceof TFile)) {
            // Try fuzzy match by basename
            const base = reqPath.replace(/\.md$/, "");
            const found = this.app.vault.getMarkdownFiles().find(f => f.basename === base);
            if (found) file = found;
          }

          if (!file || !(file instanceof TFile)) {
            return JSON.stringify({ error: `Note not found at path: ${reqPath}` });
          }

          const content = await this.app.vault.read(file);
          // Limit length to avoid blowing LLM context window
          const truncated = content.length > 8000 ? `${content.slice(0, 8000)}\n\n[... 内容过长已截断 ...]` : content;
          return JSON.stringify({ path: file.path, content: truncated });
        }

        case "create_note": {
          const title = String(args.title || "").trim().replace(/[\\/:*?"<>|]/g, "_");
          const content = String(args.content || "");
          const slot = (String(args.slot || "inbox").toLowerCase()) as any;

          if (!title) return JSON.stringify({ error: "Title parameter cannot be empty" });

          let folderPath = "";
          if (this.pathResolver) {
            folderPath = this.pathResolver.getSlotPath(slot || "inbox");
          } else {
            folderPath = "00_Inbox";
          }

          const targetPath = normalizePath(`${folderPath}/${title}.md`);
          const existing = this.app.vault.getAbstractFileByPath(targetPath);
          if (existing) {
            return JSON.stringify({ error: `A note with title already exists at: ${targetPath}` });
          }

          const file = await this.app.vault.create(targetPath, content);
          return JSON.stringify({ success: true, path: file.path, message: `Note created at ${file.path}` });
        }

        case "list_recent_notes": {
          const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20);
          const files = this.app.vault.getMarkdownFiles()
            .sort((a, b) => b.stat.mtime - a.stat.mtime)
            .slice(0, limit)
            .map(f => ({
              path: f.path,
              basename: f.basename,
              modified: f.stat.mtime,
            }));

          return JSON.stringify({ count: files.length, recent: files });
        }

        default:
          return JSON.stringify({ error: `Unknown tool name: ${name}` });
      }
    } catch (err: any) {
      return JSON.stringify({ error: `Tool execution failed: ${err?.message || String(err)}` });
    }
  }
}
