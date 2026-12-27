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

  return (
    <section aria-label="타 MCP 클라이언트 연결 스니펫">
      <h2>다른 MCP 클라이언트에서 연결 (Claude · Codex · Gemini · Cursor · Windsurf)</h2>
      <p>
        OpenCode·Pi·OMP 외에도 로컬 MCP를 지원하는 에이전트에서 동일한 Windows Bridge(<code>browser-bridge.exe mcp</code>)를 바로 연결할 수 있습니다.
        Chrome과 Microsoft Edge(<code>edge://extensions</code>) 모두 지원합니다.
      </p>
      <div className="row" role="tablist" aria-label="MCP 클라이언트 선택">
        {snippets.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={item.id === active.id}
            className={item.id === active.id ? "primary" : "quiet"}
            onClick={() => setSelected(item.id)}
          >
            {item.name}
          </button>
        ))}
      </div>
      <div className="mcp-snippet-box" style={{ marginTop: "8px" }}>
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <small className="muted">설정 위치: <code>{active.fileHint}</code></small>
          <CopyButton text={active.snippet} label="스니펫 복사" />
        </div>
        <pre style={{ marginTop: "6px", overflowX: "auto" }}><code>{active.snippet}</code></pre>
      </div>
    </section>
  );
}
