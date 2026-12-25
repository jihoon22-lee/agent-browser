import { takeSnapshot } from "../src/content/snapshot";
import { resetRegistry } from "../src/content/refs";
const opts = { snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false };
beforeEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; resetRegistry(); });

const orders = `<h1>주문 목록</h1><p>배송 안내 문단입니다.</p><table>
  <tr><td>A-1001</td><td>무선 마우스</td><td><button>취소</button></td></tr>
  <tr><td>A-1002</td><td>키보드</td><td><button>취소</button></td></tr></table>
  <a href="/help">고객센터</a>`;

it("matches a control by the text of its row", () => {
  document.body.innerHTML = orders;
  const result = takeSnapshot({ ...opts, query: "a-1002" });
  const buttons = result.elements.filter(e => e.role === "button");
  expect(buttons).toHaveLength(1);
  expect(buttons[0]!.name).toBe("취소");
  expect(result.query).toBe("a-1002");
  expect(result.text.content).toContain("A-1002");
  expect(result.text.content).not.toContain("배송 안내");
});

it("matches names, values and links and keeps refs bound like a full snapshot", () => {
  document.body.innerHTML = orders + `<input aria-label="메모" value="고객센터 문의">`;
  const result = takeSnapshot({ ...opts, query: "고객센터" });
  expect(result.elements.map(e => e.name).sort()).toEqual(["고객센터", "메모"]);
  expect(result.elements.every(e => /^s.+f0e\w+$/.test(e.ref))).toBe(true);
  expect(result.elementsTotal).toBe(2);
});

it("reports no match instead of the whole page", () => {
  document.body.innerHTML = orders;
  const result = takeSnapshot({ ...opts, query: "없는말" });
  expect(result.elements).toEqual([]);
  expect(result.text.content).toBe("");
  expect(result.limits).toContain("query-no-match");
});

it("leaves the snapshot unchanged without a query", () => {
  document.body.innerHTML = orders;
  const plain = takeSnapshot(opts);
  expect(plain.elements.filter(e => e.role === "button")).toHaveLength(2);
  expect(plain.query).toBeUndefined();
});

it("never matches the hidden value of a password field", () => {
  document.body.innerHTML = `<label>비밀번호 <input type="password" aria-label="비밀번호" value="hunter2-secret"></label>`;
  const result = takeSnapshot({ ...opts, query: "hunter2" });
  expect(result.elements).toEqual([]);
  expect(result.limits).toContain("query-no-match");
});

it("returns the part of a long line around the match", () => {
  document.body.innerHTML = `<p>${"앞부분 설명입니다. ".repeat(80)}주문 A-1002 처리 완료 ${"뒷부분 설명입니다. ".repeat(80)}</p>`;
  const result = takeSnapshot({ ...opts, query: "a-1002" });
  expect(result.text.content).toContain("A-1002");
  expect(result.text.content.length).toBeLessThanOrEqual(302);
});

it("does not treat a large parent as a row", () => {
  document.body.innerHTML = `<main><p>주문 A-1003 ${"긴 소개 문단. ".repeat(40)}</p><button>저장</button><button>닫기</button></main>`;
  const result = takeSnapshot({ ...opts, query: "a-1003" });
  expect(result.elements.filter(e => e.role === "button")).toEqual([]);
});

it("reads each row's text once even for many controls in it", () => {
  document.body.innerHTML = `<ul><li>${Array.from({ length: 300 }, (_, i) => `<a href="#${i}">링크 ${i}</a>`).join(" ")}</li></ul>`;
  // Count a representative text read, independently of how the composed tree is traversed.
  const reads = vi.spyOn(document.querySelector('a')!.firstChild!, 'nodeValue', 'get');
  takeSnapshot({ ...opts, query: "링크 299" });
  expect(reads).toHaveBeenCalledTimes(1);
});

it("reads a row's rendered text: script text does not match, and cells stay separate words", () => {
  document.body.innerHTML = `<table><tr><td>주문</td><td><button>취소</button></td><td><script>var id="A-1002"</script></td></tr>
    <tr><td>A</td><td>1003</td><td><button>보기</button></td></tr></table>`;
  expect(takeSnapshot({ ...opts, query: "A-1002" }).elements.filter(e => e.role === "button")).toEqual([]);
  expect(takeSnapshot({ ...opts, query: "a 1003" }).elements.filter(e => e.role === "button").map(e => e.name)).toEqual(["보기"]);
});

