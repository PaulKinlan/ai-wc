import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setDefaultProvider } from "@ai-wc/core";
import { AiSummarize } from "../packages/ai-summarize/src/ai-summarize";
import {
  $,
  XSS,
  clearChromeGlobals,
  flush,
  gatedProvider,
  hangingProvider,
  shadowCss,
  waitFor,
} from "./helpers";

const g = globalThis as Record<string, unknown>;

function make(html = "Some long article text.") {
  const el = document.createElement("ai-summarize");
  el.textContent = html;
  return el;
}

beforeAll(() => {
  expect(customElements.get("ai-summarize")).toBe(AiSummarize);
});

afterEach(() => {
  document.body.replaceChildren();
  clearChromeGlobals();
  setDefaultProvider(null);
});

describe("<ai-summarize>", () => {
  it("renders an accessible shadow DOM with light-dark theming", () => {
    const el = make();
    document.body.append(el);
    const status = $(el, '[role="status"]');
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect($(el, "#output").getAttribute("role")).toBe("region");
    expect($(el, "#output").getAttribute("aria-label")).toBe("Summary");
    expect($<HTMLButtonElement>(el, "#run").type).toBe("button");
    const css = shadowCss(el);
    expect(css).toContain("color-scheme: light dark");
    expect(css).toContain("light-dark(");
  });

  it("supports for= target, renders markdown bullet lists safely, and reveals Copy button", async () => {
    const p = document.createElement("p");
    p.id = "article";
    p.textContent = "Source paragraph text.";
    const el = make("");
    el.setAttribute("for", "article");
    el.provider = {
      summarize: async () => "- Point one\n- Point two",
      generate: vi.fn(),
    };
    document.body.append(p, el);
    await flush();
    expect(el.sourceText).toBe("Source paragraph text.");
    const copyBtn = $<HTMLButtonElement>(el, "#copy");
    expect(copyBtn.hidden).toBe(true);
    await el.summarize();
    expect($(el, "#output ul")).toBeTruthy();
    expect(el.shadowRoot!.querySelectorAll("#output li")).toHaveLength(2);
    expect(copyBtn.hidden).toBe(false);
  });

  it("shows an unavailable state without Chrome AI or a provider", async () => {
    const el = make();
    document.body.append(el);
    await waitFor(() => el.getAttribute("state") === "unavailable");
    expect($<HTMLButtonElement>(el, "#run").disabled).toBe(true);
    expect($(el, '[role="status"]').textContent).toMatch(/unavailable/i);
    expect(await el.summarize()).toBeNull();
  });

  it("summarizes slotted text with a generate() provider and renders it as text", async () => {
    const el = make("Article body");
    const generate = vi.fn(async (_prompt: string) => XSS);
    el.provider = { generate };
    document.body.append(el);
    await flush();
    expect(el.getAttribute("state")).toBe("idle");
    const result = await el.summarize();
    expect(result).toBe(XSS);
    expect(generate.mock.calls[0][0]).toContain("Article body");
    const output = $(el, "#output");
    expect(output.textContent).toBe(XSS);
    expect(output.querySelector("img, script, b")).toBeNull();
    expect(g.__pwned).toBeUndefined();
    expect(el.getAttribute("state")).toBe("done");
    expect($(el, '[role="status"]').textContent).toBe("Summary ready.");
  });

  it("accepts a bare function provider and reads a target textarea", async () => {
    document.body.innerHTML = `<textarea id="src">Target text</textarea>`;
    const el = make("");
    el.setAttribute("target", "#src");
    const fn = vi.fn(
      async (prompt: string) => `sum(${prompt.includes("Target text")})`
    );
    el.provider = fn;
    document.body.append(el);
    expect(await el.summarize()).toBe("sum(true)");
  });

  it("prefers provider.summarize() and passes Summarizer options", async () => {
    const summarize = vi.fn(async function* (text: string) {
      yield "a ";
      yield text;
    });
    const el = make("xyz");
    el.setAttribute("type", "tldr");
    el.setAttribute("length", "short");
    el.setAttribute("context", "news");
    el.provider = { generate: vi.fn(), summarize };
    document.body.append(el);
    expect(await el.summarize()).toBe("a xyz");
    expect(summarize).toHaveBeenCalledWith(
      "xyz",
      expect.objectContaining({
        type: "tldr",
        length: "short",
        context: "news",
        format: "plain-text",
      })
    );
  });

  it("uses setDefaultProvider() when no element provider is set", async () => {
    setDefaultProvider(async () => "from default");
    const el = make();
    document.body.append(el);
    await flush();
    expect(await el.summarize()).toBe("from default");
  });

  it("uses the Chrome Summarizer global by default", async () => {
    g.Summarizer = {
      availability: async () => "available",
      create: async () => ({ summarize: async (t: string) => `chrome:${t}` }),
    };
    const el = make("hello");
    document.body.append(el);
    await flush();
    expect(await el.summarize()).toBe("chrome:hello");
  });

  it("aborts the in-flight request on disconnect", async () => {
    const { provider, signals } = hangingProvider();
    const el = make();
    el.provider = provider;
    document.body.append(el);
    await flush();
    const run = el.summarize();
    await flush();
    expect(signals[0].aborted).toBe(false);
    el.remove();
    expect(signals[0].aborted).toBe(true);
    expect(await run).toBeNull();
  });

  it("aborts the previous run when re-run and streams the new one", async () => {
    const gated = gatedProvider(["first ", "second"]);
    const el = make();
    el.provider = gated.provider;
    document.body.append(el);
    await flush();
    const run1 = el.summarize();
    await flush();
    expect($(el, "#output").getAttribute("aria-busy")).toBe("true");
    expect($(el, "#output").textContent).toBe("first ");
    const run2 = el.summarize();
    expect(gated.calls[0].options.signal!.aborted).toBe(true);
    gated.release();
    expect(await run1).toBeNull();
    expect(await run2).toBe("first second");
    expect($(el, "#output").getAttribute("aria-busy")).toBe("false");
  });

  it("Stop button and Escape cancel a run", async () => {
    const { provider, signals } = hangingProvider();
    const el = make();
    el.provider = provider;
    document.body.append(el);
    await flush();
    const stop = $<HTMLButtonElement>(el, "#stop");
    expect(stop.hidden).toBe(true);
    void el.summarize();
    await flush();
    expect(stop.hidden).toBe(false);
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    expect(signals[0].aborted).toBe(true);
    expect(stop.hidden).toBe(true);
    expect($(el, '[role="status"]').textContent).toBe("Summary stopped.");
  });
});
