import { Client, ConnectConfig } from "ssh2";

export const MAX_OUTPUT_BYTES = 1024 * 1024; // 1MB cap per stream

export interface StoredConnection {
  client: Client;
  connectConfig: ConnectConfig;
  ready: boolean;
  host: string;
}

export const connections = new Map<string, StoredConnection>();

export function cleanupAllConnections() {
  for (const [id, stored] of connections) {
    try {
      stored.client.end();
    } catch {
      // ignore
    }
    connections.delete(id);
  }
}
