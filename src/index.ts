#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Client, ConnectConfig } from "ssh2";
import { parse as parseSSHConfig } from "ssh-config";
import { readFileSync, existsSync } from "fs";
import { homedir } from "os";
import { resolve as pathResolve } from "path";

// --- Connection Store ---

interface StoredConnection {
  client: Client;
  connectConfig: ConnectConfig;
  ready: boolean;
  host: string;
}

const connections = new Map<string, StoredConnection>();

// --- SSH Config ---

function loadSSHConfig(): ReturnType<typeof parseSSHConfig> | null {
  const configPath = pathResolve(homedir(), ".ssh", "config");
  if (!existsSync(configPath)) return null;
  try {
    return parseSSHConfig(readFileSync(configPath, "utf-8"));
  } catch {
    return null;
  }
}

const sshConfig = loadSSHConfig();

function expandTilde(p: string): string {
  if (p.startsWith("~")) return pathResolve(homedir(), p.slice(2));
  return p;
}

function resolveHostConfig(host: string): Record<string, any> {
  if (!sshConfig) return {};
  try {
    return sshConfig.compute(host);
  } catch {
    return {};
  }
}

// --- Build ConnectConfig ---

function buildConnectConfig(params: {
  host: string;
  username?: string;
  port?: number;
  password?: string;
  privateKeyPath?: string;
  passphrase?: string;
  useAgent?: boolean;
}): ConnectConfig {
  const hostConfig = resolveHostConfig(params.host);

  const config: ConnectConfig = {
    host: hostConfig.HostName || params.host,
    port: params.port ?? (hostConfig.Port ? parseInt(hostConfig.Port, 10) : 22),
    username:
      params.username || hostConfig.User || process.env.USER || "root",
    keepaliveInterval: 10000,
    keepaliveCountMax: 3,
    readyTimeout: 20000,
  };

  // Auth: explicit password
  if (params.password) {
    config.password = params.password;
    return config;
  }

  // Auth: explicit private key path
  if (params.privateKeyPath) {
    const keyPath = expandTilde(params.privateKeyPath);
    config.privateKey = readFileSync(keyPath);
    if (params.passphrase) config.passphrase = params.passphrase;
    return config;
  }

  // Auth: private key from SSH config IdentityFile
  if (hostConfig.IdentityFile && hostConfig.IdentityFile.length > 0) {
    for (const raw of hostConfig.IdentityFile) {
      const keyPath = expandTilde(raw);
      if (existsSync(keyPath)) {
        try {
          config.privateKey = readFileSync(keyPath);
          if (params.passphrase) config.passphrase = params.passphrase;
          return config;
        } catch {
          // try next key
        }
      }
    }
  }

  // Auth: SSH agent (default fallback)
  if (params.useAgent !== false && process.env.SSH_AUTH_SOCK) {
    config.agent = process.env.SSH_AUTH_SOCK;
    return config;
  }

  return config;
}

// --- MCP Server ---

const server = new McpServer({
  name: "ssh-mcp-server",
  version: "1.0.0",
});

// Tool: ssh_connect
server.registerTool(
  "ssh_connect",
  {
    title: "SSH Connect",
    description:
      "Establish an SSH connection to a remote server. Reads ~/.ssh/config for host aliases, identity files, ports, and usernames. Supports password, private key, and SSH agent authentication.",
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

    return new Promise((resolve) => {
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
        resolve({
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
        resolve({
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

// Tool: ssh_execute
server.registerTool(
  "ssh_execute",
  {
    title: "SSH Execute",
    description:
      "Execute a command on a connected remote server via SSH. Returns stdout, stderr, and exit code. The connection must have been established first with ssh_connect.",
    inputSchema: {
      connectionId: z
        .string()
        .describe(
          "The connection ID returned by ssh_connect (defaults to the host value used during connect)"
        ),
      command: z.string().describe("Shell command to execute on the remote server"),
      timeout: z
        .number()
        .optional()
        .describe(
          "Command timeout in milliseconds (default 30000). The command will be killed if it exceeds this."
        ),
    },
  },
  async ({ connectionId, command, timeout }) => {
    const stored = connections.get(connectionId);

    if (!stored) {
      return {
        content: [
          {
            type: "text",
            text: `No connection found with ID "${connectionId}". Available connections: ${
              connections.size > 0
                ? [...connections.keys()].join(", ")
                : "(none)"
            }. Use ssh_connect first.`,
          },
        ],
        isError: true,
      };
    }

    if (!stored.ready) {
      // Connection died (broken pipe). Clean up and tell Claude to reconnect.
      connections.delete(connectionId);
      try {
        stored.client.end();
      } catch {
        // ignore
      }
      return {
        content: [
          {
            type: "text",
            text: `Connection "${connectionId}" is no longer active (broken pipe or disconnected). Please use ssh_connect to reconnect to "${stored.host}".`,
          },
        ],
        isError: true,
      };
    }

    const commandTimeout = timeout ?? 30000;

    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (result: {
        content: Array<{ type: "text"; text: string }>;
        isError?: boolean;
      }) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };

      try {
        stored.client.exec(command, (err, stream) => {
          if (err) {
            // exec itself failed — likely broken pipe
            stored.ready = false;
            finish({
              content: [
                {
                  type: "text",
                  text: `Failed to execute command: ${err.message}. The connection may be broken — use ssh_connect to reconnect.`,
                },
              ],
              isError: true,
            });
            return;
          }

          let stdout = "";
          let stderr = "";

          timer = setTimeout(() => {
            try {
              stream.destroy();
            } catch {
              // ignore
            }
            finish({
              content: [
                {
                  type: "text",
                  text: `Command timed out after ${commandTimeout}ms.\n\nPartial stdout:\n${stdout}\n\nPartial stderr:\n${stderr}`,
                },
              ],
              isError: true,
            });
          }, commandTimeout);

          stream.on("close", (code: number | null, signal: string | null) => {
            const exitCode = code ?? -1;
            const parts: string[] = [];
            if (stdout) parts.push(stdout);
            if (stderr) parts.push(`STDERR:\n${stderr}`);
            if (parts.length === 0) parts.push("(no output)");
            parts.push(`\nExit code: ${exitCode}${signal ? ` (signal: ${signal})` : ""}`);

            finish({
              content: [{ type: "text", text: parts.join("\n") }],
              isError: exitCode !== 0,
            });
          });

          stream.on("data", (data: Buffer) => {
            stdout += data.toString();
          });

          stream.stderr.on("data", (data: Buffer) => {
            stderr += data.toString();
          });
        });
      } catch (err: any) {
        stored.ready = false;
        finish({
          content: [
            {
              type: "text",
              text: `SSH execution error: ${err.message}. The connection may be broken — use ssh_connect to reconnect.`,
            },
          ],
          isError: true,
        });
      }
    });
  }
);

// --- Start Server ---

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("SSH MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
