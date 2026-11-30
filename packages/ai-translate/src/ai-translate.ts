import {
  AIElement,
  collectText,
  copyToClipboard,
  define,
  isAbortError,
  translatePrompt,
  type AvailabilityOptions,
  type TranslateOptions,
} from "@ai-wc/core";

export * from "@ai-wc/core";

function primarySubtag(tag: string | null | undefined): string {
  if (!tag) return "";
  return tag.trim().toLowerCase().split("-")[0] ?? "";
}

const css = /* css */ `
.meta {
  display: inline-block;
  font-size: 0.8em;
  font-weight: 600;
  color: var(--ai-muted, var(--_muted));
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  border: 1px solid var(--ai-border, var(--_border));
}
.output {
  margin-block: 0.5rem;
  padding: 0.75rem;
  border-radius: 8px;
  background: var(--ai-surface-2, var(--_surface2));
}
`;

const html = /* html */ `
<div class="actions">
  <button type="button" class="primary" id="run" part="button">Translate</button>
  <button type="button" id="stop" part="stop-button" hidden>Stop</button>
  <button type="button" id="toggle" part="toggle-button" hidden>Hide translation</button>
  <button type="button" id="copy" part="copy-button" hidden>Copy</button>
  <span id="pair" class="meta" part="badge" hidden></span>
</div>
<div id="output" class="output" part="output" role="region" aria-label="Translation" aria-busy="false" tabindex="-1"></div>
<progress class="download-progress" data-download-progress max="1" value="0" hidden></progress>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
<slot></slot>
`;

/**
 * `<ai-translate>` translates slotted text or a referenced element (`for` /
 * `target`) using Chrome's `Translator` + `LanguageDetector` APIs by default or
 * any plugged-in `AIProvider`.
 *
 * Attributes: `for`, `target`, `source-language`, `lang`, `target-language`,
 * `auto`, `button-label`.
 * Events: `ai-start`, `ai-abort`, `ai-complete` ({ text, sourceLanguage, targetLanguage }),
 * `ai-error` ({ error }).
 */
export class AiTranslate extends AIElement {
  static observedAttributes = [
    "for",
    "target",
    "source-language",
    "lang",
    "target-language",
    "auto",
    "button-label",
  ];
  protected readonly capability = "translate" as const;

  #run: HTMLButtonElement;
  #stop: HTMLButtonElement;
  #toggle: HTMLButtonElement;
  #copy: HTMLButtonElement;
  #pair: HTMLElement;
  #output: HTMLElement;
  #translation = "";
  #showing = true;

