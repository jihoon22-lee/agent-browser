import { takeSnapshot } from "../src/content/snapshot";
import { resetRegistry } from "../src/content/refs";
import { runAction, cancelUpTo } from "../src/content/actions";

const snap = () => takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false });
const refOf = (name: string) => snap().elements.find((e) => e.name === name)!.ref;

// same tracker as tests/fixtures/site/app.js
function controlledInput(el: HTMLInputElement, onChange: (v: string) => void) {
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
  let tracked = el.value;
  Object.defineProperty(el, "value", { configurable: true, get() { return desc.get!.call(this); }, set(v) { tracked = String(v); desc.set!.call(this, v); } });
  el.addEventListener("input", () => { const now = desc.get!.call(el); if (now !== tracked) { tracked = now; onChange(now); } });
}

beforeEach(() => { document.body.innerHTML = ""; resetRegistry(); });
it('click supplies local viewport coordinates and button state, preserving native checkbox activation',async()=>{
  document.body.innerHTML='<label><input type="checkbox"> Mail</label>';
  const el=document.querySelector('input')!;
  vi.spyOn(el,'getBoundingClientRect').mockReturnValue({left:40,top:80,width:20,height:10,right:60,bottom:90} as DOMRect);
  const events:MouseEvent[]=[];
  for(const type of ['mousedown','mouseup','click'])el.addEventListener(type,e=>events.push(e as MouseEvent));
  await runAction('click',{ref:refOf('Mail'),generation:1});
  expect(events.map(e=>[e.type,e.clientX,e.clientY,e.buttons,e.detail,e.isTrusted])).toEqual([
    ['mousedown',50,85,1,1,false],['mouseup',50,85,0,1,false],['click',50,85,0,1,false],
  ]);
  expect(el.checked).toBe(true);
});
it('discovers explicit inline and keyboard click candidates without treating every row as interactive',()=>{
  document.body.innerHTML='<div onclick="void 0">Inline mail</div><div tabindex="0">Keyboard mail</div><div tabindex="-1">programmatic</div><div>plain</div><div onkeydown="void 0">unfocusable keyboard handler</div>';
  expect(snap().elements.map(e=>e.name)).toEqual(['Inline mail','Keyboard mail']);
});
it('clicks a real fragment of a wrapped inline link instead of whitespace in its bounding box',async()=>{
  document.body.innerHTML='<a href="/mail">Wrapped link</a>';const el=document.querySelector('a')!;
  vi.spyOn(el,'getBoundingClientRect').mockReturnValue({left:10,top:10,width:110,height:30} as DOMRect);
  vi.spyOn(el,'getClientRects').mockReturnValue([{left:10,top:10,right:30,bottom:20,width:20,height:10},{left:100,top:30,right:120,bottom:40,width:20,height:10}] as unknown as DOMRectList);
  let point:number[]=[];el.addEventListener('click',e=>{e.preventDefault();point=[e.clientX,e.clientY];});
  await runAction('click',{ref:refOf('Wrapped link'),generation:1});
  expect(point).toEqual([20,15]);
});

it("fill updates React-like controlled state, not just the DOM", async () => {
  document.body.innerHTML = `<label for="n">이름</label><input id="n">`;
  const app = { name: "" };
  controlledInput(document.getElementById("n") as HTMLInputElement, (v) => { app.name = v; });
  const r = await runAction("fill", { ref: refOf("이름"), text: "홍길동", generation: 1 });
  expect(r).toMatchObject({ executed: true, verified: { value: "홍길동", matches: true } });
  expect(app.name).toBe("홍길동");
});

it("click on a detached element is STALE_ELEMENT and never clicks a look-alike", async () => {
  document.body.innerHTML = `<button id="a">확인</button>`;
  const ref = refOf("확인");
  let clicks = 0;
  document.body.innerHTML = `<button id="b">확인</button>`;
  document.getElementById("b")!.addEventListener("click", () => clicks++);
  await expect(runAction("click", { ref, generation: 1 })).rejects.toMatchObject({ code: "STALE_ELEMENT" });
  expect(clicks).toBe(0);
});

it("click on disabled button is not interactable", async () => {
  document.body.innerHTML = `<button disabled>저장</button>`;
  await expect(runAction("click", { ref: refOf("저장"), generation: 1 })).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE" });
});

it("select by visible label and checkbox state", async () => {
  document.body.innerHTML = `<label for="s">크기</label><select id="s"><option value="s">작게</option><option value="l">크게</option></select>
    <label><input type="checkbox" id="c"> 동의</label>`;
  let changed = "";
  document.getElementById("s")!.addEventListener("change", (e) => { changed = (e.target as HTMLSelectElement).value; });
  expect(await runAction("select", { ref: refOf("크기"), option: "크게", generation: 1 })).toMatchObject({ verified: { value: "l" } });
  expect(changed).toBe("l");
  expect(await runAction("select", { ref: refOf("동의"), checked: true, generation: 1 })).toMatchObject({ verified: { checked: true } });
  await expect(runAction("select", { ref: refOf("크기"), option: "없는값", generation: 1 })).rejects.toMatchObject({ code: "ELEMENT_NOT_FOUND" });
});

it("Enter in a form field submits the form once", async () => {
  document.body.innerHTML = `<form><label for="q">검색어</label><input id="q"></form>`;
  let submits = 0;
  document.querySelector("form")!.addEventListener("submit", (e) => { e.preventDefault(); submits++; });
  const r = await runAction("press", { ref: refOf("검색어"), key: "Enter", generation: 1 });
  expect(submits).toBe(1);
  expect(r).toMatchObject({ verified: { submitted: true } });
});

it("wait resolves when text appears and times out with TIMEOUT", async () => {
  document.body.innerHTML = `<div id="slot"></div>`;
  setTimeout(() => { document.getElementById("slot")!.textContent = "로딩 완료"; }, 300);
  expect(await runAction("wait", { text: "로딩 완료", timeoutMs: 2000, generation: 1 })).toMatchObject({ verified: { met: "text" } });
  await expect(runAction("wait", { text: "절대 안 나옴", timeoutMs: 300, generation: 1 })).rejects.toMatchObject({ code: "TIMEOUT" });
  await expect(runAction("wait", { timeoutMs: 300, generation: 1 })).resolves.toMatchObject({ executed: false, verified: { waitedMs: 300 } });
});

