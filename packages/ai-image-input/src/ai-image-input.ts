import {
  AIElement,
  AIUnavailableError,
  define,
  isAbortError,
  raceAbort,
  type AIProvider,
  type Availability,
  type GenerateImageOptions,
} from "@ai-wc/core";

export * from "@ai-wc/core";

export type GenerateImageHandler = (
  prompt: string,
  options: GenerateImageOptions
) => Promise<Blob>;

const css = /* css */ `
.row { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }
.row input[type="file"] { flex: 1 1 11rem; inline-size: 100%; max-inline-size: 100%; min-inline-size: 0; }
#preview-wrap {
  margin-block-start: 0.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  align-items: flex-start;
}
#preview {
  max-inline-size: 100%;
  max-block-size: 14rem;
  border-radius: 8px;
  border: 1px solid var(--ai-border, var(--_border));
}
dialog {
  border: 1px solid var(--ai-border, var(--_border));
  border-radius: var(--ai-radius, 12px);
  background: var(--ai-surface, var(--_surface));
  color: var(--ai-text, var(--_text));
  inline-size: min(26rem, calc(100vw - 2rem));
  padding: 1rem;
}
dialog::backdrop { background: rgba(0, 0, 0, 0.45); }
dialog h3 { margin: 0 0 0.5rem; font-size: 1.05em; }
`;

const html = /* html */ `
<div class="row">
  <input type="file" id="file" accept="image/*" part="file-input" aria-label="Choose image">
  <button type="button" id="open-gen" part="generate-button" hidden>Generate with AI</button>
</div>
<div id="preview-wrap" part="preview" hidden>
  <img id="preview" alt="Selected image preview">
  <button type="button" id="clear" part="clear-button">Clear image</button>
</div>
<dialog id="dialog" part="dialog" aria-labelledby="dlg-title">
  <form method="dialog" id="gen-form">
    <h3 id="dlg-title">Generate image with AI</h3>
    <label for="prompt">Prompt</label>
    <textarea id="prompt" rows="3" part="textarea" placeholder="Describe the image you want to create…"></textarea>
    <div class="actions">
      <button type="submit" class="primary" id="submit" part="button">Generate</button>
      <button type="button" id="stop" part="stop-button" hidden>Stop</button>
      <button type="button" id="cancel" part="dismiss-button">Cancel</button>
    </div>
  </form>
</dialog>
<progress class="download-progress" data-download-progress max="1" value="0" hidden></progress>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
`;

function extensionForMime(mime: string): string {
  if (mime.includes("svg")) return "svg";
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("webp")) return "webp";
  return "png";
}

/**
 * `<ai-image-input>` is a form-associated `<input type="file" accept="image/*">`
 * with an optional `<dialog>` to generate an image through a plugged-in
 * `generateImage` handler or provider. Revokes ObjectURLs automatically.
 *
 * Events: `ai-start`, `ai-abort`, `ai-complete` ({ file, blob }), `ai-error`,
 * `change`.
 */
export class AiImageInput extends AIElement {
  static formAssociated = true;
  static observedAttributes = ["disabled", "accept"];
  protected readonly capability = "generate-image" as const;

  #internals: ElementInternals;
  #generateImage: GenerateImageHandler | null = null;
  #fileInput: HTMLInputElement;
  #openGen: HTMLButtonElement;
  #previewWrap: HTMLElement;
  #previewImg: HTMLImageElement;
  #dialog: HTMLDialogElement;
  #promptEl: HTMLTextAreaElement;
  #submitBtn: HTMLButtonElement;
  #stopBtn: HTMLButtonElement;
  #file: File | null = null;
  #objectUrl: string | null = null;

