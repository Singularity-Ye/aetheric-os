# Aetheric OS · 松果天工台

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Obsidian](https://img.shields.io/badge/Obsidian-v1.5.0+-purple.svg)](https://obsidian.md)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.3+-blue.svg)](https://www.typescriptlang.org/)
[![Tests](https://img.shields.io/badge/Tests-18%2F18%20Passed-brightgreen.svg)]()

> 🌌 **Aetheric OS（松果天工台）** 是一套面向高阶思考者、创作者与全栈工程师的 **微内核知识操作系统与智能体协作工作台**。
> 它摆脱了传统笔记软件对机械文件列表的重度依赖，通过虚拟分类层、分帧渐进渲染引擎、三模态智能体统一网关与原生图谱 GPU 加速，将 Obsidian 进化为沉浸、敏捷且具备自主进化能力的知识工造圣地。

---

## ✨ 核心特性 (Key Features)

### 1. 微内核外壳与 9 大沙盒化子视域 (Microkernel Architecture)
- **纯粹路由外壳**：主外壳 `AethericShellView` 严格内聚为纯粹的导航路由与总线调度，业务视图彻底解耦；
- **毫秒级极速切页 (0ms Layout)**：告别任何引起 Chromium 重排的 CSS 动画过渡，页面瞬间就位；
- **物理 DOM 瞬时复用与正文优先**：切回长文时跳过重复 Markdown 解析，阅读滚动位置无损保留；右侧重型大纲 TOC 与出入双链采用分帧异步调度（`requestAnimationFrame`），操作丝滑跟手。

### 2. 虚拟分类与语义槽位 (Virtual Taxonomy & Zero-Hardcoding)
- **非侵入式路径架构**：彻底告别对特定中文或数字目录的强行绑定；
- **6 大标准语义槽位**：`inbox` (收集)、`knowledge` (长青知识)、`projects` (工程项目)、`lifestyle` (日常手札)、`attachments` (媒体图库)、`recycle` (安全回收站)；
- **启发式自动探测**：智能感知用户的现有 Vault 目录（如自动匹配 `Inbox/`、`Notes/` 或 PARA 结构），并支持在设置面板中一键自定义覆盖。

### 3. 三模态可插拔智能体网关 (Pluggable Agent Gateway / AGI)
统一解耦 AI 交互协议，打破环境依赖：
- 🟢 **公有云 API 直连 (Direct Cloud)**：开箱即用，支持 DeepSeek、OpenAI、Claude、Kimi 等标准兼容接口，只需填入 API Key 即可调用；
- 💻 **本地开源大模型 (Local Ollama)**：零网络外泄，直连本地 Ollama / LM Studio（如 `qwen2.5:7b`、`deepseek-r1:8b`）；
- ⚡ **Hermes 执事守护 (Full Agentic)**：接入全能本地守护进程，拥有文件治理、长期记忆与工具执行的完整权限。

### 4. 纯净聚焦图谱与 GPU 硬件加速 (Atlas with GPU Acceleration)
- **宽屏沉浸聚焦**：剔除右侧遮挡夹击，100% 视野呈现当前卷与上下文的引线图谱；
- **硬件加速防掉帧**：结合 CSS 严格布局隔离（`contain: layout size`）与独立 GPU 合成线程渲染，高密度节点拖拽始终保持 60 FPS 满血流畅度。

### 5. 媒体资产治理 (Asset & Image Governance)
- **无损 WebP 批量转码**：自动检测超阈值（默认 192 KB）的笨重 PNG/JPEG，后台无感转码；
- **双链引用实时改写**：自动更新全库关联笔记的 Markdown 链接，原图安全留存等待云端验签，绝不破坏用户历史数据。

---

## 🚀 快速入门 (Quick Start)

### 推荐：使用预置入门模板库 (Starter Vault)
1. 克隆或下载本项目；
2. 打开 Obsidian，点击 **“打开本地文件夹作为仓库” (Open folder as vault)**；
3. 选择仓库中的 `templates/starter-vault` 目录；
4. 进入设置启用 `Aetheric OS` 插件，点击罗盘图标即可畅享完整体验！
5. 详细入门步骤请参阅 [GETTING_STARTED.md](./GETTING_STARTED.md)。

---

## ⌨️ 核心功能快捷键 (Keymap)

| 组合键 | 调度动作 | 说明 |
| :--- | :--- | :--- |
| `Alt + Q` | **总览 (Overview)** | 今日节气与心流、知识健康热力图、研产交点小目标 |
| `Alt + W` | **林下书卷 (Navigation)** | 原生双栏阅读展厅、H1-H6 篇章大纲树跳读、同卷水平快速切篇 |
| `Alt + E` | **灵感与决策 (Inspiration)** | 碎片灵感卡片流、四象限决策卡、微信/网页剪藏归档 |
| `Alt + A` | **聚焦图谱 (Atlas)** | 原生聚焦图谱，纯净全景展示，GPU 硬件加速 |
| `Alt + S` | **任务工造 (Tasks)** | 批处理流水线、运维卡片与系统状态监控 |
| `Alt + D` | **采集矩阵 (Collection)** | 多平台数据采集矩阵与健康状态自检 |
| `Ctrl + P` | **命令面板** | 随时输入 `Open Aetheric OS` 激活或 `Restore Native UI` 灭火 |

---

## 🏗️ 本地开发与工程验证 (Development & Verification)

### 环境依赖
- Node.js 20+
- Obsidian 桌面客户端 (v1.5.0+)

### 构建打包
```bash
# 安装依赖
npm install

# 生产环境编译打包 (产物自动同步至开发测试库)
npm run build

# 运行全量 18 项工业级自动化契约测试
npm run test
```

### 自动化契约测试矩阵
本项目维护了 18 个独立的测试套件，全面覆盖以下关键安全红线：
- `test-agent-gateway.mjs`: 三模态 Agent 网关请求转换、会话管理与连通性自测
- `test-path-resolver.mjs`: 6 大语义槽位与启发式探测容错
- `test-image-governance-safety.mjs`: 图片只读压缩改写契约与回收站安全门
- `test-shell-performance.mjs`: 内存泄漏防范与 0ms 瞬间布局
- `test-workspace-keymap.mjs`: 物理 3×3 快捷键按键捕获与焦点防抢占
- `test-navigation-history.mjs`: 历史回溯栈与无损高度还原

---

## 🗺️ 架构演进与产品文档

- [AOS-19 开源模板化骨架与路径解耦规范](file:///C:/Users/Yhx06/Documents/Obsidian%20Vault/02_丹炉间（项目区）/松果天工台（Aetheric%20OS）/00_产品与架构/AOS-19_开源模板化骨架与路径解耦规范.md)
- [AOS-08 版本演化日志与 Agent 协同总簿](file:///C:/Users/Yhx06/Documents/Obsidian%20Vault/02_丹炉间（项目区）/松果天工台（Aetheric%20OS）/00_产品与架构/AOS-08_版本日志与Agent协.md)
- [Aetheric OS 快速上手指南](./GETTING_STARTED.md)

---

## 📜 开源协议 (License)

本项目采用 [MIT License](LICENSE) 开源协议。欢迎全球知识工作者共同维护、拓展与实践！
