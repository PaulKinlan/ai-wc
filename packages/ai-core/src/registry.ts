import {
  ALT_TEXT_PROMPT,
  chromeBuiltInProvider,
  parseProofreadResponse,
  proofreadPrompt,
} from "./chrome.js";
import {
  AIUnavailableError,
  collectText,
  toProvider,
  type AIChatSession,
  type AIProvider,
  type Availability,
  type AvailabilityOptions,
  type Capability,
  type ChatMessage,
  type ChatSessionOptions,
  type DescribeImageOptions,
  type DetectedLanguage,
  type GenerateImageOptions,
  type GenerateOptions,
  type GenerateResult,
  type ImageSource,
  type ProviderLike,
} from "./provider.js";

/** Fired on the bus (and `window`) whenever the default provider changes. */
export const PROVIDER_CHANGE_EVENT = "ai-wc-provider-change";

/** Fired on `document` when an `<ai-provider>` element upgrades and connects. */
export const PROVIDER_READY_EVENT = "ai-wc-provider-ready";

/** WCCG Context Protocol key for `<ai-provider>` ancestor resolution. */
export const AI_PROVIDER_CONTEXT = Symbol.for("ai-wc.provider-context");

export type ContextCallback<T> = (value: T, unsubscribe?: () => void) => void;

/**
 * Standard WCCG Context Protocol request event dispatched across Shadow DOM
 * boundaries (`bubbles: true, composed: true`).
 */
export class ContextRequestEvent<T = unknown> extends Event {
  readonly context: unknown;
  readonly callback: ContextCallback<T>;
  readonly subscribe: boolean;

  constructor(
    context: unknown,
    callback: ContextCallback<T>,
    subscribe = false
  ) {
    super("context-request", { bubbles: true, composed: true });
    this.context = context;
    this.callback = callback;
    this.subscribe = subscribe;
  }
}

// Stored on globalThis so separately bundled components share one registry.
const STORE_KEY = Symbol.for("ai-wc.provider-registry");

interface Registry {
  provider: AIProvider | null;
  bus: EventTarget;
}

function registry(): Registry {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  let reg = g[STORE_KEY];
  if (!reg) {
    reg = { provider: null, bus: new EventTarget() };
    g[STORE_KEY] = reg;
  }
  return reg;
}

/**
 * Sets the provider used by every component that has no `provider` property
 * or `<ai-provider>` ancestor. Pass `null` to go back to Chrome Built-in AI.
 */
export function setDefaultProvider(provider: ProviderLike | null): void {
  const reg = registry();
  reg.provider = provider ? toProvider(provider) : null;
  reg.bus.dispatchEvent(new Event(PROVIDER_CHANGE_EVENT));
  const win = globalThis as unknown as { dispatchEvent?: (e: Event) => void };
  if (typeof win.dispatchEvent === "function") {
    win.dispatchEvent(new Event(PROVIDER_CHANGE_EVENT));
  }
}

export function getDefaultProvider(): AIProvider {
  return registry().provider ?? chromeBuiltInProvider;
}

export function onDefaultProviderChange(listener: () => void): () => void {
  const { bus } = registry();
  bus.addEventListener(PROVIDER_CHANGE_EVENT, listener);
  return () => bus.removeEventListener(PROVIDER_CHANGE_EVENT, listener);
}

export interface HttpProviderOptions {
  /** Endpoint, e.g. your port-authority AI Router or Cloudflare Worker route. */
  url: string;
  /** Optional dedicated URL for vision (`describeImage`); defaults to `url`. */
  imageUrl?: string;
  /** Optional dedicated URL for `generateImage`. */
  imageGenerationUrl?: string;
  supportsImageGeneration?: boolean;
  name?: string;
  headers?:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>);
  /** Customise the JSON request body. */
  body?: (prompt: string, options: GenerateOptions) => unknown;
  fetch?: typeof fetch;
}

export interface OpenAIProviderOptions {
  /** Base URL (without trailing `/chat/completions`), e.g. `https://api.openai.com/v1` or `http://localhost:11434/v1`. */
  baseUrl?: string;
  apiKey?: string | (() => string | Promise<string>);
  model: string;
  name?: string;
  headers?:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>);
  fetch?: typeof fetch;
}

function pickText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    const choices = v.choices as
      | Array<{
          delta?: { content?: string };
          message?: { content?: string };
        }>
      | undefined;
    if (Array.isArray(choices) && choices[0]) {
      const content =
        choices[0].delta?.content ?? choices[0].message?.content ?? "";
      if (typeof content === "string") return content;
    }
    for (const key of ["text", "delta", "output", "content", "response"]) {
      if (typeof v[key] === "string") return v[key] as string;
    }
  }
  return "";
}

