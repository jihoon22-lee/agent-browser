import { trustedInput, trustedTargetsFor, type DebuggerApi } from "../src/background/trusted-input";

function fakeDebugger() {
  const calls: Array<[string, number, string?, unknown?]> = [];
  let detachListener: ((tabId: number, reason: string) => void) | undefined, eventListener: ((tabId: number, method: string, params: any) => void) | undefined;
  const api: DebuggerApi = {
    attach: async tabId => { calls.push(["attach", tabId]); },
    detach: async tabId => { calls.push(["detach", tabId]); },
    send: async (tabId, method, params) => { calls.push(["send", tabId, method, params]); return (method === "Page.captureScreenshot" ? { data: "AAAA" } : {}) as any; },
    onDetach: listener => { detachListener = listener; return () => {}; },
    onEvent: listener => { eventListener = listener; return () => {}; },
  };
  return { api, calls, detach: (tab: number, reason: string) => detachListener!(tab, reason), event: (tab: number, method: string, params: any) => eventListener!(tab, method, params) };
}
const on = (tabs: number[], operationId = "op-1") => ({ enabled: true, operationTabs: tabs, operationId });

it("never_attaches_when_off", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  expect(await t.ensure(1, { enabled: false, operationTabs: [1] })).toBe(false);
  expect(d.calls).toEqual([]);
});

it("attaches once to an operation tab and enables page events", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  expect(await t.ensure(1, on([1]))).toBe(true);
  expect(await t.ensure(1, on([1]))).toBe(true);
  expect(d.calls.filter(c => c[0] === "attach")).toHaveLength(1);
  expect(d.calls.filter(c => c[2] === "Page.enable")).toHaveLength(1);
});

it("refuses a tab outside this browser's operation", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  expect(await t.ensure(2, on([1]))).toBe(false);
  expect(d.calls).toEqual([]);
});

it("detaches_when_the_operation_ends_or_the_tab_leaves", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  await t.ensure(1, on([1, 2])); await t.ensure(2, on([1, 2]));
  await t.sync(on([2]));
  expect(d.calls.filter(c => c[0] === "detach").map(c => c[1])).toEqual([1]);
  await t.sync({ enabled: true, operationTabs: [], operationId: null });
  expect(d.calls.filter(c => c[0] === "detach").map(c => c[1])).toEqual([1, 2]);
});

it("detaches everything when turned off", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  await t.ensure(1, on([1]));
  await t.sync({ enabled: false, operationTabs: [1], operationId: "op-1" });
  expect(d.calls.filter(c => c[0] === "detach").map(c => c[1])).toEqual([1]);
});

it("user_cancel_falls_back_for_the_rest_of_the_operation", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  await t.ensure(1, on([1]));
  d.detach(1, "canceled_by_user");
  expect(await t.ensure(1, on([1]))).toBe(false);
  expect(t.cancelledReason(1)).toBe("canceled_by_user");
  await t.sync(on([1], "op-2"));
  expect(await t.ensure(1, on([1], "op-2"))).toBe(true);
});

it("reattaches after a non-user detach", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  await t.ensure(1, on([1]));
  d.detach(1, "target_closed");
  expect(await t.ensure(1, on([1]))).toBe(true);
  expect(d.calls.filter(c => c[0] === "attach")).toHaveLength(2);
});

it("accepts an alert, dismisses a confirm and reports each once", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  await t.ensure(1, on([1]));
  await t.click(1, 1, 1); // dialogs are answered during and shortly after an agent input
  d.event(1, "Page.javascriptDialogOpening", { type: "confirm", message: "삭제할까요?" });
  await new Promise(r => setTimeout(r, 0));
  expect(d.calls.find(c => c[2] === "Page.handleJavaScriptDialog")?.[3]).toEqual({ accept: false });
  expect((await t.click(1, 10, 10)).dialog).toEqual({ type: "confirm", message: "삭제할까요?" });
  expect((await t.click(1, 10, 10)).dialog).toBeUndefined();
  d.event(1, "Page.javascriptDialogOpening", { type: "alert", message: "저장됨" });
  await new Promise(r => setTimeout(r, 0));
  expect(d.calls.filter(c => c[2] === "Page.handleJavaScriptDialog").at(-1)?.[3]).toEqual({ accept: true });
});

