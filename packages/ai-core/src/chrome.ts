/**
 * Default provider backed by Chrome Built-in AI.
 *
 * Uses the `Summarizer` and `LanguageModel` globals when present and falls
 * back to the legacy `self.ai.summarizer` / `self.ai.languageModel`
 * namespaces from earlier origin trials. Everything is feature-detected so it
 * is safe to import in any browser (or in Node/happy-dom tests).
 */
import {
  abortError,
  AIUnavailableError,
  type AIProvider,
  type Availability,
  type Capability,
  type ChatMessage,
  type DescribeImageOptions,
  type GenerateOptions,
  type ImageSource,
  type SummarizeOptions,
} from "./provider.js";

type Chunks = ReadableStream<string> | AsyncIterable<string>;

interface DownloadMonitor {
  addEventListener(
    type: "downloadprogress",
    listener: (event: { loaded: number; total?: number }) => void
  ): void;
}

interface LanguageModelSession {
  prompt(
    input: unknown,
    options?: { signal?: AbortSignal; responseConstraint?: unknown }
  ): Promise<string>;
  promptStreaming?(
    input: unknown,
    options?: { signal?: AbortSignal; responseConstraint?: unknown }
  ): Chunks;
  destroy?(): void;
}

interface SummarizerSession {
  summarize(
    text: string,
    options?: { context?: string; signal?: AbortSignal }
  ): Promise<string>;
  summarizeStreaming?(
    text: string,
    options?: { context?: string; signal?: AbortSignal }
  ): Chunks;
  destroy?(): void;
}

interface Factory<S> {
  availability?(options?: unknown): Promise<string>;
  /** Legacy (origin trial) shape. */
  capabilities?(): Promise<{ available?: string }>;
  create(options?: unknown): Promise<S>;
}

interface ChromeAIGlobals {
  LanguageModel?: Factory<LanguageModelSession>;
  Summarizer?: Factory<SummarizerSession>;
  ai?: {
    languageModel?: Factory<LanguageModelSession>;
    summarizer?: Factory<SummarizerSession>;
  };
}

const globals = () => globalThis as unknown as ChromeAIGlobals;

function languageModelFactory(): {
  factory: Factory<LanguageModelSession>;
  legacy: boolean;
} | null {
  const g = globals();
  if (g.LanguageModel) return { factory: g.LanguageModel, legacy: false };
  if (g.ai?.languageModel) return { factory: g.ai.languageModel, legacy: true };
  return null;
}

function summarizerFactory(): {
  factory: Factory<SummarizerSession>;
  legacy: boolean;
} | null {
  const g = globals();
  if (g.Summarizer) return { factory: g.Summarizer, legacy: false };
  if (g.ai?.summarizer) return { factory: g.ai.summarizer, legacy: true };
  return null;
}

function normaliseAvailability(value: string | undefined): Availability {
  switch (value) {
    case "available":
    case "readily":
      return "available";
    case "downloadable":
    case "after-download":
      return "downloadable";
    case "downloading":
      return "downloading";
    default:
      return "unavailable";
  }
}

async function factoryAvailability<S>(
  factory: Factory<S>,
  options?: unknown
): Promise<Availability> {
  try {
    if (typeof factory.availability === "function") {
      return normaliseAvailability(await factory.availability(options));
    }
    if (typeof factory.capabilities === "function") {
      return normaliseAvailability((await factory.capabilities()).available);
    }
  } catch {
    return "unavailable";
  }
  // Factory exists but exposes no probe: assume usable.
  return "available";
}

const IMAGE_OPTIONS = {
  expectedInputs: [{ type: "text" }, { type: "image" }],
};

function monitor(onProgress?: (fraction: number) => void) {
  if (!onProgress) return undefined;
  return (m: DownloadMonitor) => {
    m.addEventListener("downloadprogress", (event) => {
      const total = event.total && event.total > 0 ? event.total : 1;
      onProgress(Math.min(1, event.loaded / total));
    });
  };
}

function toIterable(chunks: Chunks): AsyncIterable<string> {
  if (
    typeof (chunks as AsyncIterable<string>)[Symbol.asyncIterator] ===
    "function"
  ) {
    return chunks as AsyncIterable<string>;
  }
  const stream = chunks as ReadableStream<string>;
  return {
    async *[Symbol.asyncIterator]() {
      const reader = stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally {
        reader.releaseLock();
      }
    },
  };
}

/** Streams from a session and always destroys it afterwards. */
async function* streamAndDestroy(
  session: { destroy?(): void },
  start: () => Chunks | Promise<string>
): AsyncIterable<string> {
  try {
    const out = start();
    if (out instanceof Promise) {
      yield await out;
      return;
    }
    yield* toIterable(out);
  } finally {
    session.destroy?.();
  }
}

function initialPrompts(system?: string, history: ChatMessage[] = []) {
  const prompts: ChatMessage[] = [];
  if (system) prompts.push({ role: "system", content: system });
  for (const m of history) {
    if (m.role !== "system") prompts.push({ role: m.role, content: m.content });
  }
  return prompts;
}

