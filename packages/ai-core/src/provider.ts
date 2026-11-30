/**
 * Provider interface shared by every @ai-wc component.
 *
 * A provider is anything that can turn a prompt into text. The minimal
 * contract is a single `generate(prompt, { signal })` function that returns
 * a `string`, `Promise<string>`, `AsyncIterable<string>` or `ReadableStream<string>`.
 * Optional capabilities (`summarize`, `describeImage`, `translate`,
 * `detectLanguage`, `write`, `rewrite`, `proofread`, `generateImage`,
 * `createChatSession`, `availability`) let providers expose specialised APIs.
 */

export type Availability =
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable";

/** Which capability a component needs from a provider. */
export type Capability =
  | "text"
  | "summarize"
  | "image"
  | "structured"
  | "translate"
  | "detect-language"
  | "write"
  | "rewrite"
  | "proofread"
  | "generate-image";

export type GenerateResult =
  | string
  | Promise<string>
  | AsyncIterable<string>
  | ReadableStream<string>;

export interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

/** A JSON schema object (kept loose on purpose). */
export type JSONSchema = Record<string, unknown>;

export interface GenerateOptions {
  /** Aborted when the element disconnects, is re-run or the user stops it. */
  signal?: AbortSignal;
  /** Which component/task issued the request. */
  task?: string;
  /** Optional system instruction. */
  system?: string;
  /** Full conversation (including the latest user turn) for chat. */
  messages?: ChatMessage[];
  /** When set, the response MUST be JSON matching this schema. */
  responseSchema?: JSONSchema;
  /** Called with model download progress (0..1) when applicable. */
  onDownloadProgress?: (fraction: number) => void;
}

export interface SummarizeOptions extends GenerateOptions {
  type?: "key-points" | "tldr" | "teaser" | "headline";
  format?: "plain-text" | "markdown";
  length?: "short" | "medium" | "long";
  context?: string;
}

export interface DescribeImageOptions {
  signal?: AbortSignal;
  /** Instruction for the captioning model. */
  prompt?: string;
  onDownloadProgress?: (fraction: number) => void;
}

export interface TranslateOptions extends GenerateOptions {
  sourceLanguage?: string;
  targetLanguage: string;
}

export interface DetectedLanguage {
  detectedLanguage: string;
  confidence?: number;
}

export interface WriteOptions extends GenerateOptions {
  tone?: "formal" | "neutral" | "casual";
  format?: "plain-text" | "markdown";
  length?: "short" | "medium" | "long";
  context?: string;
}

export interface RewriteOptions extends GenerateOptions {
  tone?: "as-is" | "more-formal" | "more-casual";
  format?: "as-is" | "plain-text" | "markdown";
  length?: "as-is" | "shorter" | "longer";
  context?: string;
}

export interface ProofreadCorrection {
  correction: string;
  startIndex?: number;
  endIndex?: number;
  type?: string;
  explanation?: string;
}

export interface ProofreadResult {
  correctedInput: string;
  corrections?: ProofreadCorrection[];
}

export interface ProofreadOptions {
  signal?: AbortSignal;
  context?: string;
  expectedInputLanguages?: string[];
  includeCorrectionTypes?: boolean;
  includeCorrectionExplanations?: boolean;
  onDownloadProgress?: (fraction: number) => void;
}

export interface GenerateImageOptions {
  signal?: AbortSignal;
  width?: number;
  height?: number;
  aspectRatio?: string;
  onDownloadProgress?: (fraction: number) => void;
}

export interface ChatSessionOptions {
  system?: string;
  messages?: ChatMessage[];
  signal?: AbortSignal;
  onDownloadProgress?: (fraction: number) => void;
}

/** Persistent multi-turn session preserving model KV cache when available. */
export interface AIChatSession {
  prompt(
    input: string,
    options?: { signal?: AbortSignal; responseSchema?: JSONSchema }
  ): GenerateResult;
  readonly inputUsage?: number;
  readonly inputQuota?: number;
  clone?(options?: { signal?: AbortSignal }): Promise<AIChatSession>;
  destroy?(): void;
}

export type AvailabilityOptions = Record<string, unknown>;

export type ImageSource =
  | Blob
  | HTMLImageElement
  | ImageBitmap
  | HTMLCanvasElement
  | OffscreenCanvas;

