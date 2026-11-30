import "@ai-wc/provider";
import "@ai-wc/summarize";
import "@ai-wc/alt-text";
import "@ai-wc/form-fill";
import "@ai-wc/chat";
import "@ai-wc/translate";
import "@ai-wc/proofread";
import "@ai-wc/rewrite";
import "@ai-wc/date-input";
import "@ai-wc/image-input";

import { getChromeAICapabilities, type Availability } from "@ai-wc/core";
import type { AiProviderElement } from "@ai-wc/provider";
import type { AiFormFill } from "@ai-wc/form-fill";
import type { AiDateInput } from "@ai-wc/date-input";
import type { AiImageInput } from "@ai-wc/image-input";
import { mockProvider } from "./mock-provider";

const API_LABELS: [string, string][] = [
  ["prompt", "LanguageModel"],
  ["promptImage", "Multimodal Image"],
  ["summarizer", "Summarizer"],
  ["translator", "Translator"],
  ["languageDetector", "LanguageDetector"],
  ["writer", "Writer"],
  ["rewriter", "Rewriter"],
  ["proofreader", "Proofreader"],
];

const SNIPPETS: Record<string, string> = {
  summarize: `<ai-summarize type="key-points" length="medium">Article text…</ai-summarize>`,
  translate: `<ai-translate target-language="en">私はティーポットです。</ai-translate>`,
  proofread: `<ai-proofread for="notes">\n  <textarea id="notes"></textarea>\n</ai-proofread>`,
  rewrite: `<ai-rewrite for="draft" tone="more-formal">\n  <textarea id="draft"></textarea>\n</ai-rewrite>`,
  "alt-text": `<ai-alt-text><img src="photo.jpg"></ai-alt-text>`,
  "form-fill": `<ai-form-fill for="signup"></ai-form-fill>\n<form id="signup">…</form>`,
  chat: `<ai-chat system="You are a concise assistant."></ai-chat>`,
  "date-input": `<ai-date-input name="dueDate"></ai-date-input>`,
  "image-input": `<ai-image-input name="poster"></ai-image-input>`,
  provider: `<ai-provider mode="hybrid" url="/api/ai">\n  <ai-summarize>Article text…</ai-summarize>\n  <ai-chat></ai-chat>\n</ai-provider>`,
};

// --- Theme toggle --- //
const themeToggle = document.querySelector<HTMLButtonElement>("#theme-toggle");

function applyTheme(saved: string | null) {
  const root = document.documentElement;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  root.classList.remove("theme-light", "theme-dark");
  if (saved === "light" || saved === "dark") {
    root.classList.add(`theme-${saved}`);
    if (meta) meta.content = saved;
    if (themeToggle) themeToggle.textContent = `Theme: ${saved === "dark" ? "Dark" : "Light"}`;
  } else {
    if (meta) meta.content = "light dark";
    if (themeToggle) themeToggle.textContent = "Theme: System";
  }
}

try {
  applyTheme(localStorage.getItem("ai-wc-theme"));
} catch {
  applyTheme(null);
}

themeToggle?.addEventListener("click", () => {
  let current: string | null = null;
  try {
    current = localStorage.getItem("ai-wc-theme");
  } catch {
    /* ignore */
  }
  const sysDark = globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const next = current ? null : sysDark ? "light" : "dark";
  try {
    if (next) localStorage.setItem("ai-wc-theme", next);
    else localStorage.removeItem("ai-wc-theme");
  } catch {
    /* ignore */
  }
  applyTheme(next);
});

// --- Chrome Built-in AI Diagnostics --- //
const diagGrid = document.querySelector<HTMLElement>("#diag-grid");

async function renderDiagnostics(): Promise<Record<string, Availability>> {
  const caps = await getChromeAICapabilities();
  if (diagGrid) {
    diagGrid.replaceChildren();
    for (const [key, label] of API_LABELS) {
      const status = caps[key] ?? "unavailable";
      const item = document.createElement("div");
      item.className = "diag-item";
      const name = document.createElement("span");
      name.className = "diag-name";
      name.textContent = label;
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.dataset.status = status;
      badge.textContent = status;
      item.append(name, badge);
      diagGrid.append(item);
    }
  }
  return caps;
}

