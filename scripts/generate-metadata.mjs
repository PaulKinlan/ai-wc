import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const SHARED_CSS_VARS = [
  { name: "--ai-accent", description: "Primary accent color", default: "#0b57d0 / #a8c7fa" },
  { name: "--ai-on-accent", description: "Foreground text color on accent buttons", default: "#ffffff / #062e6f" },
  { name: "--ai-surface", description: "Component container surface background" },
  { name: "--ai-surface-2", description: "Secondary surface background for output/previews" },
  { name: "--ai-text", description: "Primary text color" },
  { name: "--ai-muted", description: "Secondary/status text color" },
  { name: "--ai-border", description: "Border and divider color" },
  { name: "--ai-danger", description: "Error and unavailable status color" },
  { name: "--ai-radius", description: "Outer host border radius", default: "12px" },
];

const SHARED_EVENTS = [
  { name: "ai-start", description: "Fired when an AI operation begins", type: { text: "CustomEvent<{ task: string }>" } },
  { name: "ai-abort", description: "Fired when an in-flight AI operation is aborted", type: { text: "CustomEvent<{ task: string }>" } },
  { name: "ai-error", description: "Fired when an AI operation fails", type: { text: "CustomEvent<{ error: unknown }>" } },
];

const SHARED_ATTRS = [
  { name: "state", description: "Reflected component state (idle | loading | done | error | unavailable)", type: { text: "AIState" } },
  { name: "availability", description: "Reflected capability availability (available | downloadable | downloading | unavailable)", type: { text: "Availability" } },
];

const SHARED_MEMBERS = [
  { kind: "field", name: "provider", type: { text: "AIProvider | null" }, description: "Per-element AIProvider override" },
  { kind: "field", name: "state", type: { text: "AIState" }, readonly: true, description: "Current lifecycle state" },
  { kind: "field", name: "availability", type: { text: "Availability" }, readonly: true, description: "Current capability availability" },
  { kind: "field", name: "busy", type: { text: "boolean" }, readonly: true, description: "True while an AI operation is running" },
  { kind: "method", name: "abort", description: "Cancels any in-flight AI request" },
  { kind: "method", name: "refreshAvailability", return: { type: { text: "Promise<Availability>" } }, description: "Re-probes the active provider capability" },
];

function attr(name, type, description, def) {
  return { name, type: { text: type }, description, ...(def !== undefined ? { default: def } : {}) };
}

function method(name, description, returnType = "void") {
  return { kind: "method", name, description, return: { type: { text: returnType } } };
}

function field(name, type, description, readonly = false) {
  return { kind: "field", name, type: { text: type }, description, ...(readonly ? { readonly: true } : {}) };
}

function part(name, description) {
  return { name, description };
}

