import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bridgeUnavailable, errorName, friendlyError, pageError } from "../src/sidepanel/error-text";
import { ERROR_CODES } from "../src/protocol/errors";

// Each sample is the exact text the Bridge or the extension produces; if a source string changes, the mapping must follow.
const samples: Array<[string, string, string]> = [
  ["../bridge/src/runtime/agent/mod.rs", "Harness version check failed. Check the executable and working directory.", "실행 파일과 작업 폴더"],
  ["../bridge/src/runtime/agent/run.rs", "OMP must support ACP v1 and session/load", "하네스 버전"],
  ["../bridge/src/runtime/http.rs", "OpenCode v1 is no longer supported. Upgrade to OpenCode v2.2 or newer.", "OpenCode v1은 지원이 종료되었습니다"],
  ["../bridge/src/runtime/agent/run.rs", "No configured models available in this harness", "모델과 인증"],
  ["../bridge/src/runtime/agent/run.rs", "Stale harness connection. Reconnect before continuing.", "다시 연결"],
  ["../bridge/src/runtime/agent/run.rs", "The session's browser MCP connection has closed. Reconnect.", "브라우저 도구"],
  ["../bridge/src/runtime/agent/catalog.rs", "Choose an available model", "모델을 다시 선택"],
  ["../bridge/src/runtime/agent/catalog.rs", "Choose a thinking level supported by this model", "추론 단계"],
  ["../bridge/src/runtime/mod.rs", "Stop the managed harness in extension Options before changing its profile", "하네스를 중지"],
  ["../bridge/src/runtime/mod.rs", "OpenCode HTTP and browser MCP did not become ready within 60 seconds. Check the executable/version, port, WSL localhost forwarding, directory, and environment.", "60초 안에 준비되지 않았습니다"],
  ["../bridge/src/runtime/mod.rs", "Cannot launch OpenCode; check the executable, working directory, and environment", "OpenCode를 실행하지 못했습니다"],
  ["../bridge/src/runtime/http.rs", "OpenCode HTTP is available but browser MCP is not connected; inspect WSL interop and the Bridge executable", "브라우저 MCP가 연결되지 않았습니다"],
  ["../bridge/src/runtime/http.rs", "OpenCode HTTP is available but browser MCP initialization did not finish", "브라우저 MCP 준비가 끝나지 않았습니다"],
  ["../bridge/src/runtime/mod.rs", "The managed runtime needs its browser MCP configuration refreshed (Bridge endpoint or owned WSL keeper). Stop this profile in Options, then start it again. The existing runtime was left running.", "서버를 중지한 뒤 다시 연결하세요"],
  ["../bridge/src/runtime/mod.rs", "Another operation is already managing this profile; wait for it to finish", "다른 작업이 이 실행 환경을 처리하는 중입니다"],
  ["../bridge/src/runtime/mod.rs", "The requested OpenCode port is already occupied; select another port or an external profile", "다른 프로그램이 사용하고 있습니다"],
  ["../bridge/src/runtime/mod.rs", "Stop the managed runtime before editing its profile", "서버를 중지하세요"],
  ["../bridge/src/runtime/mod.rs", "Unknown runtime profile", "실행 환경을 찾을 수 없습니다"],
  ["src/background/bridge-connection.ts", "Bridge is not connected", "Bridge에 연결되어 있지 않습니다"],
  ["src/background/bridge-connection.ts", "Bridge connection closed", "Bridge에 연결되어 있지 않습니다"],
];

it.each(samples)("explains %s text %j in Korean and keeps the original", (file, message, korean) => {
  expect(readFileSync(join(__dirname, "..", file), "utf8")).toContain(message);
  const shown = friendlyError(message);
  expect(shown.text).toContain(korean);
  expect(shown.original).toBe(message);
});

it("explains a Bridge request timeout for any method", () => {
  expect(readFileSync(join(__dirname, "..", "src/background/bridge-connection.ts"), "utf8")).toContain("`Bridge did not answer ${method}`");
  expect(friendlyError("Bridge did not answer runtime.ensure")).toEqual({ text: "Bridge가 제한 시간 안에 응답하지 않았습니다. 잠시 후 다시 시도하세요.", original: "Bridge did not answer runtime.ensure" });
});

it("explains browser network failures toward OpenCode", () => {
  expect(friendlyError("Failed to fetch").text).toContain("OpenCode 서버에 연결할 수 없습니다");
  expect(friendlyError("signal timed out").text).toContain("제한 시간");
});

it("leaves messages without a known cause unchanged", () => {
  expect(friendlyError("이미 한국어로 된 안내")).toEqual({ text: "이미 한국어로 된 안내" });
  expect(friendlyError("provider quota exceeded")).toEqual({ text: "provider quota exceeded" });
});

it("recognizes the lost-Bridge errors that a reconnect makes stale", () => {
  const source = readFileSync(join(__dirname, "..", "src/background/bridge-connection.ts"), "utf8");
  for (const message of ["Bridge connection closed", "Bridge is not connected"]) { expect(source).toContain(`"${message}"`); expect(bridgeUnavailable(message)).toBe(true); }
  expect(bridgeUnavailable("Bridge did not answer runtime.ensure")).toBe(true);
  expect(bridgeUnavailable("OpenCode HTTP 400: rejected")).toBe(false);
  expect(bridgeUnavailable("Bridge returned an error without details")).toBe(false);
});