it("fill never reports a password value back", async () => {
  document.body.innerHTML = `<label for="p">비밀번호</label><input id="p" type="password">`;
  const r = await runAction("fill", { ref: refOf("비밀번호"), text: "hunter2", generation: 1 });
  expect(r).toMatchObject({ executed: true, verified: { matches: true } });
  expect(JSON.stringify(r)).not.toContain("hunter2");
});

it("fill rejects elements that cannot take text", async () => {
  document.body.innerHTML = `<button>저장</button>`;
  await expect(runAction("fill", { ref: refOf("저장"), text: "x", generation: 1 })).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE" });
});

it("click reports whether the page changed", async () => {
  document.body.innerHTML = `<button id="b">추가</button><div id="out"></div>`;
  document.getElementById("b")!.addEventListener("click", () => { document.getElementById("out")!.textContent = "추가됨"; });
  const r = await runAction("click", { ref: refOf("추가"), generation: 1 });
  expect(r).toMatchObject({ executed: true, verified: { domChanged: true, urlChanged: false } });
});

it("commands from a cancelled generation do not run", async () => {
  document.body.innerHTML = `<button>확인</button>`;
  let clicks = 0;
  document.querySelector("button")!.addEventListener("click", () => clicks++);
  const ref = refOf("확인");
  cancelUpTo(5);
  await expect(runAction("click", { ref, generation: 5 })).rejects.toMatchObject({ code: "CANCELLED" });
  expect(clicks).toBe(0);
});

