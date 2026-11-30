import {
  AIElement,
  collectText,
  copyToClipboard,
  define,
  isAbortError,
  readTextSource,
  renderSafeMarkdown,
  renderWordDiff,
  rewritePrompt,
  writePrompt,
  writeTextTarget,
  type Capability,
  type RewriteOptions,
  type WriteOptions,
} from "@ai-wc/core";

export * from "@ai-wc/core";

type RewriteTone = NonNullable<RewriteOptions["tone"]>;
type RewriteLength = NonNullable<RewriteOptions["length"]>;

const TONES: RewriteTone[] = ["as-is", "more-formal", "more-casual"];
const LENGTHS: RewriteLength[] = ["as-is", "shorter", "longer"];

const pick = <T extends string>(v: string | null, allowed: T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;

const css = /* css */ `
.controls { display: grid; grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr)); gap: 0.5rem; margin-block: 0.5rem; }
.controls label { font-size: 0.85em; font-weight: 600; }
#review {
  margin-block-start: 0.5rem;
  padding: 0.75rem;
  border-radius: 8px;
  background: var(--ai-surface-2, var(--_surface2));
}
.preview-box { padding: 0.5rem; border-radius: 6px; background: var(--ai-surface, var(--_surface)); border: 1px solid var(--ai-border, var(--_border)); }
::slotted(textarea), ::slotted(input) { margin-block-end: 0.5rem; }
`;

const html = /* html */ `
<slot></slot>
<div class="controls" part="controls">
  <div>
    <label for="tone">Tone</label>
    <select id="tone" part="tone-select">
      <option value="as-is">Default</option>
      <option value="more-formal">More formal</option>
      <option value="more-casual">More casual</option>
    </select>
  </div>
  <div>
    <label for="length">Length</label>
    <select id="length" part="length-select">
      <option value="as-is">Default</option>
      <option value="shorter">Shorter</option>
      <option value="longer">Longer</option>
    </select>
  </div>
</div>
<label for="instruction" class="visually-hidden">Instructions or topic</label>
<input id="instruction" type="text" part="instruction" placeholder="Optional instructions (or prompt in write mode)…">
<div class="actions">
  <button type="button" class="primary" id="run" part="button">Rewrite</button>
  <button type="button" id="stop" part="stop-button" hidden>Stop</button>
  <button type="button" id="undo" part="undo-button" hidden>Undo</button>
</div>
<progress class="download-progress" data-download-progress max="1" value="0" hidden></progress>
<section id="review" part="review" role="group" aria-labelledby="review-heading" hidden>
  <strong id="review-heading">Preview</strong>
  <div id="output" class="preview-box" part="output"></div>
  <div class="actions">
    <button type="button" class="primary" id="apply" part="apply-button">Apply</button>
    <button type="button" id="copy" part="copy-button">Copy</button>
    <button type="button" id="dismiss" part="dismiss-button">Dismiss</button>
  </div>
</section>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
`;

/**
 * `<ai-rewrite>` rewrites existing text (or generates a new draft in
 * `mode="write"`) with selectable tone & length controls using Chrome's
 * `Rewriter` / `Writer` APIs or any provider, with a diff preview & Undo.
 */
export class AiRewrite extends AIElement {
  static observedAttributes = [
    "for",
    "target",
    "mode",
    "tone",
    "length",
    "format",
    "context",
    "button-label",
  ];

  #toneEl: HTMLSelectElement;
  #lengthEl: HTMLSelectElement;
  #instructionEl: HTMLInputElement;
  #run: HTMLButtonElement;
  #stop: HTMLButtonElement;
  #undoBtn: HTMLButtonElement;
  #review: HTMLElement;
  #output: HTMLElement;
  #result = "";
  #original = "";
  #undoText: string | null = null;

  constructor() {
    super(css, html);
    const root = this.shadowRoot!;
    this.#toneEl = root.querySelector("#tone")!;
    this.#lengthEl = root.querySelector("#length")!;
    this.#instructionEl = root.querySelector("#instruction")!;
    this.#run = root.querySelector("#run")!;
    this.#stop = root.querySelector("#stop")!;
    this.#undoBtn = root.querySelector("#undo")!;
    this.#review = root.querySelector("#review")!;
    this.#output = root.querySelector("#output")!;

    this.#run.addEventListener("click", () => void this.run());
    this.#stop.addEventListener("click", () => this.stop());
    this.#undoBtn.addEventListener("click", () => this.undo());
    root.querySelector("#apply")!.addEventListener("click", () => this.apply());
    root.querySelector("#copy")!.addEventListener("click", async () => {
      if (await copyToClipboard(this.#result)) {
        this.announce("Copied text.");
      } else {
        this.announce("Clipboard unavailable.");
      }
    });
    root
      .querySelector("#dismiss")!
      .addEventListener("click", () => this.dismiss());

    this.#instructionEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void this.run();
      }
    });
    this.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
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

  protected get capability(): Capability {
    return this.mode === "write" ? "write" : "rewrite";
  }

  get mode(): "rewrite" | "write" {
    return this.getAttribute("mode") === "write" ? "write" : "rewrite";
  }

  get target(): Element | null {
    return (
      this.resolveTarget<Element>("target", () => null) ??
      this.resolveTarget<Element>("for", () =>
        this.querySelector("textarea, input, [contenteditable]")
      )
    );
  }

  get result(): string {
    return this.#result;
  }

  attributeChangedCallback(
    name: string,
    _old: string | null,
    value: string | null
  ): void {
    if (name === "tone") {
      this.#toneEl.value = pick(value, TONES, "as-is");
    } else if (name === "length") {
      this.#lengthEl.value = pick(value, LENGTHS, "as-is");
    } else if (name === "mode" || name === "button-label") {
      const fallbackLabel = this.mode === "write" ? "Draft text" : "Rewrite";
      this.#run.textContent = this.getAttribute("button-label") || fallbackLabel;
      if (name === "mode" && this.isConnected) void this.refreshAvailability();
    } else if (name === "for" || name === "target") {
      this.dismiss(false);
    }
  }

  stop(): void {
    if (!this.busy) return;
    this.abort();
    this.setState("idle", "Stopped.");
  }

  async run(): Promise<string | null> {
    if (this.availability === "unavailable") return null;
    const mode = this.mode;
    const target = this.target;
    const instruction =
      this.#instructionEl.value.trim() ||
      this.getAttribute("context") ||
      undefined;
    const sourceText = readTextSource(target, this.textContent ?? "").trim();

    if (mode === "rewrite" && !sourceText) {
      this.setState("idle", "Enter text to rewrite first.");
      return null;
    }
    if (mode === "write" && !instruction && !sourceText) {
      this.setState("idle", "Enter a prompt to draft first.");
      this.#instructionEl.focus();
      return null;
    }

    const tone = pick(this.#toneEl.value, TONES, "as-is");
    const length = pick(this.#lengthEl.value, LENGTHS, "as-is");
    const format =
      this.getAttribute("format") === "markdown" ? "markdown" : "plain-text";

    const signal = this.beginRun(mode);
    this.#result = "";
    this.#original = sourceText;
    this.#review.hidden = false;
    this.#output.replaceChildren();
    const streamNode = document.createTextNode("");
    this.#output.append(streamNode);
    this.setState("loading", mode === "write" ? "Writing draft…" : "Rewriting…");

    try {
      const provider = this.activeProvider;
      let stream;
      if (mode === "write") {
        const writeTone: NonNullable<WriteOptions["tone"]> =
          tone === "more-formal"
            ? "formal"
            : tone === "more-casual"
              ? "casual"
              : "neutral";
        const writeLen: NonNullable<WriteOptions["length"]> =
          length === "shorter"
            ? "short"
            : length === "longer"
              ? "long"
              : "medium";
        const opts: WriteOptions = {
          signal,
          task: "write",
          tone: writeTone,
          length: writeLen,
          format,
          context: sourceText || undefined,
          onDownloadProgress: this.onDownloadProgress,
        };
        const prompt = instruction || sourceText;
        stream = provider.write
          ? provider.write(prompt, opts)
          : provider.generate(writePrompt(prompt, opts), opts);
      } else {
        const opts: RewriteOptions = {
          signal,
          task: "rewrite",
          tone,
          length,
          format: this.getAttribute("format") ? format : "as-is",
          context: instruction,
          onDownloadProgress: this.onDownloadProgress,
        };
        stream = provider.rewrite
          ? provider.rewrite(sourceText, opts)
          : provider.generate(rewritePrompt(sourceText, opts), opts);
      }

      const text = await collectText(
        stream,
        (delta) => streamNode.appendData(delta),
        signal
      );
      this.#result = text.trim();
      if (mode === "rewrite" && this.#original) {
        renderWordDiff(this.#output, this.#original, this.#result);
      } else {
        renderSafeMarkdown(this.#output, this.#result);
      }
      this.setState("done", "Ready to apply or copy.");
      this.emit("ai-complete", { text: this.#result, mode });
      return this.#result;
    } catch (error) {
      if (isAbortError(error, signal)) return null;
      this.dismiss(false);
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    } finally {
      this.endRun(signal);
    }
  }

  apply(): boolean {
    const el = this.target;
    if (!el || this.#review.hidden || !this.#result) return false;
    this.#undoText = readTextSource(el);
    writeTextTarget(el, this.#result);
    const applied = this.#result;
    const original = this.#original;
    this.dismiss(false);
    this.setState("done", "Updated target text.");
    this.emit("ai-rewrite-applied", { text: applied, original, target: el });
    return true;
  }

  undo(): boolean {
    const el = this.target;
    if (!el || this.#undoText === null) return false;
    writeTextTarget(el, this.#undoText);
    this.#undoText = null;
    this.setState("idle", "Reverted text.");
    this.emit("ai-rewrite-undone", { target: el });
    return true;
  }

  dismiss(restoreFocus = true): void {
    const wasOpen = !this.#review.hidden;
    this.#review.hidden = true;
    this.#output.replaceChildren();
    if (wasOpen && restoreFocus) {
      this.setState("idle", "Draft dismissed.");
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

define("ai-rewrite", AiRewrite);

declare global {
  interface HTMLElementTagNameMap {
    "ai-rewrite": AiRewrite;
  }
}