document.querySelector("#reprobe-btn")?.addEventListener("click", () => {
  void renderDiagnostics();
});

// --- Provider & Theme controls --- //
const pgProvider = document.querySelector<AiProviderElement>("#playground-provider");
const modeSelect = document.querySelector<HTMLSelectElement>("#provider-mode");
const hybridFields = document.querySelector<HTMLElement>("#hybrid-fields");
const remoteUrl = document.querySelector<HTMLInputElement>("#remote-url");
const remoteModel = document.querySelector<HTMLInputElement>("#remote-model");
const remoteModelGroup = document.querySelector<HTMLElement>("#remote-model-group");
const providerStatus = document.querySelector<HTMLElement>("#provider-status");

function syncProvider() {
  if (!pgProvider || !modeSelect) return;
  const val = modeSelect.value;
  if (hybridFields) hybridFields.hidden = !val.startsWith("hybrid");
  if (remoteModelGroup) remoteModelGroup.hidden = val !== "hybrid-openai";

  if (val === "mock") {
    pgProvider.removeAttribute("url");
    pgProvider.removeAttribute("model");
    pgProvider.provider = mockProvider;
    if (providerStatus) {
      providerStatus.textContent = "Using offline mockProvider for all components.";
    }
    return;
  }

  pgProvider.provider = null;
  if (val === "built-in") {
    pgProvider.setAttribute("mode", "built-in");
    pgProvider.removeAttribute("url");
    pgProvider.removeAttribute("model");
    if (providerStatus) {
      providerStatus.textContent = "Using Chrome Built-in AI (unavailable where Chrome flags are off).";
    }
    return;
  }

  pgProvider.setAttribute("mode", "hybrid");
  pgProvider.setAttribute("url", remoteUrl?.value.trim() || "/api/ai");
  if (val === "hybrid-openai") {
    pgProvider.setAttribute("model", remoteModel?.value.trim() || "gpt-4o-mini");
    if (providerStatus) {
      providerStatus.textContent = "Hybrid mode: tries Chrome AI first, falls back to OpenAI-compatible API.";
    }
  } else {
    pgProvider.removeAttribute("model");
    if (providerStatus) {
      providerStatus.textContent = "Hybrid mode: tries Chrome AI first, falls back to HTTP router URL.";
    }
  }
}

modeSelect?.addEventListener("change", syncProvider);
remoteUrl?.addEventListener("input", syncProvider);
remoteModel?.addEventListener("input", syncProvider);

if (modeSelect) modeSelect.value = "mock";
syncProvider();

void renderDiagnostics().then((caps) => {
  const readyLocally = Object.values(caps).some((s) => s === "available");
  if (readyLocally && modeSelect) {
    modeSelect.value = "built-in";
    syncProvider();
  }
});

// Theme swatches & radius customizer
document.querySelectorAll<HTMLButtonElement>(".swatch").forEach((btn) => {
  btn.addEventListener("click", () => {
    document
      .querySelectorAll<HTMLButtonElement>(".swatch")
      .forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
    if (pgProvider) {
      const l = btn.dataset.accentL!;
      const d = btn.dataset.accentD!;
      pgProvider.style.setProperty("--ai-accent", `light-dark(${l}, ${d})`);
    }
  });
});

document.querySelector<HTMLInputElement>("#radius-range")?.addEventListener("input", (ev) => {
  const px = `${(ev.target as HTMLInputElement).value}px`;
  pgProvider?.style.setProperty("--ai-radius", px);
});

