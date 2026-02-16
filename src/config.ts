import { ConnectConfig } from "ssh2";
import { parse as parseSSHConfig } from "ssh-config";
import { readFileSync, existsSync } from "fs";
import { homedir } from "os";
import { resolve as pathResolve } from "path";

function loadSSHConfig(): ReturnType<typeof parseSSHConfig> | null {
  const configPath = pathResolve(homedir(), ".ssh", "config");
  if (!existsSync(configPath)) return null;
  try {
    return parseSSHConfig(readFileSync(configPath, "utf-8"));
  } catch {
    return null;
  }
}

export function expandTilde(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return pathResolve(homedir(), p.slice(2));
  return p;
}

function resolveHostConfig(host: string): Record<string, any> {
  // Reload every time so edits to ~/.ssh/config are picked up
  const sshConfig = loadSSHConfig();
  if (!sshConfig) return {};
  try {
    return sshConfig.compute(host);
  } catch {
    return {};
  }
}

export function buildConnectConfig(params: {
  host: string;
  username?: string;
  port?: number;
  password?: string;
  privateKeyPath?: string;
  passphrase?: string;
  useAgent?: boolean;
  connectTimeout?: number;
}): ConnectConfig {
  const hostConfig = resolveHostConfig(params.host);

  const config: ConnectConfig = {
    host: hostConfig.HostName || params.host,
    port: params.port ?? (hostConfig.Port ? parseInt(hostConfig.Port, 10) : 22),
    username:
      params.username || hostConfig.User || process.env.USER || "root",
    keepaliveInterval: 10000,
    keepaliveCountMax: 3,
    readyTimeout: params.connectTimeout ?? 20000,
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
  // SSH configs often have multiple IdentityFile entries (host-specific + Host *).
  // Like OpenSSH, try each key in order until one is accepted by the server.
  if (hostConfig.IdentityFile && hostConfig.IdentityFile.length > 0) {
    const keys: Buffer[] = [];
    for (const raw of hostConfig.IdentityFile) {
      const keyPath = expandTilde(raw);
      if (existsSync(keyPath)) {
        try {
          keys.push(readFileSync(keyPath));
        } catch {
          // skip unreadable key
        }
      }
    }

    if (keys.length === 1) {
      config.privateKey = keys[0];
      if (params.passphrase) config.passphrase = params.passphrase;
      return config;
    }

    if (keys.length > 1) {
      const username = config.username ?? "root";
      const useAgent =
        params.useAgent !== false && !!process.env.SSH_AUTH_SOCK;

      let authIndex = 0;
      config.authHandler = (_methodsLeft, _partialSuccess, next) => {
        if (authIndex < keys.length) {
          (next as Function)({
            type: "publickey",
            username,
            key: keys[authIndex++],
            ...(params.passphrase ? { passphrase: params.passphrase } : {}),
          });
          return;
        }
        if (useAgent && authIndex === keys.length) {
          authIndex++;
          (next as Function)({
            type: "agent",
            username,
            agent: process.env.SSH_AUTH_SOCK,
          });
          return;
        }
        (next as Function)(false);
      };
      return config;
    }
  }

  // Auth: SSH agent (default fallback)
  if (params.useAgent !== false && process.env.SSH_AUTH_SOCK) {
    config.agent = process.env.SSH_AUTH_SOCK;
    return config;
  }

  return config;
}