  constructor() {
    super(css, html);
    this.#internals = this.attachInternals();
    const root = this.shadowRoot!;
    this.#fileInput = root.querySelector("#file")!;
    this.#openGen = root.querySelector("#open-gen")!;
    this.#previewWrap = root.querySelector("#preview-wrap")!;
    this.#previewImg = root.querySelector("#preview")!;
    this.#dialog = root.querySelector("#dialog")!;
    this.#promptEl = root.querySelector("#prompt")!;
    this.#submitBtn = root.querySelector("#submit")!;
    this.#stopBtn = root.querySelector("#stop")!;

    this.#fileInput.addEventListener("change", () => {
      const file = this.#fileInput.files?.[0] ?? null;
      this.#setFile(file);
      if (file) {
        this.setState("done", `Selected ${file.name}.`);
        this.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    this.#openGen.addEventListener("click", () => this.#openDialog());
    root.querySelector("#clear")!.addEventListener("click", () => {
      this.#clearFile();
      this.setState("idle", "Cleared image.");
      this.dispatchEvent(new Event("change", { bubbles: true }));
    });
    root.querySelector("#gen-form")!.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.generate();
    });
    this.#stopBtn.addEventListener("click", () => this.abort());
    root.querySelector("#cancel")!.addEventListener("click", () => this.#closeDialog());
    this.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.busy) {
        event.preventDefault();
        this.abort();
      }
    });
  }

  get generateImage(): GenerateImageHandler | null {
    return this.#generateImage;
  }
  set generateImage(handler: GenerateImageHandler | null) {
    this.#generateImage = handler;
    if (this.isConnected) void this.refreshAvailability();
    else this.updateControls();
  }

  get value(): File | null {
    return this.#file;
  }

  get name(): string {
    return this.getAttribute("name") ?? "";
  }

  disconnectedCallback(): void {
    this.#revokeObjectUrl();
    super.disconnectedCallback();
  }

  attributeChangedCallback(
    name: string,
    _old: string | null,
    value: string | null
  ): void {
    if (name === "accept") {
      this.#fileInput.accept = value || "image/*";
    } else if (name === "disabled") {
      this.updateControls();
    }
  }

  formDisabledCallback(disabled: boolean): void {
    this.#fileInput.disabled = disabled;
    this.#openGen.disabled = disabled;
  }

  formResetCallback(): void {
    this.#clearFile();
    this.setState("idle", "");
  }

  formStateRestoreCallback(state: string | File | FormData | null): void {
    if (state instanceof File) this.#setFile(state);
  }

  protected supports(provider: AIProvider): boolean {
    return Boolean(this.#generateImage || provider.generateImage);
  }

  protected async probeAvailability(
    provider: AIProvider
  ): Promise<Availability> {
    if (this.#generateImage) return "available";
    return super.probeAvailability(provider);
  }

  protected unavailableMessage(): string {
    return "Choose an image file, or configure generateImage / an image provider for AI generation.";
  }

  async generate(prompt = this.#promptEl.value): Promise<File | null> {
    const clean = prompt.trim();
    if (!clean) {
      this.setState("idle", "Enter an image prompt first.");
      this.#promptEl.focus();
      return null;
    }
    const handler: GenerateImageHandler | undefined =
      this.#generateImage ??
      this.activeProvider.generateImage?.bind(this.activeProvider);
    if (!handler) {
      this.setState("error", "No image generation handler is configured.");
      return null;
    }

    const signal = this.beginRun("generate-image");
    this.setState("loading", "Generating image…");
    try {
      const blob = await raceAbort(
        handler(clean, {
          signal,
          onDownloadProgress: this.onDownloadProgress,
        }),
        signal
      );
      if (!(blob instanceof Blob)) {
        throw new AIUnavailableError("Image handler must resolve to a Blob.");
      }
      const ext = extensionForMime(blob.type || "image/png");
      const file = new File([blob], `generated.${ext}`, {
        type: blob.type || "image/png",
      });
      this.#setFile(file);
      this.#closeDialog();
      this.setState("done", "Generated image ready.");
      this.emit("ai-complete", { file, blob });
      this.dispatchEvent(new Event("change", { bubbles: true }));
      return file;
    } catch (error) {
      if (isAbortError(error, signal)) return null;
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    } finally {
      this.endRun(signal);
    }
  }

  #openDialog(): void {
    if (typeof this.#dialog.showModal === "function") {
      try {
        this.#dialog.showModal();
      } catch {
        this.#dialog.setAttribute("open", "");
      }
    } else {
      this.#dialog.setAttribute("open", "");
    }
    this.#promptEl.focus();
  }

  #closeDialog(): void {
    if (typeof this.#dialog.close === "function") {
      try {
        this.#dialog.close();
      } catch {
        this.#dialog.removeAttribute("open");
      }
    } else {
      this.#dialog.removeAttribute("open");
    }
  }

  #revokeObjectUrl(): void {
    if (this.#objectUrl && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(this.#objectUrl);
    }
    this.#objectUrl = null;
  }

  #setFile(file: File | null): void {
    this.#revokeObjectUrl();
    this.#file = file;
    this.#internals.setFormValue(file);
    if (!file) {
      this.#previewWrap.hidden = true;
      this.#previewImg.removeAttribute("src");
      return;
    }
    if (typeof URL.createObjectURL === "function") {
      this.#objectUrl = URL.createObjectURL(file);
      this.#previewImg.src = this.#objectUrl;
    }
    this.#previewWrap.hidden = false;
  }

  #clearFile(): void {
    this.#fileInput.value = "";
    this.#setFile(null);
  }

  protected updateControls(): void {
    const busy = this.busy;
    const disabled = this.hasAttribute("disabled");
    const canGenerate = this.supports(this.activeProvider) && this.availability !== "unavailable";
    this.#fileInput.disabled = disabled;
    this.#openGen.hidden = !canGenerate;
    this.#openGen.disabled = disabled || busy;
    this.#submitBtn.disabled = busy || !canGenerate;
    this.#stopBtn.hidden = !busy;
  }
}

define("ai-image-input", AiImageInput);

declare global {
  interface HTMLElementTagNameMap {
    "ai-image-input": AiImageInput;
  }
}
