import {
  AIElement,
  collectText,
  define,
  isAbortError,
  type Availability,
} from "@ai-wc/core";

export * from "@ai-wc/core";

const MONTHS: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6,
};

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

/**
 * Lightweight deterministic natural-language date parser covering relative
 * keywords, offsets, weekdays, ISO dates, and month-day formats. Returns
 * `YYYY-MM-DD` or `null` so complex expressions can delegate to `activeProvider`.
 */
export function parseNaturalDateOffline(
  input: string,
  now = new Date()
): string | null {
  const raw = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (!raw) return null;

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (raw === "today" || raw === "now") return toIsoDate(today);
  if (raw === "tomorrow" || raw === "tmr" || raw === "tmrw") {
    return toIsoDate(addDays(today, 1));
  }
  if (raw === "yesterday") return toIsoDate(addDays(today, -1));

  // YYYY-MM-DD or YYYY/MM/DD
  const iso = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (iso) {
    const [, ys, ms, ds] = iso;
    const d = new Date(Number(ys), Number(ms) - 1, Number(ds));
    if (d.getFullYear() === Number(ys) && d.getMonth() === Number(ms) - 1 && d.getDate() === Number(ds)) {
      return toIsoDate(d);
    }
  }

  // MM/DD/YYYY or MM-DD-YYYY
  const mdy = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (mdy) {
    const [, ms, ds, ys] = mdy;
    const d = new Date(Number(ys), Number(ms) - 1, Number(ds));
    if (d.getFullYear() === Number(ys) && d.getMonth() === Number(ms) - 1 && d.getDate() === Number(ds)) {
      return toIsoDate(d);
    }
  }

  // Relative offsets: "in 3 days", "2 weeks ago", "in 1 month"
  const rel = raw.match(
    /^(?:in\s+)?(\d+)\s+(day|days|week|weeks|month|months|year|years)(?:\s+(from now|ago))?$/
  );
  if (rel && (raw.startsWith("in ") || rel[3])) {
    const sign = rel[3] === "ago" ? -1 : 1;
    const n = Number(rel[1]) * sign;
    const unit = rel[2];
    if (unit.startsWith("day")) return toIsoDate(addDays(today, n));
    if (unit.startsWith("week")) return toIsoDate(addDays(today, n * 7));
    if (unit.startsWith("month")) {
      return toIsoDate(new Date(today.getFullYear(), today.getMonth() + n, today.getDate()));
    }
    return toIsoDate(new Date(today.getFullYear() + n, today.getMonth(), today.getDate()));
  }

  // Weekdays: "next friday", "last monday", "this wednesday", "friday"
  const wd = raw.match(/^(?:(next|last|this)\s+)?([a-z]+)$/);
  if (wd && wd[2] in WEEKDAYS) {
    const targetDay = WEEKDAYS[wd[2]];
    const currentDay = today.getDay();
    if (wd[1] === "last") {
      const diff = ((currentDay - targetDay + 7) % 7) || 7;
      return toIsoDate(addDays(today, -diff));
    }
    const forward = ((targetDay - currentDay + 7) % 7) || 7;
    if (wd[1] === "this" && targetDay === currentDay) return toIsoDate(today);
    return toIsoDate(addDays(today, forward));
  }

  // "May 12, 2027" / "May 12" / "12 May 2027"
  const monthFirst = raw.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/);
  if (monthFirst && monthFirst[1] in MONTHS) {
    const m = MONTHS[monthFirst[1]];
    const day = Number(monthFirst[2]);
    let y = monthFirst[3] ? Number(monthFirst[3]) : today.getFullYear();
    let d = new Date(y, m, day);
    if (!monthFirst[3] && d < today) {
      y += 1;
      d = new Date(y, m, day);
    }
    if (d.getMonth() === m && d.getDate() === day) return toIsoDate(d);
  }

  const dayFirst = raw.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:,?\s+(\d{4}))?$/);
  if (dayFirst && dayFirst[2] in MONTHS) {
    const m = MONTHS[dayFirst[2]];
    const day = Number(dayFirst[1]);
    let y = dayFirst[3] ? Number(dayFirst[3]) : today.getFullYear();
    let d = new Date(y, m, day);
    if (!dayFirst[3] && d < today) {
      y += 1;
      d = new Date(y, m, day);
    }
    if (d.getMonth() === m && d.getDate() === day) return toIsoDate(d);
  }

  if (raw === "end of month") {
    return toIsoDate(new Date(today.getFullYear(), today.getMonth() + 1, 0));
  }
  if (raw === "end of year") {
    return toIsoDate(new Date(today.getFullYear(), 11, 31));
  }
  return null;
}

const DATE_SCHEMA = {
  type: "object",
  properties: {
    date: { type: "string", description: "Resolved calendar date in YYYY-MM-DD format" },
  },
  required: ["date"],
  additionalProperties: false,
};

