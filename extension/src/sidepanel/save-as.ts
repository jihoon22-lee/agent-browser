import type { AgentClient, Data, UiMessage } from "../agents/types";

/** Saving a prompt as a project command or skill file: what the file is, where it goes, and what is refused. */
export type SaveKind = "command" | "skill";
export type SaveForm = { kind: SaveKind; name: string; description: string; content: string };
export type SavePlan = {
  kind: SaveKind;
  name: string;
  /** Relative to the panel's folder, as the server takes it. */
  relative: string;
  /** The panel's folder joined with `relative`; unknown when the profile names no folder. */
  absolute: string | undefined;
  /** The same file under the other folder name the server also reads (`commands/`, `skills/`). */
  siblings: string[];
  content: string;
};

/** Lowercase letters, digits and single hyphens, as skill names are; command names follow the same rule here. */
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// Line breaks of any kind (U+0085, U+2028, U+2029 included) and control characters.
const controlChar = (value: string) => [...value].some(char => { const code = char.codePointAt(0)!; return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029; });
const MAX_CONTENT_BYTES = 64 * 1024;

export function projectPath(directory: string | undefined, relative: string): string | undefined {
  if (!directory) return undefined;
  const windows = /^[A-Za-z]:[\\/]/.test(directory) || directory.includes("\\");
  const base = directory.replace(/[\\/]+$/, "");
  return windows ? `${base}\\${relative.replaceAll("/", "\\")}` : `${base}/${relative}`;
}

export function savePlan(form: SaveForm, directory: string | undefined): SavePlan {
  const name = form.name.trim(), description = form.description.trim();
  if (!name) throw new Error("이름을 입력하세요.");
  if (name.length > 64 || !NAME.test(name)) throw new Error("이름은 영문 소문자·숫자와 하이픈(-)만 써서 64자 이하로 입력하세요. 예: weekly-report");
  // The composer runs /compact itself before it looks at the server's commands.
  if (name === "compact") throw new Error("compact는 패널이 대화 압축에 쓰는 이름입니다. 다른 이름을 고르세요.");
  // On a Windows server these open a device, not a file (as a file name and as a skill's folder alike).
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)) throw new Error(`${name}은(는) Windows에서 장치 이름이라 파일 이름으로 쓸 수 없습니다. 다른 이름을 고르세요.`);
  if (controlChar(description)) throw new Error("설명은 줄바꿈이나 제어 문자 없이 한 줄로 입력하세요.");
  if (description.length > 1024) throw new Error("설명은 1024자 이하로 입력하세요.");
  if (form.kind === "skill" && !description) throw new Error("스킬은 설명이 필요합니다. 언제 쓰는 스킬인지 한 줄로 적으세요.");
  if (!form.content.trim()) throw new Error("저장할 내용을 입력하세요.");
  const body = form.content.endsWith("\n") ? form.content : `${form.content}\n`;
  if (new TextEncoder().encode(body).length > MAX_CONTENT_BYTES) throw new Error("내용은 64KB 이하로 입력하세요.");
  // Always a frontmatter block, so a body that starts with --- stays the body. JSON strings are YAML double-quoted scalars.
  const front = form.kind === "skill" ? [`name: ${JSON.stringify(name)}`, `description: ${JSON.stringify(description)}`] : [`description: ${JSON.stringify(description)}`];
  const relative = form.kind === "skill" ? `.opencode/skill/${name}/SKILL.md` : `.opencode/command/${name}.md`;
  return {
    kind: form.kind, name, relative, absolute: projectPath(directory, relative),
    siblings: [form.kind === "skill" ? `.opencode/skills/${name}/SKILL.md` : `.opencode/commands/${name}.md`],
    content: `---\n${front.join("\n")}\n---\n${body}`,
  };
}

/** Why the plan must not be written, or undefined. The lists are read fresh: a location the server just booted lists only
 * its built-ins at first. With file access, the file and its sibling are checked too, as fs/write would overwrite them. */
export async function conflictOf(api: AgentClient, plan: SavePlan, files: boolean): Promise<string | undefined> {
  const [commands, skills] = await Promise.all([api.getCommands(), api.getSkills()]);
  if ([...commands, ...skills].some((item: Data) => item.name === plan.name)) return `같은 이름의 커맨드나 스킬이 이미 있습니다: ${plan.name}`;
  if (!files || !api.projectFileExists) return undefined;
  for (const path of [plan.relative, ...plan.siblings]) if (await api.projectFileExists(path)) return `이미 있는 파일입니다: ${path}`;
  return undefined;
}

/** The text the person typed in their latest message (attachments and synthetic parts left out). */
export function latestUserText(messages: UiMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.info?.role !== "user") continue;
    return message.parts.filter(part => part.type === "text" && !part.synthetic && typeof part.text === "string").map(part => part.text as string).join("\n");
  }
  return "";
}