  constructor() {
    super(css, html);
    const root = this.shadowRoot!;
    this.#run = root.querySelector("#run")!;
    this.#stop = root.querySelector("#stop")!;
    this.#toggle = root.querySelector("#toggle")!;
    this.#copy = root.querySelector("#copy")!;
    this.#pair = root.querySelector("#pair")!;
    this.#output = root.querySelector("#output")!;

    this.#run.addEventListener("click", () => void this.translateText());
    this.#stop.addEventListener("click", () => this.stop());
    this.#toggle.addEventListener("click", () => {
      this.#showing = !this.#showing;
      this.#output.hidden = !this.#showing;
      this.#toggle.textContent = this.#showing
        ? "Hide translation"
        : "Show translation";
    });
    this.#copy.addEventListener("click", async () => {
      if (await copyToClipboard(this.#translation)) {
        this.announce("Copied translation.");
      } else {
        this.announce("Clipboard unavailable.");
      }
    });
    this.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.busy) {
        event.preventDefault();
        this.stop();
      }
    });
  }

  get translation(): string {
    return this.#translation;
  }

  get targetLanguage(): string {
    return (
      primarySubtag(this.getAttribute("target-language")) ||
      primarySubtag(globalThis.navigator?.language) ||
      "en"
    );
  }

  get sourceLanguage(): string | undefined {
    const explicit =
      this.getAttribute("source-language") || this.getAttribute("lang");
    return explicit ? primarySubtag(explicit) : undefined;
  }

  #inheritedLanguage(): string | undefined {
    let el: Element | null = this.parentElement;
    while (el && el !== document.documentElement) {
      const parentLang = el.getAttribute("lang");
      if (parentLang) return primarySubtag(parentLang);
      el = el.parentElement;
    }
    return undefined;
  }

  get sourceText(): string {
    const target =
      this.resolveTarget<Element>("target", () => null) ??
      this.resolveTarget<Element>("for", () => null);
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

  connectedCallback(): void {
    super.connectedCallback();
    if (this.hasAttribute("auto")) queueMicrotask(() => void this.#runAuto());
  }

  attributeChangedCallback(name: string): void {
    if (name === "button-label") {
      this.#run.textContent = this.getAttribute("button-label") || "Translate";
    } else if (this.isConnected) {
      void this.refreshAvailability();
    }
  }

  protected availabilityOptions(): AvailabilityOptions | undefined {
    const targetLanguage = this.targetLanguage;
    const sourceLanguage =
      this.sourceLanguage ?? (targetLanguage === "en" ? "es" : "en");
    return { sourceLanguage, targetLanguage };
  }

  async #runAuto(): Promise<void> {
    const availability = await this.refreshAvailability();
    if (!this.isConnected) return;
    if (availability === "available") void this.translateText();
    else if (availability === "downloadable") {
      this.announce("Click Translate to download the language pack.");
    }
  }

  stop(): void {
    if (!this.busy) return;
    this.abort();
    this.#output.setAttribute("aria-busy", "false");
    this.setState("idle", "Translation stopped.");
  }

  async translateText(): Promise<string | null> {
    if (this.availability === "unavailable") return null;
    const text = this.sourceText;
    if (!text) {
      this.setState("idle", "There is no text to translate.");
      return null;
    }

    const targetLanguage = this.targetLanguage;
    let sourceLanguage = this.sourceLanguage;
    const signal = this.beginRun("translate");
    this.#translation = "";
    this.#showing = true;
    this.#output.hidden = false;
    this.#output.replaceChildren();
    this.#output.setAttribute("aria-busy", "true");
    this.setState("loading", "Translating…");

    try {
      const provider = this.activeProvider;
      if (!sourceLanguage && provider.detectLanguage) {
        try {
          const detected = await provider.detectLanguage(text, {
            signal,
            onDownloadProgress: this.onDownloadProgress,
          });
          const best = detected[0];
          if (best?.detectedLanguage && (best.confidence ?? 1) >= 0.2) {
            sourceLanguage = primarySubtag(best.detectedLanguage);
          }
        } catch (err) {
          if (isAbortError(err, signal)) return null;
        }
      }
      sourceLanguage ??= this.#inheritedLanguage();

      if (sourceLanguage && sourceLanguage === targetLanguage) {
        this.setState(
          "idle",
          `Source and target languages are both "${targetLanguage}".`
        );
        return null;
      }

      const options: TranslateOptions = {
        signal,
        task: "translate",
        sourceLanguage,
        targetLanguage,
        onDownloadProgress: this.onDownloadProgress,
      };
      const result = provider.translate
        ? provider.translate(text, options)
        : provider.generate(translatePrompt(text, options), options);

      const textNode = document.createTextNode("");
      this.#output.append(textNode);
      const translated = await collectText(
        result,
        (delta) => textNode.appendData(delta),
        signal
      );
      this.#translation = translated.trim();
      textNode.data = this.#translation;
      this.#pair.textContent = sourceLanguage
        ? `${sourceLanguage} → ${targetLanguage}`
        : `→ ${targetLanguage}`;
      this.#pair.hidden = !this.#translation;
      this.setState("done", "Translation ready.");
      this.emit("ai-complete", {
        text: this.#translation,
        sourceLanguage,
        targetLanguage,
      });
      return this.#translation;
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
    const hasResult = Boolean(this.#translation);
    const stopHadFocus = this.shadowRoot?.activeElement === this.#stop;
    this.#run.disabled = this.availability === "unavailable";
    this.#stop.hidden = !busy;
    this.#toggle.hidden = busy || !hasResult;
    this.#copy.hidden = busy || !hasResult;
    if (stopHadFocus && !busy) this.#run.focus();
  }
}

define("ai-translate", AiTranslate);

declare global {
  interface HTMLElementTagNameMap {
    "ai-translate": AiTranslate;
  }
}
