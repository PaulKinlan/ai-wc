import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AIUnavailableError,
  PROVIDER_CHANGE_EVENT,
  chromeBuiltInProvider,
  collectText,
  createFallbackProvider,
  createHttpProvider,
  createOpenAIProvider,
  getChromeAICapabilities,
  getDefaultProvider,
  onDefaultProviderChange,
  renderSafeMarkdown,
  renderWordDiff,
  setDefaultProvider,
  toProvider,
} from "@ai-wc/core";
import { XSS, clearChromeGlobals } from "./helpers";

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

  it("supports describeImage and generateImage over HTTP", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ text: "A sunny mountain" }), {
          headers: { "content-type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(new Blob(["pngdata"], { type: "image/png" }), {
          headers: { "content-type": "image/png" },
        })
      );
    const provider = createHttpProvider({
      url: "/ai",
      imageGenerationUrl: "/ai/image",
      fetch: fetchMock as typeof fetch,
    });
    const caption = await provider.describeImage!(
      new Blob(["x"], { type: "image/png" }),
      {}
    );
    expect(caption).toBe("A sunny mountain");
    const generated = await provider.generateImage!("A peak", {});
    expect(generated).toBeInstanceOf(Blob);
    expect(generated.type).toBe("image/png");
  });
});

describe("createFallbackProvider, createOpenAIProvider & Chrome 7-API support", () => {
  it("delegates to first non-unavailable provider and falls through on AIUnavailableError", async () => {
    const fallback = createFallbackProvider(
      {
        name: "local",
        availability: async (cap) => (cap === "image" ? "unavailable" : "available"),
        generate() {
          throw new AIUnavailableError();
        },
      },
      {
        name: "cloud",
        generate: async (p) => `cloud:${p}`,
        describeImage: async () => "cloud-alt",
      }
    );
    expect(await fallback.availability!("image")).toBe("available");
    expect(await collectText(fallback.generate("hi", {}))).toBe("cloud:hi");
    expect(
      await fallback.describeImage!(new Blob(["x"], { type: "image/png" }), {})
    ).toBe("cloud-alt");
  });

  it("streams OpenAI-compatible SSE responses and JSON schemas", async () => {
    const enc = new TextEncoder();
    const fetchMock = vi.fn(async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"hel"}}]}\n'));
            c.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"lo"}}]}\n'));
            c.enqueue(enc.encode("data: [DONE]\n"));
            c.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } }
      )
    );
    const openai = createOpenAIProvider({
      baseUrl: "https://api.example.test/v1",
      apiKey: "sk-test",
      model: "gpt-4o-mini",
      fetch: fetchMock as typeof fetch,
    });
    expect(await collectText(openai.generate("say hi", { system: "sys" }))).toBe(
      "hello"
    );
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.example.test/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
  });

  it("supports Chrome Translator, LanguageDetector, Writer, Rewriter, Proofreader & persistent sessions", async () => {
    g.Translator = {
      availability: async () => "available",
      create: async () => ({ translate: async (t: string) => `ES:${t}`, destroy: vi.fn() }),
    };
    g.LanguageDetector = {
      availability: async () => "available",
      create: async () => ({
        detect: async () => [{ detectedLanguage: "ja", confidence: 0.99 }],
        destroy: vi.fn(),
      }),
    };
    g.Writer = {
      availability: async () => "available",
      create: async () => ({ write: async (p: string) => `W:${p}`, destroy: vi.fn() }),
    };
    g.Rewriter = {
      availability: async () => "available",
      create: async () => ({ rewrite: async (t: string) => `R:${t}`, destroy: vi.fn() }),
    };
    g.Proofreader = {
      availability: async () => "available",
      create: async () => ({
        proofread: async () => ({ correctedInput: "Fixed.", corrections: [] }),
        destroy: vi.fn(),
      }),
    };
    g.LanguageModel = {
      availability: async () => "available",
      create: async () => ({
        inputUsage: 10,
        inputQuota: 2048,
        prompt: async (q: string) => `ans:${q}`,
        destroy: vi.fn(),
      }),
    };

    const caps = await getChromeAICapabilities();
    expect(caps.translator).toBe("available");
    expect(caps.languageDetector).toBe("available");
    expect(caps.writer).toBe("available");
    expect(caps.rewriter).toBe("available");
    expect(caps.proofreader).toBe("available");

    expect(
      await collectText(
        chromeBuiltInProvider.translate!("hi", {
          sourceLanguage: "en",
          targetLanguage: "es",
        })
      )
    ).toBe("ES:hi");
    expect(
      (await chromeBuiltInProvider.detectLanguage!("こんにちは"))[0].detectedLanguage
    ).toBe("ja");
    expect(await collectText(chromeBuiltInProvider.write!("note", {}))).toBe("W:note");
    expect(await collectText(chromeBuiltInProvider.rewrite!("draft", {}))).toBe("R:draft");
    expect(
      (await chromeBuiltInProvider.proofread!("teh", {})).correctedInput
    ).toBe("Fixed.");

    const session = await chromeBuiltInProvider.createChatSession!({});
    expect(session.inputQuota).toBe(2048);
    expect(await collectText(session.prompt("q"))).toBe("ans:q");
    session.destroy?.();
  });

  it("renders safe Markdown and word diffs with zero HTML injection", () => {
    const md = document.createElement("div");
    renderSafeMarkdown(md, `Safe **bold** [link](https://example.test) [bad](javascript:alert(1)) ${XSS}`);
    expect(md.querySelector("strong")?.textContent).toBe("bold");
    expect(md.querySelector("a")?.getAttribute("href")).toBe("https://example.test");
    expect(md.querySelectorAll("a")).toHaveLength(1);
    expect(md.querySelector("img, script, b")).toBeNull();
    expect(g.__pwned).toBeUndefined();

    const diff = document.createElement("div");
    renderWordDiff(diff, "teh old fox", "the new fox");
    expect(Array.from(diff.querySelectorAll("del"), (el) => el.textContent)).toEqual([
      "teh",
      "old",
    ]);
    expect(Array.from(diff.querySelectorAll("ins"), (el) => el.textContent)).toEqual([
      "the",
      "new",
    ]);
  });
});
