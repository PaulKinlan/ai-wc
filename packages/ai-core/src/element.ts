import { getDefaultProvider, onDefaultProviderChange } from "./registry.js";
import {
  toProvider,
  type AIProvider,
  type Availability,
  type Capability,
  type ProviderLike,
} from "./provider.js";

export type AIState = "idle" | "loading" | "done" | "error" | "unavailable";

/**
 * Shared design tokens. Uses `light-dark()` with a `prefers-color-scheme`
 * fallback for engines that support `color-scheme` but not `light-dark()`.
 * Override any `--ai-*` custom property from the page to theme components.
 */
export const baseStyles = /* css */ `
:host {
  --_accent-l: #0b57d0; --_accent-d: #a8c7fa;
  --_on-accent-l: #ffffff; --_on-accent-d: #062e6f;
  --_surface-l: #ffffff; --_surface-d: #1f1f1f;
  --_surface2-l: #f0f4f9; --_surface2-d: #2d2f31;
  --_text-l: #1f1f1f; --_text-d: #e3e3e3;
  --_muted-l: #444746; --_muted-d: #c4c7c5;
  --_border-l: #747775; --_border-d: #8e918f;
  --_danger-l: #b3261e; --_danger-d: #f2b8b5;
  --_accent: var(--_accent-l); --_on-accent: var(--_on-accent-l);
  --_surface: var(--_surface-l); --_surface2: var(--_surface2-l);
  --_text: var(--_text-l); --_muted: var(--_muted-l);
  --_border: var(--_border-l); --_danger: var(--_danger-l);
  color-scheme: light dark;
  display: block;
  box-sizing: border-box;
  font: inherit;
  color: var(--ai-text, var(--_text));
  background: var(--ai-surface, var(--_surface));
  border: 1px solid var(--ai-border, var(--_border));
  border-radius: var(--ai-radius, 12px);
  padding: 0.75rem;
}
@media (prefers-color-scheme: dark) {
  :host {
    --_accent: var(--_accent-d); --_on-accent: var(--_on-accent-d);
    --_surface: var(--_surface-d); --_surface2: var(--_surface2-d);
    --_text: var(--_text-d); --_muted: var(--_muted-d);
    --_border: var(--_border-d); --_danger: var(--_danger-d);
  }
}
@supports (color: light-dark(white, black)) {
  :host {
    --_accent: light-dark(var(--_accent-l), var(--_accent-d));
    --_on-accent: light-dark(var(--_on-accent-l), var(--_on-accent-d));
    --_surface: light-dark(var(--_surface-l), var(--_surface-d));
    --_surface2: light-dark(var(--_surface2-l), var(--_surface2-d));
    --_text: light-dark(var(--_text-l), var(--_text-d));
    --_muted: light-dark(var(--_muted-l), var(--_muted-d));
    --_border: light-dark(var(--_border-l), var(--_border-d));
    --_danger: light-dark(var(--_danger-l), var(--_danger-d));
  }
}
:host([hidden]) { display: none; }
*, *::before, *::after { box-sizing: border-box; }
button {
  font: inherit;
  min-block-size: 2.25rem;
  padding: 0.4rem 0.95rem;
  border-radius: 999px;
  border: 1px solid var(--ai-border, var(--_border));
  background: var(--ai-surface-2, var(--_surface2));
  color: var(--ai-text, var(--_text));
  cursor: pointer;
}
button.primary {
  background: var(--ai-accent, var(--_accent));
  color: var(--ai-on-accent, var(--_on-accent));
  border-color: transparent;
}
button:disabled { opacity: 0.55; cursor: not-allowed; }
button:focus-visible, textarea:focus-visible, input:focus-visible, select:focus-visible, [tabindex]:focus-visible {
  outline: 3px solid var(--ai-accent, var(--_accent));
  outline-offset: 2px;
}
textarea, input, select {
  font: inherit;
  inline-size: 100%;
  padding: 0.5rem;
  color: var(--ai-text, var(--_text));
  background: var(--ai-surface, var(--_surface));
  border: 1px solid var(--ai-border, var(--_border));
  border-radius: 8px;
}
label { font-weight: 600; display: block; margin-block-end: 0.25rem; }
.actions { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; margin-block: 0.5rem; }
.status { color: var(--ai-muted, var(--_muted)); font-size: 0.875em; min-block-size: 1.25em; margin: 0.25rem 0 0; }
:host([state="error"]) .status, :host([state="unavailable"]) .status { color: var(--ai-danger, var(--_danger)); }
.output { white-space: pre-wrap; overflow-wrap: anywhere; }
.output:empty { display: none; }
.visually-hidden {
  position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap;
}
`;

const templates = new WeakMap<object, HTMLTemplateElement>();

/**
 * Base class for @ai-wc elements: provider resolution, AbortSignal lifecycle,
 * availability probing and an `aria-live` status region.
 */
export abstract class AIElement extends HTMLElement {
  /** Capability probed via `provider.availability()`. */
  protected abstract readonly capability: Capability;

  #provider: AIProvider | null = null;
  #controller: AbortController | null = null;
  #unsubscribe: (() => void) | null = null;
  #availabilityRun = 0;
  #state: AIState = "idle";
  #availability: Availability = "available";
  protected readonly statusEl: HTMLElement;