it("sends a full mouse click and key strokes", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  await t.ensure(1, on([1]));
  await t.click(1, 10, 20);
  expect(d.calls.filter(c => c[2] === "Input.dispatchMouseEvent").map(c => (c[3] as any).type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
  await t.key(1, "Enter");
  const keys = d.calls.filter(c => c[2] === "Input.dispatchKeyEvent").map(c => c[3] as any);
  expect(keys.map(k => k.type)).toEqual(["keyDown", "keyUp"]);
  expect(keys[0]).toMatchObject({ key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  expect(await t.screenshot(1)).toBe("data:image/png;base64,AAAA");
});

describe("review fixes", () => {
  it('marks a failure of the first CDP input call as possibly dispatched', async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    d.api.send = async () => { throw new Error('Input callback lost'); };
    await expect(t.key(1, 'Enter')).rejects.toMatchObject({ dispatched: true });
  });
  it('does not send another CDP step after its operation ends during a pending call', async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    let release!: () => void, inputs = 0;
    d.api.send = async () => { inputs++; if (inputs === 1) await new Promise<void>(resolve => { release = resolve; }); return {} as any; };
    const pending = t.click(1, 1, 1), rejected = expect(pending).rejects.toMatchObject({ dispatched: false });
    await vi.waitFor(()=>expect(typeof release).toBe("function"));
    await t.sync({ enabled: true, operationTabs: [], operationId: null });
    release();
    await rejected;
    expect(inputs).toBe(1);
  });
  it('completes only the release of an already-started key after cancellation', async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    let release!: () => void, inputs = 0, active = true;
    d.api.send = async () => { inputs++; if (inputs === 1) await new Promise<void>(resolve => { release = resolve; }); return {} as any; };
    const pending = t.key(1, 'Enter', [], () => active), released = expect(pending).resolves.toMatchObject({incomplete:true,keysReleased:true});
    await vi.waitFor(()=>expect(typeof release).toBe("function"));
    active = false; release(); await released;
    expect(inputs).toBe(2); // original keyDown, then cleanup keyUp; no second keyDown
  });
  it("detaches when enabling page events fails", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    d.api.send = async (_tab, method) => { if (method === "Page.enable") throw new Error("boom"); return {} as any; };
    expect(await t.ensure(1, on([1]))).toBe(false);
    expect(d.calls.filter(c => c[0] === "detach").map(c => c[1])).toEqual([1]);
    expect(t.isAttached(1)).toBe(false);
  });
  it("attaches once for concurrent requests on one tab", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    const [a, b] = await Promise.all([t.ensure(1, on([1])), t.ensure(1, on([1]))]);
    expect([a, b]).toEqual([true, true]);
    expect(d.calls.filter(c => c[0] === "attach")).toHaveLength(1);
    expect(t.isAttached(1)).toBe(true);
  });
  it("detaches a tab whose operation ended while it was attaching", async () => {
    const d = fakeDebugger(); let release!: () => void;
    const attach = d.api.attach; d.api.attach = async tab => { await new Promise<void>(r => { release = r; }); return attach(tab); };
    const t = trustedInput(d.api);
    const pending = t.ensure(1, on([1]));
    await new Promise(r => setTimeout(r, 0));
    const ended = t.sync({ enabled: true, operationTabs: [], operationId: null });
    release(); await pending; await ended;
    expect(t.isAttached(1)).toBe(false);
    expect(d.calls.filter(c => c[0] === "detach").map(c => c[1])).toEqual([1]);
  });
  it("marks a partly delivered input so it is never repeated", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    let sent = 0; d.api.send = async (_tab, method) => { if (method === "Input.dispatchMouseEvent" && ++sent === 2) return {} as any; if (method === "Input.dispatchMouseEvent" && sent === 3) throw new Error("detached"); return {} as any; };
    await expect(t.click(1, 1, 1)).rejects.toMatchObject({ dispatched: true });
  });
  it("a user cancel keeps every tab of the operation on DOM input", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1, 2]));
    d.detach(1, "canceled_by_user");
    expect(await t.ensure(2, on([1, 2]))).toBe(false);
    expect(t.cancelledReason(2)).toBe("canceled_by_user");
  });
  it("leaves a dialog that opens outside an agent input to the person", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    d.event(1, "Page.javascriptDialogOpening", { type: "confirm", message: "사람의 확인창" });
    await new Promise(r => setTimeout(r, 0));
    expect(d.calls.some(c => c[2] === "Page.handleJavaScriptDialog")).toBe(false);
  });
});

