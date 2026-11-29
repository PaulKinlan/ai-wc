# AI Web Components

Drop-in, accessible, **zero-key** Web Components that add AI features to any page.
They use [Chrome Built-in AI](https://developer.chrome.com/docs/ai/built-in) (Gemini Nano, on device) by default and
accept any provider you plug in — a server-side AI router, another model, or a mock for tests.

| Element | Package | What it does |
| --- | --- | --- |
| `<ai-summarize>` | `@ai-wc/summarize` | Summarizes slotted text or a `target` element (Summarizer API). |
| `<ai-alt-text>` | `@ai-wc/alt-text` | Suggests alt text for an image; writes `alt` only when the user applies it. |
| `<ai-form-fill>` | `@ai-wc/form-fill` | Natural language → structured JSON for a form's fields, preview, fill on confirm. |
| `<ai-chat>` | `@ai-wc/chat` | Compact streaming chat with Stop; model text rendered as text only. |

Every component has a clean Shadow DOM, `color-scheme: light dark` with `light-dark()` tokens, an `aria-live`
status region, full keyboard support, a clear "unavailable" state, and cancels in-flight work (via `AbortSignal`)
on disconnect, re-run or Stop.

Earlier experiments are still here and unchanged: `<ai-summarize-component>` (form-associated summarizing input,
`@ai-wc/summarize-component`), `<ai-translate-component>`, `<ai-image-input>`, `<ai-date-input>` and
`<ai-example-component>`.

## Quickstart

```bash
npm ci
npm run build          # builds every package + the demo site (examples/dist)
npm run examples:dev   # demo at http://localhost:3001
```

```html
<script type="module">
  import "@ai-wc/summarize";
  import "@ai-wc/alt-text";
  import "@ai-wc/form-fill";
  import "@ai-wc/chat";
</script>

<ai-summarize>Long article text…</ai-summarize>

<ai-alt-text><img src="photo.jpg"></ai-alt-text>

<ai-form-fill for="signup"></ai-form-fill>
<form id="signup">…</form>

<ai-chat system="You are a concise assistant."></ai-chat>
```

The demo page has a **"Use mock provider"** toggle so every component works in any browser without Chrome AI.

## Provider interface

The minimal provider is one function:

```ts
type GenerateResult = Promise<string> | AsyncIterable<string>; // async iterables yield text deltas

generate(prompt: string, options: {
  signal?: AbortSignal;            // aborted on disconnect / re-run / Stop
  task?: "summarize" | "chat" | "form-fill" | "alt-text";
  system?: string;                 // system instruction
  messages?: ChatMessage[];        // full chat history (ai-chat)
  responseSchema?: object;         // JSON schema the reply must match (ai-form-fill)
}): GenerateResult;
```

A provider object may also implement optional capabilities:

```ts
interface AIProvider {
  name?: string;
  generate(prompt, options): GenerateResult;
  summarize?(text, { type, format, length, context, signal }): GenerateResult;
  describeImage?(image: Blob | HTMLImageElement, { signal, prompt }): Promise<string>;
  availability?(capability: "text" | "summarize" | "image" | "structured"):
    Promise<"available" | "downloadable" | "downloading" | "unavailable">;
}
```

Plug it in per element or globally:

```js
import { setDefaultProvider, createHttpProvider } from "@ai-wc/core"; // also re-exported by every component

// Per element: a bare function or a provider object.
document.querySelector("ai-chat").provider = async function* (prompt, { signal }) {
  yield* myModel.stream(prompt, { signal });
};

// Globally, for every element without its own provider (shared across bundles):
setDefaultProvider({ generate: (prompt, opts) => router.generate(prompt, opts) });

// HTTP transport hook, e.g. a port-authority AI Router endpoint. Sends
// { prompt, task, system, messages, responseSchema } and accepts JSON ({ text }),
// streamed text, or Server-Sent Events.
setDefaultProvider(createHttpProvider({ url: "/api/ai", headers: { authorization: "Bearer …" } }));

setDefaultProvider(null); // back to Chrome Built-in AI
```

### Default: Chrome Built-in AI

`chromeBuiltInProvider` feature-detects the `Summarizer` and `LanguageModel` globals and falls back to the legacy
`self.ai.summarizer` / `self.ai.languageModel` namespaces. It streams with `promptStreaming()` /
`summarizeStreaming()`, uses `responseConstraint` for JSON, and multimodal
`expectedInputs: [{ type: "image" }]` for images. Sessions are destroyed after each request. When nothing is
available, components show an "unavailable" status and disable their action button until a provider is set.

## Components

All components emit `ai-complete` and `ai-error` (`bubbles`, `composed`), expose `provider`, `state`
(`idle | loading | done | error | unavailable`, also reflected as an attribute), `availability`, `busy` and
`abort()`. Escape stops an in-flight request.

### `<ai-summarize>`

| Attribute | Description |
| --- | --- |
| `target` | CSS selector of the element to summarize (`input`/`textarea` use their value). Defaults to slotted text. |
| `type` | `key-points` (default), `tldr`, `teaser`, `headline` |
| `format` | `plain-text` (default) or `markdown` (still rendered as text) |
| `length` | `short`, `medium` (default), `long` |
| `context` | Shared context passed to the summarizer |
| `auto` | Summarize on connect, and (with `target`) when the target's input changes |
| `button-label` | Label for the action button |

Methods: `summarize()`, `stop()`. Property: `summary`.

### `<ai-alt-text>`

Describes a slotted `<img>`, or one referenced with `for="img-id"` / `target="selector"`. The suggestion appears
in an editable textarea; **Apply** (or Ctrl+Enter) sets `img.alt`, **Dismiss** (or Escape) leaves it untouched.

```js
el.describeImage = async (img, { signal }) => (await captionService(img, { signal })).text;
```

Precedence: `el.describeImage` → `provider.describeImage` → Chrome multimodal `LanguageModel`. Text-only providers
show a clear "no image description handler" state. Methods: `suggest()`, `apply()`, `dismiss()`. Event:
`ai-alt-applied` (`{ alt, image }`).

### `<ai-form-fill>`

Targets a slotted `<form>` or `for="form-id"` / `target="selector"`. It discovers named fields (labels,
`select` options, radio groups, checkboxes, numbers, date formats), builds a JSON schema (sent as
`responseSchema` / Chrome `responseConstraint`), validates the reply against the fields, and shows a review table
with a per-field checkbox. The form is only changed when the user chooses **Fill form**; `input`/`change` events
are dispatched for each filled field. Password, file, hidden, payment-card and one-time-code fields are never
filled; add `data-ai-fill="off"` to exclude others.

Methods: `propose(text?)`, `apply()`, `discard()`. Properties: `value` (request text), `proposedValues`.
Event: `ai-form-filled` (`{ values, form }`). Slot `label` customises the textarea label.

### `<ai-chat>`

| Attribute | Description |
| --- | --- |
| `system` | System prompt |
| `placeholder` | Composer placeholder |
| `label` | Accessible name of the conversation log |

Enter sends, Shift+Enter adds a newline, Escape or **Stop** aborts (partial replies are kept and marked).
Messages live in a `role="log"` region; streaming replies are `aria-busy` until complete. Model text is written
with text nodes only — the component never uses `innerHTML` for model output. Methods: `send(text?)`, `stop()`,
`clear()`. Property: `messages`.

### Theming

Override the `--ai-accent`, `--ai-on-accent`, `--ai-surface`, `--ai-surface-2`, `--ai-text`, `--ai-muted`,
`--ai-border`, `--ai-danger` and `--ai-radius` custom properties, or style the exposed `part`s (`button`,
`stop-button`, `output`, `status`, `log`, `message`, …).

## Development

```bash
npm run typecheck   # tsc for every package and the tests
npm run lint        # eslint (wireit, per package + tests/examples)
npm run build       # vite library builds + demo site
npm test            # Vitest (happy-dom) + node:test smoke tests for the dist bundles
```

Repository layout: `packages/ai-core` (provider interface, Chrome adapter, base element — bundled into each
component), `packages/ai-{summarize,alt-text,form-fill,chat}` (new components), the earlier packages, `examples/`
(demo site + mock provider) and `tests/`.

## Deploy

The demo is deployed as a static site with [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)
(`wrangler.jsonc`, assets directory `examples/dist`).

```bash
npm run deploy:dry-run   # build + wrangler deploy --dry-run
npm run deploy           # build + wrangler deploy (requires Cloudflare auth)
```

## License

(Details to be added)
