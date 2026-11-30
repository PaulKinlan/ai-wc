import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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
    CustomEvent: win.CustomEvent,
    KeyboardEvent: win.KeyboardEvent,
    MouseEvent: win.MouseEvent,
    CSSStyleSheet: win.CSSStyleSheet,
    localStorage: win.localStorage,
    sessionStorage: win.sessionStorage,
  });

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: win.navigator,
  });

  return { win };
}

const { win } = setupDomGlobals();

const distArtifacts = [
  "packages/ai-core/dist/ai-core.es.js",
  "packages/ai-core/dist/index.d.ts",
  "packages/ai-provider/dist/ai-provider.es.js",
  "packages/ai-provider/dist/ai-provider.d.ts",
  "packages/ai-summarize/dist/ai-summarize.es.js",
  "packages/ai-summarize/dist/ai-summarize.d.ts",
  "packages/ai-alt-text/dist/ai-alt-text.es.js",
  "packages/ai-alt-text/dist/ai-alt-text.d.ts",
  "packages/ai-form-fill/dist/ai-form-fill.es.js",
  "packages/ai-form-fill/dist/ai-form-fill.d.ts",
  "packages/ai-chat/dist/ai-chat.es.js",
  "packages/ai-chat/dist/ai-chat.d.ts",
  "packages/ai-translate/dist/ai-translate.es.js",
  "packages/ai-translate/dist/ai-translate.d.ts",
  "packages/ai-proofread/dist/ai-proofread.es.js",
  "packages/ai-proofread/dist/ai-proofread.d.ts",
  "packages/ai-rewrite/dist/ai-rewrite.es.js",
  "packages/ai-rewrite/dist/ai-rewrite.d.ts",
  "packages/ai-date-input/dist/ai-date-input.es.js",
  "packages/ai-date-input/dist/ai-date-input.d.ts",
  "packages/ai-image-input/dist/ai-image-input.es.js",
  "packages/ai-image-input/dist/ai-image-input.d.ts",
  "packages/ai-wc/dist/index.es.js",
  "packages/ai-wc/dist/index.d.ts",
  "packages/ai-wc/dist/ai-wc.bundle.js",
  "custom-elements.json",
  "examples/public/custom-elements.json",
  "examples/public/llms.txt",
  "examples/dist/index.html",
];

const EXPECTED_TAGS = [
  "ai-provider",
  "ai-summarize",
  "ai-alt-text",
  "ai-form-fill",
  "ai-chat",
  "ai-translate",
  "ai-proofread",
  "ai-rewrite",
  "ai-date-input",
  "ai-image-input",
];

test("all package bundles, declarations, CEM, llms.txt and demo dist exist", () => {
  for (const rel of distArtifacts) {
    assert.ok(existsSync(path.join(ROOT, rel)), `missing build output: ${rel}`);
  }
});

test("custom-elements.json and examples/public/llms.txt document all 10 custom elements", () => {
  const cem = JSON.parse(readFileSync(path.join(ROOT, "custom-elements.json"), "utf8"));
  assert.equal(cem.schemaVersion, "2.1.0");
  const tags = cem.modules.flatMap((m) =>
    m.declarations.filter((d) => d.customElement).map((d) => d.tagName)
  );
  assert.deepEqual(tags.sort(), [...EXPECTED_TAGS].sort());

  const llms = readFileSync(path.join(ROOT, "examples/public/llms.txt"), "utf8");
  for (const tag of EXPECTED_TAGS) {
    assert.ok(llms.includes(`<${tag}>`), `llms.txt documents <${tag}>`);
  }
});

test("umbrella single-file CDN bundle registers all 10 custom elements cleanly", async () => {
  const bundleUrl = pathToFileURL(path.join(ROOT, "packages/ai-wc/dist/ai-wc.bundle.js")).href;
  const mod = await import(bundleUrl);
  assert.equal(typeof mod.setDefaultProvider, "function");
  assert.equal(typeof mod.createFallbackProvider, "function");

  for (const tag of EXPECTED_TAGS) {
    assert.ok(win.customElements.get(tag), `custom element <${tag}> must be registered`);
    const el = win.document.createElement(tag);
    assert.ok(el.shadowRoot, `<${tag}> should attach open ShadowRoot`);
  }
});
