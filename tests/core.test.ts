import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AIUnavailableError,
  PROVIDER_CHANGE_EVENT,
  chromeBuiltInProvider,
  collectText,
  createHttpProvider,
  getDefaultProvider,
  onDefaultProviderChange,
  setDefaultProvider,
  toProvider,
} from "@ai-wc/core";
import { clearChromeGlobals } from "./helpers";

const g = globalThis as Record<string, unknown>;

afterEach(() => {
  clearChromeGlobals();
  setDefaultProvider(null);
});

async function* chunks(...parts: string[]) {
  for (const p of parts) yield p;
}

describe("provider helpers", () => {
  it("wraps a bare generate function", () => {
    const fn = async () => "hi";
    const provider = toProvider(fn);
    expect(provider.generate).toBe(fn);
    expect(() => toProvider({} as never)).toThrow(TypeError);
  });

  it("collects strings, promises, async iterables and ReadableStreams", async () => {
    expect(await collectText("a")).toBe("a");
    expect(await collectText(Promise.resolve("b"))).toBe("b");
    const deltas: string[] = [];
    expect(
      await collectText(chunks("x", "y", "z"), (d) => deltas.push(d))
    ).toBe("xyz");
    expect(deltas).toEqual(["x", "y", "z"]);
    const stream = new ReadableStream<string>({
      start(c) {
        c.enqueue("s1");
        c.enqueue("s2");
        c.close();
      },
    });
    expect(await collectText(stream)).toBe("s1s2");
  });

  it("rejects with AbortError when the signal aborts, even if the provider hangs", async () => {
    const controller = new AbortController();
    const pending = collectText(
      new Promise<string>(() => {}),
      undefined,
      controller.signal
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("default provider registry", () => {
  it("defaults to Chrome Built-in AI and is shared via globalThis", () => {
    expect(getDefaultProvider()).toBe(chromeBuiltInProvider);
    const listener = vi.fn();
    const off = onDefaultProviderChange(listener);
    const windowListener = vi.fn();
    window.addEventListener(PROVIDER_CHANGE_EVENT, windowListener);
    setDefaultProvider(async () => "custom");
    expect(getDefaultProvider().name).toBeTruthy();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(windowListener).toHaveBeenCalledTimes(1);
    off();
    window.removeEventListener(PROVIDER_CHANGE_EVENT, windowListener);
    const registry =
      g[Symbol.for("ai-wc.provider-registry") as unknown as string];
    expect(registry).toBeTruthy();
  });
});

describe("chromeBuiltInProvider", () => {
  it("reports unavailable when no Chrome AI globals exist", async () => {
    expect(await chromeBuiltInProvider.availability!("text")).toBe(
      "unavailable"
    );
    expect(await chromeBuiltInProvider.availability!("summarize")).toBe(
      "unavailable"
    );
    expect(await chromeBuiltInProvider.availability!("image")).toBe(
      "unavailable"
    );
    await expect(
      collectText(chromeBuiltInProvider.generate("hi", {}))
    ).rejects.toBeInstanceOf(AIUnavailableError);
  });

  it("uses the Summarizer global and destroys the session", async () => {
    const destroy = vi.fn();
    const create = vi.fn(async () => ({
      summarize: async (text: string) => `S:${text}`,
      destroy,
    }));
    g.Summarizer = { availability: async () => "downloadable", create };
    expect(await chromeBuiltInProvider.availability!("summarize")).toBe(
      "downloadable"
    );
    const out = await collectText(
      chromeBuiltInProvider.summarize!("text", {
        type: "tldr",
        length: "short",
        context: "ctx",
      })
    );
    expect(out).toBe("S:text");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tldr",
        length: "short",
        sharedContext: "ctx",
        format: "plain-text",
      })
    );
    expect(destroy).toHaveBeenCalled();
  });

  it("falls back to the legacy self.ai.summarizer namespace", async () => {
    g.ai = {
      summarizer: {
        capabilities: async () => ({ available: "readily" }),
        create: async () => ({ summarize: async () => "legacy summary" }),
      },
    };
    expect(await chromeBuiltInProvider.availability!("summarize")).toBe(
      "available"
    );
    expect(await collectText(chromeBuiltInProvider.summarize!("t", {}))).toBe(
      "legacy summary"
    );
  });

  it("streams LanguageModel output with history and responseConstraint", async () => {
    const promptStreaming = vi.fn(() => chunks("he", "llo"));
    const create = vi.fn(async () => ({
      prompt: vi.fn(),
      promptStreaming,
      destroy: vi.fn(),
    }));
    g.LanguageModel = { availability: async () => "available", create };
    const schema = { type: "object" };
    const out = await collectText(
      chromeBuiltInProvider.generate("again", {
        system: "be nice",
        responseSchema: schema,
        messages: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hey" },
          { role: "user", content: "again" },
        ],
      })
    );
    expect(out).toBe("hello");
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        initialPrompts: [
          { role: "system", content: "be nice" },
          { role: "user", content: "hi" },
          { role: "assistant", content: "hey" },
        ],
      })
    );
    expect(promptStreaming).toHaveBeenCalledWith(
      "again",
      expect.objectContaining({ responseConstraint: schema })
    );
  });

  it("falls back to legacy self.ai.languageModel and asks for JSON in the prompt", async () => {
    const prompt = vi.fn(async () => "{}");
    g.ai = {
      languageModel: {
        capabilities: async () => ({ available: "after-download" }),
        create: async () => ({ prompt }),
      },
    };
    expect(await chromeBuiltInProvider.availability!("text")).toBe(
      "downloadable"
    );
    expect(await chromeBuiltInProvider.availability!("image")).toBe(
      "unavailable"
    );
    await collectText(
      chromeBuiltInProvider.generate("fill", {
        responseSchema: { type: "object" },
      })
    );
    expect(String((prompt.mock.calls[0] as unknown[])[0])).toContain(
      "Respond ONLY with JSON"
    );
  });

  it("describes images with multimodal expectedInputs", async () => {
    const prompt = vi.fn(async () => "  A red bicycle leaning on a wall.  ");
    const availability = vi.fn(async () => "available");
    const create = vi.fn(async () => ({ prompt, destroy: vi.fn() }));
    g.LanguageModel = { availability, create };
    expect(await chromeBuiltInProvider.availability!("image")).toBe(
      "available"
    );
    expect(availability).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedInputs: expect.arrayContaining([{ type: "image" }]),
      })
    );
    const img = document.createElement("img");
    const text = await chromeBuiltInProvider.describeImage!(img, {});
    expect(text).toBe("A red bicycle leaning on a wall.");
    const [input] = prompt.mock.calls[0] as unknown as [
      { content: { type: string; value: unknown }[] }[],
    ];
    expect(input[0].content[1]).toEqual({ type: "image", value: img });
  });
});

