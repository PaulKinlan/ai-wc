import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultProvider } from "@ai-wc/core";
import { AiProviderElement } from "../packages/ai-provider/src/ai-provider";
import "../packages/ai-summarize/src/ai-summarize";
import { clearChromeGlobals, flush } from "./helpers";

const g = globalThis as Record<string, unknown>;

afterEach(() => {
  document.body.replaceChildren();
  clearChromeGlobals();
  setDefaultProvider(null);
});

describe("<ai-provider>", () => {
  it("scopes providers cleanly across Shadow DOM with nested precedence", async () => {
    expect(customElements.get("ai-provider")).toBe(AiProviderElement);
    const outer = document.createElement("ai-provider");
    outer.provider = async () => "outer-result";
    const inner = document.createElement("ai-provider");
    inner.provider = async () => "inner-result";

    const sumOuter = document.createElement("ai-summarize");
    sumOuter.textContent = "Text A";
    const sumInner = document.createElement("ai-summarize");
    sumInner.textContent = "Text B";

    inner.append(sumInner);
    outer.append(sumOuter, inner);
    document.body.append(outer);
    await flush();

    expect(await sumOuter.summarize()).toBe("outer-result");
    expect(await sumInner.summarize()).toBe("inner-result");

    inner.provider = async () => "updated-inner";
    await flush();
    expect(await sumInner.summarize()).toBe("updated-inner");
  });

  it("supports mode='hybrid' falling back to HTTP endpoint when Chrome AI is absent", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ text: "http-fallback-summary" }), {
          headers: { "content-type": "application/json" },
        })
    );
    const prevFetch = g.fetch;
    g.fetch = fetchMock;

    try {
      const providerEl = document.createElement("ai-provider");
      providerEl.setAttribute("mode", "hybrid");
      providerEl.setAttribute("url", "/api/ai");
      const sum = document.createElement("ai-summarize");
      sum.textContent = "Fallback content";
      providerEl.append(sum);
      document.body.append(providerEl);
      await flush();

      expect(sum.availability).toBe("available");
      expect(await sum.summarize()).toBe("http-fallback-summary");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      g.fetch = prevFetch;
    }
  });
});