// generation 10: the cancel test above leaves generations up to 5 cancelled in this module
it("scroll moves the page and rejects unknown directions", async () => {
  document.body.innerHTML = `<p>본문</p>`;
  const el = document.documentElement; // jsdom has no document.scrollingElement; the action falls back to this
  const calls: Array<{ top?: number }> = [];
  // jsdom has no scrolling; record what the action asks for
  (el as unknown as { scrollBy: (o: { top?: number }) => void }).scrollBy = (o) => { calls.push(o); };
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 1000 });
  const r = await runAction("scroll", { direction: "down", generation: 10 });
  expect(r).toMatchObject({ executed: true });
  expect(calls).toEqual([{ top: 800, behavior: 'instant' }]);
  await expect(runAction("scroll", { direction: "sideways", generation: 10 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
});

it.each(['<option disabled value="bad">Blocked</option>', '<optgroup disabled><option value="bad">Blocked</option></optgroup>'])('R08 refuses an unavailable option before value or events change: %s', async markup => {
  document.body.innerHTML = `<select aria-label="Choice"><option value="good">Good</option>${markup}</select>`;
  const select = document.querySelector('select')!, changed = vi.fn();
  select.addEventListener('input', changed); select.addEventListener('change', changed);
  await expect(runAction('select', {ref: refOf('Choice'), option: 'bad', generation: 10})).rejects.toMatchObject({code: 'ELEMENT_NOT_INTERACTABLE'});
  expect(select.value).toBe('good'); expect(changed).not.toHaveBeenCalled();
});

it('close preflight accepts a clean implicit select but rejects edited shadow controls', async () => {
  document.body.innerHTML='<select><option>One</option><option>Two</option></select><div id="host"></div>';
  await expect(runAction('close-check',{})).resolves.toEqual({executed:false});
  document.querySelector('select')!.selectedIndex=1;
  // Marked as edited input, so the background can tell it from a frame that could not be checked.
  await expect(runAction('close-check',{})).rejects.toMatchObject({code:'ELEMENT_NOT_INTERACTABLE',details:{unsavedInput:true}});
  document.querySelector('select')!.selectedIndex=0;
  const shadow=document.querySelector('#host')!.attachShadow({mode:'open'});
  shadow.innerHTML='<input value="before">';shadow.querySelector('input')!.value='unsaved';
  await expect(runAction('close-check',{})).rejects.toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
});

it('review: pointer handlers cannot retarget a previously validated link before click', async () => {
  document.body.innerHTML='<a href="/post/1">Post</a>';
  const link=document.querySelector('a')!, ref=refOf('Post'), clicked=vi.fn();
  link.addEventListener('mousedown',()=>{link.href='/post/2';});
  link.addEventListener('click',e=>{e.preventDefault();clicked();});
  await expect(runAction('click',{ref})).rejects.toMatchObject({code:'EXECUTION_UNKNOWN',retry:'unsafe'});
  expect(clicked).not.toHaveBeenCalled();
});

it('file upload is explicitly unsupported and never treats a local path as a text value',async()=>{
 document.body.innerHTML='<input type="file" aria-label="Upload">';
 await expect(runAction('fill',{ref:refOf('Upload'),text:'/synthetic/file.txt'})).rejects.toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
 expect(document.querySelector('input')!.files).toHaveLength(0);
});

it.each(['checkbox','radio','range','color','number','date'])('F4 accepts untouched %s and preserves an edited value', async type => {
  document.body.innerHTML=`<input type="${type}">`;
  const el=document.querySelector('input')!;
  await expect(runAction('close-check',{})).resolves.toEqual({executed:false});
  if (type==='checkbox'||type==='radio') el.checked=true;
  else el.value=type==='color'?'#abcdef':type==='date'?'2026-10-12':'75';
  await expect(runAction('close-check',{})).rejects.toMatchObject({code:'ELEMENT_NOT_INTERACTABLE'});
});
it.each(['<input type="range" min="20" max="40" value="100">','<input type="color" value="invalid">','<input type="number" value="invalid">','<input type="date" value="invalid">'])('F4 normalizes the authored default: %s',async html=>{
  document.body.innerHTML=html;
  await expect(runAction('close-check',{})).resolves.toEqual({executed:false});
});
it.each(['','aria-label="Composer"'])('F8 keeps an editable ref through repeated fill and click (%s)',async attrs=>{
  document.body.innerHTML=`<div contenteditable="true" role="textbox" ${attrs}>old</div>`;
  const el=document.querySelector('div')!;
  Object.defineProperty(el,'isContentEditable',{get:()=>true});
  const ref=refOf(attrs?'Composer':'old');
  await runAction('fill',{ref,text:'hello'});
  await runAction('fill',{ref,text:'hello again'});
  expect(el.textContent).toBe('hello again');
  await expect(runAction('click',{ref})).resolves.toMatchObject({executed:true});
});
it('F8 still rejects renamed noneditable buttons',async()=>{
  document.body.innerHTML='<button>Before</button>';
  const ref=refOf('Before');document.querySelector('button')!.textContent='After';
  await expect(runAction('click',{ref})).rejects.toMatchObject({code:'STALE_ELEMENT'});
});
it.each(['pointerdown','mousedown','pointerup'].flatMap(event => ['hidden','renamed','removed'].map(change => ({event,change}))))('F11 stops delivery after $event ($change)',async ({event,change})=>{
  document.body.innerHTML='<button>Menu</button><div id="overlay" hidden>Open</div>';
  const el=document.querySelector('button')!, ref=refOf('Menu'), click=vi.fn();
  el.addEventListener('click',click);
  el.addEventListener(event,()=>{
    document.getElementById('overlay')!.hidden=false;
    if(change==='hidden')el.hidden=true;else if(change==='renamed')el.textContent='Changed';else el.remove();
  });
  const result = runAction('click',{ref,waitFor:{text:'Open'}});
  if(change==='renamed' || event==='pointerup') await expect(result).rejects.toMatchObject({code:'EXECUTION_UNKNOWN',retry:'unsafe'});
  else await expect(result).resolves.toMatchObject({executed:true,verified:{clickSkipped:true,endedAt:event}});
  expect(document.getElementById('overlay')!.hidden).toBe(false);
  expect(click).not.toHaveBeenCalled();
});
it('review R6 preserves textarea refs across fill but rejects a recycled authored default',async()=>{
  document.body.innerHTML='<textarea>First record</textarea>';
  const el=document.querySelector('textarea')!,ref=snap().elements[0]!.ref;
  await runAction('fill',{ref,text:'edited once'});await runAction('fill',{ref,text:'edited twice'});
  el.defaultValue='Second record';el.value='Second record';
  await expect(runAction('fill',{ref,text:'wrong record'})).rejects.toMatchObject({code:'STALE_ELEMENT'});
  expect(el.value).toBe('Second record');
});

it("clicks a visually hidden checkbox through its own styled label", async () => {
  document.body.innerHTML = `<label id="l"><input type="checkbox" id="c"><span>약관 동의</span></label>`;
  const input = document.getElementById("c") as HTMLInputElement, label = document.getElementById("l")!;
  const ref = refOf("약관 동의");
  vi.spyOn(document.documentElement, "getClientRects").mockReturnValue([{ width: 800, height: 600 }] as unknown as DOMRectList);
  vi.spyOn(input, "getClientRects").mockReturnValue([{ left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 }] as unknown as DOMRectList);
  input.scrollIntoView = vi.fn();
  (document as any).elementFromPoint = vi.fn(() => label.querySelector("span"));
  try {
    await runAction("click", { ref, generation: 10 });
    expect(input.checked).toBe(true);
    expect(input.scrollIntoView).not.toHaveBeenCalled(); // Its label is already reachable.
  } finally { delete (document as any).elementFromPoint; vi.restoreAllMocks(); }
});

it("uses another visible point when the center of a control is covered", async () => {
  document.body.innerHTML = `<button id="b">결제</button><div id="badge">1</div>`;
  const button = document.getElementById("b")!, badge = document.getElementById("badge")!;
  const ref = refOf("결제");
  vi.spyOn(document.documentElement, "getClientRects").mockReturnValue([{ width: 800, height: 600 }] as unknown as DOMRectList);
  vi.spyOn(button, "getClientRects").mockReturnValue([{ left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 }] as unknown as DOMRectList);
  button.scrollIntoView = vi.fn();
  (document as any).elementFromPoint = vi.fn((x: number) => (x === 50 ? badge : button));
  let clicked: number[] = [];
  button.addEventListener("click", e => { clicked = [e.clientX, e.clientY]; });
  try {
    await runAction("click", { ref, generation: 10,
      userConfirmed:{kind:"highRiskClick",ref,risk:"payment",url:location.href,name:"결제"} });
    expect(clicked).toEqual([25, 20]);
  } finally { delete (document as any).elementFromPoint; vi.restoreAllMocks(); }
});

it("fills rich editors through insertText so their own state updates", async () => {
  document.body.innerHTML = `<div contenteditable="true" aria-label="본문">이전</div>`;
  const editor = document.querySelector("div")!;
  Object.defineProperty(editor, "isContentEditable", { get: () => true });
  const exec = vi.fn((_command: string, _ui: boolean, value: string) => { editor.textContent = value; return true; });
  (document as any).execCommand = exec;
  try {
    const result = await runAction("fill", { ref: refOf("본문"), text: "새 내용", generation: 10 });
    expect(exec).toHaveBeenCalledWith("insertText", false, "새 내용");
    expect(result).toMatchObject({ verified: { method: "insertText", matches: true } });
  } finally { delete (document as any).execCommand; }
});

it("refuses to fill buttons and checkboxes", async () => {
  document.body.innerHTML = `<input type="submit" value="보내기"><input type="checkbox" aria-label="동의">`;
  await expect(runAction("fill", { ref: refOf("보내기"), text: "x", generation: 10 })).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE" });
  await expect(runAction("fill", { ref: refOf("동의"), text: "x", generation: 10 })).rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE" });
  expect((document.querySelector("input[type=submit]") as HTMLInputElement).value).toBe("보내기");
});

it("outlines the click target while the click is observed, outside snapshots and hit testing", async () => {
  document.body.innerHTML = '<button>표시 확인</button>';
  const button = document.querySelector('button')!;
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 80, height: 20, right: 90, bottom: 30 } as DOMRect);
  let during: HTMLElement | null = null;
  button.addEventListener('click', () => { during = document.getElementById('agent-browser-target'); });
  const result = await runAction('click', { ref: refOf('표시 확인'), generation: 10 });
  expect(during).not.toBeNull();
  expect(during!.style.pointerEvents).toBe('none');
  expect(during!.shadowRoot).toBeNull();
  expect((result as any).verified.domChanged).toBe(false);
  await Promise.resolve();
  expect(document.getElementById('agent-browser-target')).toBeNull();
  expect(snap().elements.map(e => e.name)).toEqual(['표시 확인']);
});

