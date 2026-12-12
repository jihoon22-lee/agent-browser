import { takeSnapshot } from "../src/content/snapshot";
import { resetRegistry } from "../src/content/refs";
import { runAction } from "../src/content/actions";

// browser_fill with typing: the text arrives key by key, and `change` when focus leaves the field.
const snap = () => takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false });
const refOf = (name: string) => snap().elements.find((e) => e.name === name)!.ref;
const fill = (name: string, text: string, more: Record<string, unknown> = {}) => runAction("fill", { ref: refOf(name), text, generation: 1, ...more });
/** Every event the field sees, as `type` or `type:detail`. */
function record(el: Element) {
  const seen: string[] = [];
  for (const type of ["keydown", "keypress", "beforeinput", "input", "keyup", "change", "blur"]) {
    el.addEventListener(type, (event) => {
      const detail = event instanceof KeyboardEvent ? event.key : event instanceof InputEvent ? `${event.inputType}/${event.data}` : "";
      seen.push(detail ? `${type}:${detail}` : type);
    });
  }
  return seen;
}

beforeEach(() => { document.body.innerHTML = ""; resetRegistry(); });

it("types each character with its key events and holds change until focus leaves", async () => {
  document.body.innerHTML = `<label for="q">Search</label><input id="q" value="old"><button>Go</button>`;
  const input = document.getElementById("q") as HTMLInputElement, seen = record(input);
  const values: string[] = [];
  input.addEventListener("input", () => values.push(input.value));
  const result = await fill("Search", "ab", { typing: true });
  expect(result).toMatchObject({ executed: true, verified: { value: "ab", matches: true, typed: true, trusted: false } });
  expect(seen).toEqual([
    "input:deleteContentBackward/null",
    "keydown:a", "keypress:a", "beforeinput:insertText/a", "input:insertText/a", "keyup:a",
    "keydown:b", "keypress:b", "beforeinput:insertText/b", "input:insertText/b", "keyup:b",
  ]);
  expect(values).toEqual(["", "a", "ab"]);
  // Focus moves to the button the next click lands on: the change comes then, once.
  await runAction("click", { ref: refOf("Go"), generation: 1 });
  expect(seen.filter((event) => event === "change")).toEqual(["change"]);
  expect(seen.indexOf("change")).toBeGreaterThan(seen.indexOf("keyup:b"));
  input.focus(); document.querySelector("button")!.focus();
  expect(seen.filter((event) => event === "change")).toHaveLength(1);
});

it("without typing, fill still sets the value at once with one input and one change", async () => {
  document.body.innerHTML = `<label for="q">Search</label><input id="q">`;
  const seen = record(document.getElementById("q")!);
  const result: any = await fill("Search", "ab");
  expect(result.verified).toMatchObject({ value: "ab", matches: true });
  expect(result.verified).not.toHaveProperty("typed");
  expect(seen).toEqual(["input:insertReplacementText/ab", "change"]);
});

it("sends the owed change when the next fill focuses another field, and when Enter is pressed in the field", async () => {
  document.body.innerHTML = `<label for="a">First</label><input id="a"><label for="b">Second</label><input id="b">`;
  const first = record(document.getElementById("a")!), second = record(document.getElementById("b")!);
  await fill("First", "x", { typing: true });
  expect(first).not.toContain("change");
  await fill("Second", "y", { typing: true });
  expect(first.filter((event) => event === "change")).toHaveLength(1);
  expect(second).not.toContain("change");
  await runAction("press", { ref: refOf("Second"), key: "Enter", generation: 1 });
  expect(second.filter((event) => event === "change")).toHaveLength(1);
  expect(second.indexOf("change")).toBeGreaterThan(second.indexOf("keyup:y"));
});

