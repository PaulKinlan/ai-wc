/**
 * Deterministic offline mock provider so the demo works in any browser without
 * Chrome Built-in AI. Implements every capability in `@ai-wc/core`: streaming,
 * structured form & date parsing, translation, language detection,
 * proofreading, rewriting/writing, image description, SVG image generation,
 * and stateful chat sessions with simulated token accounting.
 */
import type {
  AIChatSession,
  AIProvider,
  ChatMessage,
  ChatSessionOptions,
  DetectedLanguage,
  GenerateOptions,
  JSONSchema,
  ProofreadCorrection,
  ProofreadResult,
  RewriteOptions,
  SummarizeOptions,
  TranslateOptions,
  WriteOptions,
} from "@ai-wc/core";

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const id = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(id);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true }
    );
  });
}

async function* streamWords(text: string, signal?: AbortSignal) {
  const parts = text.match(/\S+\s*/g) ?? [text];
  for (const part of parts) {
    await sleep(30, signal);
    yield part;
  }
}

function sentences(text: string): string[] {
  return (text.replace(/\s+/g, " ").match(/[^.!?]+[.!?]?/g) ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
}

function mockSummary(text: string, options: SummarizeOptions = {}): string {
  const all = sentences(text);
  const count = { short: 1, medium: 2, long: 3 }[options.length ?? "medium"];
  const picked = all.slice(0, Math.max(1, count));
  switch (options.type) {
    case "headline":
      return (picked[0] ?? "").replace(/[.!?]$/, "");
    case "tldr":
    case "teaser":
      return `TL;DR: ${picked.join(" ")}`;
    default:
      return picked.map((s) => `- ${s}`).join("\n");
  }
}

function userText(prompt: string): string {
  const match = prompt.match(/"""([\s\S]*)"""/);
  return match ? match[1] : prompt;
}

function mockDateResolve(prompt: string): string {
  const phraseMatch = prompt.match(/Phrase:\s*"([^"]+)"/i);
  const lower = (phraseMatch ? phraseMatch[1] : prompt).toLowerCase();
  const base = new Date();
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (lower.includes("new year")) {
    return JSON.stringify({ date: `${base.getFullYear() + 1}-01-01` });
  }
  if (lower.includes("christmas")) {
    const yearMatch = lower.match(/\b(20\d{2})\b/);
    const year = yearMatch ? yearMatch[1] : base.getFullYear();
    return JSON.stringify({ date: `${year}-12-25` });
  }
  if (lower.includes("halloween")) {
    const yearMatch = lower.match(/\b(20\d{2})\b/);
    const year = yearMatch ? yearMatch[1] : base.getFullYear();
    return JSON.stringify({ date: `${year}-10-31` });
  }
  const offset = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 14);
  return JSON.stringify({ date: iso(offset) });
}