const ELEMENTS = [
  {
    pkg: "@ai-wc/provider",
    module: "packages/ai-provider/src/ai-provider.ts",
    className: "AiProviderElement",
    tagName: "ai-provider",
    summary: "Declaratively scopes an AIProvider (including hybrid Chrome Built-in AI -> HTTP/OpenAI fallback) to descendants via the WCCG Context Protocol.",
    attributes: [
      attr("mode", '"built-in" | "hybrid" | "http" | "openai"', "Provider resolution mode", '"built-in"'),
      attr("url", "string", "HTTP router or OpenAI-compatible base URL"),
      attr("image-url", "string", "Optional vision endpoint override"),
      attr("image-generation-url", "string", "Optional image generation endpoint"),
      attr("model", "string", "Model ID when using OpenAI-compatible mode"),
      attr("api-key", "string", "Optional Bearer API key for OpenAI-compatible mode"),
      attr("name", "string", "Human-readable provider label"),
    ],
    members: [
      field("provider", "ProviderLike | null", "Custom provider object or function"),
      field("headers", "Record<string, string> | (() => Promise<Record<string, string>>)", "Custom request headers"),
      field("resolvedProvider", "AIProvider", "Active resolved provider served to descendants", true),
    ],
    events: [{ name: "ai-provider-change", description: "Fired when resolvedProvider changes", type: { text: "CustomEvent<{ provider: AIProvider }>" } }],
    slots: [{ name: "", description: "Descendant components consuming this provider" }],
    cssParts: [],
    cssProperties: [],
    includeBase: false,
  },
  {
    pkg: "@ai-wc/summarize",
    module: "packages/ai-summarize/src/ai-summarize.ts",
    className: "AiSummarize",
    tagName: "ai-summarize",
    summary: "Summarizes slotted text or a referenced element (for/target) via the Summarizer API or any AIProvider.",
    attributes: [
      attr("for", "string", "ID of target element to summarize"),
      attr("target", "string", "CSS selector of target element to summarize"),
      attr("type", '"key-points" | "tldr" | "teaser" | "headline"', "Summary style", '"key-points"'),
      attr("format", '"plain-text" | "markdown"', "Summary output format", '"plain-text"'),
      attr("length", '"short" | "medium" | "long"', "Summary length", '"medium"'),
      attr("context", "string", "Shared context passed to the summarizer"),
      attr("auto", "boolean", "Automatically summarize on connect and target input when available"),
      attr("button-label", "string", "Custom button label", '"Summarize"'),
    ],
    members: [
      field("summary", "string", "Most recent summary text", true),
      field("sourceText", "string", "Resolved input text", true),
      method("summarize", "Runs (or re-runs) summarization", "Promise<string | null>"),
      method("stop", "Stops in-flight summarization"),
    ],
    events: [{ name: "ai-complete", description: "Fired when summary completes", type: { text: "CustomEvent<{ text: string }>" } }],
    slots: [{ name: "", description: "Default text content to summarize when for/target is unset" }],
    cssParts: [part("button", "Primary Summarize button"), part("stop-button", "Stop button"), part("copy-button", "Copy button"), part("output", "Summary output region"), part("status", "Live status text")],
    cssProperties: SHARED_CSS_VARS,
    includeBase: true,
  },
  {
    pkg: "@ai-wc/alt-text",
    module: "packages/ai-alt-text/src/ai-alt-text.ts",
    className: "AiAltText",
    tagName: "ai-alt-text",
    summary: "Suggests accessible alt text for an image with an editable review box and applies img.alt only on confirmation.",
    attributes: [
      attr("for", "string", "ID of target <img>"),
      attr("target", "string", "CSS selector for target <img>"),
      attr("prompt", "string", "Custom caption instruction"),
    ],
    members: [
      field("describeImage", "DescribeImageHandler | null", "Custom image description handler"),
      field("image", "HTMLImageElement | null", "Target image element", true),
      field("suggestion", "string", "Latest suggested alt text", true),
      method("suggest", "Generates an alt text suggestion", "Promise<string | null>"),
      method("apply", "Writes the reviewed alt text onto img.alt", "boolean"),
      method("dismiss", "Closes the review panel without modifying img.alt"),
      method("stop", "Cancels image description"),
    ],
    events: [
      { name: "ai-complete", description: "Fired when alt text suggestion is ready", type: { text: "CustomEvent<{ text: string }>" } },
      { name: "ai-alt-applied", description: "Fired after img.alt is written", type: { text: "CustomEvent<{ alt: string; image: HTMLImageElement }>" } },
    ],
    slots: [{ name: "", description: "Slotted <img> element" }],
    cssParts: [part("button", "Suggest button"), part("stop-button", "Stop button"), part("review", "Review group"), part("textarea", "Alt text editor"), part("char-count", "Character counter"), part("apply-button", "Apply button"), part("copy-button", "Copy button"), part("dismiss-button", "Dismiss button"), part("status", "Status text")],
    cssProperties: SHARED_CSS_VARS,
    includeBase: true,
  },
  {
    pkg: "@ai-wc/form-fill",
    module: "packages/ai-form-fill/src/ai-form-fill.ts",
    className: "AiFormFill",
    tagName: "ai-form-fill",
    summary: "Extracts structured form field values from natural language (or images/dictation), renders an editable review table, supports Undo and WebMCP tool registration.",
    attributes: [
      attr("for", "string", "ID of target <form>"),
      attr("target", "string", "CSS selector for target <form>"),
    ],
    members: [
      field("form", "HTMLFormElement | null", "Target form element", true),
      field("value", "string", "Natural-language request text"),
      field("proposedValues", "Record<string, FieldValue>", "Values currently awaiting confirmation", true),
      method("propose", "Extracts structured values for preview", "Promise<Record<string, FieldValue> | null>"),
      method("extractFromImage", "Transcribes an image and proposes form fields", "Promise<Record<string, FieldValue> | null>"),
      method("apply", "Fills checked fields into the target form", "number"),
      method("undo", "Restores pre-fill form values", "boolean"),
      method("discard", "Discards proposed values without touching the form"),
      method("registerWebMcpTool", "Registers form schema via navigator.modelContext when available", "(() => void) | null"),
      method("stop", "Stops proposal generation"),
    ],
    events: [
      { name: "ai-complete", description: "Fired when structured values are extracted", type: { text: "CustomEvent<{ values: Record<string, FieldValue> }>" } },
      { name: "ai-form-filled", description: "Fired after fields are filled", type: { text: "CustomEvent<{ values: Record<string, FieldValue>; form: HTMLFormElement | null }>" } },
      { name: "ai-form-undone", description: "Fired when form fill is undone", type: { text: "CustomEvent<{ form: HTMLFormElement | null }>" } },
    ],
    slots: [
      { name: "label", description: "Custom label for the natural-language request textarea" },
      { name: "", description: "Optional slotted <form>" },
    ],
    cssParts: [part("label", "Textarea label"), part("textarea", "Request textarea"), part("button", "Propose button"), part("dictate-button", "Speech dictation button"), part("image-button", "Image extraction button"), part("stop-button", "Stop button"), part("undo-button", "Undo button"), part("preview", "Preview section"), part("apply-button", "Fill form button"), part("discard-button", "Discard button"), part("status", "Status text")],
    cssProperties: SHARED_CSS_VARS,
    includeBase: true,
  },
  {
    pkg: "@ai-wc/chat",
    module: "packages/ai-chat/src/ai-chat.ts",
    className: "AiChat",
    tagName: "ai-chat",
    summary: "Accessible streaming multi-turn chat component with persistent session reuse, safe DOM Markdown rendering, copy/regenerate controls, starter suggestions, and optional storage persistence.",
    attributes: [
      attr("system", "string", "System prompt"),
      attr("placeholder", "string", "Composer textarea placeholder", '"Ask anything…"'),
      attr("label", "string", "Accessible name for conversation log", '"Conversation"'),
      attr("plain-text", "boolean", "Disable Markdown formatting and render plain text"),
      attr("persist", '"session" | "local"', "Persist conversation in sessionStorage or localStorage"),
      attr("storage-key", "string", "Storage key when persist is enabled"),
    ],
    members: [
      field("messages", "ChatMessage[]", "Copy of conversation history", true),
      method("send", "Sends a user message and streams the reply", "Promise<string | null>"),
      method("regenerate", "Regenerates the latest assistant reply", "Promise<string | null>"),
      method("stop", "Aborts streaming while preserving partial reply"),
      method("clear", "Clears conversation and resets session"),
    ],
    events: [{ name: "ai-complete", description: "Fired after a reply finishes", type: { text: "CustomEvent<{ text: string; messages: ChatMessage[] }>" } }],
    slots: [{ name: "suggestions", description: "Starter prompt buttons" }],
    cssParts: [part("log", "Scrollable message log"), part("suggestions", "Suggestions container"), part("message", "Message bubble"), part("message-user", "User bubble"), part("message-assistant", "Assistant bubble"), part("message-body", "Message body"), part("copy-button", "Per-message copy button"), part("composer", "Composer form"), part("input", "Composer textarea"), part("send-button", "Send button"), part("stop-button", "Stop button"), part("retry-button", "Regenerate button"), part("clear-button", "Clear button"), part("quota", "Token usage indicator"), part("status", "Status text")],
    cssProperties: [...SHARED_CSS_VARS, { name: "--ai-chat-height", description: "Max height of message log", default: "22rem" }],
    includeBase: true,
  },
  {
    pkg: "@ai-wc/translate",
    module: "packages/ai-translate/src/ai-translate.ts",
    className: "AiTranslate",
    tagName: "ai-translate",
    summary: "Translates slotted text or a target element using Chrome's Translator and LanguageDetector APIs or any AIProvider.",
    attributes: [
      attr("for", "string", "Target element ID"),
      attr("target", "string", "Target CSS selector"),
      attr("source-language", "string", "Source BCP-47 language tag (or auto-detected)"),
      attr("target-language", "string", "Target BCP-47 language tag (defaults to navigator.language)"),
      attr("auto", "boolean", "Automatically translate on connect when ready"),
      attr("button-label", "string", "Custom Translate button label", '"Translate"'),
    ],
    members: [
      field("translation", "string", "Most recent translated text", true),
      field("sourceLanguage", "string | undefined", "Resolved source language", true),
      field("targetLanguage", "string", "Resolved target language", true),
      field("sourceText", "string", "Resolved source text", true),
      method("translateText", "Runs translation", "Promise<string | null>"),
      method("stop", "Cancels translation"),
    ],
    events: [{ name: "ai-complete", description: "Fired when translation completes", type: { text: "CustomEvent<{ text: string; sourceLanguage?: string; targetLanguage: string }>" } }],
    slots: [{ name: "", description: "Default text to translate" }],
    cssParts: [part("button", "Translate button"), part("stop-button", "Stop button"), part("toggle-button", "Show/Hide button"), part("copy-button", "Copy button"), part("badge", "Language pair badge"), part("output", "Translation output"), part("status", "Status text")],
    cssProperties: SHARED_CSS_VARS,
    includeBase: true,
  },
  {
    pkg: "@ai-wc/proofread",
    module: "packages/ai-proofread/src/ai-proofread.ts",
    className: "AiProofread",
    tagName: "ai-proofread",
    summary: "Proofreads inputs/textareas with Chrome's Proofreader API or a provider, rendering a word-level diff preview with Apply/Undo.",
    attributes: [
      attr("for", "string", "Target input/textarea ID"),
      attr("target", "string", "Target CSS selector"),
      attr("context", "string", "Additional proofreading context"),
      attr("button-label", "string", "Custom button label", '"Proofread"'),
    ],
    members: [
      field("target", "Element | null", "Resolved target input element", true),
      field("correctedText", "string", "Latest proofread text", true),
      field("corrections", "ProofreadCorrection[]", "Structured correction items", true),
      method("proofread", "Checks target text and opens diff preview", "Promise<ProofreadResult | null>"),
      method("apply", "Writes corrected text to target control", "boolean"),
      method("undo", "Reverts last applied proofread edit", "boolean"),
      method("dismiss", "Dismisses review panel"),
      method("stop", "Cancels proofreading"),
    ],
    events: [
      { name: "ai-complete", description: "Fired when proofreading completes", type: { text: "CustomEvent<ProofreadResult>" } },
      { name: "ai-proofread-applied", description: "Fired when corrections are applied", type: { text: "CustomEvent<{ original: string; corrected: string; target: Element }>" } },
      { name: "ai-proofread-undone", description: "Fired when edits are reverted", type: { text: "CustomEvent<{ target: Element }>" } },
    ],
    slots: [{ name: "", description: "Optional slotted <textarea> or <input>" }],
    cssParts: [part("button", "Proofread button"), part("stop-button", "Stop button"), part("undo-button", "Undo button"), part("review", "Review panel"), part("diff", "Word diff view"), part("explanations", "Corrections list"), part("apply-button", "Apply button"), part("copy-button", "Copy button"), part("dismiss-button", "Dismiss button"), part("status", "Status text")],
    cssProperties: SHARED_CSS_VARS,
    includeBase: true,
  },
  {
    pkg: "@ai-wc/rewrite",
    module: "packages/ai-rewrite/src/ai-rewrite.ts",
    className: "AiRewrite",
    tagName: "ai-rewrite",
    summary: "Rewrites or drafts text with tone and length controls via Chrome's Rewriter/Writer APIs or any AIProvider, with diff preview & Undo.",
    attributes: [
      attr("for", "string", "Target input/textarea ID"),
      attr("target", "string", "Target CSS selector"),
      attr("mode", '"rewrite" | "write"', "Operation mode", '"rewrite"'),
      attr("tone", '"as-is" | "more-formal" | "more-casual"', "Target tone", '"as-is"'),
      attr("length", '"as-is" | "shorter" | "longer"', "Target length", '"as-is"'),
      attr("format", '"plain-text" | "markdown"', "Output format", '"plain-text"'),
      attr("context", "string", "Shared instruction or context"),
      attr("button-label", "string", "Custom button label"),
    ],
    members: [
      field("mode", '"rewrite" | "write"', "Current mode", true),
      field("target", "Element | null", "Resolved target control", true),
      field("result", "string", "Latest drafted/rewritten text", true),
      method("run", "Runs rewrite or write operation", "Promise<string | null>"),
      method("apply", "Writes output into target control", "boolean"),
      method("undo", "Reverts last applied edit", "boolean"),
      method("dismiss", "Closes preview without changing target"),
      method("stop", "Cancels generation"),
    ],
    events: [
      { name: "ai-complete", description: "Fired when output completes", type: { text: "CustomEvent<{ text: string; mode: string }>" } },
      { name: "ai-rewrite-applied", description: "Fired when output is applied to target", type: { text: "CustomEvent<{ text: string; original: string; target: Element }>" } },
      { name: "ai-rewrite-undone", description: "Fired when edit is undone", type: { text: "CustomEvent<{ target: Element }>" } },
    ],
    slots: [{ name: "", description: "Optional slotted <textarea> or <input>" }],
    cssParts: [part("controls", "Tone/length bar"), part("tone-select", "Tone select"), part("length-select", "Length select"), part("instruction", "Optional instruction input"), part("button", "Action button"), part("stop-button", "Stop button"), part("undo-button", "Undo button"), part("review", "Preview panel"), part("output", "Preview diff/markdown output"), part("apply-button", "Apply button"), part("copy-button", "Copy button"), part("dismiss-button", "Dismiss button"), part("status", "Status text")],
    cssProperties: SHARED_CSS_VARS,
    includeBase: true,
  },
  {
    pkg: "@ai-wc/date-input",
    module: "packages/ai-date-input/src/ai-date-input.ts",
    className: "AiDateInput",
    tagName: "ai-date-input",
    summary: "Form-associated native date input with a CSS Anchor-positioned natural-language popover (built-in offline parser + AI fallback).",
    attributes: [
      attr("name", "string", "Form field name"),
      attr("value", "string", "YYYY-MM-DD date value"),
      attr("min", "string", "Minimum selectable YYYY-MM-DD date"),
      attr("max", "string", "Maximum selectable YYYY-MM-DD date"),
      attr("disabled", "boolean", "Disables the date control"),
      attr("readonly", "boolean", "Prevents edits"),
      attr("placeholder", "string", "Natural-language input placeholder"),
    ],
    members: [
      field("value", "string", "Selected YYYY-MM-DD value"),
      field("name", "string", "Form control name", true),
      field("disabled", "boolean", "Whether control is disabled"),
      method("parseDate", "Parses a natural-language phrase and sets the date", "Promise<string | null>"),
    ],
    events: [{ name: "ai-complete", description: "Fired after resolving a natural-language date", type: { text: "CustomEvent<{ date: string; source: 'offline' | 'ai' }>" } }],
    slots: [],
    cssParts: [part("input", "Native <input type=date>"), part("nlp-button", "Popover trigger button"), part("popover", "Anchored natural-language popover"), part("nlp-input", "Natural-language text input"), part("apply-button", "Set date button"), part("stop-button", "Stop button"), part("dismiss-button", "Cancel button"), part("status", "Status text")],
    cssProperties: SHARED_CSS_VARS,
    includeBase: true,
  },
  {
    pkg: "@ai-wc/image-input",
    module: "packages/ai-image-input/src/ai-image-input.ts",
    className: "AiImageInput",
    tagName: "ai-image-input",
    summary: "Form-associated image file input with optional pluggable AI image generation dialog and preview.",
    attributes: [
      attr("name", "string", "Form field name"),
      attr("accept", "string", "Accepted MIME types", '"image/*"'),
      attr("disabled", "boolean", "Disables the input"),
    ],
    members: [
      field("generateImage", "GenerateImageHandler | null", "Custom image generator handler"),
      field("value", "File | null", "Selected or generated File", true),
      field("name", "string", "Form control name", true),
      method("generate", "Generates an image from a prompt and updates form value", "Promise<File | null>"),
    ],
    events: [{ name: "ai-complete", description: "Fired when an AI image is generated", type: { text: "CustomEvent<{ file: File; blob: Blob }>" } }],
    slots: [],
    cssParts: [part("file-input", "Native file input"), part("generate-button", "Open AI generation dialog"), part("preview", "Image preview container"), part("clear-button", "Clear selected image button"), part("dialog", "Prompt modal dialog"), part("textarea", "Image prompt textarea"), part("button", "Generate button"), part("stop-button", "Stop button"), part("dismiss-button", "Cancel button"), part("status", "Status text")],
    cssProperties: SHARED_CSS_VARS,
    includeBase: true,
  },
];

const rootPkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8"));

const manifest = {
  schemaVersion: "2.1.0",
  readme: "README.md",
  package: {
    name: "ai-wc",
    version: rootPkg.version,
  },
  modules: ELEMENTS.map((el) => ({
    kind: "javascript-module",
    path: el.module,
    exports: [
      {
        kind: "js",
        name: el.className,
        declaration: { name: el.className, module: el.module },
      },
      {
        kind: "custom-element-definition",
        name: el.tagName,
        declaration: { name: el.className, module: el.module },
      },
    ],
    declarations: [
      {
        kind: "class",
        name: el.className,
        tagName: el.tagName,
        customElement: true,
        summary: el.summary,
        superclass: el.includeBase
          ? { name: "AIElement", package: "@ai-wc/core" }
          : { name: "HTMLElement" },
        attributes: el.includeBase ? [...el.attributes, ...SHARED_ATTRS] : el.attributes,
        members: el.includeBase ? [...el.members, ...SHARED_MEMBERS] : el.members,
        events: el.includeBase ? [...el.events, ...SHARED_EVENTS] : el.events,
        slots: el.slots,
        cssParts: el.cssParts,
        cssProperties: el.cssProperties,
      },
    ],
  })),
};

const cemJson = `${JSON.stringify(manifest, null, 2)}\n`;
writeFileSync(resolve(ROOT, "custom-elements.json"), cemJson);
mkdirSync(resolve(ROOT, "examples/public"), { recursive: true });
writeFileSync(resolve(ROOT, "examples/public/custom-elements.json"), cemJson);