it("typing the same field twice before focus leaves owes one change, and none when the value ends as it began", async () => {
  document.body.innerHTML = `<label for="a">First</label><input id="a" value="same"><button>Go</button>`;
  const seen = record(document.getElementById("a")!);
  await fill("First", "other", { typing: true });
  await fill("First", "same", { typing: true });
  await runAction("click", { ref: refOf("Go"), generation: 1 });
  expect(seen).not.toContain("change");
  await fill("First", "one", { typing: true });
  await fill("First", "two");
  await runAction("click", { ref: refOf("Go"), generation: 1 });
  expect(seen.filter((event) => event === "change")).toHaveLength(1);
});

it("a key the page cancels adds nothing, and the result says the value does not match", async () => {
  document.body.innerHTML = `<label for="n">Digits</label><input id="n" maxlength="3">`;
  const input = document.getElementById("n") as HTMLInputElement;
  input.addEventListener("keydown", (event) => { if (!/^\d$/.test(event.key)) event.preventDefault(); });
  expect(await fill("Digits", "1a2", { typing: true })).toMatchObject({ verified: { value: "12", matches: false, typed: true } });
  // maxLength stops typing as it stops a person.
  expect(await fill("Digits", "12345", { typing: true })).toMatchObject({ verified: { value: "123", matches: false, typed: true } });
});

it("types line breaks into a textarea as Enter and skips them in a single-line field", async () => {
  document.body.innerHTML = `<label for="t">Note</label><textarea id="t"></textarea><label for="i">Title</label><input id="i"><form><label for="f">In form</label><input id="f"></form>`;
  const note = record(document.getElementById("t")!);
  expect(await fill("Note", "a\r\nb", { typing: true })).toMatchObject({ verified: { value: "a\nb", matches: true, typed: true } });
  expect(note).toContain("keydown:Enter");
  expect(note).toContain("beforeinput:insertLineBreak/null");
  let submitted = 0;
  document.querySelector("form")!.addEventListener("submit", (event) => { submitted++; event.preventDefault(); });
  const single = record(document.getElementById("f")!);
  expect(await fill("In form", "a\nb", { typing: true })).toMatchObject({ verified: { value: "ab", typed: true } });
  expect(single).not.toContain("keydown:Enter");
  expect(submitted).toBe(0);
});

it("never reports a typed password back", async () => {
  document.body.innerHTML = `<label for="p">Password</label><input id="p" type="password">`;
  const result: any = await fill("Password", "hunter2", { typing: true });
  expect(result.verified).toMatchObject({ matches: true, typed: true });
  expect(JSON.stringify(result)).not.toContain("hunter2");
});

it("sets the value in one step, and says so, where key-by-key typing does not apply", async () => {
  document.body.innerHTML = `<label for="d">Date</label><input id="d" type="date"><label for="l">Long</label><input id="l"><div contenteditable="true" aria-label="Body">old</div>`;
  // jsdom has no contenteditable support of its own.
  const editor = document.querySelector("div")!;
  Object.defineProperty(editor, "isContentEditable", { get: () => true });
  const date = record(document.getElementById("d")!);
  expect(await fill("Date", "2027-01-02", { typing: true })).toMatchObject({ verified: { value: "2027-01-02", matches: true, typed: false, typedReason: "type" } });
  expect(date).toEqual(["input:insertReplacementText/2027-01-02", "change"]);
  const long = "x".repeat(201);
  expect(await fill("Long", long, { typing: true })).toMatchObject({ verified: { matches: true, typed: false, typedReason: "length" } });
  expect(await fill("Long", "y".repeat(200), { typing: true })).toMatchObject({ verified: { matches: true, typed: true } });
  (document as any).execCommand = (_command: string, _ui: boolean, value: string) => { editor.textContent = value; return true; };
  try {
    expect(await fill("Body", "hello", { typing: true })).toMatchObject({ verified: { matches: true, typed: false, typedReason: "editor" } });
  } finally { delete (document as any).execCommand; }
});

it("reports an unknown outcome when the page replaces the field while it is being typed", async () => {
  document.body.innerHTML = `<label for="q">Search</label><input id="q">`;
  const input = document.getElementById("q") as HTMLInputElement;
  input.addEventListener("input", () => { if (input.value === "a") document.body.innerHTML = `<label for="q">Search</label><input id="q">`; });
  await expect(fill("Search", "abc", { typing: true })).rejects.toMatchObject({ code: "EXECUTION_UNKNOWN" });
});