describe("trusted input", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("lets the debugger click instead of synthetic events when trusted input answers", async () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    document.body.innerHTML = '<button>신뢰</button>';
    const button = document.querySelector('button')!;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 80, height: 20, right: 90, bottom: 30 } as DOMRect);
    const clicks = vi.fn(); button.addEventListener('click', clicks);
    const result: any = await runAction('click', { ref: refOf('신뢰'), generation: 10, requestId: 'r-1', trusted: true });
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'trusted-input', requestId: 'r-1', action: 'click' }));
    expect(clicks).not.toHaveBeenCalled();
    expect(result.verified.trusted).toBe(true);
  });
  it("falls back to synthetic events and says why when trusted input is refused", async () => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async () => ({ ok: false, reason: 'canceled_by_user', dispatched: false })) } });
    document.body.innerHTML = '<button>대체</button>';
    const button = document.querySelector('button')!;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 80, height: 20, right: 90, bottom: 30 } as DOMRect);
    const clicks = vi.fn(); button.addEventListener('click', clicks);
    const result: any = await runAction('click', { ref: refOf('대체'), generation: 10, requestId: 'r-2', trusted: true });
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(result.verified).toMatchObject({ trusted: false, trustedReason: 'canceled_by_user' });
  });
  it("sends a key as trusted input and reports the observed change", async () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    document.body.innerHTML = '<input aria-label="검색">';
    const result: any = await runAction('press', { ref: refOf('검색'), key: 'Enter', generation: 10, requestId: 'r-3', trusted: true });
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'trusted-input', action: 'key', key: 'Enter', requestId: 'r-3' }));
    expect(result.verified).toMatchObject({ key: 'Enter', trusted: true, urlChanged: false });
  });
});

describe("trusted input keeps the keyboard and click safety checks", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("refuses a key on an element that cannot take focus before sending anything", async () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    document.body.innerHTML = '<button>삭제</button><div role="button">보기</div>';
    document.querySelector('button')!.focus();
    await expect(runAction('press', { ref: refOf('보기'), key: 'Enter', generation: 10, requestId: 'k-1', trusted: true })).rejects.toMatchObject({ code: 'ELEMENT_NOT_INTERACTABLE' });
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it("refuses keyboard editing of a rich editor the same way", async () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    document.body.innerHTML = '<div contenteditable="true" aria-label="본문">글</div>';
    await expect(runAction('press', { ref: refOf('본문'), key: 'Backspace', generation: 10, requestId: 'k-2', trusted: true })).rejects.toMatchObject({ code: 'ELEMENT_NOT_INTERACTABLE' });
    expect(sendMessage).not.toHaveBeenCalled();
    // Enter is the page's own key in an editor (send, new block): with trusted input it goes out as the real key.
    await runAction('press', { ref: refOf('본문'), key: 'Enter', generation: 10, requestId: 'k-3', trusted: true });
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
  it("never repeats a click that was partly delivered as trusted input", async () => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async () => ({ ok: false, reason: 'debugger-error', dispatched: true })) } });
    document.body.innerHTML = '<button>한 번만</button>';
    const button = document.querySelector('button')!;
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 80, height: 20, right: 90, bottom: 30 } as DOMRect);
    const clicks = vi.fn(); button.addEventListener('click', clicks);
    await expect(runAction('click', { ref: refOf('한 번만'), generation: 10, requestId: 'c-1', trusted: true })).rejects.toMatchObject({ code: 'EXECUTION_UNKNOWN' });
    expect(clicks).not.toHaveBeenCalled();
  });
});

describe("pointer modes", () => {
  it("hover moves over the element without pressing or clicking it", async () => {
    document.body.innerHTML = '<a href="#go">메뉴</a>';
    const link = document.querySelector('a')!;
    vi.spyOn(link, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 80, height: 20, right: 90, bottom: 30 } as DOMRect);
    const seen: string[] = []; for (const t of ['mouseover', 'mouseenter', 'mousemove', 'mousedown', 'click']) link.addEventListener(t, () => seen.push(t));
    const result: any = await runAction('click', { ref: refOf('메뉴'), mode: 'hover', generation: 10 });
    expect(seen).toEqual(['mouseover', 'mouseenter', 'mousemove']);
    expect(result.verified.mode).toBe('hover');
  });
  it("hover enters the element's ancestors too, outermost first, as a real pointer would", async () => {
    document.body.innerHTML = '<nav><div id="menu"><a href="#go">메뉴</a></div></nav>';
    const link = document.querySelector('a')!;
    vi.spyOn(link, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 80, height: 20, right: 90, bottom: 30 } as DOMRect);
    const entered: string[] = [];
    for (const el of [document.querySelector('nav')!, document.querySelector('#menu')!, link]) el.addEventListener('mouseenter', e => { if (e.target === el) entered.push(el.tagName); });
    await runAction('click', { ref: refOf('메뉴'), mode: 'hover', generation: 10 });
    expect(entered).toEqual(['NAV', 'DIV', 'A']);
  });
  it("double and right clicks send their own event sequences", async () => {
    document.body.innerHTML = '<div role="button" tabindex="0">항목</div>';
    const el = document.querySelector('div')!;
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, width: 80, height: 20, right: 90, bottom: 30 } as DOMRect);
    const seen: string[] = []; for (const t of ['click', 'dblclick', 'contextmenu']) el.addEventListener(t, () => seen.push(t));
    await runAction('click', { ref: refOf('항목'), mode: 'double', generation: 10 });
    expect(seen).toEqual(['click', 'click', 'dblclick']);
    seen.length = 0;
    await runAction('click', { ref: refOf('항목'), mode: 'right', generation: 10 });
    expect(seen).toEqual(['contextmenu']);
  });
});

