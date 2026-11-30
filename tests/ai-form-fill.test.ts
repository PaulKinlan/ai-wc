import { afterEach, describe, expect, it, vi } from "vitest";
import { setDefaultProvider } from "@ai-wc/core";
import {
  AiFormFill,
  describeForm,
  sanitizeValues,
  schemaForFields,
} from "../packages/ai-form-fill/src/ai-form-fill";
import {
  $,
  XSS,
  clearChromeGlobals,
  flush,
  hangingProvider,
  shadow,
  shadowCss,
} from "./helpers";

const g = globalThis as Record<string, unknown>;

const FORM = `
<form id="signup">
  <label for="name">Full name</label><input id="name" name="name">
  <label for="email">Email</label><input id="email" name="email" type="email">
  <label for="age">Age</label><input id="age" name="age" type="number">
  <label for="plan">Plan</label>
  <select id="plan" name="plan"><option value="">Choose</option><option value="free">Free</option><option value="pro">Pro</option></select>
  <fieldset><legend>Contact by</legend>
    <label><input type="radio" name="contact" value="email"> Email</label>
    <label><input type="radio" name="contact" value="phone"> Phone</label>
  </fieldset>
  <label><input type="checkbox" name="newsletter"> Newsletter</label>
  <label for="notes">Notes</label><textarea id="notes" name="notes"></textarea>
  <input type="password" name="password">
  <input type="hidden" name="csrf" value="t">
  <input type="file" name="avatar">
  <input name="secret" data-ai-fill="off">
</form>`;

function setup() {
  const el = document.createElement("ai-form-fill");
  el.innerHTML = FORM;
  document.body.append(el);
  const form = el.querySelector("form")!;
  return { el, form };
}

const field = (form: HTMLFormElement, name: string) =>
  form.elements.namedItem(name) as HTMLInputElement;

afterEach(() => {
  document.body.replaceChildren();
  clearChromeGlobals();
  setDefaultProvider(null);
});

describe("form field discovery", () => {
  it("finds fillable fields, skips sensitive ones, and builds a JSON schema", () => {
    const { form } = setup();
    const fields = describeForm(form);
    expect(fields.map((f) => f.name)).toEqual([
      "name",
      "email",
      "age",
      "plan",
      "contact",
      "newsletter",
      "notes",
    ]);
    const schema = schemaForFields(fields) as {
      properties: Record<string, Record<string, unknown>>;
      additionalProperties: boolean;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.age.type).toBe("number");
    expect(schema.properties.newsletter.type).toBe("boolean");
    expect(schema.properties.plan.enum).toEqual(["free", "pro"]);
    expect(schema.properties.contact.enum).toEqual(["email", "phone"]);
    expect(schema.properties.name.description).toBe("Full name");
    expect(schema.properties.email.description).toContain("email address");
  });

  it("sanitizes model output against the fields", () => {
    const { form } = setup();
    const fields = describeForm(form);
    const values = sanitizeValues(
      {
        name: " Ada ",
        age: "36",
        plan: "Pro",
        contact: "fax",
        newsletter: "yes",
        password: "x",
        bogus: 1,
        notes: { a: 1 },
      },
      fields
    );
    expect(Object.fromEntries(values)).toEqual({
      name: "Ada",
      age: 36,
      plan: "pro",
      newsletter: true,
    });
  });
});