it("goes on typing while the field's own row answers each key (a counter, a hint)", async () => {
  document.body.innerHTML = `<ul><li><label for="t">Title</label><input id="t"><span id="count">0/100</span></li><li><label for="o">Other</label><input id="o"></li></ul>`;
  const input = document.getElementById("t") as HTMLInputElement;
  input.addEventListener("input", () => { document.getElementById("count")!.textContent = `${input.value.length}/100`; });
  expect(await fill("Title", "abc", { typing: true })).toMatchObject({ executed: true, verified: { value: "abc", matches: true, typed: true } });
  expect(document.getElementById("count")!.textContent).toBe("3/100");
});

it("gives each key the numbers a keyboard gives it, for pages that filter keys by them", async () => {
  document.body.innerHTML = `<label for="n">Amount</label><input id="n"><label for="s">Note</label><input id="s">`;
  const amount = document.getElementById("n") as HTMLInputElement;
  // The usual digits-only field: keypress by charCode, keydown by keyCode.
  amount.addEventListener("keypress", (event) => { if (event.charCode < 48 || event.charCode > 57) event.preventDefault(); });
  amount.addEventListener("keydown", (event) => { if (event.keyCode === 0 || event.which === 0) event.preventDefault(); });
  expect(await fill("Amount", "12a3", { typing: true })).toMatchObject({ verified: { value: "123", matches: false, typed: true } });
  const note = document.getElementById("s") as HTMLInputElement, keys: [string, string, number, number, number, boolean][] = [];
  for (const type of ["keydown", "keypress", "keyup"]) note.addEventListener(type, (event) => { const e = event as KeyboardEvent; keys.push([e.type, e.key, e.keyCode, e.which, e.charCode, e.shiftKey]); });
  await fill("Note", "aZ ?", { typing: true });
  expect(keys).toEqual([
    ["keydown", "a", 65, 65, 0, false], ["keypress", "a", 97, 97, 97, false], ["keyup", "a", 65, 65, 0, false],
    ["keydown", "Z", 90, 90, 0, true], ["keypress", "Z", 90, 90, 90, true], ["keyup", "Z", 90, 90, 0, true],
    ["keydown", " ", 32, 32, 0, false], ["keypress", " ", 32, 32, 32, false], ["keyup", " ", 32, 32, 0, false],
    ["keydown", "?", 191, 191, 0, true], ["keypress", "?", 63, 63, 63, true], ["keyup", "?", 191, 191, 0, true],
  ]);
  // `code` names the same key the numbers do, for pages that filter by it.
  const codes: string[] = [];
  note.addEventListener("keydown", (event) => { codes.push((event as KeyboardEvent).code); });
  await fill("Note", "a1.!?", { typing: true });
  expect(codes).toEqual(["KeyA", "Digit1", "Period", "Digit1", "Slash"]);
});

it("sends the owed change before a key pressed on another element, on a page that gets no blur", async () => {
  document.body.innerHTML = `<label for="q">Search</label><input id="q"><button>Go</button>`;
  const input = document.getElementById("q") as HTMLInputElement, button = document.querySelector("button")!;
  const order: string[] = [];
  input.addEventListener("change", () => order.push("change"));
  button.addEventListener("keydown", () => order.push("keydown"));
  button.addEventListener("click", () => order.push("click"));
  // A document that is not focused (the side panel is) fires no blur when focus moves inside it.
  const swallow = (event: Event) => event.stopImmediatePropagation();
  window.addEventListener("blur", swallow, true);
  try {
    await fill("Search", "ab", { typing: true });
    await runAction("press", { ref: refOf("Go"), key: "Enter", generation: 1, waitFor: { text: "Go", timeoutMs: 1 } });
  } finally { window.removeEventListener("blur", swallow, true); }
  expect(order[0]).toBe("change");
  expect(order.filter((event) => event === "change")).toHaveLength(1);
  expect(order).toContain("keydown");
});
