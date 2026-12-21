import { createAgentClient } from "../src/agents/factory";
import { profilePayload } from "../src/options/profile-form";
import { isBrowserConfirmation } from "../src/sidepanel/confirmation-request";

const model = { providerID: "local", modelID: "test", name: "Local", variants: ["low", "high"], image: true };
const info = { profileId: "p1", harness: "pi" as const, instance: "i1", directory: "/work", baseUrl: "" };

test.each(["pi", "omp"] as const)("%s uses the profile instance, never OpenCode HTTP", async (harness) => {
  const rpc = vi.fn(async (method: string, _params: any): Promise<any> => {
    if (method === "agent.catalog") return { models: [model], modes: ["default", "plan"], current: "local/test" };
    if (method === "agent.sessions")
      return [
        { id: "a", title: "Previous" },
        { id: "b", title: "오늘 작업" },
      ];
    if (method === "agent.state") return { sessions: { b: { type: "busy" } }, questions: [], permissions: [] };
    return {};
  });
  const client = createAgentClient({ ...info, harness, rpc });
  expect(client.apiVersion).toBeUndefined();
  expect((await client.getProviderCatalog()).all[0]?.models.test?.variants).toEqual({ low: {}, high: {} });
  expect((await client.listSessions({ search: "오늘" })).sessions).toHaveLength(1);
  expect((await client.getSession("a")).title).toBe("Previous");
  expect((await client.getSessionStatuses()).b?.type).toBe("busy");
  await client.sendPrompt("b", {
    messageID: "msg_1",
    text: "작업",
    requestId: "req_1",
    instructions: [{ key: "agent-browser-request", value: "Browser context" }],
    files: [{ filename: "demo.txt", mime: "text/plain", url: "data:text/plain;base64,SGk=" }],
  });
  expect(rpc).toHaveBeenCalledWith(
    "agent.send",
    expect.objectContaining({
      profileId: "p1",
      instance: "i1",
      sessionId: "b",
      requestId: "req_1",
      messageID: "msg_1",
      instructions: expect.stringContaining("Browser context"),
    }),
  );
  await client.abortSession("b");
  expect(rpc).toHaveBeenCalledWith("agent.cancel", expect.objectContaining({ sessionId: "b" }));
  await expect(client.sendShell("b", { command: "exit" })).rejects.toThrow();
});

test("non HTTP profiles discard stale server fields, reject external and keep harness", () => {
  const form = {
    ...info,
    id: "pi1",
    name: "Pi",
    kind: "wsl",
    distribution: "Linux",
    executable: "/usr/bin/pi",
    port: "5000",
    username: "stale",
    password: "secret",
  };
  expect(profilePayload(form)).toEqual({
    id: "pi1",
    name: "Pi",
    kind: "wsl",
    distribution: "Linux",
    executable: "/usr/bin/pi",
    directory: "/work",
    harness: "pi",
  });
  expect(() => profilePayload({ ...form, kind: "external", baseUrl: "https://example.test" })).toThrow();
});
test("a Bridge question for a specific harness session renders as a one-use browser approval", () => {
  expect(
    isBrowserConfirmation({
      kind: "form",
      sessionID: "ag_session",
      metadata: { kind: "browser-confirmation" },
      fields: [{ key: "confirm", type: "boolean" }],
    }),
  ).toBe(true);
});
it("keeps native browser decisions out of global form matching", async () => {
  const { confirmationHere } = await import("../src/sidepanel/confirmation-request");
  expect(
    confirmationHere(
      {
        kind: "form",
        sessionID: "ag_other",
        metadata: { kind: "browser-confirmation" },
        fields: [{ type: "boolean", key: "confirm" }],
      },
      "/work",
    ),
  ).toBe(false);
});

it("never offers an unverified coordinate input model to a native session", async () => {
  const client = createAgentClient({
    ...info,
    rpc: async (method) => (method === "agent.catalog" ? { models: [model] } : {}),
  });
  expect(client.capabilities.pointerEvidence).toBe(false);
});
it("enables Pi pointer checks only with an explicit Bridge capability", () => {
  const rpc = async () => ({});
  const caps = { pointerEvidence: true };
  const pi = createAgentClient({ ...info, rpc, capabilities: caps });
  const omp = createAgentClient({ ...info, rpc, harness: "omp", capabilities: caps });
  expect(pi.capabilities.pointerEvidence).toBe(true);
  expect(omp.capabilities.pointerEvidence).toBe(false);
});

it("synchronizes native index changes independently of worker liveness", async () => {
  const controller = new AbortController();
  const events: any[] = [];
  const snapshots = [
    { seq: 1, indexRevision: 0, index: [{ id: "one", title: "처음" }], sessions: { one: {} } },
    { seq: 2, indexRevision: 0, sessions: {} },
    { seq: 3, indexRevision: 1, index: [{ id: "one", title: "수정" }, { id: "two" }], sessions: {} },
    { seq: 4, indexRevision: 2, index: [{ id: "two" }], sessions: {} },
  ];
  const client = createAgentClient({
    ...info,
    rpc: async () => {
      const next = snapshots.shift();
      if (!next) controller.abort();
      return { ...next, online: true };
    },
  });
  await client.events(
    (event) => events.push(event),
    () => {},
    controller.signal,
  );
  const actions = events.filter((item) => item.type !== "agent.refresh");
  expect(actions.map((item) => item.type)).toEqual(["session.updated", "session.created", "session.deleted"]);
  expect(actions[0].properties.info.title).toBe("수정");
  expect(actions[2].properties.sessionID).toBe("one");
});
