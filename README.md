# AI Web Components

Drop-in, accessible, **zero-dependency** Web Components that add AI capabilities to any web page.
They run on [Chrome Built-in AI](https://developer.chrome.com/docs/ai/built-in) (Gemini Nano and browser task APIs, on device) by default, and transparently fall back or swap cleanly via `<ai-provider>` or any `AIProvider` — HTTP routers, OpenAI-compatible endpoints, or local mocks.

| Element | Package | What it does |
| --- | --- | --- |
| `<ai-provider>` | `@ai-wc/provider` | Declarative WCCG Context wrapper supporting `built-in`, `hybrid` fallback, `http`, and `openai` modes. |
| `<ai-summarize>` | `@ai-wc/summarize` | Summarizes slotted text or `for` / `target` elements with Markdown lists and Copy. |
| `<ai-translate>` | `@ai-wc/translate` | Auto-detects language (`LanguageDetector`) and translates text (`Translator` API or provider). |
| `<ai-proofread>` | `@ai-wc/proofread` | Proofreads inputs (`Proofreader` API or provider) with word-level diff preview, Apply, and Undo. |
| `<ai-rewrite>` | `@ai-wc/rewrite` | Rewrites or writes text (`Rewriter` / `Writer` APIs) with tone/length presets, diff review, and Undo. |
| `<ai-alt-text>` | `@ai-wc/alt-text` | Suggests alt text for `<img>` (`for` / `target` / slotted) with live character budget and Apply confirmation. |
| `<ai-form-fill>` | `@ai-wc/form-fill` | Natural language / dictation / image → schema-constrained JSON, inline-editable review, Undo, and WebMCP. |
| `<ai-chat>` | `@ai-wc/chat` | Streaming chat with KV session reuse, token quota, safe DOM Markdown, suggestions, Copy, Regenerate, and persistence. |
| `<ai-date-input>` | `@ai-wc/date-input` | Form-associated `<input type="date">` with CSS Anchor-positioned offline + AI natural-language parser. |
| `<ai-image-input>` | `@ai-wc/image-input` | Form-associated image file input with pluggable AI generation dialog and ObjectURL lifecycle management. |

Umbrella package **`ai-wc`** re-exports every subpath (`ai-wc/summarize`, `ai-wc/provider`, etc.) plus a single-file bundle (`ai-wc/bundle`) sharing one copy of `@ai-wc/core`.

Every `AIElement` uses Constructable Stylesheets (`adoptedStyleSheets`) with `color-scheme: light dark` and `light-dark()` tokens, an `aria-live="polite"` status region, full keyboard support (`Escape` cancels, `Ctrl+Enter` confirms), download `<progress>` indication, and `AbortSignal` cleanup on disconnect or re-run. Model text is rendered exclusively through DOM nodes — never `innerHTML`.

## Quickstart

```bash
npm ci
npm run build          # builds all 12 packages, custom-elements.json, llms.txt & demo site
npm run examples:dev   # playground at http://localhost:3001
```

### Zero-JS Declarative Hybrid Fallback

Put Chrome Built-in AI first (private, zero cost) and fall back cleanly in browsers without on-device AI:

```html
<script type="module" src="./dist/ai-wc.bundle.js"></script>

<ai-provider mode="hybrid" url="/api/ai">
  <ai-summarize type="key-points">Long article text…</ai-summarize>
  <ai-translate target-language="es">Hello world!</ai-translate>
  <ai-chat system="You are concise.">
    <button slot="suggestions">Explain Baseline</button>
  </ai-chat>
</ai-provider>
```

Or via modular npm imports:

```js
import { setDefaultProvider, createFallbackProvider, createHttpProvider, chromeBuiltInProvider } from "ai-wc/core";
import "ai-wc/summarize";
import "ai-wc/chat";

setDefaultProvider(
  createFallbackProvider(chromeBuiltInProvider, createHttpProvider({ url: "/api/ai" }))
);
```

## Provider Interface

```ts
type GenerateResult = string | Promise<string> | AsyncIterable<string> | ReadableStream<string>;

interface AIProvider {
  name?: string;
  generate(prompt: string, options: GenerateOptions): GenerateResult;
  summarize?(text: string, options: SummarizeOptions): GenerateResult;
  translate?(text: string, options: TranslateOptions): GenerateResult;
  detectLanguage?(text: string, options?: { signal?: AbortSignal }): Promise<DetectedLanguage[]>;
  write?(prompt: string, options: WriteOptions): GenerateResult;
  rewrite?(text: string, options: RewriteOptions): GenerateResult;
  proofread?(text: string, options: ProofreadOptions): Promise<ProofreadResult>;
  describeImage?(image: ImageSource, options: DescribeImageOptions): Promise<string>;
  generateImage?(prompt: string, options: GenerateImageOptions): Promise<Blob>;
  createChatSession?(options: ChatSessionOptions): Promise<AIChatSession>;
  availability?(capability: Capability, options?: AvailabilityOptions): Promise<Availability>;
}
```

`@ai-wc/core` includes three built-in adapters plus a composer:
- **`chromeBuiltInProvider`**: Feature-detects all 7 Chrome Built-in AI globals (`LanguageModel`, `Summarizer`, `Translator`, `LanguageDetector`, `Writer`, `Rewriter`, `Proofreader`) and legacy `self.ai.*` namespaces, reuses `AIChatSession`s for multi-turn KV cache performance, and exports `getChromeAICapabilities()`.
- **`createHttpProvider({ url, imageUrl, imageGenerationUrl, headers, body })`**: Supports JSON, plain text streams, SSE streams, and vision/image generation.
- **`createOpenAIProvider({ baseUrl, apiKey, model })`**: OpenAI-compatible `/chat/completions` client with SSE streaming, `response_format` JSON schema, and `image_url` vision.
- **`createFallbackProvider(...providers)`**: Resolves the first non-unavailable provider per capability and falls through on `AIUnavailableError`.

## Machine-Readable Metadata

- **`custom-elements.json`** ([Custom Elements Manifest v2.1.0](./custom-elements.json)) and `/custom-elements.json` in the deployed playground
- **`/llms.txt`** ([examples/public/llms.txt](./examples/public/llms.txt)) summarizing every component and endpoint for coding agents

## Theming & Shadow Parts

Override `--ai-accent`, `--ai-on-accent`, `--ai-surface`, `--ai-surface-2`, `--ai-text`, `--ai-muted`, `--ai-border`, `--ai-danger`, `--ai-radius`, or `--ai-chat-height`, or style exposed parts (`::part(button)`, `::part(output)`, `::part(diff)`, `::part(log)`, `::part(message)`, etc.).

## Development

```bash
npm run typecheck   # tsc for every workspace package + tests
npm run lint        # eslint across packages, tests, examples & scripts
npm run build       # vite library builds + .d.ts emission + metadata + demo site
npm test            # Vitest (happy-dom) + node:test dist/manifest smoke suite
```

## Deploy

Deployed via [Cloudflare Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/) (`wrangler.jsonc`, assets directory `examples/dist`):

```bash
npm run deploy:dry-run
npm run deploy
```

## License

MIT — see [LICENSE](./LICENSE).
