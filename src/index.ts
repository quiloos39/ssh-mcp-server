#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { cleanupAllConnections } from "./connections.js";
import { registerConnectTool } from "./tools/connect.js";
import { registerExecuteTool } from "./tools/execute.js";
import { registerDisconnectTool } from "./tools/disconnect.js";
import { registerListTool } from "./tools/list.js";

// --- Graceful Shutdown ---

process.on("SIGTERM", () => {
  cleanupAllConnections();
  process.exit(0);
});

process.on("SIGINT", () => {
  cleanupAllConnections();
  process.exit(0);
});

// --- MCP Server ---

const server = new McpServer({
  name: "ssh-mcp-server",
  version: "1.0.0",
});

registerConnectTool(server);
registerExecuteTool(server);
registerDisconnectTool(server);
registerListTool(server);

// --- Start ---

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("SSH MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
