import {
  AIElement,
  collectText,
  define,
  isAbortError,
  summarizePrompt,
  type SummarizeOptions,
} from "@ai-wc/core";

export * from "@ai-wc/core";

type SummaryType = NonNullable<SummarizeOptions["type"]>;
type SummaryFormat = NonNullable<SummarizeOptions["format"]>;
type SummaryLength = NonNullable<SummarizeOptions["length"]>;

const TYPES: SummaryType[] = ["key-points", "tldr", "teaser", "headline"];
const FORMATS: SummaryFormat[] = ["plain-text", "markdown"];
const LENGTHS: SummaryLength[] = ["short", "medium", "long"];

const css = /* css */ `
.output {
  margin-block: 0.5rem;
  padding: 0.75rem;
  border-radius: 8px;
  background: var(--ai-surface-2, var(--_surface2));
}
#stop[hidden] { display: none; }
`;

const html = /* html */ `
<div class="actions">
  <button type="button" class="primary" id="run" part="button">Summarize</button>
  <button type="button" id="stop" part="stop-button" hidden>Stop</button>
</div>
<div id="output" class="output" part="output" role="region" aria-label="Summary" aria-busy="false" tabindex="-1"></div>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
<slot></slot>
`;

function pick<T extends string>(
  value: string | null,
  allowed: T[],
  fallback: T
): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * `<ai-summarize>` summarizes its slotted text, or the element matched by the
 * `target` selector (inputs/textareas use their value).
 *
 * Attributes: `target`, `type`, `format`, `length`, `context`, `auto`,
 * `button-label`.
 * Events: `ai-complete` ({ text }), `ai-error` ({ error }).
 */
export class AiSummarize extends AIElement {
  static observedAttributes = ["target", "auto", "button-label"];
  protected readonly capability = "summarize" as const;

  #run: HTMLButtonElement;
  #stop: HTMLButtonElement;
  #output: HTMLElement;
  #summary = "";
  #watched: Element | null = null;
  #debounce: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    super(css, html);
    const root = this.shadowRoot!;
    this.#run = root.querySelector("#run")!;
    this.#stop = root.querySelector("#stop")!;
    this.#output = root.querySelector("#output")!;
    this.#run.addEventListener("click", () => void this.summarize());
    this.#stop.addEventListener("click", () => this.stop());
    this.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.busy) {
        event.preventDefault();
        this.stop();
      }
    });
  }

  /** The most recent summary text. */
  get summary(): string {
    return this.#summary;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.#watch();
    if (this.hasAttribute("auto")) queueMicrotask(() => void this.summarize());
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this.#debounce);
    this.#unwatch();
  }

  attributeChangedCallback(name: string): void {
    if (name === "button-label") {
      this.#run.textContent = this.getAttribute("button-label") || "Summarize";
    } else if (this.isConnected) {
      this.#watch();
    }
  }

  #onInput = () => {
    clearTimeout(this.#debounce);
    this.#debounce = setTimeout(() => void this.summarize(), 600);
  };

  #watch(): void {
    this.#unwatch();
    if (!this.hasAttribute("auto") || !this.getAttribute("target")) return;
    this.#watched = this.#source();
    this.#watched?.addEventListener("input", this.#onInput);
  }

  #unwatch(): void {
    this.#watched?.removeEventListener("input", this.#onInput);
    this.#watched = null;
  }

  #source(): Element | null {
    return this.resolveTarget<Element>("target", () => null);
  }

  /** Text that will be summarized. */
  get sourceText(): string {
    const target = this.#source();
    if (target) {
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement
      ) {
        return target.value.trim();
      }
      return (target.textContent ?? "").trim();
    }
    return (this.textContent ?? "").trim();
  }

  stop(): void {
    if (!this.busy) return;
    this.abort();
    this.#output.setAttribute("aria-busy", "false");
    this.setState("idle", "Summary stopped.");
  }

  /** Runs (or re-runs, cancelling the previous run) the summarizer. */
  async summarize(): Promise<string | null> {
    if (this.availability === "unavailable") return null;
    const text = this.sourceText;
    if (!text) {
      this.setState("idle", "There is no text to summarize.");
      return null;
    }
    const signal = this.beginRun();
    const options: SummarizeOptions = {
      signal,
      task: "summarize",
      type: pick(this.getAttribute("type"), TYPES, "key-points"),
      format: pick(this.getAttribute("format"), FORMATS, "plain-text"),
      length: pick(this.getAttribute("length"), LENGTHS, "medium"),
      context: this.getAttribute("context") ?? undefined,
      onDownloadProgress: this.onDownloadProgress,
    };
    this.#output.textContent = "";
    this.#output.setAttribute("aria-busy", "true");
    this.setState("loading", "Summarizing…");
    try {
      const provider = this.activeProvider;
      const result = provider.summarize
        ? provider.summarize(text, options)
        : provider.generate(summarizePrompt(text, options), options);
      // Model output is rendered as text only — never parsed as HTML.
      const textNode = document.createTextNode("");
      this.#output.append(textNode);
      const summary = await collectText(
        result,
        (delta) => textNode.appendData(delta),
        signal
      );
      this.#summary = summary.trim();
      textNode.data = this.#summary;
      this.setState("done", "Summary ready.");
      this.emit("ai-complete", { text: this.#summary });
      return this.#summary;
    } catch (error) {
      if (isAbortError(error, signal)) return null;
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    } finally {
      if (!signal.aborted) this.#output.setAttribute("aria-busy", "false");
      this.endRun(signal);
    }
  }

  protected updateControls(): void {
    const busy = this.busy;
    const stopHadFocus = this.shadowRoot?.activeElement === this.#stop;
    this.#run.disabled = this.availability === "unavailable";
    this.#stop.hidden = !busy;
    if (stopHadFocus && !busy) this.#run.focus();
  }
}

define("ai-summarize", AiSummarize);

declare global {
  interface HTMLElementTagNameMap {
    "ai-summarize": AiSummarize;
  }
}
