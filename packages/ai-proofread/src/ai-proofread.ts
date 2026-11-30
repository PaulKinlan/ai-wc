import {
  AIElement,
  collectText,
  copyToClipboard,
  define,
  isAbortError,
  parseProofreadResponse,
  proofreadPrompt,
  raceAbort,
  readTextSource,
  renderWordDiff,
  writeTextTarget,
  type ProofreadCorrection,
  type ProofreadResult,
} from "@ai-wc/core";

export * from "@ai-wc/core";

const css = /* css */ `
::slotted(textarea), ::slotted(input) { margin-block-end: 0.5rem; }
#review {
  margin-block-start: 0.5rem;
  padding: 0.75rem;
  border-radius: 8px;
  background: var(--ai-surface-2, var(--_surface2));
}
.diff { padding: 0.5rem; border-radius: 6px; background: var(--ai-surface, var(--_surface)); border: 1px solid var(--ai-border, var(--_border)); }
#explanations { margin: 0.5rem 0 0; padding-inline-start: 1.25rem; font-size: 0.875em; color: var(--ai-muted, var(--_muted)); }
`;

const html = /* html */ `
<slot></slot>
<div class="actions">
  <button type="button" class="primary" id="run" part="button">Proofread</button>
  <button type="button" id="stop" part="stop-button" hidden>Stop</button>
  <button type="button" id="undo" part="undo-button" hidden>Undo</button>
</div>
<progress class="download-progress" data-download-progress max="1" value="0" hidden></progress>
<section id="review" part="review" role="group" aria-labelledby="review-heading" hidden>
  <strong id="review-heading">Suggested corrections</strong>
  <div id="diff" class="diff" part="diff"></div>
  <ul id="explanations" part="explanations" hidden></ul>
  <div class="actions">
    <button type="button" class="primary" id="apply" part="apply-button">Apply changes</button>
    <button type="button" id="copy" part="copy-button">Copy</button>
    <button type="button" id="dismiss" part="dismiss-button">Dismiss</button>
  </div>
</section>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
`;

/**
 * `<ai-proofread>` proofreads text in a slotted `<textarea>`/`<input>` or a
 * referenced element (`for` / `target`) using Chrome's `Proofreader` API or any
 * provider, renders a word-level diff, and applies changes only on confirmation.
 */
export class AiProofread extends AIElement {
  static observedAttributes = ["for", "target", "button-label", "context"];
  protected readonly capability = "proofread" as const;

  #run: HTMLButtonElement;
  #stop: HTMLButtonElement;
  #undoBtn: HTMLButtonElement;
  #review: HTMLElement;
  #diff: HTMLElement;
  #explanations: HTMLUListElement;
  #corrected = "";
  #corrections: ProofreadCorrection[] = [];
  #original = "";
  #undoText: string | null = null;

