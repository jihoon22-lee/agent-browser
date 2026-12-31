import { useState } from "react";
import { CopyButton } from "../sidepanel/CopyButton";

export type McpClientSnippet = {
  id: string;
  name: string;
  fileHint: string;
  format: "cli" | "json" | "toml";
  snippet: string;
};

export const DEFAULT_WINDOWS_BRIDGE_EXE = "C:\\Users\\<USER>\\AppData\\Local\\AgentBrowser\\browser-bridge.exe";

export function buildMcpSnippets(rawExePath?: string): McpClientSnippet[] {
  const exe = (rawExePath || "").trim() || DEFAULT_WINDOWS_BRIDGE_EXE;
  const jsonPath = JSON.stringify(exe);
  const tomlPath = exe.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"");

  return [
    {
      id: "claude-code",
      name: "Claude Code",
      fileHint: "터미널에서 1회 실행",
      format: "cli",
      snippet: `claude mcp add agent-browser -- "${exe}" mcp`,
    },
    {
      id: "claude-desktop",
      name: "Claude Desktop",
      fileHint: "%APPDATA%\\Claude\\claude_desktop_config.json",
      format: "json",
      snippet: `{\n  "mcpServers": {\n    "agent-browser": {\n      "command": ${jsonPath},\n      "args": ["mcp"]\n    }\n  }\n}`,
    },
    {
      id: "codex-cli",
      name: "Codex CLI",
      fileHint: "~/.codex/config.toml",
      format: "toml",
      snippet: `[mcp_servers.agent-browser]\ncommand = "${tomlPath}"\nargs = ["mcp"]`,
    },
    {
      id: "gemini-cli",
      name: "Gemini CLI",
      fileHint: "~/.gemini/settings.json",
      format: "json",
      snippet: `{\n  "mcpServers": {\n    "agent-browser": {\n      "command": ${jsonPath},\n      "args": ["mcp"]\n    }\n  }\n}`,
    },
    {
      id: "cursor",
      name: "Cursor",
      fileHint: ".cursor/mcp.json",
      format: "json",
      snippet: `{\n  "mcpServers": {\n    "agent-browser": {\n      "command": ${jsonPath},\n      "args": ["mcp"]\n    }\n  }\n}`,
    },
    {
      id: "windsurf",
      name: "Windsurf",
      fileHint: "~/.codeium/windsurf/mcp_config.json",
      format: "json",
      snippet: `{\n  "mcpServers": {\n    "agent-browser": {\n      "command": ${jsonPath},\n      "args": ["mcp"]\n    }\n  }\n}`,
    },
  ];
}

export function McpSnippets({ bridgeExecutable }: { bridgeExecutable?: string }) {
  const snippets = buildMcpSnippets(bridgeExecutable);
  const [selected, setSelected] = useState(snippets[0]!.id);
  const active = snippets.find(s => s.id === selected) ?? snippets[0]!;

  return <>
    <div className="clients" role="tablist" aria-label="연결할 도구">
      {snippets.map(item => <button key={item.id} type="button" role="tab" aria-selected={item === active} onClick={() => setSelected(item.id)}>{item.name}</button>)}
    </div>
    <div className="row">
      <p>{active.format === "cli" ? active.fileHint + "하세요." : <>이 내용을 <code>{active.fileHint}</code>에 넣으세요.</>}</p>
      <CopyButton text={active.snippet} label="복사" />
    </div>
    <pre><code>{active.snippet}</code></pre>
    <p>Chrome과 Microsoft Edge 모두 됩니다. 도구가 버튼을 누르기 전에 물어볼 일이 있으면 이 브라우저의 사이드 패널이나 작은 창에서 묻습니다.</p>
  </>;
}
