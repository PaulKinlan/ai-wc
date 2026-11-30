/**
 * Default provider backed by Chrome Built-in AI.
 *
 * Feature-detects all 7 Chrome Built-in AI APIs (`LanguageModel`, `Summarizer`,
 * `Translator`, `LanguageDetector`, `Writer`, `Rewriter`, `Proofreader`) and
 * falls back to legacy `self.ai.languageModel` / `self.ai.summarizer` namespaces
 * from earlier origin trials. Safe to import in any browser or Node test.
 */
import {
  abortError,
  AIUnavailableError,
  collectText,
  raceAbort,
  streamToIterable,
  type AIChatSession,
  type AIProvider,
  type Availability,
  type AvailabilityOptions,
  type Capability,
  type ChatMessage,
  type ChatSessionOptions,
  type DescribeImageOptions,
  type DetectedLanguage,
  type GenerateOptions,
  type ImageSource,
  type ProofreadCorrection,
  type ProofreadOptions,
  type ProofreadResult,
  type RewriteOptions,
  type SummarizeOptions,
  type TranslateOptions,
  type WriteOptions,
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
  inputUsage?: number;
  inputQuota?: number;
  clone?(options?: { signal?: AbortSignal }): Promise<LanguageModelSession>;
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

interface TranslatorSession {
  translate(text: string, options?: { signal?: AbortSignal }): Promise<string>;
  translateStreaming?(text: string, options?: { signal?: AbortSignal }): Chunks;
  destroy?(): void;
}

interface LanguageDetectorSession {
  detect(
    text: string,
    options?: { signal?: AbortSignal }
  ): Promise<DetectedLanguage[]>;
  destroy?(): void;
}

interface WriterSession {
  write(
    prompt: string,
    options?: { context?: string; signal?: AbortSignal }
  ): Promise<string>;
  writeStreaming?(
    prompt: string,
    options?: { context?: string; signal?: AbortSignal }
  ): Chunks;
  destroy?(): void;
}

interface RewriterSession {
  rewrite(
    text: string,
    options?: { context?: string; signal?: AbortSignal }
  ): Promise<string>;
  rewriteStreaming?(
    text: string,
    options?: { context?: string; signal?: AbortSignal }
  ): Chunks;
  destroy?(): void;
}

interface ProofreaderSession {
  proofread(
    text: string,
    options?: { signal?: AbortSignal }
  ): Promise<ProofreadResult>;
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
  Translator?: Factory<TranslatorSession>;
  LanguageDetector?: Factory<LanguageDetectorSession>;
  Writer?: Factory<WriterSession>;
  Rewriter?: Factory<RewriterSession>;
  Proofreader?: Factory<ProofreaderSession>;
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

function summarizerFactory(): Factory<SummarizerSession> | null {
  const g = globals();
  return g.Summarizer ?? g.ai?.summarizer ?? null;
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

const AVAILABILITY_TIMEOUT_MS = 1000;

async function factoryAvailability<S>(
  factory: Factory<S> | undefined | null,
  options?: unknown
): Promise<Availability> {
  if (!factory) return "unavailable";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const withTimeout = <T>(p: Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), AVAILABILITY_TIMEOUT_MS);
      p.then(resolve, reject);
    });
  try {
    if (typeof factory.availability === "function") {
      return normaliseAvailability(
        await withTimeout(factory.availability(options))
      );
    }
    if (typeof factory.capabilities === "function") {
      return normaliseAvailability(
        (await withTimeout(factory.capabilities())).available
      );
    }
  } catch {
    return "unavailable";
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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
  return streamToIterable(chunks as ReadableStream<string>);
}

async function* yieldChunks(start: () => Chunks | Promise<string>) {
  const out = start();
  if (out instanceof Promise) {
    yield await out;
    return;
  }
  yield* toIterable(out);
}

/** Streams from a temporary session and always destroys it afterwards. */
async function* streamAndDestroy(
  session: { destroy?(): void },
  start: () => Chunks | Promise<string>
): AsyncIterable<string> {
  try {
    yield* yieldChunks(start);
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

function wrapLanguageModelSession(
  session: LanguageModelSession,
  legacy: boolean
): AIChatSession {
  return {
    get inputUsage() {
      return session.inputUsage;
    },
    get inputQuota() {
      return session.inputQuota;
    },
    prompt(input: string, opts: { signal?: AbortSignal; responseSchema?: unknown } = {}) {
      const promptOptions: Record<string, unknown> = { signal: opts.signal };
      let finalInput = input;
      if (opts.responseSchema && !legacy) {
        promptOptions.responseConstraint = opts.responseSchema;
      } else if (opts.responseSchema && legacy) {
        finalInput = `${input}\n\nRespond ONLY with JSON matching this JSON schema:\n${JSON.stringify(opts.responseSchema)}`;
      }
      return yieldChunks(() =>
        session.promptStreaming
          ? session.promptStreaming(finalInput, promptOptions)
          : session.prompt(finalInput, promptOptions)
      );
    },
    async clone(opts) {
      if (!session.clone) {
        throw new Error("Session cloning is not supported by this engine.");
      }
      const cloned = await session.clone(opts);
      return wrapLanguageModelSession(cloned, legacy);
    },
    destroy() {
      session.destroy?.();
    },
  };
}

/**
 * Probes every Chrome Built-in AI API present in `globalThis` so diagnostics
 * UIs can show live per-API status.
 */
export async function getChromeAICapabilities(): Promise<
  Record<string, Availability>
> {
  const g = globals();
  const lm = languageModelFactory();
  const [
    prompt,
    promptImage,
    summarizer,
    translator,
    languageDetector,
    writer,
    rewriter,
    proofreader,
  ] = await Promise.all([
    lm ? factoryAvailability(lm.factory) : Promise.resolve<Availability>("unavailable"),
    lm && !lm.legacy
      ? factoryAvailability(lm.factory, IMAGE_OPTIONS)
      : Promise.resolve<Availability>("unavailable"),
    factoryAvailability(summarizerFactory()),
    factoryAvailability(g.Translator, {
      sourceLanguage: "en",
      targetLanguage: "es",
    }),
    factoryAvailability(g.LanguageDetector),
    factoryAvailability(g.Writer),
    factoryAvailability(g.Rewriter),
    factoryAvailability(g.Proofreader),
  ]);
  return {
    prompt,
    promptImage,
    summarizer,
    translator,
    languageDetector,
    writer,
    rewriter,
    proofreader,
  };
}

export function parseProofreadResponse(
  raw: string,
  original: string
): ProofreadResult {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end >= start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as {
        correctedInput?: unknown;
        corrections?: unknown;
      };
      if (typeof parsed.correctedInput === "string") {
        const corrections = Array.isArray(parsed.corrections)
          ? (parsed.corrections.filter(
              (c) => c && typeof (c as ProofreadCorrection).correction === "string"
            ) as ProofreadCorrection[])
          : undefined;
        return { correctedInput: parsed.correctedInput, corrections };
      }
    } catch {
      /* fall through to plain text */
    }
  }
  const trimmed = raw.trim();
  return { correctedInput: trimmed || original };
}

export const chromeBuiltInProvider: AIProvider = {
  name: "Chrome Built-in AI",

  async availability(
    capability: Capability,
    options?: AvailabilityOptions
  ): Promise<Availability> {
    const g = globals();
    const lm = languageModelFactory();
    const checkWithFallback = async (
      factory: Factory<never> | null | undefined,
      opts?: unknown
    ) => {
      if (factory) {
        const status = await factoryAvailability(factory, opts);
        if (status !== "unavailable") return status;
      }
      return lm ? factoryAvailability(lm.factory) : "unavailable";
    };

    switch (capability) {
      case "summarize":
        return checkWithFallback(summarizerFactory() as Factory<never> | null);
      case "translate": {
        const pair =
          options?.sourceLanguage && options?.targetLanguage
            ? {
                sourceLanguage: options.sourceLanguage,
                targetLanguage: options.targetLanguage,
              }
            : { sourceLanguage: "en", targetLanguage: "es" };
        return checkWithFallback(g.Translator as Factory<never> | undefined, pair);
      }
      case "detect-language":
        return factoryAvailability(g.LanguageDetector);
      case "write":
        return checkWithFallback(g.Writer as Factory<never> | undefined);
      case "rewrite":
        return checkWithFallback(g.Rewriter as Factory<never> | undefined);
      case "proofread":
        return checkWithFallback(g.Proofreader as Factory<never> | undefined);
      case "image":
        if (!lm || lm.legacy) return "unavailable";
        return factoryAvailability(lm.factory, IMAGE_OPTIONS);
      case "generate-image":
        return "unavailable";
      default:
        return lm ? factoryAvailability(lm.factory) : "unavailable";
    }
  },

  async createChatSession(
    options: ChatSessionOptions = {}
  ): Promise<AIChatSession> {
    const lm = languageModelFactory();
    if (!lm) throw unavailable("LanguageModel");
    const session = await createLanguageModel(options, options.messages ?? []);
    return wrapLanguageModelSession(session, lm.legacy);
  },

  generate(prompt: string, options: GenerateOptions = {}) {
    const messages = options.messages ?? [];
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
      return chromeBuiltInProvider.generate(summarizePrompt(text, options), {
        ...options,
        task: "summarize",
      });
    }
    return (async function* () {
      if (options.signal?.aborted) throw abortError();
      const session = await s.create({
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

  translate(text: string, options: TranslateOptions) {
    const translator = globals().Translator;
    if (!translator || !options.sourceLanguage) {
      return chromeBuiltInProvider.generate(translatePrompt(text, options), {
        ...options,
        task: "translate",
      });
    }
    return (async function* () {
      if (options.signal?.aborted) throw abortError();
      try {
        const session = await translator.create({
          sourceLanguage: options.sourceLanguage,
          targetLanguage: options.targetLanguage,
          signal: options.signal,
          monitor: monitor(options.onDownloadProgress),
        });
        const callOptions = { signal: options.signal };
        yield* streamAndDestroy(session, () =>
          session.translateStreaming
            ? session.translateStreaming(text, callOptions)
            : session.translate(text, callOptions)
        );
      } catch (err) {
        // Fallback to Prompt API when Translator does not support the language pair.
        if (options.signal?.aborted) throw err;
        const lm = languageModelFactory();
        if (!lm) throw err;
        yield* yieldChunks(() =>
          chromeBuiltInProvider.generate(translatePrompt(text, options), {
            ...options,
            task: "translate",
          }) as AsyncIterable<string>
        );
      }
    })();
  },

  async detectLanguage(
    text: string,
    options: {
      signal?: AbortSignal;
      onDownloadProgress?: (fraction: number) => void;
    } = {}
  ): Promise<DetectedLanguage[]> {
    const ld = globals().LanguageDetector;
    if (!ld) throw unavailable("LanguageDetector");
    if (options.signal?.aborted) throw abortError();
    const detector = await ld.create({
      signal: options.signal,
      monitor: monitor(options.onDownloadProgress),
    });
    try {
      return await raceAbort(
        detector.detect(text, { signal: options.signal }),
        options.signal
      );
    } finally {
      detector.destroy?.();
    }
  },

  write(prompt: string, options: WriteOptions = {}) {
    const writer = globals().Writer;
    if (!writer) {
      return chromeBuiltInProvider.generate(writePrompt(prompt, options), {
        ...options,
        task: "write",
      });
    }
    return (async function* () {
      if (options.signal?.aborted) throw abortError();
      const session = await writer.create({
        tone: options.tone ?? "neutral",
        format: options.format ?? "plain-text",
        length: options.length ?? "medium",
        ...(options.context ? { sharedContext: options.context } : {}),
        signal: options.signal,
        monitor: monitor(options.onDownloadProgress),
      });
      const callOptions = { signal: options.signal, context: options.context };
      yield* streamAndDestroy(session, () =>
        session.writeStreaming
          ? session.writeStreaming(prompt, callOptions)
          : session.write(prompt, callOptions)
      );
    })();
  },

  rewrite(text: string, options: RewriteOptions = {}) {
    const rewriter = globals().Rewriter;
    if (!rewriter) {
      return chromeBuiltInProvider.generate(rewritePrompt(text, options), {
        ...options,
        task: "rewrite",
      });
    }
    return (async function* () {
      if (options.signal?.aborted) throw abortError();
      const session = await rewriter.create({
        tone: options.tone ?? "as-is",
        format: options.format ?? "as-is",
        length: options.length ?? "as-is",
        ...(options.context ? { sharedContext: options.context } : {}),
        signal: options.signal,
        monitor: monitor(options.onDownloadProgress),
      });
      const callOptions = { signal: options.signal, context: options.context };
      yield* streamAndDestroy(session, () =>
        session.rewriteStreaming
          ? session.rewriteStreaming(text, callOptions)
          : session.rewrite(text, callOptions)
      );
    })();
  },

  async proofread(
    text: string,
    options: ProofreadOptions = {}
  ): Promise<ProofreadResult> {
    const pr = globals().Proofreader;
    if (!pr) {
      const schema = {
        type: "object",
        properties: {
          correctedInput: { type: "string" },
          corrections: {
            type: "array",
            items: {
              type: "object",
              properties: {
                correction: { type: "string" },
                explanation: { type: "string" },
              },
              required: ["correction"],
            },
          },
        },
        required: ["correctedInput"],
      };
      const raw = await collectText(
        chromeBuiltInProvider.generate(proofreadPrompt(text, options), {
          signal: options.signal,
          task: "proofread",
          responseSchema: schema,
          onDownloadProgress: options.onDownloadProgress,
        }),
        undefined,
        options.signal
      );
      return parseProofreadResponse(raw, text);
    }
    if (options.signal?.aborted) throw abortError();
    const session = await pr.create({
      ...(options.expectedInputLanguages?.length
        ? { expectedInputLanguages: options.expectedInputLanguages }
        : {}),
      includeCorrectionTypes: options.includeCorrectionTypes ?? true,
      includeCorrectionExplanations:
        options.includeCorrectionExplanations ?? true,
      signal: options.signal,
      monitor: monitor(options.onDownloadProgress),
    });
    try {
      return await raceAbort(
        session.proofread(text, { signal: options.signal }),
        options.signal
      );
    } finally {
      session.destroy?.();
    }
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

export function translatePrompt(
  text: string,
  options: TranslateOptions
): string {
  const from = options.sourceLanguage ? ` from ${options.sourceLanguage}` : "";
  return `Translate the following text${from} into ${options.targetLanguage}. Preserve meaning and tone. Reply with only the translation.\n\n---\n${text}`;
}

export function writePrompt(prompt: string, options: WriteOptions = {}): string {
  const tone = options.tone && options.tone !== "neutral" ? ` Tone: ${options.tone}.` : "";
  const length = options.length ? ` Length: ${options.length}.` : "";
  const format = options.format === "markdown" ? " Format as Markdown." : " Reply in plain text.";
  const context = options.context ? ` Context: ${options.context}.` : "";
  return `Write text for this request.${tone}${length}${format}${context}\n\nRequest: ${prompt}`;
}

export function rewritePrompt(
  text: string,
  options: RewriteOptions = {}
): string {
  const tone = options.tone && options.tone !== "as-is" ? ` Make it ${options.tone.replace("more-", "")}.` : "";
  const length = options.length && options.length !== "as-is" ? ` Make it ${options.length}.` : "";
  const format = options.format === "markdown" ? " Format as Markdown." : "";
  const context = options.context ? ` Instructions: ${options.context}.` : "";
  return `Rewrite the following text.${tone}${length}${format}${context} Reply with the rewritten text only.\n\n---\n${text}`;
}

export function proofreadPrompt(
  text: string,
  options: ProofreadOptions = {}
): string {
  const context = options.context ? `Context: ${options.context}\n` : "";
  return `${context}Proofread and fix spelling, grammar, and punctuation in the following text without changing the author's meaning. Return JSON { "correctedInput": "...", "corrections": [{ "correction": "...", "explanation": "..." }] }.\n\n---\n${text}`;
}
