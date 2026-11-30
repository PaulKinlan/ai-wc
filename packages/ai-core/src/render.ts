/**
 * Safe DOM renderers for AI output. Everything uses DOM element & Text node
 * creation directly — never HTML string parsing — so untrusted model output
 * can never inject markup or scripts.
 */

const SAFE_URL_RE = /^https?:\/\/[^\s)]+$/i;

function appendInlineMarkdown(parent: Node, line: string): void {
  const tokenRe =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > last) {
      parent.appendChild(document.createTextNode(line.slice(last, match.index)));
    }
    const token = match[0];
    if (token.startsWith("`")) {
      const code = document.createElement("code");
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith("**")) {
      const strong = document.createElement("strong");
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (match[2] && match[3] && SAFE_URL_RE.test(match[3])) {
      const a = document.createElement("a");
      a.href = match[3];
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = match[2];
      parent.appendChild(a);
    } else {
      parent.appendChild(document.createTextNode(token));
    }
    last = match.index + token.length;
  }
  if (last < line.length) {
    parent.appendChild(document.createTextNode(line.slice(last)));
  }
}

function appendTextBlock(target: HTMLElement, block: string): void {
  const lines = block.split("\n");
  let list: HTMLUListElement | HTMLOListElement | null = null;
  let listType: "ul" | "ol" | null = null;
  let para: HTMLParagraphElement | null = null;

  const flushList = () => {
    if (list) target.appendChild(list);
    list = null;
    listType = null;
  };
  const flushPara = () => {
    if (para) target.appendChild(para);
    para = null;
  };

  for (const rawLine of lines) {
    const line = rawLine;
    const ulMatch = line.match(/^\s*(?:[-*•])\s+(.*)$/);
    const olMatch = line.match(/^\s*\d+\.\s+(.*)$/);

    if (!line.trim()) {
      flushList();
      flushPara();
      continue;
    }

    if (ulMatch) {
      flushPara();
      if (listType !== "ul") {
        flushList();
        list = document.createElement("ul");
        listType = "ul";
      }
      const li = document.createElement("li");
      appendInlineMarkdown(li, ulMatch[1]);
      list!.appendChild(li);
      continue;
    }

    if (olMatch) {
      flushPara();
      if (listType !== "ol") {
        flushList();
        list = document.createElement("ol");
        listType = "ol";
      }
      const li = document.createElement("li");
      appendInlineMarkdown(li, olMatch[1]);
      list!.appendChild(li);
      continue;
    }

    flushList();
    if (!para) {
      para = document.createElement("p");
    } else {
      para.appendChild(document.createElement("br"));
    }
    appendInlineMarkdown(para, line);
  }

  flushList();
  flushPara();
}

/**
 * Renders basic Markdown (fenced code blocks, inline code, bold, bullet/numbered
 * lists, and `https://` / `http://` links) into `container` without HTML parsing.
 */
export function renderSafeMarkdown(container: HTMLElement, text: string): void {
  container.replaceChildren();
  container.classList.add("md");
  if (!text) return;

  const fenceRe = /```([^\n`]*)\n([\s\S]*?)```/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = fenceRe.exec(text)) !== null) {
    if (match.index > last) {
      appendTextBlock(container, text.slice(last, match.index));
    }
    const pre = document.createElement("pre");
    const code = document.createElement("code");
    const lang = match[1].trim();
    if (lang) code.dataset.lang = lang;
    code.textContent = match[2].replace(/\n$/, "");
    pre.appendChild(code);
    container.appendChild(pre);
    last = match.index + match[0].length;
  }

  if (last < text.length) {
    appendTextBlock(container, text.slice(last));
  }
}

interface DiffOp {
  kind: "equal" | "del" | "ins";
  text: string;
}

const MAX_LCS_CELLS = 160_000;

function computeWordDiff(original: string, revised: string): DiffOp[] {
  const a = original ? original.split(/(\s+)/) : [];
  const b = revised ? revised.split(/(\s+)/) : [];

  if (a.length * b.length > MAX_LCS_CELLS) {
    // Fast bounded fallback for huge inputs: common prefix/suffix split.
    let prefix = 0;
    while (
      prefix < a.length &&
      prefix < b.length &&
      a[prefix] === b[prefix]
    ) {
      prefix++;
    }
    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
      suffix++;
    }
    const ops: DiffOp[] = [];
    if (prefix > 0) ops.push({ kind: "equal", text: a.slice(0, prefix).join("") });
    const midA = a.slice(prefix, a.length - suffix).join("");
    const midB = b.slice(prefix, b.length - suffix).join("");
    if (midA) ops.push({ kind: "del", text: midA });
    if (midB) ops.push({ kind: "ins", text: midB });
    if (suffix > 0) ops.push({ kind: "equal", text: a.slice(a.length - suffix).join("") });
    return ops;
  }

  const m = a.length;
  const n = b.length;
  const dp = new Int32Array((m + 1) * (n + 1));
  const width = n + 1;
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j]
          ? dp[(i + 1) * width + (j + 1)] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }

  const ops: DiffOp[] = [];
  const push = (kind: DiffOp["kind"], text: string) => {
    if (!text) return;
    const prev = ops[ops.length - 1];
    if (prev && prev.kind === kind) prev.text += text;
    else ops.push({ kind, text });
  };

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      push("equal", a[i]);
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      push("del", a[i]);
      i++;
    } else {
      push("ins", b[j]);
      j++;
    }
  }
  while (i < m) push("del", a[i++]);
  while (j < n) push("ins", b[j++]);
  return ops;
}

/**
 * Renders a word-level `<del>` / `<ins>` diff into `container` using safe DOM
 * nodes only.
 */
export function renderWordDiff(
  container: HTMLElement,
  original: string,
  revised: string
): void {
  container.replaceChildren();
  container.classList.add("diff");
  for (const op of computeWordDiff(original, revised)) {
    if (op.kind === "equal") {
      container.appendChild(document.createTextNode(op.text));
    } else {
      const el = document.createElement(op.kind);
      el.textContent = op.text;
      container.appendChild(el);
    }
  }
}

/** Copies text to clipboard safely, returning false when unavailable. */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Reads plain text from an input, textarea, contenteditable, or text element. */
export function readTextSource(
  target: Element | null,
  fallbackText = ""
): string {
  if (target) {
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement
    ) {
      return target.value;
    }
    return target.textContent ?? "";
  }
  return fallbackText;
}

/** Writes text to an input, textarea, or editable element with standard events. */
export function writeTextTarget(target: Element, value: string): void {
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement
  ) {
    target.value = value;
    target.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  target.textContent = value;
  target.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}
