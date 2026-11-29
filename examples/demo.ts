import "@ai-wc/summarize";
import "@ai-wc/alt-text";
import "@ai-wc/form-fill";
import "@ai-wc/chat";
import { setDefaultProvider } from "@ai-wc/core";
import { mockProvider } from "./mock-provider";

const hasChromeAI = (() => {
  const g = globalThis as Record<string, unknown> & {
    ai?: { languageModel?: unknown; summarizer?: unknown };
  };
  return Boolean(
    g.LanguageModel || g.Summarizer || g.ai?.languageModel || g.ai?.summarizer
  );
})();

const toggle = document.querySelector<HTMLInputElement>("#mock-toggle");
const providerStatus = document.querySelector<HTMLElement>("#provider-status");

function applyProvider(useMock: boolean) {
  setDefaultProvider(useMock ? mockProvider : null);
  if (providerStatus) {
    providerStatus.textContent = useMock
      ? "Using the offline mock provider."
      : hasChromeAI
        ? "Using Chrome Built-in AI (Gemini Nano)."
        : "Using Chrome Built-in AI — not detected in this browser, so components show their unavailable state.";
  }
}

if (toggle) {
  toggle.checked = !hasChromeAI;
  toggle.addEventListener("change", () => applyProvider(toggle.checked));
  applyProvider(toggle.checked);
}

document
  .querySelector("ai-form-fill")
  ?.addEventListener("ai-form-filled", (event) => {
    const { values } = (
      event as CustomEvent<{ values: Record<string, unknown> }>
    ).detail;
    console.info("Form filled with", values);
  });

document.querySelector("#demo-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const out = document.querySelector<HTMLOutputElement>("#demo-form-output");
  if (out) {
    const data = Object.fromEntries(
      new FormData(event.target as HTMLFormElement)
    );
    out.textContent = JSON.stringify(data, null, 2);
  }
});