  /**
   * @param css component styles (static, trusted)
   * @param html component markup (static, trusted; never model output). Must
   *   contain an element with `role="status"`.
   */
  constructor(css: string, html: string) {
    super();
    const root = this.attachShadow({ mode: "open", delegatesFocus: true });
    const ctor = this.constructor;
    let template = templates.get(ctor);
    if (!template) {
      template = document.createElement("template");
      template.innerHTML = `<style>${baseStyles}${css}</style>${html}`;
      templates.set(ctor, template);
    }
    root.append(template.content.cloneNode(true));
    const status = root.querySelector<HTMLElement>('[role="status"]');
    if (!status) throw new Error("AIElement template needs a status region");
    this.statusEl = status;
  }

  /** Provider for this element; falls back to `setDefaultProvider()`/Chrome. */
  get provider(): AIProvider | null {
    return this.#provider;
  }
  set provider(value: ProviderLike | null) {
    this.#provider = value ? toProvider(value) : null;
    if (this.isConnected) void this.refreshAvailability();
  }

  protected get activeProvider(): AIProvider {
    return this.#provider ?? getDefaultProvider();
  }

  get state(): AIState {
    return this.#state;
  }

  get availability(): Availability {
    return this.#availability;
  }

  /** True while a request is in flight. */
  get busy(): boolean {
    return this.#controller !== null;
  }

  connectedCallback(): void {
    this.setAttribute("state", this.#state);
    this.#unsubscribe?.();
    this.#unsubscribe = onDefaultProviderChange(() => {
      if (!this.#provider) void this.refreshAvailability();
    });
    void this.refreshAvailability();
    this.updateControls();
  }

  disconnectedCallback(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
    this.abort();
  }

  /** Cancels the in-flight request, if any. */
  abort(): void {
    const controller = this.#controller;
    if (!controller) return;
    this.#controller = null;
    controller.abort();
    this.updateControls();
  }

  /** Aborts any previous run and returns a fresh signal for a new one. */
  protected beginRun(): AbortSignal {
    this.#controller?.abort();
    const controller = new AbortController();
    this.#controller = controller;
    this.updateControls();
    return controller.signal;
  }

  /** Marks the run owning `signal` as finished (no-op for stale runs). */
  protected endRun(signal: AbortSignal): void {
    if (this.#controller?.signal === signal) {
      this.#controller = null;
      this.updateControls();
    }
  }

  async refreshAvailability(): Promise<Availability> {
    const run = ++this.#availabilityRun;
    const provider = this.activeProvider;
    let result: Availability;
    try {
      result = this.supports(provider)
        ? await this.probeAvailability(provider)
        : "unavailable";
    } catch {
      result = "unavailable";
    }
    if (run !== this.#availabilityRun) return result;
    this.#availability = result;
    this.setAttribute("availability", result);
    if (result === "unavailable") {
      this.abort();
      this.setState("unavailable", this.unavailableMessage(provider));
    } else if (this.#state === "unavailable" || this.#state === "idle") {
      this.setState(
        "idle",
        result === "available"
          ? ""
          : "The on-device model will download the first time you use this."
      );
    }
    return result;
  }

  protected setState(state: AIState, message?: string): void {
    this.#state = state;
    if (this.isConnected) this.setAttribute("state", state);
    if (message !== undefined) this.statusEl.textContent = message;
    this.updateControls();
  }

  protected announce(message: string): void {
    this.statusEl.textContent = message;
  }

  protected readonly onDownloadProgress = (fraction: number): void => {
    this.announce(`Downloading model… ${Math.round(fraction * 100)}%`);
  };

  /** Re-evaluates disabled states etc. Override in subclasses. */
  protected updateControls(): void {}

  protected unavailableMessage(provider: AIProvider): string {
    const name = provider.name ?? "The AI provider";
    return `${name} is unavailable in this browser. Set a provider to enable this feature.`;
  }

  /** Asks the provider whether the needed capability is usable. */
  protected async probeAvailability(
    provider: AIProvider
  ): Promise<Availability> {
    return provider.availability
      ? provider.availability(this.capability)
      : "available";
  }

  /** Whether `provider` can serve this element at all. Override if needed. */
  protected supports(_provider: AIProvider): boolean {
    return true;
  }

  protected emit<T>(type: string, detail: T): void {
    this.dispatchEvent(
      new CustomEvent<T>(type, { detail, bubbles: true, composed: true })
    );
  }

  protected errorMessage(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;
    return "Something went wrong.";
  }

  /** Resolves `for`/`target` attributes to an element in this tree. */
  protected resolveTarget<T extends Element>(
    attribute: string,
    fallback: () => T | null
  ): T | null {
    const value = this.getAttribute(attribute);
    if (value) {
      const root = this.getRootNode() as Document | ShadowRoot;
      const scope: ParentNode =
        typeof (root as ParentNode).querySelector === "function"
          ? root
          : document;
      if (attribute === "for") {
        return (
          (scope.querySelector(`#${cssEscape(value)}`) as T | null) ??
          (document.getElementById(value) as T | null)
        );
      }
      return scope.querySelector(value) as T | null;
    }
    return fallback();
  }
}

export function cssEscape(value: string): string {
  const css = (globalThis as { CSS?: { escape?: (v: string) => string } }).CSS;
  if (css?.escape) return css.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}

/** Defines a custom element once (safe when several bundles include it). */
export function define(name: string, ctor: CustomElementConstructor): void {
  if (!customElements.get(name)) customElements.define(name, ctor);
}
