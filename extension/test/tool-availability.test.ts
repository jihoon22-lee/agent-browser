import { readToolSettings, settingTools, type ToolSettings } from '../src/background/tool-availability';
import { advancedBrowser } from '../src/background/advanced-browser';
import { downloads } from '../src/background/downloads';
import { readBookmarks } from '../src/background/bookmarks';
import type { DebuggerApi, TrustedInput } from '../src/background/trusted-input';
import type { ChromeApi } from '../src/background/chrome-api';
import type { Req } from '../src/protocol/envelope';

const NEW = 'Mozilla/5.0 Chrome/140.0.0.0', OLD = 'Mozilla/5.0 Chrome/120.0.0.0';
afterEach(() => { vi.unstubAllGlobals(); });

it('lists a gated tool exactly when its settings and permissions allow it', () => {
  const all: ToolSettings = { advanced: true, trustedInput: true, bookmarks: true, downloads: true };
  expect(settingTools(all, NEW)).toEqual({ browser_bookmarks: true, browser_pointer: true, browser_dialog: true, browser_downloads: true });
  expect(settingTools({ advanced: false, trustedInput: false, bookmarks: false, downloads: false }, NEW))
    .toEqual({ browser_bookmarks: false, browser_pointer: false, browser_dialog: false, browser_downloads: false });
  expect(settingTools({ ...all, trustedInput: false }, NEW)).toMatchObject({ browser_pointer: false, browser_dialog: false, browser_downloads: true });
  expect(settingTools({ ...all, downloads: false }, NEW)).toMatchObject({ browser_downloads: false, browser_dialog: true });
  expect(settingTools(all, OLD), 'advanced features need Chrome 125').toEqual({ browser_bookmarks: true, browser_pointer: false, browser_dialog: false, browser_downloads: false });
});

const request = (method: string, params: Record<string, unknown>): Req => ({ v: 1, type: 'req', id: crypto.randomUUID(), method, params: { operationId: 'op-1', generation: 1, tabId: 1, ...params } });
/** Settles within a short time; a call still running then was not refused up front. */
const refusal = (call: () => Promise<unknown>) => Promise.race([
  call().then(() => undefined, (error: any) => error),
  new Promise(resolve => setTimeout(() => resolve(undefined), 200)),
]) as Promise<{ code?: string; message?: string } | undefined>;
const settingsRefusal = (error: { code?: string; message?: string } | undefined) =>
  error?.code === 'FORBIDDEN_METHOD' && /Settings|setting|Trusted input is disabled/.test(String(error.message));

// The list must match what the browser actually does, for every combination: a listed tool is not
// refused for a settings reason, and the dialog tool can see a dialog the page opens.
it.each([NEW, OLD].flatMap(ua => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map(bits => [ua, bits] as const)))(
  'on %s with settings %i, a tool is listed exactly when it can work', async (ua, bits) => {
    const on = (bit: number) => (bits & bit) !== 0;
    const advancedOn = on(1), trustedOn = on(2), bookmarksOn = on(4), downloadsOn = on(8);
    vi.stubGlobal('navigator', { userAgent: ua });
    const store: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      permissions: { contains: async ({ permissions }: { permissions: string[] }) => permissions[0] === 'bookmarks' ? bookmarksOn : downloadsOn, onAdded: { addListener: () => {} }, onRemoved: { addListener: () => {} } },
      storage: { session: { get: async (key: string) => ({ [key]: store[key] }), set: async (data: Record<string, unknown>) => { Object.assign(store, data); } } },
      downloads: { onCreated: { addListener: () => {}, removeListener: () => {} }, search: async () => [] },
      bookmarks: { getChildren: async () => [], search: async () => [] },
    });
    const listed = settingTools(await readToolSettings(advancedOn, trustedOn));

    const api = { tabsGet: async () => ({ id: 1, url: 'https://example.test/' }) } as unknown as ChromeApi;
    let debuggerEvent: (tabId: number, method: string, params: Record<string, unknown>) => void = () => {};
    const debug: DebuggerApi = { attach: async () => {}, detach: async () => {}, send: async () => ({}) as any, onDetach: () => () => {}, onEvent: listener => { debuggerEvent = listener as typeof debuggerEvent; return () => {}; } };
    // The worker attaches the debugger only through trusted input.
    const trusted = { isAttached: () => trustedOn } as unknown as TrustedInput;
    // The ensure callback is trusted.ensure in the worker, which declines while trusted input is off.
    const advanced = advancedBrowser(api, debug, trusted, () => advancedOn, async () => trustedOn, async () => true, () => ({ id: 'op-1', generation: 1, tabs: [1] }));
    const signal = new AbortController().signal;
    const tracker = downloads(() => 'op-1', () => advanced.enabled());

    const refused = {
      browser_bookmarks: settingsRefusal(await refusal(() => readBookmarks({ granted: () => chrome.permissions.contains({ permissions: ['bookmarks'] }), children: async () => [], search: async () => [] }, { action: 'list' }))),
      browser_pointer: settingsRefusal(await refusal(() => advanced.handle(request('browser.pointer', { captureId: 'none', x: 1, y: 1 }), signal, () => {}))),
      browser_dialog: await (async () => {
        debuggerEvent(1, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Continue?' });
        const answer = await advanced.handle(request('browser.dialog', { action: 'list' }), signal, () => {}).then(value => value as { dialogs: unknown[] }, error => error);
        return settingsRefusal(answer) || !(answer as { dialogs?: unknown[] }).dialogs?.length;
      })(),
      // The worker checks advanced features before handing a downloads call to the tracker.
      browser_downloads: !advanced.enabled() || settingsRefusal(await refusal(() => tracker.handle({ operationId: 'op-1', action: 'list' }, signal))),
    };
    for (const [tool, isRefused] of Object.entries(refused)) expect(listed[tool], `${tool}: listed ${listed[tool]}, refused ${isRefused}`).toBe(!isRefused);
  });
