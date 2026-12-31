import { downloads, pdfFileName } from '../src/background/downloads';
import { createHandlers } from '../src/background/handlers';
import { memorySessionStore } from '../src/background/dedupe';
import type { ChromeApi } from '../src/background/chrome-api';
import type { Req } from '../src/protocol/envelope';

const PDF = btoa('%PDF-1.4 synthetic page');
const SIZE = atob(PDF).length;
const signal = new AbortController().signal;

/** Chrome's downloads, storage and permissions as savePdf sees them; download id 7 is the saved PDF. */
function world(o: { granted?: boolean; states?: string[]; createdFirst?: boolean } = {}) {
  const stored: Record<string, unknown> = {};
  let created: ((item: any) => void) | undefined;
  const states = [...(o.states ?? ['complete'])];
  const item = (id: number) => ({ id, filename: '/home/person/Downloads/Synthetic page.pdf', state: states.length > 1 ? states.shift()! : states[0]!, danger: 'safe', paused: false, bytesReceived: SIZE, totalBytes: SIZE });
  const download = vi.fn(async (_options: chrome.downloads.DownloadOptions) => {
    // Chrome may announce the new download before download() resolves.
    if (o.createdFirst) await new Promise<void>(resolve => { created?.({ id: 7, filename: '', state: 'in_progress' }); resolve(); });
    return 7;
  });
  vi.stubGlobal('chrome', {
    permissions: { contains: async () => o.granted ?? true, onAdded: { addListener: vi.fn() } },
    storage: { session: { get: async (key: string) => ({ [key]: stored[key] }), set: async (data: any) => { Object.assign(stored, data); } } },
    downloads: { onCreated: { addListener: (fn: any) => { created = fn; } }, download, search: async (q: any) => q.id === 7 ? [item(7)] : [] },
  });
  return { download, stored };
}
function printer(o: { attaches?: boolean; data?: string } = {}) {
  return { ensure: vi.fn(async () => o.attaches ?? true), print: vi.fn(async () => o.data ?? PDF) };
}
const page = (title: string, documents = ['doc-1', 'doc-1']) => ({ title, topDocument: vi.fn(async () => documents.length > 1 ? documents.shift() : documents[0]) });
afterEach(() => vi.unstubAllGlobals());

it('names the file after the page title, safely and always as .pdf', () => {
  expect(pdfFileName('Quarterly: report/2026?')).toBe('Quarterly report 2026.pdf');
  expect(pdfFileName('보고서 | 3분기')).toBe('보고서 3분기.pdf');
  expect(pdfFileName('  ..Report..  ')).toBe('Report.pdf');
  expect(pdfFileName('invoice.PDF')).toBe('invoice.pdf');
  for (const empty of ['', undefined, '???', 'CON', 'lpt1']) expect(pdfFileName(empty)).toBe('page.pdf');
  expect(pdfFileName('x'.repeat(300)).length).toBeLessThanOrEqual(84);
  // The cut never leaves half of a character that takes two UTF-16 units.
  expect(pdfFileName(`${'a'.repeat(79)}🙂 tail`)).toBe(`${'a'.repeat(79)}.pdf`);
});

it('falls back to page.pdf when Chrome refuses the title as a name, and says when nothing was saved', async () => {
  const chrome = world();
  chrome.download.mockRejectedValueOnce(new Error('Invalid filename'));
  const result: any = await downloads(() => 'op', () => true, printer()).savePdf({ operationId: 'op', tabId: 3 }, page('Synthetic'), signal, () => {});
  expect(chrome.download.mock.calls.map(([options]) => options.filename)).toEqual(['Synthetic.pdf', 'page.pdf']);
  expect(result).toMatchObject({ id: 7, complete: true });
  chrome.download.mockRejectedValueOnce(new Error('Invalid filename')).mockRejectedValueOnce(new Error('Download failed'));
  await expect(downloads(() => 'op', () => true, printer()).savePdf({ operationId: 'op', tabId: 3 }, page('Synthetic'), signal, () => {}))
    .rejects.toMatchObject({ code: 'UNSUPPORTED_PAGE', message: expect.stringMatching(/Nothing was saved/) });
});

it('prints the page and saves it as a PDF bound to this operation, returning the name and size', async () => {
  const chrome = world(), print = printer(), started = vi.fn();
  const service = downloads(() => 'op', () => true, print);
  const result: any = await service.savePdf({ operationId: 'op', tabId: 3 }, page('Synthetic: page'), signal, started);
  expect(print.ensure).toHaveBeenCalledWith(3);
  expect(print.print).toHaveBeenCalledWith(3);
  expect(chrome.download).toHaveBeenCalledTimes(1);
  expect(chrome.download.mock.calls[0]![0]).toEqual({ url: `data:application/pdf;base64,${PDF}`, filename: 'Synthetic page.pdf', conflictAction: 'uniquify', saveAs: false });
  expect(started).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ id: 7, filename: 'Synthetic page.pdf', size: SIZE, complete: true, bound: true });
  expect(JSON.stringify(result)).not.toContain('/home/person');
  // The agent made this file, so it needs no binding in the panel to be checked.
  expect(await service.handle({ operationId: 'op', action: 'status', downloadId: 7 }, signal)).toMatchObject({ id: 7, complete: true, bound: true });
  await expect(service.handle({ operationId: 'other', action: 'status', downloadId: 7 }, signal)).rejects.toMatchObject({ code: 'ELEMENT_NOT_INTERACTABLE' });
});

