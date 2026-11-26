import { App, Modal } from "obsidian";
import type {
  BilibiliCaptureProfile,
  BilibiliCollectionExpandResult,
} from "../../HamasxiangAdapter";
import { AosUI } from "../../ui/AosUI";

export interface BilibiliCollectionConfirmPayload {
  urls: string[];
  captureProfile: BilibiliCaptureProfile;
  includeAiSummary: boolean;
  collectionTitle: string;
}

export const BILIBILI_PROFILE_PRESETS: Array<{
  id: BilibiliCaptureProfile;
  label: string;
  desc: string;
}> = [
  { id: "standard", label: "标准 · 纯字幕", desc: "按气口与语义分段聚合，极速最轻" },
  { id: "first_frame", label: "攻略 · 首帧总览", desc: "语义分段 + 额外抽取第 1 秒高清帧" },
  { id: "course_visual", label: "课程 · 图文抽帧", desc: "段尾抽高清帧 + dHash 去重压 WebP 嵌图" },
];

export function renderBilibiliProfileSelector(
  parent: HTMLElement,
  activeProfile: BilibiliCaptureProfile,
  onSelect: (profile: BilibiliCaptureProfile) => void,
): void {
  const wrap = parent.createDiv({ cls: "aos-ingest-preset-block" });
  wrap.createDiv({ cls: "aos-ingest-preset-label", text: "B 站采集模式预设：" });
  const row = wrap.createDiv({ cls: "aos-ingest-preset-row" });
  const buttons = new Map<BilibiliCaptureProfile, HTMLButtonElement>();
  const hint = wrap.createDiv({ cls: "aos-ingest-preset-hint" });

  const syncVisuals = (current: BilibiliCaptureProfile): void => {
    for (const preset of BILIBILI_PROFILE_PRESETS) {
      const btn = buttons.get(preset.id);
      if (btn) btn.classList.toggle("is-active", preset.id === current);
      if (preset.id === current) hint.setText(preset.desc);
    }
  };

  for (const preset of BILIBILI_PROFILE_PRESETS) {
    const btn = row.createEl("button", {
      cls: `aos-ingest-preset-btn ${preset.id === activeProfile ? "is-active" : ""}`.trim(),
      text: preset.label,
      attr: { type: "button", title: preset.desc },
    });
    btn.addEventListener("click", () => {
      onSelect(preset.id);
      syncVisuals(preset.id);
    });
    buttons.set(preset.id, btn);
  }
  syncVisuals(activeProfile);
}

export class BilibiliCollectionModal extends Modal {
  private selectedIndices = new Set<number>();
  private captureProfile: BilibiliCaptureProfile;
  private includeAiSummary: boolean;
  private submitting = false;

  constructor(
    app: App,
    private collection: BilibiliCollectionExpandResult,
    initialProfile: BilibiliCaptureProfile,
    initialAiSummary: boolean,
    private onConfirm: (payload: BilibiliCollectionConfirmPayload) => Promise<void>,
  ) {
    super(app);
    this.captureProfile = initialProfile;
    this.includeAiSummary = initialAiSummary;
    this.collection.items.forEach((_, idx) => this.selectedIndices.add(idx));
  }

