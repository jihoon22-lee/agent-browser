// Synthetic local HTTP fixture; never calls a model or an OpenCode executable.
const fs = require('node:fs');
// AGENT_BROWSER_FIXTURE_API=v2: an OpenCode v2 server, which refuses `serve --pure` as v2 does.
const v2 = process.env.AGENT_BROWSER_FIXTURE_API === 'v2';
if (process.argv.includes('--version')) {
  // AGENT_BROWSER_FIXTURE_VERSION=fail: the version check never answers; ..._FAIL_ONCE=<file>: it fails while the file exists, once.
  const once = process.env.AGENT_BROWSER_FIXTURE_VERSION_FAIL_ONCE;
  if (once && fs.existsSync(once)) { fs.unlinkSync(once); process.exit(1); }
  if (process.env.AGENT_BROWSER_FIXTURE_VERSION === 'fail') process.exit(1);
  console.log(v2 ? 'opencode v2.4.5' : '1.18.29'); process.exit(0);
}
const http = require('node:http');
const started = Date.now();
const logfile = process.env.AGENT_BROWSER_FIXTURE_LOG;
function record(event, details = {}) {
  if (!logfile) return;
  try { fs.appendFileSync(logfile, JSON.stringify({ event, pid: process.pid, elapsedMs: Date.now() - started, ...details }) + '\n'); }
  catch { /* Diagnostics must not change fixture server behavior. */ }
}
function redact(text) {
  for (const secret of [process.env.OPENCODE_SERVER_PASSWORD, process.env.OPENCODE_CONFIG_CONTENT]) {
    if (secret) text = text.replaceAll(secret, '[redacted]');
  }
  return text.replace(/Basic\s+[A-Za-z0-9+/=]+/g, 'Basic [redacted]').slice(0, 2048);
}
const writeStderr = process.stderr.write.bind(process.stderr);
process.stderr.write = (chunk, ...args) => { record('stderr', { text: redact(String(chunk)) }); return writeStderr(chunk, ...args); };
function fail(error, event) {
  const code = typeof error.code === 'string' ? error.code : error.name || 'Error';
  record(event, { code }); console.error(`synthetic runtime ${event}: ${code}`); process.exit(1);
}
process.on('uncaughtException', error => fail(error, 'uncaught-exception'));
process.on('unhandledRejection', error => fail(error, 'unhandled-rejection'));
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const authorization = 'Basic ' + Buffer.from(process.env.OPENCODE_SERVER_USERNAME + ':' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64');
const pure = process.argv.includes('--pure');
record('started', { port, node: process.version, api: v2 ? 'v2' : 'v1', pure });
if (v2 && pure) { console.error('unknown option --pure'); process.exit(1); }
const config = () => JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}');
// The Windows runtime harness drives a resident Bridge, which requires a real proxy
// link in addition to HTTP status. Unit tests may deliberately simulate only the HTTP side.
let proxy;
let proxyReady = process.env.AGENT_BROWSER_FIXTURE_PROXY !== '1';
const vsockTimeout = process.env.AGENT_BROWSER_FIXTURE_VSOCK === '1';
function startProxy() {
  const { spawn } = require('node:child_process');
  const { createInterface } = require('node:readline');
  const mcp = v2 ? config().mcp.servers.browser : config().mcp.browser;
  const [executable, ...args] = mcp.command;
  proxy = spawn(executable, args, { env: { ...process.env, ...mcp.environment }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  proxy.on('error', error => fail(error, 'proxy-error'));
  proxy.stdin.on('error', () => { proxyReady = false; });
  proxy.on('exit', () => { proxyReady = false; });
  const send = message => proxy.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  createInterface({ input: proxy.stdout }).on('line', line => {
    const message = JSON.parse(line);
    if (message.id === 1 && message.result?.serverInfo?.name === 'agent-browser') {
      send({ method: 'notifications/initialized' });
      proxyReady = true;
    }
  });
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'runtime-fixture', version: '1' } } });
}
if (!proxyReady && !vsockTimeout) startProxy();
function mcpStatus() {
  if (vsockTimeout && !proxy) return { status: 'failed', error: 'Connection closed. WSL ERROR: UtilAcceptVsock:273: accept4 failed 110' };
  const connected = proxyReady && Date.now() - started >= Number(process.env.AGENT_BROWSER_FIXTURE_MCP_DELAY_MS || 0);
  return { status: process.env.AGENT_BROWSER_FIXTURE_MCP_STATUS || (connected ? 'connected' : 'failed') };
}
const v2Response = path => path === '/api/info' ? { version: '2.4.5' }
  : path === '/openapi.json' ? { paths: { '/api/session': {}, '/api/provider': {}, '/api/event': {}, '/api/mcp': {} } }
  // The browser MCP connects only when the overlay was written in the v2 shape.
  : path === '/api/mcp' ? { data: [{ name: 'browser', status: config().mcp?.servers?.browser ? mcpStatus() : { status: 'failed' } }] }
  : '<!doctype html>';
