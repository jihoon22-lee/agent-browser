import type { ProjectInfo } from "./types";

/**
 * Projects as both versions list them (measured): v1 `GET /project` items are `{id, worktree, vcs, time, sandboxes}`,
 * v2 `GET /api/project` items `{id, canonical, vcs, time, sandboxes}`. A folder outside git belongs to v1's
 * `{id:"global", worktree:"/"}`, which is no folder to switch to, so it is left out.
 */
export function normalizeProjects(raw: unknown, folderKey: "worktree" | "canonical"): ProjectInfo[] {
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { data?: unknown } | null)?.data) ? (raw as { data: unknown[] }).data : [];
  const projects: ProjectInfo[] = [];
  for (const item of list) {
    const value = item as Record<string, unknown> | null;
    const id = value?.id, directory = value?.[folderKey];
    if (typeof id !== "string" || !id || typeof directory !== "string" || !directory.trim() || /^[\\/]+$/.test(directory.trim())) continue;
    const updated = (value?.time as { updated?: unknown } | undefined)?.updated;
    projects.push({
      id,
      directory,
      ...(typeof value?.name === "string" && value.name.trim() ? { name: value.name.trim() } : {}),
      ...(typeof value?.vcs === "string" && value.vcs ? { vcs: value.vcs } : {}),
      ...(typeof updated === "number" && Number.isFinite(updated) ? { updated } : {}),
    });
  }
  return projects;
}
