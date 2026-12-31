import { advancedAvailable } from '../agents/capabilities';

/** The settings and optional permissions that decide whether a tool can run at all. */
export type ToolSettings = { advanced: boolean; trustedInput: boolean; bookmarks: boolean; downloads: boolean; webmcp: boolean };

/**
 * The tools that cannot work under the current settings, each true when it would work now. The Bridge
 * leaves the false ones out of the MCP tool list. Each line mirrors the code that decides it:
 * `readBookmarks` and downloads.ts (their optional permissions), `requireDebugger` in advanced-browser.ts
 * (precise input on Chrome 125+), and for dialogs the debugger itself: without it no dialog is ever
 * recorded, so the tool would only ever answer that there is none. Page WebMCP tools need only their own
 * experimental setting, which the worker checks before asking the page (handlers.ts).
 */
export function settingTools(settings: ToolSettings, userAgent?: string): Record<string, boolean> {
  const precise = settings.advanced && settings.trustedInput && advancedAvailable(userAgent);
  return {
    browser_bookmarks: settings.bookmarks,
    browser_pointer: precise,
    browser_dialog: precise,
    browser_downloads: settings.downloads,
    browser_webmcp: settings.webmcp,
  };
}

const granted = (permission: 'bookmarks' | 'downloads') =>
  chrome.permissions.contains({ permissions: [permission] }).catch(() => false);

/** Reads the optional permissions; the settings come from storage, already read by the caller. */
export async function readToolSettings(advanced: boolean, trustedInput: boolean, webmcp = false): Promise<ToolSettings> {
  const [bookmarks, downloads] = await Promise.all([granted('bookmarks'), granted('downloads')]);
  return { advanced, trustedInput, bookmarks, downloads, webmcp };
}
