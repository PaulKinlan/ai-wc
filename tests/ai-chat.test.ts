import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultProvider, type GenerateOptions } from "@ai-wc/core";
import { AiChat } from "../packages/ai-chat/src/ai-chat";
import {
  $,
  XSS,
  clearChromeGlobals,
  flush,
  gatedProvider,
  hangingProvider,
  shadow,
  shadowCss,
  waitFor,
} from "./helpers";

const g = globalThis as Record<string, unknown>;

afterEach(() => {
  document.body.replaceChildren();
  clearChromeGlobals();
  setDefaultProvider(null);
});

function make() {
  const el = document.createElement("ai-chat");
  document.body.append(el);
  return el;
}

const bubbles = (el: Element) =>
  Array.from(shadow(el).querySelectorAll(".msg"));

describe("<ai-chat>", () => {
  it("registers with log, labelled composer and disabled Stop", () => {
    expect(customElements.get("ai-chat")).toBe(AiChat);
    const el = make();
    const log = $(el, "#log");
    expect(log.getAttribute("role")).toBe("log");
    expect(log.getAttribute("aria-live")).toBe("polite");
    expect(log.getAttribute("aria-label")).toBe("Conversation");
    expect($(el, "label[for=input]").textContent).toBe("Message");
    expect($<HTMLButtonElement>(el, "#stop").disabled).toBe(true);
    expect($(el, '[role="status"]').getAttribute("aria-live")).toBe("polite");
    expect(shadowCss(el)).toContain("light-dark(");
  });

  it("never uses innerHTML for model text", () => {
    for (const file of [
      "packages/ai-chat/src/ai-chat.ts",
      "packages/ai-core/src/render.ts",
    ]) {
      const src = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    }
  });

  it("shows unavailable state without Chrome AI and recovers when a provider is set", async () => {
    const el = make();
    await waitFor(() => el.getAttribute("state") === "unavailable");
    expect($<HTMLButtonElement>(el, "#send").disabled).toBe(true);
    el.provider = async () => "ok";
    await waitFor(() => el.getAttribute("state") === "idle");
    expect($<HTMLButtonElement>(el, "#send").disabled).toBe(false);
  });

  it("streams replies safely and sends history", async () => {
    const calls: { prompt: string; options: GenerateOptions }[] = [];
    const el = make();
    el.provider = {
      generate(prompt, options) {
        calls.push({ prompt, options });
        return (async function* () {
          yield "<b>Hi</b> ";
          yield XSS;
        })();
      },
    };
    el.setAttribute("system", "You are terse.");
    await flush();
    expect(await el.send("Hello")).toBe(`<b>Hi</b> ${XSS}`);
    const [user, assistant] = bubbles(el);
    expect(user.classList.contains("user")).toBe(true);
    expect(assistant.textContent).toBe(`Assistant: <b>Hi</b> ${XSS}`);
    expect(
      shadow(el).querySelector("#log b, #log img, #log script")
    ).toBeNull();
    expect(g.__pwned).toBeUndefined();
    expect(calls[0].options.system).toBe("You are terse.");

    await el.send("More");
    expect(calls[1].options.messages!.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    expect(el.messages).toHaveLength(4);
  });

  it("Stop aborts the stream and keeps the partial reply", async () => {
    const gated = gatedProvider(["Part", "ial"]);
    const el = make();
    el.provider = gated.provider;
    await flush();
    const run = el.send("Go");
    await waitFor(() => bubbles(el)[1]?.textContent?.includes("Part") ?? false);
    const stop = $<HTMLButtonElement>(el, "#stop");
    expect(stop.disabled).toBe(false);
    expect(bubbles(el)[1].getAttribute("aria-busy")).toBe("true");
    stop.click();
    expect(gated.calls[0].options.signal!.aborted).toBe(true);
    expect(stop.disabled).toBe(true);
    gated.release();
    expect(await run).toBeNull();
    expect(bubbles(el)[1].textContent).toContain("(stopped)");
    expect(bubbles(el)[1].getAttribute("aria-busy")).toBe("false");
    expect(el.messages.map((m) => m.content)).toEqual(["Go", "Part"]);
  });

  it("Escape stops, Enter sends, Shift+Enter does not", async () => {
    const el = make();
    const hanging = hangingProvider();
    el.provider = hanging.provider;
    await flush();
    const input = $<HTMLTextAreaElement>(el, "#input");
    input.value = "line";
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
        composed: true,
      })
    );
    expect(hanging.signals).toHaveLength(0);
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        composed: true,
      })
    );
    await flush();
    expect(hanging.signals).toHaveLength(1);
    expect(input.value).toBe("");
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    expect(hanging.signals[0].aborted).toBe(true);
  });

  it("aborts on disconnect and when a new message interrupts", async () => {
    const gated = gatedProvider(["one", "two"]);
    const el = make();
    el.provider = gated.provider;
    await flush();
    void el.send("first");
    await flush();
    const second = el.send("second");
    expect(gated.calls[0].options.signal!.aborted).toBe(true);
    expect(el.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    await flush();
    el.remove();
    expect(gated.calls[1].options.signal!.aborted).toBe(true);
    expect(await second).toBeNull();
  });

  it("shows provider errors in the status region", async () => {
    const el = make();
    el.provider = async () => {
      throw new Error("quota exceeded");
    };
    await flush();
    const onError = vi.fn();
    el.addEventListener("ai-error", onError);
    await el.send("hi");
    expect(el.getAttribute("state")).toBe("error");
    expect($(el, '[role="status"]').textContent).toBe("quota exceeded");
    expect(onError).toHaveBeenCalled();
    expect(el.messages).toEqual([]);
  });

  it("uses Chrome LanguageModel streaming by default", async () => {
    g.LanguageModel = {
      availability: async () => "available",
      create: async () => ({
        prompt: vi.fn(),
        promptStreaming: () =>
          new ReadableStream<string>({
            start(c) {
              c.enqueue("on-");
              c.enqueue("device");
              c.close();
            },
          }),
      }),
    };
    const el = make();
    await waitFor(() => el.availability === "available");
    expect(await el.send("hi")).toBe("on-device");
  });

  it("reuses AIChatSession across turns, tracks token quota, renders safe Markdown, regenerates & persists", async () => {
    const createSession = vi.fn(async () => ({
      inputUsage: 42,
      inputQuota: 1024,
      async *prompt(input: string) {
        yield `Answer to **${input}** with \`code\`, [link](https://example.com), [bad](javascript:alert(1))\n\n- bullet one\n\n\`\`\`js\nconst x = 1;\n\`\`\``;
      },
      destroy: vi.fn(),
    }));
    const el = make();
    el.setAttribute("persist", "session");
    el.setAttribute("storage-key", "test-chat-1");
    el.provider = {
      generate: vi.fn(),
      createChatSession: createSession,
    };
    await flush();

    await el.send("first");
    await el.send("second");
    expect(createSession).toHaveBeenCalledTimes(1);
    expect($(el, "#quota").hidden).toBe(false);
    expect($(el, "#quota").textContent).toBe("42 / 1024 tokens");

    const assistant = bubbles(el).at(-1)!;
    expect(assistant.querySelector("strong")?.textContent).toBe("second");
    expect(assistant.querySelector("code")?.textContent).toBe("code");
    expect(assistant.querySelector("pre code")?.textContent).toBe("const x = 1;");
    expect(assistant.querySelector("ul li")?.textContent).toBe("bullet one");
    const safeLink = assistant.querySelector("a");
    expect(safeLink?.getAttribute("href")).toBe("https://example.com");
    expect(assistant.querySelectorAll("a")).toHaveLength(1);
    expect(sessionStorage.getItem("test-chat-1")).toContain("second");

    await el.regenerate();
    expect(createSession).toHaveBeenCalledTimes(2);
    expect(el.messages).toHaveLength(4);

    el.clear();
    expect(sessionStorage.getItem("test-chat-1")).toBeNull();
  });
});
