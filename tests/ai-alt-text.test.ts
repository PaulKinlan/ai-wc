import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultProvider } from "@ai-wc/core";
import { AiAltText } from "../packages/ai-alt-text/src/ai-alt-text";
import { $, XSS, clearChromeGlobals, flush, shadow, shadowCss, waitFor } from "./helpers";

const g = globalThis as Record<string, unknown>;

function make() {
  const el = document.createElement("ai-alt-text");
  const img = document.createElement("img");
  img.src = "https://example.test/cat.png";
  el.append(img);
  return { el, img };
}

afterEach(() => {
  document.body.replaceChildren();
  clearChromeGlobals();
  setDefaultProvider(null);
});

describe("<ai-alt-text>", () => {
  it("registers with accessible structure", () => {
    expect(customElements.get("ai-alt-text")).toBe(AiAltText);
    const { el } = make();
    document.body.append(el);
    expect($(el, '[role="status"]').getAttribute("aria-live")).toBe("polite");
    expect($(el, "#review").getAttribute("role")).toBe("group");
    expect($(el, "label[for=alt]").textContent).toBe("Suggested alt text");
    expect(shadowCss(el)).toContain("light-dark(");
  });

  it("updates character counter and marks >125 chars with .over", async () => {
    const { el } = make();
    const longAlt = "A".repeat(130);
    el.describeImage = async () => longAlt;
    document.body.append(el);
    await flush();
    await el.suggest();
    const count = $(el, "#char-count");
    expect(count.textContent).toBe("130 / 125 chars");
    expect(count.classList.contains("over")).toBe(true);

    const textarea = $<HTMLTextAreaElement>(el, "#alt");
    textarea.value = "Short alt";
    textarea.dispatchEvent(new Event("input"));
    expect(count.textContent).toBe("9 / 125 chars");
    expect(count.classList.contains("over")).toBe(false);
  });

  it("is unavailable when neither Chrome AI nor a vision handler exists", async () => {
    const { el } = make();
    el.provider = { generate: async () => "text only" };
    document.body.append(el);
    await waitFor(() => el.getAttribute("state") === "unavailable");
    expect($<HTMLButtonElement>(el, "#suggest").disabled).toBe(true);
    expect($(el, '[role="status"]').textContent).toMatch(
      /no image description handler/i
    );
  });

  it("suggests via describeImage handler and applies only after acceptance", async () => {
    const { el, img } = make();
    img.alt = "old";
    const handler = vi.fn(async () => "Image of a ginger cat asleep on a sofa");
    el.describeImage = handler;
    document.body.append(el);
    await flush();
    const applied = vi.fn();
    el.addEventListener("ai-alt-applied", applied);

    await el.suggest();
    expect(handler).toHaveBeenCalledWith(
      img,
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    const textarea = $<HTMLTextAreaElement>(el, "#alt");
    expect(textarea.value).toBe("A ginger cat asleep on a sofa");
    expect($(el, "#review").hidden).toBe(false);
    expect(img.alt).toBe("old");

    textarea.value = "A ginger cat asleep on a blue sofa";
    $<HTMLButtonElement>(el, "#apply").click();
    expect(img.alt).toBe("A ginger cat asleep on a blue sofa");
    expect(applied).toHaveBeenCalledTimes(1);
    expect($(el, "#review").hidden).toBe(true);
    expect($(el, '[role="status"]').textContent).toBe("Alt text applied.");
  });

  it("dismiss leaves the image untouched", async () => {
    const { el, img } = make();
    el.provider = { generate: vi.fn(), describeImage: async () => "A dog" };
    document.body.append(el);
    await flush();
    await el.suggest();
    $<HTMLButtonElement>(el, "#dismiss").click();
    expect(img.hasAttribute("alt")).toBe(false);
    expect($(el, "#review").hidden).toBe(true);
  });

  it("renders suggestions as text, never HTML", async () => {
    const { el } = make();
    el.describeImage = async () => XSS;
    document.body.append(el);
    await flush();
    await el.suggest();
    expect(
      shadow(el).querySelector("#review img, #review script, #review b")
    ).toBeNull();
    expect(g.__pwned).toBeUndefined();
  });

  it("supports a for= target and Chrome multimodal LanguageModel by default", async () => {
    const prompt = vi.fn(async () => "A mountain lake at dawn");
    g.LanguageModel = {
      availability: async () => "available",
      create: vi.fn(async () => ({ prompt })),
    };
    const img = document.createElement("img");
    img.id = "photo";
    const el = document.createElement("ai-alt-text");
    el.setAttribute("for", "photo");
    document.body.append(img, el);
    await waitFor(() => el.availability === "available");
    expect(await el.suggest()).toBe("A mountain lake at dawn");
    const [[input]] = prompt.mock.calls as unknown as [
      [{ content: { type: string; value: unknown }[] }[]],
    ];
    expect(
      input[0].content.some((c) => c.type === "image" && c.value === img)
    ).toBe(true);
  });

  it("aborts the handler on disconnect", async () => {
    const { el } = make();
    let seen: AbortSignal | undefined;
    el.describeImage = (_img, { signal }) => {
      seen = signal;
      return new Promise(() => {});
    };
    document.body.append(el);
    await flush();
    const run = el.suggest();
    await flush();
    el.remove();
    expect(seen?.aborted).toBe(true);
    expect(await run).toBeNull();
  });

  it("keyboard: Ctrl+Enter applies, Escape dismisses", async () => {
    const { el, img } = make();
    el.describeImage = async () => "A sunset";
    document.body.append(el);
    await flush();
    await el.suggest();
    const textarea = $<HTMLTextAreaElement>(el, "#alt");
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        bubbles: true,
        composed: true,
      })
    );
    expect(img.alt).toBe("A sunset");
    await el.suggest();
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    expect($(el, "#review").hidden).toBe(true);
  });
});
