// @vitest-environment jsdom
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
