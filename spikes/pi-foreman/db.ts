import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDb(home: string): DatabaseSync {
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(join(home, "factory.sqlite"), { timeout: 10_000 });
  db.exec(`
    CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, goal TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open', reason TEXT);
    CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS attempts (call_id TEXT PRIMARY KEY, order_id TEXT NOT NULL, role TEXT NOT NULL, task TEXT NOT NULL, at TEXT NOT NULL DEFAULT (datetime('now')));
    -- A row per required proof; passed is NULL until a proof says otherwise.
    CREATE TABLE IF NOT EXISTS proofs (order_id TEXT NOT NULL, name TEXT NOT NULL, passed INTEGER, PRIMARY KEY (order_id, name));
    CREATE TABLE IF NOT EXISTS decisions (id INTEGER PRIMARY KEY, order_id TEXT, model TEXT, call_id TEXT NOT NULL, tool TEXT NOT NULL, args TEXT, result TEXT, is_error INTEGER, at TEXT NOT NULL DEFAULT (datetime('now')));
  `);
  return db;
}
