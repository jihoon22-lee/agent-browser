import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { AgentClient, Data } from "../agents/types";
import { CopyButton } from "./CopyButton";
import { CHECKS, conflictOf, needsComparison, needsField, savePlan, type Check, type SaveForm, type SavePlan } from "./save-as";
import { buildAiRefinePrompt, type WorkflowDraft } from "./workflow-extract";
import "./panel-tools.css";

const errorText = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);

export type SaveAsPanelHandle = {
  appendText: (text: string) => void;
  loadWorkflow: (draft: WorkflowDraft) => void;
};

type Props = {
  pickRef?: Ref<(text: string) => void>;
  panelRef?: Ref<SaveAsPanelHandle>;
  api?: AgentClient;
  apiVersion: "v1" | "v2" | "native";
  /** The connection's revision: a reconnect (another profile or project folder) drops the preview. */
  revision: number;
  directory?: string;
  lastUserText: string;
  commands: Data[];
  skills: Data[];
  refreshCommands(): Promise<Data[] | undefined>;
  onRefineWithAi?: (prompt: string) => void;
};
/** What was shown, frozen: confirming writes exactly this, through this client, or nothing. */
type Preview = { plan: SavePlan; mode: "write" | "copy"; api: AgentClient; revision: number };
type Saved = { name: string; kind: SavePlan["kind"]; path: string; listed?: boolean };

const V1_NOTE = "OpenCode v1에는 파일을 쓰는 API가 없어 패널이 저장하지 않습니다. 위 경로에 이 내용으로 파일을 직접 만드세요. v1에서는 새 커맨드·스킬 파일이 OpenCode를 다시 시작한 뒤에야 목록에 나타납니다.";
const V2_NOTE = "이 OpenCode 서버에서 파일 쓰기 API를 확인하지 못해 패널이 저장하지 않습니다. 위 경로에 이 내용으로 파일을 직접 만들면 약 1초 안에 목록에 나타납니다.";
const NATIVE_NOTE = "Pi·OMP 환경에서는 아래 내용을 복사해 프로젝트의 스킬/프롬프트 파일로 저장해 재사용할 수 있습니다.";