async function resolveHeaders(
  headers?: HttpProviderOptions["headers"]
): Promise<Record<string, string>> {
  if (!headers) return {};
  return typeof headers === "function" ? headers() : headers;
}

async function* readSseOrTextStream(
  res: Response
): AsyncIterable<string> {
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("application/json") || !res.body) {
    yield pickText(await res.json());
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const sse = type.includes("text/event-stream");
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (!sse) {
        if (text) yield text;
        continue;
      }
      buffer += text;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") {
          if (data === "[DONE]") return;
          continue;
        }
        try {
          const parsed = pickText(JSON.parse(data));
          if (parsed) yield parsed;
        } catch {
          yield data;
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(new Error("Could not read image blob."));
      reader.readAsDataURL(blob);
    });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const b64 = btoa(binary);
  return `data:${blob.type || "image/png"};base64,${b64}`;
}

/** Converts an `ImageSource` to a data URL, surfacing CORS errors clearly. */
export async function imageSourceToDataUrl(
  image: ImageSource
): Promise<string> {
  if (image instanceof Blob) return blobToDataUrl(image);
  if (
    typeof HTMLImageElement !== "undefined" &&
    image instanceof HTMLImageElement
  ) {
    const src = image.currentSrc || image.src;
    if (src.startsWith("data:")) return src;
    if (!image.complete && typeof image.decode === "function") {
      await image.decode().catch(() => {});
    }
    const w = image.naturalWidth || image.width || 300;
    const h = image.naturalHeight || image.height || 300;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");
    ctx.drawImage(image, 0, 0, w, h);
    try {
      return canvas.toDataURL("image/png");
    } catch {
      throw new Error(
        'Cannot encode cross-origin image pixels. Add crossorigin="anonymous" with CORS headers or pass a Blob.'
      );
    }
  }
  if (
    typeof HTMLCanvasElement !== "undefined" &&
    image instanceof HTMLCanvasElement
  ) {
    return image.toDataURL("image/png");
  }
  if (
    typeof OffscreenCanvas !== "undefined" &&
    image instanceof OffscreenCanvas
  ) {
    return blobToDataUrl(await image.convertToBlob({ type: "image/png" }));
  }
  // ImageBitmap fallback
  const bitmap = image as ImageBitmap;
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  return canvas.toDataURL("image/png");
}

function base64ToBlob(b64: string, mimeType = "image/png"): Blob {
  if (b64.startsWith("data:")) {
    const [meta, body = ""] = b64.split(",", 2);
    const mimeMatch = meta.match(/data:([^;]+)/);
    mimeType = mimeMatch?.[1] ?? mimeType;
    b64 = body;
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

/**
 * A transport hook for HTTP AI routers (such as a port-authority AI Router).
 * POSTs `{ prompt, task, system, messages, responseSchema }` and accepts JSON,
 * streamed plain text, or Server-Sent Events. Also supports `describeImage`
 * and optional `generateImage`.
 */
export function createHttpProvider(options: HttpProviderOptions): AIProvider {
  const doFetch =
    options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

  const provider: AIProvider = {
    name: options.name ?? "HTTP AI Router",

    generate(prompt, opts = {}) {
      return (async function* () {
        const headers = await resolveHeaders(options.headers);
        const { signal, task, system, messages, responseSchema } = opts;
        const body = options.body
          ? options.body(prompt, opts)
          : { prompt, task, system, messages, responseSchema };
        const res = await doFetch(options.url, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
          signal,
        });
        if (!res.ok) throw new Error(`AI router responded ${res.status}`);
        yield* readSseOrTextStream(res);
      })();
    },

    async describeImage(
      image: ImageSource,
      opts: DescribeImageOptions = {}
    ): Promise<string> {
      const headers = await resolveHeaders(options.headers);
      const dataUrl = await imageSourceToDataUrl(image);
      const res = await doFetch(options.imageUrl ?? options.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({
          task: "alt-text",
          prompt: opts.prompt ?? ALT_TEXT_PROMPT,
          image: dataUrl,
        }),
        signal: opts.signal,
      });
      if (!res.ok) throw new Error(`AI router responded ${res.status}`);
      const type = res.headers.get("content-type") ?? "";
      if (type.includes("application/json")) {
        return pickText(await res.json()).trim();
      }
      return (await res.text()).trim();
    },
  };

  if (options.imageGenerationUrl || options.supportsImageGeneration) {
    provider.generateImage = async (
      prompt: string,
      opts: GenerateImageOptions = {}
    ): Promise<Blob> => {
      const headers = await resolveHeaders(options.headers);
      const res = await doFetch(options.imageGenerationUrl ?? options.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({
          task: "generate-image",
          prompt,
          width: opts.width,
          height: opts.height,
          aspectRatio: opts.aspectRatio,
        }),
        signal: opts.signal,
      });
      if (!res.ok) throw new Error(`Image endpoint responded ${res.status}`);
      const type = res.headers.get("content-type") ?? "";
      if (type.startsWith("image/")) return res.blob();
      const json = (await res.json()) as {
        image?: string;
        data?: string;
        mimeType?: string;
      };
      const raw = json.image ?? json.data;
      if (!raw) throw new Error("Image endpoint did not return image data.");
      return base64ToBlob(raw, json.mimeType ?? "image/png");
    };
  }

  return provider;
}

