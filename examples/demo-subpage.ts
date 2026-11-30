import "@ai-wc/translate";
import "@ai-wc/image-input";
import { setDefaultProvider } from "@ai-wc/core";
import { mockProvider } from "./mock-provider";

const hasChromeAI = Boolean(
  (globalThis as { LanguageModel?: unknown; Translator?: unknown }).Translator ||
    (globalThis as { LanguageModel?: unknown }).LanguageModel
);

if (!hasChromeAI) {
  setDefaultProvider(mockProvider);
}

const form = document.querySelector<HTMLFormElement>("#imageInputForm");
const out = document.querySelector<HTMLElement>("#image-output");

form?.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!out) return;
  out.replaceChildren();
  const file = new FormData(form).get("image");
  if (file instanceof File && file.size > 0) {
    const p = document.createElement("p");
    p.textContent = `FormData contains ${file.name} (${file.type}, ${file.size} bytes)`;
    out.append(p);
  }
});
