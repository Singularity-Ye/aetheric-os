import { App, Notice } from "obsidian";

export class CompatAdapter {
  static getObsidianVersion(app: App): string {
    return (app as any).apiVersion || "unknown";
  }

  static reloadObsidianWindow(app: App): void {
    const commands = (app as any).commands;
    if (commands && typeof commands.executeCommandById === "function") {
      try {
        commands.executeCommandById("app:reload");
        return;
      } catch (e) {
        console.error("[CompatAdapter] Failed to execute app:reload", e);
      }
    }
    new Notice("无法自动重载窗口，请使用 Ctrl+R 手动重载。");
  }

  static toggleDevTools(app: App): boolean {
    const req = typeof window !== "undefined" && (window as any).require ? (window as any).require : null;
    if (typeof req === "function") {
      // 1. Try @electron/remote (standard across Obsidian Desktop plugins)
      try {
        const remote = req("@electron/remote");
        const win = remote?.getCurrentWindow?.();
        if (win?.webContents) {
          if (win.webContents.isDevToolsOpened()) {
            win.webContents.closeDevTools();
          } else {
            win.webContents.openDevTools();
          }
          return true;
        }
      } catch (e) {
        // Fall through to next method
      }

      // 2. Try electron.remote
      try {
        const electron = req("electron");
        const win = electron?.remote?.getCurrentWindow?.();
        if (win?.webContents) {
          if (win.webContents.isDevToolsOpened()) {
            win.webContents.closeDevTools();
          } else {
            win.webContents.openDevTools();
          }
          return true;
        }
      } catch (e) {
        // Fall through to next method
      }

      // 3. Try ipcRenderer
      try {
        const electron = req("electron");
        if (electron?.ipcRenderer) {
          electron.ipcRenderer.send("window-toggle-devtools");
        }
      } catch {}
    }

    // 4. Try internal window webContents if available
    try {
      const win = (app as any).workspace?.win || (app as any).win;
      if (win?.webContents?.toggleDevTools) {
        win.webContents.toggleDevTools();
        return true;
      }
    } catch {}

    // 5. Fallback notice
    new Notice("已尝试唤出控制台。若无反应，请使用系统原生快捷键 Ctrl + Shift + I。");
    return false;
  }

  static safeSetGraphFile(graphView: any, file: any): void {
    if (graphView && typeof graphView.setFile === "function") {
      try {
        graphView.setFile(file);
      } catch (e) {
        console.error("[CompatAdapter] Failed to setFile on GraphView", e);
      }
    }
  }

  static async safeSetGraphState(graphView: any, state: any): Promise<void> {
    if (graphView && typeof graphView.setState === "function") {
      try {
        await graphView.setState(state, { history: false });
      } catch (e) {
        console.error("[CompatAdapter] Failed to setState on GraphView", e);
      }
    }
  }

  static safeGetGraphState(graphView: any): any {
    if (graphView && typeof graphView.getState === "function") {
      try {
        return graphView.getState();
      } catch (e) {
        console.error("[CompatAdapter] Failed to getState on GraphView", e);
      }
    }
    return null;
  }

  static safeApplyGraphSearch(graphView: any, searchQuery: string, showTags: boolean): void {
    const engine = graphView?.dataEngine;
    if (
      !engine
      || typeof engine.setOptions !== "function"
      || !engine.requestUpdateSearch
      || typeof engine.requestUpdateSearch.run !== "function"
    ) {
      throw new Error("Embedded graph search engine is unavailable");
    }

    try {
      engine.setOptions({
        search: searchQuery,
        showTags: showTags,
      });
      engine.requestUpdateSearch.run();
    } catch (e) {
      throw new Error(`Failed to apply search options: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
