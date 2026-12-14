import { textConditions, waitFor } from '../src/content/wait';

// A person waits for the words they see. Case from text-transform, the tab between table cells and a
// non-breaking space are not part of those words; browser_snapshot's query already ignores them.
beforeEach(() => { document.body.innerHTML = '<h2>ORDER COMPLETE</h2><pre>A-1001\tPending</pre><p>Thank you for   your order</p>'; });

it.each(['Order complete', 'A-1001 Pending', 'Thank you for your order'])('finds "%s" as it reads on screen', async text => {
  expect(textConditions({ text })).toEqual({ text: true });
  expect(await waitFor({ text, timeoutMs: 200 })).toMatchObject({ verified: { met: 'text' } });
});
it('applies the same reading to textGone and still misses different words', () => {
  expect(textConditions({ textGone: 'order complete' })).toEqual({ textGone: false });
  expect(textConditions({ text: 'Order cancelled', textGone: 'Order cancelled' })).toEqual({ text: false, textGone: true });
});

// A large page that keeps changing (a ticking clock beside a long table) must not re-read the whole page on every change.
it('reads a costly page text a bounded number of times while the page keeps changing, and still notices the words', async () => {
  const snapshot = await import('../src/content/snapshot');
  const original = snapshot.pageText;
  // Stands in for a large page: each read takes about 6 ms.
  const read = vi.spyOn(snapshot, 'pageText').mockImplementation(root => { const until = performance.now() + 6; while (performance.now() < until) { /* busy */ } return original(root); });
  try {
    const waiting = waitFor({ text: 'Shipment ready', timeoutMs: 5000 });
    const ticker = document.createElement('p'); document.body.append(ticker);
    const began = performance.now();
    for (let tick = 0; tick < 40; tick++) { ticker.textContent = `tick ${tick}`; await new Promise(resolve => setTimeout(resolve, 2)); }
    // Each read of 6 ms or more is followed by a pause of at least 60 ms; unpaced, all 40 changes would be read.
    const allowed = 2 + Math.ceil((performance.now() - began) / 60);
    expect(read.mock.calls.length).toBeLessThanOrEqual(allowed);
    expect(read.mock.calls.length).toBeLessThan(40);
    ticker.textContent = 'Shipment ready';
    expect(await waiting).toMatchObject({ verified: { met: 'text' } });
  } finally { read.mockRestore(); }
});
// With frozen clocks a read costs nothing and no timer can fire (no 250 ms poll, no pause), so an
// answer that arrives at all came from the page change itself. Wall-clock bounds failed under CI load.
async function answeredWithoutAnyTimer(start: () => Promise<Record<string, unknown>>, change: () => void) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  try {
    let answer: Record<string, unknown> | undefined;
    start().then(value => { answer = value; }, () => {});
    change();
    for (let turn = 0; turn < 20 && !answer; turn++) await Promise.resolve();
    return answer;
  } finally { vi.useRealTimers(); }
}
it('answers at once on an ordinary page, where reading the text costs next to nothing', async () => {
  const answer = await answeredWithoutAnyTimer(() => waitFor({ text: 'Shipment ready', timeoutMs: 1000 }),
    () => document.body.append(Object.assign(document.createElement('p'), { textContent: 'Shipment ready' })));
  expect(answer).toMatchObject({ verified: { met: 'text' } });
});
it('still notices a removed element at once: only the text reading is paced', async () => {
  document.body.innerHTML = '<button id="gone">x</button>';
  const node = document.getElementById('gone')!;
  const refs = await import('../src/content/refs');
  const resolve = vi.spyOn(refs, 'resolveRef').mockReturnValue(node as any);
  try {
    const answer = await answeredWithoutAnyTimer(() => waitFor({ refGone: 'e1', timeoutMs: 1000 }), () => node.remove());
    expect(answer).toMatchObject({ verified: { met: 'refGone' } });
  } finally { resolve.mockRestore(); }
});
// A wait that names no condition is a pause: the model asked to wait that long. Refusing it cost a turn.
it('a wait with no condition waits its timeoutMs, at most ten seconds, one second when none is given', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  try {
    for (const [p, ms] of [[{ timeoutMs: 3000 }, 3000], [{}, 1000], [{ timeoutMs: 30000 }, 10000]] as const) {
      let answer: Record<string, unknown> | undefined;
      void waitFor({ ...p }).then(value => { answer = value; });
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(answer).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toMatchObject({ executed: false, verified: { waitedMs: ms } });
    }
  } finally { vi.useRealTimers(); }
});

it("distinguishes new text from an existing match and skips hidden controls", () => {
  document.body.innerHTML = '<button hidden>Next</button><span>Existing</span>';
  expect(textConditions({newText:"Existing",beforeTextCount:1,element:"Next",elementGone:"Next"}))
    .toEqual({newText:false,element:false,elementGone:true});
  document.querySelector("button")!.hidden=false;
  document.querySelector("span")!.textContent += " Existing";
  expect(textConditions({newText:"Existing",beforeTextCount:1,element:"Next"})).toEqual({newText:true,element:true});
});

it("compares full control names even if the snapshot clips them", () => {
  const start = "a".repeat(80);
  document.body.innerHTML = "<button>" + start + " ending</button>";
  expect(textConditions({element:start,elementGone:start+" ending"})).toEqual({element:false,elementGone:false});
});

it("checks the same unique option as select, never a label hiding the real value", async () => {
  document.body.innerHTML = '<select><option value="a">B</option><option value="B">Other</option><option value="c">Other</option></select>';
  const select = document.querySelector("select")!;
  const resolve = vi.spyOn(await import('../src/content/refs'), 'resolveRef').mockReturnValue(select);
  try {
    const check = (option:string) => textConditions({ref:"r1",option}).option;
    expect(check("B")).toBe(false);
    select.selectedIndex = 1;
    expect(check("B")).toBe(true);
    expect(check("Other")).toBe(false);
    expect(check("Loading")).toBe(false);
  } finally { resolve.mockRestore(); }
});
