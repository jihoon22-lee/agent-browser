import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdtemp, writeFile, readFile, readdir, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { TOOL_NAMES } from './runner-lib.mjs';
import { SOURCE } from './live/tasks.mjs';

const exec = promisify(execFile);
const posix = process.platform !== 'win32';

test('runner help includes the supported 2.6 line', async () => {
  const { stdout } = await exec(process.execPath, ['tests/agent/run-agent.mjs', '--help']);
  assert.match(stdout, /v2 \(2\.4-2\.6\)/);
});

test('live CLI refuses mixed actor builds and preserves actor metadata when only judging', { skip: !posix }, async t => {
  // Empty synthetic set exercises the real driver without a browser, model or downloaded tasks.
  const root = await mkdtemp(join(tmpdir(), 'live-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agent = join(root, 'tests/agent'), results = join(agent, 'results');
  await mkdir(join(results, 'live'), { recursive: true });
  for (const item of ['live', 'tasks', 'workplace-bench', 'runner-lib.mjs', 'runner-v2.mjs', 'suite-lib.mjs', '../fixtures/bench-data.mjs']) {
    await cp(join('tests/agent', item), join(agent, item), { recursive: true });
  }
  const set = join(results, 'live/tasks.json');
  await writeFile(set, JSON.stringify({ source: SOURCE, tasks: [] }));
  const bridge = join(root, 'bridge'), extension = join(root, 'extension');
  await writeFile(bridge, '#!/bin/sh\necho "browser-bridge 1"\n', { mode: 0o700 });
  await mkdir(extension);
  await writeFile(join(extension, 'manifest.json'), '{"version":"1"}');
  const env = { ...process.env, TMPDIR: root, AB_BRIDGE_EXE: bridge, AB_EXTENSION_DIR: extension, AB_OPENCODE: bridge,
    AB_MODEL: 'synthetic/sha256', AB_PERMITTED_PROVIDER: 'synthetic', AB_CODEMODE: 'off', AB_MODEL_TIMEOUT_MS: '600000' };
  const run = (args, extra) => exec(process.execPath, [join(agent, 'live/run-live.mjs'), ...args], { cwd: root, env: { ...env, ...extra } });
  await run(['--label', 'local', '--set', set]);
  const local = join(results, (await readdir(results)).find(name => name.startsWith('live-local-')));
  const direct = JSON.parse(await readFile(join(local, 'live.json'), 'utf8'));
  assert.equal(direct.metricsOnly, true);
  assert.equal(direct.judge, null);
  assert.equal(direct.checkpoints.criteria, 'none');
  await assert.rejects(run(['--resume', local, '--judge-only']), /Cannot judge a metrics-only run/);
  await run(['--label', 'trial', '--set', set, '--record-images']);
  const dir = join(results, (await readdir(results)).find(name => name.startsWith('live-trial-')));
  const plan = JSON.parse(await readFile(join(dir, 'run.json'), 'utf8'));
  assert.match(plan.actor.builds.extension.sha256, /^[a-f0-9]{64}$/);
  await run(['--resume', dir]);
  const before = await readFile(join(dir, 'live.json'), 'utf8');
  await writeFile(join(extension, 'content.js'), 'changed');
  await assert.rejects(run(['--resume', dir]), error => error.code === 2 && /extension changed/.test(error.stderr));
  assert.equal(await readFile(join(dir, 'live.json'), 'utf8'), before);
  await run(['--resume', dir, '--judge-only'], { AB_BRIDGE_EXE: join(root, 'missing'), AB_CODEMODE: 'on' });
  const judged = JSON.parse(await readFile(join(dir, 'live.json'), 'utf8'));
  assert.deepEqual(judged.builds, plan.actor.builds);
  assert.equal(judged.codemode, 'off');

  // A pre-hash run can have a completed task but no summary if it was interrupted.
  delete plan.actor;
  delete plan.metricsOnly;
  plan.tasks = [{ taskId: 'old', level: 'easy' }];
  await writeFile(set, JSON.stringify({ source: SOURCE, tasks: plan.tasks }));
  await writeFile(join(dir, 'run.json'), JSON.stringify(plan));
  await rm(join(dir, 'live.json'));
  await mkdir(join(dir, 'old'));
  await writeFile(join(dir, 'old/result.json'), JSON.stringify({ ...plan.tasks[0], notExecutable: 'blocked' }));
  await run(['--resume', dir]);
  const legacy = JSON.parse(await readFile(join(dir, 'live.json'), 'utf8'));
  assert.equal(legacy.builds, null);
  assert.equal(legacy.tasks.length, 1);
  await writeFile(join(dir, 'run.json'), JSON.stringify({ ...plan, source: { commit: 'other' } }));
  await assert.rejects(run(['--resume', dir]), error => error.code === 2 && /task revision/.test(error.stderr));
});

// Synthetic stand-ins for the permitted provider. None of these is a real value.
const SECRET = { id: 'synthvendor', model: 'Synth Model 7', name: 'Synthetic Vendor', modelName: 'Synth Seven', host: 'llm.synthetic-vendor.test', baseURL: 'https://llm.synthetic-vendor.test/v1', key: 'sk-synthetic-0123456789abcdef' };

async function world(t) {
  // Neutral names: the runner refuses a temp folder that names the user or the project.
  const root = await mkdtemp(join(tmpdir(), 'rt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let events = [];
  const server = createServer(async (req, res) => {
    if (req.url.startsWith('/__reset')) events = [];
    if (req.url === '/api/search') {
      let body = ''; for await (const chunk of req) body += chunk;
      events.push({ type: 'search', body: JSON.parse(body) });
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ events, submitCounts: {} }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const fixtureUrl = 'http://127.0.0.1:' + server.address().port;
  const exe = join(root, 'browser-bridge.exe');
  await writeFile(exe, `#!/usr/bin/env node
const { createInterface } = require('node:readline');
let tabLists=0;
createInterface({input:process.stdin}).on('line',line=>{
 const q=JSON.parse(line);if(!q.id)return;
 let result;
 if(q.method==='initialize')result={serverInfo:{name:'agent-browser'}};
 else if(q.method==='tools/list')result={tools:${JSON.stringify(TOOL_NAMES.map(name => ({ name })))}};
 else {const tabs=[{tabId:1,url:${JSON.stringify(fixtureUrl + '/search.html')}}];if(++tabLists>1)tabs.push({tabId:2,url:${JSON.stringify(fixtureUrl + '/detail.html?id=1')}});result={content:[{type:'text',text:JSON.stringify({ok:true,tool:q.params.name,delivered:true,operationId:'op-probe',data:{tabs}})}]};}
 console.log(JSON.stringify({jsonrpc:'2.0',id:q.id,result}));
});
`, { mode: 0o755 });
  const tmp = join(root, 'tmp'), home = join(root, 'home'), probe = join(root, 'probe');
  for (const dir of [tmp, join(home, '.config', 'opencode'), probe]) await mkdir(dir, { recursive: true });
  return { root, fixtureUrl, exe, tmp, home, probe };
}

/** A fake OpenCode. `family` v1|v2; `mode` ok|throw|hang|error. v2 serves `/api/model` and leaks the
 * synthetic provider values into its output so the scrubber has something to remove. */
async function fakeOpencode(w, family, mode = 'ok') {
  const path = join(w.root, `fake-opencode-${family}-${mode}.mjs`);
  await writeFile(path, `#!/usr/bin/env node
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
const argv=process.argv.slice(2), env=process.env, mode=${JSON.stringify(mode)}, probe=${JSON.stringify(w.probe)}, SECRET=${JSON.stringify(SECRET)};
const cfg=()=>JSON.parse(readFileSync(env.OPENCODE_CONFIG,'utf8'));
const note=(name,value)=>writeFileSync(probe+'/'+name,JSON.stringify(value));
if(argv.includes('--version')){console.log(${JSON.stringify(family === 'v1' ? '1.18.29' : 'opencode v2.4.5')});process.exit(0);}
note('seen-'+argv[0]+(argv[1]&&!argv[1].startsWith('-')?'-'+argv[1]:''),{mode:statSync(env.OPENCODE_CONFIG).mode&0o777,config:env.OPENCODE_CONFIG,cwd:process.cwd(),home:env.HOME,tmp:env.TMPDIR});
const c=cfg();
const tool=(id,name,input,data)=>({ok:true,tool:name,delivered:true,executed:'no',operationId:'op-synthetic',data});
const steps=[['a','browser_tabs',{action:'attach'},{tab:{tabId:1}}],['b','browser_tabs',{action:'new'},{tab:{tabId:2,url:${JSON.stringify(w.fixtureUrl + '/detail.html?id=1')}}}],['c','browser_extract',{kind:'table'},{rows:[['이름','에이전트 브라우저'],['가격','12,000원'],['비고','a | b, c']]}],['d','browser_tabs',{action:'switch',tabId:1},{tab:{tabId:1}}],['e','browser_tabs',{action:'release'},{released:true}]];
if(argv[0]==='debug'&&argv[1]==='config'){
 if(${JSON.stringify(family)}==='v1'){console.log(JSON.stringify(c));process.exit(0);}
 const info=structuredClone(c);const [p,...m]=c.model.split('/');info.model={providerID:p,model:m.join('/')};
 for(const block of Object.values(info.providers??{}))if(block.settings?.apiKey)block.settings.apiKey='***';
 const sources=[{type:'directory',path:env.OPENCODE_CONFIG_DIR},{type:'document',path:env.OPENCODE_CONFIG,info}];
 if(mode==='throw')sources.push({type:'document',path:'/elsewhere/opencode.json',info:{}});
 console.log(JSON.stringify(sources,null,2));
}
else if(argv[0]==='debug'&&argv[1]==='agents'){
 const rules=[{action:'*',resource:'*',effect:'allow'},...c.permissions,...c.agents['browser-test'].permissions,{action:'browser',resource:'*',effect:'deny'}];
 console.log(JSON.stringify([{id:'browser-test',mode:'primary',permissions:rules},{id:'title',hidden:true,permissions:[]}]));
}
else if(argv[0]==='models')console.log(c.model+'\\n'+JSON.stringify({id:'synthetic-free',providerID:'opencode',cost:{input:0,output:0,cache:{read:0,write:0}},capabilities:{toolcall:true}}));
else if(argv[0]==='serve'){
 const [p,...m]=c.model.split('/');
 const record={id:m.join('/'),modelID:m.join('/'),providerID:p,capabilities:{tools:true},cost:[{input:0,output:0,cache:{read:0,write:0}}],status:'active',settings:{apiKey:c.providers?.[p]?.settings?.apiKey??'public',baseURL:SECRET.baseURL}};
 const port=Number(argv[argv.indexOf('--port')+1]);
 createServer((req,res)=>{if(req.headers.authorization!=='Basic '+Buffer.from('opencode:'+env.OPENCODE_SERVER_PASSWORD).toString('base64')){res.statusCode=401;return res.end();}res.setHeader('content-type','application/json');res.end(JSON.stringify({data:[record]}));}).listen(port,'127.0.0.1');
}
else if(argv[0]==='run'){
 note('run-pid',process.pid);note('run-prompt',argv.at(-1));
 if(mode==='hang'){note('run-started',true);setInterval(()=>{},1000);}
 else {
 await fetch(${JSON.stringify(w.fixtureUrl + '/api/search')},{method:'POST',body:JSON.stringify({q:'합성 검색어 1',category:'도서'})});
 const leak='provider '+SECRET.id+' model '+SECRET.model+' ('+SECRET.modelName+' by '+SECRET.name+') at '+SECRET.baseURL+' key '+SECRET.key;
 console.error('synthetic stderr: '+leak);
 const server=c.mcp.servers?.agentbrowser?'agentbrowser':'browser',codemode=${JSON.stringify(family)}==='v2'&&c.mcp.servers[server].codemode!==false;
 if(mode==='error')console.log(JSON.stringify({type:'error',sessionID:'synthetic-session',error:{type:'provider.no-route',message:'Model unavailable: '+c.model}}));
 else if(codemode){
  console.log(JSON.stringify({type:'tool_use',sessionID:'synthetic-session',part:{partID:'prt_x',id:'call_0',tool:'execute',state:{status:'completed',input:{code:'synthetic script'},output:JSON.stringify(steps.map(s=>tool(...s))),metadata:{metadata:{toolCalls:steps.map(([,name,input])=>({tool:server+'.'+name,status:'completed',input}))}},time:{start:1,end:2}}}}));
 } else for(const [id,name,input,data] of steps)console.log(JSON.stringify({type:'tool_use',sessionID:'synthetic-session',part:{partID:'prt_'+id,id:${JSON.stringify(family)}==='v1'?'prt_'+id:'call_0',callID:${JSON.stringify(family)}==='v1'?id:undefined,tool:'browser_'+name,state:{status:'completed',input,output:JSON.stringify(tool(id,name,input,data))}}}));
 console.log(JSON.stringify({type:'text',sessionID:'synthetic-session',part:{text:'에이전트 브라우저 / 12,000원 / a | b, c — '+leak}}));
 console.log(JSON.stringify({type:'step_finish',part:{cost:0}}));
 if(mode==='error')process.exit(1);
 }
}
`, { mode: 0o755 });
  return path;
}

async function writeGlobalConfig(w, providers = { [SECRET.id]: { name: SECRET.name, package: '@ai-sdk/openai-compatible', settings: { baseURL: SECRET.baseURL, apiKey: SECRET.key }, models: { [SECRET.model]: { name: SECRET.modelName, capabilities: { tools: true } } } } }) {
  await writeFile(join(w.home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ providers, mcp: { other: { type: 'local', command: ['x'] } } }));
}

function runner(w, opencode, extraArgs, env, mode = 'guided') {
  return exec(process.execPath, ['tests/agent/run-agent.mjs', ...extraArgs, '--opencode', opencode, '--exe', w.exe, '--bridge-home', '/synthetic/home', '--bridge-port', '4317', '--fixture-url', w.fixtureUrl, '--price-source', 'refresh', ...(mode ? ['--task-mode', mode] : [])], { timeout: 30000, env: { ...process.env, TMPDIR: w.tmp, HOME: w.home, ...env } });
}

async function allFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await allFiles(path)); else out.push(path);
  }
  return out;
}
const leaks = text => ['synthvendor', SECRET.model, encodeURIComponent(SECRET.model), SECRET.name, SECRET.modelName, SECRET.host, SECRET.key, 'sk-synthet', '0123456789abcdef'].filter(value => text.toLowerCase().includes(value.toLowerCase()));

test('v1 runner records separate outcomes and raw synthetic evidence through real child-process pipes', async (t) => {
  const w = await world(t);
  const opencode = await fakeOpencode(w, 'v1');
  for (const mode of ['guided', 'goal']) {
    const { stdout } = await runner(w, opencode, ['opencode/synthetic-free', '1'], {}, mode);
    const resultDir = stdout.match(/^Evidence directory: (.+)$/m)?.[1];
    assert.ok(resultDir);
    t.after(() => rm(resultDir, { recursive: true, force: true }));
    const summary = JSON.parse(await readFile(join(resultDir, 'summary.json'), 'utf8'));
    assert.equal(summary.runs.length, 1);
    assert.deepEqual(summary.opencode, { family: 'v1', version: '1.18.29' });
    assert.equal(summary.runs[0].scores.communication.success, true);
    assert.deepEqual(summary.runs[0].scores.tools, { success: true, passed: 5, total: 5 });
    assert.equal(summary.runs[0].scores.model.success, true);
    assert.deepEqual(summary.runs[0].sessionIds, ['synthetic-session']);
    assert.ok((await readFile(join(resultDir, 'run-1.jsonl'), 'utf8')).includes('synthetic-session'));
    assert.equal(JSON.parse(await readFile(join(resultDir, 'run-1-fixture.json'), 'utf8')).events.length, 1);
    const metrics = JSON.parse(await readFile(join(resultDir, 'metrics.json'), 'utf8'));
    assert.equal(metrics.taskMode, mode); assert.equal(metrics.runs[0].metrics.toolCalls, 5);
    assert.equal(metrics.runs[0].metrics.tokens, null);
    assert((await readFile(join(resultDir, 'report.html'), 'utf8')).includes('미측정'));
    // The working directory OpenCode saw was a neutral temp folder, now deleted.
    const seen = JSON.parse(await readFile(join(w.probe, 'seen-run'), 'utf8'));
    assert(seen.cwd.startsWith(w.tmp + '/run-'));
    assert.deepEqual(await readdir(w.tmp), []);
  }
});

test('--task seeds the fixture, prepares the start tab, prompts from the task and grades outcomes only', async (t) => {
  const w = await world(t);
  const opencode = await fakeOpencode(w, 'v1');
  const unknown = await runner(w, opencode, ['opencode/synthetic-free', '1', '--task', 'nope'], {}, null).then(() => null, error => error);
  assert.match(unknown?.stderr ?? '', /Unknown task/);
  const { stdout } = await runner(w, opencode, ['opencode/synthetic-free', '1', '--task', 'search-detail'], {}, null);
  const resultDir = stdout.match(/^Evidence directory: (.+)$/m)?.[1];
  assert.ok(resultDir);
  t.after(() => rm(resultDir, { recursive: true, force: true }));
  const summary = JSON.parse(await readFile(join(resultDir, 'summary.json'), 'utf8'));
  assert.equal(summary.task, 'search-detail');
  const run = summary.runs[0];
  assert.equal(run.task, 'search-detail'); assert.equal(run.seed, 1);
  assert.deepEqual(Object.keys(run.scores.model.checks), ['searchCorrect', 'newTab', 'originalKept', 'summaryCorrect', 'cleanExit']);
  assert.equal(run.scores.model.success, true, JSON.stringify(run.scores.model));
  assert.deepEqual(run.scores.tools, { success: true, passed: 5, total: 5 }, 'tool scores stay as before');
  assert.deepEqual(run.preparation.steps.map(s => s.tool + (s.action ? ':' + s.action : '')), ['browser_tabs:attach', 'browser_snapshot', 'browser_navigate', 'browser_tabs:release']);
  const prompt = JSON.parse(await readFile(join(w.probe, 'run-prompt'), 'utf8'));
  assert.match(prompt, /검색 탭\(tabId=1\)/); assert.match(prompt, /"합성 검색어 1"/);
  const metrics = JSON.parse(await readFile(join(resultDir, 'metrics.json'), 'utf8'));
  assert.equal(metrics.task, 'search-detail'); assert.equal(metrics.runs[0].seed, 1);
  assert.equal(metrics.runs[0].success, true);
  assert.deepEqual(await readdir(w.tmp), []);
});

test('v2 runner copies only the permitted provider, writes it 0600, scrubs every output and names the model by alias', async (t) => {
  const w = await world(t);
  await writeGlobalConfig(w);
  for (const codemode of ['off', 'on']) {
    const opencode = await fakeOpencode(w, 'v2');
    const { stdout, stderr } = await runner(w, opencode, ['1', '--codemode', codemode], { AB_MODEL: SECRET.id + '/' + SECRET.model, AB_PERMITTED_PROVIDER: SECRET.id });
    const resultDir = stdout.match(/^Evidence directory: (.+)$/m)?.[1];
    assert.ok(resultDir);
    t.after(() => rm(resultDir, { recursive: true, force: true }));
    assert.deepEqual(leaks(stdout + stderr), [], 'runner console output is scrubbed');
    for (const file of await allFiles(resultDir)) assert.deepEqual(leaks(await readFile(file, 'utf8')), [], 'scrubbed ' + file);
    const summary = JSON.parse(await readFile(join(resultDir, 'summary.json'), 'utf8'));
    assert.equal(summary.model, 'permitted/model');
    assert.deepEqual(summary.opencode, { family: 'v2', version: '2.4.5' });
    assert.equal(summary.runs[0].observedCodeMode, codemode);
    assert.equal(summary.runs[0].stopReason, null);
    assert.deepEqual(summary.runs[0].scores.tools, { success: true, passed: 5, total: 5 });
    assert.equal(summary.runs[0].scores.model.success, true);
    assert.equal(summary.runs[0].metrics.codeModeCalls, codemode === 'on' ? 5 : 0);
    assert.equal(JSON.parse(await readFile(join(resultDir, 'metrics.json'), 'utf8')).model, 'permitted/model');
    const rules = JSON.parse(await readFile(join(resultDir, 'effective-permissions.json'), 'utf8')).rules.map(r => r.action + ':' + r.effect);
    const ours = ['*:deny', (codemode === 'on' ? 'agentbrowser' : 'browser') + '_*:allow', ...(codemode === 'on' ? ['execute:allow'] : [])];
    assert.deepEqual(rules.slice(-1 - ours.length, -1), ours);
    const config = JSON.parse(await readFile(join(resultDir, 'opencode-config.json'), 'utf8'));
    assert.deepEqual(config.providers, { permitted: '[permitted provider block omitted]' });
    assert.equal(config.mcp.servers[codemode === 'on' ? 'agentbrowser' : 'browser'].codemode, codemode === 'on');
    if (codemode === 'on') assert.equal(config.mcp.servers.agentbrowser.environment.AGENT_BROWSER_CODEMODE, '1');
    for (const step of ['seen-debug-config', 'seen-debug-agents', 'seen-serve', 'seen-run']) {
      const seen = JSON.parse(await readFile(join(w.probe, step), 'utf8'));
      if (posix) assert.equal(seen.mode, 0o600, 'isolated config mode during ' + step);
      assert(seen.cwd.startsWith(w.tmp + '/run-') && seen.home.startsWith(w.tmp + '/run-') && seen.tmp.startsWith(w.tmp + '/run-'));
    }
    assert.deepEqual(await readdir(w.tmp), [], 'temp root and the copied provider config are deleted after success');
  }
  const global = JSON.parse(await readFile(join(w.home, '.config', 'opencode', 'opencode.json'), 'utf8'));
  assert.equal(global.providers[SECRET.id].settings.apiKey, SECRET.key, 'the global config is untouched');
});

test('v2 runner deletes the copied config when a run throws, when the model errors, and refuses a missing provider', async (t) => {
  const w = await world(t);
  await writeGlobalConfig(w);
  const env = { AB_MODEL: SECRET.id + '/' + SECRET.model, AB_PERMITTED_PROVIDER: SECRET.id };
  const thrown = await runner(w, await fakeOpencode(w, 'v2', 'throw'), ['1'], env).then(() => null, error => error);
  assert.ok(thrown, 'a non-isolated config source aborts the run');
  assert.match(thrown.stderr, /not isolated/);
  assert(existsSync(join(w.probe, 'seen-debug-config')), 'the config existed before the failure');
  assert.deepEqual(leaks(thrown.stdout + thrown.stderr), []);
  assert.deepEqual(await readdir(w.tmp), [], 'temp root deleted after a throw');
  const resultDir = thrown.stdout.match(/^Evidence directory: (.+)$/m)?.[1];
  if (resultDir) t.after(() => rm(resultDir, { recursive: true, force: true }));

  const failed = await runner(w, await fakeOpencode(w, 'v2', 'error'), ['1', '--codemode', 'off'], env).then(() => null, error => error);
  assert.ok(failed, 'a model error fails the runner');
  const failedDir = failed.stdout.match(/^Evidence directory: (.+)$/m)?.[1];
  t.after(() => rm(failedDir, { recursive: true, force: true }));
  for (const file of await allFiles(failedDir)) assert.deepEqual(leaks(await readFile(file, 'utf8')), [], 'scrubbed ' + file);
  assert.match(JSON.parse(await readFile(join(failedDir, 'summary.json'), 'utf8')).runs[0].stopReason, /Model\/API request failed/);
  assert.deepEqual(await readdir(w.tmp), [], 'temp root deleted after a failed run');

  const missing = await runner(w, await fakeOpencode(w, 'v2'), ['1'], { AB_MODEL: 'absentvendor/m', AB_PERMITTED_PROVIDER: 'absentvendor' }).then(() => null, error => error);
  assert.ok(missing);
  assert.match(missing.stderr, /not configured under providers/);
  assert(!missing.stderr.includes('absentvendor'));
  assert.deepEqual(await readdir(w.tmp), []);
});

test('v2 runner deletes the copied config and stops OpenCode on SIGTERM', { skip: !posix && 'POSIX signals only' }, async (t) => {
  const w = await world(t);
  await writeGlobalConfig(w);
  const opencode = await fakeOpencode(w, 'v2', 'hang');
  const child = spawn(process.execPath, ['tests/agent/run-agent.mjs', '1', '--codemode', 'off', '--opencode', opencode, '--exe', w.exe, '--bridge-home', '/synthetic/home', '--bridge-port', '4317', '--fixture-url', w.fixtureUrl, '--price-source', 'refresh'], { env: { ...process.env, TMPDIR: w.tmp, HOME: w.home, AB_MODEL: SECRET.id + '/' + SECRET.model, AB_PERMITTED_PROVIDER: SECRET.id }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  for (let i = 0; i < 200 && !existsSync(join(w.probe, 'run-started')); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert(existsSync(join(w.probe, 'run-started')), 'the fake run started');
  assert.equal((await readdir(w.tmp)).length, 1, 'the temp root exists while running');
  child.kill('SIGTERM');
  assert.equal((await closed).code, 143);
  const resultDir = stdout.match(/^Evidence directory: (.+)$/m)?.[1];
  if (resultDir) t.after(() => rm(resultDir, { recursive: true, force: true }));
  assert.deepEqual(await readdir(w.tmp), [], 'temp root deleted on SIGTERM');
  const pid = JSON.parse(await readFile(join(w.probe, 'run-pid'), 'utf8'));
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.throws(() => process.kill(pid, 0), 'the OpenCode run process was stopped');
});

test('--live-task skips every fixture step, prompts in English on the given tab, records actions and answer, and leaves scoring to the judge', async (t) => {
  const w = await world(t);
  await writeGlobalConfig(w);
  const taskFile = join(w.root, 'live-task.json');
  await writeFile(taskFile, JSON.stringify({ taskId: 'synthetic_1', level: 'easy', task: 'Find the price of the synthetic widget.', website: 'https://shop.example.test/' }));
  const env = { ...process.env, TMPDIR: w.tmp, HOME: w.home, AB_MODEL: SECRET.id + '/' + SECRET.model, AB_PERMITTED_PROVIDER: SECRET.id };
  const live = (extra, overrides = {}) => exec(process.execPath, ['tests/agent/run-agent.mjs', '--opencode', overrides.opencode ?? join(w.root, 'none'), '--exe', w.exe, '--bridge-home', '/synthetic/home', '--bridge-port', '4317', '--price-source', 'refresh', ...extra], { timeout: 30000, env: { ...env, ...overrides.env } });
  const refused = async (extra, pattern, overrides) => {
    const error = await live(extra, overrides).then(() => null, e => e);
    assert.ok(error, 'refused: ' + extra.join(' '));
    // A missing tab fails after the runner has already written synthetic evidence.
    const resultDir = error.stdout.match(/^Evidence directory: (.+)$/m)?.[1];
    if (resultDir) t.after(() => rm(resultDir, { recursive: true, force: true }));
    assert.match(error.stderr, pattern);
  };
  await refused(['1', '--live-task', taskFile], /needs --tab-id/);
  await refused(['2', '--live-task', taskFile, '--tab-id', '1'], /runs once/);
  await refused(['1', '--live-task', taskFile, '--tab-id', '1', '--task', 'search-detail'], /exclusive/);
  const { AB_PERMITTED_PROVIDER, ...withoutProvider } = env;
  const noProvider = await exec(process.execPath, ['tests/agent/run-agent.mjs', 'opencode/synthetic-free', '1', '--opencode', join(w.root, 'none'), '--exe', w.exe, '--bridge-home', '/synthetic/home', '--bridge-port', '4317', '--live-task', taskFile, '--tab-id', '1'], { timeout: 30000, env: withoutProvider }).then(() => null, e => e);
  assert.match(noProvider?.stderr ?? '', /needs the permitted provider/);
  const broken = join(w.root, 'broken.json');
  await writeFile(broken, JSON.stringify({ taskId: 'x', level: 'easy', task: 'x', website: 'file:///etc/hosts' }));
  await refused(['1', '--live-task', broken, '--tab-id', '1'], /Malformed live task: website/);
  assert.deepEqual(await readdir(w.tmp), []);

  // A non-fixture URL is accepted in live mode: the fixture rule does not apply.
  const { stdout, stderr } = await live(['1', '--live-task', taskFile, '--tab-id', '1', '--codemode', 'off', '--fixture-url', 'https://elsewhere.example.test/x'], { opencode: await fakeOpencode(w, 'v2') });
  const resultDir = stdout.match(/^Evidence directory: (.+)$/m)?.[1];
  assert.ok(resultDir);
  t.after(() => rm(resultDir, { recursive: true, force: true }));
  assert.deepEqual(leaks(stdout + stderr), []);
  for (const file of await allFiles(resultDir)) assert.deepEqual(leaks(await readFile(file, 'utf8')), [], 'scrubbed ' + file);
  assert(!existsSync(join(resultDir, 'run-1-fixture.json')), 'no fixture log is read');
  const summary = JSON.parse(await readFile(join(resultDir, 'summary.json'), 'utf8'));
  assert.equal(summary.taskMode, 'live'); assert.equal(summary.liveTask, 'synthetic_1');
  const run = summary.runs[0];
  assert.equal(run.scores.model.success, null);
  assert.deepEqual(run.scores.tools, { success: true, passed: 5, total: 5 });
  assert.deepEqual(run.actions, ['attach tab', 'open new tab', 'extract table', 'switch to tab 1', 'release tab']);
  assert.match(run.answer, /^에이전트 브라우저 \/ 12,000원/);
  const prompt = JSON.parse(await readFile(join(w.probe, 'run-prompt'), 'utf8'));
  assert.match(prompt, /^Find the price of the synthetic widget\.\n\nThe site is already open in the tab \(tabId=1\): https:\/\/shop\.example\.test\/\n\nUse only the browser tools\./);
  const config = JSON.parse(await readFile(join(resultDir, 'opencode-config.json'), 'utf8'));
  assert.doesNotMatch(config.agents['browser-test'].system, /fixture/);
  assert.equal(JSON.parse(await readFile(join(resultDir, 'metrics.json'), 'utf8')).taskMode, 'live');
  assert.deepEqual(await readdir(w.tmp), []);

  // The tab must exist in the browser's tab list.
  await refused(['1', '--live-task', taskFile, '--tab-id', '9', '--codemode', 'off'], /live task tab is not open/, { opencode: await fakeOpencode(w, 'v2') });
});
