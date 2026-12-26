/** Synthetic OpenCode v2.4.5 HTTP/SSE fixture for UI and E2E verification. No model or OpenCode process is called. */
import { listenLocal } from './loopback.mjs';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export async function startOpenCodeV2Fixture({ responseDelayMs = 30, omitPaths = [] } = {}) {
  const password = randomBytes(16).toString('hex');
  const username = 'opencode';
  const auth = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
  const streams = new Set();
  const logStreams = new Map();
  const timers = new Set();
  let sequence = 0;
  const next = (prefix) => prefix + '_' + String(++sequence).padStart(6, '0');
  const directory = '/synthetic/workspace-v2';

  const state = {
    sessions: [],
    messages: new Map(),
    forms: [],
    permissions: [],
    savedPermissions: [
      { id: 'rule_1', action: 'browser_read', resource: '*', scope: 'workspace', decision: 'allow' },
    ],
    active: new Set(),
    inbox: new Map(),
    jobs: [],
    silentJobCancel: false,
    artifacts: new Map(),
    instructions: new Map(),
    requests: [],
    replies: [],
    eventLog: new Map(),
    vcs: { branch: 'feat/v2-preview', status: [{ path: 'README.md', status: 'modified' }] },
    usageLimits: {
      workspace: { id: 'ws_1', name: 'Synthetic', usageURL: 'https://opencode.ai/usage' },
      go: {
        rolling: { percent: 35, limited: false, resetsAt: Date.now() + 3600_000 },
        weekly: { percent: 52, limited: false, resetsAt: Date.now() + 86400_000 },
        monthly: { percent: 18, limited: false, resetsAt: Date.now() + 86400_000 * 10 },
      },
      budgets: [
        { id: 'b1', limit: 10.0, spent: 2.45, scope: 'combined', per: 'set', coverage: 'all' },
      ],
    },
    seqBySession: new Map(),
    modelsCalled: 0,
    failNextCompaction: false,
    logReplayDelayMs: 0,
    // Opt-in, as real 2.4.5/2.5.1 boot a location (measured): the first GET /api/command lists only the built-ins,
    // custom commands appear `delayMs` later and `command.updated` announces them (unless `announce` is false,
    // standing in for a panel that subscribed after the event). Set it to start a fresh "boot".
    commandLoad: null,
    // Real 2.4.5/2.5.1 MCP (measured): GET /api/mcp data:[{name, status:{status, error?}}]; POST .../connect answers 204,
    // restarts a connected server's process and announces each change with mcp.status.changed {server}. A server whose
    // process died stays `failed` on its own. `mcpBroken` names servers whose process cannot start.
    mcp: [{ name: 'browser', status: { status: 'connected' } }],
    mcpBroken: new Set(),
    mcpConnects: [],
    // Opt-in, as real 2.4.5/2.5.1 boot a location (measured): the first GET /api/vcs is empty and the branch is there
    // about 3 s later. This many upcoming reads answer {branch:{}}.
    vcsEmptyReads: 0,
    // Real 2.4.5/2.5.1 automations (measured): create {name, sessionID, trigger: every (1 minute or more) | cron | at,
    // action: {type:"prompt", prompt, to?}}; without `to` the prompt goes to `sessionID`. No automation event exists, so
    // a client re-reads. `automationRuns` logs run-now calls; the fixture never calls a model for them.
    automations: [],
    automationRuns: [],
    // Project files written through /api/experimental/fs/write, by absolute path; read back through /api/fs/read.
    files: new Map(),
    fileListDelayMs: 100,
    // GET /api/project (no location) answers a bare array of {id, canonical, vcs, time, sandboxes} (2.4.5/2.5.1 spec).
    projects: [
      { id: 'synthetic-v2', canonical: directory, vcs: 'git', time: { created: 1_765_000_000_000, updated: 1_765_100_000_000 }, sandboxes: [] },
      { id: 'synthetic-v2-other', canonical: '/synthetic/other-v2', vcs: 'git', time: { created: 1_765_000_000_000, updated: 1_765_100_000_000 }, sandboxes: [] },
    ],
  };

  const tokens = { input: 24, output: 11, reasoning: 3, cache: { read: 8, write: 0 } };
  const model = {
    id: 'fixture',
    modelID: 'fixture',
    providerID: 'fixture',
    name: '합성 v2 모델',
    family: 'fixture',
    status: 'active',
    enabled: true,
    capabilities: {
      temperature: true,
      tools: true,
      input: ['text', 'image', 'pdf'],
      output: ['text'],
    },
    limit: { context: 16384, input: 14000, output: 2048 },
    variants: [{ id: 'brief', settings: {} }, { id: 'deep', settings: {} }],
  };
  const alternateModel = { ...model, id: 'alternate', modelID: 'alternate', name: '대체 v2 모델' };
  const hiddenModel = { ...model, providerID: 'unavailable', id: 'hidden', modelID: 'hidden', name: '노출 금지 v2 모델', enabled: false };
  const providers = [
    { id: 'fixture', name: '합성 v2 제공자', activation: 'enabled' },
    { id: 'unavailable', name: '미연결 제공자', activation: 'disabled' },
  ];
  const agents = [
    { id: 'build', name: 'build', description: '기본 빌드 에이전트', mode: 'primary', native: true },
    { id: 'plan', name: 'plan', description: '계획 에이전트', mode: 'primary', native: true },
    { id: 'custom-v2', name: 'custom-v2', description: '사용자 v2 에이전트', mode: 'all' },
  ];
  // Real 2.4.5/2.5.1 (measured) list config (`commands` key), project and global file commands next to the built-ins,
  // but load them asynchronously: see `state.commandLoad`.
  const builtinCommands = [
    { name: 'init', description: 'guided AGENTS.md setup', template: 'Create or update AGENTS.md. $ARGUMENTS' },
    { name: 'review', description: 'review changes [commit|branch|pr], defaults to uncommitted', template: 'Review changes. $ARGUMENTS' },
    { name: 'goal', description: 'keep working until an objective is met [pause|resume|clear]', template: 'Goal: $ARGUMENTS' },
  ];
  const commands = [
    ...builtinCommands,
    { name: 'command-v2', source: 'command', description: '합성 v2 커맨드', template: 'v2 $ARGUMENTS' }, // config command
    { name: 'file-v2', source: 'command', description: '합성 v2 파일 커맨드', template: '파일 커맨드 $ARGUMENTS' }, // .opencode/command/file-v2.md
  ];
  const skills = [
    { id: 'skill-v2-a2ui', name: 'v2-skill', description: 'v2 네이티브 스킬', path: '/synthetic/skills/v2/SKILL.md', content: '# v2 스킬\n요약을 작성한다.' },
  ];

  const spec = JSON.parse(await readFile(new URL('../../docs/reference/opencode-2.4.5-openapi.json', import.meta.url), 'utf8'));
  for (const omitted of omitPaths) delete spec.paths?.[omitted];

  const emit = (type, data, sessionID = data?.sessionID) => {
    let durable;
    if (sessionID) {
      const seq = (state.seqBySession.get(sessionID) || 0) + 1;
      state.seqBySession.set(sessionID, seq);
      durable = { aggregateID: sessionID, seq, version: 1 };
    }
    const event = {
      id: next('evt'),
      created: Date.now(),
      type,
      location: { directory },
      ...(durable ? { durable } : {}),
      data,
    };
    if (sessionID) {
      const list = state.eventLog.get(sessionID) || [];
      list.push(event);
      state.eventLog.set(sessionID, list);
      const targets = logStreams.get(sessionID);
      if (targets) {
        for (const stream of targets) stream.write('data: ' + JSON.stringify(event) + '\n\n');
      }
    }
    for (const stream of streams) stream.write('data: ' + JSON.stringify(event) + '\n\n');
    return event;
  };

  const schedule = (fn) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, responseDelayMs);
    timers.add(timer);
  };

  function session(body = {}, dir = directory) {
    const now = Date.now();
    const value = {
      id: next('ses'),
      slug: 'synthetic-v2',
      location: { directory: body.location?.directory || dir },
      title: body.title || '새 합성 v2 세션',
      time: { created: now, updated: now },
      model: body.model || { providerID: 'fixture', id: 'fixture' },
      agent: body.agent || 'build',
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      ...(body.parentID ? { parentID: body.parentID } : {}),
    };
    state.sessions.push(value);
    state.messages.set(value.id, []);
    state.inbox.set(value.id, []);
    state.artifacts.set(value.id, []);
    // Real 2.4.5 data: the session's fields flat, under sessionID (not a nested session object).
    emit('session.created', { sessionID: value.id, projectID: 'synthetic', location: value.location, slug: value.slug, title: value.title, agent: value.agent, model: value.model, version: '2.4.5', ...(value.parentID ? { parentID: value.parentID } : {}) }, value.id);
    return value;
  }

  function saveMessage(sessionID, msg) {
    const list = state.messages.get(sessionID);
    if (!list) throw new Error('Unknown v2 fixture session: ' + sessionID);
    const idx = list.findIndex((item) => item.id === msg.id);
    if (idx < 0) list.push(msg);
    else list[idx] = msg;
    return msg;
  }

  function answer(sessionID, text = '합성 v2 응답입니다. **안전한 Markdown**\n\n```text\n한글 v2 코드 블록\n```\n<img src=x onerror=alert(1)>', opts = {}) {
    const now = Date.now();
    const messageID = next('msg');
    const current = state.sessions.find((s) => s.id === sessionID);
    const assistantMsg = {
      id: messageID,
      type: 'assistant',
      agent: current?.agent || 'build',
      model: current?.model || { providerID: 'fixture', id: 'fixture' },
      time: { created: now, completed: now + 20 },
      tokens,
      cost: 0.002,
      finish: 'stop',
      content: [
        { type: 'reasoning', text: 'v2 추론 단계 확인' },
        ...(opts.includeTool
          ? [{
              type: 'tool',
              id: 'call_v2_1',
              name: 'browser_read',
              time: { created: now, ran: now + 5, completed: now + 15 },
              state: {
                status: 'completed',
                input: { mode: 'interactive' },
                content: [{ type: 'text', text: '페이지 스냅샷 완료' }],
                metadata: { title: '브라우저 읽기' },
              },
            }]
          : []),
        { type: 'text', text },
      ],
    };

    emit('session.step.started', { sessionID, assistantMessageID: messageID, agent: assistantMsg.agent, model: assistantMsg.model, started: now }, sessionID);
    emit('session.step.first-token', { sessionID, assistantMessageID: messageID }, sessionID);
    emit('session.reasoning.started', { sessionID, assistantMessageID: messageID, ordinal: 0 }, sessionID);
    emit('session.reasoning.delta', { sessionID, assistantMessageID: messageID, ordinal: 0, delta: 'v2 추론 단계 확인' }, sessionID);
    emit('session.reasoning.ended', { sessionID, assistantMessageID: messageID, ordinal: 0, text: 'v2 추론 단계 확인' }, sessionID);
    if (opts.includeTool) {
      emit('session.tool.input.started', { sessionID, assistantMessageID: messageID, id: 'call_v2_1', name: 'browser_read' }, sessionID);
      emit('session.tool.input.delta', { sessionID, assistantMessageID: messageID, id: 'call_v2_1', delta: '{"mode":"interactive"}' }, sessionID);
      emit('session.tool.input.ended', { sessionID, assistantMessageID: messageID, id: 'call_v2_1', text: '{"mode":"interactive"}' }, sessionID);
      emit('session.tool.called', { sessionID, assistantMessageID: messageID, id: 'call_v2_1', input: { mode: 'interactive' } }, sessionID);
      emit('session.tool.progress', { sessionID, assistantMessageID: messageID, id: 'call_v2_1', metadata: { percent: 50, message: '요소 수집 중', title: '브라우저 읽기' } }, sessionID);
      emit('session.tool.success', {
        sessionID,
        assistantMessageID: messageID,
        id: 'call_v2_1',
        content: [{ type: 'text', text: '페이지 스냅샷 완료' }],
        metadata: { title: '브라우저 읽기' },
      }, sessionID);
    }
    const textOrdinal = opts.includeTool ? 2 : 1;
    emit('session.text.started', { sessionID, assistantMessageID: messageID, ordinal: textOrdinal }, sessionID);
    emit('session.text.delta', { sessionID, assistantMessageID: messageID, ordinal: textOrdinal, delta: text.slice(0, 8) }, sessionID);
    emit('session.text.delta', { sessionID, assistantMessageID: messageID, ordinal: textOrdinal, delta: text.slice(8) }, sessionID);
    emit('session.text.ended', { sessionID, assistantMessageID: messageID, ordinal: textOrdinal, text }, sessionID);
    saveMessage(sessionID, assistantMsg);
    emit('session.step.streamed', { sessionID, assistantMessageID: messageID }, sessionID);
    emit('session.step.ended', { sessionID, assistantMessageID: messageID, finish: 'stop', tokens, cost: 0.002 }, sessionID);
    // Real 2.4.5: the event carries the session's running totals (Session.Info cost/tokens), not this step's.
    if (current) {
      const sum = current.tokens ?? { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };
      current.tokens = { input: sum.input + tokens.input, output: sum.output + tokens.output, reasoning: sum.reasoning + tokens.reasoning, cache: { read: sum.cache.read + tokens.cache.read, write: sum.cache.write + tokens.cache.write } };
      current.cost = Math.round(((current.cost ?? 0) + 0.002) * 1e6) / 1e6;
    }
    emit('session.usage.updated', { sessionID, cost: current?.cost ?? 0.002, tokens: current?.tokens ?? tokens }, sessionID);
    state.active.delete(sessionID);
    emit('session.execution.succeeded', { sessionID, reason: 'stop' }, sessionID);
    return assistantMsg;
  }

  const addForm = (sessionID, customForm) => {
    const form = customForm || {
      id: next('frm'),
      sessionID,
      title: 'v2 설정 폼',
      description: '실행 옵션을 선택하세요',
      submitLabel: '확인 제출',
      cancelLabel: '건너뛰기',
      fields: [
        { key: 'mode', type: 'string', title: '실행 모드', required: true, options: [{ value: 'fast', label: '빠름' }, { value: 'deep', label: '정밀' }] },
        { key: 'note', type: 'string', title: '메모', required: false, placeholder: '선택 메모' },
        { key: 'confirm', type: 'boolean', title: '자동 계속', default: true },
      ],
    };
    state.forms.push(form);
    emit('form.created', { form }, sessionID);
    return form;
  };

  const addPermission = (sessionID) => {
    // Real 2.4.5/2.5.1 shape (measured): a shell call carries no metadata; `source` names the asking tool call.
    const messageID = next('msg'), callID = next('call'), now = Date.now();
    saveMessage(sessionID, {
      id: messageID,
      type: 'assistant',
      agent: 'build',
      model: { providerID: 'fixture', id: 'fixture' },
      time: { created: now },
      content: [{ type: 'tool', id: callID, name: 'shell', executed: false, time: { created: now, ran: now }, state: { status: 'running', input: { command: 'echo 합성v2', description: '합성 v2 권한 요청' }, metadata: {} } }],
    });
    const request = {
      id: next('per'),
      sessionID,
      action: 'shell',
      resources: ['echo 합성v2'],
      save: ['echo *'],
      source: { type: 'tool', messageID, id: callID },
    };
    state.permissions.push(request);
    emit('permission.asked', request, sessionID);
    return request;
  };

  const addJob = (sessionID, overrides = {}) => {
    const job = {
      id: next('job'),
      sessionID,
      kind: 'shell',
      status: 'running',
      title: '백그라운드 빌드',
      command: 'pnpm test',
      shellID: next('sh'),
      time: { started: Date.now() },
      ...overrides,
    };
    state.jobs.push(job);
    emit('experimental.job.updated', { info: job }, sessionID);
    return job;
  };

  // A project file's absolute path: the request's location[directory] (or the fixture's folder) joined with `rel`.
  const projectFile = (url, rel) => rel.startsWith('/') ? rel : `${(url.searchParams.get('location[directory]') || directory).replace(/\/+$/, '')}/${rel}`;
  // A written file's frontmatter value (the panel quotes values as JSON strings).
  const frontValue = (text, key) => {
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
    const value = new RegExp(`^${key}:\\s*(.*)$`, 'm').exec(front)?.[1]?.trim();
    if (value === undefined) return undefined;
    try { return JSON.parse(value); } catch { return value; }
  };
  // POST /api/experimental/fs/write?location[directory]=D&path=rel as measured on 2.4.5/2.5.1: raw bytes as
  // application/octet-stream (anything else 415), parent folders created, {location, data:{path}} back. New
  // .opencode/{command,commands}/<name>.md and .opencode/{skill,skills}/<name>/SKILL.md files reach the lists a moment later
  // (`fileListDelayMs`; about 1 s on a real server), announced by command.updated / skill.updated.
  function fsWrite(method, url, type, text, send) {
    if (method !== 'POST') return send({ _tag: 'InvalidRequestError', message: 'Method not allowed' }, 405);
    if (!String(type ?? '').toLowerCase().startsWith('application/octet-stream')) return send({ _tag: 'InvalidRequestError', message: 'Unsupported Media Type' }, 415);
    const rel = url.searchParams.get('path');
    if (!rel) return send({ _tag: 'InvalidRequestError', message: 'Missing path', kind: 'Query', field: 'path' }, 400);
    const absolute = projectFile(url, rel);
    state.files.set(absolute, text);
    const command = /^\.opencode\/commands?\/([^/]+)\.md$/.exec(rel), skill = /^\.opencode\/skills?\/([^/]+)\/SKILL\.md$/.exec(rel);
    const body = text.replace(/^---\n[\s\S]*?\n---\n/, '');
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (command && !commands.some((item) => item.name === command[1])) {
        commands.push({ name: command[1], source: 'command', description: frontValue(text, 'description') ?? '', template: body });
        emit('command.updated', {});
      }
      if (skill && !skills.some((item) => item.name === skill[1])) {
        skills.push({ id: `skill-${skill[1]}`, name: frontValue(text, 'name') ?? skill[1], description: frontValue(text, 'description') ?? '', path: absolute, content: body });
        emit('skill.updated', {});
      }
    }, state.fileListDelayMs);
    timers.add(timer);
    return send({ location: { directory: url.searchParams.get('location[directory]') || directory }, data: { path: absolute } });
  }

  // /api/experimental/automation in the measured 2.4.5/2.5.1 shapes: {data: Automation.Info} answers, DELETE 204, and
  // InvalidRequestError/SessionNotFoundError/AutomationNotFoundError bodies. Error messages are synthetic.
  const DURATION = /^(\d+)\s*(second|minute|hour|day)s?$/;
  const durationMs = (text) => { const match = DURATION.exec(String(text ?? '').trim()); return match ? Number(match[1]) * { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5 }[match[2]] : NaN; };
  const dueAt = (trigger, now = Date.now()) => trigger.type === 'every' ? now + durationMs(trigger.every) : trigger.type === 'at' ? (Number.isNaN(Date.parse(trigger.at)) ? now + 600_000 : Date.parse(trigger.at)) : now + 60_000;
  function automationRoute(method, path, url, body, send, res) {
    const invalid = (message, field) => send({ _tag: 'InvalidRequestError', message, kind: 'Body', ...(field ? { field } : {}) }, 400);
    if (path === '/api/experimental/automation' && method === 'GET') {
      const sessionID = url.searchParams.get('sessionID'), dir = url.searchParams.get('directory');
      return send({ data: state.automations.filter((item) => (!sessionID || item.sessionID === sessionID) && (!dir || item.directory === dir)) });
    }
    if (path === '/api/experimental/automation' && method === 'POST') {
      const allowed = ['sessionID', 'directory', 'name', 'trigger', 'action', 'expires'];
      const extra = Object.keys(body).find((key) => !allowed.includes(key));
      if (extra) return invalid('Unexpected key\n  at ["' + extra + '"]', extra);
      if (typeof body.name !== 'string' || !body.name) return invalid('Expected a non-empty string\n  at ["name"]', 'name');
      const trigger = body.trigger ?? {};
      if (trigger.type === 'every') { if (!(durationMs(trigger.every) >= 60_000)) return invalid('every must be at least 1 minute', 'trigger'); }
      else if (trigger.type === 'cron') { if (typeof trigger.cron !== 'string' || trigger.cron.trim().split(/\s+/).length < 5) return invalid('Invalid cron expression', 'trigger'); }
      else if (trigger.type === 'at') { if (typeof trigger.at !== 'string' || !trigger.at) return invalid('Expected a time\n  at ["trigger"]["at"]', 'trigger'); }
      else return invalid('Expected an at, every or cron trigger', 'trigger');
      const action = body.action ?? {};
      if (action.type !== 'prompt' || typeof action.prompt !== 'string' || !action.prompt) return invalid('Expected a prompt action', 'action');
      const session = body.sessionID === undefined ? undefined : state.sessions.find((item) => item.id === body.sessionID);
      if (body.sessionID !== undefined && !session) return send({ _tag: 'SessionNotFoundError', sessionID: body.sessionID, message: 'Session not found: ' + body.sessionID }, 404);
      const now = Date.now();
      const info = {
        id: next('aut'), name: body.name, projectID: 'synthetic', ...(session ? { sessionID: session.id } : {}),
        directory: session?.location?.directory ?? body.directory ?? '/synthetic/home', trigger, tz: trigger.tz ?? 'UTC',
        action: { type: 'prompt', prompt: action.prompt, to: action.to ?? (session ? { session: session.id } : undefined) },
        status: 'active', nextDueAt: dueAt(trigger, now), runCount: 0, time: { created: now, updated: now },
      };
      state.automations.push(info);
      return send({ data: info });
    }
    const match = /^\/api\/experimental\/automation\/([^/]+)(?:\/(pause|resume|run))?$/.exec(path);
    const info = match && state.automations.find((item) => item.id === match[1]);
    if (!info) return send({ _tag: 'AutomationNotFoundError', automationID: match?.[1], message: 'Automation not found: ' + (match?.[1] ?? path) }, 404);
    const now = Date.now(), action = match[2];
    if (!action && method === 'GET') return send({ data: info });
    if (!action && method === 'DELETE') { state.automations = state.automations.filter((item) => item !== info); res.writeHead(204); res.end(); return; }
    if (method !== 'POST' || !action) return send({ _tag: 'InvalidRequestError', message: 'Method not allowed' }, 405);
    if (action === 'pause') { info.status = 'paused'; delete info.nextDueAt; }
    if (action === 'resume') { info.status = 'active'; info.nextDueAt = dueAt(info.trigger, now); }
    if (action === 'run') {
      state.automationRuns.push(info.id);
      Object.assign(info, { runCount: info.runCount + 1, lastRunAt: now, lastOutcome: 'fired', lastOutput: '합성 자동화 실행 결과: 예약된 지시를 대상 세션에 보냈습니다.' });
    }
    info.time = { ...info.time, updated: now };
    return send({ data: info });
  }

  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin?.startsWith('chrome-extension://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const send = (value, code = 200) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(value === undefined ? '' : JSON.stringify(value));
    };
    if (req.headers.authorization !== auth) {
      send({ error: { message: 'Unauthorized' } }, 401);
      return;
    }

    const url = new URL(req.url, 'http://127.0.0.1');
    const path = decodeURIComponent(url.pathname);
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > 25 * 1024 * 1024) {
        send({ error: { message: 'Too large' } }, 413);
        return;
      }
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    // Raw bytes, not JSON: answered before the JSON body is parsed.
    if (path === '/api/experimental/fs/write') {
      state.requests.push({ method: req.method, path, query: Object.fromEntries(url.searchParams), body: raw, contentType: req.headers['content-type'] });
      return fsWrite(req.method, url, req.headers['content-type'], raw, send);
    }
    let body = {};
    try {
      if (raw) body = JSON.parse(raw);
    } catch {
      send({ error: { message: 'Bad JSON' } }, 400);
      return;
    }
    const query = Object.fromEntries(url.searchParams);
    state.requests.push({ method: req.method, path, query, body });

    try {
      if (path === '/api/info') return send({ version: '2.4.5', uptime: 1000, capabilities: { persistentPty: true } });
      if (path === '/openapi.json') return send(spec);
      if (path === '/api/provider') return send({ data: providers });
      if (path === '/api/model') return send({ data: [model, alternateModel, hiddenModel] });
      if (path === '/api/model/default') return send({ data: { providerID: 'fixture', modelID: 'fixture', id: 'fixture' } });
      if (path === '/api/agent') return send({ data: agents });
      if (path === '/api/command') {
        const load = state.commandLoad;
        if (load && load.readyAt === undefined) {
          load.readyAt = Date.now() + load.delayMs;
          const timer = setTimeout(() => { timers.delete(timer); if (load.announce !== false && state.commandLoad === load) emit('command.updated', {}); }, load.delayMs);
          timers.add(timer);
        }
        if (load && Date.now() < load.readyAt) return send({ data: builtinCommands.map(({ name, description }) => ({ name, description })) });
        return send({ data: commands });
      }
      if (path === '/api/skill') return send({ data: skills });
      // Real 2.4.5: data:[{name, status:{status:"connected"|"pending"|"disabled"|"failed"|"needs_auth", error?}}].
      if (path === '/api/mcp') return send({ location: { directory }, data: state.mcp });
      const mcpConnect = /^\/api\/experimental\/mcp\/([^/]+)\/connect$/.exec(path);
      if (mcpConnect && req.method === 'POST') {
        const server = state.mcp.find((item) => item.name === mcpConnect[1]);
        if (!server) return send({ _tag: 'McpServerNotFoundError', name: mcpConnect[1], message: 'MCP server not found: ' + mcpConnect[1] }, 404);
        state.mcpConnects.push(server.name);
        server.status = { status: 'pending' };
        emit('mcp.status.changed', { server: server.name });
        const settle = () => {
          server.status = state.mcpBroken.has(server.name) ? { status: 'failed', error: 'MCP error -32000: Connection closed' } : { status: 'connected' };
          emit('mcp.status.changed', { server: server.name });
        };
        // `mcpHeld`, when a test sets it to an array, keeps the server pending until the test calls the
        // held function, so reading the pending state does not race a timer.
        if (state.mcpHeld) state.mcpHeld.push(settle); else schedule(settle);
        res.writeHead(204);
        res.end();
        return;
      }
      if (path === '/api/vcs') {
        if (state.vcsEmptyReads > 0) { state.vcsEmptyReads--; return send({ location: { directory }, data: { branch: {} } }); }
        return send({ location: { directory }, data: { provider: 'git', branch: { current: state.vcs.branch, default: 'main' } } });
      }
      if (path === '/api/vcs/status') return send({ data: state.vcs.status });
      if (path === '/api/experimental/usage/limits') return send({ data: state.usageLimits });
      if (path === '/api/experimental/artifacts') {
        const sid = url.searchParams.get('sessionID');
        return send({ data: sid ? (state.artifacts.get(sid) || []) : [] });
      }
      if (path === '/api/experimental/automation' || path.startsWith('/api/experimental/automation/')) return automationRoute(req.method, path, url, body, send, res);

      if (path === '/api/event') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        streams.add(res);
        res.write('data: ' + JSON.stringify({ id: next('evt'), created: Date.now(), type: 'server.connected', data: {} }) + '\n\n');
        req.on('close', () => streams.delete(res));
        return;
      }

      if (path === '/api/form' && req.method === 'GET') {
        return send({ data: state.forms });
      }

      if (path === '/api/permission/request' && req.method === 'GET') {
        return send({ data: state.permissions });
      }

      if (path === '/api/permission/saved' && req.method === 'GET') {
        return send({ data: state.savedPermissions });
      }
      const savedPermDel = /^\/api\/permission\/saved\/([^/]+)$/.exec(path);
      if (savedPermDel && req.method === 'DELETE') {
        state.savedPermissions = state.savedPermissions.filter((r) => r.id !== savedPermDel[1]);
        return send({ data: true });
      }

      if (path === '/api/experimental/job' && req.method === 'GET') {
        const sid = url.searchParams.get('sessionID');
        return send({ data: sid ? state.jobs.filter((j) => j.sessionID === sid) : state.jobs });
      }
      const jobCancel = /^\/api\/experimental\/job\/([^/]+)\/cancel$/.exec(path);
      if (jobCancel && req.method === 'POST') {
        const job = state.jobs.find((j) => j.id === jobCancel[1]);
        if (!job) return send({ error: { message: 'Job not found' } }, 404);
        job.status = 'cancelled';
        job.time.completed = Date.now();
        if (!state.silentJobCancel) emit('experimental.job.updated', { info: job }, job.sessionID);
        return send(undefined, 204);
      }

      if (path === '/api/fs/find') {
        const q = url.searchParams.get('query') || '';
        return send({ data: ['합성 v2 파일.txt', 'README.md'].filter((f) => f.includes(q)).map((p) => ({ path: p, name: p, type: 'file' })) });
      }
      if (path === '/api/fs/list') {
        return send({ data: [{ name: '합성 v2 파일.txt', path: '합성 v2 파일.txt', type: 'file', ignored: false }] });
      }
      if (path.startsWith('/api/fs/read/')) {
        // Project command and skill files are real fixture files: a missing one is the measured 404 FileNotFoundError.
        const rel = path.slice('/api/fs/read/'.length);
        if (rel.startsWith('.opencode/')) {
          const absolute = projectFile(url, rel);
          if (!state.files.has(absolute)) return send({ _tag: 'FileNotFoundError', path: absolute, message: `File not found: ${absolute}` }, 404);
          res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8' });
          res.end(state.files.get(absolute));
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('v2 서버 파일 합성 내용');
        return;
      }

      if (path === '/api/session/active' && req.method === 'GET') {
        const activeMap = Object.fromEntries([...state.active].map((sid) => [sid, { type: 'running' }]));
        return send({ data: activeMap });
      }
      if (path === '/api/project' && req.method === 'GET') return send(state.projects);
      if (path === '/api/session') {
        // Measured: only the body's {location:{directory}} places a new session; a query or header location is ignored.
        if (req.method === 'POST') return send({ data: session(body, directory) });
        const search = url.searchParams.get('search') || '';
        const parentID = url.searchParams.get('parentID');
        const limit = Number(url.searchParams.get('limit') || 100);
        // ?directory= lists one folder's sessions, matched exactly (measured).
        const folder = url.searchParams.get('directory');
        const cursorParam = url.searchParams.get('cursor');
        const offset = cursorParam && /^\d+$/.test(cursorParam) ? Number(cursorParam) : 0;
        const filtered = state.sessions
          .filter((s) => s.title.includes(search) && (parentID === 'null' ? !s.parentID : parentID ? s.parentID === parentID : true) && (!folder || s.location.directory === folder))
          .sort((a, b) => b.time.updated - a.time.updated);
        const list = filtered.slice(offset, offset + limit);
        const nextCursor = offset + limit < filtered.length ? String(offset + limit) : null;
        return send({ data: list, ...(nextCursor ? { cursor: { next: nextCursor } } : {}) });
      }

      const expInstr = /^\/api\/experimental\/session\/([^/]+)\/instructions\/entries\/([^/]+)$/.exec(path);
      if (expInstr) {
        const [, sid, key] = expInstr;
        const map = state.instructions.get(sid) || {};
        if (req.method === 'PUT') {
          map[key] = body;
          state.instructions.set(sid, map);
          return send({ data: { key, ...body } });
        }
        if (req.method === 'DELETE') {
          delete map[key];
          state.instructions.set(sid, map);
          return send({ data: true });
        }
      }

      const expSkill = /^\/api\/experimental\/session\/([^/]+)\/skill$/.exec(path);
      if (expSkill && req.method === 'POST') {
        const sid = expSkill[1];
        emit('session.skill.activated', { sessionID: sid, skillID: body.id || body.skillID, name: body.name || body.id || body.skillID }, sid);
        return send({ data: true });
      }

      const expLog = /^\/api\/experimental\/session\/([^/]+)\/log$/.exec(path);
      if (expLog && req.method === 'GET') {
        const sid = expLog[1];
        const after = Number(url.searchParams.get('after') || 0);
        const follow = url.searchParams.get('follow') === 'true';
        const history = (state.eventLog.get(sid) || []).filter((e) => (e.durable?.seq ?? 0) > after);
        if (follow) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
          // A slow log read: the replay reaches the panel after its message snapshot.
          if (state.logReplayDelayMs > 0) {
            res.write(': replay pending\n\n');
            await new Promise((resolve) => setTimeout(resolve, state.logReplayDelayMs));
            if (res.writableEnded || res.destroyed) return;
          }
          for (const ev of history) res.write('data: ' + JSON.stringify(ev) + '\n\n');
          res.write('data: ' + JSON.stringify({ id: next('evt'), created: Date.now(), type: 'log.synced', data: { sessionID: sid } }) + '\n\n');
          let set = logStreams.get(sid);
          if (!set) {
            set = new Set();
            logStreams.set(sid, set);
          }
          set.add(res);
          req.on('close', () => set.delete(res));
          return;
        }
        return send({ data: history });
      }

      const match = /^\/api\/session\/([^/]+)(?:\/(.*))?$/.exec(path);
      if (!match) return send({ error: { message: 'Unknown v2 fixture API: ' + path } }, 404);
      const id = match[1];
      const action = match[2];
      const current = state.sessions.find((s) => s.id === id);
      if (!current) return send({ error: { message: 'Session not found' } }, 404);

      if (!action) {
        if (req.method === 'DELETE') {
          state.sessions = state.sessions.filter((s) => s.id !== id);
          state.messages.delete(id);
          state.active.delete(id);
          emit('session.deleted', { sessionID: id }, id);
          return send({ data: true });
        }
        if (req.method === 'PATCH') {
          Object.assign(current, body);
          current.time.updated = Date.now();
          if (typeof body.title === 'string') emit('session.renamed', { sessionID: id, title: current.title }, id);
        }
        return send({ data: current });
      }

      if (action === 'message' && req.method === 'GET') {
        // Real 2.4.5/2.5.1 paging (measured on both): limit 1-200, default 50; `order` asc|desc, default desc;
        // an opaque base64url cursor {id, order, direction} that must not come with `order`. Each page carries
        // cursors for its first and last item; an empty page has both null.
        const list = state.messages.get(id) || [];
        const rawLimit = url.searchParams.get('limit');
        const limit = rawLimit === null ? 50 : Number(rawLimit);
        if (!Number.isInteger(limit)) return send({ _tag: 'InvalidRequestError', message: 'Expected an integer\n  at ["limit"]', kind: 'Query' }, 400);
        if (limit < 1) return send({ _tag: 'InvalidRequestError', message: 'Expected a value greater than or equal to 1\n  at ["limit"]', kind: 'Query' }, 400);
        if (limit > 200) return send({ _tag: 'InvalidRequestError', message: 'Expected a value less than or equal to 200\n  at ["limit"]', kind: 'Query' }, 400);
        const rawCursor = url.searchParams.get('cursor');
        if (rawCursor !== null && url.searchParams.has('order')) return send({ _tag: 'InvalidCursorError', message: 'Cursor cannot be combined with order' }, 400);
        let order = url.searchParams.get('order') || 'desc', out;
        if (rawCursor !== null) {
          let cursor;
          try { cursor = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')); } catch { cursor = null; }
          const at = cursor ? list.findIndex((item) => item.id === cursor.id) : -1;
          if (at < 0 || !['asc', 'desc'].includes(cursor.order) || !['next', 'previous'].includes(cursor.direction)) return send({ _tag: 'InvalidCursorError', message: 'Invalid cursor' }, 400);
          order = cursor.order;
          // "next" continues in the page's order; "previous" goes back toward the page before it.
          const later = (order === 'asc') === (cursor.direction === 'next');
          out = later ? list.slice(at + 1, at + 1 + limit) : list.slice(Math.max(0, at - limit), at);
          if (order === 'desc') out = [...out].reverse();
        } else {
          out = (order === 'desc' ? [...list].reverse() : list).slice(0, limit);
        }
        const encode = (item, direction) => Buffer.from(JSON.stringify({ id: item.id, order, direction })).toString('base64url');
        return send({ data: out, cursor: out.length ? { previous: encode(out[0], 'previous'), next: encode(out.at(-1), 'next') } : { previous: null, next: null } });
      }
      if (action === 'diff' && req.method === 'GET') {
        return send({ data: [{ file: 'fixture-v2.txt', before: '이전 v2', after: '변경 v2', additions: 1, deletions: 1 }] });
      }
      // Real 2.4.5/2.5.1 announce a selection with session.model.selected / session.agent.selected, not session.updated.
      if (action === 'model' && req.method === 'POST') {
        const m = body.model || body;
        const previous = current.model;
        current.model = {
          providerID: m.providerID,
          id: m.id || m.modelID,
          ...(m.variant ? { variant: m.variant } : {}),
        };
        current.time.updated = Date.now();
        emit('session.model.selected', { sessionID: id, model: current.model, ...(previous ? { previous } : {}) }, id);
        return send({ data: current });
      }
      if (action === 'agent' && req.method === 'POST') {
        const previous = current.agent;
        current.agent = body.agent;
        current.time.updated = Date.now();
        emit('session.agent.selected', { sessionID: id, agent: current.agent, ...(previous ? { previous } : {}) }, id);
        return send({ data: current });
      }
      if (action === 'interrupt' && req.method === 'POST') {
        state.active.delete(id);
        emit('session.execution.interrupted', { sessionID: id }, id);
        return send({ data: true });
      }
      if (action === 'background' && req.method === 'POST') {
        const job = addJob(id, { title: '백그라운드로 전환된 도구' });
        state.active.delete(id);
        emit('session.execution.succeeded', { sessionID: id, reason: 'backgrounded' }, id);
        return send({ data: { job } });
      }
      if (action === 'fork' && req.method === 'POST') {
        const branch = session({ title: current.title + ' (fork #1)', model: current.model, agent: current.agent }, current.location.directory);
        const records = state.messages.get(id) || [];
        const before = body.before || body.messageID;
        const end = before ? records.findIndex((r) => r.id === before) : records.length;
        state.messages.set(
          branch.id,
          records.slice(0, end < 0 ? records.length : end).map((r) => ({ ...r, id: next('msg') })),
        );
        return send({ data: branch });
      }
      if (action === 'revert/stage' && req.method === 'POST') {
        current.revert = {
          messageID: body.messageID,
          staged: true,
          files: [{ path: 'fixture-v2.txt', additions: 0, deletions: 2 }],
        };
        emit('session.revert.staged', { sessionID: id, revert: current.revert }, id);
        return send({ data: current.revert });
      }
      if (action === 'revert/commit' && req.method === 'POST') {
        delete current.revert;
        emit('session.revert.committed', { sessionID: id }, id);
        return send({ data: current });
      }
      if (action === 'revert' && req.method === 'DELETE') {
        delete current.revert;
        emit('session.revert.cleared', { sessionID: id }, id);
        return send({ data: current });
      }
      if (action === 'compact' && req.method === 'POST') {
        const msgId = next('msg');
        const now = Date.now();
        const item = { id: msgId, sessionID: id, time: { created: now }, type: 'compaction', payload: {}, delivery: 'steer' };
        if (state.failNextCompaction) {
          // Real 2.4.5/2.5.1 sequence when the provider refuses the call (measured with the provider stopped).
          state.failNextCompaction = false;
          const error = { type: 'provider.transport', message: 'ECONNREFUSED: Unable to connect. Is the computer able to access the url?' };
          state.active.add(id);
          emit('session.execution.started', { sessionID: id }, id);
          emit('session.compaction.started', { sessionID: id, reason: 'manual', inputID: msgId }, id);
          saveMessage(id, { type: 'compaction', id: msgId, time: { created: now }, status: 'failed', reason: 'manual', error });
          emit('session.compaction.failed', { sessionID: id, reason: 'manual', inputID: msgId, error }, id);
          saveMessage(id, { id: next('msg'), time: { created: now + 1 }, type: 'idle', outcome: 'succeeded' });
          state.active.delete(id);
          emit('session.execution.succeeded', { sessionID: id }, id);
          return send({ data: item });
        }
        emit('session.compaction.started', { sessionID: id, messageID: msgId }, id);
        emit('session.compaction.delta', { sessionID: id, messageID: msgId, text: '합성 v2 압축 요약' }, id);
        saveMessage(id, {
          id: msgId,
          type: 'compaction',
          reason: 'manual',
          status: 'completed',
          text: '합성 v2 압축 요약',
          time: { created: now, completed: now + 10 },
          tokens,
          cost: 0,
        });
        emit('session.compaction.ended', { sessionID: id, messageID: msgId, text: '합성 v2 압축 요약' }, id);
        return send({ data: true });
      }
      if (action === 'shell' && req.method === 'POST') {
        const msgId = next('msg');
        const now = Date.now();
        const shellMsg = {
          id: msgId,
          type: 'shell',
          shellID: next('sh'),
          command: body.command,
          status: 'exited',
          exit: 0,
          output: { output: '합성 v2 셸 실행 결과: ' + body.command },
          time: { created: now, completed: now + 10 },
        };
        saveMessage(id, shellMsg);
        emit('session.execution.succeeded', { sessionID: id, reason: 'stop' }, id);
        return send({ data: shellMsg });
      }
      if (action === 'synthetic' && req.method === 'POST') {
        return send({ data: { ok: true } });
      }

      if (action === 'form' && req.method === 'GET') {
        return send({ data: state.forms.filter((f) => f.sessionID === id) });
      }
      const formReply = /^form\/([^/]+)\/reply$/.exec(action);
      if (formReply && req.method === 'POST') {
        const idx = state.forms.findIndex((f) => f.id === formReply[1]);
        if (idx < 0) return send({ error: { message: 'Form not found' } }, 404);
        const form = state.forms.splice(idx, 1)[0];
        state.replies.push({ kind: 'form', id: form.id, body });
        emit('form.replied', { id: form.id, sessionID: id, answer: body.answer }, id);
        return send({ data: true });
      }
      const formCancel = /^form\/([^/]+)$/.exec(action);
      if (formCancel && req.method === 'DELETE') {
        const idx = state.forms.findIndex((f) => f.id === formCancel[1]);
        if (idx < 0) return send({ error: { message: 'Form not found' } }, 404);
        const form = state.forms.splice(idx, 1)[0];
        state.replies.push({ kind: 'form-cancel', id: form.id });
        emit('form.cancelled', { id: form.id, sessionID: id }, id);
        return send({ data: true });
      }

      const permReply = /^permission\/([^/]+)\/reply$/.exec(action);
      if (permReply && req.method === 'POST') {
        const idx = state.permissions.findIndex((p) => p.id === permReply[1]);
        if (idx < 0) return send({ error: { message: 'Permission request not found' } }, 404);
        const item = state.permissions.splice(idx, 1)[0];
        state.replies.push({ kind: 'permission', id: item.id, body });
        emit('permission.replied', { requestID: item.id, sessionID: item.sessionID, decision: body.decision }, item.sessionID);
        return send({ data: true });
      }

      if (action === 'inbox' && req.method === 'GET') {
        return send({ data: state.inbox.get(id) || [] });
      }
      const inboxItem = /^inbox\/([^/]+)$/.exec(action);
      if (inboxItem) {
        const list = state.inbox.get(id) || [];
        const item = list.find((i) => i.id === inboxItem[1]);
        if (!item) return send({ error: { message: 'Inbox item not found' } }, 404);
        if (req.method === 'PATCH') {
          item.delivery = body.delivery || item.delivery;
          emit('session.inbox.delivery.changed', { sessionID: id, inboxID: item.id, delivery: item.delivery }, id);
          return send({ data: item });
        }
        if (req.method === 'DELETE') {
          state.inbox.set(id, list.filter((i) => i.id !== item.id));
          emit('session.inbox.cancelled', { sessionID: id, inboxID: item.id }, id);
          return send({ data: true });
        }
      }

      if (action === 'command' && req.method === 'POST') {
        // Real 2.4.5/2.5.1: the client message ID is not accepted, the stored user message holds only the
        // expanded template (no command name), and the call answers 204.
        const command = commands.find((item) => item.name === body.name);
        if (!command) return send({ _tag: 'CommandNotFoundError', command: body.name, message: 'Command not found: ' + body.name }, 404);
        const messageID = next('msg');
        saveMessage(id, {
          id: messageID,
          type: 'user',
          text: command.template.replaceAll('$ARGUMENTS', body.text || ''),
          time: { created: Date.now() },
        });
        state.active.add(id);
        emit('session.execution.started', { sessionID: id }, id);
        answer(id, '합성 v2 커맨드 실행 결과');
        res.writeHead(204);
        res.end();
        return;
      }

      if (action === 'prompt' && req.method === 'POST') {
        const messageID = body.id || next('msg');
        const userMsg = {
          id: messageID,
          type: 'user',
          text: body.text || '',
          ...(body.files ? { files: body.files } : {}),
          ...(body.agents ? { agents: body.agents } : {}),
          ...(body.skills ? { skills: body.skills } : {}),
          ...(body.metadata ? { metadata: body.metadata } : {}),
          time: { created: Date.now() },
        };
        if (state.active.has(id) && (body.delivery === 'steer' || body.delivery === 'queue')) {
          const inboxId = next('inb');
          const entry = {
            id: inboxId,
            sessionID: id,
            type: 'user',
            payload: { text: body.text || '' },
            delivery: body.delivery,
            time: { created: Date.now() },
          };
          const list = state.inbox.get(id) || [];
          list.push(entry);
          state.inbox.set(id, list);
          emit('session.inbox.enqueued', { sessionID: id, inboxID: inboxId, item: { type: 'user', payload: { text: body.text || '' }, delivery: body.delivery } }, id);
          return send({ data: { queued: true, item: entry } }, 202);
        }
        saveMessage(id, userMsg);
        if (Array.isArray(body.skills) && body.skills.length > 0) {
          for (const sk of body.skills) {
            emit('session.skill.activated', { sessionID: id, skillID: sk.id, name: sk.name || sk.id }, id);
          }
        }
        state.active.add(id);
        emit('session.execution.started', { sessionID: id, messageID }, id);
        send({ data: { id: messageID } }, 202);
        const holdRunning = String(body.text || '').includes('[HOLD_TOOL]');
        if (holdRunning) {
          const mid = next('msg');
          const now = Date.now();
          saveMessage(id, {
            id: mid,
            type: 'assistant',
            agent: current?.agent || 'build',
            model: current?.model || { providerID: 'fixture', id: 'fixture' },
            time: { created: now },
            content: [{
              type: 'tool',
              id: 'call_hold_1',
              name: 'browser_batch',
              time: { created: now, ran: now + 5 },
              state: {
                status: 'running',
                input: { steps: [{ tool: 'read' }] },
                metadata: { percent: 45, message: '배치 2/4 단계 실행 중', title: '묶음 실행' },
              },
            }],
          });
          emit('session.step.started', { sessionID: id, assistantMessageID: mid, agent: current?.agent || 'build', started: now }, id);
          emit('session.step.first-token', { sessionID: id, assistantMessageID: mid }, id);
          emit('session.tool.input.started', { sessionID: id, assistantMessageID: mid, id: 'call_hold_1', name: 'browser_batch' }, id);
          emit('session.tool.called', { sessionID: id, assistantMessageID: mid, id: 'call_hold_1', input: { steps: [{ tool: 'read' }] } }, id);
          emit('session.tool.progress', { sessionID: id, assistantMessageID: mid, id: 'call_hold_1', metadata: { percent: 45, message: '배치 2/4 단계 실행 중', title: '묶음 실행' } }, id);
        } else if (!body.hold) {
          const includeTool = String(body.text || '').includes('도구');
          schedule(() => answer(id, undefined, { includeTool }));
        }
        return;
      }

      return send({ error: { message: 'Unsupported v2 fixture action: ' + action } }, 404);
    } catch (error) {
      if (!res.headersSent) send({ error: { message: error.message } }, 500);
      else res.end();
    }
  });

  await listenLocal(server);
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    username,
    password,
    directory,
    state,
    emit,
    addForm,
    addPermission,
    addJob,
    saveMessage,
    answer,
    session,
    disconnectEvents() {
      for (const stream of streams) stream.end();
      streams.clear();
      for (const set of logStreams.values()) {
        for (const stream of set) stream.end();
      }
      logStreams.clear();
    },
    async close() {
      for (const timer of timers) clearTimeout(timer);
      for (const stream of streams) stream.end();
      streams.clear();
      for (const set of logStreams.values()) {
        for (const stream of set) stream.end();
      }
      logStreams.clear();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
