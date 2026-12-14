import { describe, expect, it } from "vitest";
import { parseA2uiBlock } from "../src/sidepanel/a2ui/parser";
import { safeV09Catalog } from "../src/sidepanel/a2ui/catalog";
import { initialWorkbench, sameMessage, workbenchReducer, type WorkbenchState } from "../src/sidepanel/workbench-state";

describe("P1-D: A2UI parser & catalog hardening", () => {
  it("sanitizes updateComponents exactly once so IDs are not duplicated with _2 suffixes", () => {
    const raw = [
      JSON.stringify({
        version: "1.0",
        createSurface: {
          surfaceId: "dash",
          root: "main_col",
        },
      }),
      JSON.stringify({
        version: "1.0",
        updateComponents: {
          surfaceId: "dash",
          components: [
            { id: "main_col", component: "Column", children: ["stat_1"] },
            { id: "stat_1", component: "StatCard", label: "Count", value: "42" },
          ],
        },
      }),
    ].join("\n");

    const parsed = parseA2uiBlock(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const uc = parsed.messages.find(m => "updateComponents" in (m as Record<string, unknown>)) as
      | { updateComponents: { components: Array<{ id: string; component: string; children?: string[] }> } }
      | undefined;
    expect(uc).toBeDefined();
    const ids = uc!.updateComponents.components.map(c => c.id);
    expect(ids).toContain("root");
    expect(ids).toContain("stat_1");
    expect(ids).not.toContain("stat_1_2");
    expect(ids).not.toContain("main_col_2");
  });

  it("merges duplicate v0.9 createSurface dataModel via updateDataModel instead of attaching to createSurface", () => {
    const raw = [
      JSON.stringify({
        version: "v0.9",
        createSurface: {
          surfaceId: "s1",
          catalogId: safeV09Catalog.id,
          dataModel: { first: "A" },
        },
      }),
      JSON.stringify({
        version: "v0.9",
        createSurface: {
          surfaceId: "s1",
          catalogId: safeV09Catalog.id,
          dataModel: { second: "B" },
        },
      }),
    ].join("\n");

    const parsed = parseA2uiBlock(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const csMsgs = parsed.messages.filter(m => "createSurface" in (m as Record<string, unknown>));
    expect(csMsgs).toHaveLength(1);
    expect((csMsgs[0] as unknown as { createSurface: Record<string, unknown> }).createSurface.dataModel).toBeUndefined();
    const udMsgs = parsed.messages.filter(m => "updateDataModel" in (m as Record<string, unknown>));
    const lastUd = udMsgs.at(-1) as unknown as { updateDataModel: { value: Record<string, unknown> } };
    expect(lastUd.updateDataModel.value).toEqual({ first: "A", second: "B" });
  });

  it("replaces v0.9 Modal with hardened PanelModal custom element", () => {
    const modal = safeV09Catalog.components.get("Modal") as unknown as { tagName?: string } | undefined;
    expect(modal).toBeDefined();
    expect(modal?.tagName).toBe("agent-browser-a2ui-modal-v09");
  });
});

describe("P1-D: workbench-state resilience & sameMessage", () => {
  it("handles missing parts array in messages and older-messages actions", () => {
    const s1 = workbenchReducer(initialWorkbench, {
      type: "messages",
      sessionID: "ses_1",
      messages: [{ info: { id: "m1", role: "user" } }],
    });
    expect(s1.messages.ses_1?.[0]?.parts).toEqual([]);

    const s2 = workbenchReducer(s1, {
      type: "older-messages",
      sessionID: "ses_1",
      messages: [{ info: { id: "m0", role: "user" } }],
      cursor: null,
    });
    expect(s2.messages.ses_1?.[0]?.parts).toEqual([]);
  });

  it("guards malformed status/idle/question events and clears compaction on session.status idle", () => {
    let state: WorkbenchState = {
      ...initialWorkbench,
      compactions: { ses_1: { status: "running", text: "working" } },
    };
    // Malformed events without string IDs should be ignored without creating 'undefined' keys.
    state = workbenchReducer(state, { type: "event", event: { type: "session.status", properties: {} } });
    state = workbenchReducer(state, { type: "event", event: { type: "session.idle", properties: {} } });
    state = workbenchReducer(state, { type: "event", event: { type: "question.asked", properties: { sessionID: "ses_1" } } });
    expect("undefined" in state.statuses).toBe(false);
    expect(state.questions).toHaveLength(0);

    // session.status idle clears running compaction.
    state = workbenchReducer(state, {
      type: "event",
      event: { type: "session.status", properties: { sessionID: "ses_1", status: { type: "idle" } } },
    });
    expect(state.compactions.ses_1).toBeUndefined();
    expect(state.statuses.ses_1).toEqual({ type: "idle" });
  });

  it("sameMessage compares deeply without mutating and honors ignoreParentID", () => {
    const held = {
      info: { id: "m1", role: "assistant", parentID: "p1", time: { completed: 100 } },
      parts: [{ id: "pt1", type: "file", url: "data:image/png;base64," + "A".repeat(10_000) }],
    };
    const sameDiffParent = {
      info: { id: "m1", role: "assistant", parentID: "p2", time: { completed: 100 } },
      parts: [{ id: "pt1", type: "file", url: "data:image/png;base64," + "A".repeat(10_000) }],
    };
    expect(sameMessage(held, sameDiffParent)).toBe(false);
    expect(sameMessage(held, sameDiffParent, { ignoreParentID: true })).toBe(true);
    const modified = {
      ...sameDiffParent,
      parts: [{ id: "pt1", type: "file", url: "data:image/png;base64," + "B".repeat(10_000) }],
    };
    expect(sameMessage(held, modified, { ignoreParentID: true })).toBe(false);
  });
});
