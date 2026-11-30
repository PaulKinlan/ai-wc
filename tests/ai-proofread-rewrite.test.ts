import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultProvider } from "@ai-wc/core";
import { AiProofread } from "../packages/ai-proofread/src/ai-proofread";
import { AiRewrite } from "../packages/ai-rewrite/src/ai-rewrite";
import { $, XSS, clearChromeGlobals, flush, shadow, shadowCss } from "./helpers";

afterEach(() => {
  document.body.replaceChildren();
  clearChromeGlobals();
  setDefaultProvider(null);
});

describe("<ai-proofread>", () => {
  it("proofreads with word diff preview, applies safely, and supports undo", async () => {
    expect(customElements.get("ai-proofread")).toBe(AiProofread);
    const el = document.createElement("ai-proofread");
    const area = document.createElement("textarea");
    area.value = "teh test";
    el.append(area);
    el.provider = {
      generate: vi.fn(),
      proofread: async () => ({
        correctedInput: "the test",
        corrections: [{ correction: "the", explanation: "Fixed typo" }],
      }),
    };
    document.body.append(el);
    expect(shadowCss(el)).toContain("light-dark(");
    await flush();

    await el.proofread();
    expect($(el, "#review").hidden).toBe(false);
    expect($(el, "#diff del").textContent).toBe("teh");
    expect($(el, "#diff ins").textContent).toBe("the");
    expect($(el, "#explanations").textContent).toContain("Fixed typo");
    expect(area.value).toBe("teh test");

    el.apply();
    expect(area.value).toBe("the test");
    expect($(el, "#undo").hidden).toBe(false);

    el.undo();
    expect(area.value).toBe("teh test");
  });

  it("renders untrusted proofread text safely without HTML injection", async () => {
    const el = document.createElement("ai-proofread");
    const area = document.createElement("textarea");
    area.value = "hi";
    el.append(area);
    el.provider = {
      generate: vi.fn(),
      proofread: async () => ({ correctedInput: XSS }),
    };
    document.body.append(el);
    await flush();
    await el.proofread();
    expect(shadow(el).querySelector("#diff img, #diff script, #diff b")).toBeNull();
  });
});

describe("<ai-rewrite>", () => {
  it("supports rewrite diff preview, mode='write' drafting, apply & undo", async () => {
    expect(customElements.get("ai-rewrite")).toBe(AiRewrite);
    const el = document.createElement("ai-rewrite");
    el.setAttribute("tone", "more-formal");
    el.setAttribute("length", "shorter");
    const area = document.createElement("textarea");
    area.value = "hey quick note";
    el.append(area);
    const rewrite = vi.fn(async () => "Hello, please find this brief note.");
    const write = vi.fn(async () => "- Draft line");
    el.provider = { generate: vi.fn(), rewrite, write };
    document.body.append(el);
    expect(shadowCss(el)).toContain("light-dark(");
    await flush();

    await el.run();
    expect(rewrite).toHaveBeenCalledWith(
      "hey quick note",
      expect.objectContaining({ tone: "more-formal", length: "shorter" })
    );
    expect($(el, "#output del, #output ins")).toBeTruthy();
    el.apply();
    expect(area.value).toBe("Hello, please find this brief note.");

    el.undo();
    expect(area.value).toBe("hey quick note");

    el.setAttribute("mode", "write");
    el.setAttribute("context", "Welcome note");
    await flush();
    await el.run();
    expect(write).toHaveBeenCalled();
    expect(shadow(el).querySelector("#output li")?.textContent).toBe("Draft line");
  });
});
