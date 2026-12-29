// @vitest-environment jsdom
import fields from "../../tests/fixtures/field-sensitivity.json";
import { describe, expect, it } from "vitest";
import {
  buildPlaybookDraftFromEvents,
  captureElementDescriptor,
  createRecorderSession,
  isSensitiveField,
} from "../src/content/recorder";

describe("semantic demonstration recorder", () => {
  it("captures semantic role, accessible name, and row context for clicks", () => {
    document.body.innerHTML = `
      <table>
        <tr data-id="row-42">
          <td>출장비 정산 #42</td>
          <td><button type="button">상세 보기</button></td>
        </tr>
      </table>
    `;
    const btn = document.querySelector("button")!;
    const desc = captureElementDescriptor(btn);
    expect(desc.role).toBe("button");
    expect(desc.name).toBe("상세 보기");
    expect(desc.context).toContain("출장비 정산 #42");
  });

  it("masks password and OTP inputs and never stores raw secret values", () => {
    document.body.innerHTML = `
      <form>
        <label for="pw">비밀번호</label>
        <input id="pw" type="password" value="SuperSecret123!" />
        <label for="otp">인증번호</label>
        <input id="otp" type="text" autocomplete="one-time-code" value="482910" />
        <label for="title">제목</label>
        <input id="title" type="text" value="주간 보고서" />
      </form>
    `;
    const pw = document.getElementById("pw") as HTMLInputElement;
    const otp = document.getElementById("otp") as HTMLInputElement;
    const title = document.getElementById("title") as HTMLInputElement;

    expect(isSensitiveField(pw)).toBe(true);
    expect(isSensitiveField(otp)).toBe(true);
    expect(isSensitiveField(title)).toBe(false);

    const session = createRecorderSession("https://portal.example.com/forms/new");
    session.recordInput(pw);
    session.recordInput(otp);
    session.recordInput(title);

    const events = session.events();
    expect(events).toHaveLength(3);
    expect(events[0]!.sensitive).toBe(true);
    expect(events[0]!.value).toBe("");
    expect(JSON.stringify(events)).not.toContain("SuperSecret123!");
    expect(JSON.stringify(events)).not.toContain("482910");
    expect(events[2]!.sensitive).toBe(false);
    expect(events[2]!.value).toBe("주간 보고서");
  });

  it("coalesces consecutive edits on the same field and extracts {{variable}} placeholders", () => {
    document.body.innerHTML = `
      <form>
        <label for="dept">부서명</label>
        <input id="dept" type="text" value="개발" />
        <label for="cat">분류</label>
        <select id="cat"><option value="a">일반</option><option value="b" selected>긴급</option></select>
        <button type="submit">제출</button>
      </form>
    `;
    const dept = document.getElementById("dept") as HTMLInputElement;
    const cat = document.getElementById("cat") as HTMLSelectElement;
    const btn = document.querySelector("button")!;

    const session = createRecorderSession("https://erp.example.com/expense?tab=draft");
    session.recordInput(dept);
    dept.value = "플랫폼개발팀";
    session.recordInput(dept);
    session.recordSelect(cat);
    session.recordClick(btn);

    const draft = buildPlaybookDraftFromEvents("경비 신청", session.events());
    expect(draft.startUrl).toBe("https://erp.example.com/expense");
    expect(draft.urlPatterns).toEqual(["https://erp.example.com/expense*"]);
    expect(draft.steps).toHaveLength(3);
    expect(draft.steps[0]!.tool).toBe("fill");
    expect(draft.steps[0]!.find).toBe("부서명");
    expect(draft.steps[0]!.text).toBe("{{부서명}}");
    expect(draft.variables).toEqual([
      expect.objectContaining({ name: "부서명", defaultValue: "플랫폼개발팀", sensitive: false }),
    ]);
    expect(draft.steps[1]!.tool).toBe("select");
    expect(draft.steps[1]!.option).toBe("긴급");
    expect(draft.steps[2]!.tool).toBe("click");
    expect(draft.steps[2]!.find).toBe("제출");
    expect(draft.steps[2]!.highRisk).toBe(true);
  });

  it("never leaks editable secret values into ev.name and detects multi-token autocomplete", () => {
    document.body.innerHTML = `
      <form>
        <input id="card" type="text" autocomplete="billing cc-number" value="4111-1111" />
        <textarea id="api_token" placeholder="API Token">sk-live-secret-999</textarea>
      </form>
    `;
    const card = document.getElementById("card") as HTMLInputElement;
    const token = document.getElementById("api_token") as HTMLTextAreaElement;
    expect(isSensitiveField(card)).toBe(true);
    expect(isSensitiveField(token)).toBe(true);

    const desc = captureElementDescriptor(token);
    expect(desc.name).toBe("API Token");
    expect(desc.name).not.toContain("sk-live-secret-999");

    const session = createRecorderSession("https://app.example.com/settings");
    session.recordInput(card);
    session.recordInput(token);
    expect(JSON.stringify(session.events())).not.toContain("4111-1111");
    expect(JSON.stringify(session.events())).not.toContain("sk-live-secret-999");
  });
});

