import type { AethericModule } from "./types";

interface SavedModuleScrollState {
  slotTop: number;
  slotLeft: number;
  inner: Array<{ selector: string; top: number }>;
}

const INNER_SCROLL_SELECTORS = [
  ".aos-qbank-list",
  ".aos-schedule-sidebar",
  ".aos-schedule-detail",
  ".aos-hermes-messages",
  ".aos-intel-list",
] as const;

/**
 * Manages Keep-Alive DOM host slots inside `.aos-main-pane`, dirty tracking,
 * and per-module outer/inner scroll restoration across module switches.
 */
export class ModuleSlotManager {
  private slots = new Map<AethericModule, HTMLDivElement>();
  private mounted = new Set<AethericModule>();
  private dirty = new Set<AethericModule>();
  private scrollState = new Map<AethericModule, SavedModuleScrollState>();
  private activeModule: AethericModule | null = null;

  reset(): void {
    this.slots.clear();
    this.mounted.clear();
    this.dirty.clear();
    this.scrollState.clear();
    this.activeModule = null;
  }

  getSlot(mainPane: HTMLDivElement, module: AethericModule): HTMLDivElement {
    const existing = this.slots.get(module);
    if (existing && existing.parentElement === mainPane) {
      return existing;
    }
    const slot = mainPane.createDiv({
      cls: "aos-module-slot is-hidden",
      attr: { "data-aos-slot": module },
    });
    this.slots.set(module, slot);
    return slot;
  }

  markDirty(...modules: AethericModule[]): void {
    for (const module of modules) {
      this.dirty.add(module);
    }
  }

  clearDirty(module: AethericModule): void {
    this.dirty.delete(module);
  }

  markMounted(module: AethericModule): void {
    this.mounted.add(module);
  }

  activate(
    mainPane: HTMLDivElement,
    module: AethericModule,
    onLeaveSchedule?: () => void,
  ): { slot: HTMLDivElement; isMounted: boolean; isDirty: boolean } {
    const previous = this.activeModule;
    if (previous && previous !== module) {
      this.saveScroll(previous);
      if (previous === "schedule") onLeaveSchedule?.();
      this.getSlot(mainPane, previous).addClass("is-hidden");
    }

    const slot = this.getSlot(mainPane, module);
    slot.removeClass("is-hidden");
    this.activeModule = module;

    return {
      slot,
      isMounted: this.mounted.has(module) && slot.childElementCount > 0,
      isDirty: this.dirty.has(module),
    };
  }

  saveScroll(module: AethericModule): void {
    const slot = this.slots.get(module);
    if (!slot) return;
    const inner: Array<{ selector: string; top: number }> = [];
    for (const selector of INNER_SCROLL_SELECTORS) {
      const el = slot.querySelector<HTMLElement>(selector);
      if (el && el.scrollTop > 0) inner.push({ selector, top: el.scrollTop });
    }
    this.scrollState.set(module, {
      slotTop: slot.scrollTop,
      slotLeft: slot.scrollLeft,
      inner,
    });
  }

  restoreScroll(mainPane: HTMLDivElement, module: AethericModule): void {
    const saved = this.scrollState.get(module);
    if (!saved) return;
    const slot = this.getSlot(mainPane, module);
    slot.scrollTop = saved.slotTop;
    slot.scrollLeft = saved.slotLeft;
    for (const item of saved.inner) {
      const el = slot.querySelector<HTMLElement>(item.selector);
      if (el) el.scrollTop = item.top;
    }
  }
}
