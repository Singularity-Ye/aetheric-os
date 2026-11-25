# 松果天工台 (obsidian-scriptorium / Aetheric OS) · 子仓工程与 UI 统一宪章

> 📜 **定位**：本文件为 `obsidian-scriptorium` 子仓的局部强制规范，与工作区根目录 `AGENTS.md` 协同生效。凡在本项目内新增页面、弹窗、卡片或修改 CSS，必须无条件遵从本规范，严禁“另起炉灶自造一套界面风格”。

---

## 一、 UI 统一铁律：优先 `AosUI`，严禁手搓散装控件

工作台全部视觉原语集中在 `src/aetheric/ui/AosUI.ts`、`src/styles/tokens.css` 与 `src/styles/shell.css`。**写 UI 之前必须先读 `AosUI.ts` 的现有签名**。

| UI 元素 | 唯一推荐 API | 标准 CSS 类名 | 严禁行为 |
| :--- | :--- | :--- | :--- |
| 卡片 / 容器区块 | `AosUI.panel(parent, opts)` | `.aos-panel` | 手造带圆角阴影的新容器类 |
| 指标卡 (KPI) | `AosUI.metric(parent, label, val, detail)` | `.aos-metric-card` | 手写三行 span 拼数字卡 |
| 操作按钮 | `AosUI.workbenchButton(parent, opts)` | `.aos-workbench-action` (`is-primary` / `is-quiet` / `is-danger`) | 在页面里手写 `createEl("button")` 拼图标文字，或造 `.aos-xxx-btn` |
| 分段切换栏 | `AosUI.segmentedControl(parent, opts)` | `.aos-hermes-tabs` | 自己拼一组互斥 tab 按钮 |
| 进度条 / 多段分布条 | `AosUI.progressBar(parent, opts)` | `.aos-progress-track` / `.aos-progress-fill` | 每个页面重写 `.xxx-progress-track` |
| 轻量标签 / 状态徽标 | `AosUI.badge(parent, opts)` / `AosUI.chip(parent, opts)` | `.aos-badge` / `.aos-chip` | 用实心高饱和渐变色块做大胶囊 |
| 空态提示 | `AosUI.empty(parent, text)` / `AosUI.emptyState(parent, text)` | `.aos-atlas-empty` / `.aos-empty-state` | 各自写不同居中灰字样式 |
| 搜索胶囊 | `AosUI.searchCapsule(parent, opts)` | `.aos-hermes-search-wrap` | 手写裸 `<input>` 搜索框 |

### 缺失原语的处理流程
若确实出现 `AosUI` 尚未覆盖的新基础原语（如通用滑块、可折叠区、统一表格）：
1. **先在 `src/aetheric/ui/AosUI.ts` 与 `src/styles/shell.css` 沉淀为标准原语**；
2. 再在业务页面调用，禁止在单页 `.ts` / `.css` 中私有堆砌。

---

## 二、 视觉美学与 Design Tokens 红线

1. **暖米纸克制手账风**：
   - 底色与卡片使用 `--aos-ivory` / `--aos-paper` / `--aos-surface` / `--aos-surface-muted`。
   - 边框与交互反馈依赖 `--aos-border` / `--aos-border-strong` 与 `--aos-gold-soft` 浅金晕染，**禁止高饱和实心纯色或大面积 `linear-gradient(...)` 抢戏按钮**。
2. **颜色必须走 CSS Tokens**：
   - 所有色值、圆角、字号、间距、动效曲线必须引用 `src/styles/tokens.css` 中的 `--aos-*` 变量。
   - **新建或受管模块 CSS（见 `scratch/test-ui-system-contract.mjs`）严禁硬编码 `#xxxxxx` 十六进制色值**。
3. **CSS 模块注册**：
   - 新增模块 CSS 后必须在 `esbuild.config.mjs` 的 `aethericStyleSources` 显式登记，否则打包 `styles.css` 不会生效。

---

## 三、 架构分层与开源解耦规范

1. **纯策略层 (`*Policy.ts`)**：不直接依赖 Obsidian 运行时 UI，所有核心规则/过滤/布局算法放进纯函数并配合 `scratch/test-*.mjs` 契约测试覆盖。
2. **外壳瘦身**：`AethericShellView.ts` 仅作外壳总装与生命周期宿主；页面懒加载与统一清理交由 `ShellPageCoordinator.ts`，禁止把具体页面业务逻辑塞回 Shell。
3. **服务职责分离**：长链路服务（如 `ImageGovernanceService.ts`）须拆离独立子职责（类型定义、本地引用改写/编码、云端同步/登记聚合），保持对外门面稳定。
4. **开源与个人色彩隔离**：带有特定 Vault 目录、特定笔记命名习惯、特定考试/兴趣预设的内容，必须封装进可配置 Profile（如 `StudyProfileConfig`）或可开关/隐藏的一等模块中，保证他人克隆插件后开箱可用、可隐藏、可替换。

---

## 四、 改完即验

每次改动 UI、Shell 或服务边界后，必须完整通过：
```powershell
npm run build; npm test
```
其中 `scratch/test-ui-system-contract.mjs` 会自动守卫 `AosUI` 规范、Tokens 纯净度与受管样式红线。
