import {
  AIElement,
  collectText,
  define,
  isAbortError,
  type ImageSource,
  type JSONSchema,
} from "@ai-wc/core";

export * from "@ai-wc/core";

type FieldElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
export type FieldValue = string | number | boolean;

interface UndoEntry {
  field: FormField;
  states: { el: FieldElement; value: string; checked: boolean }[];
}

export interface FormField {
  name: string;
  label: string;
  kind: "string" | "number" | "boolean" | "enum";
  /** For enums: allowed values and their visible labels. */
  options?: { value: string; label: string }[];
  /** Hint such as "YYYY-MM-DD" for date inputs. */
  format?: string;
  elements: FieldElement[];
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

interface ModelContextLike {
  registerTool?: (tool: {
    name: string;
    description: string;
    inputSchema: JSONSchema;
    execute: (args: Record<string, unknown>) => Promise<unknown>;
  }) => { unregister?: () => void } | (() => void) | void;
}

const SKIPPED_TYPES = new Set([
  "hidden",
  "submit",
  "button",
  "reset",
  "image",
  "file",
  "password",
]);

const FORMAT_HINTS: Record<string, string> = {
  date: "YYYY-MM-DD",
  "datetime-local": "YYYY-MM-DDTHH:MM",
  time: "HH:MM (24h)",
  month: "YYYY-MM",
  week: "YYYY-Www",
  email: "email address",
  tel: "phone number",
  url: "absolute URL",
  color: "#rrggbb",
};

const MAX_LENGTH = 2000;

const text = (node: Element | null | undefined) =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();

function labelFor(el: FieldElement, form: HTMLFormElement): string {
  const fromLabels = el.labels && el.labels.length ? text(el.labels[0]) : "";
  if (fromLabels) return fromLabels;
  if (el.id) {
    const byFor = text(
      form.querySelector(`label[for="${el.id.replace(/"/g, '\\"')}"]`)
    );
    if (byFor) return byFor;
  }
  return (
    text(el.closest("label")) ||
    el.getAttribute("aria-label") ||
    el.getAttribute("placeholder") ||
    el.name
  );
}

/** Discovers fillable fields in a form (passwords/files/hidden are skipped). */
export function describeForm(form: HTMLFormElement): FormField[] {
  const fields = new Map<string, FormField>();
  for (const control of Array.from(form.elements)) {
    if (
      !(
        control instanceof HTMLInputElement ||
        control instanceof HTMLSelectElement ||
        control instanceof HTMLTextAreaElement
      )
    ) {
      continue;
    }
    const el = control as FieldElement;
    const type = (el.getAttribute("type") ?? el.type ?? "").toLowerCase();
    if (!el.name || el.disabled || SKIPPED_TYPES.has(type)) continue;
    if (el.getAttribute("data-ai-fill") === "off") continue;
    if (
      /cc-|one-time-code|current-password|new-password/.test(
        el.getAttribute("autocomplete") ?? ""
      )
    ) {
      continue;
    }

    if (el instanceof HTMLInputElement && type === "radio") {
      const legend = text(el.closest("fieldset")?.querySelector("legend"));
      const field = fields.get(el.name) ?? {
        name: el.name,
        label: legend || el.name,
        kind: "enum" as const,
        options: [],
        elements: [],
      };
      field.options!.push({ value: el.value, label: labelFor(el, form) });
      field.elements.push(el);
      fields.set(el.name, field);
      continue;
    }
    if (fields.has(el.name)) continue;
    const label = labelFor(el, form);
    if (el instanceof HTMLSelectElement) {
      const options = Array.from(el.options)
        .filter((o) => o.value !== "" && !o.disabled)
        .map((o) => ({ value: o.value, label: text(o) || o.value }));
      fields.set(el.name, {
        name: el.name,
        label,
        kind: "enum",
        options,
        elements: [el],
      });
    } else if (el instanceof HTMLInputElement && type === "checkbox") {
      fields.set(el.name, {
        name: el.name,
        label,
        kind: "boolean",
        elements: [el],
      });
    } else if (type === "number" || type === "range") {
      fields.set(el.name, {
        name: el.name,
        label,
        kind: "number",
        elements: [el],
      });
    } else {
      fields.set(el.name, {
        name: el.name,
        label,
        kind: "string",
        format: FORMAT_HINTS[type],
        elements: [el],
      });
    }
  }
  return [...fields.values()];
}

/** JSON schema used as the `responseConstraint` for the model. */
export function schemaForFields(fields: FormField[]): JSONSchema {
  const properties: Record<string, JSONSchema> = {};
  for (const f of fields) {
    const description = f.format ? `${f.label} (${f.format})` : f.label;
    if (f.kind === "enum") {
      properties[f.name] = {
        type: "string",
        enum: f.options!.map((o) => o.value),
        description,
      };
    } else {
      properties[f.name] = { type: f.kind, description };
    }
  }
  return { type: "object", properties, additionalProperties: false };
}

function buildPrompt(request: string, fields: FormField[]): string {
  const list = fields
    .map((f) => {
      const opts = f.options?.length
        ? ` one of: ${f.options.map((o) => `${o.value} (${o.label})`).join(", ")}`
        : "";
      const fmt = f.format ? ` format ${f.format}` : "";
      return `- "${f.name}": ${f.label} [${f.kind}${fmt}${opts}]`;
    })
    .join("\n");
  return `Extract values for these form fields from the user's text. Only include fields that the text states or clearly implies; omit everything else. Respond with a single JSON object.\n\nFields:\n${list}\n\nUser text:\n"""${request}"""`;
}

function parseJSON(raw: string): Record<string, unknown> {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end < start)
    throw new Error("The model did not return JSON.");
  const value = JSON.parse(raw.slice(start, end + 1));
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The model did not return a JSON object.");
  }
  return value as Record<string, unknown>;
}

