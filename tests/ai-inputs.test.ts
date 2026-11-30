import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { setDefaultProvider } from "@ai-wc/core";
import {
  AiDateInput,
  parseNaturalDateOffline,
} from "../packages/ai-date-input/src/ai-date-input";
import { AiImageInput } from "../packages/ai-image-input/src/ai-image-input";
import { $, clearChromeGlobals, flush, shadowCss } from "./helpers";

const formValues = new WeakMap<Element, unknown>();

beforeAll(() => {
  if (!HTMLElement.prototype.attachInternals) {
    Object.defineProperty(HTMLElement.prototype, "attachInternals", {
      configurable: true,
      value: function attachInternals(this: HTMLElement) {
        return {
          form: this.closest("form"),
          setFormValue: (val: unknown) => {
            formValues.set(this, val);
          },
        };
      },
    });
  }
});

afterEach(() => {
  document.body.replaceChildren();
  clearChromeGlobals();
  setDefaultProvider(null);
});

describe("<ai-date-input>", () => {
  it("parses common dates offline and delegates complex phrases to activeProvider", async () => {
    expect(customElements.get("ai-date-input")).toBe(AiDateInput);
    const ref = new Date(2026, 10, 30); // Mon 2026-11-30
    expect(parseNaturalDateOffline("today", ref)).toBe("2026-11-30");
    expect(parseNaturalDateOffline("tomorrow", ref)).toBe("2026-12-01");
    expect(parseNaturalDateOffline("in 2 weeks", ref)).toBe("2026-12-14");
    expect(parseNaturalDateOffline("next Friday", ref)).toBe("2026-12-04");
    expect(parseNaturalDateOffline("May 12, 2027", ref)).toBe("2027-05-12");

    const el = document.createElement("ai-date-input");
    el.provider = async () => JSON.stringify({ date: "2027-12-25" });
    document.body.append(el);
    expect(shadowCss(el)).toContain("light-dark(");
    await flush();

    expect(await el.parseDate("tomorrow")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await el.parseDate("Christmas 2027")).toBe("2027-12-25");
    expect(el.value).toBe("2027-12-25");
    expect(formValues.get(el)).toBe("2027-12-25");

    el.formResetCallback();
    expect(el.value).toBe("");
    expect(formValues.get(el)).toBe("");
  });
});

describe("<ai-image-input>", () => {
  it("supports pluggable image generation, exposes File value, and revokes ObjectURLs", async () => {
    expect(customElements.get("ai-image-input")).toBe(AiImageInput);
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const createSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-1");

    const el = document.createElement("ai-image-input");
    el.generateImage = async () => new Blob(["<svg/>"], { type: "image/svg+xml" });
    document.body.append(el);
    expect(shadowCss(el)).toContain("light-dark(");
    await flush();

    expect($<HTMLButtonElement>(el, "#open-gen").hidden).toBe(false);
    const file = await el.generate("A sunset mountain");
    expect(file).toBeInstanceOf(File);
    expect(file?.name).toBe("generated.svg");
    expect(el.value).toBe(file);
    expect(formValues.get(el)).toBe(file);
    expect(createSpy).toHaveBeenCalledTimes(1);

    el.remove();
    expect(revokeSpy).toHaveBeenCalledWith("blob:test-1");
  });
});
