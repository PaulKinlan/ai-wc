import {
  AIElement,
  collectText,
  define,
  isAbortError,
  type JSONSchema,
} from "@ai-wc/core";

export * from "@ai-wc/core";

type FieldElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
export type FieldValue = string | number | boolean;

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
    )
      continue;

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

function displayValue(field: FormField, value: FieldValue): string {
  if (field.kind === "boolean") return value ? "Yes" : "No";
  if (field.kind === "enum") {
    const opt = field.options!.find((o) => o.value === value);
    return opt ? opt.label : String(value);
  }
  return String(value);
}

const css = /* css */ `
#preview[hidden], #stop[hidden] { display: none; }
#preview { margin-block-start: 0.75rem; }
h3 { font-size: 1em; margin: 0 0 0.5rem; }
.table-wrap { overflow-x: auto; }
table { border-collapse: collapse; inline-size: 100%; font-size: 0.95em; }
th, td { text-align: start; padding: 0.4rem 0.5rem; border-block-end: 1px solid var(--ai-border, var(--_border)); vertical-align: top; }
td.value { white-space: pre-wrap; overflow-wrap: anywhere; }
td.current { color: var(--ai-muted, var(--_muted)); }
input[type="checkbox"] { inline-size: auto; accent-color: var(--ai-accent, var(--_accent)); }
`;

const html = /* html */ `
<label for="request" part="label"><slot name="label">Describe what to fill in</slot></label>
<textarea id="request" rows="3" part="textarea" aria-describedby="request-hint"></textarea>
<p class="status" id="request-hint" style="margin:0">Values are previewed first — nothing is filled until you confirm. Ctrl+Enter proposes.</p>
<div class="actions">
  <button type="button" class="primary" id="propose" part="button">Propose values</button>
  <button type="button" id="stop" part="stop-button" hidden>Stop</button>
</div>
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

/**
 * `<ai-form-fill>` turns natural-language text into structured values for
 * the fields of a form, previews them and fills the form only after the user
 * confirms.
 *
 * Form: a slotted `<form>`, or `for="form-id"` / `target="css selector"`.
 * Add `data-ai-fill="off"` to a field to exclude it.
 * Events: `ai-complete` ({ values }), `ai-form-filled` ({ values, form }),
 * `ai-error` ({ error }).
 */
export class AiFormFill extends AIElement {
  static observedAttributes = ["for", "target"];
  protected readonly capability = "structured" as const;

  #request: HTMLTextAreaElement;
  #propose: HTMLButtonElement;
  #stop: HTMLButtonElement;
  #preview: HTMLElement;
  #rows: HTMLTableSectionElement;
  #heading: HTMLElement;
  #proposal: { fields: FormField[]; values: Map<string, FieldValue> } | null =
    null;

  constructor() {
    super(css, html);
    const root = this.shadowRoot!;
    this.#request = root.querySelector("#request")!;
    this.#propose = root.querySelector("#propose")!;
    this.#stop = root.querySelector("#stop")!;
    this.#preview = root.querySelector("#preview")!;
    this.#rows = root.querySelector("#rows")!;
    this.#heading = root.querySelector("#preview-heading")!;
    this.#propose.addEventListener("click", () => void this.propose());
    this.#stop.addEventListener("click", () => this.stop());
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

  attributeChangedCallback(): void {
    this.#clearProposal();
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
    this.abort();
    this.setState("idle", "Stopped.");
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
    const signal = this.beginRun();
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
        `${values.size} value${values.size === 1 ? "" : "s"} proposed. Review, then choose Fill form.`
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
      proposed.textContent = displayValue(field, value);
      tr.append(use, name, current, proposed);
      this.#rows.append(tr);
    }
    this.#preview.hidden = false;
  }

  /** Fills the form with the confirmed values. Returns the number filled. */
  apply(): number {
    const proposal = this.#proposal;
    if (!proposal) return 0;
    const selected = new Set(
      Array.from(
        this.#rows.querySelectorAll<HTMLInputElement>("input[type=checkbox]")
      )
        .filter((b) => b.checked)
        .map((b) => b.dataset.name!)
    );
    const filled: Record<string, FieldValue> = {};
    let firstEl: FieldElement | null = null;
    for (const field of proposal.fields) {
      if (!proposal.values.has(field.name) || !selected.has(field.name))
        continue;
      const value = proposal.values.get(field.name)!;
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
    this.#clearProposal();
    this.setState("done", `Filled ${count} field${count === 1 ? "" : "s"}.`);
    this.emit("ai-form-filled", { values: filled, form });
    firstEl?.focus();
    return count;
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
    const stopHadFocus = this.shadowRoot?.activeElement === this.#stop;
    this.#propose.disabled = this.availability === "unavailable";
    this.#stop.hidden = !busy;
    if (stopHadFocus && !busy) this.#propose.focus();
  }
}

define("ai-form-fill", AiFormFill);

declare global {
  interface HTMLElementTagNameMap {
    "ai-form-fill": AiFormFill;
  }
}
