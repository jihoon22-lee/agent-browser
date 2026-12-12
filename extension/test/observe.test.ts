import { observePage, pageQuiet } from '../src/content/observe';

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
  afterEach(() => { vi.useRealTimers(); });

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
});
