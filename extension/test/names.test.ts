import { accessibleName } from "../src/content/dom";
import { takeSnapshot } from '../src/content/snapshot';

it("names icon links and buttons from nested alt text and aria-label", () => {
  document.body.innerHTML = `<a id="home" href="/"><img alt="쇼핑몰 홈" src="x.png"></a>
    <button id="del"><i aria-label="삭제"></i></button><button id="plain">저장</button>`;
  expect(accessibleName(document.getElementById("home")!)).toBe("쇼핑몰 홈");
  expect(accessibleName(document.getElementById("del")!)).toBe("삭제");
  expect(accessibleName(document.getElementById("plain")!)).toBe("저장");
});

it("names a picture that is itself the button by its alt text", () => {
  document.body.innerHTML = `<img onclick="" alt="송금하기" title="새 창"><map name="m"><area href="/pay" alt="납부 안내"></map><input type="image" alt="검색"><img onclick="" title="닫기">`;
  expect([...document.querySelectorAll("img,area,input")].map(el => accessibleName(el))).toEqual(["송금하기", "납부 안내", "검색", "닫기"]);
});

it('snapshot avoids repeated native label scans while preserving explicit and wrapping labels',()=>{
  document.body.innerHTML='<label for="a">Explicit</label><button id="a">Button</button><label>Wrapping <input></label>'+Array.from({length:500},(_,i)=>`<button>Action ${i}</button>`).join('');
  const labels=vi.spyOn(HTMLButtonElement.prototype,'labels','get');
  try {
    const snap=takeSnapshot({snapshotId:100,frameId:0,maxChars:1000,offset:0,checkLayout:false,query:'Action'});
    expect(snap.elements.length).toBeGreaterThan(0);
    expect(labels.mock.calls.length).toBeLessThan(5);
    const named=takeSnapshot({snapshotId:101,frameId:0,maxChars:1000,offset:0,checkLayout:false});
    expect(named.elements.some(e=>e.name==='Explicit')).toBe(true);
    expect(named.elements.some(e=>e.name==='Wrapping')).toBe(true);
  }finally{labels.mockRestore();}
});

it("names a control inside its label by the label's words, not by its own choices", () => {
  document.body.innerHTML = `<label>연도 <select id="year"><option>2025</option><option>2026</option></select> 기준</label>
    <label>메모 <textarea id="memo">어제 쓴 글</textarea></label>
    <label>부서 <input id="team" list="teams"><datalist id="teams"><option>총무</option></datalist></label>
    <label><select id="bare"><option>가나다순</option></select></label>`;
  const names = { year: "연도 기준", memo: "메모", team: "부서", bare: "가나다순" };
  const seen = takeSnapshot({ snapshotId: 102, frameId: 0, maxChars: 1000, offset: 0, checkLayout: false }).elements;
  Object.entries(names).forEach(([id, name], i) => {
    expect(accessibleName(document.getElementById(id)!)).toBe(name);
    expect(seen[i]!.name).toBe(name);
  });
});
