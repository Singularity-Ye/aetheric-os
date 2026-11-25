import { Modal, Notice, App } from "obsidian";
import type { ErrorCardSummary } from "../StudyProgressPolicy";
import type { StudyProgressService } from "../services/StudyProgressService";
import { ErrorRecallDeck } from "./ErrorRecallDeck";

export interface ErrorReviewModalOptions {
  initialMode?: "overview" | "recall";
  cards?: ErrorCardSummary[];
  startIndex?: number;
  onOpenNote?: (path: string, newTab?: boolean) => void;
  onAttachToSchedule?: (card: ErrorCardSummary) => Promise<void>;
  onChanged?: () => void | Promise<void>;
}

/**
 * Lightweight modal wrapper over ErrorRecallDeck for quick single-card recall
 * from Schedule details without forcing a full module switch.
 */
export class ErrorReviewModal extends Modal {
  private deck: ErrorRecallDeck;

  constructor(
    app: App,
    studyService: StudyProgressService,
    todayDateStr: string,
    private options: ErrorReviewModalOptions = {},
  ) {
    super(app);
    this.deck = new ErrorRecallDeck(app, studyService, todayDateStr);
  }

  onOpen(): void {
    this.contentEl.empty();
    this.contentEl.addClass("aos-error-recall-modal");
    this.modalEl.addClass("aos-error-recall-dialog");
    this.deck.mount(this.contentEl, {
      initialMode: this.options.initialMode === "recall" ? "recall" : "list",
      cards: this.options.cards,
      startIndex: this.options.startIndex,
      allowReturnToList: !this.options.cards || this.options.cards.length > 1,
      onOpenNote: (path, newTab) => {
        this.close();
        this.options.onOpenNote?.(path, newTab);
      },
      onAttachToSchedule: this.options.onAttachToSchedule,
      onChanged: this.options.onChanged,
      onRequestClose: () => this.close(),
    });
  }

  onClose(): void {
    this.deck.unmount();
    this.contentEl.empty();
  }
}
