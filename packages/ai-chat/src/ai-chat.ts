import {
  AIElement,
  collectText,
  define,
  isAbortError,
  type ChatMessage,
} from "@ai-wc/core";

export * from "@ai-wc/core";

const css = /* css */ `
:host { display: flex; flex-direction: column; gap: 0.5rem; }
.log {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-block-size: 8rem;
  max-block-size: var(--ai-chat-height, 22rem);
  overflow-y: auto;
  padding: 0.25rem;
  overscroll-behavior: contain;
}
.log:empty::before {
  content: attr(data-empty);
  color: var(--ai-muted, var(--_muted));
  margin: auto;
}
.msg {
  max-inline-size: 85%;
  padding: 0.5rem 0.75rem;
  border-radius: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.msg.user {
  align-self: flex-end;
  background: var(--ai-accent, var(--_accent));
  color: var(--ai-on-accent, var(--_on-accent));
}
.msg.assistant {
  align-self: flex-start;
  background: var(--ai-surface-2, var(--_surface2));
}
.msg.error { border: 1px solid var(--ai-danger, var(--_danger)); }
.note { font-size: 0.8em; color: var(--ai-muted, var(--_muted)); }
form { display: grid; gap: 0.25rem; }
textarea { resize: vertical; min-block-size: 2.75rem; }
.hint { color: var(--ai-muted, var(--_muted)); font-size: 0.8em; margin: 0; }
.actions { margin-block: 0.25rem 0; }
`;

const html = /* html */ `
<div id="log" class="log" part="log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation" tabindex="0" data-empty="No messages yet."></div>
<form id="composer" part="composer">
  <label for="input" class="visually-hidden">Message</label>
  <textarea id="input" rows="2" part="input" placeholder="Ask anything…" aria-describedby="hint"></textarea>
  <div class="actions">
    <button type="submit" class="primary" id="send" part="send-button">Send</button>
    <button type="button" id="stop" part="stop-button" disabled>Stop</button>
    <button type="button" id="clear" part="clear-button">Clear</button>
  </div>
  <p id="hint" class="hint">Enter to send · Shift+Enter for a new line · Escape to stop</p>
</form>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
`;

/**
 * `<ai-chat>` is a compact streaming chat widget. Model text is only ever
 * rendered through text nodes — never parsed as HTML.
 *
 * Attributes: `system` (system prompt), `placeholder`, `label`.
 * Events: `ai-complete` ({ text, messages }), `ai-error` ({ error }).
 */
export class AiChat extends AIElement {
  static observedAttributes = ["placeholder", "label"];
  protected readonly capability = "text" as const;

  #log: HTMLElement;
  #input: HTMLTextAreaElement;
  #send: HTMLButtonElement;
  #stop: HTMLButtonElement;
  #messages: ChatMessage[] = [];
  #pending: { el: HTMLElement; body: Text; settled: boolean } | null = null;

