import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentClient, ProjectInfo } from "../agents/types";
import "./panel-tools.css";

/** One spelling per folder: forward slashes, no trailing slash, a Windows drive's path in lower case. */
const folderKey = (path: string) => {
  const slashes = path.trim().replaceAll("\\", "/").replace(/\/+$/, "") || "/";
  return /^[a-z]:(\/|$)/i.test(slashes) ? slashes.toLowerCase() : slashes;
};
export const sameFolder = (a: string, b: string) => folderKey(a) === folderKey(b);
const inside = (folder: string, root: string) => { const parent = folderKey(root); return folderKey(folder).startsWith(parent.endsWith("/") ? parent : `${parent}/`); };
export const folderName = (path: string) => folderKey(path).split("/").filter(Boolean).at(-1) ?? path;
const updatedText = (at: number) => new Date(at).toLocaleDateString("ko-KR", { year: "numeric", month: "numeric", day: "numeric" });

type Props = {
  api: AgentClient | undefined;
  /** Connection revision: a new connection reads the list again when it is open. */
  revision: number;
  currentDirectory: string;
  /** True while the panel connects; switching waits. */
  busy: boolean;
  /** Reconnects the panel in that folder (sessions are then listed and made there). */
  onSwitch: (directory: string) => void;
};

/** The projects the OpenCode server knows (v1 `GET /project`, v2 `GET /api/project`), with a switch to each folder. */
export function ProjectList({ api, revision, currentDirectory, busy, onSwitch }: Props) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [loaded, setLoaded] = useState(false), [loading, setLoading] = useState(false), [error, setError] = useState("");
  const live = useRef(revision);
  live.current = revision;
  const load = useCallback(async () => {
    if (!api?.listProjects) return;
    const at = revision;
    setLoading(true); setError("");
    try {
      const list = await api.listProjects();
      if (live.current === at) { setProjects(list); setLoaded(true); }
    } catch (failure) { if (live.current === at) setError(`프로젝트 목록을 읽지 못했습니다. ${failure instanceof Error ? failure.message : String(failure)}`); }
    finally { if (live.current === at) setLoading(false); }
  }, [api, revision]);
  useEffect(() => { setProjects([]); setLoaded(false); setError(""); }, [revision]);
  useEffect(() => { if (open) void load(); }, [open, load]);

  return <details className="project-section" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>프로젝트 전환</summary>
    <p className="muted project-hint">OpenCode 서버가 아는 프로젝트입니다. 전환하면 그 폴더에서 세션을 보고 새로 만듭니다.</p>
    <div className="project-list-head"><button type="button" className="quiet" disabled={loading || !api?.listProjects} onClick={() => void load()}>새로 고침</button></div>
    {error && <p role="alert" className="error">{error}</p>}
    {!api?.listProjects && <p className="muted project-hint">OpenCode에 연결되면 프로젝트 목록을 불러옵니다.</p>}
    {api?.listProjects && loading && !loaded && <p className="muted project-hint">불러오는 중…</p>}
    {loaded && !projects.length && !error && <p className="muted project-hint">서버가 알려 준 프로젝트가 없습니다. 작업 디렉터리를 직접 입력해 적용하세요.</p>}
    {projects.length > 0 && <ul className="project-list" aria-label="프로젝트 목록">
      {projects.map(project => {
        const name = project.name || folderName(project.directory), current = sameFolder(project.directory, currentDirectory), within = !current && inside(currentDirectory, project.directory);
        return <li key={`${project.id}:${project.directory}`} className={`project-row${current || within ? " current" : ""}`}>
          <div className="project-row-head">
            <strong className="project-name" title={name}>{name}</strong>
            {project.vcs && <span className="project-vcs">{project.vcs}</span>}
          </div>
          <code className="project-path" title={project.directory}>{project.directory}</code>
          {typeof project.updated === "number" && <p className="project-meta">최근 사용 {updatedText(project.updated)}</p>}
          {current && <p className="project-meta project-current">현재 폴더</p>}
          {within && <p className="project-meta project-current">현재 폴더가 이 프로젝트 안에 있습니다.</p>}
          {!current && <div className="project-actions"><button type="button" aria-label={`${name} 프로젝트로 전환`} disabled={busy} onClick={() => onSwitch(project.directory)}>{within ? "프로젝트 루트로 전환" : "전환"}</button></div>}
        </li>;
      })}
    </ul>}
  </details>;
}
