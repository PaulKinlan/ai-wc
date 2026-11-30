import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultProvider } from "@ai-wc/core";
import { AiTranslate } from "../packages/ai-translate/src/ai-translate";
import { $, XSS, clearChromeGlobals, flush, shadow, shadowCss } from "./helpers";

const g = globalThis as Record<string, unknown>;

afterEach(() => {
  document.body.replaceChildren();
  clearChromeGlobals();
  setDefaultProvider(null);
});

describe("<ai-translate>", () => {
  it("registers, auto-detects language, streams safely, and toggles/copies output", async () => {
    expect(customElements.get("ai-translate")).toBe(AiTranslate);
    const el = document.createElement("ai-translate");
    el.setAttribute("target-language", "en");
    el.textContent = "Bonjour";
    el.provider = {
      generate: vi.fn(),
      detectLanguage: vi.fn(async () => [{ detectedLanguage: "fr", confidence: 0.99 }]),
      translate: vi.fn(async function* () {
        yield "Hello ";
        yield XSS;
      }),
    };
    document.body.append(el);
    expect(shadowCss(el)).toContain("light-dark(");
    await flush();

    const result = await el.translateText();
    expect(result).toBe(`Hello ${XSS}`);
    expect($(el, "#output").textContent).toBe(`Hello ${XSS}`);
    expect(shadow(el).querySelector("#output img, #output script, #output b")).toBeNull();
    expect(g.__pwned).toBeUndefined();
    expect($(el, "#pair").textContent).toBe("fr → en");

    $<HTMLButtonElement>(el, "#toggle").click();
    expect($(el, "#output").hidden).toBe(true);
  });

  it("skips redundant translation when source and target match", async () => {
    const el = document.createElement("ai-translate");
    el.setAttribute("source-language", "es");
    el.setAttribute("target-language", "es");
    el.textContent = "Hola";
    el.provider = async () => "should not run";
    document.body.append(el);
    await flush();

    expect(await el.translateText()).toBeNull();
    expect($(el, '[role="status"]').textContent).toContain('"es"');
  });
});