/** Validates model output against the discovered fields; drops anything else. */
export function sanitizeValues(
  raw: Record<string, unknown>,
  fields: FormField[]
): Map<string, FieldValue> {
  const out = new Map<string, FieldValue>();
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(raw, field.name)) continue;
    const value = raw[field.name];
    if (value === null || value === undefined || value === "") continue;
    switch (field.kind) {
      case "number": {
        const n = typeof value === "number" ? value : Number(String(value));
        if (Number.isFinite(n)) out.set(field.name, n);
        break;
      }
      case "boolean": {
        if (typeof value === "boolean") out.set(field.name, value);
        else if (/^(true|yes|on|1)$/i.test(String(value)))
          out.set(field.name, true);
        else if (/^(false|no|off|0)$/i.test(String(value)))
          out.set(field.name, false);
        break;
      }
      case "enum": {
        const s = String(value).trim().toLowerCase();
        const match = field.options!.find(
          (o) => o.value.toLowerCase() === s || o.label.toLowerCase() === s
        );
        if (match) out.set(field.name, match.value);
        break;
      }
      default: {
        if (typeof value === "object") break;
        const s = String(value).trim().slice(0, MAX_LENGTH);
        if (s) out.set(field.name, s);
      }
    }
  }
  return out;
}

function currentValue(field: FormField): string {
  const [first] = field.elements;
  if (field.kind === "boolean")
    return (first as HTMLInputElement).checked ? "Yes" : "No";
  if (field.elements.length > 1) {
    const checked = field.elements.find((e) => (e as HTMLInputElement).checked);
    return checked ? checked.value : "";
  }
  return first.value;
}