const llmsLines = [
  "# AI Web Components (ai-wc)",
  "",
  "Drop-in, accessible, zero-key Web Components for Chrome Built-in AI and pluggable providers.",
  "",
  "## Packages & Custom Elements",
  "",
  "- `ai-wc` / `ai-wc/bundle`: umbrella package + single-file CDN bundle registering all 10 elements",
  "- `@ai-wc/core`: `AIProvider`, `chromeBuiltInProvider`, `createFallbackProvider`, `createHttpProvider`, `createOpenAIProvider`, `setDefaultProvider`, `AIElement`, `renderSafeMarkdown`, `renderWordDiff`",
  ...ELEMENTS.map((el) => `- \`<${el.tagName}>\` (\`${el.pkg}\`): ${el.summary}`),
  "",
  "## Hybrid Fallback Example",
  "",
  "```html",
  `<ai-provider mode="hybrid" url="/api/ai">`,
  `  <ai-summarize type="key-points">Article text…</ai-summarize>`,
  `  <ai-translate target-language="es">Hello world</ai-translate>`,
  `  <ai-chat></ai-chat>`,
  `</ai-provider>`,
  "```",
  "",
  "## Machine-Readable Endpoints",
  "",
  "- Custom Elements Manifest: `/custom-elements.json`",
  "- LLM summary: `/llms.txt`",
  "",
];

writeFileSync(resolve(ROOT, "examples/public/llms.txt"), llmsLines.join("\n"));
console.log(
  `Generated custom-elements.json (${ELEMENTS.length} elements) and examples/public/llms.txt`
);