function unavailable(what: string): AIUnavailableError {
  return new AIUnavailableError(
    `Chrome Built-in AI (${what}) is unavailable in this browser.`
  );
}

async function createLanguageModel(
  options: GenerateOptions,
  history: ChatMessage[] = [],
  extra: Record<string, unknown> = {}
) {
  const lm = languageModelFactory();
  if (!lm) throw unavailable("LanguageModel");
  if (options.signal?.aborted) throw abortError();
  const prompts = initialPrompts(options.system, history);
  return lm.factory.create({
    ...(prompts.length ? { initialPrompts: prompts } : {}),
    ...extra,
    signal: options.signal,
    monitor: monitor(options.onDownloadProgress),
  });
}

export const chromeBuiltInProvider: AIProvider = {
  name: "Chrome Built-in AI",

  async availability(capability: Capability): Promise<Availability> {
    const lm = languageModelFactory();
    switch (capability) {
      case "summarize": {
        const s = summarizerFactory();
        if (s) {
          const a = await factoryAvailability(s.factory);
          if (a !== "unavailable") return a;
        }
        return lm ? factoryAvailability(lm.factory) : "unavailable";
      }
      case "image":
        if (!lm || lm.legacy) return "unavailable";
        return factoryAvailability(lm.factory, IMAGE_OPTIONS);
      default:
        return lm ? factoryAvailability(lm.factory) : "unavailable";
    }
  },

  generate(prompt: string, options: GenerateOptions = {}) {
    const messages = options.messages ?? [];
    // The latest user turn is `prompt`; earlier turns seed the session.
    const history =
      messages.length && messages[messages.length - 1].role === "user"
        ? messages.slice(0, -1)
        : messages;
    const schema = options.responseSchema;
    return (async function* () {
      const lm = languageModelFactory();
      let input = prompt;
      if (schema && lm?.legacy) {
        input = `${prompt}\n\nRespond ONLY with JSON matching this JSON schema:\n${JSON.stringify(schema)}`;
      }
      const session = await createLanguageModel(options, history);
      const promptOptions: Record<string, unknown> = { signal: options.signal };
      if (schema && !lm?.legacy) promptOptions.responseConstraint = schema;
      yield* streamAndDestroy(session, () =>
        session.promptStreaming
          ? session.promptStreaming(input, promptOptions)
          : session.prompt(input, promptOptions)
      );
    })();
  },

  summarize(text: string, options: SummarizeOptions = {}) {
    const s = summarizerFactory();
    if (!s) {
      // Fall back to the Prompt API.
      return chromeBuiltInProvider.generate(summarizePrompt(text, options), {
        ...options,
        task: "summarize",
      });
    }
    return (async function* () {
      if (options.signal?.aborted) throw abortError();
      const session = await s.factory.create({
        type: options.type ?? "key-points",
        format: options.format ?? "plain-text",
        length: options.length ?? "medium",
        ...(options.context ? { sharedContext: options.context } : {}),
        signal: options.signal,
        monitor: monitor(options.onDownloadProgress),
      });
      const callOptions = { signal: options.signal };
      yield* streamAndDestroy(session, () =>
        session.summarizeStreaming
          ? session.summarizeStreaming(text, callOptions)
          : session.summarize(text, callOptions)
      );
    })();
  },

  async describeImage(
    image: ImageSource,
    options: DescribeImageOptions = {}
  ): Promise<string> {
    const lm = languageModelFactory();
    if (!lm || lm.legacy) throw unavailable("multimodal LanguageModel");
    const session = await createLanguageModel(
      {
        signal: options.signal,
        onDownloadProgress: options.onDownloadProgress,
      },
      [],
      IMAGE_OPTIONS
    );
    try {
      const text = await session.prompt(
        [
          {
            role: "user",
            content: [
              { type: "text", value: options.prompt ?? ALT_TEXT_PROMPT },
              { type: "image", value: image },
            ],
          },
        ],
        { signal: options.signal }
      );
      return text.trim();
    } finally {
      session.destroy?.();
    }
  },
};

export const ALT_TEXT_PROMPT =
  "Write concise alternative text (one sentence, under 125 characters) for this image for screen reader users. Describe the important content and purpose. Do not start with 'Image of' or 'Picture of'. Reply with the alt text only.";

export function summarizePrompt(
  text: string,
  options: SummarizeOptions = {}
): string {
  const type = options.type ?? "key-points";
  const length = options.length ?? "medium";
  const style: Record<string, string> = {
    "key-points": "as a short list of the key points",
    tldr: "as a TL;DR",
    teaser: "as an intriguing teaser",
    headline: "as a single headline",
  };
  const context = options.context ? `Context: ${options.context}\n\n` : "";
  return `${context}Summarize the following text ${style[type] ?? style["key-points"]} (${length} length). Reply with plain text only.\n\n---\n${text}`;
}