it("hands a held operation's tabs back to the person", async () => {
  const { trustedTargets } = await import("../src/background/trusted-input");
  expect(trustedTargets({ id: "op", clientId: "me", tabs: [1] }, "me", true)).toEqual({ enabled: true, operationTabs: [1], operationId: "op" });
  expect(trustedTargets({ id: "op", clientId: "me", tabs: [1], paused: true }, "me", true).operationTabs).toEqual([]);
  expect(trustedTargets({ id: "op", clientId: "other", tabs: [1] }, "me", true).operationTabs).toEqual([]);
});

describe("pointer modes over the debugger", () => {
  it("double, right and hover send their own mouse events", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    await t.click(1, 1, 1, "double");
    const mouse = () => d.calls.filter(c => c[2] === "Input.dispatchMouseEvent").map(c => c[3] as any);
    expect(mouse().filter(m => m.type === "mousePressed").map(m => m.clickCount)).toEqual([1, 2]);
    d.calls.length = 0;
    await t.click(1, 1, 1, "right");
    expect(mouse().filter(m => m.type === "mousePressed").map(m => m.button)).toEqual(["right"]);
    d.calls.length = 0;
    await t.click(1, 1, 1, "hover");
    expect(mouse().map(m => m.type)).toEqual(["mouseMoved"]);
  });
  it("a double click cut short after the first press is partly delivered", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    let presses = 0; d.api.send = async (_tab, method, params: any) => { if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed" && ++presses === 2) throw new Error("detached"); return {} as any; };
    await expect(t.click(1, 1, 1, "double")).rejects.toMatchObject({ dispatched: true });
  });
});

describe("trusted drag", () => {
  it("presses on the source, moves in steps and releases on the target", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    await t.drag(1, { x: 1, y: 1 }, { x: 9, y: 9 });
    const mouse = d.calls.filter(c => c[2] === "Input.dispatchMouseEvent").map(c => c[3] as any);
    expect(mouse.filter(m => m.type === "mousePressed")).toEqual([expect.objectContaining({ x: 1, y: 1, button: "left" })]);
    const pressedAt = mouse.findIndex(m => m.type === "mousePressed");
    expect(mouse.slice(pressedAt + 1).filter(m => m.type === "mouseMoved" && m.buttons === 1).length).toBeGreaterThanOrEqual(3);
    expect(mouse.at(-1)).toMatchObject({ type: "mouseReleased", x: 9, y: 9 });
  });
  it("a drag cut short after the press is partly delivered", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    let pressed = false; d.api.send = async (_tab, method, params: any) => { if (method !== "Input.dispatchMouseEvent") return {} as any; if (params.type === "mousePressed") pressed = true; else if (pressed) throw new Error("detached"); return {} as any; };
    await expect(t.drag(1, { x: 1, y: 1 }, { x: 9, y: 9 })).rejects.toMatchObject({ dispatched: true });
  });
});