describe("<ai-form-fill>", () => {
  it("registers with accessible structure", async () => {
    expect(customElements.get("ai-form-fill")).toBe(AiFormFill);
    const { el } = setup();
    expect($(el, '[role="status"]').getAttribute("aria-live")).toBe("polite");
    expect($(el, "label[for=request]")).toBeTruthy();
    expect($(el, "#preview").getAttribute("aria-labelledby")).toBe(
      "preview-heading"
    );
    expect(shadowCss(el)).toContain("color-scheme: light dark");
  });

  it("previews proposed values and only fills after confirmation", async () => {
    const { el, form } = setup();
    const generate = vi.fn(async () =>
      JSON.stringify({
        name: "Ada Lovelace",
        email: "ada@example.com",
        plan: "pro",
        contact: "phone",
        newsletter: true,
        unknown: "x",
      })
    );
    el.provider = { generate };
    await flush();
    const inputs = vi.fn();
    form.addEventListener("input", inputs);

    el.value =
      "I'm Ada Lovelace, ada@example.com, want Pro, call me, sign me up for news";
    const proposed = await el.propose();
    expect(proposed).toEqual({
      name: "Ada Lovelace",
      email: "ada@example.com",
      plan: "pro",
      contact: "phone",
      newsletter: true,
    });
    const [, options] = generate.mock.calls[0] as unknown as [
      string,
      { responseSchema: { properties: object }; task: string },
    ];
    expect(options.task).toBe("form-fill");
    expect(Object.keys(options.responseSchema.properties)).toContain("email");

    // Nothing filled yet.
    expect(field(form, "name").value).toBe("");
    expect(field(form, "newsletter").checked).toBe(false);
    expect(inputs).not.toHaveBeenCalled();
    expect($(el, "#preview").hidden).toBe(false);
    expect(shadow(el).querySelectorAll("#rows tr").length).toBe(5);

    $<HTMLButtonElement>(el, "#apply").click();
    expect(field(form, "name").value).toBe("Ada Lovelace");
    expect(field(form, "email").value).toBe("ada@example.com");
    expect((form.elements.namedItem("plan") as HTMLSelectElement).value).toBe(
      "pro"
    );
    expect(
      (form.querySelector('input[value="phone"]') as HTMLInputElement).checked
    ).toBe(true);
    expect(field(form, "newsletter").checked).toBe(true);
    expect(inputs).toHaveBeenCalled();
    expect($(el, "#preview").hidden).toBe(true);
    expect($(el, '[role="status"]').textContent).toBe("Filled 5 fields.");
  });

  it("discard and unchecked rows leave the form untouched", async () => {
    const { el, form } = setup();
    el.provider = async () => JSON.stringify({ name: "Grace", notes: "hello" });
    await flush();
    await el.propose("Grace says hello");
    $<HTMLButtonElement>(el, "#discard").click();
    expect(field(form, "name").value).toBe("");
    expect(el.proposedValues).toEqual({});

    await el.propose("Grace says hello");
    const boxes = shadow(el).querySelectorAll<HTMLInputElement>(
      "#rows input[type=checkbox]"
    );
    expect(boxes[0].getAttribute("aria-label")).toBe("Fill Full name");
    boxes[0].checked = false;
    expect(el.apply()).toBe(1);
    expect(field(form, "name").value).toBe("");
    expect(
      (form.elements.namedItem("notes") as HTMLTextAreaElement).value
    ).toBe("hello");
  });

  it("renders proposed values as text only", async () => {
    const { el } = setup();
    el.provider = async () =>
      "```json\n" + JSON.stringify({ notes: XSS }) + "\n```";
    await flush();
    await el.propose("anything");
    expect(
      shadow(el).querySelector("#rows img, #rows script, #rows b")
    ).toBeNull();
    const editor = shadow(el).querySelector<HTMLInputElement>("#rows td.value input")!;
    expect(editor.value).toBe(XSS);
    expect(g.__pwned).toBeUndefined();
  });

  it("allows inline editing in review table, supports Undo fill, and registers WebMCP tool", async () => {
    const { el, form } = setup();
    field(form, "name").value = "Original";
    el.provider = async () => JSON.stringify({ name: "Ada", age: 30, newsletter: true });
    await flush();
    await el.propose("Ada age 30 newsletter");

    const nameEdit = shadow(el).querySelector<HTMLInputElement>('#rows [data-edit="name"]')!;
    nameEdit.value = "Ada Byron";
    expect(el.apply()).toBe(3);
    expect(field(form, "name").value).toBe("Ada Byron");
    expect($<HTMLButtonElement>(el, "#undo").hidden).toBe(false);

    $<HTMLButtonElement>(el, "#undo").click();
    expect(field(form, "name").value).toBe("Original");
    expect(field(form, "age").value).toBe("");
    expect(field(form, "newsletter").checked).toBe(false);

    const tools: { name: string; execute: (args: Record<string, unknown>) => Promise<unknown> }[] = [];
    Object.defineProperty(navigator, "modelContext", {
      configurable: true,
      value: {
        registerTool: (tool: { name: string; execute: (args: Record<string, unknown>) => Promise<unknown> }) => {
          tools.push(tool);
          return { unregister: () => {} };
        },
      },
    });
    const cleanup = el.registerWebMcpTool("signup_tool");
    expect(cleanup).toBeTypeOf("function");
    expect(tools).toHaveLength(1);
    await tools[0].execute({ name: "Grace", password: "nope" });
    expect(el.proposedValues).toEqual({ name: "Grace" });
    expect($(el, "#preview").hidden).toBe(false);
    delete (navigator as { modelContext?: unknown }).modelContext;
  });

  it("passes responseConstraint to Chrome's LanguageModel", async () => {
    const promptStreaming = vi.fn(async function* () {
      yield '{"name":"Lin"}';
    });
    g.LanguageModel = {
      availability: async () => "available",
      create: async () => ({ prompt: vi.fn(), promptStreaming }),
    };
    const { el, form } = setup();
    await flush();
    await el.propose("Lin");
    expect(promptStreaming).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        responseConstraint: expect.objectContaining({ type: "object" }),
      })
    );
    el.apply();
    expect(field(form, "name").value).toBe("Lin");
  });

  it("reports invalid JSON as an error and aborts on disconnect", async () => {
    const { el } = setup();
    el.provider = async () => "not json";
    await flush();
    await el.propose("x");
    expect(el.getAttribute("state")).toBe("error");

    const hanging = hangingProvider();
    el.provider = hanging.provider;
    await flush();
    const run = el.propose("x");
    await flush();
    el.remove();
    expect(hanging.signals[0].aborted).toBe(true);
    expect(await run).toBeNull();
  });
});
