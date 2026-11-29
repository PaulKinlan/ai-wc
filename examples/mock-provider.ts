/**
 * A deterministic, offline mock provider so the demo works in any browser
 * without Chrome Built-in AI. It streams word-by-word and honours AbortSignal.
 */
import type {
  AIProvider,
  ChatMessage,
  GenerateOptions,
  JSONSchema,
  SummarizeOptions,
} from "@ai-wc/core";

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted)
      return reject(new DOMException("Aborted", "AbortError"));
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
    await sleep(45, signal);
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
      return picked.map((s) => `• ${s}`).join("\n");
  }
}

function userText(prompt: string): string {
  const match = prompt.match(/"""([\s\S]*)"""/);
  return match ? match[1] : prompt;
}

function mockFormFill(prompt: string, schema: JSONSchema): string {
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
      if (word && lower.includes(word))
        out[name] = !/\b(no|not|don't|without)\b/.test(lower);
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

function mockChat(prompt: string, messages: ChatMessage[] = []): string {
  const turns = messages.filter((m) => m.role === "user").length;
  return `(mock reply #${turns}) You said: “${prompt}”. This demo is running the offline mock provider — switch it off in Chrome with Built-in AI enabled to talk to Gemini Nano. Note that <b>markup</b> in replies is shown as plain text.`;
}

export const mockProvider: AIProvider = {
  name: "Mock provider",
  async availability() {
    return "available";
  },
  generate(prompt: string, options: GenerateOptions = {}) {
    const { signal, responseSchema, task, messages } = options;
    if (responseSchema) {
      return sleep(500, signal).then(() =>
        mockFormFill(prompt, responseSchema)
      );
    }
    const reply =
      task === "summarize" ? mockSummary(prompt) : mockChat(prompt, messages);
    return streamWords(reply, signal);
  },
  summarize(text: string, options: SummarizeOptions = {}) {
    return streamWords(mockSummary(text, options), options.signal);
  },
  async describeImage(image, { signal } = {}) {
    await sleep(700, signal);
    if (image instanceof HTMLImageElement && image.dataset.mockAlt) {
      return image.dataset.mockAlt;
    }
    return "A sample image (mock description)";
  },
};