it("keeps same-tick edits in distinct rows separate and emits the final edit before Enter", async () => {
  const { attachDomRecorder } = await import("../src/content/recorder");
  document.body.innerHTML = '<ul><li>First<input aria-label="Quantity"></li><li>Second<input aria-label="Quantity"></li></ul>';
  const fields = document.querySelectorAll("input");
  const session = createRecorderSession("https://fixture.test/");
  for (const [i, field] of [...fields].entries()) {
    field.value = String(i);
    session.recordInput(field);
  }
  expect(session.events().map(e => e.value)).toEqual(["0", "1"]);
  const events: ReturnType<typeof session.events> = [];
  const stop = attachDomRecorder(window, event => events.push(event));
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const field = fields[0]!;
    field.dispatchEvent(new Event("change", { bubbles: true }));
    field.value = "revised";
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "x", bubbles: true }));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(events.map(e => e.kind)).toEqual(["fill", "fill", "press"]);
    expect(events[1]?.value).toBe("revised");
  } finally { stop(); vi.useRealTimers(); }
});

it("records composed clicks, selections and navigation and stops with the session", async () => {
  const { attachDomRecorder } = await import("../src/content/recorder");
  document.body.innerHTML = '<div></div><select aria-label="City"><option>Busan</option></select><input type="checkbox" aria-label="Done"><textarea aria-label="Note">note</textarea>';
  const host = document.querySelector("div")!;
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = "<button><span>Details</span></button>";
  const session = createRecorderSession("https://fixture.test/");
  const events: ReturnType<typeof session.events> = [];
  const stop = attachDomRecorder(window, event => events.push(event));
  const button = shadow.querySelector("span")!;
  const check = document.querySelector("input")!;
  const select = document.querySelector("select")!;
  const area = document.querySelector("textarea")!;
  button.click();
  check.click();
  select.click(); select.dispatchEvent(new Event("change"));
  area.click(); area.dispatchEvent(new Event("change"));
  Object.defineProperty(host, "isContentEditable", { value: true });
  host.setAttribute("aria-label", "Comment");
  host.textContent = "annotation";
  host.dispatchEvent(new Event("blur"));
  stop();
  button.click();
  expect(events.map(e => e.kind)).toEqual(["click", "select", "select", "fill", "fill"]);
  expect(events[0]?.name).toBe("Details");
  expect(events[1]?.checked).toBe(true);
  expect(events[2]?.option).toBe("Busan");
  session.recordNavigate("https://fixture.test/");
  session.recordNavigate("https://fixture.test/next?q=test#jump");
  session.recordKey("x", area);
  session.recordKey("Tab", area);
  session.recordKey("Escape");
  session.recordSelect(check);
  session.recordSelect(select);
  const draft = buildPlaybookDraftFromEvents("", [...session.events(), ...events]);
  expect(draft.startUrl).toBe("https://fixture.test/next");
  expect(draft.markdown).toContain("Busan");
  expect(draft.steps.map(s => s.tool).slice(0, 3)).toEqual(["navigate", "press", "press"]);
  session.clear();
  expect(session.events()).toHaveLength(0);
});

