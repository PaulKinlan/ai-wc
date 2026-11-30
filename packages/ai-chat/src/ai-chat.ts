import {
  AIElement,
  AIUnavailableError,
  collectText,
  copyToClipboard,
  define,
  isAbortError,
  renderSafeMarkdown,
  type AIChatSession,
  type ChatMessage,
} from "@ai-wc/core";

export * from "@ai-wc/core";

interface PendingReply {
  el: HTMLElement;
  bodyWrap: HTMLElement;
  body: Text;
  copyBtn: HTMLButtonElement;
  settled: boolean;
}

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
  position: relative;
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
  padding-inline-end: 2.1rem;
}
.msg.error { border: 1px solid var(--ai-danger, var(--_danger)); }
.copy-msg {
  position: absolute;
  inset-block-start: 0.3rem;
  inset-inline-end: 0.3rem;
  min-block-size: 1.5rem;
  inline-size: 1.5rem;
  padding: 0.15rem;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ai-muted, var(--_muted));
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.copy-msg:hover { background: var(--ai-surface, var(--_surface)); border-color: var(--ai-border, var(--_border)); }
.copy-msg svg { inline-size: 0.9rem; block-size: 0.9rem; fill: currentColor; }
.note { font-size: 0.8em; color: var(--ai-muted, var(--_muted)); }
.suggestions { display: flex; flex-wrap: wrap; gap: 0.35rem; }
.suggestions ::slotted(*) { font-size: 0.85em; }
form { display: grid; gap: 0.25rem; }
textarea { resize: vertical; min-block-size: 2.75rem; }
.hint { color: var(--ai-muted, var(--_muted)); font-size: 0.8em; margin: 0; }
.actions { margin-block: 0.25rem 0; }
.quota { margin-inline-start: auto; font-size: 0.8em; color: var(--ai-muted, var(--_muted)); font-variant-numeric: tabular-nums; }
`;

const SVG_NS = "http://www.w3.org/2000/svg";

function buildCopyIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    "M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2zm0 16H8V7h11v14z"
  );
  svg.append(path);
  return svg;
}

const html = /* html */ `
<div id="log" class="log" part="log" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation" tabindex="0" data-empty="No messages yet."></div>
<div class="suggestions" part="suggestions"><slot name="suggestions"></slot></div>
<form id="composer" part="composer">
  <label for="input" class="visually-hidden">Message</label>
  <textarea id="input" rows="2" part="input" placeholder="Ask anything…" aria-describedby="hint"></textarea>
  <div class="actions">
    <button type="submit" class="primary" id="send" part="send-button">Send</button>
    <button type="button" id="stop" part="stop-button" disabled>Stop</button>
    <button type="button" id="retry" part="retry-button" hidden>Regenerate</button>
    <button type="button" id="clear" part="clear-button">Clear</button>
    <span id="quota" class="quota" part="quota" hidden></span>
  </div>
  <p id="hint" class="hint">Enter to send · Shift+Enter for a new line · Escape to stop</p>