describe("classification by protocol code", () => {
  it("explains a lost Bridge or a timeout by code even if the English text changes", () => {
    expect(friendlyError("The bridge link went away", "BROWSER_DISCONNECTED")).toEqual({ text: friendlyError("Bridge is not connected").text, original: "The bridge link went away" });
    expect(friendlyError("No reply for runtime.ensure", "TIMEOUT")).toEqual({ text: friendlyError("Bridge did not answer runtime.ensure").text, original: "No reply for runtime.ensure" });
    expect(friendlyError("Pairing was rejected", "AUTH_FAILED").text).toContain("다시 페어링하세요");
    expect(bridgeUnavailable("The bridge link went away", "BROWSER_DISCONNECTED")).toBe(true);
    expect(bridgeUnavailable("No reply for runtime.ensure", "TIMEOUT")).toBe(true);
  });
  it("trusts the code over text that only looks like a lost Bridge", () => {
    expect(bridgeUnavailable("Bridge is not connected", "INVALID_PARAMS")).toBe(false);
    expect(friendlyError("Bridge is not connected to the profile store", "INTERNAL")).toEqual({ text: "Bridge is not connected to the profile store" });
  });
  it("still reads the text of runtime failures, whose codes are generic", () => {
    expect(friendlyError("Cannot launch OpenCode; check the executable, working directory, and environment", "INTERNAL").text).toContain("OpenCode를 실행하지 못했습니다");
    expect(friendlyError("Unknown runtime profile", "INVALID_PARAMS").text).toContain("실행 환경을 찾을 수 없습니다");
    expect(friendlyError("Bridge returned an error without details", "INTERNAL").text).toContain("오류 내용을 보내지 않았습니다");
  });
  it("keeps the message rules for errors without a code", () => {
    expect(friendlyError("Failed to fetch").text).toContain("OpenCode 서버에 연결할 수 없습니다");
    expect(bridgeUnavailable("Bridge connection closed")).toBe(true);
  });
});

// The Bridge appends the last failed readiness check to a start failure. A known cause is explained
// by its own rule; an unknown one keeps the general explanation. The original text is kept either way.
it("explains a start failure by its last check when that cause is known", () => {
  const base = "OpenCode HTTP and browser MCP did not become ready within 60 seconds. Check the executable/version, port, WSL localhost forwarding, directory, and environment.";
  const mcp = base + " Last check: OpenCode HTTP is available but browser MCP is not connected; inspect WSL interop and the Bridge executable.";
  expect(friendlyError(mcp).text).toContain("브라우저 MCP가 연결되지 않았습니다");
  expect(friendlyError(mcp).original).toBe(mcp);
  expect(friendlyError(base + " Last check: OpenCode v1 is no longer supported. Upgrade to OpenCode v2.2 or newer.").text).toContain("OpenCode v1은 지원이 종료되었습니다");
  expect(friendlyError(base + " Last check: Only OpenCode v2 or newer is supported.").text).toContain("OpenCode v2+ API를 찾지 못했습니다");
  const other = base + " Last check: OpenCode reported a state this version does not know.";
  expect(friendlyError(other).text).toContain("60초 안에 준비되지 않았습니다");
  expect(friendlyError(other).original).toBe(other);
});

it("explains the limit of side-by-side browser requests", () => {
  expect(friendlyError("4 browser requests are already running. Wait for one to finish or stop it.").text).toContain("최대 개수");
  expect(friendlyError("Another user request owns the browser. Wait for it to finish or stop it.").text).toContain("동시 작업");
});

// The source text (with its placeholders), the text as it arrives, and what the person reads.
const pageSamples: Array<[string, string, string, string]> = [
  ["../bridge/src/server/router/find.rs", 'No enabled element {} \\"{}\\" was found and nothing ran.', 'No enabled element that this tool can act on is named "내려받기" was found and nothing ran. Use a ref from browser_snapshot.', "‘내려받기’ 항목을 찾지 못했습니다."],
  ["../bridge/src/server/router/find.rs", '{} elements are named \\"{}\\" and nothing ran.', '3 elements are named "수정" and nothing ran. Pass the ref of the one you mean from details.candidates.', "이름이 ‘수정’인 항목이 여러 개라 고르지 못했습니다."],
  ["../bridge/src/server/router/find.rs", 'No element is named exactly \\"{}\\" and {} contain it', 'No element is named exactly "저장" and 2 contain it; nothing ran.', "이름이 ‘저장’과 꼭 같은 항목은 없고 비슷한 항목만 있습니다."],
  ["src/content/wait.ts", "Condition not met within ${timeout} ms.", "Condition not met within 5000 ms.", "기다린 내용이 화면에 나타나지 않았습니다."],
  ["src/content/actions.ts", "The field is read-only.", "The field is read-only.", "읽기 전용이라 입력할 수 없습니다."],
  ["src/content/actions.ts", "The requested option is disabled.", "The requested option is disabled.", "지금은 고를 수 없는 항목입니다."],
];
it.each(pageSamples)("says what %s means for the page: %j", (file, source, message, korean) => {
  expect(readFileSync(join(__dirname, "..", file), "utf8")).toContain(source);
  expect(pageError(message, "ELEMENT_NOT_FOUND")).toBe(korean);
});

it("has a Korean name and sentence for every protocol error code", () => {
  for (const code of ERROR_CODES) {
    expect(errorName(code), code).toMatch(/[가-힣]/);
    expect(pageError("Some English text for the agent.", code), code).toMatch(/[가-힣].*[.]$/);
  }
  expect(errorName("검증 불일치")).toBe("검증 불일치");
});

it("keeps a message written for the person, and an unknown one as it came", () => {
  expect(pageError("현재 화면을 확인할 수 없습니다.", "FRAME_UNAVAILABLE")).toBe("현재 화면을 확인할 수 없습니다.");
  expect(pageError("Something new")).toBe("Something new");
  expect(pageError('This request has no attachment named "보고서.xlsx".', "INVALID_PARAMS")).toBe("도구를 맞지 않는 값으로 불렀습니다.");
});