function createEditor(
  field: FormField,
  value: FieldValue
): HTMLInputElement | HTMLSelectElement {
  if (field.kind === "boolean") {
    const select = document.createElement("select");
    select.dataset.edit = field.name;
    select.setAttribute("aria-label", `Edit ${field.label}`);
    for (const [val, label] of [
      ["true", "Yes"],
      ["false", "No"],
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      select.append(opt);
    }
    select.value = value ? "true" : "false";
    return select;
  }
  if (field.kind === "enum") {
    const select = document.createElement("select");
    select.dataset.edit = field.name;
    select.setAttribute("aria-label", `Edit ${field.label}`);
    for (const o of field.options ?? []) {
      const opt = document.createElement("option");
      opt.value = o.value;
      opt.textContent = o.label;
      select.append(opt);
    }
    select.value = String(value);
    return select;
  }
  const input = document.createElement("input");
  input.type = field.kind === "number" ? "number" : "text";
  if (field.kind === "number") input.step = "any";
  input.dataset.edit = field.name;
  input.setAttribute("aria-label", `Edit ${field.label}`);
  input.value = String(value);
  return input;
}

function readEditorValue(
  editor: HTMLInputElement | HTMLSelectElement,
  field: FormField,
  fallback: FieldValue
): FieldValue {
  if (field.kind === "boolean") return editor.value === "true";
  if (field.kind === "number") {
    const n = Number(editor.value);
    return Number.isFinite(n) ? n : fallback;
  }
  return editor.value.slice(0, MAX_LENGTH);
}

const css = /* css */ `
#preview { margin-block-start: 0.75rem; }
h3 { font-size: 1em; margin: 0 0 0.5rem; }
.table-wrap { overflow-x: auto; }
table { border-collapse: collapse; inline-size: 100%; font-size: 0.95em; }
th, td { text-align: start; padding: 0.4rem 0.5rem; border-block-end: 1px solid var(--ai-border, var(--_border)); vertical-align: middle; }
td.current { color: var(--ai-muted, var(--_muted)); }
td.value input, td.value select { padding: 0.3rem 0.45rem; font-size: 0.95em; }
input[type="checkbox"] { inline-size: auto; accent-color: var(--ai-accent, var(--_accent)); }
.file-btn {
  display: inline-flex;
  align-items: center;
  font: inherit;
  font-weight: 400;
  min-block-size: 2.25rem;
  padding: 0.4rem 0.95rem;
  border-radius: 999px;
  border: 1px solid var(--ai-border, var(--_border));
  background: var(--ai-surface-2, var(--_surface2));
  color: var(--ai-text, var(--_text));
  cursor: pointer;
  margin-block-end: 0;
}
`;

const html = /* html */ `
<label for="request" part="label"><slot name="label">Describe what to fill in</slot></label>
<textarea id="request" rows="3" part="textarea" aria-describedby="request-hint"></textarea>
<p class="status" id="request-hint" style="margin:0">Values are previewed &amp; editable — nothing is filled until you confirm. Ctrl+Enter proposes.</p>
<div class="actions">
  <button type="button" class="primary" id="propose" part="button">Propose values</button>
  <button type="button" id="dictate" part="dictate-button" hidden>Dictate</button>
  <label id="image-label" class="file-btn" part="image-button" hidden>From image<input id="image-input" type="file" accept="image/*" class="visually-hidden"></label>
  <button type="button" id="stop" part="stop-button" hidden>Stop</button>
  <button type="button" id="undo" part="undo-button" hidden>Undo fill</button>
</div>
<progress class="download-progress" data-download-progress max="1" value="0" hidden></progress>
<section id="preview" part="preview" aria-labelledby="preview-heading" hidden>
  <h3 id="preview-heading" tabindex="-1">Review proposed values</h3>
  <div class="table-wrap">
    <table>
      <thead><tr><th scope="col">Use</th><th scope="col">Field</th><th scope="col">Current</th><th scope="col">Proposed</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
  </div>
  <div class="actions">
    <button type="button" class="primary" id="apply" part="apply-button">Fill form</button>
    <button type="button" id="discard" part="discard-button">Discard</button>
  </div>
</section>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
<slot></slot>
`;

function speechCtor(): SpeechRecognitionCtor | null {
  const g = globalThis as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null;
}

/**
 * `<ai-form-fill>` turns natural-language text (or an image/dictation) into
 * structured values for a form, renders an editable preview table, fills on
 * confirm with Undo, and can expose the form schema as a WebMCP tool.
 *
 * Form: a slotted `<form>`, or `for="form-id"` / `target="css selector"`.
 * Add `data-ai-fill="off"` to a field to exclude it.
 * Events: `ai-start`, `ai-abort`, `ai-complete` ({ values }),
 * `ai-form-filled` ({ values, form }), `ai-form-undone` ({ form }),
 * `ai-error` ({ error }).
 */
export class AiFormFill extends AIElement {
  static observedAttributes = ["for", "target"];
  protected readonly capability = "structured" as const;

  #request: HTMLTextAreaElement;
  #propose: HTMLButtonElement;
  #dictate: HTMLButtonElement;
  #imageLabel: HTMLLabelElement;
  #imageInput: HTMLInputElement;
  #stop: HTMLButtonElement;
  #undoBtn: HTMLButtonElement;
  #preview: HTMLElement;
  #rows: HTMLTableSectionElement;
  #heading: HTMLElement;
  #proposal: { fields: FormField[]; values: Map<string, FieldValue> } | null =
    null;
  #undoSnapshot: UndoEntry[] | null = null;
  #recognition: SpeechRecognitionLike | null = null;

  constructor() {
    super(css, html);
    const root = this.shadowRoot!;
    this.#request = root.querySelector("#request")!;
    this.#propose = root.querySelector("#propose")!;
    this.#dictate = root.querySelector("#dictate")!;
    this.#imageLabel = root.querySelector("#image-label")!;
    this.#imageInput = root.querySelector("#image-input")!;
    this.#stop = root.querySelector("#stop")!;
    this.#undoBtn = root.querySelector("#undo")!;
    this.#preview = root.querySelector("#preview")!;
    this.#rows = root.querySelector("#rows")!;
    this.#heading = root.querySelector("#preview-heading")!;

    this.#propose.addEventListener("click", () => void this.propose());
    this.#dictate.addEventListener("click", () => this.#toggleDictate());
    this.#imageInput.addEventListener("change", () => {
      const file = this.#imageInput.files?.[0];
      this.#imageInput.value = "";
      if (file) void this.extractFromImage(file);
    });
    this.#stop.addEventListener("click", () => this.stop());
    this.#undoBtn.addEventListener("click", () => this.undo());
    root.querySelector("#apply")!.addEventListener("click", () => this.apply());
    root
      .querySelector("#discard")!
      .addEventListener("click", () => this.discard());
    this.#request.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void this.propose();
      }
    });
    this.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if (this.busy) {
        event.preventDefault();
        this.stop();
      } else if (this.#proposal) {
        event.preventDefault();
        this.discard();
      }
    });
  }

  disconnectedCallback(): void {
    this.#stopDictate();
    super.disconnectedCallback();
  }

  attributeChangedCallback(): void {
    this.#clearProposal();
    this.#undoSnapshot = null;
    this.updateControls();
  }

  get form(): HTMLFormElement | null {
    const el =
      this.resolveTarget<Element>("target", () => null) ??
      this.resolveTarget<Element>("for", () => this.querySelector("form"));
    return el instanceof HTMLFormElement ? el : null;
  }

  /** The natural-language request text. */
  get value(): string {
    return this.#request.value;
  }
  set value(v: string) {
    this.#request.value = v;
  }

  /** Values awaiting confirmation (empty when nothing is pending). */
  get proposedValues(): Record<string, FieldValue> {
    return Object.fromEntries(this.#proposal?.values ?? []);
  }

  stop(): void {
    if (!this.busy) return;
    this.#stopDictate();
    this.abort();
    this.setState("idle", "Stopped.");
  }

  #toggleDictate(): void {
    if (this.#recognition) {
      this.#stopDictate();
      return;
    }
    const Ctor = speechCtor();
    if (!Ctor) return;
    const rec = new Ctor();
    rec.continuous = false;
    rec.interimResults = false;
    this.#recognition = rec;
    this.#dictate.textContent = "Listening…";
    rec.onresult = (ev) => {
      const transcript = ev.results[0]?.[0]?.transcript?.trim();
      if (transcript) {
        this.#request.value = this.#request.value.trim()
          ? `${this.#request.value.trim()} ${transcript}`
          : transcript;
        void this.propose();
      }
    };
    rec.onerror = () => this.#stopDictate();
    rec.onend = () => this.#stopDictate();
    rec.start();
  }

  #stopDictate(): void {
    if (!this.#recognition) return;
    try {
      this.#recognition.stop();
    } catch {
      /* ignore */
    }
    this.#recognition = null;
    this.#dictate.textContent = "Dictate";
  }

  /** Uses the provider's vision handler to transcribe an image and propose fields. */
  async extractFromImage(
    image: ImageSource
  ): Promise<Record<string, FieldValue> | null> {
    if (!this.activeProvider.describeImage) {
      this.setState(
        "error",
        "The active provider does not support image input."
      );
      return null;
    }
    const signal = this.beginRun("form-fill");
    this.setState("loading", "Reading text from image…");
    try {
      const transcribed = await this.activeProvider.describeImage(image, {
        signal,
        prompt:
          "Extract all text, names, emails, dates, numbers, and details from this image as plain text for filling a form.",
        onDownloadProgress: this.onDownloadProgress,
      });
      this.endRun(signal);
      if (!transcribed.trim()) {
        this.setState("idle", "No readable text found in image.");
        return null;
      }
      this.#request.value = transcribed.trim();
      return this.propose(this.#request.value);
    } catch (error) {
      this.endRun(signal);
      if (isAbortError(error, signal)) return null;
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    }
  }

  /** Asks the model for values and shows them for review (does not fill). */
  async propose(
    request = this.#request.value
  ): Promise<Record<string, FieldValue> | null> {
    if (this.availability === "unavailable") return null;
    const form = this.form;
    if (!form) {
      this.setState("error", "No form found to fill.");
      return null;
    }
    if (!request.trim()) {
      this.setState("idle", "Describe what to fill in first.");
      this.#request.focus();
      return null;
    }
    const fields = describeForm(form);
    if (!fields.length) {
      this.setState("error", "The form has no fillable fields.");
      return null;
    }
    const signal = this.beginRun("form-fill");
    this.#clearProposal();
    this.setState("loading", "Working out field values…");
    try {
      const schema = schemaForFields(fields);
      const raw = await collectText(
        this.activeProvider.generate(buildPrompt(request, fields), {
          signal,
          task: "form-fill",
          system:
            "You extract structured form data from text. Never invent values that are not supported by the text.",
          responseSchema: schema,
          onDownloadProgress: this.onDownloadProgress,
        }),
        undefined,
        signal
      );
      const values = sanitizeValues(parseJSON(raw), fields);
      if (!values.size) {
        this.setState("done", "No matching values were found in that text.");
        return {};
      }
      this.#proposal = { fields, values };
      this.#renderPreview(fields, values);
      this.setState(
        "done",
        `${values.size} value${values.size === 1 ? "" : "s"} proposed. Edit or confirm with Fill form.`
      );
      this.#heading.focus();
      const result = Object.fromEntries(values);
      this.emit("ai-complete", { values: result });
      return result;
    } catch (error) {
      if (isAbortError(error, signal)) return null;
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    } finally {
      this.endRun(signal);
    }
  }

  /** Registers this form's schema with `navigator.modelContext` (WebMCP) when available. */
  registerWebMcpTool(
    name?: string,
    description?: string
  ): (() => void) | null {
    const mc = (navigator as unknown as { modelContext?: ModelContextLike })
      .modelContext;
    const form = this.form;
    if (!mc?.registerTool || !form) return null;
    const fields = describeForm(form);
    if (!fields.length) return null;
    const toolName =
      name || `fill_${(form.id || form.getAttribute("name") || "form").replace(/\W+/g, "_")}`;
    const reg = mc.registerTool({
      name: toolName,
      description:
        description ||
        `Propose values for the ${form.id || "page"} form (${fields.map((f) => f.label).join(", ")}). User confirms before filling.`,
      inputSchema: schemaForFields(fields),
      execute: async (args) => {
        const latestFields = describeForm(form);
        const values = sanitizeValues(args, latestFields);
        if (!values.size) return { proposed: 0 };
        this.#proposal = { fields: latestFields, values };
        this.#renderPreview(latestFields, values);
        this.setState(
          "done",
          `${values.size} value${values.size === 1 ? "" : "s"} proposed via WebMCP. Confirm with Fill form.`
        );
        return { proposed: Object.fromEntries(values) };
      },
    });
    return () => {
      if (typeof reg === "function") reg();
      else reg?.unregister?.();
    };
  }

  #renderPreview(fields: FormField[], values: Map<string, FieldValue>): void {
    this.#rows.replaceChildren();
    for (const field of fields) {
      if (!values.has(field.name)) continue;
      const value = values.get(field.name)!;
      const tr = document.createElement("tr");
      const use = document.createElement("td");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = true;
      box.dataset.name = field.name;
      box.setAttribute("aria-label", `Fill ${field.label}`);
      use.append(box);
      const name = document.createElement("th");
      name.scope = "row";
      name.textContent = field.label;
      const current = document.createElement("td");
      current.className = "current";
      current.textContent = currentValue(field) || "—";
      const proposed = document.createElement("td");
      proposed.className = "value";
      proposed.append(createEditor(field, value));
      tr.append(use, name, current, proposed);
      this.#rows.append(tr);
    }
    this.#preview.hidden = false;
  }

  /** Fills the form with the confirmed (possibly edited) values. */
  apply(): number {
    const proposal = this.#proposal;
    if (!proposal) return 0;
    const rows = Array.from(this.#rows.querySelectorAll("tr"));
    const selected = new Set<string>();
    const edited = new Map<string, FieldValue>();
    for (const tr of rows) {
      const box = tr.querySelector<HTMLInputElement>("input[type=checkbox]");
      const fieldName = box?.dataset.name;
      if (!box || !fieldName || !box.checked) continue;
      selected.add(fieldName);
      const field = proposal.fields.find((f) => f.name === fieldName);
      const editor = tr.querySelector<HTMLInputElement | HTMLSelectElement>(
        "[data-edit]"
      );
      if (field && editor && proposal.values.has(fieldName)) {
        edited.set(
          fieldName,
          readEditorValue(editor, field, proposal.values.get(fieldName)!)
        );
      }
    }

    const filled: Record<string, FieldValue> = {};
    const snapshot: UndoEntry[] = [];
    let firstEl: FieldElement | null = null;

    for (const field of proposal.fields) {
      if (!selected.has(field.name)) continue;
      const value = edited.get(field.name) ?? proposal.values.get(field.name);
      if (value === undefined) continue;

      snapshot.push({
        field,
        states: field.elements.map((el) => ({
          el,
          value: el.value,
          checked: (el as HTMLInputElement).checked ?? false,
        })),
      });

      for (const el of field.elements) {
        if (field.kind === "boolean") {
          (el as HTMLInputElement).checked = Boolean(value);
        } else if (field.elements.length > 1) {
          (el as HTMLInputElement).checked = el.value === value;
        } else {
          el.value = String(value);
        }
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
      firstEl ??= field.elements[0];
      filled[field.name] = value;
    }

    const count = Object.keys(filled).length;
    const form = this.form;
    if (count > 0) this.#undoSnapshot = snapshot;
    this.#clearProposal();
    this.setState("done", `Filled ${count} field${count === 1 ? "" : "s"}.`);
    this.emit("ai-form-filled", { values: filled, form });
    firstEl?.focus();
    return count;
  }

  /** Restores the form fields to their state before the last `apply()`. */
  undo(): boolean {
    if (!this.#undoSnapshot) return false;
    const snapshot = this.#undoSnapshot;
    for (const entry of snapshot) {
      for (const { el, value, checked } of entry.states) {
        if (entry.field.kind === "boolean" || entry.field.elements.length > 1) {
          (el as HTMLInputElement).checked = checked;
        } else {
          el.value = value;
        }
        el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    this.#undoSnapshot = null;
    this.setState("idle", "Undid last form fill.");
    this.emit("ai-form-undone", { form: this.form });
    return true;
  }

  /** Throws away the proposal without touching the form. */
  discard(): void {
    if (!this.#proposal) return;
    this.#clearProposal();
    this.setState(
      "idle",
      "Proposed values discarded. The form was not changed."
    );
    this.#request.focus();
  }

  #clearProposal(): void {
    this.#proposal = null;
    this.#rows.replaceChildren();
    this.#preview.hidden = true;
  }

  protected updateControls(): void {
    const busy = this.busy;
    const unavailable = this.availability === "unavailable";
    const stopHadFocus = this.shadowRoot?.activeElement === this.#stop;
    this.#propose.disabled = unavailable;
    this.#dictate.hidden = unavailable || !speechCtor();
    this.#imageLabel.hidden =
      unavailable || !this.activeProvider.describeImage;
    this.#stop.hidden = !busy;
    this.#undoBtn.hidden = busy || !this.#undoSnapshot;
    if (stopHadFocus && !busy) this.#propose.focus();
  }
}

define("ai-form-fill", AiFormFill);

declare global {
  interface HTMLElementTagNameMap {
    "ai-form-fill": AiFormFill;
  }
}