export type GenerateFn = (
  prompt: string,
  options: GenerateOptions
) => GenerateResult;

export interface AIProvider {
  /** Human readable name, shown in status messages. */
  name?: string;
  generate: GenerateFn;
  summarize?: (text: string, options: SummarizeOptions) => GenerateResult;
  describeImage?: (
    image: ImageSource,
    options: DescribeImageOptions
  ) => Promise<string>;
  translate?: (text: string, options: TranslateOptions) => GenerateResult;
  detectLanguage?: (
    text: string,
    options?: {
      signal?: AbortSignal;
      onDownloadProgress?: (fraction: number) => void;
    }
  ) => Promise<DetectedLanguage[]>;
  write?: (prompt: string, options: WriteOptions) => GenerateResult;
  rewrite?: (text: string, options: RewriteOptions) => GenerateResult;
  proofread?: (
    text: string,
    options: ProofreadOptions
  ) => Promise<ProofreadResult>;
  generateImage?: (
    prompt: string,
    options: GenerateImageOptions
  ) => Promise<Blob>;
  createChatSession?: (options: ChatSessionOptions) => Promise<AIChatSession>;
  /** Defaults to "available" when omitted. */
  availability?: (
    capability: Capability,
    options?: AvailabilityOptions
  ) => Promise<Availability>;
}

/** Anything accepted by `el.provider = ...` or `setDefaultProvider(...)`. */
export type ProviderLike = AIProvider | GenerateFn;

export class AIUnavailableError extends Error {
  constructor(message = "AI is unavailable in this browser.") {
    super(message);
    this.name = "AIUnavailableError";
  }
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: string }).name === "AbortError"
  );
}

export function abortError(): Error {
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

/** Normalises a function or provider object into an `AIProvider`. */
export function toProvider(provider: ProviderLike): AIProvider {
  if (typeof provider === "function") {
    return { name: provider.name || "custom", generate: provider };
  }
  if (!provider || typeof provider.generate !== "function") {
    throw new TypeError(
      "A provider must be a function or an object with a generate() method."
    );
  }
  return provider;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<string> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AsyncIterable<string>)[Symbol.asyncIterator] === "function"
  );
}

function isReadableStream(value: unknown): value is ReadableStream<string> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ReadableStream<string>).getReader === "function"
  );
}

/** Converts a ReadableStream into an async iterable (for older engines). */
export async function* streamToIterable<T>(
  stream: ReadableStream<T>
): AsyncIterable<T> {
  const reader = stream.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value as T;
    }
  } finally {
    reader.releaseLock();
  }
}

/** Races a promise against `signal` so callers unblock immediately on abort. */
export async function raceAbort<T>(
  value: Promise<T> | T,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) throw abortError();
  if (!signal) return Promise.resolve(value);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(value).then(
      (res) => {
        signal.removeEventListener("abort", onAbort);
        resolve(res);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Consumes any `GenerateResult`, calling `onChunk` with each text delta, and
 * resolves with the full text. Rejects with an AbortError as soon as `signal`
 * aborts, even if the provider ignores the signal.
 */
export async function collectText(
  result: GenerateResult,
  onChunk?: (delta: string, full: string) => void,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) throw abortError();
  let iterator: AsyncIterator<string> | null = null;
  try {
    const resolved = await raceAbort(result, signal);
    if (typeof resolved === "string") {
      onChunk?.(resolved, resolved);
      return resolved;
    }
    let iterable: AsyncIterable<string> | null = null;
    if (isAsyncIterable(resolved)) iterable = resolved;
    else if (isReadableStream(resolved)) iterable = streamToIterable(resolved);
    if (!iterable) {
      throw new TypeError(
        "Provider must return a string, Promise<string> or AsyncIterable<string>."
      );
    }
    iterator = iterable[Symbol.asyncIterator]();
    let full = "";
    while (true) {
      const step = await raceAbort(iterator.next(), signal);
      if (step.done) break;
      const delta = String(step.value ?? "");
      full += delta;
      onChunk?.(delta, full);
    }
    iterator = null;
    return full;
  } finally {
    // Let the provider clean up (e.g. destroy sessions); don't wait on it.
    if (iterator?.return) {
      void Promise.resolve(iterator.return()).catch(() => {});
    }
  }
}
