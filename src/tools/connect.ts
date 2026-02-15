import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { Client } from "ssh2";
import { connections, StoredConnection } from "../connections.js";
import { buildConnectConfig } from "../config.js";

export function registerConnectTool(server: McpServer) {
  server.registerTool(
    "ssh_connect",
    {
      title: "SSH Connect",
      description:
        "Establish an SSH connection to a remote server. Reads ~/.ssh/config on every call for host aliases, identity files, ports, and usernames. Supports password, private key, and SSH agent authentication. Host keys are accepted on first use (TOFU) — no strict checking.",
      inputSchema: {
        host: z
          .string()
          .describe(
            "Hostname, IP address, or SSH config alias to connect to"
          ),
        username: z
          .string()
          .optional()
          .describe("SSH username (overrides SSH config)"),
        port: z
          .number()
          .optional()
          .describe("SSH port (overrides SSH config, default 22)"),
        password: z.string().optional().describe("Password for authentication"),
        privateKeyPath: z
          .string()
          .optional()
          .describe("Path to private key file (e.g. ~/.ssh/id_ed25519)"),
        passphrase: z
          .string()
          .optional()
          .describe("Passphrase for the private key"),
        useAgent: z
          .boolean()
          .optional()
          .describe(
            "Use SSH agent for authentication (default: true if no password/key provided and SSH_AUTH_SOCK is set)"
          ),
        connectTimeout: z
          .number()
          .optional()
          .describe(
            "Connection timeout in milliseconds covering both TCP connect and SSH handshake (default 20000)"
          ),
        connectionId: z
          .string()
          .optional()
          .describe(
            "Custom identifier for this connection (default: host value). Use to manage multiple connections."
          ),
      },
    },
    async (params) => {
      const connId = params.connectionId || params.host;

      // Close existing connection with same ID
      const existing = connections.get(connId);
      if (existing) {
        try {
          existing.client.end();
        } catch {
          // ignore
        }
        connections.delete(connId);
      }

      const connectConfig = buildConnectConfig(params);
      const outerTimeout = (params.connectTimeout ?? 20000) + 5000;

      return new Promise((resolve) => {
        let settled = false;

        const finish = (result: {
          content: Array<{ type: "text"; text: string }>;
          isError?: boolean;
        }) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(result);
        };

        // Outer timeout covers TCP connect + SSH handshake + any hangs
        const timer = setTimeout(() => {
          try {
            client.destroy();
          } catch {
            // ignore
          }
          connections.delete(connId);
          finish({
            content: [
              {
                type: "text",
                text: `Connection to ${connectConfig.host}:${connectConfig.port} timed out after ${outerTimeout}ms. The host may be unreachable or firewalled.`,
              },
            ],
            isError: true,
          });
        }, outerTimeout);

        const client = new Client();

        const stored: StoredConnection = {
          client,
          connectConfig,
          ready: false,
          host: params.host,
        };

        client.on("ready", () => {
          stored.ready = true;
          connections.set(connId, stored);
          finish({
            content: [
              {
                type: "text",
                text: `Connected to ${connectConfig.host}:${connectConfig.port} as ${connectConfig.username}. Connection ID: "${connId}"`,
              },
            ],
          });
        });

        client.on("error", (err: Error) => {
          stored.ready = false;
          connections.delete(connId);
          finish({
            content: [
              {
                type: "text",
                text: `SSH connection failed: ${err.message}`,
              },
            ],
            isError: true,
          });
        });

        client.on("close", () => {
          stored.ready = false;
        });

        client.on("end", () => {
          stored.ready = false;
        });

        client.connect(connectConfig);
      });
    }
  );
}
