/**
 * Provider interface shared by every @ai-wc component.
 *
 * A provider is anything that can turn a prompt into text. The minimal
 * contract is a single `generate(prompt, { signal })` function that returns
 * either a `Promise<string>` or an `AsyncIterable<string>` of text deltas.
 * Optional capabilities (`summarize`, `describeImage`, `availability`) let a
 * provider use specialised APIs when it has them.
 */

export type Availability =
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable";

/** Which capability a component needs from a provider. */
export type Capability = "text" | "summarize" | "image" | "structured";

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

export type ImageSource = Blob | HTMLImageElement;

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
  /** Defaults to "available" when omitted. */
  availability?: (capability: Capability) => Promise<Availability>;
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
  let aborted: Promise<never> | null = null;
  let onAbort: (() => void) | null = null;
  if (signal) {
    aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortError());
      signal.addEventListener("abort", onAbort, { once: true });
    });
    aborted.catch(() => {});
  }
  const race = <T>(p: Promise<T> | T): Promise<T> =>
    aborted ? Promise.race([Promise.resolve(p), aborted]) : Promise.resolve(p);

  let iterator: AsyncIterator<string> | null = null;
  try {
    const resolved = await race(result);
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
      const step = await race(iterator.next());
      if (step.done) break;
      const delta = String(step.value ?? "");
      full += delta;
      onChunk?.(delta, full);
    }
    iterator = null;
    return full;
  } finally {
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    // Let the provider clean up (e.g. destroy sessions); don't wait on it.
    if (iterator?.return) {
      void Promise.resolve(iterator.return()).catch(() => {});
    }
  }
}