  constructor() {
    super(css, html);
    const root = this.shadowRoot!;
    this.#run = root.querySelector("#run")!;
    this.#stop = root.querySelector("#stop")!;
    this.#undoBtn = root.querySelector("#undo")!;
    this.#review = root.querySelector("#review")!;
    this.#diff = root.querySelector("#diff")!;
    this.#explanations = root.querySelector("#explanations")!;

    this.#run.addEventListener("click", () => void this.proofread());
    this.#stop.addEventListener("click", () => this.stop());
    this.#undoBtn.addEventListener("click", () => this.undo());
    root.querySelector("#apply")!.addEventListener("click", () => this.apply());
    root.querySelector("#copy")!.addEventListener("click", async () => {
      if (await copyToClipboard(this.#corrected)) {
        this.announce("Copied corrected text.");
      } else {
        this.announce("Clipboard unavailable.");
      }
    });
    root
      .querySelector("#dismiss")!
      .addEventListener("click", () => this.dismiss());

    this.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !this.#review.hidden) {
        event.preventDefault();
        this.apply();
      } else if (event.key === "Escape") {
        if (this.busy) {
          event.preventDefault();
          this.stop();
        } else if (!this.#review.hidden) {
          event.preventDefault();
          this.dismiss();
        }
      }
    });
  }

  get target(): Element | null {
    return (
      this.resolveTarget<Element>("target", () => null) ??
      this.resolveTarget<Element>("for", () =>
        this.querySelector("textarea, input, [contenteditable]")
      )
    );
  }

  get correctedText(): string {
    return this.#corrected;
  }

  get corrections(): ProofreadCorrection[] {
    return this.#corrections.map((c) => ({ ...c }));
  }

  attributeChangedCallback(name: string): void {
    if (name === "button-label") {
      this.#run.textContent = this.getAttribute("button-label") || "Proofread";
    } else if (name === "for" || name === "target") {
      this.dismiss(false);
    }
  }

  stop(): void {
    if (!this.busy) return;
    this.abort();
    this.setState("idle", "Stopped.");
  }

  async proofread(): Promise<ProofreadResult | null> {
    if (this.availability === "unavailable") return null;
    const el = this.target;
    const text = readTextSource(el, this.textContent ?? "").trim();
    if (!text) {
      this.setState("idle", "Enter text to proofread first.");
      return null;
    }

    const signal = this.beginRun("proofread");
    this.dismiss(false);
    this.setState("loading", "Checking text…");
    try {
      const provider = this.activeProvider;
      const context = this.getAttribute("context") ?? undefined;
      let result: ProofreadResult;
      if (provider.proofread) {
        result = await raceAbort(
          provider.proofread(text, {
            signal,
            context,
            includeCorrectionTypes: true,
            includeCorrectionExplanations: true,
            onDownloadProgress: this.onDownloadProgress,
          }),
          signal
        );
      } else {
        const raw = await collectText(
          provider.generate(proofreadPrompt(text, { context }), {
            signal,
            task: "proofread",
            onDownloadProgress: this.onDownloadProgress,
          }),
          undefined,
          signal
        );
        result = parseProofreadResponse(raw, text);
      }

      this.#original = text;
      this.#corrected = result.correctedInput.trim() || text;
      this.#corrections = result.corrections ?? [];
      this.emit("ai-complete", {
        correctedInput: this.#corrected,
        corrections: this.corrections,
      });

      if (this.#corrected === text && !this.#corrections.length) {
        this.setState("done", "No issues found — looks good.");
        return { correctedInput: this.#corrected, corrections: [] };
      }

      renderWordDiff(this.#diff, text, this.#corrected);
      this.#explanations.replaceChildren();
      const explained = this.#corrections.filter((c) => c.explanation || c.type);
      for (const item of explained) {
        const li = document.createElement("li");
        li.textContent = item.explanation
          ? `${item.correction}: ${item.explanation}`
          : `${item.type}: ${item.correction}`;
        this.#explanations.append(li);
      }
      this.#explanations.hidden = explained.length === 0;
      this.#review.hidden = false;
      this.setState(
        "done",
        "Suggested edits ready. Review the diff and click Apply changes."
      );
      return { correctedInput: this.#corrected, corrections: this.corrections };
    } catch (error) {
      if (isAbortError(error, signal)) return null;
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    } finally {
      this.endRun(signal);
    }
  }

  apply(): boolean {
    const el = this.target;
    if (!el || this.#review.hidden || !this.#corrected) return false;
    this.#undoText = readTextSource(el);
    writeTextTarget(el, this.#corrected);
    const corrected = this.#corrected;
    const original = this.#original;
    this.dismiss(false);
    this.setState("done", "Proofread edits applied.");
    this.emit("ai-proofread-applied", {
      original,
      corrected,
      target: el,
    });
    return true;
  }

  undo(): boolean {
    const el = this.target;
    if (!el || this.#undoText === null) return false;
    writeTextTarget(el, this.#undoText);
    this.#undoText = null;
    this.setState("idle", "Reverted proofread edits.");
    this.emit("ai-proofread-undone", { target: el });
    return true;
  }

  dismiss(restoreFocus = true): void {
    const wasOpen = !this.#review.hidden;
    this.#review.hidden = true;
    this.#diff.replaceChildren();
    this.#explanations.replaceChildren();
    if (wasOpen && restoreFocus) {
      this.setState("idle", "Edits dismissed.");
      this.#run.focus();
    }
  }

  protected updateControls(): void {
    const busy = this.busy;
    const stopHadFocus = this.shadowRoot?.activeElement === this.#stop;
    this.#run.disabled = this.availability === "unavailable";
    this.#stop.hidden = !busy;
    this.#undoBtn.hidden = busy || this.#undoText === null;
    if (stopHadFocus && !busy) this.#run.focus();
  }
}

define("ai-proofread", AiProofread);

declare global {
  interface HTMLElementTagNameMap {
    "ai-proofread": AiProofread;
  }
}