describe("trusted key combinations", () => {
  it("holds the modifiers around a letter", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    await t.key(1, "a", ["Control"]);
    const keys = d.calls.filter(c => c[2] === "Input.dispatchKeyEvent").map(c => c[3] as any);
    expect(keys.map(k => `${k.type} ${k.key} ${k.modifiers ?? 0}`)).toEqual(["keyDown Control 2", "keyDown a 2", "keyUp a 2", "keyUp Control 0"]);
    expect(keys[1]).toMatchObject({ code: "KeyA", windowsVirtualKeyCode: 65 });
    expect(keys[1].text).toBeUndefined();
  });
  it("types the character only when Shift is the sole modifier, and knows the editing keys", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    await t.key(1, "b", ["Shift"]);
    await t.key(1, "Delete");
    await t.key(1, "z", ["Control", "Shift"]);
    const downs = d.calls.filter(c => c[2] === "Input.dispatchKeyEvent").map(c => c[3] as any).filter(k => k.type === "keyDown" && !["Shift", "Control"].includes(k.key));
    expect(downs[0]).toMatchObject({ key: "B", code: "KeyB", text: "B", modifiers: 8 });
    expect(downs[1]).toMatchObject({ key: "Delete", windowsVirtualKeyCode: 46 });
    expect(downs[2]).toMatchObject({ key: "Z", code: "KeyZ", modifiers: 10 });
    expect(downs[2].text).toBeUndefined();
  });
});

describe("trusted shortcuts stay inside the page's editing", () => {
  it("refuses clipboard, tab, window and browser-menu shortcuts before any event", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    for (const [key, modifiers] of [["v", ["Control"]], ["c", ["Meta"]], ["x", ["Control"]], ["w", ["Control"]], ["t", ["Control"]], ["Tab", ["Control"]], ["PageDown", ["Control"]], ["d", ["Alt"]], ["ArrowLeft", ["Alt"]], ["Delete", ["Control", "Shift"]], ["i", ["Control", "Shift"]]] as const)
      await expect(t.key(1, key, [...modifiers])).rejects.toThrow();
    expect(d.calls.filter(c => c[2] === "Input.dispatchKeyEvent")).toEqual([]);
  });
  it("still sends select-all, undo, redo and caret shortcuts", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, on([1]));
    for (const [key, modifiers] of [["a", ["Control"]], ["z", ["Meta"]], ["z", ["Control", "Shift"]], ["ArrowLeft", ["Control", "Shift"]], ["Enter", ["Control"]], ["B", ["Shift"]]] as const)
      await t.key(1, key, [...modifiers]);
  });
});

it("Shift alone still never sends Escape or other browser shortcuts as real input", async () => {
  const d = fakeDebugger(), t = trustedInput(d.api);
  await t.ensure(1, on([1]));
  await expect(t.key(1, "Escape", ["Shift"])).rejects.toThrow();
  expect(d.calls.filter(c => c[2] === "Input.dispatchKeyEvent")).toEqual([]);
  for (const key of ["a", "Tab", "Enter", "ArrowLeft", "Home", "Delete", "Space"]) await t.key(1, key, ["Shift"]);
});

it('releases only its held key after a partially delivered modifier sequence',async()=>{
 const d=fakeDebugger(),t=trustedInput(d.api);await t.ensure(1,on([1]));
 const original=d.api.send;let failed=false;
 d.api.send=async(tab,method,params:any)=>{if(method==='Input.dispatchKeyEvent'&&params.key==='a'&&params.type==='keyDown'&&!failed){failed=true;throw Error('reply lost');}return original(tab,method,params);};
 await expect(t.key(1,'a',['Control'])).rejects.toMatchObject({dispatched:true});
 const up=d.calls.filter(c=>c[2]==='Input.dispatchKeyEvent'&&(c[3] as any).type==='keyUp').map(c=>(c[3] as any).key);
 expect(up).toContain('Control');expect(up).toContain('a');
});

it('300 cancellations across native delivery steps never produce a second mouse press',async()=>{
 for(let n=0;n<300;n++){
  const d=fakeDebugger(),t=trustedInput(d.api);await t.ensure(1,on([1],'op-'+n));let active=true,count=0;
  const original=d.api.send;
  d.api.send=async(tab,method,params)=>{const result=await original(tab,method,params);if(method==='Input.dispatchMouseEvent'&&++count===n%2+1)active=false;return result as any;};
  const gesture=t.click(1,10,10,'double',()=>active);
  if(n%2===0)await expect(gesture).rejects.toMatchObject({dispatched:false});else await expect(gesture).resolves.toMatchObject({incomplete:true});
  const presses=d.calls.filter(c=>c[2]==='Input.dispatchMouseEvent'&&(c[3] as any).type==='mousePressed');
  expect(presses.length).toBe(n%2);
 }
});

