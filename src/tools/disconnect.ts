import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { connections } from "../connections.js";

export function registerDisconnectTool(server: McpServer) {
  server.registerTool(
    "ssh_disconnect",
    {
      title: "SSH Disconnect",
      description:
        "Close an active SSH connection and free its resources.",
      inputSchema: {
        connectionId: z
          .string()
          .describe("The connection ID to disconnect"),
      },
    },
    async ({ connectionId }) => {
      const stored = connections.get(connectionId);

      if (!stored) {
        return {
          content: [
            {
              type: "text",
              text: `No connection found with ID "${connectionId}".`,
            },
          ],
          isError: true,
        };
      }

      try {
        stored.client.end();
      } catch {
        // ignore
      }
      connections.delete(connectionId);

      return {
        content: [
          {
            type: "text",
            text: `Disconnected "${connectionId}".`,
          },
        ],
      };
    }
  );
}
