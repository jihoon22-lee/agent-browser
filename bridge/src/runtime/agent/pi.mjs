// Loaded only for this Pi worker. Use the bundled MCP extension, without
// writing mcp.json or adding packages to the user's Pi installation.
const server = JSON.parse(process.env.AGENT_BROWSER_MCP);
delete process.env.AGENT_BROWSER_MCP;
export default function register(pi) {
  pi.registerMcpServer("agentbrowser", { ...server, exposure: "direct" });
}