function mockFormFill(prompt: string, schema: JSONSchema): string {
  if ((schema.properties as Record<string, unknown> | undefined)?.date) {
    return mockDateResolve(prompt);
  }
  const text = userText(prompt);
  const lower = text.toLowerCase();
  const props = (schema.properties ?? {}) as Record<
    string,
    { type: string; enum?: string[]; description?: string }
  >;
  const out: Record<string, unknown> = {};
  for (const [name, prop] of Object.entries(props)) {
    const desc = `${name} ${prop.description ?? ""}`.toLowerCase();
    if (prop.enum) {
      const hit = prop.enum.find((v) => lower.includes(v.toLowerCase()));
      if (hit) out[name] = hit;
    } else if (prop.type === "boolean") {
      const word = (prop.description ?? name).toLowerCase().split(/\s+/)[0];
      if (word && lower.includes(word)) {
        out[name] = !/\b(no|not|don't|without)\b/.test(lower);
      }
    } else if (prop.type === "number") {
      const n = text.match(/\b\d+(?:\.\d+)?\b/);
      if (n) out[name] = Number(n[0]);
    } else if (desc.includes("email")) {
      const m = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
      if (m) out[name] = m[0];
    } else if (desc.includes("phone") || desc.includes("tel")) {
      const m = text.match(/\+?\d[\d\s()-]{6,}\d/);
      if (m) out[name] = m[0].trim();
    } else if (desc.includes("date")) {
      const m = text.match(/\d{4}-\d{2}-\d{2}/);
      if (m) out[name] = m[0];
    } else if (desc.includes("name")) {
      const m = text.match(
        /(?:[Ii]'m|[Ii] am|[Nn]ame is|[Tt]his is)\s+([A-Z][\w'-]+(?:\s+[A-Z][\w'-]+)*)/
      );
      if (m) out[name] = m[1];
    } else if (desc.includes("company") || desc.includes("organi")) {
      const m = text.match(
        /\b(?:at|for|from)\s+([A-Z][\w&.-]+(?:\s+[A-Z][\w&.-]+)*)/
      );
      if (m) out[name] = m[1];
    } else if (
      desc.includes("message") ||
      desc.includes("note") ||
      desc.includes("comment")
    ) {
      out[name] = sentences(text).slice(-1)[0] ?? "";
    }
  }
  return JSON.stringify(out);
}

const TYPOS: [RegExp, string, string][] = [
  [/\bteh\b/gi, "the", 'Fixed typo "teh" → "the"'],
  [/\brecieve\b/gi, "receive", 'Corrected spelling "recieve" → "receive"'],
  [/\bseperate\b/gi, "separate", 'Corrected spelling "seperate" → "separate"'],
  [/\boccured\b/gi, "occurred", 'Corrected spelling "occured" → "occurred"'],
  [/\bwich\b/gi, "which", 'Corrected spelling "wich" → "which"'],
  [/\bdont\b/gi, "don't", 'Added apostrophe in "don\'t"'],
  [/\balot\b/gi, "a lot", 'Replaced "alot" with "a lot"'],
  [/\bi\b/g, "I", 'Capitalized pronoun "I"'],
];

function mockProofread(text: string): ProofreadResult {
  let out = text;
  const corrections: ProofreadCorrection[] = [];
  for (const [pattern, replacement, explanation] of TYPOS) {
    if (pattern.test(out)) {
      out = out.replace(pattern, (matched) => {
        if (
          matched[0] === matched[0].toUpperCase() &&
          replacement[0] !== replacement[0].toUpperCase()
        ) {
          return replacement.charAt(0).toUpperCase() + replacement.slice(1);
        }
        return replacement;
      });
      corrections.push({ correction: replacement, explanation });
    }
  }
  if (out.trim() && !/[.!?]$/.test(out.trim())) {
    out = `${out.trim()}.`;
    corrections.push({ correction: ".", explanation: "Added ending punctuation" });
  }
  return { correctedInput: out, corrections };
}

function mockTranslate(text: string, options: TranslateOptions): string {
  const clean = text.trim();
  if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(clean) && options.targetLanguage === "en") {
    return "I am a teapot, and I am very happy.";
  }
  const phrases: Record<string, Record<string, string>> = {
    es: {
      default: `[ES] ${clean.replace(/Chrome's built-in AI/gi, "La IA integrada de Chrome")}`,
    },
    fr: {
      default: `[FR] ${clean.replace(/Chrome's built-in AI/gi, "L'IA intégrée de Chrome")}`,
    },
    ja: {
      default: `[JA] こんにちは — ${clean}`,
    },
  };
  return phrases[options.targetLanguage]?.default ?? `[${options.targetLanguage.toUpperCase()}] ${clean}`;
}

function mockRewrite(text: string, opts: RewriteOptions): string {
  let out = text.trim();
  if (opts.tone === "more-formal") {
    out = out
      .replace(/\bcan't\b/gi, "cannot")
      .replace(/\bdon't\b/gi, "do not")
      .replace(/\bhey\b/gi, "Hello")
      .replace(/!+/g, ".");
    return `Please find the revised version below: ${out}`;
  }
  if (opts.tone === "more-casual") {
    return `Hey! Here's a quick take: ${out.replace(/\btherefore\b/gi, "so")}`;
  }
  if (opts.length === "shorter") {
    return sentences(out)[0] ?? out;
  }
  if (opts.length === "longer") {
    return `${out} In addition, on-device browser APIs keep user data private and eliminate cloud round-trips.`;
  }
  return opts.context ? `${out} (${opts.context})` : out;
}

function mockWrite(prompt: string, opts: WriteOptions): string {
  const toneNote = opts.tone === "formal" ? "With warm regards," : "Hope that helps!";
  return `Draft for "${prompt}":\n\n- Built with native Web Components and Chrome Built-in AI\n- Falls back gracefully across browsers\n\n${toneNote}`;
}

function mockChat(prompt: string, messages: ChatMessage[] = []): string {
  const turns = Math.max(1, messages.filter((m) => m.role === "user").length);
  return [
    `**Mock reply #${turns}** for \`${prompt}\`:`,
    "",
    "- Runs with zero API keys via `<ai-provider>` hybrid fallback",
    "- Check [Chrome Built-in AI](https://developer.chrome.com/docs/ai/built-in) for native browser setup",
    "",
    "```html",
    "<ai-provider mode=\"hybrid\" url=\"/api/ai\">",
    "  <ai-chat></ai-chat>",
    "</ai-provider>",
    "```",
    "",
    "Note: raw HTML like <b>markup</b> stays plain text.",
  ].join("\n");
}

function escapeXml(str: string): string {
  return str.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c] ?? c);
}

export const mockProvider: AIProvider = {
  name: "Mock provider",

  async availability() {
    return "available";
  },

  generate(prompt: string, options: GenerateOptions = {}) {
    const { signal, responseSchema, task, messages } = options;
    if (responseSchema) {
      return sleep(350, signal).then(() => mockFormFill(prompt, responseSchema));
    }
    const reply =
      task === "summarize" ? mockSummary(prompt) : mockChat(prompt, messages);
    return streamWords(reply, signal);
  },

  summarize(text: string, options: SummarizeOptions = {}) {
    return streamWords(mockSummary(text, options), options.signal);
  },

  translate(text: string, options: TranslateOptions) {
    return streamWords(mockTranslate(text, options), options.signal);
  },

  async detectLanguage(text: string, options = {}): Promise<DetectedLanguage[]> {
    await sleep(120, options.signal);
    if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(text)) {
      return [{ detectedLanguage: "ja", confidence: 0.99 }];
    }
    if (/[áéíóúñ¿¡]/i.test(text)) {
      return [{ detectedLanguage: "es", confidence: 0.92 }];
    }
    if (/[àâçéèêëîïôûù]/i.test(text)) {
      return [{ detectedLanguage: "fr", confidence: 0.91 }];
    }
    return [{ detectedLanguage: "en", confidence: 0.95 }];
  },

  async proofread(text: string, options = {}): Promise<ProofreadResult> {
    await sleep(320, options.signal);
    return mockProofread(text);
  },

  rewrite(text: string, options: RewriteOptions = {}) {
    return streamWords(mockRewrite(text, options), options.signal);
  },

  write(prompt: string, options: WriteOptions = {}) {
    return streamWords(mockWrite(prompt, options), options.signal);
  },

  async describeImage(image, { signal } = {}) {
    await sleep(450, signal);
    if (image instanceof HTMLImageElement && image.dataset.mockAlt) {
      return image.dataset.mockAlt;
    }
    return "A sample image (mock description)";
  },

  async generateImage(prompt: string, { signal } = {}): Promise<Blob> {
    await sleep(450, signal);
    const caption = escapeXml(prompt.slice(0, 48));
    const hue = Array.from(prompt).reduce((a, c) => (a + c.charCodeAt(0) * 7) % 360, 210);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hue} 70% 45%)"/>
      <stop offset="100%" stop-color="hsl(${(hue + 55) % 360} 75% 65%)"/>
    </linearGradient>
  </defs>
  <rect width="480" height="300" rx="16" fill="url(#g)"/>
  <circle cx="380" cy="74" r="36" fill="rgba(255,255,255,0.28)"/>
  <path d="M0 245 Q130 155 260 215 T480 185 V300 H0 Z" fill="rgba(15,23,42,0.28)"/>
  <text x="24" y="274" fill="#ffffff" font-family="system-ui,sans-serif" font-size="16" font-weight="600">${caption}</text>
</svg>`;
    return new Blob([svg], { type: "image/svg+xml" });
  },

  async createChatSession(options: ChatSessionOptions = {}): Promise<AIChatSession> {
    const history: ChatMessage[] = [...(options.messages ?? [])];
    let used = history.reduce((sum, m) => sum + Math.ceil(m.content.length / 4), 12);
    const quota = 4096;
    return {
      get inputUsage() {
        return used;
      },
      get inputQuota() {
        return quota;
      },
      prompt(input: string, opts = {}) {
        history.push({ role: "user", content: input });
        const reply = mockChat(input, history);
        history.push({ role: "assistant", content: reply });
        used += Math.ceil((input.length + reply.length) / 4);
        return streamWords(reply, opts.signal);
      },
      destroy() {},
    };
  },
};
