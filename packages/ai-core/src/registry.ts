import { chromeBuiltInProvider } from "./chrome.js";
import {
  toProvider,
  type AIProvider,
  type GenerateOptions,
  type ProviderLike,
} from "./provider.js";

/** Fired on the bus (and `window`) whenever the default provider changes. */
export const PROVIDER_CHANGE_EVENT = "ai-wc-provider-change";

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
 * of its own. Pass `null` to go back to Chrome Built-in AI.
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
  /** Endpoint, e.g. your port-authority AI Router route. */
  url: string;
  name?: string;
  headers?:
    | Record<string, string>
    | (() => Record<string, string> | Promise<Record<string, string>>);
  /** Customise the JSON request body. */
  body?: (prompt: string, options: GenerateOptions) => unknown;
  fetch?: typeof fetch;
}

function pickText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    for (const key of ["text", "delta", "output", "content", "response"]) {
      if (typeof v[key] === "string") return v[key] as string;
    }
  }
  return "";
}

/**
 * A transport hook for HTTP AI routers (such as a port-authority AI Router).
 * POSTs `{ prompt, task, system, messages, responseSchema }` and accepts a
 * JSON body (`{ text }`), a streamed plain-text body, or Server-Sent Events.
 */
export function createHttpProvider(options: HttpProviderOptions): AIProvider {
  const doFetch =
    options.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  return {
    name: options.name ?? "HTTP AI Router",
    generate(prompt, opts = {}) {
      return (async function* () {
        const headers =
          typeof options.headers === "function"
            ? await options.headers()
            : (options.headers ?? {});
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
              if (data === "[DONE]") return;
              try {
                yield pickText(JSON.parse(data));
              } catch {
                yield data;
              }
            }
          }
        } finally {
          reader.releaseLock();
        }
      })();
    },
  };
}
