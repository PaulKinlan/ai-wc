import type { AIProvider, GenerateOptions } from "@ai-wc/core";

/** Lets pending promises and microtasks settle. */
export async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

export async function waitFor(
  predicate: () => boolean,
  timeout = 1000
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export interface Call {
  prompt: string;
  options: GenerateOptions;
}

/**
 * A provider whose stream yields the first chunk immediately and the rest
 * only after `release()` — handy for testing streaming and aborts.
 */
export function gatedProvider(chunks: string[]) {
  const calls: Call[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider: AIProvider = {
    name: "gated",
    generate(prompt, options) {
      calls.push({ prompt, options });
      return (async function* () {
        yield chunks[0];
        await gate;
        for (const chunk of chunks.slice(1)) yield chunk;
      })();
    },
  };
  return { provider, calls, release: () => release() };
}

/** Never-resolving provider that records its signals. */
export function hangingProvider() {
  const signals: AbortSignal[] = [];
  const provider: AIProvider = {
    name: "hanging",
    generate(_prompt, options) {
      if (options.signal) signals.push(options.signal);
      return new Promise<string>(() => {});
    },
  };
  return { provider, signals };
}

export function shadow(el: Element): ShadowRoot {
  if (!el.shadowRoot) throw new Error("no shadow root");
  return el.shadowRoot;
}

export function $<T extends Element = HTMLElement>(
  el: Element,
  selector: string
): T {
  const found = shadow(el).querySelector<T>(selector);
  if (!found) throw new Error(`missing ${selector}`);
  return found;
}

export const XSS = `<img src=x onerror="globalThis.__pwned=1"><script>globalThis.__pwned=1</script><b>bold</b>`;

export function clearChromeGlobals(): void {
  const g = globalThis as Record<string, unknown>;
  delete g.LanguageModel;
  delete g.Summarizer;
  delete g.ai;
}