it("keeps words split by inline tags together while cells stay apart", () => {
  document.body.innerHTML = `<table><tr><td><mark>A-10</mark>02</td><td><button>취소</button></td></tr>
    <tr><td><b>홍길동</b>님</td><td><button>보기</button></td></tr></table>`;
  expect(takeSnapshot({ ...opts, query: "A-1002" }).elements.filter(e => e.role === "button").map(e => e.name)).toEqual(["취소"]);
  expect(takeSnapshot({ ...opts, query: "홍길동님" }).elements.filter(e => e.role === "button").map(e => e.name)).toEqual(["보기"]);
});

it('does not walk the text of unrelated plain cards for a missing query',()=>{
  document.body.innerHTML=Array.from({length:500},(_,i)=>`<div><span>Record ${i}</span><button>Action ${i}</button></div>`).join('');
  const walk=document.createTreeWalker.bind(document);let cardReads=0;
  vi.spyOn(document,'createTreeWalker').mockImplementation((root:Node,...rest:any[])=>{if(root instanceof Element&&root.tagName==='DIV'&&(rest[0]&NodeFilter.SHOW_TEXT))cardReads++;return walk(root,...rest);});
  expect(takeSnapshot({...opts,query:'missing-record'}).elements).toEqual([]);
  expect(cardReads).toBe(0);
});
it('a cheap query prefilter never hides text joined around omitted script nodes',()=>{
  document.body.innerHTML='<div>A<script>noise</script>B<button>View</button></div>';
  expect(takeSnapshot({...opts,query:'AB'}).elements.some(e=>e.name==='View')).toBe(true);
});
it('matches shadow DOM row text and exposes ARIA table/grid refs in snapshots',()=>{
  document.body.innerHTML='<div role="table" aria-label="매출표"><div role="row"><div role="cell">1월</div></div></div>';
  const host=document.createElement('div');
  host.setAttribute('role','row');
  const shadow=host.attachShadow({mode:'open'});
  shadow.innerHTML='<span>주문 S-9001</span><button>상세</button>';
  document.body.appendChild(host);
  const full=takeSnapshot(opts);
  expect(full.elements.some(e=>e.role==='table'&&e.name==='매출표'&&e.ref.length>0)).toBe(true);
  const queried=takeSnapshot({...opts,query:'S-9001'});
  expect(queried.elements.some(e=>e.role==='button'&&e.name==='상세')).toBe(true);
});

it("counts skipped fields without fingerprinting all their values and preserves them for a diff", () => {
  document.body.innerHTML = '<input aria-label="First"><input aria-label="Second" value="old">';
  const field = document.querySelectorAll("input")[1]!;
  const reads = vi.spyOn(field, "value", "get");
  const first = takeSnapshot({...opts, maxElements:1});
  expect(first.elementsTotal).toBe(2);
  expect(reads).not.toHaveBeenCalled();
  field.value = "new";
  const diff = takeSnapshot({...opts,since:1,snapshotId:2});
  expect(diff.elements).toMatchObject([{name:"Second",value:"new",change:"added"}]);
  expect(diff.limits).toContain("since-unshown-added");
});

it("searches the complete accessible name without returning a longer field or flagging a nonmatch as clipped", () => {
  const label = "소개 ".repeat(100) + "서울역 지점";
  document.body.innerHTML = '<button aria-label="' + label + '">Go</button>';
  const found = takeSnapshot({...opts,query:"서울역 지점"});
  expect(found.elements).toHaveLength(1);
  expect(found.elements[0]!.name.length).toBeLessThanOrEqual(80);
  expect(found.limits).toContain("element-fields-truncated");
  const missing = takeSnapshot({...opts,snapshotId:2,query:"no such place"});
  expect(missing.limits).not.toContain("element-fields-truncated");
});

it("uses a browser visibility check without materializing layout rectangles for every control", () => {
  document.body.innerHTML = '<button>Listed</button><button>Collapsed</button><div hidden><button>Hidden</button></div>';
  const buttons = [...document.querySelectorAll("button")];
  const rects = buttons.map(button => vi.spyOn(button,"getClientRects"));
  for (const button of buttons) button.checkVisibility = opts => opts?.checkVisibilityCSS === true && button.textContent !== "Collapsed";
  const found = takeSnapshot({...opts,checkLayout:true});
  expect(found.elements.map(e=>e.name)).toEqual(["Listed"]);
  for (const spy of rects) expect(spy).not.toHaveBeenCalled();
});

