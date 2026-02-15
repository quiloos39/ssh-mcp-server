import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { connections } from "../connections.js";

export function registerListTool(server: McpServer) {
  server.registerTool(
    "ssh_list_connections",
    {
      title: "SSH List Connections",
      description:
        "List all SSH connections and their status (connected or dead).",
      inputSchema: {},
    },
    async () => {
      if (connections.size === 0) {
        return {
          content: [
            { type: "text", text: "No active connections." },
          ],
        };
      }

      const lines: string[] = [];
      for (const [id, stored] of connections) {
        const status = stored.ready ? "connected" : "dead";
        lines.push(
          `- ${id}: ${stored.connectConfig.host}:${stored.connectConfig.port} as ${stored.connectConfig.username} [${status}]`
        );
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
      };
    }
  );
}
