import { advancedAvailable } from '../agents/opencode-v1/capabilities';

/** The settings and optional permissions that decide whether a tool can run at all. */
export type ToolSettings = { advanced: boolean; trustedInput: boolean; bookmarks: boolean; downloads: boolean; webmcp: boolean };

/**
 * The tools that cannot work under the current settings, each true when it would work now. The Bridge
 * leaves the false ones out of the MCP tool list. Each line mirrors the code that decides it:
 * `readBookmarks` (bookmarks permission), `gate()` in advanced-browser.ts (advanced features on
 * Chrome 125+), `requireDebugger` there (trusted input as well), the download permission check in
 * downloads.ts, and for dialogs the debugger that only trusted input attaches: without it no dialog
 * is ever recorded, so the tool would only ever answer that there is none. Page WebMCP tools need only
 * their own experimental setting, which the worker checks before asking the page (handlers.ts).
 */
export function settingTools(settings: ToolSettings, userAgent?: string): Record<string, boolean> {
  const advanced = settings.advanced && advancedAvailable(userAgent);
  return {
    browser_bookmarks: settings.bookmarks,
    browser_pointer: advanced && settings.trustedInput,
    browser_dialog: advanced && settings.trustedInput,
    browser_downloads: advanced && settings.downloads,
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