it("rules out row text once on a plain document without dropping attribute-only matches", () => {
  document.body.innerHTML = '<main>' + '<div><span>Other</span><button>Action</button></div>'.repeat(80)
    + '<input aria-label="Only in a label"><a href="/only-in-a-label">More</a></main><script>boot()</script>';
  const reads = vi.spyOn(HTMLDivElement.prototype, "textContent", "get");
  const result = takeSnapshot({...opts, query:"Only in a label"});
  expect(result.elements.map(e => e.name)).toEqual(["Only in a label"]);
  expect(reads.mock.calls.length).toBeLessThan(3);
});

it("finds a sibling control when the row label comes from a nested open shadow root", () => {
  document.body.innerHTML = '<ul><li><span></span><button>Open</button></li></ul>';
  document.querySelector("span")!.attachShadow({mode:"open"}).textContent = "Item B-12";
  expect(takeSnapshot({...opts, query:"B-12"}).elements.map(e => e.name)).toEqual(["Open"]);
});

it("does not let adjacent row text change case folding at a word boundary", () => {
  document.body.innerHTML = '<ul><li><span>ΟΣ</span><div><button>Open</button></div></li></ul>';
  expect(takeSnapshot({...opts, query:"ΟΣ"}).elements.map(e => e.name)).toEqual(["Open"]);
});

it("reuses a container's style without retaining a style for every row in a native layout scan", async () => {
  const dom = await import("../src/content/dom");
  const cache = dom.createStyleCache();
  vi.spyOn(dom, "createStyleCache").mockReturnValue(cache);
  document.body.innerHTML = '<main>' + '<div><span>Row</span><button>Action</button></div>'.repeat(40)
    + '<section style="cursor:pointer"><span>Details</span></section><span>Plain</span>'
    + '<div style="display:none"><button>Hidden</button></div></main>';
  for (const el of document.querySelectorAll("*")) el.checkVisibility = () => true;
  const rows = [...document.querySelectorAll("main > div")];
  const read = vi.spyOn(window, "getComputedStyle");
  const result = takeSnapshot({ ...opts, checkLayout: true, maxElements: 2, includeText: false });
  expect(result.elementsTotal).toBe(41);
  expect(rows.slice(2).every(row => read.mock.calls.filter(([el]) => el === row).length === 1)).toBe(true);
  expect(rows.slice(2).filter(row => cache.style.has(row))).toHaveLength(0);
});

it("avoids per-button rendered text reads for a proven miss on plain visible rows", () => {
  document.body.innerHTML = "<main>" + "<div><span>Record</span><button>Action</button></div>".repeat(40)
    + '<button aria-label="Ticket">Other</button><button value="Ticket">Save</button></main>';
  for (const el of document.querySelectorAll("*")) el.checkVisibility = () => true;
  const read = vi.fn(() => "Action");
  for (const button of document.querySelectorAll("div button")) {
    Object.defineProperty(button, "innerText", { get: read });
  }
  // Emulate Chrome's single native innerText read on the body. jsdom otherwise
  // implements no innerText and forces the fallback walk over every button.
  Object.defineProperty(document.body, "innerText", { value: document.body.textContent, configurable: true });
  try {
    const result = takeSnapshot({ ...opts, checkLayout: true, query: "ticket" });
    expect(result.elements.map(e => e.name)).toEqual(["Ticket", "Save"]);
    expect(read).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(document.body, "innerText");
  }
});

it("uses the page's rendered text and real labels when looking for simple buttons", () => {
  document.body.innerHTML = '<label>승인 번호 <button>OK</button></label><button>Continue</button>';
  for (const el of document.querySelectorAll("*")) el.checkVisibility = () => true;
  expect(takeSnapshot({ ...opts, checkLayout: true, query: "승인 번호" }).elements).toHaveLength(1);
  document.body.innerHTML = "<button>item</button>";
  const button = document.querySelector("button")!;
  button.checkVisibility = () => true;
  Object.defineProperty(document.body, "innerText", { value: "ＩＴＥＭ", configurable: true });
  Object.defineProperty(button, "innerText", { value: "ＩＴＥＭ" });
  try {
    expect(takeSnapshot({ ...opts, checkLayout: true, query: "ＩＴＥＭ" }).elements).toHaveLength(1);
  } finally {
    Reflect.deleteProperty(document.body, "innerText");
  }
});
