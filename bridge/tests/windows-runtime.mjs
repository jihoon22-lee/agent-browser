// Run with native Windows Node and the existing tests/e2e ws dependency.
// Required: AGENT_BROWSER_TEST_EXE, AGENT_BROWSER_TEST_OPENCODE_EXE.
// WSL additionally requires AGENT_BROWSER_TEST_WSL_EXE and AGENT_BROWSER_TEST_WSL_NODE.
// RUNTIME_KIND is native, cmd, or wsl. No model request is made.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, createHmac } from 'node:crypto';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const require = createRequire(process.env.AGENT_BROWSER_TEST_MODULE_ROOT || new URL('../../tests/e2e/package.json', import.meta.url));
const WebSocket = require('ws');
assert.equal(process.platform, 'win32', 'This verifies a native Windows process, not a Linux binary');
const exe = process.env.AGENT_BROWSER_TEST_EXE;
const openCode = process.env.AGENT_BROWSER_TEST_OPENCODE_EXE;
assert(exe && openCode, 'Explicit fixture executable paths are required');
const kind = process.env.RUNTIME_KIND || 'native';
const scenario = process.env.RUNTIME_SCENARIO || '';
let fixtureShutdown;
const home = mkdtempSync(join(tmpdir(), 'ab-runtime-한글 공간-'));
const directory = join(home, '작업 공간'); mkdirSync(directory);
const env = { ...process.env, AGENT_BROWSER_HOME: home, AGENT_BROWSER_LOG: 'agent_browser_bridge::runtime=debug,info' };
execFileSync(exe, ['pair'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
const token = JSON.parse(readFileSync(join(home, 'config.json'))).token;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const windowsToWsl = path => {
  const unc=path.match(/^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)\\(.*)$/i);
  if(unc) {
    assert.equal(unc[1].toLowerCase(),(process.env.AGENT_BROWSER_TEST_WSL_DISTRO||'Ubuntu').toLowerCase());
    return '/'+unc[2].replaceAll('\\','/');
  }
  assert(/^[A-Za-z]:[\\/]/.test(path),'Fixture paths must be absolute Windows or matching WSL UNC paths');
  return '/mnt/' + path[0].toLowerCase() + path.slice(2).replaceAll('\\', '/');
};
async function freePort() {
  const server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
const port = await freePort();
let bridge, ws, sequence = 0;
const pending = new Map();
const outcome = { home, kind, checks: [] };
function launch() { bridge = spawn(exe, ['serve', '--port', String(port)], { env, stdio: 'ignore' }); }
function call(method, params = {}) {
  const id = String(++sequence);
  return new Promise((resolve, reject) => {
    if (ws?.readyState !== WebSocket.OPEN) return reject(Error('Fixture Bridge connection is not open'));
    const timer = setTimeout(() => { pending.delete(id); reject(Error(method + ' timeout')); }, 90_000);
    pending.set(id, { resolve, reject, timer, socket: ws });
    ws.send(JSON.stringify({ v: 1, type: 'req', id, method, params }));
  });
}
async function connect() {
  let connected = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      ws = new WebSocket(`ws://127.0.0.1:${port}/extension`, { origin: 'chrome-extension://icgmjjcpnaenpfjfoggnaodeaidbnihl' });
      await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
      connected = true; break;
    } catch { await sleep(100); }
  }
  assert(connected, 'Fixture Bridge must start');
  const connectedSocket=ws;
  const heartbeat = setInterval(() => {
    if (ws === connectedSocket && ws.readyState === WebSocket.OPEN) void call('heartbeat').catch(() => {});
  }, 20_000);
  connectedSocket.once('close', () => clearInterval(heartbeat));
  ws.on('close',()=>{for(const [id,request] of pending) {if(request.socket===connectedSocket){clearTimeout(request.timer);pending.delete(id);request.reject(Error('Fixture Bridge connection closed'));}}});
  ws.on('message', data => {
    const message = JSON.parse(data);
    if (message.type === 'req' && message.method === 'browser.tabs.list') {
      ws.send(JSON.stringify({v:1,type:'res',id:message.id,ok:true,result:{tabs:[{tabId:73,title:'interop-synthetic',url:'https://fixture.invalid/'}]}})); return;
    }
    const request = pending.get(message.id); if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    message.ok ? request.resolve(message.result) : request.reject(Error(message.error?.code + ': ' + message.error?.message));
  });
  const nonce = randomBytes(32).toString('hex'), role = 'extension', clientId = 'runtime-fixture';
  const challenge = await call('auth.hello', { role, clientId, clientNonce: nonce, authVersion: 1, repair: false });
  const transcript = JSON.stringify(['agent-browser-auth-v1', 'client', role, clientId, nonce, challenge.serverNonce, false]);
  await call('auth.prove', { authVersion: 1, proof: createHmac('sha256', token).update(transcript).digest('hex') });
}
const profile = {
  id: kind, name: 'Synthetic runtime fixture', kind: 'windows', directory, executable: openCode, port: await freePort(),
  env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ instructions: ['fixture-preserved'], mcp: { fixture: { type: 'local', command: ['nonexistent-fixture'], enabled: false } } }) },
};
// The wrapper delegates serve/version to real OpenCode. Only attach uses a fixture
// which verifies argv and authenticates the same real backend without opening a TUI.
const attachFixture = join(home, 'attach-fixture.mjs');
writeFileSync(attachFixture, `import assert from 'node:assert/strict';
const [flag,url,directory] = process.argv.slice(2);
assert(flag === '--server' && directory === process.env.ATTACH_EXPECTED_DIRECTORY, 'Structured attach arguments changed');
assert(process.env.OPENCODE_SERVER_PASSWORD, 'Attach credentials must be passed through the environment');
const auth = 'Basic '+Buffer.from(process.env.OPENCODE_SERVER_USERNAME+':'+process.env.OPENCODE_SERVER_PASSWORD).toString('base64');
const response = await fetch(url+'/api/info',{headers:{Authorization:auth}});
assert(response.ok, 'Attach must authenticate the same managed backend');
assert(Number(String((await response.json()).version).split('.')[0]) >= 2, 'Attach backend must be v2+');
console.log('attach-fixture-authenticated');
`);
if (kind === 'cmd') {
  const launcher = join(home, '실행 도구.cmd');
  profile.env.ATTACH_FIXTURE_FILE = attachFixture; profile.env.ATTACH_FIXTURE_NODE = process.execPath;
  writeFileSync(launcher, `@echo off\r\nif "%~1"=="--server" (\r\n"%ATTACH_FIXTURE_NODE%" "%ATTACH_FIXTURE_FILE%" %*\r\nexit /b\r\n)\r\n"${openCode}" %*\r\n`);
  profile.executable = launcher;
} else if (kind === 'wsl') {
  assert(process.env.AGENT_BROWSER_TEST_WSL_EXE && process.env.AGENT_BROWSER_TEST_WSL_NODE, 'Explicit WSL fixture paths are required');
  const launcher = join(home, 'wsl-launcher.sh');
  const quote = text => "'" + text.replaceAll("'", "'\\''") + "'";
  writeFileSync(launcher, `#!/bin/sh\nif [ "$1" = --server ]; then exec ${quote(process.env.AGENT_BROWSER_TEST_WSL_NODE)} ${quote(windowsToWsl(attachFixture))} "$@"; fi\nexec ${quote(process.env.AGENT_BROWSER_TEST_WSL_EXE)} "$@"\n`);
  profile.kind = 'wsl'; profile.distribution = process.env.AGENT_BROWSER_TEST_WSL_DISTRO || 'Ubuntu';
  profile.executable = windowsToWsl(launcher); profile.directory = windowsToWsl(directory);
  const isolated = join(home,'linux'); mkdirSync(isolated);
  profile.env.HOME = windowsToWsl(isolated);
  for (const name of ['CONFIG','DATA','STATE','CACHE']) { const path=join(isolated,name.toLowerCase()); mkdirSync(path); profile.env['XDG_'+name+'_HOME']=windowsToWsl(path); }
  profile.env.OPENCODE_DISABLE_MODELS_FETCH='true'; profile.env.OPENCODE_DISABLE_AUTOUPDATE='true';
}
profile.env.ATTACH_EXPECTED_DIRECTORY = profile.directory;
async function interopCheck(mode) {
  const script=windowsToWsl(fileURLToPath(new URL('./fixtures/interop-check.py',import.meta.url)));
  const result=await new Promise((resolve,reject)=>{
    const child=spawn(join(process.env.SystemRoot,'System32','wsl.exe'),['-d',profile.distribution,'--exec','/usr/bin/python3',script,mode,windowsToWsl(home)],{stdio:['ignore','pipe','pipe']});
    let stdout='',stderr=''; const timer=setTimeout(()=>{child.kill();reject(Error('Isolated interop check timeout'));},45000);
    child.stdout.on('data',chunk=>stdout+=chunk); child.stderr.on('data',chunk=>stderr+=chunk);
    child.once('error',reject); child.once('exit',code=>{clearTimeout(timer);code===0?resolve(stdout):reject(Error('Isolated interop check failed: '+stderr.slice(-1200)));});
  });
  const stages=result.trim().split('\n').map(line=>JSON.parse(line)); outcome.stages??=[]; outcome.stages.push(...stages);
}
async function regression() {
  if (scenario === 'wsl-early-exit') {
    assert.equal(kind, 'wsl');
    const file = join(home, 'exit-before-ready.sh');
    writeFileSync(file, `#!/bin/sh
if [ "$1" = "--version" ]; then
  for marker in "$(dirname "$0")"/runtime/*.keeper; do
    if [ -f "$marker" ] && [ ! -f "$marker.start" ] && grep -q '^pending ' "$marker"; then
      printf pending > "$0.observed"
    fi
  done
  echo opencode v2.6.7
  exit 0
fi
exit 42
`);
    profile.executable = windowsToWsl(file);
    await call('profile.save', { profile });
    const occupied = createServer(socket => socket.destroy());
    await new Promise((resolve, reject) => {
      occupied.once('error', reject);
      occupied.listen(profile.port, '127.0.0.1', resolve);
    });
    try {
      const blocked = await call('runtime.ensure', { profileId: profile.id });
      assert.equal(blocked.state, 'error');
      assert.match(blocked.error, /port is already occupied/);
      assert.equal(readFileSync(file + '.observed', 'utf8'), 'pending');
      assert.deepEqual(readdirSync(join(home, 'runtime')).filter(name => name.endsWith('.keeper')), []);
      rmSync(file + '.observed');
      outcome.checks.push('port-conflict-removes-unused-keeper-marker');
    } finally {
      await new Promise(resolve => occupied.close(resolve));
    }
    const result = await call('runtime.ensure', { profileId: profile.id });
    assert.equal(result.state, 'error');
    assert.match(result.error, /^OpenCode exited before its server became ready\./);
    assert.equal(readFileSync(file + '.observed', 'utf8'), 'pending');
    assert.equal((await call('runtime.status', { profileId: profile.id })).state, 'stopped');
    await call('profile.delete', { profileId: profile.id });
    outcome.checks.push('preflight-pending-during-version-check', 'early-exit-is-not-a-readiness-timeout');
  } else if (scenario === 'interop-review') {
    assert.equal(kind,'wsl');
    const settings=join(home,'existing-opencode.json');
    const original=JSON.stringify({$schema:'https://opencode.ai/config.json',instructions:['file-preserved'],mcp:{file_fixture:{type:'local',command:['nonexistent-fixture'],enabled:false}}});
    writeFileSync(settings,original); profile.env.OPENCODE_CONFIG=windowsToWsl(settings); profile.env.AB_PROFILE_SENTINEL='kept Korean value';
    await call('profile.save',{profile});
    const [ready,second]=await Promise.all([call('runtime.ensure',{profileId:profile.id}),call('runtime.ensure',{profileId:profile.id})]);
    assert.equal(ready.state,'ready',ready.error); assert.equal(ready.baseUrl,second.baseUrl);
    const own=()=>JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id]; const first=own();
    const authorization='Basic '+Buffer.from(ready.username+':'+ready.password).toString('base64');
    const api=async(path,method='GET',body)=>{
      const response=await fetch(ready.baseUrl+path+'?directory='+encodeURIComponent(profile.directory),{method,headers:{Authorization:authorization,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(40000)});
      assert(response.ok,'Isolated v1 API returned '+response.status); return response.json();
    };
    const health=await api('/global/health');
    assert.equal((await fetch(ready.baseUrl+'/global/health')).status,401); assert(health.healthy && health.version==='1.18.29');
    outcome.stages=[{stage:'authenticated-http-v1',ok:true,unauthenticatedStatus:401,authenticatedStatus:200,version:health.version}];
    const config=await api('/config'), browser=config.mcp.browser;
    assert.equal(config.mcp.file_fixture.enabled,false); assert.equal(config.mcp.fixture.enabled,false);
    assert(config.instructions.includes('fixture-preserved')); assert.equal(readFileSync(settings,'utf8'),original);
    await interopCheck('profile-env'); outcome.checks.push('config-file-other-mcp-and-profile-env-preserved');
    const began=Date.now();
    try {
      const failed=await api('/mcp','POST',{name:'browser',config:{type:'local',command:['/bin/sleep','15'],timeout:1200,enabled:true}});
      const initializeRequestElapsedMs=Date.now()-began;
      assert.equal(failed.browser.status,'failed','OpenCode must report the unresponsive initialize handshake');
      assert.equal((await api('/global/health')).healthy,true);
      const status=await call('runtime.status',{profileId:profile.id}); assert.equal(status.state,'error'); assert.equal(status.owned,true);
      assert.equal((await call('runtime.ensure',{profileId:profile.id})).state,'error'); assert.equal(own().instance,first.instance);
      outcome.stages.push({stage:'opencode-mcp-initialize-timeout',ok:true,configuredTimeoutMs:1200,initializeRequestElapsedMs,verificationElapsedMs:Date.now()-began,httpHealthy:true,managerState:status.state,recordPreserved:true});
    } finally { await api('/mcp','POST',{name:'browser',config:browser}); }
    assert.equal((await api('/mcp')).browser.status,'connected'); assert.equal((await call('runtime.ensure',{profileId:profile.id})).state,'ready');
    outcome.checks.push('mcp-initialize-failure-preserves-server-and-recovers'); await interopCheck('protocol');
    await call('runtime.stop',{profileId:profile.id}); assert.equal(await fetch(ready.baseUrl+'/').then(()=>true,()=>false),false);
    await call('profile.delete',{profileId:profile.id}); outcome.checks.push('review-runtime-cleanup');
  } else if (scenario === 'interop-keeper') {
    assert.equal(kind,'wsl'); await call('profile.save',{profile});
    const began=Date.now();
    const [ready,second]=await Promise.all([call('runtime.ensure',{profileId:profile.id}),call('runtime.ensure',{profileId:profile.id})]);
    assert.equal(ready.state,'ready',ready.error); assert.equal(second.baseUrl,ready.baseUrl);
    outcome.stages=[{stage:'opencode-http-and-mcp-connected',ok:true,elapsedMs:Date.now()-began}];
    const own=()=>JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id];
    const first=own(); assert(first.wslKeeper.socket.startsWith('/run/WSL/'));
    const command=`Get-CimInstance Win32_Process -Filter "Name='browser-bridge.exe'" | Where-Object { $_.ExecutablePath -eq '${exe.replaceAll("'","''")}' } | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress`;
    const native=JSON.parse(execFileSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-Command',command],{encoding:'utf8',windowsHide:true}));
    assert(Array.isArray(native) && native.length>=2,'Owned resident Bridge and native MCP proxy must both be running');
    outcome.stages.push({stage:'native-windows-bridge-processes',ok:true,count:native.length});
    await interopCheck('protocol'); await interopCheck('faults');
    ws.close(); bridge.kill(); await sleep(400); launch(); await connect();
    const reused=await call('runtime.ensure',{profileId:profile.id}); assert.equal(reused.baseUrl,ready.baseUrl);
    assert.equal(own().wslKeeper.launcher.pid,first.wslKeeper.launcher.pid);
    outcome.checks.push('bridge-restart-reuses-same-owned-keeper');
    const configPath=join(home,'runtime.json'), saved=readFileSync(configPath,'utf8'), legacy=JSON.parse(saved);
    delete legacy.runtimes[profile.id].wslKeeper; let legacyStatus;
    try { writeFileSync(configPath,JSON.stringify(legacy)); legacyStatus=await call('runtime.ensure',{profileId:profile.id}); }
    finally { writeFileSync(configPath,saved); }
    assert.equal(legacyStatus.state,'error','An existing runtime without the keeper requires explicit Stop');
    outcome.checks.push('legacy-runtime-preserved-and-refresh-required');
    await interopCheck('kill-keeper'); await sleep(300);
    assert.equal((await call('runtime.status',{profileId:profile.id})).state,'error');
    assert.equal((await call('runtime.ensure',{profileId:profile.id})).state,'error');
    assert.equal(own().instance,first.instance,'Keeper death must not create another runtime');
    outcome.checks.push('keeper-death-refuses-ready-and-retains-ownership');
    await call('runtime.stop',{profileId:profile.id});
    assert.equal((await call('runtime.status',{profileId:profile.id})).state,'stopped');
    assert.equal(await fetch(ready.baseUrl+'/').then(()=>true,()=>false),false);
    await call('profile.delete',{profileId:profile.id}); outcome.checks.push('server-and-keeper-cleanup');
  } else if (['healthy-fixture','vsock-v1','vsock-v2','probe-count','mcp-failure','mcp-delay','previous-boot','orphan-leader','startup-crash','concurrent-callers'].includes(scenario)) {
    const file = join(home,'healthy-fixture.cjs');
    writeFileSync(file, readFileSync(new URL('./fixtures/opencode-server.cjs',import.meta.url),'utf8') + '\nsetTimeout(()=>process.exit(0),90000).unref();\n');
    if(kind === 'wsl') {
      if (scenario === 'healthy-fixture') profile.env.AB_PROFILE_SENTINEL='kept Korean value';
      const launcher = join(home,'healthy-fixture.sh');
      const start=`"${process.env.AGENT_BROWSER_TEST_WSL_NODE}" "${windowsToWsl(file)}" "$@"`;
      writeFileSync(launcher, `#!/bin/sh\n${scenario==='startup-crash'?'/bin/sleep 4\n':''}${scenario==='orphan-leader'?start+' &\nwait\n':'exec '+start+'\n'}`);
      profile.executable = windowsToWsl(launcher); profile.directory=windowsToWsl(directory);
    } else {
      const launcher = join(home,'healthy-fixture.cmd');
      profile.env.AB_FIXTURE_NODE = process.execPath; profile.env.AB_FIXTURE_FILE = file;
      writeFileSync(launcher, '@echo off\r\n"%AB_FIXTURE_NODE%" "%AB_FIXTURE_FILE%" %*\r\n'); profile.executable = launcher;
    }
    if(scenario==='mcp-failure') profile.env.AGENT_BROWSER_FIXTURE_MCP_STATUS='failed';
    else profile.env.AGENT_BROWSER_FIXTURE_PROXY='1';
    if(scenario==='mcp-delay') profile.env.AGENT_BROWSER_FIXTURE_MCP_DELAY_MS='3000';
    if (scenario === 'vsock-v1' || scenario === 'vsock-v2') {
      assert.equal(kind, 'wsl');
      profile.env.AGENT_BROWSER_FIXTURE_API=scenario.slice(-2);
      profile.env.AGENT_BROWSER_FIXTURE_VSOCK='1';
      profile.env.AGENT_BROWSER_FIXTURE_LOG=windowsToWsl(join(home,'fixture-events.jsonl'));
    }
    if(scenario==='orphan-leader' || scenario==='startup-crash') {
      assert.equal(kind,'wsl'); profile.env.AGENT_BROWSER_FIXTURE_LOG=windowsToWsl(join(home,'fixture-events.jsonl'));
      fixtureShutdown=async()=>{rmSync(file,{force:true});await sleep(350);};
    }
    await call('profile.save',{profile});
    if(scenario==='concurrent-callers') {
      const start=()=>new Promise((resolve,reject)=>{
        const child=spawn(exe,['--home',home,'runtime','start','--profile',profile.id],{env:{...env,AGENT_BROWSER_PORT:String(port)},stdio:['ignore','pipe','pipe'],windowsHide:true});
        let stdout='',stderr=''; const timer=setTimeout(()=>{child.kill();reject(Error('Concurrent fixture caller timeout'));},75000);
        child.stdout.on('data',data=>stdout+=data); child.stderr.on('data',data=>stderr+=data);
        child.once('error',reject); child.once('exit',code=>{clearTimeout(timer);resolve({code,stdout,stderr});});
      });
      const callers=await Promise.all([start(),start()]); const successful=callers.filter(result=>result.code===0);
      assert(successful.length>=1,'At least one concurrent CLI caller must complete');
      const statuses=successful.map(result=>JSON.parse(result.stdout));
      for(const status of statuses) {assert.equal(status.state,'ready');assert.equal(status.baseUrl,statuses[0].baseUrl);assert(!('password' in status));}
      for(const result of callers.filter(result=>result.code!==0)) assert(result.stderr.includes('Another operation is already managing this profile'),'Only a profile lock conflict may reject a concurrent caller');
      const records=JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes;
      assert.equal(Object.keys(records).length,1); if(kind==='wsl') assert(records[profile.id].wslKeeper);
      outcome.stages=[{stage:'concurrent-native-cli-callers',ok:true,callers:2,successful:successful.length,lockRejected:2-successful.length,ownedRuntimeRecords:1}];
      outcome.checks.push('concurrent-native-callers-share-one-owned-runtime-after-caller-exit');
    }
    if(scenario==='previous-boot') {
      assert.equal(kind,'wsl');
      const runtimeDirectory=join(home,'runtime'); mkdirSync(runtimeDirectory,{recursive:true});
      const owner=join(runtimeDirectory,'previous-boot.owner'), keeper=join(runtimeDirectory,'previous-boot.keeper');
      for(const path of [owner,keeper]) writeFileSync(path,'2147483647 1 previous-boot 00000000-0000-0000-0000-000000000000\n');
      const path=join(home,'runtime.json'), saved=JSON.parse(readFileSync(path)), launcher={pid:0,created:0,image:'absent'};
      saved.runtimes[profile.id]={profileId:profile.id,instance:'previous-boot',baseUrl:'http://127.0.0.1:'+profile.port,username:'opencode',password:'fixture',launcher,server:null,wslOwnerFile:windowsToWsl(owner),version:null,wslKeeper:{launcher,ownerFile:windowsToWsl(keeper),socket:'/run/WSL/2147483647_interop'}};
      writeFileSync(path,JSON.stringify(saved)); assert.equal((await call('runtime.status',{profileId:profile.id})).state,'stopped');
      outcome.checks.push('previous-boot-markers-stopped-without-wsl-shutdown');
    }
    if(scenario==='startup-crash') {
      const start=call('runtime.ensure',{profileId:profile.id}).then(value=>({value}),error=>({error:error.message}));
      let prior;
      for(let attempt=0;attempt<200;attempt++) {
        try {const record=JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id]; if(record?.wslOwnerFile?.endsWith('.owner')) {prior=record;break;}}catch{}
        await sleep(50);
      }
      assert(prior,'Own server record must be durable before the crash'); bridge.kill(); await start; await sleep(400); launch(); await connect();
      assert.notEqual((await call('runtime.status',{profileId:profile.id})).state,'ready');
      assert.equal(JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id].instance,prior.instance);
      await call('runtime.stop',{profileId:profile.id});
      assert(!JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id]);
      outcome.checks.push('startup-controller-crash-retains-ownership-and-stop-cleans');
    }
    const began=Date.now(); const ready = await call('runtime.ensure',{profileId:profile.id});
    if(scenario==='mcp-failure') {
      assert.equal(ready.state,'error'); assert(ready.error.includes('browser MCP'));
      // The fixed sentence stays first for the extension; the last failed check follows it.
      assert.match(ready.error,/^OpenCode HTTP and browser MCP did not become ready within 60 seconds\. .* Last check: OpenCode HTTP is available but browser MCP is not connected; inspect WSL interop and the Bridge executable\.$/);
      assert.equal((await call('runtime.status',{profileId:profile.id})).state,'stopped');
      assert.equal(await fetch('http://127.0.0.1:'+profile.port+'/').then(()=>true,()=>false),false);
      await call('profile.delete',{profileId:profile.id}); outcome.checks.push('http-ready-mcp-failed-startup-cleanup'); return;
    }
    assert.equal(ready.state,'ready',ready.error);
    if (scenario === 'healthy-fixture' && kind === 'wsl') await interopCheck('profile-env');
    if (scenario === 'vsock-v1' || scenario === 'vsock-v2') {
      assert.equal(ready.apiVersion, scenario.slice(-2));
      const requests = readFileSync(join(home,'fixture-events.jsonl'),'utf8').trim().split('\n').map(line => JSON.parse(line));
      const attempts = requests.filter(r => r.event === 'reconnect');
      assert.equal(attempts.length, 1);
      assert(attempts[0].correct && !attempts[0].duplicate);
      outcome.checks.push('one-managed-proxy-reconnect-after-transient-wsl-failure');
    }
    if(scenario==='previous-boot') assert.notEqual(JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id].instance,'previous-boot');
    if(scenario==='orphan-leader') {
      await interopCheck('kill-server-leader'); await sleep(300);
      assert.equal((await fetch(ready.baseUrl+'/api/info')).status,401,'Fixture child must still be listening after its parent exits');
      const state=await call('runtime.status',{profileId:profile.id}); assert.notEqual(state.state,'stopped'); assert.equal(state.owned,true);
      await call('runtime.stop',{profileId:profile.id}); assert.equal(await fetch(ready.baseUrl+'/').then(()=>true,()=>false),false);
      await call('profile.delete',{profileId:profile.id}); outcome.checks.push('orphan-child-remains-owned-and-is-stopped'); return;
    }
    if(scenario==='mcp-delay') {assert(Date.now()-began>=3000); outcome.checks.push('waits-for-delayed-mcp-readiness');}
    const count=()=>readFileSync(join(home,'logs','serve.log'),'utf8').split('\n').filter(line=>line.includes('WSL control probe')).length;
    if(scenario==='probe-count') {
      const before=count(); const began=Date.now();
      for(let n=0;n<5;n++) assert.equal((await call('runtime.status',{profileId:profile.id})).state,'ready');
      outcome.probes={variant:process.env.INTEROP_VARIANT||'modified',startup:before,statusCalls:5,controlLaunches:count()-before,elapsedMs:Date.now()-began};
    } else {
      const status = await call('runtime.status',{profileId:profile.id}); assert.equal(status.state,'ready');
    }
    ws.close(); bridge.kill(); await sleep(400); launch(); await connect();
    assert.equal((await call('runtime.ensure',{profileId:profile.id})).baseUrl,ready.baseUrl);
    await call('runtime.stop',{profileId:profile.id});
    assert.equal(await fetch(ready.baseUrl+'/').then(()=>true,()=>false),false);
    await call('profile.delete',{profileId:profile.id}); outcome.checks.push('synthetic-ready-restart-reuse-stop');
  } else if (scenario === 'wsl-unknown-marker') {
    assert.equal(kind,'wsl'); profile.executable='/bin/true'; profile.directory='/tmp';
    await call('profile.save',{profile});
    const path=join(home,'runtime.json'), config=JSON.parse(readFileSync(path));
    config.runtimes[profile.id]={profileId:profile.id,instance:'missing-fixture',baseUrl:'http://127.0.0.1:'+profile.port,username:'opencode',password:'fixture',launcher:{pid:0,created:0,image:'absent'},server:null,wslOwnerFile:windowsToWsl(join(home,'missing.owner')),version:null};
    writeFileSync(path,JSON.stringify(config));
    assert.equal((await call('runtime.status',{profileId:profile.id})).state,'error','Unknown ownership is not stopped');
    await assert.rejects(call('runtime.stop',{profileId:profile.id}),/record was retained/);
    await assert.rejects(call('profile.delete',{profileId:profile.id}),/record was retained/);
    assert(JSON.parse(readFileSync(path)).runtimes[profile.id]);
    outcome.checks.push('R04-missing-marker-preserves-unknown-runtime');
  } else if (scenario === 'wsl-unregistered') {
    // The record of a distribution that was unregistered (wsl --unregister) can be stopped and deleted.
    assert.equal(kind,'wsl'); profile.distribution='AbNoSuchDistro-'+randomBytes(4).toString('hex'); profile.executable='/bin/true'; profile.directory='/tmp';
    await call('profile.save',{profile});
    const path=join(home,'runtime.json'), config=JSON.parse(readFileSync(path));
    config.runtimes[profile.id]={profileId:profile.id,instance:'missing-fixture',baseUrl:'http://127.0.0.1:'+profile.port,username:'opencode',password:'fixture',launcher:{pid:0,created:0,image:'absent'},server:null,wslOwnerFile:windowsToWsl(join(home,'missing.owner')),version:null};
    writeFileSync(path,JSON.stringify(config));
    const stopped=await call('runtime.stop',{profileId:profile.id});
    assert.equal(stopped.stopped,false); assert.equal(stopped.reason,'distribution-unregistered');
    assert(!JSON.parse(readFileSync(path)).runtimes[profile.id],'The record of an unregistered distribution was retained');
    await call('profile.delete',{profileId:profile.id});
    outcome.checks.push('unregistered-distribution-record-cleared');
  } else if (scenario === 'health-failure') {
    assert.equal(kind, 'cmd');
    const file = join(home, 'bad-health.mjs'), launcher = join(home, 'bad-health.cmd'), nonce = randomBytes(16).toString('hex');
    writeFileSync(file, `import {createServer} from 'node:http';
const port = Number(process.argv[process.argv.indexOf('--port')+1]);
const server = createServer((req,res) => { res.writeHead(503); res.end('synthetic unhealthy'); if(req.url === '/stop/${nonce}') server.close(); });
server.listen(port,'127.0.0.1'); setTimeout(()=>process.exit(0),90000).unref();`);
    profile.env.AB_FIXTURE_NODE = process.execPath; profile.env.AB_FIXTURE_FILE = file;
      writeFileSync(launcher, '@echo off\r\n"%AB_FIXTURE_NODE%" "%AB_FIXTURE_FILE%" %*\r\n');
    profile.executable = launcher;
    fixtureShutdown = () => fetch(`http://127.0.0.1:${profile.port}/stop/${nonce}`).catch(()=>{});
    await call('profile.save', {profile});
    const ready = call('runtime.ensure', {profileId:profile.id});
    let recordedChild = false, listening = false;
    for(let i=0;i<80;i++) {
      await sleep(100);
      listening ||= await fetch(`http://127.0.0.1:${profile.port}/`).then(()=>true,()=>false);
      try { if(JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id]?.server) recordedChild=true; } catch {}
      if(listening && recordedChild) break;
    }
    const result = await ready;
    assert.equal(result.state,'error');
    assert.match(result.error,/^OpenCode HTTP and browser MCP did not become ready within 60 seconds\. .* Last check: Managed OpenCode must require Basic authentication\.$/);
    const alive = await fetch(`http://127.0.0.1:${profile.port}/`).then(()=>true,()=>false);
    outcome.observed = {listening, recordedChild, aliveAfterFailure:alive};
    assert(listening, 'Synthetic .cmd fixture never opened its listener');
    assert(recordedChild, 'R03 verified .cmd child listener was not persisted before health failed');
    assert.equal(alive,false,'R03 failed ensure left the synthetic child server listening');
    assert(!JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id]);
    outcome.checks.push('R03-unhealthy-cmd-child-recorded-and-terminated');
  } else if (scenario === 'cmd-tree-stop') {
    // A .cmd launcher whose server never listens: no listener is ever recorded, so Stop
    // has only the launcher (cmd.exe) to start from and must still end its whole tree.
    assert.equal(kind, 'cmd');
    const file = join(home, 'silent-tree.mjs'), launcher = join(home, 'silent-tree.cmd'), pidFile = join(home, 'silent-tree.json');
    writeFileSync(file, `import {spawn} from 'node:child_process'; import {writeFileSync} from 'node:fs';
setTimeout(()=>process.exit(0),150000);
if (process.argv[2] !== 'leaf') {
  const leaf = spawn(process.execPath,[process.argv[1],'leaf'],{stdio:'ignore'});
  writeFileSync(process.env.AB_FIXTURE_PIDS,JSON.stringify({server:process.pid,leaf:leaf.pid}));
}`);
    profile.env.AB_FIXTURE_NODE = process.execPath; profile.env.AB_FIXTURE_FILE = file; profile.env.AB_FIXTURE_PIDS = pidFile;
    writeFileSync(launcher, '@echo off\r\n"%AB_FIXTURE_NODE%" "%AB_FIXTURE_FILE%" %*\r\n');
    profile.executable = launcher;
    const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
    await call('profile.save', {profile});
    const ready = call('runtime.ensure', {profileId:profile.id});
    let tree, recordedServer = false;
    for (let i = 0; i < 100 && !tree; i++) { await sleep(100); try { tree = JSON.parse(readFileSync(pidFile)); } catch {} }
    assert(tree, 'Synthetic .cmd tree never started');
    await sleep(500);
    const before = { server: alive(tree.server), leaf: alive(tree.leaf) };
    try { recordedServer = Boolean(JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id]?.server); } catch {}
    // The fixtures end themselves after 150 seconds; they are never killed by PID from here.
    const result = await ready;
    await sleep(300);
    const after = { server: alive(tree.server), leaf: alive(tree.leaf) };
    outcome.observed = { before, after, recordedServer };
    assert.equal(result.state, 'error');
    assert(before.server && before.leaf, 'Fixture tree must be running before the failed start is cleaned up');
    assert.equal(recordedServer, false, 'This scenario requires a stop without a recorded listener');
    assert(!after.server && !after.leaf, 'Stop left processes of the .cmd launcher tree running');
    assert(!JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id]);
    assert.equal((await call('runtime.status', {profileId:profile.id})).state, 'stopped', 'The resident Bridge must survive stopping the tree');
    await call('profile.delete', {profileId:profile.id}); outcome.checks.push('D1-cmd-launcher-tree-stopped-without-recorded-listener');
  } else if (scenario === 'wsl-start-failure') {
    assert.equal(kind,'wsl'); profile.executable = '/bin/true'; profile.directory = '/nonexistent-agent-browser-' + randomBytes(10).toString('hex');
    await call('profile.save',{profile});
    assert.equal((await call('runtime.ensure',{profileId:profile.id})).state,'error');
    await call('runtime.stop',{profileId:profile.id});
    assert(!JSON.parse(readFileSync(join(home,'runtime.json'))).runtimes[profile.id], 'R04 failed WSL launch retained its ownership record');
    await call('profile.save',{profile:{...profile,name:'Editable after failed start'}});
    await call('profile.delete',{profileId:profile.id});
    outcome.checks.push('R04-wsl-invalid-directory-stop-edit-delete');
  } else if (scenario === 'doctor-env') {
    profile.env.AB_DOCTOR_FIXTURE = 'fixture-env-present';
    if(kind === 'wsl') {
      profile.env.AB_DOCTOR_HOME = profile.env.HOME;
      const file = join(home,'version-env.sh');
      writeFileSync(file, `#!/bin/sh\n[ "$AB_DOCTOR_FIXTURE" = fixture-env-present ] && [ "$PWD" = "$AB_DOCTOR_DIRECTORY" ] && [ "$HOME" = "$AB_DOCTOR_HOME" ] || exit 1\nprintf 'opencode v2.6.7\\n'\n`);
      profile.executable = windowsToWsl(file); profile.directory = '/tmp';
    } else {
      const file = join(home,'version-env.cmd');
      writeFileSync(file, '@echo off\r\nif not "%AB_DOCTOR_FIXTURE%"=="fixture-env-present" exit /b 1\r\nif not "%CD%"=="%AB_DOCTOR_DIRECTORY%" exit /b 1\r\necho opencode v2.6.7\r\n');
      profile.executable = file;
    }
    profile.env.AB_DOCTOR_DIRECTORY = profile.directory;
    await call('profile.save',{profile});
    const result = await call('doctor.run',{profileId:profile.id});
    assert(result.checks.some(check => check.id === 'executable' && check.status === 'ok'), 'D01 doctor must use the profile environment and working directory');
    await call('profile.delete',{profileId:profile.id}); outcome.checks.push('D01-profile-environment-and-directory');
  } else throw Error('Unknown regression scenario');
}
try {
  launch(); await connect();
  if (scenario) { await regression(); outcome.ok = true; } else {
  const started = JSON.parse(execFileSync(exe, ['--home', home, 'start', '--port', String(port)], { env: process.env, timeout: 20_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  assert(started.running && started.port === port);
  assert.equal(JSON.parse(readFileSync(join(home, 'config.json'))).port, port);
  await call('profile.save', { profile, makeDefault: true });
  const cliReady = JSON.parse(execFileSync(exe, ['--home', home, 'runtime', 'start', '--profile', profile.id], { env: process.env, timeout: 75_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  assert(cliReady.state === 'ready' && !('password' in cliReady) && !('username' in cliReady));
  outcome.checks.push('custom-start-persists-port-and-cli-runtime-start-redacts-credentials');
  const [first, concurrent] = await Promise.all([call('runtime.ensure', { profileId: profile.id }), call('runtime.ensure', { profileId: profile.id })]);
  assert(first.state === 'ready', first.error || 'Runtime must become ready');
  assert(first.baseUrl === concurrent.baseUrl && first.password === concurrent.password, 'Concurrent ensure must share one runtime');
  outcome.checks.push('concurrent-ensure-shares-one-runtime');
  const doctor = await call('doctor.run', { profileId: profile.id });
  for (const id of ['bridge', 'extension', 'executable', 'opencode', 'mcp']) assert(doctor.checks.some(check => check.id === id && check.status === 'ok'), `${id} diagnostic must be okay`);
  assert(doctor.checks.some(check => check.id === 'model' && check.inferenceTested === false));
  assert(!JSON.stringify(doctor).includes(first.password));
  outcome.checks.push('doctor-authenticated-bridge-extension-executable-mcp-model-metadata-no-inference');
  const auth = 'Basic ' + Buffer.from(first.username + ':' + first.password).toString('base64');
  const config = await fetch(first.baseUrl + '/config?directory=' + encodeURIComponent(profile.directory), { headers: { Authorization: auth } }).then(response => response.json());
  assert(config.instructions.includes('fixture-preserved') && config.mcp.fixture && config.mcp.browser);
  assert.equal(config.mcp.browser.environment.AGENT_BROWSER_PORT, String(port));
  outcome.checks.push('overlay-preserves-settings-and-actual-port');
  if (kind !== 'native') {
    const output = execFileSync(exe, ['--home', home, 'attach', '--profile', profile.id], { env: process.env, timeout: 30_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert(output.includes('attach-fixture-authenticated')); outcome.checks.push('attach-argv-environment-authenticates-same-server');
  }
  const [again, status] = await Promise.all([call('runtime.ensure', { profileId: profile.id }), call('runtime.status', { profileId: profile.id }), call('heartbeat')]);
  assert(first.baseUrl === again.baseUrl && !('password' in status)); outcome.checks.push('reuse-status-redaction-heartbeat');
  ws.close(); bridge.kill(); await sleep(400); launch(); await connect();
  const restarted = await call('runtime.ensure', { profileId: profile.id });
  assert(restarted.baseUrl === first.baseUrl && restarted.password === first.password, 'Bridge restart must reuse its owned server');
  outcome.checks.push('bridge-restart-reuses-owned-server');
  const stopped = JSON.parse(execFileSync(exe, ['--home', home, 'runtime', 'stop-all', '--json'], { env: process.env, timeout: 30_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  assert.deepEqual(stopped.stoppedProfiles, [profile.id]); assert.deepEqual(stopped.errors, []);
  assert.equal((await call('runtime.status', { profileId: profile.id })).state, 'stopped');
  outcome.checks.push('cli-stop-all-owned-runtime-confirmed-stopped'); await call('profile.delete', { profileId: profile.id }); outcome.ok = true;
  }
} catch (error) {
  outcome.error = error.message;
  try { await call('runtime.stop', { profileId: profile.id }); } catch { outcome.cleanup = 'Runtime ownership record was retained in the isolated home'; }
} finally { await fixtureShutdown?.(); ws?.close(); bridge?.kill(); }
if (outcome.ok) {
  // A passing run leaves nothing in %TEMP%. The Bridge may still hold serve.log for a moment after kill.
  try { rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
  catch (error) { outcome.ok = false; outcome.error = 'The isolated home could not be removed: ' + error.message; }
}
// A failed run keeps its home and result for diagnosis.
if (!outcome.ok) writeFileSync(join(home, 'result.json'), JSON.stringify(outcome, null, 2));
console.log(JSON.stringify(outcome)); process.exitCode = outcome.ok ? 0 : 1;