/**
 * Zero-dependency OpenAI-compatible `/chat/completions` provider (works with
 * OpenAI, Cloudflare Workers AI compat endpoint, OpenRouter, Ollama, vLLM, etc.).
 */
export function createOpenAIProvider(
  options: OpenAIProviderOptions
): AIProvider {
  const baseUrl = (options.baseUrl ?? "https://api.openai.com/v1").replace(
    /\/+$/,
    ""
  );
  const doFetch =
    options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

  async function authHeaders(): Promise<Record<string, string>> {
    const custom = await resolveHeaders(options.headers);
    const key =
      typeof options.apiKey === "function"
        ? await options.apiKey()
        : options.apiKey;
    return {
      "content-type": "application/json",
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...custom,
    };
  }

  return {
    name: options.name ?? `OpenAI (${options.model})`,

    generate(prompt: string, opts: GenerateOptions = {}) {
      return (async function* () {
        const headers = await authHeaders();
        const messages: ChatMessage[] = [];
        if (opts.system) messages.push({ role: "system", content: opts.system });
        if (opts.messages?.length) {
          for (const m of opts.messages) {
            if (m.role !== "system") messages.push(m);
          }
        } else {
          messages.push({ role: "user", content: prompt });
        }
        const payload: Record<string, unknown> = {
          model: options.model,
          messages,
          stream: true,
        };
        if (opts.responseSchema) {
          payload.response_format = {
            type: "json_schema",
            json_schema: {
              name: "ai_wc_response",
              schema: opts.responseSchema,
              strict: true,
            },
          };
        }
        const res = await doFetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal: opts.signal,
        });
        if (!res.ok) throw new Error(`OpenAI API responded ${res.status}`);
        yield* readSseOrTextStream(res);
      })();
    },

    async describeImage(
      image: ImageSource,
      opts: DescribeImageOptions = {}
    ): Promise<string> {
      const headers = await authHeaders();
      const dataUrl = await imageSourceToDataUrl(image);
      const res = await doFetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: options.model,
          stream: false,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: opts.prompt ?? ALT_TEXT_PROMPT },
                { type: "image_url", image_url: { url: dataUrl } },
              ],
            },
          ],
        }),
        signal: opts.signal,
      });
      if (!res.ok) throw new Error(`OpenAI API responded ${res.status}`);
      return pickText(await res.json()).trim();
    },
  };
}

function providerSupportsCapability(
  provider: AIProvider,
  capability: Capability
): boolean {
  if (capability === "image") return Boolean(provider.describeImage);
  if (capability === "detect-language") return Boolean(provider.detectLanguage);
  if (capability === "generate-image") return Boolean(provider.generateImage);
  return true;
}

async function resolveProviderAvailability(
  provider: AIProvider,
  capability: Capability,
  options?: AvailabilityOptions
): Promise<Availability> {
  if (!providerSupportsCapability(provider, capability)) return "unavailable";
  if (!provider.availability) return "available";
  try {
    return await provider.availability(capability, options);
  } catch {
    return "unavailable";
  }
}

/**
 * Composes multiple providers into a fallback chain (for example, local Chrome
 * Built-in AI first and an HTTP/OpenAI server router second). Resolves the first
 * non-unavailable provider per capability and falls through on `AIUnavailableError`.
 */
