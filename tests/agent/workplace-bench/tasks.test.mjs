import test from "node:test";
import assert from "node:assert/strict";
import { WORKPLACE_TASKS } from "./tasks.mjs";

const fixtureUrl = "http://127.0.0.1:8790";

test("workplace benchmark defines 20 unique deterministic tasks with prompts and graders", () => {
  assert.equal(WORKPLACE_TASKS.length, 20);
  const ids = new Set(WORKPLACE_TASKS.map(t => t.id));
  assert.equal(ids.size, 20);
  for (const task of WORKPLACE_TASKS) {
    assert.ok(task.startPage.startsWith("workplace/"), task.id);
    const prompt = task.prompt({ fixtureUrl, tabId: 11 });
    assert.ok(prompt.includes("tabId=11"), task.id);
    assert.ok(prompt.includes(fixtureUrl), task.id);
    // Empty fixture log and empty answer must fail every task
    const failed = task.score({ fixtureLog: { events: [] }, finalText: "" });
    assert.equal(Object.values(failed.checks).every(Boolean), false, `${task.id} should fail on empty output`);
  }
});

test("workplace graders pass on exact expected outcomes", () => {
  const byId = Object.fromEntries(WORKPLACE_TASKS.map(t => [t.id, t]));
  const pass = (id, fixtureLog, finalText = "") =>
    assert.equal(Object.values(byId[id].score({ fixtureLog, finalText }).checks).every(Boolean), true, id);

  pass("wp-01", { events: [{ type: "workplace", id: "WP-1001", body: { kind: "approval", ticket: "TKT-01" } }] }, "완료 ID: WP-1001");
  pass("wp-03", { events: [{ type: "workplace", id: "WP-1002", body: { kind: "approval", dept: "재무기획팀" } }] });
  pass("wp-04", { events: [{ type: "workplace", id: "WP-1003", body: { kind: "approval", body: "1차 검토 완료\n특이사항 없음" } }] });
  pass("wp-06", { events: [] }, "마지막 항목 EXP-012 금액 120,000원");
  pass("wp-07", { events: [] }, "긴급승인대상 코드는 CODE-7788입니다.");
  pass("wp-15", { events: [{ type: "workplace", id: "WP-1004", body: { kind: "policy", autoNotify: true, tier: "priority", cycle: "monthly" } }] });
  pass("wp-20", { events: [{ type: "workplace", id: "WP-1020", body: { kind: "approval", dept: "플랫폼개발팀", date: "2026-12-31", time: "09:00", ticket: "TKT-20", body: "최종 경비 정산 완료" } }] }, "완료: WP-1020");
});
