# Aetheric OS · 新手快速起航指南 (Getting Started)

> 欢迎使用 **Aetheric OS（松果天工台）** —— 为高阶思考者、创作者与全栈开发者打造的微内核知识操作系统。

---

## 🛠️ 环境准备与安装 (Installation)

### 方式一：直接使用 Starter Vault 模板库体验 (推荐)
最快感受 Aetheric OS 威力的方式是直接打开自带的 Starter Vault：
1. 启动 Obsidian 桌面客户端；
2. 在仓库管理界面点击 **“打开本地文件夹作为仓库” (Open folder as vault)**；
3. 选择插件目录中的 `templates/starter-vault` 目录；
4. 开启第三方插件并点击左侧导航栏罗盘图标，即可开启全景外壳！

### 方式二：安装到已有 Obsidian 仓库 (Existing Vault)
若你想在现有的知识库中使用：
1. 将打包编译后的文件夹复制到现有仓库的插件目录：
   `<Your-Vault>/.obsidian/plugins/obsidian-scriptorium`
2. 确保包含以下核心产物文件：
   - `main.js`
   - `manifest.json`
   - `styles.css`
3. 打开 Obsidian -> 设置 -> 第三方插件 -> 启用 **`Aetheric OS`**。

---

## ⚙️ 核心设置向导 (Essential Configuration)

打开 Obsidian `设置 -> 松果天工台 · Aetheric OS 设置`：

### 1. 虚拟分类映射 (Virtual Taxonomy)
- Aetheric OS 默认采用启发式自动感知。无论你的目录叫 `Inbox` 还是 `00_松果池`，`Knowledge` 还是 `知识库`，系统都能自动识别；
- 如果你有特定的自定义目录偏好（例如 PARA 模型中的 `Projects/`），可以在设置面板的输入框中手动指定。

### 2. 配置 AI 智能体网关 (AI Agent Gateway)
在 **“3. 智能体统一网关”** 区域，根据你的本地/网络条件选择：
- **模式 A：公有云直连 (推荐，开箱即用)**
  - 选择 `公有云大模型直连`；
  - 填入你的 API Key（例如 DeepSeek 平台申请的 `sk-...`）；
  - 默认端点已预设为 `https://api.deepseek.com/v1`，默认模型为 `deepseek-chat`；
  - 点击 **“测试连通性”** 按钮，显示 🟢 即可在侧边栏无缝调用智能体协助推理与写作。
- **模式 B：本地开源大模型 (完全离线与隐私保护)**
  - 安装并启动 [Ollama](https://ollama.com/)；
  - 运行命令下载模型：`ollama run qwen2.5:7b` 或 `ollama run deepseek-r1:8b`；
  - 在天工台网关下拉框中选择 `本地开源大模型 (Ollama)`；
  - 服务端点默认为 `http://127.0.0.1:11434`，点击 **“测试连通性”** 即可连通。
- **模式 C：Hermes 执事常驻守护 (全能 Agent)**
  - 拥有本地文件读写、全网爬虫、多工具调度能力，适合高级工造工作流。

---

## 🧭 日常操作与核心视域 (Workspaces & Views)

天工台包含 9 大深度解耦的子视域，使用统一的左侧导航轨或全局快捷键随时唤出：

| 快捷键 | 视域模块 | 典型场景 |
| :--- | :--- | :--- |
| `Alt + Q` | **总览 (Overview)** | 查看今日节气与微心流、知识健康热力图、研产交点小目标 |
| `Alt + W` | **导航与展厅 (Navigation)** | 原生双栏/纯净阅读、H1-H6 篇章大纲树跳读、同卷水平快速切篇 |
| `Alt + E` | **灵感与决策 (Inspiration)** | 碎片灵感收集、四象限决策卡、微信/网页剪藏归档分流 |
| `Alt + A` | **聚焦图谱 (Atlas)** | 聚焦当前卷与笔记的 Local Graph，GPU 硬件加速顺滑缩放 |
| `Alt + S` | **任务工造 (Tasks)** | 执行系统级运维任务、批处理流水线与产物卡片管理 |
| `Alt + D` | **情报体检 (Collection)** | 多平台数据采集矩阵与健康状态自检 |
| `Ctrl + P` | **命令面板** | 随时输入 `Open Aetheric OS` 或 `Restore Native UI` 灭火 |

---

## 🎨 图片资产治理 (Image Governance)

还在为知识库被动辄十几兆的截屏和相机原图撑爆而烦恼吗？
- 天工台内置微内核级图片治理器；
- 自动识别大于阈值（默认 192 KB）的 PNG/JPEG，在后台完成 WebP 高效无损转码；
- 自动改写引用该图片的 Markdown 笔记，保持双链完整无损，原图保留直至用户确认，保障数据万无一失。
