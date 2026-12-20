import { runAction } from '../src/content/actions';
import { resetRegistry } from '../src/content/refs';
import { takeSnapshot } from '../src/content/snapshot';

beforeEach(() => { document.body.innerHTML = '<button>Submit</button><button>Drop</button>'; resetRegistry(); });
afterEach(() => vi.unstubAllGlobals());
const refs = () => takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 100, offset: 0, checkLayout: false }).elements.map(element => element.ref);

it.each(['click', 'press', 'drag'])('does not repeat %s when the trusted reply is lost after dispatch', async action => {
  const [ref, toRef] = refs(), target = document.querySelectorAll('button')[action === 'drag' ? 1 : 0]!;
  const type = action === 'drag' ? 'pointerup' : 'click', delivered = vi.fn();
  target.addEventListener(type, delivered);
  vi.stubGlobal('chrome', { runtime: { sendMessage: async () => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    throw new Error('The message port closed before a response was received.');
  } } });
  const result = await runAction(action === 'drag' ? 'click' : action, {
    ref, trusted: true, waitFor: { text: 'Done' },
    ...(action === 'press' ? { key: 'Enter' } : action === 'drag' ? { mode: 'drag', toRef } : {}),
  }).catch(error => ({ error }));
  expect(delivered).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ error: { code: 'EXECUTION_UNKNOWN', retry: 'unsafe' } });
});

it.each([undefined, {}, { ok: false, reason: 'unavailable' }])('does not treat an ambiguous reply %j as proof that no input ran', async answer => {
  const [ref] = refs(), delivered = vi.fn();
  document.querySelector('button')!.addEventListener('click', delivered);
  vi.stubGlobal('chrome', { runtime: { sendMessage: async () => answer } });
  const result = await runAction('click', { ref, trusted: true, waitFor: { text: 'Done' } }).catch(error => ({ error }));
  expect(delivered).not.toHaveBeenCalled();
  expect(result).toMatchObject({ error: { code: 'EXECUTION_UNKNOWN', retry: 'unsafe' } });
});

it('permits one fallback only after an explicit reply that no input was dispatched', async () => {
  const [ref] = refs(), delivered = vi.fn();
  document.querySelector('button')!.addEventListener('click', delivered);
  vi.stubGlobal('chrome', { runtime: { sendMessage: async () => ({ ok: false, reason: 'not-allowed', dispatched: false }) } });
  await expect(runAction('click', { ref, trusted: true, waitFor: { text: 'Done' } })).resolves.toMatchObject({ executed: true, verified: { trusted: false } });
  expect(delivered).toHaveBeenCalledTimes(1);
});

it('honors background cancellation before the separate content cancel arrives', async () => {
  const [ref] = refs(), delivered = vi.fn();
  document.querySelector('button')!.addEventListener('click', delivered);
  vi.stubGlobal('chrome', { runtime: { sendMessage: async () => ({ ok: false, reason: 'not-allowed', dispatched: false, cancelled: true }) } });
  await expect(runAction('click', { ref, trusted: true, waitFor: { text: 'Done' } })).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(delivered).not.toHaveBeenCalled();
});

it.each([0, 50, 100, 150, 200, 250])('lost native-fill replies never duplicate a DOM edit (50 cases starting at %i)',async start=>{
 for(let n=start;n<start+50;n++){
  document.body.innerHTML='<input aria-label="Name">';resetRegistry();const input=document.querySelector('input')!;
  const ref=takeSnapshot({snapshotId:n+1,frameId:0,maxChars:100,offset:0,checkLayout:false}).elements[0]!.ref;
  let inputs=0;input.addEventListener('input',()=>inputs++);
  vi.stubGlobal('chrome',{runtime:{sendMessage:async()=>{input.value='native';input.dispatchEvent(new Event('input'));throw Error('reply lost');}}});
  await expect(runAction('fill',{requestId:'lost-'+n,ref,text:'requested',trusted:true,trustedFrames:true})).rejects.toMatchObject({code:'EXECUTION_UNKNOWN'});
  expect(inputs).toBe(1);expect(input.value).toBe('native');
 }
});