it('revalidates the target before the second native press of a double click',async()=>{
 const d=fakeDebugger(),t=trustedInput(d.api);await t.ensure(1,on([1]));let presses=0;
 const original=d.api.send;d.api.send=async(tab,method,p:any)=>{if(method==='Input.dispatchMouseEvent'&&p.type==='mousePressed')presses++;return original(tab,method,p);};
 await expect(t.click(1,10,10,'double',phase=>{if(phase==='press'&&presses)throw Object.assign(Error('replacement'),{verificationFailed:true});return true;})).rejects.toMatchObject({dispatched:true});
 expect(presses).toBe(1);
});
it('request-scoped cancellation stops drag movement and drop after the press',async()=>{
 const d=fakeDebugger(),t=trustedInput(d.api);await t.ensure(1,on([1]));let active=true;
 const original=d.api.send;d.api.send=async(tab,method,p:any)=>{const result=await original(tab,method,p);if(method==='Input.dispatchMouseEvent'&&p.type==='mousePressed')active=false;return result as any;};
 await expect(t.drag(1,{x:1,y:1},{x:10,y:10},()=>active)).resolves.toMatchObject({incomplete:true});
 expect(d.calls.filter(c=>c[2]==='Input.dispatchMouseEvent')).toHaveLength(2);
});
it('a lost key callback cannot hang forever on a lost cleanup callback',async()=>{
 vi.useFakeTimers();try{
 const d=fakeDebugger(),t=trustedInput(d.api);await t.ensure(1,on([1]));d.api.send=()=>new Promise(()=>{});
 const outcome=t.key(1,'a',['Control']).then(()=>null,error=>error);await vi.advanceTimersByTimeAsync(9000);
 expect(d.calls.some(c=>c[0]==='detach')).toBe(true);expect(await outcome).toMatchObject({dispatched:true});
 }finally{vi.useRealTimers();}
});

describe("several operations of this browser", () => {
  const two = (bPaused = false) => trustedTargetsFor([
    { id: "op-a", clientId: "me", tabs: [1, 2] },
    { id: "op-b", clientId: "me", tabs: [3], paused: bPaused },
    { id: "op-x", clientId: "other", tabs: [9] },
  ], "me", true);
  it("lists every own tab with its operation, except a held one", () => {
    expect(two()).toMatchObject({ operationTabs: [1, 2, 3], owners: { 1: "op-a", 2: "op-a", 3: "op-b" } });
    expect(two(true).operationTabs).toEqual([1, 2]);
  });
  it("cancels only the operation whose debugging bar was cancelled", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    expect(await t.ensure(1, two())).toBe(true); expect(await t.ensure(3, two())).toBe(true);
    d.detach(1, "canceled_by_user");
    expect(t.cancelledReason(2)).toBe("canceled_by_user");
    expect(t.cancelledReason(3)).toBeUndefined();
    expect(await t.ensure(2, two())).toBe(false);
    expect(await t.ensure(3, two())).toBe(true);
  });
  it("lets go of an ended operation's tabs and keeps the others", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(1, two()); await t.ensure(3, two());
    await t.sync(trustedTargetsFor([{ id: "op-b", clientId: "me", tabs: [3] }], "me", true));
    expect(d.calls.filter(c => c[0] === "detach").map(c => c[1])).toEqual([1]);
    expect(t.isAttached(3)).toBe(true);
  });
  it("keeps a cancellation when an older operation of this browser ends", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(3, two());
    d.detach(3, "canceled_by_user");
    await t.sync(trustedTargetsFor([{ id: "op-b", clientId: "me", tabs: [3] }], "me", true));
    expect(t.cancelledReason(3)).toBe("canceled_by_user");
    expect(await t.ensure(3, trustedTargetsFor([{ id: "op-b", clientId: "me", tabs: [3] }], "me", true))).toBe(false);
  });
  it("remembers a cancellation while its operation is held by the person", async () => {
    const d = fakeDebugger(), t = trustedInput(d.api);
    await t.ensure(3, two());
    d.detach(3, "canceled_by_user");
    await t.sync(two(true));
    expect(await t.ensure(3, two())).toBe(false);
  });
});