  onOpen(): void {
    const { contentEl } = this;
    this.modalEl.addClass("aos-bili-collection-dialog");
    contentEl.empty();
    contentEl.addClass("aos-bili-collection-modal");

    const items = this.collection.items ?? [];
    const kindLabel = this.collection.kind === "ugc_season" ? "合集专题" : "分 P 系列";

    const header = contentEl.createDiv({ cls: "aos-bili-modal-header" });
    header.createEl("h2", { text: `B 站${kindLabel} · 选集入队` });
    header.createDiv({
      cls: "aos-bili-modal-subtitle",
      text: `${this.collection.title || "未命名合集"} · 共 ${items.length} 集`,
    });

    const toolbar = contentEl.createDiv({ cls: "aos-bili-modal-toolbar" });
    const quickBtns = toolbar.createDiv({ cls: "aos-bili-modal-quick" });
    const rangeWrap = toolbar.createDiv({ cls: "aos-bili-modal-range" });
    const fromInput = rangeWrap.createEl("input", {
      cls: "aos-bili-range-input",
      attr: { type: "number", min: "1", max: String(Math.max(1, items.length)), value: "1" },
    });
    rangeWrap.createSpan({ text: "至" });
    const toInput = rangeWrap.createEl("input", {
      cls: "aos-bili-range-input",
      attr: {
        type: "number",
        min: "1",
        max: String(Math.max(1, items.length)),
        value: String(Math.min(10, Math.max(1, items.length))),
      },
    });
    const applyRangeBtn = AosUI.workbenchButton(rangeWrap, {
      label: "仅选区间",
      tone: "quiet",
      onClick: () => {
        const a = Math.max(1, Math.min(items.length, Number(fromInput.value) || 1));
        const b = Math.max(a, Math.min(items.length, Number(toInput.value) || items.length));
        this.selectedIndices.clear();
        for (let i = a - 1; i < b; i += 1) this.selectedIndices.add(i);
        syncListVisuals();
      },
    });
    applyRangeBtn.setAttr("type", "button");

    const listEl = contentEl.createDiv({ cls: "aos-bili-episode-list" });
    const checkboxes: HTMLInputElement[] = [];

    const optionsBox = contentEl.createDiv({ cls: "aos-ingest-adv-box" });
    renderBilibiliProfileSelector(optionsBox, this.captureProfile, profile => {
      this.captureProfile = profile;
    });
    const aiLabel = optionsBox.createEl("label", { cls: "aos-ingest-checkbox-row" });
    const aiCheck = aiLabel.createEl("input", { attr: { type: "checkbox" } });
    aiCheck.checked = this.includeAiSummary;
    aiLabel.createSpan({ text: "附加本地 AI 简要概述（建议课程直写保持关闭）" });
    aiCheck.addEventListener("change", () => {
      this.includeAiSummary = aiCheck.checked;
    });

    const footer = contentEl.createDiv({ cls: "aos-bili-modal-footer" });
    const countLabel = footer.createSpan({ cls: "aos-bili-modal-count" });
    const footerActions = footer.createDiv({ cls: "aos-bili-modal-actions" });

    AosUI.workbenchButton(footerActions, {
      label: "取消",
      tone: "quiet",
      onClick: () => this.close(),
    });
    const confirmBtn = AosUI.workbenchButton(footerActions, {
      label: "加入采集队列",
      icon: "send",
      tone: "primary",
      onClick: async () => {
        if (this.submitting || this.selectedIndices.size === 0) return;
        this.submitting = true;
        confirmBtn.disabled = true;
        const selectedUrls = [...this.selectedIndices]
          .sort((a, b) => a - b)
          .map(idx => items[idx]?.url)
          .filter((u): u is string => Boolean(u));
        try {
          await this.onConfirm({
            urls: selectedUrls,
            captureProfile: this.captureProfile,
            includeAiSummary: this.includeAiSummary,
            collectionTitle: this.collection.title || "B站合集",
          });
          this.close();
        } finally {
          if (confirmBtn.isConnected) confirmBtn.disabled = false;
          this.submitting = false;
        }
      },
    });

    const syncListVisuals = (): void => {
      checkboxes.forEach((cb, idx) => {
        cb.checked = this.selectedIndices.has(idx);
      });
      const count = this.selectedIndices.size;
      countLabel.setText(`已选 ${count} / ${items.length} 集`);
      confirmBtn.disabled = count === 0;
      const lbl = confirmBtn.querySelector(".aos-workbench-action-label");
      if (lbl) lbl.textContent = count > 0 ? `将所选 ${count} 集加入队列` : "请先勾选剧集";
    };

    AosUI.workbenchButton(quickBtns, {
      label: "全选",
      tone: "quiet",
      onClick: () => {
        items.forEach((_, idx) => this.selectedIndices.add(idx));
        syncListVisuals();
      },
    });
    AosUI.workbenchButton(quickBtns, {
      label: "清空",
      tone: "quiet",
      onClick: () => {
        this.selectedIndices.clear();
        syncListVisuals();
      },
    });
    AosUI.workbenchButton(quickBtns, {
      label: "反选",
      tone: "quiet",
      onClick: () => {
        items.forEach((_, idx) => {
          if (this.selectedIndices.has(idx)) this.selectedIndices.delete(idx);
          else this.selectedIndices.add(idx);
        });
        syncListVisuals();
      },
    });

    items.forEach((ep, idx) => {
      const row = listEl.createEl("label", { cls: "aos-bili-episode-row" });
      const cb = row.createEl("input", { attr: { type: "checkbox" } });
      cb.checked = this.selectedIndices.has(idx);
      checkboxes.push(cb);
      cb.addEventListener("change", () => {
        if (cb.checked) this.selectedIndices.add(idx);
        else this.selectedIndices.delete(idx);
        syncListVisuals();
      });
      const numLabel = this.collection.kind === "multi_part" ? `P${ep.page}` : `${idx + 1}`;
      row.createSpan({ cls: "aos-bili-episode-num", text: numLabel });
      row.createSpan({ cls: "aos-bili-episode-title", text: ep.title || ep.url });
    });

    syncListVisuals();
  }
}
