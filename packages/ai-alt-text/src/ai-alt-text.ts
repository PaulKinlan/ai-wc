import {
  AIElement,
  ALT_TEXT_PROMPT,
  AIUnavailableError,
  copyToClipboard,
  define,
  isAbortError,
  raceAbort,
  type AIProvider,
  type Availability,
  type DescribeImageOptions,
  type ImageSource,
} from "@ai-wc/core";

export * from "@ai-wc/core";

/** Vision/caption handler: `describeImage(blob | img, { signal })`. */
export type DescribeImageHandler = (
  image: ImageSource,
  options: DescribeImageOptions
) => Promise<string>;

const MAX_ALT_RECOMMENDED = 125;

const css = /* css */ `
#review {
  margin-block-start: 0.5rem;
  padding: 0.75rem;
  border-radius: 8px;
  background: var(--ai-surface-2, var(--_surface2));
}
.hint { color: var(--ai-muted, var(--_muted)); font-size: 0.875em; margin: 0.25rem 0 0; }
.over { color: var(--ai-danger, var(--_danger)); font-weight: 600; }
::slotted(img) { max-inline-size: 100%; block-size: auto; display: block; }
`;

const html = /* html */ `
<slot></slot>
<div class="actions">
  <button type="button" class="primary" id="suggest" part="button">Suggest alt text</button>
  <button type="button" id="stop" part="stop-button" hidden>Stop</button>
</div>
<progress class="download-progress" data-download-progress max="1" value="0" hidden></progress>
<div id="review" part="review" role="group" aria-labelledby="alt-label" hidden>
  <label id="alt-label" for="alt">Suggested alt text</label>
  <textarea id="alt" rows="2" part="textarea" aria-describedby="current hint"></textarea>
  <p class="hint" id="current"></p>
  <p class="hint" id="hint"><span id="char-count" part="char-count">0 / 125 chars</span> · Edit if needed, then apply. Ctrl+Enter applies, Escape dismisses.</p>
  <div class="actions">
    <button type="button" class="primary" id="apply" part="apply-button">Apply alt text</button>
    <button type="button" id="copy" part="copy-button">Copy</button>
    <button type="button" id="dismiss" part="dismiss-button">Dismiss</button>
  </div>
</div>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
`;

/**
 * `<ai-alt-text>` suggests accessible alt text for an image and only writes
 * it to `img.alt` when the user accepts it.
 *
 * Image: a slotted `<img>`, or `for="img-id"` / `target="css selector"`.
 * Handler: `el.describeImage = (img, { signal }) => Promise<string>`, or a
 * provider with `describeImage`; defaults to Chrome's multimodal `LanguageModel`.
 * Events: `ai-start`, `ai-abort`, `ai-complete` ({ text }),
 * `ai-alt-applied` ({ alt, image }), `ai-error` ({ error }).
 */
export class AiAltText extends AIElement {
  static observedAttributes = ["for", "target"];
  protected readonly capability = "image" as const;

  #describeImage: DescribeImageHandler | null = null;
  #suggest: HTMLButtonElement;
  #stop: HTMLButtonElement;
  #review: HTMLElement;
  #textarea: HTMLTextAreaElement;
  #current: HTMLElement;
  #charCount: HTMLElement;
  #suggestion = "";

