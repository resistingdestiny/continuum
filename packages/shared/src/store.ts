/**
 * Tiny JSON document store on Node's built-in SQLite (node:sqlite, no native build).
 * One table, keyed by (kind, id). Good enough for a single-process hackathon API.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type DocKind =
  | "agent"
  | "incident"
  | "decision"
  | "job"
  | "attestation"
  | "payment"
  | "posture"
  | "event"
  | "kv"
  | "pq_statement";

let db: DatabaseSync | undefined;

export function openStore(path = process.env.CONTINUUM_DB ?? resolve(process.cwd(), "data/continuum.db")): DatabaseSync {
  if (db) return db;
  mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS docs (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      agent_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      json TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    );
    CREATE INDEX IF NOT EXISTS docs_kind_created ON docs(kind, created_at);
    CREATE INDEX IF NOT EXISTS docs_agent ON docs(kind, agent_id);
  `);
  return db;
}

export function put<T extends object>(kind: DocKind, id: string, doc: T, agentId?: string): T {
  const d = openStore();
  const now = new Date().toISOString();
  d.prepare(
    `INSERT INTO docs(kind,id,agent_id,created_at,updated_at,json) VALUES (?,?,?,?,?,?)
     ON CONFLICT(kind,id) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at, agent_id=COALESCE(excluded.agent_id, docs.agent_id)`,
  ).run(kind, id, agentId ?? null, now, now, JSON.stringify(doc));
  return doc;
}

/** Insert only if absent. Returns false if (kind,id) already existed (use for idempotency / replay protection). */
export function insertOnce<T extends object>(kind: DocKind, id: string, doc: T, agentId?: string): boolean {
  const d = openStore();
  const now = new Date().toISOString();
  const r = d
    .prepare(`INSERT OR IGNORE INTO docs(kind,id,agent_id,created_at,updated_at,json) VALUES (?,?,?,?,?,?)`)
    .run(kind, id, agentId ?? null, now, now, JSON.stringify(doc));
  return Number(r.changes) === 1;
}

export function get<T>(kind: DocKind, id: string): T | undefined {
  const row = openStore().prepare(`SELECT json FROM docs WHERE kind=? AND id=?`).get(kind, id) as { json: string } | undefined;
  return row ? (JSON.parse(row.json) as T) : undefined;
}

export function list<T>(kind: DocKind, opts: { agentId?: string; limit?: number } = {}): T[] {
  const limit = opts.limit ?? 500;
  const rows = (
    opts.agentId
      ? openStore().prepare(`SELECT json FROM docs WHERE kind=? AND agent_id=? ORDER BY created_at DESC LIMIT ?`).all(kind, opts.agentId, limit)
      : openStore().prepare(`SELECT json FROM docs WHERE kind=? ORDER BY created_at DESC LIMIT ?`).all(kind, limit)
  ) as { json: string }[];
  return rows.map((r) => JSON.parse(r.json) as T);
}

export function update<T extends object>(kind: DocKind, id: string, fn: (cur: T) => T): T {
  const cur = get<T>(kind, id);
  if (!cur) throw new Error(`${kind}/${id} not found`);
  return put(kind, id, fn(cur));
}