const server = http.createServer((request, response) => {
  const path = v2 ? (['/api/info', '/openapi.json', '/api/mcp'].find(prefix => request.url.startsWith(prefix)) || 'other')
    : request.url.startsWith('/doc') ? '/doc' : request.url.startsWith('/global/health') ? '/global/health' : request.url.startsWith('/config') ? '/config' : request.url.startsWith('/mcp') ? '/mcp' : 'other';
  // AGENT_BROWSER_FIXTURE_AUTH=reject: a server that refuses the managed credentials.
  const authenticated = process.env.AGENT_BROWSER_FIXTURE_AUTH !== 'reject' && request.headers.authorization === authorization;
  record('request', { path, authenticated });
  if (!authenticated) { response.writeHead(401); response.end(); return; }
  response.setHeader('Content-Type', 'application/json');
  if (vsockTimeout && request.method === 'POST') {
    const url = new URL(request.url, 'http://127.0.0.1');
    const correct = url.pathname === (v2 ? '/api/experimental/mcp/browser/connect' : '/mcp/browser/connect')
      && url.searchParams.get(v2 ? 'location[directory]' : 'directory') === process.env.ATTACH_EXPECTED_DIRECTORY;
    record('reconnect', { correct, duplicate: Boolean(proxy) });
    if (!correct || proxy) { response.writeHead(409); response.end(); return; }
    startProxy();
    response.writeHead(v2 ? 204 : 200);
    response.end(v2 ? '' : 'true');
    return;
  }
  if (v2) { response.end(JSON.stringify(v2Response(path))); return; }
  response.end(JSON.stringify(path === '/doc'
    ? (process.env.AGENT_BROWSER_FIXTURE_DOC === 'not-v1' ? { paths: { '/api/session': {} } } : { paths: { '/session': {}, '/provider': {}, '/event': {}, '/mcp': {} } })
    : path === '/mcp' ? { browser: mcpStatus() } : path === '/config' ? JSON.parse(process.env.OPENCODE_CONFIG_CONTENT || '{}') : { healthy: true, version: '1.18.29' }));
});
server.on('error', error => fail(error, 'listen-error'));
setTimeout(() => server.listen(port, '127.0.0.1', () => record('listening', { port })), 500);
// AGENT_BROWSER_FIXTURE_EXIT_MS: the server stops by itself, so a failing start ends without the 60-second wait.
if (process.env.AGENT_BROWSER_FIXTURE_EXIT_MS) setTimeout(() => { record('exit'); process.exit(3); }, Number(process.env.AGENT_BROWSER_FIXTURE_EXIT_MS));
// A test failure must not leave a synthetic child behind if a broken ownership
// check prevents Manager::stop_all from recognizing it. Each test owns this file.
if (logfile) setInterval(() => { if (!fs.existsSync(__filename)) process.exit(0); }, 250).unref();
process.on('SIGTERM', () => { record('stopping'); proxy?.stdin.end(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500).unref(); });