it.each(['press','fill','click'])('preserves incomplete trusted %s metadata',async action=>{
 document.body.innerHTML='<input aria-label="Text">';resetRegistry();const [ref]=refs();
 vi.stubGlobal('chrome',{runtime:{sendMessage:async()=>({ok:true,incomplete:true,keysReleased:false,inputRecoveryRequired:true})}});
 const r=await runAction(action,{requestId:'partial-'+action,ref,...(action==='press'?{key:'Enter'}:{text:''}),trusted:true,trustedFrames:true,waitFor:{text:'done'}});
 expect(r.verified).toMatchObject({incomplete:true,inputRecoveryRequired:true,keysReleased:false});
});

it.each(['click', 'press', 'drag'])('observes the page after a slow trusted %s was delivered, not only while it was in transit', async action => {
  vi.useFakeTimers();
  try {
    const [ref, toRef] = refs();
    // The debugger round trip outlasts the 500 ms window; the page reacts just after delivery.
    vi.stubGlobal('chrome', { runtime: { sendMessage: () => new Promise(resolve => setTimeout(() => {
      setTimeout(() => { document.body.append(document.createElement('p')); }, 200);
      resolve({ ok: true });
    }, 800)) } });
    const pending = runAction(action === 'drag' ? 'click' : action, { ref, trusted: true, operationId: `slow-${action}`,
      ...(action === 'press' ? { key: 'Enter' } : action === 'drag' ? { mode: 'drag', toRef } : {}) });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toMatchObject({ executed: true, verified: { trusted: true, domChanged: true } });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
it('still reports a change that happened while trusted input was in transit', async () => {
  const [ref] = refs();
  vi.stubGlobal('chrome', { runtime: { sendMessage: async () => { document.body.append(document.createElement('p')); return { ok: true }; } } });
  await expect(runAction('click', { ref, trusted: true, operationId: 'fast-click' })).resolves.toMatchObject({ verified: { trusted: true, domChanged: true } });
});

it('exits early at 125ms when visible text appears while a trusted click is in transit', async () => {
  vi.useFakeTimers();
  try {
    const [ref] = refs();
    vi.stubGlobal('chrome', { runtime: { sendMessage: () => new Promise(resolve => setTimeout(() => {
      const p = document.createElement('p'); p.textContent = 'Saved';
      document.body.append(p);
      resolve({ ok: true });
    }, 40)) } });
    let done = false;
    const pending = runAction('click', { ref, trusted: true, operationId: 'fast-trusted-text' }).then(r => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
    expect(await pending).toMatchObject({ executed: true, verified: { trusted: true, domChanged: true } });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('still exits early on DOM click when an attribute change precedes visible text', async () => {
  vi.useFakeTimers();
  try {
    const [ref] = refs(), btn = document.querySelector('button')!;
    btn.addEventListener('click', () => {
      btn.setAttribute('aria-expanded', 'true');
      setTimeout(() => {
        const p = document.createElement('p'); p.textContent = 'Opened';
        document.body.append(p);
      }, 20);
    });
    let done = false;
    const pending = runAction('click', { ref, operationId: 'attr-then-text' }).then(r => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(220);
    expect(done).toBe(true);
    expect(await pending).toMatchObject({ executed: true, verified: { domChanged: true } });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it('trusted click reports toggle checked state and noEffect consistently with DOM click', async () => {
  document.body.innerHTML = '<input type="checkbox" aria-label="Agree"><button>Idle</button>';
  resetRegistry();
  const [cbRef, btnRef] = refs();
  const cb = document.querySelector('input')!;
  vi.stubGlobal('chrome', { runtime: { sendMessage: async (_msg: unknown) => { cb.checked = true; return { ok: true }; } } });
  const toggled = await runAction('click', { ref: cbRef, trusted: true, operationId: 'trusted-cb', waitFor: { text: 'x' } });
  expect(toggled.verified).toMatchObject({ trusted: true, checked: true });
  vi.stubGlobal('chrome', { runtime: { sendMessage: async () => ({ ok: true }) } });
  const idle = await runAction('click', { ref: btnRef, trusted: true, operationId: 'trusted-idle' });
  expect(idle.verified).toMatchObject({ trusted: true, noEffect: true });
});

it('cancels the initial observer before falling back on undispatched trusted press', async () => {
  vi.useFakeTimers();
  try {
    const [ref] = refs();
    vi.stubGlobal('chrome', { runtime: { sendMessage: async () => ({ ok: false, reason: 'not-allowed', dispatched: false }) } });
    const pending = runAction('press', { ref, key: 'Enter', trusted: true, operationId: 'press-fallback' });
    await vi.advanceTimersByTimeAsync(500);
    expect(await pending).toMatchObject({ executed: true, verified: { trusted: false } });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