</form>
<progress class="download-progress" data-download-progress max="1" value="0" hidden></progress>
<p class="status" role="status" aria-live="polite" aria-atomic="true" part="status"></p>
`;

/**
 * `<ai-chat>` is a compact streaming chat widget. Model text is rendered
 * cleanly via Text and DOM nodes only (never raw HTML string insertion).
 * Reuses persistent `AIChatSession`s when supported by the provider, renders
 * safe Markdown, exposes starter `suggestions`, message copy, regenerate,
 * and optional `persist="session" | "local"`.
 *
 * Attributes: `system`, `placeholder`, `label`, `plain-text`, `persist`,
 * `storage-key`.
 * Events: `ai-start`, `ai-abort`, `ai-complete` ({ text, messages }),
 * `ai-error` ({ error }).
 */
export class AiChat extends AIElement {
  static observedAttributes = [
    "placeholder",
    "label",
    "system",
    "persist",
    "storage-key",
  ];
  protected readonly capability = "text" as const;

  #log: HTMLElement;
  #input: HTMLTextAreaElement;
  #send: HTMLButtonElement;
  #stop: HTMLButtonElement;
  #retry: HTMLButtonElement;
  #quotaEl: HTMLElement;
  #messages: ChatMessage[] = [];
  #session: AIChatSession | null = null;
  #pending: PendingReply | null = null;

  constructor() {
    super(css, html);
    const root = this.shadowRoot!;
    this.#log = root.querySelector("#log")!;
    this.#input = root.querySelector("#input")!;
    this.#send = root.querySelector("#send")!;
    this.#stop = root.querySelector("#stop")!;
    this.#retry = root.querySelector("#retry")!;
    this.#quotaEl = root.querySelector("#quota")!;

    root.querySelector("#composer")!.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.send();
    });
    this.#stop.addEventListener("click", () => this.stop());
    this.#retry.addEventListener("click", () => void this.regenerate());
    root.querySelector("#clear")!.addEventListener("click", () => this.clear());
    root
      .querySelector('slot[name="suggestions"]')!
      .addEventListener("click", (event) => {
        const target = (event.target as Element | null)?.closest(
          "button, [data-prompt]"
        ) as HTMLElement | null;
        if (!target) return;
        const prompt =
          target.dataset.prompt ?? target.textContent?.trim() ?? "";
        if (prompt) void this.send(prompt);
      });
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

  connectedCallback(): void {
    super.connectedCallback();
    this.#restoreMessages();
    this.updateControls();
  }

  disconnectedCallback(): void {
    this.#destroySession();
    super.disconnectedCallback();
  }

  attributeChangedCallback(
    name: string,
    _old: string | null,
    value: string | null
  ): void {
    if (name === "placeholder") {
      this.#input.placeholder = value ?? "Ask anything…";
    } else if (name === "label") {
      this.#log.setAttribute("aria-label", value || "Conversation");
    } else if (name === "system") {
      this.#destroySession();
    } else if (
      (name === "persist" || name === "storage-key") &&
      this.isConnected &&
      this.#messages.length === 0
    ) {
      this.#restoreMessages();
    }
  }

  /** A copy of the conversation so far. */
  get messages(): ChatMessage[] {
    return this.#messages.map((m) => ({ ...m }));
  }

  protected onProviderChange(): void {
    this.#destroySession();
  }

  #destroySession(): void {
    this.#session?.destroy?.();
    this.#session = null;
    this.#quotaEl.hidden = true;
    this.#quotaEl.textContent = "";
  }

  #storage(): Storage | null {
    const mode = this.getAttribute("persist");
    try {
      if (mode === "local") return globalThis.localStorage;
      if (mode === "session") return globalThis.sessionStorage;
    } catch {
      return null;
    }
    return null;
  }

  #storageKey(): string {
    return (
      this.getAttribute("storage-key") || `ai-wc-chat:${this.id || "default"}`
    );
  }

  #saveMessages(): void {
    const store = this.#storage();
    if (!store) return;
    try {
      store.setItem(this.#storageKey(), JSON.stringify(this.#messages));
    } catch {
      /* ignore quota errors */
    }
  }

  #restoreMessages(): void {
    const store = this.#storage();
    if (!store) return;
    try {
      const raw = store.getItem(this.#storageKey());
      if (!raw) return;
      const parsed = JSON.parse(raw) as ChatMessage[];
      if (!Array.isArray(parsed)) return;
      const stored = parsed.filter(
        (m): m is { role: "user" | "assistant"; content: string } =>
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string"
      );
      this.#messages = stored;
      this.#log.replaceChildren();
      for (const m of stored) {
        const bubble = this.#addMessage(m.role, m.content);
        if (m.role === "assistant") {
          if (!this.hasAttribute("plain-text")) {
            renderSafeMarkdown(bubble.bodyWrap, m.content);
          }
          bubble.copyBtn.hidden = false;
        }
      }
    } catch {
      /* ignore corrupt storage */
    }
  }

  #addMessage(role: "user" | "assistant", content: string) {
    const el = document.createElement("div");
    el.className = `msg ${role}`;
    el.setAttribute("part", `message message-${role}`);
    const who = document.createElement("span");
    who.className = "visually-hidden";
    who.textContent = role === "user" ? "You: " : "Assistant: ";
    const bodyWrap = document.createElement("div");
    bodyWrap.className = "msg-body";
    bodyWrap.setAttribute("part", "message-body");
    // Untrusted model text goes into a Text node only.
    const body = document.createTextNode(content);
    bodyWrap.append(body);
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "copy-msg";
    copyBtn.setAttribute("part", "copy-button");
    copyBtn.setAttribute("aria-label", "Copy message");
    copyBtn.title = "Copy message";
    copyBtn.hidden = true;
    copyBtn.append(buildCopyIcon());
    copyBtn.addEventListener("click", async () => {
      if (await copyToClipboard(bodyWrap.textContent ?? "")) {
        this.announce("Copied message.");
      } else {
        this.announce("Clipboard unavailable.");
      }
    });
    el.append(who, bodyWrap, copyBtn);
    this.#log.append(el);
    this.#scroll();
    return { el, bodyWrap, body, copyBtn };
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

  #updateQuota(): void {
    const usage = this.#session?.inputUsage;
    const quota = this.#session?.inputQuota;
    if (typeof usage === "number" && typeof quota === "number" && quota > 0) {
      this.#quotaEl.hidden = false;
      this.#quotaEl.textContent = `${usage} / ${quota} tokens`;
    } else {
      this.#quotaEl.hidden = true;
    }
  }

  async #generateReply(prompt: string, signal: AbortSignal) {
    const provider = this.activeProvider;
    const system = this.getAttribute("system") ?? undefined;
    if (provider.createChatSession) {
      if (!this.#session) {
        try {
          this.#session = await provider.createChatSession({
            system,
            messages: this.messages.slice(0, -1),
            signal,
            onDownloadProgress: this.onDownloadProgress,
          });
        } catch (err) {
          if (!(err instanceof AIUnavailableError)) throw err;
        }
      }
      if (this.#session) {
        return this.#session.prompt(prompt, { signal });
      }
    }
    return provider.generate(prompt, {
      signal,
      task: "chat",
      system,
      messages: this.messages,
      onDownloadProgress: this.onDownloadProgress,
    });
  }

  /** Sends a message (defaults to the composer text) and streams the reply. */
  async send(text = this.#input.value): Promise<string | null> {
    const prompt = text.trim();
    if (!prompt || this.availability === "unavailable") return null;
    this.#settle(this.#pending, "stopped");
    const signal = this.beginRun("chat");
    this.#input.value = "";
    this.#messages.push({ role: "user", content: prompt });
    this.#addMessage("user", prompt);
    const reply = { ...this.#addMessage("assistant", ""), settled: false };
    this.#pending = reply;
    reply.el.setAttribute("aria-busy", "true");
    this.setState("loading", "Assistant is responding…");
    try {
      const result = await this.#generateReply(prompt, signal);
      const full = await collectText(
        result,
        (delta) => {
          reply.body.appendData(delta);
          this.#scroll();
        },
        signal
      );
      if (this.hasAttribute("plain-text")) {
        reply.body.data = full;
      } else {
        renderSafeMarkdown(reply.bodyWrap, full);
      }
      reply.copyBtn.hidden = !full;
      reply.settled = true;
      this.#messages.push({ role: "assistant", content: full });
      this.#saveMessages();
      this.#updateQuota();
      this.setState("done", "Assistant replied.");
      this.emit("ai-complete", { text: full, messages: this.messages });
      return full;
    } catch (error) {
      if (isAbortError(error, signal)) {
        this.#settle(reply, "stopped");
        return null;
      }
      this.#destroySession();
      reply.settled = true;
      reply.el.classList.add("error");
      reply.body.data = this.errorMessage(error);
      this.#messages.pop();
      this.#saveMessages();
      this.setState("error", this.errorMessage(error));
      this.emit("ai-error", { error });
      return null;
    } finally {
      reply.el.setAttribute("aria-busy", "false");
      if (this.#pending === reply) this.#pending = null;
      this.endRun(signal);
    }
  }

  /** Re-runs the most recent user message (replacing the trailing assistant turn). */
  async regenerate(): Promise<string | null> {
    if (this.busy || this.availability === "unavailable") return null;
    while (
      this.#messages.length > 0 &&
      this.#messages[this.#messages.length - 1].role === "assistant"
    ) {
      this.#messages.pop();
      this.#log.lastElementChild?.remove();
    }
    const lastUser = this.#messages.pop();
    if (!lastUser || lastUser.role !== "user") return null;
    this.#log.lastElementChild?.remove();
    this.#destroySession();
    return this.send(lastUser.content);
  }

  /** Keeps a partially streamed reply in the history, in order. */
  #settle(pending: PendingReply | null, note: string): void {
    if (!pending || pending.settled) return;
    pending.settled = true;
    pending.el.setAttribute("aria-busy", "false");
    const partial = pending.body.data;
    if (partial) {
      this.#messages.push({ role: "assistant", content: partial });
      pending.copyBtn.hidden = false;
      this.#saveMessages();
    }
    this.#note(pending.el, note);
  }

  /** Stops the streaming reply (keeps the partial text). */
  stop(): void {
    if (!this.busy) return;
    this.#settle(this.#pending, "stopped");
    this.abort();
    this.setState("idle", "Response stopped.");
  }

  /** Clears the conversation and releases any active session. */
  clear(): void {
    if (this.#pending) this.#pending.settled = true;
    this.abort();
    this.#destroySession();
    this.#messages = [];
    this.#log.replaceChildren();
    const store = this.#storage();
    try {
      store?.removeItem(this.#storageKey());
    } catch {
      /* ignore */
    }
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
    const hasUserTurn = this.#messages.some((m) => m.role === "user");
    this.#retry.hidden = busy || unavailable || !hasUserTurn;
    if (stopHadFocus && !busy) this.#input.focus();
  }
}

define("ai-chat", AiChat);

declare global {
  interface HTMLElementTagNameMap {
    "ai-chat": AiChat;
  }
}