/** Tools drawer: save a prompt as this project's command or skill file, after showing the exact path and content. */
export function SaveAsPanel({ pickRef, panelRef, api, apiVersion, revision, directory, lastUserText, commands, skills, refreshCommands, onRefineWithAi }: Props) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<SaveForm>({ kind: "command", name: "", description: "", content: "" });
  const [preview, setPreview] = useState<Preview>();
  const [saved, setSaved] = useState<Saved>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // What the panel is connected to now: a result for another connection is dropped, as in ProjectList.
  const live = useRef({ api, revision });
  live.current = { api, revision };
  const current = (at: { api?: AgentClient; revision: number }) => live.current.api === at.api && live.current.revision === at.revision;
  useEffect(() => { if (open) setForm(current => current.content ? current : { ...current, content: lastUserText }); }, [open]);
  // Another profile or project folder: the preview named a file there no longer, and what was said is about the old one.
  useEffect(() => { setPreview(undefined); setSaved(undefined); setError(""); setBusy(false); }, [revision, api]);
  // Listed once the server's command.updated / skill.updated refreshed the panel's lists; otherwise read once more.
  useEffect(() => {
    if (!saved || saved.listed !== undefined) return;
    const listed = (items: Data[]) => items.some(item => item.name === saved.name);
    if (listed(saved.kind === "command" ? commands : [...skills, ...commands])) { setSaved({ ...saved, listed: true }); return; }
    const timer = setTimeout(() => void (async () => {
      let found = false;
      try { found = listed(saved.kind === "command" ? (await refreshCommands()) ?? (await api?.getCommands()) ?? [] : (await api?.getSkills()) ?? []); }
      catch { /* Said as not listed yet. */ }
      setSaved(current => current === saved ? { ...saved, listed: found } : current);
    })(), 3_000);
    return () => clearTimeout(timer);
  }, [saved, commands, skills]);

  const generation = useRef(0);
  const edit = (patch: Partial<SaveForm>) => { generation.current++; setForm(current => ({ ...current, ...patch })); setPreview(undefined); setError(""); };
  const section = useRef<HTMLDetailsElement>(null);
  const focusName = () => {
    if (section.current) section.current.open = true;
    window.requestAnimationFrame?.(() => {
      if (!section.current?.open) return;
      section.current.scrollIntoView?.({ block: "start" });
      section.current.querySelector<HTMLInputElement>('input[aria-label="이름"]')?.focus({ preventScroll: true });
    });
  };
  const appendText = (text: string) => {
    generation.current++;
    setPreview(undefined); setSaved(undefined); setError("");
    setForm(current => current.content.includes(text) ? current : {
      ...current, content: current.content.trim() ? current.content.trimEnd() + "\n\n" + text : text,
    });
    focusName();
  };
  const loadWorkflow = (draft: WorkflowDraft) => {
    generation.current++;
    setPreview(undefined); setSaved(undefined); setError("");
    setForm(current => ({
      ...current,
      kind: "skill",
      name: current.name.trim() || draft.name,
      description: draft.description,
      content: draft.content,
      ...(draft.expected ? { expected: draft.expected } : {}),
    }));
    focusName();
  };
  useImperativeHandle(pickRef, () => appendText, []);
  useImperativeHandle(panelRef, () => ({ appendText, loadWorkflow }), []);
  const stale = (shown: Preview) => shown.api !== api || shown.revision !== revision;

  async function showPreview() {
    setError(""); setSaved(undefined); setPreview(undefined);
    let plan: SavePlan;
    try { plan = savePlan(form, directory); } catch (failure) { setError(errorText(failure)); return; }
    if (!api) { setError("먼저 실행 환경을 연결하세요."); return; }
    const at = { api, revision }, editing = generation.current;
    setBusy(true);
    try {
      // v2's write API is in its spec; until that is read it is unknown, and unknown is not offered.
      const capabilities = apiVersion === "v2" ? (api.detectPanelCapabilities ? await api.detectPanelCapabilities() : api.capabilities) : {};
      const mode = apiVersion === "v2" && capabilities.fsWrite === true && api.writeProjectFile && api.projectFileExists ? "write" : "copy";
      const conflict = await conflictOf(api, plan, mode === "write");
      if (!current(at) || editing !== generation.current) return;
      if (conflict) { setError(conflict); return; }
      setPreview({ plan, mode, api, revision });
    } catch (failure) { if (current(at) && editing === generation.current) setError(errorText(failure)); }
    finally { if (current(at)) setBusy(false); }
  }

  async function write(shown: Preview) {
    if (stale(shown)) { setPreview(undefined); setError("연결이 바뀌어 미리 보기를 지웠습니다. 다시 미리 보세요."); return; }
    setBusy(true); setError("");
    try {
      // fs/write replaces a file without asking: check again right before writing.
      const editing = generation.current;
      const conflict = await conflictOf(shown.api, shown.plan, true);
      if (!current(shown) || editing !== generation.current) return;
      if (conflict) { setPreview(undefined); setError(conflict); return; }
      const written = await shown.api.writeProjectFile!(shown.plan.relative, shown.plan.content);
      if (!current(shown)) return;
      setPreview(undefined);
      setSaved({ name: shown.plan.name, kind: shown.plan.kind, path: written.path ?? shown.plan.absolute ?? shown.plan.relative });
    } catch (failure) { if (current(shown)) setError(errorText(failure)); }
    finally { if (current(shown)) setBusy(false); }
  }

  const plan = preview?.plan, check = form.check ?? "manual";
  return <details ref={section} className="workspace-section save-section" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>커맨드·스킬로 저장</summary>
    <p className="muted save-hint">자주 쓰는 지시를 이 프로젝트의 커맨드나 스킬 파일로 만듭니다. 저장하기 전에 경로와 내용을 보여 줍니다.</p>
    <div className="save-kind" role="radiogroup" aria-label="저장할 종류">
      {(["command", "skill"] as const).map(kind => <label key={kind}><input type="radio" name="save-kind" value={kind} checked={form.kind === kind} onChange={() => edit({ kind })} />{kind === "command" ? "커맨드" : "스킬"}</label>)}
    </div>
    <label className="save-field">이름<input aria-label="이름" placeholder="예: weekly-report" value={form.name} onChange={event => edit({ name: event.target.value })} /></label>
    <label className="save-field">설명{form.kind === "skill" ? " (필수)" : " (선택)"}<input aria-label="설명" value={form.description} onChange={event => edit({ description: event.target.value })} /></label>
    <label className="save-field">내용<textarea aria-label="내용" rows={5} value={form.content} onChange={event => edit({ content: event.target.value })} /></label>
    <fieldset className="save-check">
      <legend>완료 확인 (선택)</legend>
      <label className="save-field">예상 결과<input aria-label="예상 결과" maxLength={2000} placeholder="예: 결과 목록에 주문이 표시됨" value={form.expected ?? ""} onChange={event=>edit({expected:event.target.value})} /></label>
      <label className="save-field">검증 조건<select aria-label="검증 조건" value={check} onChange={event=>edit({check:event.target.value as Check,field:"",comparison:""})}>
        {Object.entries(CHECKS).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      {needsField(check) && <label className="save-field">대상 필드 이름<input aria-label="대상 필드 이름" maxLength={200} value={form.field ?? ""} onChange={event=>edit({field:event.target.value})} /></label>}
      {needsComparison(check) && <label className="save-field">확인할 값<input aria-label="확인할 값" maxLength={2000} placeholder={check.startsWith("element") ? "화면에 보이는 정확한 이름" : CHECKS[check]} value={form.comparison ?? ""} onChange={event=>edit({comparison:event.target.value})} /></label>}
      <p className="muted">입력한 조건은 에이전트가 다음 실행에서 확인하도록 파일에 저장됩니다. 비밀번호나 개인 정보는 넣지 마세요.</p>
    </fieldset>
    <div className="save-actions">
      <button type="button" disabled={!lastUserText || busy} onClick={() => edit({ content: lastUserText })}>최근 내 메시지 가져오기</button>
      {onRefineWithAi && (
        <button
          type="button"
          className="quiet"
          disabled={!form.content.trim() || busy}
          onClick={() => onRefineWithAi(buildAiRefinePrompt({ name: form.name || "workflow", description: form.description, content: form.content, expected: form.expected, stepCount: 0 }))}
        >
          AI로 다듬기
        </button>
      )}
      <button type="button" disabled={busy} onClick={() => void showPreview()}>미리 보기</button>
    </div>
    {error && <p className="save-error" role="alert">{error}</p>}
    {preview && plan && <div className="save-preview" role="region" aria-label="저장 미리 보기">
      <p>저장할 파일: <code>{plan.relative}</code></p>
      <p>{plan.absolute ? <>전체 경로: <code>{plan.absolute}</code></> : "서버의 기본 작업 위치 기준 경로입니다."}</p>
      <pre>{plan.content}</pre>
      {preview.mode === "write"
        ? <div className="save-actions"><button type="button" disabled={busy} onClick={() => setPreview(undefined)}>취소</button><button type="button" className="primary" disabled={busy} onClick={() => void write(preview)}>이 내용으로 저장</button></div>
        : <><p className="save-note">{apiVersion === "native" ? NATIVE_NOTE : apiVersion === "v1" ? V1_NOTE : V2_NOTE}</p><div className="save-actions"><CopyButton text={plan.absolute ?? plan.relative} label="경로 복사" /><CopyButton text={plan.content} label="내용 복사" /></div></>}
    </div>}
    {saved && <p className="save-status" role="status">{saved.listed === false
      ? <>저장했지만 아직 목록에 없습니다: <code>{saved.path}</code> 잠시 뒤 커맨드·스킬 목록을 다시 확인하세요.</>
      : <>저장했습니다: <code>{saved.path}</code>. {saved.listed ? "목록에 나타났습니다." : "목록에 나타나기를 기다리는 중…"}</>}</p>}
  </details>;
}
