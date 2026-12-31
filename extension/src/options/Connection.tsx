import { useEffect, useRef, useState } from "react";
import { harnessName, kindName, stdioHarness } from "../agents/harness";
import { resolveCompatibility, type CompatibilityReport } from "../agents/compatibility";
import type { Harness } from "../agents/types";
import { DEFAULT_BRIDGE_URL, type ConnStatus } from "../background/bridge-connection";
import { CompatibilityReportView, VerdictBadge } from "../sidepanel/CompatibilityView";
import { bridgeRequest, type Data } from "../sidepanel/workbench-state";
import { HarnessSearch } from "./HarnessSearch";
import { validatePairing, profilePayload, sameLaunchSettings, type ProfileForm, passwordDropped, formFromProfile, withProfileId } from "./profile-form";

const LABELS: Record<ConnStatus["state"], string> = {
  unpaired: "아직 연결하지 않았습니다.",
  connecting: "연결하는 중…",
  connected: "Bridge에 연결되었습니다.",
  auth_failed: "상호 인증에 실패했습니다. 주소·버전·토큰을 확인하세요.",
  not_paired: "다른 확장과 페어링되어 있습니다. 다시 페어링하세요.",
  disconnected: "Bridge 연결을 다시 시도하는 중…",
};
const blank: ProfileForm = { harness: "opencode", id: "", name: "", kind: "windows", directory: "", executable: "", distribution: "", user: "", baseUrl: "http://127.0.0.1:4096", username: "opencode", password: "", port: "", envText: "" };
const announce = (message: Data) => chrome.runtime.sendMessage({ kind: "profiles-changed", ...message }).catch(() => {});

type Props = {
  status: ConnStatus;
  profiles?: Data[];
  defaultId: string;
  busy: boolean;
  /** Runs one action at a time; what it returns is shown as the result. */
  run: (action: () => Promise<string | void>) => Promise<void>;
  refresh: () => Promise<void>;
};

export function Connection(props: Props) {
  return <><Pairing {...props} /><Profiles {...props} /></>;
}

function Pairing({ status, busy, run }: Props) {
  const [url, setUrl] = useState(DEFAULT_BRIDGE_URL), [token, setToken] = useState(""), [code, setCode] = useState("");
  const codeInput = useRef<HTMLInputElement>(null);
  // Only a missing or rejected pairing opens the pairing fields. A paired browser whose Bridge is stopped
  // needs the Bridge started, not a new code.
  const folded = ["connected", "connecting", "disconnected"].includes(status.state);
  useEffect(() => {
    let active = true;
    void chrome.storage.local.get("bridgeUrl").then(stored => { if (active && typeof stored.bridgeUrl === "string") setUrl(stored.bridgeUrl); }).catch(() => {});
    return () => { active = false; };
  }, []);
  useEffect(() => { if (status.state === "unpaired" || status.state === "not_paired") codeInput.current?.focus(); }, [status.state]);
  const pair = () => run(async () => {
    const response = await chrome.runtime.sendMessage({ kind: "pair-with-code", code });
    if (!response?.ok) throw new Error(response?.error?.message ?? "페어링하지 못했습니다.");
    setCode("");
    return "Bridge와 연결했습니다.";
  });
  const save = () => run(async () => {
    await chrome.storage.local.set(validatePairing(url, token));
    setToken("");
    await chrome.runtime.sendMessage({ kind: "reconnect" });
    return "저장했습니다. 연결 상태를 확인하세요.";
  });
  const byCode = <form className="inline-form" onSubmit={event => { event.preventDefault(); if (code.length === 6) void pair(); }}>
    <label>페어링 코드<input ref={codeInput} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="6자리 숫자" /></label>
    <button type="submit" className="primary" disabled={busy || code.length !== 6}>코드로 연결</button>
  </form>;
  const byToken = <form onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="grid">
      <label>Bridge 주소<input value={url} onChange={event => setUrl(event.target.value)} autoComplete="off" /></label>
      <label>페어링 토큰<input type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="off" placeholder="비워 두면 지금 토큰을 씁니다" /></label>
    </div>
    <button type="submit" disabled={busy}>저장 후 연결</button>
  </form>;
  return <>
    <p role="status" className={"connection-line " + status.state}>{LABELS[status.state]}</p>
    {status.state === "disconnected" && status.retryInMs !== undefined && <p>Bridge가 꺼져 있으면 Windows 설치 폴더의 start-bridge.cmd로 시작하세요. 시작하면 저절로 다시 연결합니다. <button type="button" onClick={() => void chrome.runtime.sendMessage({ kind: "reconnect" }).catch(() => {})}>다시 연결</button></p>}
    {folded
      ? <details className="pairing-change"><summary>다시 페어링하거나 주소 바꾸기</summary>{byCode}{byToken}</details>
      : <>
        <p>설치 마법사의 [Chrome 연결] 단계에 표시된 6자리 코드를 입력하세요.</p>
        {byCode}
        <details><summary>코드가 없으면 토큰으로 연결하기</summary>{byToken}</details>
      </>}
  </>;
}