describe("drag", () => {
  const box = (el: Element, left: number) => vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ left, top: 10, width: 80, height: 20, right: left + 80, bottom: 30 } as DOMRect);
  it('lets an explicit drag postcondition observe completion without a preceding fixed delay', async () => {
    document.body.innerHTML='<div draggable="true">Card</div><div tabindex="0">Target</div>';
    const target=document.querySelectorAll('div')[1]!;let drops=0;
    target.addEventListener('dragover',e=>e.preventDefault());
    target.addEventListener('drop',()=>{drops++;target.textContent='Done';});
    const params={ref:refOf('Card'),toRef:refOf('Target'),mode:'drag',generation:10,waitFor:{text:'Done'}};
    vi.useFakeTimers();
    try{
      let finished=false;
      const work=runAction('click',params).then(value=>{finished=true;return value;});
      await vi.advanceTimersByTimeAsync(20);
      expect(drops).toBe(1);
      expect(finished).toBe(true);
      await expect(work).resolves.toMatchObject({executed:true,verified:{mode:'drag',dropped:true}});
    }finally{await vi.runOnlyPendingTimersAsync();vi.useRealTimers();}
  });
  it("drag delivers pointer moves and an HTML5 drop on the target", async () => {
    document.body.innerHTML = '<div draggable="true">카드</div><div role="listitem" tabindex="0">완료</div>';
    const [card, done] = [...document.querySelectorAll('div')];
    box(card!, 10); box(done!, 200);
    const seen: string[] = []; for (const t of ['mousedown', 'dragstart']) card!.addEventListener(t, () => seen.push('card:' + t));
    for (const t of ['mouseup', 'drop']) done!.addEventListener(t, e => { e.preventDefault(); seen.push('done:' + t); });
    done!.addEventListener('dragover', e => e.preventDefault());
    const result: any = await runAction('click', { ref: refOf('카드'), toRef: refOf('완료'), mode: 'drag', generation: 10 });
    expect(seen).toEqual(['card:mousedown', 'done:mouseup', 'card:dragstart', 'done:drop']);
    expect(result.verified.mode).toBe('drag');
  });
  it("a plain element gets pointer events but no HTML5 drag", async () => {
    document.body.innerHTML = '<div tabindex="0">손잡이</div><div tabindex="0">자리</div>';
    const [handle, slot] = [...document.querySelectorAll('div')];
    box(handle!, 10); box(slot!, 200);
    const moves: number[] = []; document.addEventListener('mousemove', e => moves.push((e as MouseEvent).clientX));
    const drags = vi.fn(); handle!.addEventListener('dragstart', drags);
    await runAction('click', { ref: refOf('손잡이'), toRef: refOf('자리'), mode: 'drag', generation: 10 });
    expect(moves.length).toBeGreaterThanOrEqual(2);
    expect(moves.at(-1)).toBe(240);
    expect(drags).not.toHaveBeenCalled();
  });
  it("drag from a link inside a draggable card starts the card's HTML5 drag and reports the drop", async () => {
    document.body.innerHTML = '<ul><li draggable="true"><a href="#x">제목</a></li></ul><div role="region" aria-label="놓을 곳" tabindex="0">여기</div>';
    const [link, zone] = [document.querySelector('a')!, document.querySelector('[role=region]')!];
    box(link, 10); box(zone, 200);
    const starts: Element[] = []; document.addEventListener('dragstart', e => starts.push(e.target as Element));
    zone.addEventListener('dragover', e => e.preventDefault()); zone.addEventListener('drop', e => e.preventDefault());
    const result: any = await runAction('click', { ref: refOf('제목'), toRef: refOf('놓을 곳'), mode: 'drag', generation: 10 });
    expect(starts).toEqual([document.querySelector('li')]);
    expect(result.verified.dropped).toBe(true);
  });
  it("a refused drop is reported as not dropped", async () => {
    document.body.innerHTML = '<div draggable="true">카드</div><div tabindex="0">완료</div>';
    const [card, done] = [...document.querySelectorAll('div')];
    box(card!, 10); box(done!, 200);
    const result: any = await runAction('click', { ref: refOf('카드'), toRef: refOf('완료'), mode: 'drag', generation: 10 });
    expect(result.verified.dropped).toBe(false);
  });
  it("drag refuses a stale target ref", async () => {
    document.body.innerHTML = '<div draggable="true">카드</div><div tabindex="0">완료</div>';
    const card = refOf('카드'), target = refOf('완료');
    document.querySelectorAll('div')[1]!.remove();
    await expect(runAction('click', { ref: card, toRef: target, mode: 'drag', generation: 10 })).rejects.toMatchObject({ code: 'STALE_ELEMENT' });
  });
});