  constructor() {
    super(css, html);
    const root = this.shadowRoot!;
    this.#log = root.querySelector("#log")!;
    this.#input = root.querySelector("#input")!;
    this.#send = root.querySelector("#send")!;
    this.#stop = root.querySelector("#stop")!;
    root.querySelector("#composer")!.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.send();
    });
    this.#stop.addEventListener("click", () => this.stop());
    root.querySelector("#clear")!.addEventListener("click", () => this.clear());
    this.#input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        void this.send();
      }
    });
    this.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.busy) {
        event.preventDefault();
        this.stop();
      }
    });
  }

  attributeChangedCallback(
    name: string,
    _old: string | null,
    value: string | null
  ): void {
    if (name === "placeholder")
      this.#input.placeholder = value ?? "Ask anything…";
    if (name === "label")
      this.#log.setAttribute("aria-label", value || "Conversation");
  }

  /** A copy of the conversation so far. */
  get messages(): ChatMessage[] {
    return this.#messages.map((m) => ({ ...m }));
  }

  #addMessage(role: "user" | "assistant", content: string) {
    const el = document.createElement("div");
    el.className = `msg ${role}`;
    el.setAttribute("part", `message message-${role}`);
    const who = document.createElement("span");
    who.className = "visually-hidden";
    who.textContent = role === "user" ? "You: " : "Assistant: ";
    // Untrusted model text goes into a Text node only.
    const body = document.createTextNode(content);
    el.append(who, body);
    this.#log.append(el);
    this.#scroll();
    return { el, body };
  }

  #scroll(): void {
    this.#log.scrollTop = this.#log.scrollHeight;
  }

  #note(el: HTMLElement, text: string): void {
    const note = document.createElement("span");
    note.className = "note";
    note.textContent = ` (${text})`;
    el.append(note);
  }

  /** Sends a message (defaults to the composer text) and streams the reply. */
  async send(text = this.#input.value): Promise<string | null> {
    const prompt = text.trim();
    if (!prompt || this.availability === "unavailable") return null;
    this.#settle(this.#pending, "stopped");
    const signal = this.beginRun();
    this.#input.value = "";
    this.#messages.push({ role: "user", content: prompt });
    this.#addMessage("user", prompt);
    const reply = { ...this.#addMessage("assistant", ""), settled: false };
    this.#pending = reply;
    reply.el.setAttribute("aria-busy", "true");
    this.setState("loading", "Assistant is responding…");
    try {
      const system = this.getAttribute("system") ?? undefined;
      const result = this.activeProvider.generate(prompt, {
        signal,
        task: "chat",
        system,
        messages: this.messages,
        onDownloadProgress: this.onDownloadProgress,
      });
      const full = await collectText(
        result,
        (delta) => {
          reply.body.appendData(delta);
          this.#scroll();
        },
        signal
      );
      reply.body.data = full;
      reply.settled = true;
      this.#messages.push({ role: "assistant", content: full });
      this.setState("done", "Assistant replied.");
      this.emit("ai-complete", { text: full, messages: this.messages });
      return full;
    } catch (error) {
      if (isAbortError(error, signal)) {
        this.#settle(reply, "stopped");
        return null;
      }
      reply.settled = true;
      reply.el.classList.add("error");
      reply.body.data = this.errorMessage(error);
      this.#messages.pop();
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    } finally {
      reply.el.setAttribute("aria-busy", "false");
      if (this.#pending === reply) this.#pending = null;
      this.endRun(signal);
    }
  }

  /** Keeps a partially streamed reply in the history, in order. */
  #settle(
    pending: { el: HTMLElement; body: Text; settled: boolean } | null,
    note: string
  ): void {
    if (!pending || pending.settled) return;
    pending.settled = true;
    pending.el.setAttribute("aria-busy", "false");
    const partial = pending.body.data;
    if (partial) this.#messages.push({ role: "assistant", content: partial });
    this.#note(pending.el, note);
  }

  /** Stops the streaming reply (keeps the partial text). */
  stop(): void {
    if (!this.busy) return;
    this.#settle(this.#pending, "stopped");
    this.abort();
    this.setState("idle", "Response stopped.");
  }

  /** Clears the conversation. */
  clear(): void {
    if (this.#pending) this.#pending.settled = true;
    this.abort();
    this.#messages = [];
    this.#log.replaceChildren();
    this.setState("idle", "Conversation cleared.");
    this.#input.focus();
  }

  protected updateControls(): void {
    const busy = this.busy;
    const stopHadFocus = this.shadowRoot?.activeElement === this.#stop;
    const unavailable = this.availability === "unavailable";
    this.#send.disabled = unavailable;
    this.#input.disabled = unavailable;
    this.#stop.disabled = !busy;
    if (stopHadFocus && !busy) this.#input.focus();
  }
}

define("ai-chat", AiChat);

declare global {
  interface HTMLElementTagNameMap {
    "ai-chat": AiChat;
  }
}