it('stays bound when Chrome announces the download before the save returns', async () => {
  world({ createdFirst: true });
  const service = downloads(() => 'op', () => true, printer());
  await service.savePdf({ operationId: 'op', tabId: 3 }, page('Synthetic'), signal, () => {});
  const listed = await service.list('op');
  expect(listed.downloads).toEqual([expect.objectContaining({ id: 7, bound: true })]);
});

it('refuses without download access or trusted input, before printing anything', async () => {
  let chrome = world({ granted: false }), print = printer();
  await expect(downloads(() => 'op', () => true, print).savePdf({ operationId: 'op', tabId: 3 }, page('x'), signal, () => {}))
    .rejects.toMatchObject({ code: 'FORBIDDEN_METHOD', message: expect.stringMatching(/download access/) });
  expect(print.print).not.toHaveBeenCalled();
  chrome = world(); print = printer({ attaches: false });
  await expect(downloads(() => 'op', () => true, print).savePdf({ operationId: 'op', tabId: 3 }, page('x'), signal, () => {}))
    .rejects.toMatchObject({ code: 'FORBIDDEN_METHOD', message: expect.stringMatching(/정밀 조작.*unavailable for this tab/) });
  expect(print.print).not.toHaveBeenCalled();
  expect(chrome.download).not.toHaveBeenCalled();
});

it('saves nothing when the page changed while it was printed', async () => {
  const chrome = world(), started = vi.fn();
  await expect(downloads(() => 'op', () => true, printer()).savePdf({ operationId: 'op', tabId: 3 }, page('x', ['doc-1', 'doc-2']), signal, started))
    .rejects.toMatchObject({ code: 'STALE_ELEMENT', retry: 'safe' });
  expect(chrome.download).not.toHaveBeenCalled();
  expect(started).not.toHaveBeenCalled();
});

it('refuses a PDF over 12 MiB and anything that is not a PDF', async () => {
  const chrome = world();
  const big = 'JVBERi0' + 'A'.repeat(Math.ceil(12 * 1024 * 1024 * 4 / 3));
  await expect(downloads(() => 'op', () => true, printer({ data: big })).savePdf({ operationId: 'op', tabId: 3 }, page('x'), signal, () => {}))
    .rejects.toMatchObject({ code: 'UNSUPPORTED_PAGE', message: expect.stringMatching(/12 MiB/) });
  await expect(downloads(() => 'op', () => true, printer({ data: btoa('<html>') })).savePdf({ operationId: 'op', tabId: 3 }, page('x'), signal, () => {}))
    .rejects.toMatchObject({ code: 'INTERNAL' });
  expect(chrome.download).not.toHaveBeenCalled();
});

it('returns a save Chrome has not finished as it is, and never saves twice', async () => {
  const chrome = world({ states: ['in_progress'] });
  const result: any = await downloads(() => 'op', () => true, printer()).savePdf({ operationId: 'op', tabId: 3 }, page('x'), signal, () => {}, 300);
  expect(result).toMatchObject({ id: 7, complete: false, state: 'in_progress', bound: true, size: SIZE });
  expect(result.note).toMatch(/status\/wait/);
  expect(chrome.download).toHaveBeenCalledTimes(1);
});

describe('the handler', () => {
  const request = (id = crypto.randomUUID()): Req => ({ v: 1, type: 'req', id, method: 'browser.downloads.savePdf', params: { operationId: 'op', generation: 1, tabId: 1, action: 'savePdf' } });
  const api = {
    tabsGet: async () => ({ id: 1, windowId: 1, url: 'https://example.test/report', title: 'Synthetic report', status: 'complete', active: true }),
    listFrames: async () => [{ frameId: 0, documentId: 'doc-1', url: 'https://example.test/report' }],
    onTabUpdated: () => () => {}, onTabActivated: () => () => {}, onTabRemoved: () => () => {}, onCreatedNavigationTarget: () => () => {},
  } as unknown as ChromeApi;
  const advanced = (enabled: boolean) => ({ enabled: () => enabled, pending: () => undefined, busy: () => false, clear: () => {}, inflight: () => undefined }) as any;

  it('runs savePdf once per request with the tab title and its top document, after the page checks', async () => {
    const savePdf = vi.fn(async (_p: any, page: any) => ({ id: 7, filename: `${page.title}.pdf`, document: await page.topDocument() }));
    const h = createHandlers(api, memorySessionStore(), undefined, undefined, advanced(true), { handle: vi.fn(), savePdf });
    const req = request();
    expect(await h(req)).toEqual({ id: 7, filename: 'Synthetic report.pdf', document: 'doc-1' });
    // A request delivered again is answered from its first outcome: the file is not saved twice.
    expect(await h(req)).toEqual({ id: 7, filename: 'Synthetic report.pdf', document: 'doc-1' });
    expect(savePdf).toHaveBeenCalledTimes(1);
  });

  it('refuses savePdf while precise input is off, though downloads can be checked without it', async () => {
    const savePdf = vi.fn(), handle = vi.fn(async () => ({ downloads: [] }));
    const h = createHandlers(api, memorySessionStore(), undefined, undefined, advanced(false), { handle, savePdf });
    await expect(h(request())).rejects.toMatchObject({ code: 'FORBIDDEN_METHOD', message: expect.stringContaining('정밀 조작') });
    expect(savePdf).not.toHaveBeenCalled();
    expect(await h({ ...request(), method: 'browser.downloads', params: { operationId: 'op', generation: 1, tabId: 1, action: 'list' } })).toEqual({ downloads: [] });
  });
});
