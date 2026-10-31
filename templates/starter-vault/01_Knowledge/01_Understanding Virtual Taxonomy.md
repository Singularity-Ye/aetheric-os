---
title: Understanding Virtual Taxonomy
tags:
  - Knowledge
  - Architecture
  - Taxonomy
created: 2026-10-31 12:10:00
---

# 虚拟分类系统 (Virtual Taxonomy)

传统知识库往往要求用户严格遵从某一套生硬的目录规则（如强制使用 `00_Inbox` 或 `10_Projects`）。一旦用户习惯了自身的 PARA 体系或扁平分类，强行迁移就会产生巨大的阻力和心智负担。

Aetheric OS 提出了 **“语义槽位映射 (Semantic Slots)”** 机制：

```text
┌────────────────────────────────────────────────────────┐
│             Aetheric OS 语义解析器 (PathResolver)       │
├─────────────────┬──────────────────────────────────────┤
│ 抽象语义槽位    │ 社区默认候选 / 自动启发式推断匹配   │
├─────────────────┼──────────────────────────────────────┤
│ • inbox         │ Inbox, 00_Inbox, 收件箱, 00_松果池   │
│ • knowledge     │ Knowledge, 01_Knowledge, 知识库, Wiki│
│ • projects      │ Projects, 02_Projects, 项目区        │
│ • lifestyle     │ Journal, 03_Journal, Daily, 生活区   │
│ • attachments   │ Attachments, 04_Attachments, assets  │
│ • recycle       │ .trash, Trash, 回收站, 00_残卷回收站 │
└─────────────────┴──────────────────────────────────────┘
```

## 灵活性与容错性
- **零目录启动**：在完全平铺的空白库中，系统优雅降级至根目录，并在设置面板提供一键标准化向导；
- **即时生效**：只要在设置面板修改映射，系统内所有总览流、灵感收集器与导航树瞬间刷新，无需重启 Obsidian。

相关指引：[[Welcome to Aetheric OS]]
