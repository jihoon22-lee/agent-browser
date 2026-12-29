import { harnessName, stdioHarness } from "../agents/harness";
import { resolveCompatibility, type CompatibilityReport } from "../agents/compatibility";
import type { Harness } from "../agents/types";
import { useEffect, useRef, useState } from "react";
import { DEFAULT_BRIDGE_URL, type ConnStatus } from "../background/bridge-connection";
import { bridgeRequest, codeOf, type Data } from "../sidepanel/workbench-state";
import { validatePairing, profilePayload, sameLaunchSettings, type ProfileForm, passwordDropped, formFromProfile, withProfileId } from "./profile-form";
import { HarnessSearch } from "./HarnessSearch";
import { DoctorChecks } from "./DoctorChecks";
import { CompatibilityReportView, ManifestOverviewView, VerdictBadge } from "../sidepanel/CompatibilityView";
import { ErrorNotice } from "../sidepanel/ErrorNotice";
import "./style.css";
import { BookmarksPermission } from "./BookmarksPermission";
import { AdvancedSetting } from "./AdvancedSetting";
import { WebMcpSetting } from "./WebMcpSetting";
import { CodeModeSetting } from "./CodeModeSetting";
import { TrustedInputSetting } from "./TrustedInputSetting";
import { ConfirmHighRiskSetting } from "./ConfirmHighRiskSetting";
import { ConcurrentSetting } from "./ConcurrentSetting";
import { TabGroupsPermission } from "./TabGroupsPermission";
import { NotificationsPermission } from "./NotificationsPermission";
import { McpSnippets } from "./McpSnippets";
import { THEMES, themeNames, useTheme } from "../theme/themes";
const LABELS: Record<ConnStatus["state"], string> = { unpaired: "페어링 토큰을 입력하세요.", connecting: "연결하는 중…", connected: "Bridge에 연결되었습니다.", auth_failed: "상호 인증에 실패했습니다. 주소·버전·토큰을 확인하세요.", not_paired: "다른 확장과 페어링되어 있습니다. 토큰으로 다시 페어링하세요.", disconnected: "Bridge 연결을 다시 시도하는 중…" };
const blank: ProfileForm = { harness: "opencode", id: "", name: "", kind: "windows", directory: "", executable: "", distribution: "", user: "", baseUrl: "http://127.0.0.1:4096", username: "opencode", password: "", port: "", envText: "" };
export function App() {
  const { theme, chooseTheme } = useTheme();
  const [url, setUrl] = useState(DEFAULT_BRIDGE_URL), [token, setToken] = useState("");
  // Until the background answers, the connection is being established; pairing stays folded meanwhile.
  const [status, setStatus] = useState<ConnStatus>({ state: "connecting" });
  const [pairCode, setPairCode] = useState("");
  const [profiles, setProfiles] = useState<Data[]>([]), [defaultId, setDefaultId] = useState("");
  const [form, setForm] = useState<ProfileForm>(blank), [editing, setEditing] = useState(false), [makeDefault, setMakeDefault] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [profileCompat, setProfileCompat] = useState<Record<string, CompatibilityReport>>({});
  const [bridgeExecutable, setBridgeExecutable] = useState<string>();
  const [notice, setNotice] = useState(""), [error, setErrorText] = useState(""), [errorCode, setErrorCode] = useState<string>(), [busy, setBusy] = useState(false), [doctor, setDoctor] = useState<Data>();
  const setError = (message: string, code?: string) => { setErrorText(message); setErrorCode(message ? code : undefined); };
  // An open side panel hears this directly: it stops waiting on a stopped server or reconnects to a started one.
  const runtimeChanged = (profileId: string, runtime: "started" | "stopped") => chrome.runtime.sendMessage({ kind: "profiles-changed", profileId, runtime }).catch(() => {});
  const refresh = async () => { const data = await bridgeRequest("profile.list"); setProfiles(data.profiles ?? []); setDefaultId(data.defaultProfileId ?? ""); };
  useEffect(() => {
    let active = true, connectionRevision = 0;
    void chrome.storage.local.get("bridgeUrl").then(value => { if (active && typeof value.bridgeUrl === "string") setUrl(value.bridgeUrl); }).catch(error => { if (active) setError(String(error)); });
    const initialRevision = connectionRevision;
    void chrome.runtime.sendMessage({ kind: "get-conn-status" }).then((value: ConnStatus | undefined) => { if (active && value && connectionRevision === initialRevision) setStatus(value); }).catch(() => {});
    const listener = (message: { kind?: string; status?: ConnStatus }) => { if (message.kind === "conn-status" && message.status) { connectionRevision++; setStatus(message.status); } };
    chrome.runtime.onMessage.addListener(listener); return () => { active = false; chrome.runtime.onMessage.removeListener(listener); };
  }, []);
  useEffect(() => {
    let active = true;
    if (status.state === "connected") {
      void refresh().catch(error => { if (active) setError(error instanceof Error ? error.message : String(error), codeOf(error)); });
      void bridgeRequest("status.get").then(data => {
        if (active && typeof data?.bridgeExecutable === "string" && data.bridgeExecutable) setBridgeExecutable(data.bridgeExecutable);
      }).catch(() => {});
    } else { setProfiles([]); setDefaultId(""); setDeletingId(null); }
    return () => { active = false; };
  }, [status.state]);
  // Pairing is the only thing an unpaired page can do, so the code field takes the cursor.
  const codeInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusProfileForm = () => {
    nameInput.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    nameInput.current?.focus();
  };
  useEffect(() => { if (status.state === "unpaired" || status.state === "not_paired") codeInput.current?.focus(); }, [status.state]);
  async function run(action: () => Promise<void>) { if (busy) return; setBusy(true); setError(""); setNotice(""); try { await action(); } catch (error) { setError(error instanceof Error ? error.message : "요청에 실패했습니다.", codeOf(error)); } finally { setBusy(false); } }
  async function saveProfile() {
    const payload = profilePayload(editing ? form : withProfileId(form));
    const original = editing ? profiles.find(item => item.id === form.id) : undefined;
    const metadataOnly = !!original && sameLaunchSettings(formFromProfile(blank, original), payload);
    if (metadataOnly) {
      await bridgeRequest("profile.updateMetadata", { profileId: payload.id, name: payload.name, makeDefault });
    } else {
      await bridgeRequest("profile.save", { profile: payload, makeDefault });
    }
    await chrome.runtime.sendMessage({ kind: "profiles-changed", profileId: payload.id, metadataOnly }).catch(() => {});
    setForm(blank);
    setEditing(false);
    await refresh();
    setNotice(!metadataOnly && passwordDropped(original as (Data & { kind: string }) | undefined, payload)
      ? "실행 방식·서버 주소·인증 사용자 중 하나가 바뀌어 이전 비밀번호는 지웠습니다. 인증이 필요한 서버라면 새 비밀번호를 입력해 다시 저장하세요."
      : "실행 프로필을 저장했습니다.");
  }
  const field = (key: keyof ProfileForm, value: string) => setForm(previous => ({ ...previous, [key]: value }));
  const native = stdioHarness(form.harness);
  const selectHarness = (harness: Harness) => setForm(previous => ({
    ...previous, harness, kind: previous.kind === "external" ? "windows" : previous.kind,
    executable: "", username: "", password: "", envText: "", port: "",
  }));
  const connected = status.state === "connected";
  // Only a missing or rejected pairing opens the pairing fields. A paired browser whose Bridge is stopped
  // needs the Bridge started, not a new code.
  const pairingFolded = connected || status.state === "connecting" || status.state === "disconnected";
  const pairingFields = <>
      <form onSubmit={event => { event.preventDefault(); if (busy || pairCode.length !== 6) return; void run(async () => { const response = await chrome.runtime.sendMessage({ kind: "pair-with-code", code: pairCode }); if (!response?.ok) throw new Error(response?.error?.message ?? "페어링하지 못했습니다."); setPairCode(""); setNotice("Bridge와 연결했습니다."); }); }}>
        <label>페어링 코드<input ref={codeInput} value={pairCode} onChange={event => setPairCode(event.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="6자리 숫자" /></label>
        <button type="submit" className="primary" disabled={busy || pairCode.length !== 6}>코드로 연결</button>
      </form>
      <form onSubmit={event => { event.preventDefault(); if (busy) return; void run(async () => { const next = validatePairing(url, token); await chrome.storage.local.set(next); setToken(""); await chrome.runtime.sendMessage({ kind: "reconnect" }); setNotice("저장했습니다. 연결 상태를 확인하세요."); }); }}>
        <label>Bridge 주소<input value={url} onChange={event => setUrl(event.target.value)} autoComplete="off" /></label>
        <label>페어링 토큰<input type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="off" placeholder="기존 토큰을 유지하려면 비워두세요" /></label>
        <button type="submit" disabled={busy}>저장 후 연결</button>
      </form>
    </>;
  return <main className="options"><header className="options-header"><div><h1>AgentBrowser 설정</h1><p>PC에 설치된 OpenCode, Pi 또는 OMP를 Chrome에 연결합니다.</p></div><label>테마<select aria-label="테마" value={theme} onChange={event => chooseTheme(event.target.value)}>{(["system", ...THEMES] as const).map(name => <option key={name} value={name}>{themeNames[name]}</option>)}</select></label></header>
    {error && <ErrorNotice message={error} code={errorCode} />}{notice && <p role="status" className="notice">{notice}</p>}
    <section><h2>Bridge 페어링</h2>
      <p role="status" className={connected ? "connected-line" : undefined}>{connected ? "✓ " : ""}{LABELS[status.state]}</p>
      {status.state === "disconnected" && status.retryInMs !== undefined && <p>Bridge가 꺼져 있으면 Windows의 설치 폴더에서 start-bridge.cmd로 시작하세요. 시작하면 자동으로 다시 연결합니다. <button onClick={() => void chrome.runtime.sendMessage({ kind: "reconnect" }).catch(() => {})}>다시 연결</button></p>}
      {pairingFolded ? <details className="pairing-change"><summary>다시 페어링하거나 연결 정보 바꾸기</summary>{pairingFields}</details> : <><p>설치 마법사의 [Chrome 연결] 단계에 표시된 6자리 코드를 입력하세요. 코드가 없으면 아래에 설치 폴더의 페어링 토큰을 직접 입력할 수 있습니다.</p>{pairingFields}</>}
    </section>
    <section><div className="row"><h2>에이전트 실행 환경</h2><button type="button" disabled={busy || !connected} onClick={() => { setForm(blank); setEditing(false); setMakeDefault(true); focusProfileForm(); }}>프로필 추가</button></div>
      {!connected && <p>Bridge에 먼저 연결하세요.</p>}
      <ul className="profiles">{profiles.map(profile => {
        const envCount = Array.isArray(profile.envKeys) ? profile.envKeys.length : 0;
        const meta = [harnessName(profile.harness), profile.kind, profile.id === defaultId ? "기본" : "", profile.hasPassword ? "비밀번호 저장됨" : "", envCount ? `환경변수 ${envCount}개` : ""].filter(Boolean).join(" · ");
        const compat = profileCompat[profile.id];
        return <li key={profile.id}><div><strong>{profile.name}</strong> <span>{meta}</span>{compat && <>{" "}<VerdictBadge verdict={compat.verdict} short /></>}<small>{profile.directory}</small></div><div className="row profile-actions">
        <button type="button" disabled={busy || !connected} onClick={() => { setForm(formFromProfile(blank, profile as unknown as Record<string, unknown>)); setEditing(true); setMakeDefault(profile.id === defaultId); focusProfileForm(); }}>편집</button>
        <button type="button" disabled={busy || !connected} onClick={() => void run(async () => { const info = await bridgeRequest("runtime.ensure", { profileId: profile.id }); if (info.state !== "ready") throw new Error(info.error ?? "실행 환경을 준비하지 못했습니다."); const nextCompat = resolveCompatibility(profile.harness, info, info.capabilities); if (nextCompat) setProfileCompat(previous => ({ ...previous, [profile.id]: nextCompat })); await runtimeChanged(profile.id, "started"); setNotice(`${profile.name}: 준비됨 · ${harnessName(profile.harness)} ${info.version ?? "버전 정보 없음"}`); })}>시작·연결 확인</button>
        <button type="button" disabled={busy || !connected} onClick={() => void run(async () => { const info = await bridgeRequest("runtime.stop", { profileId: profile.id }); if (info.stopped) await runtimeChanged(profile.id, "stopped"); setNotice(stdioHarness(profile.harness) ? (info.stopped ? "하네스를 중지했습니다. 대화 기록은 유지됩니다." : "실행 중인 하네스가 없습니다.") : info.stopped ? "Bridge가 시작한 서버를 종료했습니다." : "종료할 소유 서버가 없습니다. 기존 외부 서버는 유지됩니다."); })}>{stdioHarness(profile.harness) ? "하네스 중지" : "서버 중지"}</button>
        <button type="button" disabled={busy || !connected} onClick={() => setDeletingId(profile.id)}>삭제</button>
      </div>
      {compat && <details className="profile-compat-details"><summary>버전 호환성 · 지원 기능 ({compat.harnessLabel} {compat.version})</summary><CompatibilityReportView report={compat} showTimeline /></details>}
      {deletingId === profile.id && <div className="inline-confirm" role="group" aria-label="프로필 삭제 확인" onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setDeletingId(null); } }}><p>프로필 '{profile.name}'을 삭제할까요? 기존 하네스 설정·대화는 유지됩니다.</p><div className="row profile-actions"><button type="button" className="stop" disabled={busy} onClick={() => { setDeletingId(null); void run(async () => { await bridgeRequest("profile.delete", { profileId: profile.id }); if (editing && form.id === profile.id) { setForm(blank); setEditing(false); } await chrome.runtime.sendMessage({ kind: "profiles-changed", profileId: profile.id }).catch(() => {}); await refresh(); setNotice("프로필을 삭제했습니다."); }); }}>삭제 확인</button><button type="button" autoFocus onClick={() => setDeletingId(null)}>취소</button></div></div>}
      </li>;
      })}</ul>
      <form onSubmit={event => { event.preventDefault(); void run(saveProfile); }}>
        <h3>{editing ? "프로필 편집" : "새 프로필"}</h3><div className="grid"><label>ID(선택)<input value={form.id} disabled={editing} onChange={e => field("id", e.target.value)} placeholder="비워 두면 자동으로 만듭니다" /></label><label>이름<input ref={nameInput} value={form.name} onChange={e => field("name", e.target.value)} placeholder="업무 환경" /></label></div>
        <label>하네스<select aria-label="하네스" value={form.harness ?? "opencode"} onChange={e => selectHarness(e.target.value as Harness)}>
          <option value="opencode">OpenCode (v2.2+)</option><option value="pi">Pi (RPC)</option><option value="omp">OMP (ACP)</option>
        </select></label>
        {native && <p>기존 {harnessName(form.harness)}의 모델과 인증을 사용합니다. 이 프로필에서 만든 대화만 표시합니다. 실행하면 해당 폴더의 하네스 설정과 플러그인이 로드될 수 있습니다.</p>}
        <label>실행 방식<select value={form.kind} onChange={e => field("kind", e.target.value)}><option value="windows">Windows 네이티브</option><option value="wsl">WSL</option>{!native && <option value="external">이미 실행 중인 서버</option>}</select></label>
        {form.kind !== "external" ? <label>{harnessName(form.harness) + " 실행 파일의 절대 경로"}<input value={form.executable} onChange={e => field("executable", e.target.value)} placeholder={native ? (form.kind === "wsl" ? "/home/user/.local/bin/" + form.harness : "C:\\Tools\\" + form.harness + ".exe") : form.kind === "wsl" ? "/home/user/.opencode/bin/opencode" : "C:\\Tools\\opencode.exe"} /></label> : <label>서버 주소<input value={form.baseUrl} onChange={e => field("baseUrl", e.target.value)} /></label>}
        {form.kind === "wsl" && <div className="grid"><label>WSL 배포판<input value={form.distribution} onChange={e => field("distribution", e.target.value)} placeholder="Ubuntu" /></label><label>WSL 사용자(선택)<input value={form.user} onChange={e => field("user", e.target.value)} /></label></div>}
        {form.kind !== "external" && <HarnessSearch
          key={JSON.stringify([form.id, form.harness, form.kind, form.distribution, form.user, editing])}
          form={form}
          disabled={busy || !connected}
          choose={path => field("executable", path)}
        />}
        <label>작업 디렉터리<input value={form.directory} onChange={e => field("directory", e.target.value)} placeholder={form.kind === "wsl" ? "/home/user/project" : "C:\\Work\\project"} /></label>
        <details><summary>{native ? "환경변수" : "인증·환경변수·포트"}</summary><p>민감한 값은 목록에 표시하지 않습니다. 같은 하네스를 편집할 때 비워 두면 저장된 값을 유지합니다.</p>
          {!native && <>
          <div className="grid"><label>인증 사용자<input value={form.username} onChange={e => field("username", e.target.value)} autoComplete="off" /></label><label>새 비밀번호<input type="password" value={form.password} onChange={e => field("password", e.target.value)} autoComplete="new-password" /></label></div>
          <label>포트(선택)<input inputMode="numeric" value={form.port} onChange={e => field("port", e.target.value)} placeholder="비워두면 자동 선택" /></label>
          </>}
          <label>추가 환경변수(JSON)<textarea value={form.envText} onChange={e => field("envText", e.target.value)} placeholder={'{"NAME":"value"}'} autoComplete="off" spellCheck={false} /></label>
        </details><label className="check"><input type="checkbox" checked={makeDefault} onChange={e => setMakeDefault(e.target.checked)} />기본 실행 환경으로 사용</label><div className="row profile-actions"><button type="submit" className="primary" disabled={busy || !connected}>프로필 저장</button>{editing && <button type="button" disabled={busy} onClick={() => { setForm(blank); setEditing(false); setMakeDefault(true); }}>편집 취소</button>}</div>
      </form>
    </section>
    <BookmarksPermission />
    <ConcurrentSetting />
    <TrustedInputSetting />
    <ConfirmHighRiskSetting />
    <AdvancedSetting />
    <WebMcpSetting />
    <CodeModeSetting connected={connected} />
    <TabGroupsPermission />
    <NotificationsPermission />
    <McpSnippets bridgeExecutable={bridgeExecutable} />
    <section><h2>연결 진단</h2><p>Extension·Bridge·실행 환경·하네스·MCP 상태를 확인합니다. 모델 요청은 보내지 않습니다.</p><button disabled={busy || !connected} onClick={() => void run(async () => { setDoctor(await bridgeRequest("doctor.run")); })}>진단 실행</button>{doctor && <DoctorChecks result={doctor} profiles={profiles} />}<details className="compat-overview-details"><summary>하네스별 공식 기준선 및 지원 기능 비교 (OpenCode · Pi · OMP)</summary><ManifestOverviewView /></details></section>
  </main>;
}