describe("upload", () => {
  // jsdom has no DataTransfer and only takes a real FileList; stand in for both.
  beforeEach(() => {
    vi.stubGlobal('DataTransfer', class { list: File[] = []; items = { add: (f: File) => { this.list.push(f); } }; get files() { return this.list as unknown as FileList; } });
  });
  afterEach(() => vi.unstubAllGlobals());
  const filesOf = (input: HTMLInputElement) => { let value: unknown = []; Object.defineProperty(input, 'files', { configurable: true, get: () => value, set: v => { value = v; } }); return () => value as File[]; };
  const png = { name: 'a.png', mime: 'image/png', dataUrl: 'data:image/png;base64,iVBORw==' };
  it("puts the attachment into the file input behind a label and fires change", async () => {
    document.body.innerHTML = '<label for="f">파일 선택</label><input id="f" type="file" accept="image/*" hidden>';
    const input = document.querySelector('input')!, files = filesOf(input), changed = vi.fn(); input.addEventListener('change', changed);
    const result: any = await runAction('upload', { ref: refOf('파일 선택'), ...png, generation: 10 });
    expect(files().map(f => f.name)).toEqual(['a.png']);
    expect(files()[0]!.type).toBe('image/png');
    expect(files()[0]!.size).toBe(4);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(result.verified).toMatchObject({ files: ['a.png'], size: 4 });
  });
  it("upload reports a page change made by the input's change handler", async () => {
    document.body.innerHTML = '<label for="f">파일 선택</label><input id="f" type="file" hidden><div id="preview"></div>';
    const input = document.querySelector('input')!; filesOf(input);
    input.addEventListener('change', () => { document.getElementById('preview')!.textContent = '미리보기 a.png'; });
    const result: any = await runAction('upload', { ref: refOf('파일 선택'), ...png, generation: 10 });
    expect(result.verified.domChanged).toBe(true);
  });
  it("refuses a file the input does not accept and leaves it empty", async () => {
    document.body.innerHTML = '<label for="f">파일 선택</label><input id="f" type="file" accept="image/*,.gif" hidden>';
    const input = document.querySelector('input')!, files = filesOf(input);
    await expect(runAction('upload', { ref: refOf('파일 선택'), name: 'a.pdf', mime: 'application/pdf', dataUrl: 'data:application/pdf;base64,AAAA', generation: 10 })).rejects.toMatchObject({ code: 'ELEMENT_NOT_INTERACTABLE' });
    expect(files()).toEqual([]);
  });
  it("finds the one file input of a button's form, but not when there are two", async () => {
    document.body.innerHTML = '<form><input type="file" hidden><button type="button">올리기</button></form><form><input type="file" hidden><input type="file" hidden><button type="button">둘</button></form>';
    const [one] = [...document.querySelectorAll('input')], files = filesOf(one!);
    await runAction('upload', { ref: refOf('올리기'), ...png, generation: 10 });
    expect(files().map(f => f.name)).toEqual(['a.png']);
    await expect(runAction('upload', { ref: refOf('둘'), ...png, generation: 10 })).rejects.toMatchObject({ code: 'ELEMENT_NOT_INTERACTABLE' });
  });
});

it('selects the option named by its label even when another option shares its value', async () => {
  document.body.innerHTML = '<select aria-label="Plan"><option value="">Choose</option><option value="x">Basic</option><option value="x">Premium</option></select>';
  const el = document.querySelector('select')!, events: string[] = [];
  el.addEventListener('input', () => events.push('input')); el.addEventListener('change', () => events.push('change'));
  const result: any = await runAction('select', { ref: refOf('Plan'), option: 'Premium', generation: 10 });
  expect(el.selectedIndex).toBe(2);
  expect(result.verified).toMatchObject({ matches: true, value: 'x', label: 'Premium' });
  expect(events).toEqual(['input', 'change']);
});
it('adds an option to a multiple select without clearing the other selections', async () => {
  document.body.innerHTML = '<select multiple aria-label="Tags"><option selected>Red</option><option>Green</option><option>Blue</option></select>';
  const el = document.querySelector('select')!;
  const result: any = await runAction('select', { ref: refOf('Tags'), option: 'Blue', generation: 10 });
  expect([...el.selectedOptions].map(o => o.text)).toEqual(['Red', 'Blue']);
  expect(result.verified).toMatchObject({ matches: true, value: 'Blue', label: 'Blue' });
});
it('reports a select the page reverted as not matching', async () => {
  document.body.innerHTML = '<select aria-label="Locked"><option>One</option><option>Two</option></select>';
  const el = document.querySelector('select')!; el.addEventListener('change', () => { el.selectedIndex = 0; });
  const result: any = await runAction('select', { ref: refOf('Locked'), option: 'Two', generation: 10 });
  expect(result.verified).toMatchObject({ matches: false, value: 'One', label: 'One' });
});

it('a synthetic click moves focus to the nearest focusable ancestor after mousedown, as a real click does', async () => {
  document.body.innerHTML = '<input aria-label="Other"><div tabindex="0" id="card" aria-label="Card"><span onclick="void 0">Open card</span></div>';
  const other = document.querySelector('input')!, card = document.querySelector<HTMLElement>('#card')!, span = document.querySelector('span')!;
  other.focus();
  const order: string[] = [];
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) span.addEventListener(type, () => order.push(type));
  other.addEventListener('blur', () => order.push('blur')); card.addEventListener('focus', () => order.push('focus'));
  await runAction('click', { ref: refOf('Open card'), generation: 10 });
  expect(document.activeElement).toBe(card);
  expect(order).toEqual(['pointerdown', 'mousedown', 'blur', 'focus', 'mouseup', 'click']);
});
it('a cancelled mousedown keeps focus where it was', async () => {
  document.body.innerHTML = '<input aria-label="Editor"><button>Bold</button>';
  const editor = document.querySelector('input')!, button = document.querySelector('button')!;
  editor.focus(); button.addEventListener('mousedown', event => event.preventDefault());
  await runAction('click', { ref: refOf('Bold'), generation: 10 });
  expect(document.activeElement).toBe(editor);
});

it('confirms multi-line text in a rich editor that renders each line as its own block', async () => {
  document.body.innerHTML = '<div contenteditable="true" aria-label="Note">old</div>';
  const editor = document.querySelector<HTMLElement>('div')!;
  Object.defineProperty(editor, 'isContentEditable', { get: () => true });
  (document as any).execCommand = (_command: string, _ui: boolean, value: string) => { editor.innerHTML = ''; for (const line of value.split('\n')) { const p = document.createElement('p'); p.textContent = line; editor.append(p); } return true; };
  try {
    const result: any = await runAction('fill', { ref: refOf('Note'), text: 'first line\nsecond line', generation: 10 });
    expect(result.verified).toMatchObject({ matches: true, method: 'insertText', value: 'first line\nsecond line' });
  } finally { delete (document as any).execCommand; }
});
it('a rich editor that drops part of multi-line text is reported as not matching', async () => {
  document.body.innerHTML = '<div contenteditable="true" aria-label="Note">old</div>';
  const editor = document.querySelector<HTMLElement>('div')!;
  Object.defineProperty(editor, 'isContentEditable', { get: () => true });
  (document as any).execCommand = (_command: string, _ui: boolean, value: string) => { editor.textContent = value.split('\n')[0]!; return true; };
  try {
    const result: any = await runAction('fill', { ref: refOf('Note'), text: 'first line\nsecond line', generation: 10 });
    expect(result.verified).toMatchObject({ matches: false });
  } finally { delete (document as any).execCommand; }
});

