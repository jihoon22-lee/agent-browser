import type { VcsInfo } from "../agents/types";
import "./panel-tools.css";

/** The folder's checked-out branch beside the connection line, with v2's changed-file count. */
export function VcsBadge({ vcs }: { vcs: VcsInfo | null }) {
  if (!vcs?.branch) return null;
  const changes = vcs.status?.length ?? 0;
  const title = `Git 브랜치: ${vcs.branch}${vcs.defaultBranch && vcs.defaultBranch !== vcs.branch ? ` (기본 브랜치: ${vcs.defaultBranch})` : ""}${changes ? ` · 변경 ${changes}개` : ""}`;
  return <span className="vcs-pill" title={title}>{vcs.branch}{changes > 0 ? ` · ${changes}` : ""}</span>;
}