export function createFallbackProvider(
  ...inputProviders: ProviderLike[]
): AIProvider {
  const providers = inputProviders.map((p) => toProvider(p));
  if (!providers.length) {
    throw new TypeError("createFallbackProvider requires at least one provider.");
  }

  async function pickCandidates(
    capability: Capability,
    options?: AvailabilityOptions
  ): Promise<AIProvider[]> {
    const usable: AIProvider[] = [];
    for (const p of providers) {
      const status = await resolveProviderAvailability(p, capability, options);
      if (status !== "unavailable") usable.push(p);
    }
    return usable;
  }

  function tryStream(
    capability: Capability,
    options: AvailabilityOptions | undefined,
    invoke: (p: AIProvider) => GenerateResult
  ): AsyncIterable<string> {
    return (async function* () {
      const candidates = await pickCandidates(capability, options);
      if (!candidates.length) {
        throw new AIUnavailableError(
          `No configured provider supports "${capability}".`
        );
      }
      let lastError: unknown;
      for (const provider of candidates) {
        let emitted = false;
        try {
          const out = await invoke(provider);
          if (typeof out === "string") {
            yield out;
            return;
          }
          if (
            typeof (out as AsyncIterable<string>)[Symbol.asyncIterator] ===
            "function"
          ) {
            for await (const chunk of out as AsyncIterable<string>) {
              emitted = true;
              yield chunk;
            }
            return;
          }
          if (typeof (out as ReadableStream<string>).getReader === "function") {
            const reader = (out as ReadableStream<string>).getReader();
            try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                emitted = true;
                yield value;
              }
            } finally {
              reader.releaseLock();
            }
            return;
          }
          return;
        } catch (err) {
          if (!emitted && err instanceof AIUnavailableError) {
            lastError = err;
            continue;
          }
          throw err;
        }
      }
      throw lastError ?? new AIUnavailableError();
    })();
  }

  async function tryAsync<T>(
    capability: Capability,
    options: AvailabilityOptions | undefined,
    invoke: (p: AIProvider) => Promise<T>
  ): Promise<T> {
    const candidates = await pickCandidates(capability, options);
    if (!candidates.length) {
      throw new AIUnavailableError(
        `No configured provider supports "${capability}".`
      );
    }
    let lastError: unknown;
    for (const provider of candidates) {
      try {
        return await invoke(provider);
      } catch (err) {
        if (err instanceof AIUnavailableError) {
          lastError = err;
          continue;
        }
        throw err;
      }
    }
    throw lastError ?? new AIUnavailableError();
  }

  const label = providers
    .map((p) => p.name)
    .filter(Boolean)
    .join(" → ");

  return {
    name: label || "Fallback provider",

    async availability(
      capability: Capability,
      options?: AvailabilityOptions
    ): Promise<Availability> {
      for (const p of providers) {
        const status = await resolveProviderAvailability(p, capability, options);
        if (status !== "unavailable") return status;
      }
      return "unavailable";
    },

    generate(prompt, opts = {}) {
      return tryStream("text", undefined, (p) => p.generate(prompt, opts));
    },

    summarize(text, opts = {}) {
      return tryStream("summarize", undefined, (p) =>
        p.summarize ? p.summarize(text, opts) : p.generate(text, opts)
      );
    },

    translate(text, opts) {
      return tryStream(
        "translate",
        {
          sourceLanguage: opts.sourceLanguage,
          targetLanguage: opts.targetLanguage,
        },
        (p) =>
          p.translate
            ? p.translate(text, opts)
            : p.generate(
                `Translate from ${opts.sourceLanguage ?? "auto"} into ${opts.targetLanguage}:\n\n${text}`,
                opts
              )
      );
    },

    detectLanguage(text, opts = {}): Promise<DetectedLanguage[]> {
      return tryAsync("detect-language", undefined, (p) => {
        if (!p.detectLanguage) throw new AIUnavailableError();
        return p.detectLanguage(text, opts);
      });
    },

    write(prompt, opts = {}) {
      return tryStream("write", undefined, (p) =>
        p.write ? p.write(prompt, opts) : p.generate(prompt, opts)
      );
    },

    rewrite(text, opts = {}) {
      return tryStream("rewrite", undefined, (p) =>
        p.rewrite ? p.rewrite(text, opts) : p.generate(text, opts)
      );
    },

    proofread(text, opts = {}) {
      return tryAsync("proofread", undefined, async (p) => {
        if (p.proofread) return p.proofread(text, opts);
        return chromeBuiltInProviderFallbackProofread(p, text, opts);
      });
    },

    describeImage(image, opts = {}) {
      return tryAsync("image", undefined, (p) => {
        if (!p.describeImage) throw new AIUnavailableError();
        return p.describeImage(image, opts);
      });
    },

    generateImage(prompt, opts = {}) {
      return tryAsync("generate-image", undefined, (p) => {
        if (!p.generateImage) throw new AIUnavailableError();
        return p.generateImage(prompt, opts);
      });
    },

    async createChatSession(opts: ChatSessionOptions = {}): Promise<AIChatSession> {
      return tryAsync("text", undefined, async (p) => {
        if (p.createChatSession) return p.createChatSession(opts);
        throw new AIUnavailableError();
      });
    },
  };
}

async function chromeBuiltInProviderFallbackProofread(
  provider: AIProvider,
  text: string,
  opts: Parameters<NonNullable<AIProvider["proofread"]>>[1]
) {
  const raw = await collectText(
    provider.generate(proofreadPrompt(text, opts), {
      signal: opts?.signal,
      task: "proofread",
    }),
    undefined,
    opts?.signal
  );
  return parseProofreadResponse(raw, text);
}