function Profiles({ status, profiles, defaultId, busy, run, refresh }: Props) {
  const [form, setForm] = useState<ProfileForm>(blank), [makeDefault, setMakeDefault] = useState(true);
  const [mode, setMode] = useState<"new" | "edit">();
  const [deletingId, setDeletingId] = useState<string>();
  const [compat, setCompat] = useState<Record<string, CompatibilityReport>>({});
  const nameInput = useRef<HTMLInputElement>(null);
  const connected = status.state === "connected", idle = connected && !busy;
  const editing = mode === "edit";
  useEffect(() => { if (!connected) setDeletingId(undefined); }, [connected]);
  useEffect(() => {
    if (!mode) return;
    nameInput.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
    nameInput.current?.focus();
    // The user can also write the id of a new one: only opening another profile moves the cursor.
  }, [mode, editing && form.id]);
  const open = (next: "new" | "edit", values = blank, isDefault = true) => { setForm(values); setMakeDefault(isDefault); setMode(next); };
  const close = () => { setForm(blank); setMakeDefault(true); setMode(undefined); };
  const field = (key: keyof ProfileForm, value: string) => setForm(previous => ({ ...previous, [key]: value }));
  const native = stdioHarness(form.harness);
  const selectHarness = (harness: Harness) => setForm(previous => ({
    ...previous, harness, kind: previous.kind === "external" ? "windows" : previous.kind,
    executable: "", username: "", password: "", envText: "", port: "",
  }));
  const save = () => run(async () => {
    const payload = profilePayload(editing ? form : withProfileId(form));
    const original = editing ? profiles?.find(item => item.id === form.id) : undefined;
    const metadataOnly = !!original && sameLaunchSettings(formFromProfile(blank, original), payload);
    await (metadataOnly
      ? bridgeRequest("profile.updateMetadata", { profileId: payload.id, name: payload.name, makeDefault })
      : bridgeRequest("profile.save", { profile: payload, makeDefault }));
    await announce({ profileId: payload.id, metadataOnly });
    close();
    await refresh();
    return !metadataOnly && passwordDropped(original as (Data & { kind: string }) | undefined, payload)
      ? "실행 방식·서버 주소·인증 사용자 중 하나가 바뀌어 이전 비밀번호는 지웠습니다. 인증이 필요한 서버라면 새 비밀번호를 입력해 다시 저장하세요."
      : "실행 환경을 저장했습니다.";
  });
  const start = (profile: Data) => run(async () => {
    const info = await bridgeRequest("runtime.ensure", { profileId: profile.id });
    if (info.state !== "ready") throw new Error(info.error ?? "실행 환경을 준비하지 못했습니다.");
    const report = resolveCompatibility(profile.harness, info, info.capabilities);
    if (report) setCompat(previous => ({ ...previous, [profile.id]: report }));
    // An open side panel hears this directly: it reconnects to a started server.
    await announce({ profileId: profile.id, runtime: "started" });
    return `${profile.name}: 준비됨 · ${harnessName(profile.harness)} ${info.version ?? "버전 정보 없음"}`;
  });
  const stop = (profile: Data) => run(async () => {
    const { stopped } = await bridgeRequest("runtime.stop", { profileId: profile.id });
    if (stopped) await announce({ profileId: profile.id, runtime: "stopped" });
    if (stdioHarness(profile.harness)) return stopped ? "하네스를 중지했습니다. 대화 기록은 유지됩니다." : "실행 중인 하네스가 없습니다.";
    return stopped ? "Bridge가 시작한 서버를 종료했습니다." : "종료할 서버가 없습니다. 직접 실행한 서버는 그대로 둡니다.";
  });
  const remove = (profile: Data) => {
    setDeletingId(undefined);
    void run(async () => {
      await bridgeRequest("profile.delete", { profileId: profile.id });
      if (editing && form.id === profile.id) close();
      await announce({ profileId: profile.id });
      await refresh();
      return "실행 환경을 삭제했습니다.";
    });
  };
  return <>
    <div className="row heading"><h3>실행 환경</h3>{!!profiles?.length && mode !== "new" && <button type="button" disabled={!idle} onClick={() => open("new")}>프로필 추가</button>}</div>
    {!connected && <p>Bridge에 연결하면 등록한 실행 환경이 보입니다.</p>}
    <ul className="profiles">{profiles?.map(profile => {
      const variables = Array.isArray(profile.envKeys) ? profile.envKeys.length : 0;
      const about = [harnessName(profile.harness), kindName(profile.kind), profile.hasPassword && "비밀번호 저장됨", variables && `환경변수 ${variables}개`].filter(Boolean).join(" · ");
      const report = compat[profile.id];
      return <li key={profile.id}>
        <div><strong>{profile.name}</strong>{profile.id === defaultId && <span className="tag">기본</span>}{report && <VerdictBadge verdict={report.verdict} short />}<small>{about}</small><small>{profile.directory}</small></div>
        <div className="row actions">
          <button type="button" disabled={!idle} onClick={() => void start(profile)}>시작·연결 확인</button>
          <button type="button" disabled={!idle} onClick={() => void stop(profile)}>{stdioHarness(profile.harness) ? "하네스 중지" : "서버 중지"}</button>
          <button type="button" disabled={!idle} onClick={() => open("edit", formFromProfile(blank, profile), profile.id === defaultId)}>편집</button>
          <button type="button" disabled={!idle} onClick={() => setDeletingId(profile.id)}>삭제</button>
        </div>
        {report && <details className="profile-compat-details"><summary>버전 호환성 · 지원 기능 ({report.harnessLabel} {report.version})</summary><CompatibilityReportView report={report} showTimeline /></details>}
        {deletingId === profile.id && <div className="inline-confirm" role="group" aria-label="프로필 삭제 확인" onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setDeletingId(undefined); } }}>
          <p>‘{profile.name}’을 삭제할까요? OpenCode·Pi·OMP의 설정과 대화는 그대로 남습니다.</p>
          <div className="row actions"><button type="button" className="stop" disabled={busy} onClick={() => remove(profile)}>삭제 확인</button><button type="button" autoFocus onClick={() => setDeletingId(undefined)}>취소</button></div>
        </div>}
      </li>;
    })}</ul>
    {connected && (mode || profiles?.length === 0) && <form className="profile-form" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h4>{editing ? `‘${profiles?.find(item => item.id === form.id)?.name ?? form.name}’ 편집` : "새 실행 환경"}</h4>
      <div className="grid">
        <label>이름<input ref={nameInput} value={form.name} onChange={e => field("name", e.target.value)} placeholder="업무 환경" /></label>
        <label>하네스<select aria-label="하네스" value={form.harness ?? "opencode"} onChange={e => selectHarness(e.target.value as Harness)}>
          <option value="opencode">OpenCode (v2.2+)</option><option value="pi">Pi (RPC)</option><option value="omp">OMP (ACP)</option>
        </select></label>
        <label>실행 방식<select value={form.kind} onChange={e => field("kind", e.target.value)}><option value="windows">Windows에서 실행</option><option value="wsl">WSL에서 실행</option>{!native && <option value="external">이미 실행 중인 서버</option>}</select></label>
        {form.kind === "wsl" && <><label>WSL 배포판<input value={form.distribution} onChange={e => field("distribution", e.target.value)} placeholder="Ubuntu" /></label><label>WSL 사용자(선택)<input value={form.user} onChange={e => field("user", e.target.value)} /></label></>}
      </div>
      {native && <p>{harnessName(form.harness)}에 설정한 모델과 인증을 그대로 씁니다. 이 환경에서 만든 대화만 보이고, 실행하면 작업 디렉터리의 설정과 플러그인이 로드될 수 있습니다.</p>}
      {form.kind !== "external" ? <label>{harnessName(form.harness) + " 실행 파일의 절대 경로"}<input value={form.executable} onChange={e => field("executable", e.target.value)} placeholder={native ? (form.kind === "wsl" ? "/home/user/.local/bin/" + form.harness : "C:\\Tools\\" + form.harness + ".exe") : form.kind === "wsl" ? "/home/user/.opencode/bin/opencode" : "C:\\Tools\\opencode.exe"} /></label> : <label>서버 주소<input value={form.baseUrl} onChange={e => field("baseUrl", e.target.value)} /></label>}
      {form.kind !== "external" && <HarnessSearch
        key={JSON.stringify([editing && form.id, form.harness, form.kind, form.distribution, form.user])}
        form={form}
        disabled={!idle}
        choose={path => field("executable", path)}
      />}
      <label>작업 디렉터리<input value={form.directory} onChange={e => field("directory", e.target.value)} placeholder={form.kind === "wsl" ? "/home/user/project" : "C:\\Work\\project"} /></label>
      <details><summary>{native ? "환경변수·ID" : "인증·포트·환경변수·ID"}</summary>
        <p>비밀번호와 환경변수 값은 다시 보여 주지 않습니다. 편집할 때 비워 두면 저장된 값을 유지합니다.</p>
        <div className="grid">
          {!native && <>
            <label>인증 사용자<input value={form.username} onChange={e => field("username", e.target.value)} autoComplete="off" /></label>
            <label>새 비밀번호<input type="password" value={form.password} onChange={e => field("password", e.target.value)} autoComplete="new-password" /></label>
            <label>포트(선택)<input inputMode="numeric" value={form.port} onChange={e => field("port", e.target.value)} placeholder="비워 두면 자동 선택" /></label>
          </>}
          <label>ID(선택)<input value={form.id} disabled={editing} onChange={e => field("id", e.target.value)} placeholder="비워 두면 자동으로 만듭니다" /></label>
        </div>
        <label>추가 환경변수(JSON)<textarea value={form.envText} onChange={e => field("envText", e.target.value)} placeholder={'{"NAME":"value"}'} autoComplete="off" spellCheck={false} /></label>
      </details>
      <label className="check"><input type="checkbox" checked={makeDefault} onChange={e => setMakeDefault(e.target.checked)} />기본 실행 환경으로 사용</label>
      <div className="row actions"><button type="submit" className="primary" disabled={!idle}>프로필 저장</button>{mode && <button type="button" disabled={busy} onClick={close}>{editing ? "편집 취소" : "취소"}</button>}</div>
    </form>}
  </>;
}
