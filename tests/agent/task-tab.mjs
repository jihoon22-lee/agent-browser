// Runner-side preparation of a task's start tab, done with the runner's own MCP client outside the run window:
// close fixture tabs that earlier runs opened, then load the start page fresh (after the seeded reset).
const fixtureTabOf = (tab, fixtureUrl) => { try { return new URL(tab.url).origin === fixtureUrl; } catch { return false; } };

/** `call(name, args)` returns a ToolOutcome. `tabs` is the current tab list; `keep` holds tab ids that
 * existed before the first run and are never closed. Throws if any step fails; the operation is always released. */
export async function prepareTaskTab(call, { fixtureUrl, startPage, tabId, tabs, keep = new Set() }) {
  if (!tabs.some(tab => tab.tabId === tabId)) throw new Error('The task tab is no longer open');
  const steps = [];
  const step = async (name, args, allowed = []) => {
    const outcome = await call(name, args);
    steps.push({ tool: name, ...(args.action ? { action: args.action } : {}), ok: outcome.ok, ...(outcome.ok ? {} : { code: outcome.error?.code ?? null }) });
    if (!outcome.ok && !allowed.includes(outcome.error?.code)) throw new Error('Task tab preparation failed at ' + name + (args.action ? ' ' + args.action : '') + ': ' + (outcome.error?.code ?? 'unknown'));
    return outcome;
  };
  const extras = tabs.filter(tab => tab.tabId !== tabId && !keep.has(tab.tabId) && fixtureTabOf(tab, fixtureUrl)).map(tab => tab.tabId);
  // The previous run's client has exited, but a Code Mode script need not return the operation id the runner's
  // post-run cleanup releases by, and the Bridge keeps such an operation. BROWSER_BUSY names it; release it once.
  let attached = await step('browser_tabs', { action: 'attach', tabId }, ['BROWSER_BUSY']);
  const stale = attached.ok ? null : attached.error?.details?.operationId;
  if (!attached.ok) {
    if (typeof stale !== 'string') throw new Error('Task tab preparation failed at browser_tabs attach: BROWSER_BUSY without an operation id');
    await step('browser_tabs', { action: 'release', operationId: stale });
    attached = await step('browser_tabs', { action: 'attach', tabId });
  }
  const { operationId } = attached;
  let failure;
  try {
    for (const extra of extras) {
      await step('browser_tabs', { action: 'switch', operationId, tabId: extra });
      await step('browser_snapshot', { operationId, maxChars: 200 });
      // Close refuses a tab with typed form input, so leave such a page first (index.html has no form).
      await step('browser_navigate', { operationId, url: fixtureUrl + '/index.html' });
      await step('browser_snapshot', { operationId, maxChars: 200 });
      await step('browser_tabs', { action: 'close', operationId });
    }
    if (extras.length) await step('browser_tabs', { action: 'switch', operationId, tabId });
    // An observation of the current document must precede a write; an unreadable page is its own observation.
    await step('browser_snapshot', { operationId, maxChars: 200 }, ['UNSUPPORTED_PAGE']);
    await step('browser_navigate', { operationId, url: fixtureUrl + '/' + startPage });
  } catch (error) { failure = error; }
  // A held operation would make the model's first attach fail with BROWSER_BUSY.
  try { await step('browser_tabs', { action: 'release', operationId }); } catch (error) { failure ??= error; }
  if (failure) throw failure;
  return { closedTabs: extras, releasedStale: stale ?? null, steps };
}