const css = /* css */ `
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  anchor-name: --ai-date-anchor;
}
.row input[type="date"] { flex: 1 1 11rem; inline-size: auto; }
#nlp-popover {
  margin: 0;
  padding: 0.75rem;
  border-radius: 10px;
  border: 1px solid var(--ai-border, var(--_border));
  background: var(--ai-surface, var(--_surface));
  color: var(--ai-text, var(--_text));
  inline-size: min(22rem, calc(100vw - 2rem));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16);
}
@supports (anchor-name: --a) and (position-anchor: --a) {
  #nlp-popover {
    position-anchor: --ai-date-anchor;
    position-area: block-end span-inline-end;
    position-try-fallbacks: flip-block, flip-inline;
    margin-block-start: 0.35rem;
  }
}
`;

const html = /* html */ `
<div class="row">
  <input type="date" id="date" part="input" aria-label="Date">
  <button type="button" id="open-nlp" popovertarget="nlp-popover" part="nlp-button">Natural date</button>
</div>
<div id="nlp-popover" popover="auto" part="popover">
  <label for="nlp">Describe a date</label>
  <input type="text" id="nlp" part="nlp-input" placeholder="e.g. tomorrow, next Friday, May 12 2027">
  <div class="actions">
    <button type="button" class="primary" id="parse" part="apply-button">Set date</button>
    <button type="button" id="stop" part="stop-button" hidden>Stop</button>
    <button type="button" id="cancel" part="dismiss-button">Cancel</button>
  </div>
</div>
<progress class="download-progress" data-download-progress max="1" value="0" hidden></progress>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
`;

/**
 * `<ai-date-input>` is a form-associated `<input type="date">` enhanced with a
 * CSS Anchor-positioned natural-language popover. Handles common phrases
 * offline and delegates complex phrases to `activeProvider` when available.
 *
 * Attributes: `name`, `value`, `min`, `max`, `disabled`, `readonly`, `placeholder`.
 * Events: `ai-start`, `ai-abort`, `ai-complete` ({ date }), `ai-error`, `input`, `change`.
 */
export class AiDateInput extends AIElement {
  static formAssociated = true;
  static observedAttributes = ["disabled", "readonly", "value", "min", "max", "placeholder"];
  protected readonly capability = "structured" as const;

  #internals: ElementInternals;
  #dateInput: HTMLInputElement;
  #openBtn: HTMLButtonElement;
  #popover: HTMLElement;
  #nlpInput: HTMLInputElement;
  #parseBtn: HTMLButtonElement;
  #stopBtn: HTMLButtonElement;