describe("createHttpProvider (AI Router transport)", () => {
  it("posts JSON and reads a JSON reply", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ text: "routed" }), {
          headers: { "content-type": "application/json" },
        })
    );
    const provider = createHttpProvider({
      url: "/ai",
      fetch: fetchMock as typeof fetch,
      headers: { "x-key": "1" },
    });
    expect(await collectText(provider.generate("p", { task: "chat" }))).toBe(
      "routed"
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/ai");
    expect(JSON.parse(String(init.body))).toMatchObject({
      prompt: "p",
      task: "chat",
    });
    expect((init.headers as Record<string, string>)["x-key"]).toBe("1");
  });

  it("streams plain text and server-sent events", async () => {
    const enc = new TextEncoder();
    const body = (...parts: string[]) =>
      new ReadableStream<Uint8Array>({
        start(c) {
          for (const p of parts) c.enqueue(enc.encode(p));
          c.close();
        },
      });
    const plain = createHttpProvider({
      url: "/ai",
      fetch: (async () =>
        new Response(body("a", "b"), {
          headers: { "content-type": "text/plain" },
        })) as typeof fetch,
    });
    expect(await collectText(plain.generate("p", {}))).toBe("ab");
    const sse = createHttpProvider({
      url: "/ai",
      fetch: (async () =>
        new Response(
          body(
            'data: {"delta":"he"}\n',
            'data: {"delta":"y"}\n',
            "data: [DONE]\n"
          ),
          {
            headers: { "content-type": "text/event-stream" },
          }
        )) as typeof fetch,
    });
    expect(await collectText(sse.generate("p", {}))).toBe("hey");
  });
});
