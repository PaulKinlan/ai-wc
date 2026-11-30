import {
  AI_PROVIDER_CONTEXT,
  PROVIDER_READY_EVENT,
  chromeBuiltInProvider,
  ContextRequestEvent,
  createFallbackProvider,
  createHttpProvider,
  createOpenAIProvider,
  define,
  toProvider,
  type AIProvider,
  type ProviderLike,
} from "@ai-wc/core";

export * from "@ai-wc/core";

export type ProviderMode = "built-in" | "hybrid" | "http" | "openai";

const css = /* css */ `
:host { display: contents; }
:host([hidden]) { display: none !important; }
`;

let sharedSheet: CSSStyleSheet | null | undefined;
function applyContentsStyles(root: ShadowRoot): void {
  if (
    "adoptedStyleSheets" in root &&
    typeof CSSStyleSheet !== "undefined" &&
    typeof CSSStyleSheet.prototype?.replaceSync === "function"
  ) {
    if (sharedSheet === undefined) {
      try {
        const s = new CSSStyleSheet();
        s.replaceSync(css);
        sharedSheet = s;
      } catch {
        sharedSheet = null;
      }
    }
    if (sharedSheet) {
      root.adoptedStyleSheets = [sharedSheet];
      root.append(document.createElement("slot"));
      return;
    }
  }
  const style = document.createElement("style");
  style.textContent = css;
  const slot = document.createElement("slot");
  root.append(style, slot);
}

/**
 * `<ai-provider>` declaratively provides an `AIProvider` to all descendant
 * `@ai-wc/*` elements via the WCCG `context-request` protocol (across Shadow DOM).
 *
 * Attributes: `mode` ("built-in" | "hybrid" | "http" | "openai"), `url`,
 * `image-url`, `image-generation-url`, `model`, `api-key`, `name`.
 */
export class AiProviderElement extends HTMLElement {
  static observedAttributes = [
    "mode",
    "url",
    "image-url",
    "image-generation-url",
    "model",
    "api-key",
    "name",
  ];

  #customProvider: AIProvider | null = null;
  #headers:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>)
    | undefined;
  #resolved: AIProvider = chromeBuiltInProvider;
  #subscribers = new Set<(value: AIProvider | null) => void>();

  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    applyContentsStyles(root);
    this.addEventListener("context-request", this.#onContextRequest as EventListener);
  }

  /** Programmatic override (highest precedence within this `<ai-provider>` subtree). */
  get provider(): AIProvider | null {
    return this.#customProvider;
  }
  set provider(value: ProviderLike | null) {
    this.#customProvider = value ? toProvider(value) : null;
    this.#rebuild();
  }

  get headers() {
    return this.#headers;
  }
  set headers(
    value:
      | Record<string, string>
      | (() => Record<string, string> | Promise<Record<string, string>>)
      | undefined
  ) {
    this.#headers = value;
    this.#rebuild();
  }

  get resolvedProvider(): AIProvider {
    return this.#resolved;
  }

  connectedCallback(): void {
    this.#rebuild();
    document.dispatchEvent(new Event(PROVIDER_READY_EVENT));
  }

  disconnectedCallback(): void {
    for (const cb of this.#subscribers) cb(null);
    this.#subscribers.clear();
  }

  attributeChangedCallback(): void {
    this.#rebuild();
  }

  #onContextRequest = (event: ContextRequestEvent<AIProvider | null>) => {
    if (event.context !== AI_PROVIDER_CONTEXT) return;
    event.stopPropagation();
    if (event.subscribe) {
      this.#subscribers.add(event.callback);
      event.callback(this.#resolved, () => {
        this.#subscribers.delete(event.callback);
      });
    } else {
      event.callback(this.#resolved);
    }
  };

  #buildRemote(): AIProvider | null {
    const mode = (this.getAttribute("mode") || "built-in") as ProviderMode;
    const url = this.getAttribute("url")?.trim();
    const model = this.getAttribute("model")?.trim();
    const apiKey = this.getAttribute("api-key") ?? undefined;
    const name = this.getAttribute("name")?.trim() || undefined;
    const imageUrl = this.getAttribute("image-url")?.trim() || undefined;
    const imageGenerationUrl =
      this.getAttribute("image-generation-url")?.trim() || undefined;

    if (mode === "openai" || (mode === "hybrid" && model)) {
      if (!model) return null;
      return createOpenAIProvider({
        baseUrl: url || undefined,
        apiKey,
        model,
        name,
        headers: this.#headers,
      });
    }
    if ((mode === "http" || mode === "hybrid") && url) {
      return createHttpProvider({
        url,
        imageUrl,
        imageGenerationUrl,
        name,
        headers: this.#headers,
      });
    }
    return null;
  }

  #rebuild(): void {
    const mode = (this.getAttribute("mode") || "built-in") as ProviderMode;
    if (this.#customProvider) {
      this.#resolved = this.#customProvider;
    } else if (mode === "http" || mode === "openai") {
      this.#resolved = this.#buildRemote() ?? chromeBuiltInProvider;
    } else if (mode === "hybrid") {
      const remote = this.#buildRemote();
      this.#resolved = remote
        ? createFallbackProvider(chromeBuiltInProvider, remote)
        : chromeBuiltInProvider;
    } else {
      this.#resolved = chromeBuiltInProvider;
    }
    for (const cb of this.#subscribers) cb(this.#resolved);
    this.dispatchEvent(
      new CustomEvent("ai-provider-change", {
        detail: { provider: this.#resolved },
        bubbles: true,
        composed: true,
      })
    );
  }
}

define("ai-provider", AiProviderElement);

declare global {
  interface HTMLElementTagNameMap {
    "ai-provider": AiProviderElement;
  }
}
