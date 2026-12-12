import { endWatch, nextChange, observePage, pageQuiet, watchChanges } from '../src/content/observe';
import { highlight } from '../src/content/highlight';

it('attribute changes notify without rescanning the entire document for shadow roots',async()=>{
  document.body.innerHTML='<div id="target"></div>';
  const change=vi.fn(),observer=observePage(change),scan=vi.spyOn(document,'querySelectorAll');
  try {
    document.getElementById('target')!.setAttribute('aria-expanded','true');
    await Promise.resolve();
    expect(change).toHaveBeenCalled();expect(scan).not.toHaveBeenCalledWith('*');
  }finally{observer.disconnect();scan.mockRestore();}
});

describe('pageQuiet', () => {
  const settle = (work: Promise<{ quiet: boolean }>) => { let outcome: { quiet: boolean } | undefined; void work.then(value => { outcome = value; }); return () => outcome; };
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); document.body.innerHTML = '<ul id="list"></ul>'; });
  afterEach(() => { endWatch(); vi.useRealTimers(); });

  it('waits until the page has gone a whole window without a change', async () => {
    const list = document.getElementById('list')!, outcome = settle(pageQuiet(2500, undefined, 400));
    // A list that keeps filling in: each change starts the window again.
    for (let item = 0; item < 3; item++) { await vi.advanceTimersByTimeAsync(300); list.append(document.createElement('li')); await Promise.resolve(); }
    await vi.advanceTimersByTimeAsync(399);
    expect(outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ quiet: true });
  });

  it('answers after one window on a page that is not changing', async () => {
    const outcome = settle(pageQuiet(2500, undefined, 400));
    await vi.advanceTimersByTimeAsync(399);
    expect(outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ quiet: true });
  });

  it('gives up at its limit on a page that never stops changing', async () => {
    const list = document.getElementById('list')!, outcome = settle(pageQuiet(1000, undefined, 400));
    for (let tick = 0; tick < 4; tick++) { await vi.advanceTimersByTimeAsync(200); list.setAttribute('data-tick', String(tick)); await Promise.resolve(); }
    expect(outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(outcome()).toEqual({ quiet: false });
  });

  it('does not wait at all without time to wait, and ends when its command is stopped', async () => {
    expect(await pageQuiet(0)).toEqual({ quiet: false });
    const stop = new AbortController(), outcome = settle(pageQuiet(2500, stop.signal, 400));
    await vi.advanceTimersByTimeAsync(100);
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome()).toEqual({ quiet: false });
  });

  // The agent's input starts a watch. The time the page has been still since it last changed counts
  // toward the quiet window, so a snapshot that follows an action does not wait a whole window again
  // on a page that answered the action and stopped.
  it('after an input the page answered, waits only for what is left of the window since its last change', async () => {
    const list = document.getElementById('list')!;
    watchChanges();
    list.append(document.createElement('li')); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(300);
    const outcome = settle(pageQuiet(2500, undefined, 400));
    await vi.advanceTimersByTimeAsync(99);
    expect(outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ quiet: true });
  });

  it('does not wait when the page has been still for a window since its last change', async () => {
    const list = document.getElementById('list')!;
    watchChanges();
    await vi.advanceTimersByTimeAsync(450);
    list.append(document.createElement('li')); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(100);
    const late = settle(pageQuiet(2500, undefined, 400));
    await vi.advanceTimersByTimeAsync(299);
    expect(late()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(late()).toEqual({ quiet: true });
    expect(await pageQuiet(2500, undefined, 400)).toEqual({ quiet: true });
  });

  it('a page that has not answered the input yet is given a whole window', async () => {
    watchChanges();
    await vi.advanceTimersByTimeAsync(500);
    const outcome = settle(pageQuiet(2500, undefined, 400));
    await vi.advanceTimersByTimeAsync(399);
    expect(outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ quiet: true });
  });

  // The outline drawn around a click's target is put on the page and taken off again by the product.
  it('the outline around a click target is not the page answering: the page still gets a whole window', async () => {
    watchChanges();
    const unmark = highlight(document.getElementById('list')!); await Promise.resolve();
    unmark(); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(450);
    const outcome = settle(pageQuiet(2500, undefined, 400));
    await vi.advanceTimersByTimeAsync(399);
    expect(outcome()).toBeUndefined();
    // Nor does it restart a wait that is already running.
    highlight(document.getElementById('list')!)(); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ quiet: true });
  });

  it('a read that does not follow an input in this document does not count that input\'s quiet time', async () => {
    watchChanges();
    document.getElementById('list')!.append(document.createElement('li')); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(450);
    const outcome = settle(pageQuiet(2500, undefined, 400, false));
    await vi.advanceTimersByTimeAsync(399);
    expect(outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ quiet: true });
  });

  it('a watch ends by itself, and a page nobody acted on waits a whole window', async () => {
    watchChanges();
    document.getElementById('list')!.append(document.createElement('li')); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(5_001);
    const outcome = settle(pageQuiet(2500, undefined, 400));
    await vi.advanceTimersByTimeAsync(399);
    expect(outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toEqual({ quiet: true });
  });

  it('nextChange answers at the first change, or says none came in time', async () => {
    const list = document.getElementById('list')!;
    let seen: boolean | undefined;
    void nextChange(1000).then(value => { seen = value; });
    await vi.advanceTimersByTimeAsync(300);
    expect(seen).toBeUndefined();
    list.append(document.createElement('li')); await Promise.resolve(); await Promise.resolve();
    expect(seen).toBe(true);
    seen = undefined;
    void nextChange(200).then(value => { seen = value; });
    await vi.advanceTimersByTimeAsync(200);
    expect(seen).toBe(false);
    expect(await nextChange(0)).toBe(false);
  });
});