// Scoped <ai-provider> demo override
const scopedProvider = document.querySelector<AiProviderElement>("#scoped-provider");
if (scopedProvider) {
  scopedProvider.provider = {
    name: "Scoped Uppercase Provider",
    generate: async (prompt) => prompt.toUpperCase(),
    summarize: async (text) => `SCOPED SUMMARY:\n- ${text.trim().toUpperCase()}`,
  };
}

// --- Component demo wiring --- //
const sumEl = document.querySelector("#demo-summarize");
document.querySelector<HTMLSelectElement>("#sum-type")?.addEventListener("change", (ev) => {
  sumEl?.setAttribute("type", (ev.target as HTMLSelectElement).value);
});
document.querySelector<HTMLSelectElement>("#sum-len")?.addEventListener("change", (ev) => {
  sumEl?.setAttribute("length", (ev.target as HTMLSelectElement).value);
});

const transEl = document.querySelector("#demo-translate");
const transText = document.querySelector("#trans-text");
let isJapanese = true;
document.querySelector<HTMLSelectElement>("#trans-target")?.addEventListener("change", (ev) => {
  transEl?.setAttribute("target-language", (ev.target as HTMLSelectElement).value);
});
document.querySelector("#trans-sample")?.addEventListener("click", () => {
  isJapanese = !isJapanese;
  if (transText) {
    transText.textContent = isJapanese
      ? "私はティーポットです と とても幸せです。"
      : "Chrome's built-in AI runs Gemini Nano locally in the browser.";
  }
  const targetSel = document.querySelector<HTMLSelectElement>("#trans-target");
  if (targetSel) {
    targetSel.value = isJapanese ? "en" : "es";
    transEl?.setAttribute("target-language", targetSel.value);
  }
});

const rewriteEl = document.querySelector("#demo-rewrite");
document.querySelector<HTMLSelectElement>("#rewrite-mode")?.addEventListener("change", (ev) => {
  rewriteEl?.setAttribute("mode", (ev.target as HTMLSelectElement).value);
});

const formFillEl = document.querySelector<AiFormFill>("#demo-form-fill");
document.querySelector("#fill-sample-btn")?.addEventListener("click", () => {
  if (!formFillEl) return;
  formFillEl.value =
    "I'm Ada Lovelace from Analytical Engines, ada@example.com, team of 12 on the pro plan, sign me up for the newsletter. Looking forward to the demo.";
  void formFillEl.propose();
});

document.querySelector("#demo-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const out = document.querySelector<HTMLOutputElement>("#demo-form-output");
  if (out) {
    out.textContent = JSON.stringify(
      Object.fromEntries(new FormData(event.target as HTMLFormElement)),
      null,
      2
    );
  }
});

const dateEl = document.querySelector<AiDateInput>("#demo-date");
document.querySelectorAll<HTMLButtonElement>("[data-date-phrase]").forEach((btn) => {
  btn.addEventListener("click", () => {
    void dateEl?.parseDate(btn.dataset.datePhrase || "");
  });
});

document.querySelector("#date-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const out = document.querySelector<HTMLOutputElement>("#date-output");
  if (out) {
    out.textContent = JSON.stringify(
      Object.fromEntries(new FormData(event.target as HTMLFormElement)),
      null,
      2
    );
  }
});

document.querySelector("#image-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const out = document.querySelector<HTMLOutputElement>("#image-output");
  const imgEl = document.querySelector<AiImageInput>("#demo-image");
  const file = new FormData(event.target as HTMLFormElement).get("poster") ?? imgEl?.value;
  if (out) {
    out.textContent =
      file instanceof File
        ? JSON.stringify({ name: file.name, type: file.type, size: file.size }, null, 2)
        : "No image selected.";
  }
});

// Copy HTML snippet buttons
document.querySelectorAll<HTMLButtonElement>(".copy-snippet").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const key = btn.dataset.snippet ?? "";
    const text = SNIPPETS[key];
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      const prev = btn.textContent;
      btn.textContent = "Copied!";
      setTimeout(() => {
        btn.textContent = prev;
      }, 1400);
    } catch {
      /* ignore */
    }
  });
});