describe("sessions left by a stopped worker", () => {
  // Chrome keeps chrome.debugger sessions across a worker restart; tab 7 is another debugger's.
  function restarted(ours: number[]) {
    const d = fakeDebugger(), send = d.api.send, attach = d.api.attach;
    d.api.attachedTabs = async () => [...ours, 7];
    d.api.send = async (tabId, method, params) => { if (tabId === 7) throw Error(`Debugger is not attached to the tab with id: ${tabId}.`); return send(tabId, method, params); };
    d.api.attach = async tabId => { if (ours.includes(tabId) || tabId === 7) { d.calls.push(["attach-refused", tabId]); throw Error(`Another debugger is already attached to the tab with id: ${tabId}.`); } return attach(tabId); };
    return d;
  }
  it("adopts a session the operation still needs, with page events enabled in the new worker", async () => {
    const d = restarted([1]), t = trustedInput(d.api);
    await t.sync(on([]), false);
    expect(d.calls.filter(c => c[0] === "detach")).toEqual([]);
    expect(await t.ensure(1, on([1]))).toBe(true);
    expect(d.calls.filter(c => c[0] === "attach-refused")).toEqual([]);
    expect(d.calls).toContainEqual(["send", 1, "Page.enable", undefined]);
    expect(t.isAttached(1)).toBe(true);
    await t.sync(on([]));
    expect(d.calls).toContainEqual(["detach", 1]);
  });
  it("detaches a session nothing needs once the operations are known, and leaves other debuggers alone", async () => {
    const d = restarted([1]), t = trustedInput(d.api);
    await t.sync(on([]));
    expect(d.calls.filter(c => c[0] === "detach")).toEqual([["detach", 1]]);
  });
  it("takes over its own session when attach reports it already attached", async () => {
    const d = restarted([1]);
    delete d.api.attachedTabs;
    const t = trustedInput(d.api);
    expect(await t.ensure(1, on([1]))).toBe(true);
    expect(d.calls).toContainEqual(["attach-refused", 1]);
    expect(await t.ensure(7, on([7]))).toBe(false);
  });
});

it("releases held mouse and avoids quarantining the top tab when a child frame unloads on mousedown", async () => {
  const { inputRecovery } = await import("../src/background/input-recovery");
  const d = fakeDebugger();
  const bag: Record<string, unknown> = {};
  let childAlive = true;
  const frames = async () => childAlive
    ? [{ frameId: 0, documentId: "top-1", url: "https://a.test" }, { frameId: 2, documentId: "child-1", url: "https://a.test/frame" }]
    : [{ frameId: 0, documentId: "top-1", url: "https://a.test" }];
  const rec = inputRecovery({ get: async k => ({ [k]: bag[k] }), set: async v => { Object.assign(bag, v); } }, frames);
  const send = d.api.send;
  d.api.send = async (tabId, method, params: any) => {
    const res = await send(tabId, method, params);
    if (method === "Input.dispatchMouseEvent" && params?.type === "mousePressed") childAlive = false;
    return res as any;
  };
  const t = trustedInput(d.api, () => false, rec);
  await t.ensure(1, on([1]));
  await expect(t.click(1, 10, 10, "click", () => true, "child-1")).rejects.toMatchObject({ dispatched: true, inputRecoveryRequired: false });
  expect(d.calls.some(c => c[2] === "Input.dispatchMouseEvent" && (c[3] as any)?.type === "mouseReleased")).toBe(true);
  await expect(rec.assertWritable(1)).resolves.toBeUndefined();
});