  constructor() {
    super(css, html);
    this.#internals = this.attachInternals();
    const root = this.shadowRoot!;
    this.#dateInput = root.querySelector("#date")!;
    this.#openBtn = root.querySelector("#open-nlp")!;
    this.#popover = root.querySelector("#nlp-popover")!;
    this.#nlpInput = root.querySelector("#nlp")!;
    this.#parseBtn = root.querySelector("#parse")!;
    this.#stopBtn = root.querySelector("#stop")!;

    this.#dateInput.addEventListener("input", () => {
      this.#syncValue(this.#dateInput.value, false);
    });
    this.#dateInput.addEventListener("change", () => {
      this.#syncValue(this.#dateInput.value, true);
    });
    this.#openBtn.addEventListener("click", () => {
      // Fallback when browser/test DOM has no Popover API support.
      if (typeof this.#popover.showPopover !== "function") {
        this.#popover.hidden = !this.#popover.hidden;
      }
      queueMicrotask(() => this.#nlpInput.focus());
    });
    this.#parseBtn.addEventListener("click", () => void this.parseDate());
    this.#stopBtn.addEventListener("click", () => this.abort());
    root.querySelector("#cancel")!.addEventListener("click", () => this.#closePopover());
    this.#nlpInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void this.parseDate();
      } else if (event.key === "Escape") {
        event.preventDefault();
        this.#closePopover();
      }
    });
    this.addEventListener("keydown", (event) => {
      if ((event.altKey || event.ctrlKey) && event.key === " ") {
        event.preventDefault();
        this.#openPopover();
      } else if (event.key === "Escape" && this.busy) {
        event.preventDefault();
        this.abort();
      }
    });
  }

  get value(): string {
    return this.#dateInput.value;
  }
  set value(v: string) {
    this.#dateInput.value = v;
    this.#internals.setFormValue(v);
  }

  get name(): string {
    return this.getAttribute("name") ?? "";
  }

  get disabled(): boolean {
    return this.hasAttribute("disabled");
  }
  set disabled(val: boolean) {
    this.toggleAttribute("disabled", val);
  }

  protected async probeAvailability(): Promise<Availability> {
    // Built-in deterministic date parser is always available even offline.
    return "available";
  }

  attributeChangedCallback(
    name: string,
    _old: string | null,
    value: string | null
  ): void {
    if (name === "value" && value !== null) {
      this.value = value;
    } else if (name === "min") {
      if (value) this.#dateInput.min = value;
      else this.#dateInput.removeAttribute("min");
    } else if (name === "max") {
      if (value) this.#dateInput.max = value;
      else this.#dateInput.removeAttribute("max");
    } else if (name === "placeholder") {
      this.#nlpInput.placeholder =
        value || "e.g. tomorrow, next Friday, May 12 2027";
    } else if (name === "disabled" || name === "readonly") {
      this.updateControls();
    }
  }

  formDisabledCallback(disabled: boolean): void {
    this.#dateInput.disabled = disabled;
    this.#openBtn.disabled = disabled || this.hasAttribute("readonly");
  }

  formResetCallback(): void {
    this.value = this.getAttribute("value") ?? "";
    this.setState("idle", "");
  }

  formStateRestoreCallback(
    state: string | File | FormData | null
  ): void {
    if (typeof state === "string") this.value = state;
  }

  #openPopover(): void {
    if (this.disabled || this.hasAttribute("readonly")) return;
    if (typeof this.#popover.showPopover === "function") {
      this.#popover.showPopover();
    } else {
      this.#popover.hidden = false;
    }
    this.#nlpInput.focus();
  }

  #closePopover(): void {
    if (typeof this.#popover.hidePopover === "function") {
      try {
        this.#popover.hidePopover();
      } catch {
        /* ignore if already closed */
      }
    } else {
      this.#popover.hidden = true;
    }
  }

  #syncValue(value: string, emitChange: boolean): void {
    this.#dateInput.value = value;
    this.#internals.setFormValue(value);
    this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    if (emitChange) {
      this.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  /** Parses natural-language input (offline first, AI fallback for complex phrasing). */
  async parseDate(phrase = this.#nlpInput.value): Promise<string | null> {
    if (this.disabled || this.hasAttribute("readonly")) return null;
    const text = phrase.trim();
    if (!text) {
      this.setState("idle", "Enter a date phrase first.");
      this.#nlpInput.focus();
      return null;
    }

    const offline = parseNaturalDateOffline(text);
    if (offline) {
      this.#syncValue(offline, true);
      this.#nlpInput.value = "";
      this.#closePopover();
      this.setState("done", `Set date to ${offline}.`);
      this.emit("ai-complete", { date: offline, source: "offline" });
      return offline;
    }

    const provider = this.activeProvider;
    const aiStatus = provider.availability
      ? await provider.availability(this.capability).catch(() => "unavailable" as const)
      : "available";
    if (aiStatus === "unavailable") {
      this.setState(
        "error",
        "Could not parse that date offline. Set an AI provider for complex phrasing."
      );
      return null;
    }

    const signal = this.beginRun("date-parse");
    this.setState("loading", "Understanding date…");
    try {
      const today = toIsoDate(new Date());
      const raw = await collectText(
        provider.generate(
          `Convert this phrase into an exact YYYY-MM-DD calendar date. Today is ${today}.\nPhrase: "${text}"`,
          {
            signal,
            task: "date-parse",
            responseSchema: DATE_SCHEMA,
            onDownloadProgress: this.onDownloadProgress,
          }
        ),
        undefined,
        signal
      );
      const start = raw.indexOf("{");
      const end = raw.lastIndexOf("}");
      const parsed =
        start !== -1 && end >= start
          ? (JSON.parse(raw.slice(start, end + 1)) as { date?: unknown })
          : {};
      const dateStr =
        typeof parsed.date === "string" ? parsed.date.trim() : "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        throw new Error("Could not extract a YYYY-MM-DD date from the phrase.");
      }
      this.#syncValue(dateStr, true);
      this.#nlpInput.value = "";
      this.#closePopover();
      this.setState("done", `Set date to ${dateStr}.`);
      this.emit("ai-complete", { date: dateStr, source: "ai" });
      return dateStr;
    } catch (error) {
      if (isAbortError(error, signal)) return null;
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    } finally {
      this.endRun(signal);
    }
  }

  protected updateControls(): void {
    const busy = this.busy;
    const locked = this.disabled || this.hasAttribute("readonly");
    this.#dateInput.disabled = this.disabled;
    this.#dateInput.readOnly = this.hasAttribute("readonly");
    this.#openBtn.disabled = locked;
    this.#parseBtn.disabled = busy || locked;
    this.#stopBtn.hidden = !busy;
  }
}

define("ai-date-input", AiDateInput);

declare global {
  interface HTMLElementTagNameMap {
    "ai-date-input": AiDateInput;
  }
}