  constructor() {
    super(css, html);
    const root = this.shadowRoot!;
    this.#suggest = root.querySelector("#suggest")!;
    this.#stop = root.querySelector("#stop")!;
    this.#review = root.querySelector("#review")!;
    this.#textarea = root.querySelector("#alt")!;
    this.#current = root.querySelector("#current")!;
    this.#charCount = root.querySelector("#char-count")!;
    this.#suggest.addEventListener("click", () => void this.suggest());
    this.#stop.addEventListener("click", () => this.stop());
    root.querySelector("#apply")!.addEventListener("click", () => this.apply());
    root.querySelector("#copy")!.addEventListener("click", async () => {
      if (await copyToClipboard(this.#textarea.value.trim())) {
        this.announce("Copied alt text.");
      } else {
        this.announce("Clipboard unavailable.");
      }
    });
    root
      .querySelector("#dismiss")!
      .addEventListener("click", () => this.dismiss());
    this.#textarea.addEventListener("input", () => this.#updateCharCount());
    this.#textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        this.apply();
      }
    });
    this.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (this.busy) {
        event.preventDefault();
        this.stop();
      } else if (!this.#review.hidden) {
        event.preventDefault();
        this.dismiss();
      }
    });
  }

  /** Custom vision/caption handler; takes precedence over the provider. */
  get describeImage(): DescribeImageHandler | null {
    return this.#describeImage;
  }
  set describeImage(handler: DescribeImageHandler | null) {
    this.#describeImage = handler;
    if (this.isConnected) void this.refreshAvailability();
  }

  attributeChangedCallback(): void {
    this.dismiss(false);
  }

  /** The image being described. */
  get image(): HTMLImageElement | null {
    const el =
      this.resolveTarget<Element>("target", () => null) ??
      this.resolveTarget<Element>("for", () => this.querySelector("img"));
    return el instanceof HTMLImageElement ? el : null;
  }

  /** Last suggestion (not applied until `apply()`). */
  get suggestion(): string {
    return this.#suggestion;
  }

  protected supports(provider: AIProvider): boolean {
    return Boolean(this.#describeImage || provider.describeImage);
  }

  protected async probeAvailability(
    provider: AIProvider
  ): Promise<Availability> {
    if (this.#describeImage) return "available";
    return super.probeAvailability(provider);
  }

  protected unavailableMessage(provider: AIProvider): string {
    if (!this.supports(provider)) {
      return "No image description handler is configured. Set describeImage or a vision-capable provider.";
    }
    return "Image description is unavailable in this browser. Set describeImage or a provider to enable it.";
  }

  stop(): void {
    if (!this.busy) return;
    this.abort();
    this.setState("idle", "Stopped.");
  }

  async suggest(): Promise<string | null> {
    if (this.availability === "unavailable") return null;
    const image = this.image;
    if (!image) {
      this.setState("error", "No image found to describe.");
      return null;
    }
    const signal = this.beginRun("alt-text");
    this.dismiss(false);
    this.setState("loading", "Describing image…");
    try {
      const handler: DescribeImageHandler | undefined =
        this.#describeImage ??
        this.activeProvider.describeImage?.bind(this.activeProvider);
      if (!handler) throw new AIUnavailableError();
      const text = await raceAbort(
        handler(image, {
          signal,
          prompt: this.getAttribute("prompt") ?? ALT_TEXT_PROMPT,
          onDownloadProgress: this.onDownloadProgress,
        }),
        signal
      );
      this.#suggestion = cleanAlt(String(text ?? ""));
      this.#textarea.value = this.#suggestion;
      this.#updateCharCount();
      const existing = image.getAttribute("alt");
      this.#current.textContent = existing
        ? `Current alt: “${existing}”`
        : "The image currently has no alt text.";
      this.#review.hidden = false;
      this.setState("done", "Alt text suggestion ready for review.");
      this.#textarea.focus();
      this.emit("ai-complete", { text: this.#suggestion });
      return this.#suggestion;
    } catch (error) {
      if (isAbortError(error, signal)) return null;
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    } finally {
      this.endRun(signal);
    }
  }

  /** Writes the (possibly edited) suggestion to the image's `alt`. */
  apply(): boolean {
    const image = this.image;
    const alt = this.#textarea.value.trim();
    if (!image || this.#review.hidden || !alt) return false;
    image.alt = alt;
    this.dismiss(false);
    this.setState("done", "Alt text applied.");
    this.emit("ai-alt-applied", { alt, image });
    this.#suggest.focus();
    return true;
  }

  dismiss(restoreFocus = true): void {
    const wasOpen = !this.#review.hidden;
    this.#review.hidden = true;
    this.#textarea.value = "";
    this.#updateCharCount();
    if (wasOpen && restoreFocus) {
      this.setState("idle", "Suggestion dismissed.");
      this.#suggest.focus();
    }
  }

  #updateCharCount(): void {
    const len = this.#textarea.value.trim().length;
    this.#charCount.textContent = `${len} / ${MAX_ALT_RECOMMENDED} chars`;
    this.#charCount.classList.toggle("over", len > MAX_ALT_RECOMMENDED);
  }

  protected updateControls(): void {
    const busy = this.busy;
    const stopHadFocus = this.shadowRoot?.activeElement === this.#stop;
    this.#suggest.disabled = this.availability === "unavailable";
    this.#stop.hidden = !busy;
    if (stopHadFocus && !busy) this.#suggest.focus();
  }
}

function cleanAlt(text: string): string {
  const cleaned = text
    .trim()
    .replace(/^["“']+|["”']+$/g, "")
    .replace(/^(an? )?(image|picture|photo) of\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

define("ai-alt-text", AiAltText);

declare global {
  interface HTMLElementTagNameMap {
    "ai-alt-text": AiAltText;
  }
}