it("select on a <select> needs option; an omitted one never falls back to the empty option", async () => {
  document.body.innerHTML = `<label for="c">Country</label><select id="c"><option value="">Choose…</option><option value="kr" selected>Korea</option></select>`;
  const select = document.getElementById("c") as HTMLSelectElement;
  await expect(runAction("select", { ref: refOf("Country") })).rejects.toMatchObject({ code: "INVALID_PARAMS", message: expect.stringContaining("option") });
  expect(select.value).toBe("kr");
  // An explicitly empty option is still a choice.
  expect(await runAction("select", { ref: refOf("Country"), option: "" })).toMatchObject({ verified: { value: "" } });
});

describe("Track 1-B action regressions", () => {
  it("untrusted browser_press observes DOM changes so batch and lateNavigation see them", async () => {
    document.body.innerHTML = `<input aria-label="Search"><div id="out"></div>`;
    const input = document.querySelector("input")!;
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") document.getElementById("out")!.textContent = "Updated"; });
    const result: any = await runAction("press", { ref: refOf("Search"), key: "Enter", generation: 10 });
    expect(result.verified).toMatchObject({ key: "Enter", domChanged: true, urlChanged: false });
  });

  it("file upload accepts wildcard */* and strips MIME parameters", async () => {
    class FakeDataTransfer {
      list: File[] = [];
      items = { add: (f: File) => { this.list.push(f); } };
      get files() { return this.list as unknown as FileList; }
    }
    vi.stubGlobal("DataTransfer", FakeDataTransfer);
    try {
      document.body.innerHTML = `<input type="file" aria-label="Any" accept="*/*"><input type="file" aria-label="Txt" accept="text/plain">`;
      for (const el of document.querySelectorAll("input")) {
        let current: FileList = [] as unknown as FileList;
        Object.defineProperty(el, "files", { get: () => current, set: (v) => { current = v; }, configurable: true });
      }
      const r1: any = await runAction("upload", { ref: refOf("Any"), name: "doc.pdf", mime: "application/pdf", dataUrl: "data:application/pdf;base64,JVBERg==", generation: 10 });
      expect(r1.verified.files).toEqual(["doc.pdf"]);
      const r2: any = await runAction("upload", { ref: refOf("Txt"), name: "note.txt", mime: "text/plain; charset=utf-8", dataUrl: "data:text/plain;base64,aGk=", generation: 10 });
      expect(r2.verified.files).toEqual(["note.txt"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("close-check ignores mutated hidden and submit inputs", async () => {
    document.body.innerHTML = `<form><input type="hidden" name="csrf" value="a"><input type="submit" value="Save"></form>`;
    const hidden = document.querySelector<HTMLInputElement>('input[type="hidden"]')!;
    const submit = document.querySelector<HTMLInputElement>('input[type="submit"]')!;
    hidden.value = "b";
    submit.value = "Saving...";
    await expect(runAction("close-check", {})).resolves.toMatchObject({ executed: false });
  });
});

it('a click on a checkbox, radio or switch reports the state it left', async () => {
  document.body.innerHTML = '<label><input type="checkbox"> Mail</label><label><input type="radio" name="r"> Fast</label><button role="switch" aria-checked="false">Dark</button><button>Plain</button>';
  const dark = document.querySelector('[role=switch]')!;
  dark.addEventListener('click', () => dark.setAttribute('aria-checked', String(dark.getAttribute('aria-checked') !== 'true')));
  const on: any = await runAction('click', { ref: refOf('Mail'), generation: 10 });
  expect(on.verified.checked).toBe(true);
  const off: any = await runAction('click', { ref: refOf('Mail'), generation: 10 });
  expect(off.verified.checked).toBe(false);
  expect(((await runAction('click', { ref: refOf('Fast'), generation: 10 })) as any).verified.checked).toBe(true);
  expect(((await runAction('click', { ref: refOf('Dark'), generation: 10 })) as any).verified.checked).toBe(true);
  expect('checked' in ((await runAction('click', { ref: refOf('Plain'), generation: 10 })) as any).verified).toBe(false);
});

it("a range input is listed as a slider with its bounds, and fill sets it", async () => {
  document.body.innerHTML = `<input type="range" aria-label="Storage" min="3" max="10000" value="100">`;
  const el = document.querySelector("input")!;
  const heard: string[] = [];
  controlledInput(el, v => heard.push(v));
  expect(snap().elements[0]).toMatchObject({ role: "slider", name: "Storage", value: "100", min: "3", max: "10000" });
  const r = await runAction("fill", { ref: refOf("Storage"), text: "50", generation: 10 });
  expect(r).toMatchObject({ executed: true, verified: { value: "50", matches: true } });
  expect(el.value).toBe("50");
  expect(heard).toEqual(["50"]);
});

it("a slider says what it holds when the page keeps another number, and refuses what is not a number", async () => {
  document.body.innerHTML = `<input type="range" aria-label="Storage" min="3" max="10000" value="100">`;
  const el = document.querySelector("input")!;
  el.addEventListener("input", () => { if (Number(el.value) > 500) Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, "500"); });
  const r = await runAction("fill", { ref: refOf("Storage"), text: "900", generation: 10 });
  expect(r).toMatchObject({ executed: true, verified: { value: "500", matches: false, min: "3", max: "10000" } });
  await expect(runAction("fill", { ref: refOf("Storage"), text: "a lot", generation: 10 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  expect(el.value).toBe("500");
});

it("select takes the one option a shorter or differently written label can mean", async () => {
  document.body.innerHTML = `<select aria-label="Sort"><option>Sort by: Most Recent</option><option>Sort by: Most Helpful</option><option>R&amp;D  Tools</option></select><select aria-label="Per page"><option>10</option><option>20</option><option>50 rows</option></select>`;
  const el = document.querySelector("select")!;
  const ref = refOf("Sort");
  expect(await runAction("select", { ref, option: "Most Helpful", generation: 10 })).toMatchObject({ executed: true, verified: { matches: true, label: "Sort by: Most Helpful" } });
  expect(el.selectedIndex).toBe(1);
  expect(await runAction("select", { ref, option: "r&amp;d tools", generation: 10 })).toMatchObject({ verified: { matches: true, label: "R&D Tools" } });
  // Part of a word or number is another option, not a shorter way to write this one.
  const perPage = document.querySelectorAll("select")[1]!;
  const miss = await runAction("select", { ref: refOf("Per page"), option: "5", generation: 10 }).catch(e => e);
  expect(miss).toMatchObject({ code: "ELEMENT_NOT_FOUND" });
  expect(perPage.selectedIndex).toBe(0);
  expect(await runAction("select", { ref: refOf("Per page"), option: "50", generation: 10 })).toMatchObject({ verified: { matches: true, label: "50 rows" } });
  // "Sort by" fits two options: nothing is chosen for the model.
  await expect(runAction("select", { ref, option: "Sort by", generation: 10 })).rejects.toMatchObject({ code: "ELEMENT_NOT_FOUND" });
  expect(el.selectedIndex).toBe(2);
});

it("select that finds no option offers the closest ones of a long list, not its first twenty", async () => {
  const subjects = Array.from({ length: 120 }, (_, i) => `Subject ${String(i).padStart(3, "0")}`);
  subjects.splice(90, 0, "Computer Science & Engineerg", "Computer & Information Sci");
  document.body.innerHTML = `<select aria-label="Subject Area">${subjects.map(s => `<option>${s.replace(/&/g, "&amp;")}</option>`).join("")}</select>`;
  const error = await runAction("select", { ref: refOf("Subject Area"), option: "Computer Science &amp; Engineering", generation: 10 }).catch(e => e);
  expect(error).toMatchObject({ code: "ELEMENT_NOT_FOUND" });
  expect(error.details.options.slice(0, 2)).toEqual(["Computer Science & Engineerg", "Computer & Information Sci"]);
  expect(error.details).toMatchObject({ optionsTotal: 122, optionsTruncated: true });
  expect(error.details.options.length).toBeLessThanOrEqual(20);
});

it.each([["2𝟭", "𝟭"], ["A𐐀", "𐐀"], ["A𐐀", "A"], ["𐐀xyz", "𐐀"]])(
  "never treats part of the Unicode word %s as the whole option %s",
  async (label, option) => {
    document.body.innerHTML = `<select aria-label="Code"><option>Pick</option><option value="x">${label}</option></select>`;
    const el = document.querySelector("select")!;
    const changed = vi.fn();
    el.addEventListener("change", changed);
    await expect(runAction("select", { ref: refOf("Code"), option })).rejects.toMatchObject({ code: "ELEMENT_NOT_FOUND" });
    expect(el.selectedIndex).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  },
);

it.each(["same-label","same-value"])("does not choose the first ambiguous %s", async kind => {
  document.body.innerHTML = '<select aria-label="Town"><option>Pick</option><option value="a">Springfield</option><option value="b">Springfield</option></select>';
  const el = document.querySelector("select")!;
  if (kind === "same-value") el.options[2]!.value = "a";
  const listener = vi.fn(); el.addEventListener("change",listener);
  await expect(runAction("select",{ref:refOf("Town"),option:kind === "same-value" ? "a" : "Springfield"}))
    .rejects.toMatchObject({code:"ELEMENT_NOT_FOUND", details:{ambiguous:true}});
  expect(listener).not.toHaveBeenCalled();
  expect(el.selectedIndex).toBe(0);
});

it.each([true, false])("a detached option cannot verify a multi-select change to %s", async checked => {
  document.body.innerHTML = '<select multiple aria-label="Town"><option value="a">A</option><option value="b">B</option></select>';
  const el = document.querySelector("select")!;
  el.options[1]!.selected = !checked;
  el.addEventListener("change",()=>el.replaceChildren(new Option("C","c")));
  await expect(runAction("select",{ref:refOf("Town"),option:"B",checked}))
    .rejects.toMatchObject({code:"EXECUTION_UNKNOWN",retry:"unsafe"});
});

it("acknowledges an immediate text result early but keeps the full window for attribute-only feedback", async () => {
  vi.useFakeTimers();
  try {
    document.body.innerHTML = '<button aria-label="Run">Run</button><div id="result"></div>';
    const btn = document.querySelector("button")!, target = document.querySelector("#result")!;
    btn.onclick = () => { target.textContent = "Saved"; };
    let done = false;
    const action = runAction("click",{ref:refOf("Run")}).then(r => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
    expect((await action).verified).toMatchObject({domChanged:true});
    done=false;
    btn.onclick = () => { target.setAttribute("aria-busy","true"); };
    const pending = runAction("click",{ref:refOf("Run")}).then(r => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(400);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect((await pending).verified).toMatchObject({domChanged:true});
  } finally { vi.useRealTimers(); }
});

it("distinguishes blank rich editors from draft text, embeds and unknown editor content", async()=>{
  for(const [markup,dirty] of [["",false],["<p><br></p>",false],["초안",true],["<img>",true],["<custom-editor></custom-editor>",true]] as const){
    document.body.innerHTML='<div contenteditable="true">'+markup+'</div>';
    Object.defineProperty(document.querySelector("div")!,"isContentEditable",{value:true});
    const check=runAction("close-check",{});
    if(dirty)await expect(check).rejects.toMatchObject({details:{unsavedInput:true}});
    else await expect(check).resolves.toMatchObject({executed:false});
  }
});

it("requires payment approval for a click and blocks implicit payment by Enter, including a key alias",async()=>{
  document.body.innerHTML='<form action="/payment" method="post"><input aria-label="이름"><button>진행</button></form>';
  const form=document.querySelector("form")!;
  const submit=vi.fn((e:Event)=>e.preventDefault());
  form.addEventListener("submit",submit);
  const ref=refOf("진행");
  await expect(runAction("click",{ref,mayConfirm:true,generation:10})).rejects.toMatchObject({
    code:"ELEMENT_NOT_INTERACTABLE",details:{executed:false,confirm:{kind:"highRiskClick",risk:"payment"}}
  });
  for(const key of ["Enter","return"])await expect(runAction("press",{ref:refOf("이름"),generation:10,key})).rejects.toMatchObject({
    code:"ELEMENT_NOT_INTERACTABLE",details:{executed:false}
  });
  expect(submit).not.toHaveBeenCalled();
});
