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
it('answers at once on an ordinary page, where reading the text costs next to nothing', async () => {
  const waiting = waitFor({ text: 'Shipment ready', timeoutMs: 1000 });
  const began = Date.now();
  document.body.append(Object.assign(document.createElement('p'), { textContent: 'Shipment ready' }));
  expect(await waiting).toMatchObject({ verified: { met: 'text' } });
  expect(Date.now() - began).toBeLessThan(80);
});
it('still notices a removed element at once: only the text reading is paced', async () => {
  document.body.innerHTML = '<button id="gone">x</button>';
  const node = document.getElementById('gone')!;
  const refs = await import('../src/content/refs');
  const resolve = vi.spyOn(refs, 'resolveRef').mockReturnValue(node as any);
  try {
    const waiting = waitFor({ refGone: 'e1', timeoutMs: 1000 });
    const began = Date.now();
    node.remove();
    expect(await waiting).toMatchObject({ verified: { met: 'refGone' } });
    expect(Date.now() - began).toBeLessThan(80);
  } finally { resolve.mockRestore(); }
});
