import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Window } from "happy-dom";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function setupDomGlobals() {
  const win = new Window({ url: "https://example.test/" });
  const formValues = new WeakMap();

  if (!win.HTMLElement.prototype.attachInternals) {
    win.HTMLElement.prototype.attachInternals = function attachInternals() {
      return {
        form: this.closest?.("form") ?? null,
        setFormValue: (value) => {
          formValues.set(this, value);
        },
      };
    };
  }

  Object.assign(globalThis, {
    window: win,
    document: win.document,
    HTMLElement: win.HTMLElement,
    customElements: win.customElements,
    Node: win.Node,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    localStorage: win.localStorage,
  });

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: win.navigator,
  });

  return { win, formValues };
}

const { win, formValues } = setupDomGlobals();

const distFiles = [
  "packages/ai-example-component/dist/ai-example-component.es.js",
  "packages/ai-summarize-component/dist/summarize-component.es.js",
  "packages/ai-translate-paragraph/dist/translate-component.es.js",
  "packages/ai-image-input/dist/ai-image-input.es.js",
  "packages/ai-summarize/dist/ai-summarize.es.js",
  "packages/ai-alt-text/dist/ai-alt-text.es.js",
  "packages/ai-form-fill/dist/ai-form-fill.es.js",
  "packages/ai-chat/dist/ai-chat.es.js",
];

test("all component Vite library bundles exist in dist/", () => {
  for (const rel of distFiles) {
    assert.ok(existsSync(path.join(ROOT, rel)), `missing build output: ${rel}`);
  }
});

test("ai-example-component registers and renders shadow DOM", async () => {
  await import(pathToFileURL(path.join(ROOT, distFiles[0])).href);

  assert.ok(win.customElements.get("ai-example-component"));
  const el = win.document.createElement("ai-example-component");
  assert.ok(el.shadowRoot);
  assert.match(el.shadowRoot.innerHTML, /Hello from ai-example-component!/);
});

test("ai-summarize-component summarizes input, supports multiline, and resets form value", async () => {
  const { SummarizeComponent } = await import(
    pathToFileURL(path.join(ROOT, distFiles[1])).href
  );

  assert.equal(
    win.customElements.get("ai-summarize-component"),
    SummarizeComponent
  );

  // Without Summarizer API, button is disabled
  delete win.Summarizer;
  delete globalThis.Summarizer;
  const disabledEl = win.document.createElement("ai-summarize-component");
  assert.equal(
    disabledEl.shadowRoot.querySelector("#btn").getAttribute("disabled"),
    "true"
  );

  // With Summarizer API mocked
  const createCalls = [];
  let destroyed = 0;
  const MockSummarizer = {
    async create(opts) {
      createCalls.push(opts);
      return {
        async summarize(text) {
          return `Summary(${opts.type}/${opts.length}): ${text}`;
        },
        destroy() {
          destroyed++;
        },
      };
    },
  };
  win.Summarizer = MockSummarizer;
  globalThis.Summarizer = MockSummarizer;

  const el = win.document.createElement("ai-summarize-component");
  win.document.body.appendChild(el);
  await Promise.resolve();

  const btn = el.shadowRoot.querySelector("#btn");
  assert.equal(btn.getAttribute("disabled"), null);

  // Toggle multiline preserves existing text
  const input = el.shadowRoot.querySelector("#inp");
  input.value = "Long article body";
  el.setAttribute("multiline", "true");
  const textarea = el.shadowRoot.querySelector("#inp");
  assert.equal(textarea.tagName, "TEXTAREA");
  assert.equal(textarea.value, "Long article body");

  // Update attributes triggers summarizer recreation
  el.setAttribute("type", "tldr");
  el.setAttribute("length", "short");
  await Promise.resolve();
  assert.ok(destroyed >= 1);
  assert.equal(createCalls.at(-1).type, "tldr");
  assert.equal(createCalls.at(-1).length, "short");

  // Click triggers summarize and updates input + form internals
  btn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(textarea.value, "Summary(tldr/short): Long article body");
  assert.equal(formValues.get(el), "Summary(tldr/short): Long article body");

  // formResetCallback clears input and form value
  el.formResetCallback();
  assert.equal(textarea.value, "");
  assert.equal(formValues.get(el), "");
});

test("ai-translate-component lazily creates Translator and streams translated chunks", async () => {
  const { TranslateComponent } = await import(
    pathToFileURL(path.join(ROOT, distFiles[2])).href
  );

  assert.equal(
    win.customElements.get("ai-translate-component"),
    TranslateComponent
  );

  const createArgs = [];
  const MockTranslator = {
    async availability() {
      return "available";
    },
    async create(opts) {
      createArgs.push(opts);
      return {
        translateStreaming(text) {
          return new ReadableStream({
            start(controller) {
              controller.enqueue(`[${opts.sourceLanguage}->${opts.targetLanguage}] `);
              controller.enqueue(text.toUpperCase());
              controller.close();
            },
          });
        },
      };
    },
  };
  win.Translator = MockTranslator;
  globalThis.Translator = MockTranslator;

  const el = win.document.createElement("ai-translate-component");
  el.setAttribute("lang", "en");
  el.setAttribute("target-language", "es");
  el.textContent = "Hello world";
  win.document.body.appendChild(el);

  const slot = el.shadowRoot.querySelector("slot");
  slot.assignedNodes = () => [el.firstChild];

  const output = el.shadowRoot.querySelector("#output");
  Object.defineProperty(output, "innerText", {
    configurable: true,
    get() {
      return this.textContent;
    },
    set(val) {
      this.textContent = val;
    },
  });

  const translateBtn = el.shadowRoot.querySelector("#translate");
  translateBtn.click();
  await new Promise((r) => setTimeout(r, 20));

  assert.ok(createArgs.length >= 1);
  assert.equal(createArgs[0].sourceLanguage, "en");
  assert.equal(createArgs[0].targetLanguage, "es");
  assert.equal(output.innerText, "[en->es] HELLO WORLD");
  assert.ok(output.classList.contains("visible"));
});

test("ai-image-input registers form-associated component and handles keyboard/error states", async () => {
  const { AiImageInput } = await import(
    pathToFileURL(path.join(ROOT, distFiles[3])).href
  );

  assert.equal(win.customElements.get("ai-image-input"), AiImageInput);
  assert.equal(AiImageInput.formAssociated, true);

  const el = win.document.createElement("ai-image-input");
  win.document.body.appendChild(el);

  assert.ok(el.shadowRoot.querySelector("#fileInput"));
  assert.ok(el.shadowRoot.querySelector("#promptDialog"));

  // Holding Alt enters prompt state
  win.dispatchEvent(new win.KeyboardEvent("keydown", { altKey: true }));
  assert.ok(el.classList.contains("generate"));

  // Releasing Alt returns to idle state
  win.dispatchEvent(new win.KeyboardEvent("keyup", { altKey: false }));
  assert.ok(!el.classList.contains("generate"));

  // Submitting prompt without GEMINI_API_KEY transitions to error state
  win.localStorage.removeItem("GEMINI_API_KEY");
  const promptInput = el.shadowRoot.querySelector("#prompt");
  promptInput.value = "A futuristic skyline";
  const dialog = el.shadowRoot.querySelector("#promptDialog");
  dialog.close = () => {};
  const submitBtn = el.shadowRoot.querySelector("#submit");
  submitBtn.click();
  await new Promise((r) => setTimeout(r, 10));

  const errorEl = el.shadowRoot.querySelector("#generate-error");
  assert.equal(errorEl.style.display, "block");
});
