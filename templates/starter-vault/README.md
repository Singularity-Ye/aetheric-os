# Aetheric OS · 社区入门模板库 (Starter Vault)

欢迎来到 **Aetheric OS（松果天工台）** 开源模板库！这是一个预先配置好语义分类结构与天工台工作台视域的即用型 Obsidian Vault。

---

## 🚀 30 秒快速上手 (Quick Start)

1. **在 Obsidian 中打开本目录**：
   - 打开 Obsidian 客户端，在 Vault 选择器中点击 **“打开本地文件夹作为仓库” (Open folder as vault)**；
   - 选择本 `starter-vault` 目录。
2. **启用天工台插件**：
   - 进入 `设置 -> 第三方插件 (Community Plugins)`；
   - 确保启用第三方插件支持，并勾选 **`Aetheric OS (Scriptorium)`**；
   - 点击左侧 Ribbon 栏的 **天工台罗盘图标**，或按下 `Ctrl+P` 输入 `Open Aetheric OS` 唤起全景外壳。
3. **配置你的 AI 执事网关 (Agent Gateway)**：
   - 进入 `设置 -> 松果天工台 · Aetheric OS 设置`；
   - 在 **“3. 智能体统一网关”** 中选择你的工作模式：
     - **公有云 API 直连**：填入你的 DeepSeek / OpenAI API Key（默认即为 DeepSeek 推理模型）；
     - **本地开源大模型**：确保本地运行了 Ollama（`ollama run qwen2.5:7b`），开箱即连；
     - **Hermes 执事守护**：连接本机全能 Agent 服务。
   - 点击 **“测试连通性”** 按钮验证健康状态！

---

## 📂 语义分类与目录结构 (Virtual Taxonomy)

天工台内置虚拟路径映射器（PathResolver），不需要您适应生硬的文件夹命名：

| 槽位 (Slot) | 默认目录 | 作用说明 |
| :--- | :--- | :--- |
| **`inbox`** | `00_Inbox/` | 碎片灵感、剪藏、待办与微信/网页快照暂存入口 |
| **`knowledge`** | `01_Knowledge/` | 长青笔记、学术研讨、体系化知识卡片 |
| **`projects`** | `02_Projects/` | 正在进行的工程研发、产品架构与版本迭代日志 |
| **`lifestyle`** | `03_Journal/` | 每日手札、生活痕迹、探店与随笔 |
| **`attachments`** | `04_Attachments/` | 媒体图片、PDF 与附件（天工台自动支持 WebP 无损压缩治理） |
| **`recycle`** | `.trash/` | 安全回收站缓冲层，杜绝知识误删 |

若您有自己的目录偏好（如标准 PARA 模型），可随时在设置面板中自定义槽位映射，或直接留空交由系统启发式探测。

---

## ⌨️ 常用快捷键 (Keymap)

- `Alt + Q`: 打开工作台总览 (Overview)
- `Alt + W`: 唤起篇章导航与原生阅读展厅 (Navigation)
- `Alt + E`: 灵感收集与决策流 (Inspiration)
- `Alt + A`: 原生聚焦知识图谱 (Atlas)
- `Alt + S`: 任务与工造中心 (Tasks)
- `Alt + D`: 采集与情报体检 (Collection)
- `Ctrl + Shift + P` (或点击右下角胶囊): 呼出智能体问答侧边栏 (Agent Dock)
