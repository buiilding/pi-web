import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hostedAccessPolicy } from "./hosted-access";

const LIMIT = hostedAccessPolicy("standard").requestLimit;
const WINDOW_MS = 24 * 60 * 60 * 1000;

export interface HostedUsage {
  used: number;
  limit: number | null;
  resetsAt: number | null;
}

/** Persistent, host-owned usage shared by all workers for a browser. */
export class HostedUsageStore {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("CREATE TABLE IF NOT EXISTS usage (visitor TEXT PRIMARY KEY, used INTEGER NOT NULL, resets_at INTEGER NOT NULL)");
  }

  read(visitor: string, now = Date.now(), limit: number | null = LIMIT): HostedUsage {
    const row = this.db.prepare("SELECT used, resets_at FROM usage WHERE visitor = ? AND resets_at > ?").get(visitor, now);
    return row ? { used: Number(row.used), limit, resetsAt: Number(row.resets_at) } : { used: 0, limit, resetsAt: null };
  }

  consume(visitor: string, now = Date.now(), limit: number | null = LIMIT): HostedUsage | null {
    const row = this.db.prepare(`INSERT INTO usage (visitor, used, resets_at) VALUES (?, 1, ?)
      ON CONFLICT(visitor) DO UPDATE SET
        used = CASE WHEN resets_at <= ? THEN 1 ELSE used + 1 END,
        resets_at = CASE WHEN resets_at <= ? THEN excluded.resets_at ELSE resets_at END
      WHERE resets_at <= ? OR ? IS NULL OR used < ? RETURNING used, resets_at`)
      .get(visitor, now + WINDOW_MS, now, now, now, limit, limit);
    return row ? { used: Number(row.used), limit, resetsAt: Number(row.resets_at) } : null;
  }

  close(): void { this.db.close(); }
}

let store: HostedUsageStore | undefined;

export function hostedUsageStore(): HostedUsageStore {
  if (!store) {
    const directory = join(homedir(), ".pi-web");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    store = new HostedUsageStore(join(directory, "hosted-usage.sqlite"));
  }
  return store;
}