it("retains whole recorded inputs within the byte budget and asks again for oversized values", () => {
  document.body.innerHTML = '<textarea aria-label="상품 수량과 품목을 확인하기 위한 아주 긴 한국어 이름입니다"></textarea>';
  const session = createRecorderSession("https://fixture.test/");
  const input = document.querySelector("textarea")!;
  input.value = "x".repeat(600);
  session.recordInput(input);
  session.recordKey("Enter", input);
  input.value = "한".repeat(400);
  session.recordInput(input);
  const draft = buildPlaybookDraftFromEvents("", session.events());
  expect(draft.variables[0]?.defaultValue).toHaveLength(600);
  expect(draft.variables[1]).toMatchObject({ defaultValue: "", required: true });
  expect(draft.variables[0]?.name).not.toBe(draft.variables[1]?.name);
  expect(draft.variables.every(v => new TextEncoder().encode(v.name).length <= 64)).toBe(true);
});

it("retains the beginning of a long recording and marks the overflow explicitly", () => {
  const session = createRecorderSession("https://fixture.test");
  for (let i = 1; i <= 201; i++) session.recordNavigate("https://fixture.test/row/" + i);
  expect(session.events()).toHaveLength(200);
  expect(session.events()[0]?.url).toBe("https://fixture.test/row/1");
  expect(session.overflowed()).toBe(true);
  session.clear();
  expect(session.overflowed()).toBe(false);
});

describe("sensitive field boundaries", () => {
  for (const name of fields.ordinary) {
    it("records an ordinary " + name + " default", () => {
      const el = document.createElement("input");
      el.setAttribute("aria-label",name);
      el.value="test-only";
      document.body.replaceChildren(el);
      expect(isSensitiveField(el)).toBe(false);
      const session=createRecorderSession("https://site.test/");
      session.recordInput(el);
      const pb=buildPlaybookDraftFromEvents("example",session.events());
      expect(pb.variables[0]).toMatchObject({sensitive:false,defaultValue:"test-only"});
    });
  }
  it.each(fields.protected)("does not persist %s", name=>{
    const el=document.createElement("input");
    el.setAttribute("aria-label",name);
    el.value="test-only";
    document.body.replaceChildren(el);
    const session=createRecorderSession("https://site.test/");
    session.recordInput(el);
    expect(session.events()[0]).toMatchObject({sensitive:true,value:""});
    expect(JSON.stringify(buildPlaybookDraftFromEvents("example",session.events()))).not.toContain("test-only");
  });
});

it("flushes only an edited field still awaiting change at stop and protects its value",async()=>{
  const {attachDomRecorder}=await import("../src/content/recorder");
  document.body.innerHTML='<input value="initial" aria-label="Shipping address">';
  const el=document.querySelector("input")!;
  const emit=vi.fn();
  expect(attachDomRecorder(window,emit)()).toBeUndefined();
  const finish=attachDomRecorder(window,emit);
  el.value="final";
  el.dispatchEvent(new InputEvent("input",{bubbles:true}));
  expect(emit).not.toHaveBeenCalled();
  expect(finish()).toMatchObject({kind:"fill",value:"final",sensitive:false});
  expect(finish()).toBeUndefined();
  const flush=attachDomRecorder(window,emit);
  el.value="fixture";
  el.dispatchEvent(new InputEvent("input",{bubbles:true}));
  el.autocomplete="one-time-code";
  expect(flush()).toMatchObject({kind:"fill",value:"",sensitive:true});
  const commit=attachDomRecorder(window,emit);
  el.dispatchEvent(new InputEvent("input",{bubbles:true}));
  el.dispatchEvent(new Event("change",{bubbles:true}));
  expect(commit()).toBeUndefined();
  expect(emit).toHaveBeenCalledTimes(1);
});
