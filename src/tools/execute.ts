import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { connections, MAX_OUTPUT_BYTES } from "../connections.js";

function shellQuote(s: string): string {
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

export function registerExecuteTool(server: McpServer) {
  server.registerTool(
    "ssh_execute",
    {
      title: "SSH Execute",
      description:
        "Execute a command on a connected remote server via SSH. Returns stdout, stderr, and exit code. The connection must have been established first with ssh_connect. Output is capped at 1MB per stream to prevent memory issues.",
      inputSchema: {
        connectionId: z
          .string()
          .describe(
            "The connection ID returned by ssh_connect (defaults to the host value used during connect)"
          ),
        command: z.string().describe("Shell command to execute on the remote server"),
        cwd: z
          .string()
          .optional()
          .describe(
            "Working directory — the command will be wrapped as: cd <cwd> && <command>"
          ),
        timeout: z
          .number()
          .optional()
          .describe(
            "Command timeout in milliseconds (default 30000). The command will be killed if it exceeds this."
          ),
        errOnNonZero: z
          .boolean()
          .optional()
          .describe(
            "If true, non-zero exit codes are marked as MCP errors. Default false — only connection/execution failures are errors. Useful because many commands (grep, diff) return non-zero for normal results."
          ),
      },
    },
    async ({ connectionId, command, cwd, timeout, errOnNonZero }) => {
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
      const actualCommand = cwd ? `cd ${shellQuote(cwd)} && ${command}` : command;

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
          stored.client.exec(actualCommand, (err, stream) => {
            if (err) {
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
            let stdoutTruncated = false;
            let stderrTruncated = false;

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
              if (stdoutTruncated) parts.push(`\n[stdout truncated at ${MAX_OUTPUT_BYTES} bytes]`);
              if (stderr) parts.push(`STDERR:\n${stderr}`);
              if (stderrTruncated) parts.push(`[stderr truncated at ${MAX_OUTPUT_BYTES} bytes]`);
              if (parts.length === 0) parts.push("(no output)");
              parts.push(`\nExit code: ${exitCode}${signal ? ` (signal: ${signal})` : ""}`);

              finish({
                content: [{ type: "text", text: parts.join("\n") }],
                isError: errOnNonZero === true && exitCode !== 0,
              });
            });

            stream.on("data", (data: Buffer) => {
              if (stdoutTruncated) return;
              stdout += data.toString();
              if (stdout.length > MAX_OUTPUT_BYTES) {
                stdout = stdout.slice(0, MAX_OUTPUT_BYTES);
                stdoutTruncated = true;
              }
            });

            stream.stderr.on("data", (data: Buffer) => {
              if (stderrTruncated) return;
              stderr += data.toString();
              if (stderr.length > MAX_OUTPUT_BYTES) {
                stderr = stderr.slice(0, MAX_OUTPUT_BYTES);
                stderrTruncated = true;
              }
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
}
