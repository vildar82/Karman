import { DatabaseSync } from 'node:sqlite';
import type { Database } from './backend/lib/note.js';
import type { UploadCache } from './backend/lib/attachments.js';

export function uploadCache(): UploadCache {
  const parts = new Map<string, string>();
  return {
    async set(key, value) { parts.set(key, value); return true; },
    async getMany(keys) { return keys.map(key => parts.get(key) ?? null); },
  };
}

export function database(seed = false): Database {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE snapshots(owner INTEGER NOT NULL, id TEXT NOT NULL, created INTEGER NOT NULL,
    digest TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(owner,id))`);
  sql.exec('CREATE TABLE trial_notes(owner INTEGER PRIMARY KEY, id TEXT, revision INTEGER, content TEXT)');
  if (seed) {
    sql.exec(`INSERT INTO trial_notes VALUES (7,'sketch',6,'{"version":1,"elements":[{"id":"stroke"}]}')`);
  }
  sql.exec('ALTER TABLE trial_notes ADD COLUMN title TEXT');
  sql.exec(`CREATE TABLE notes(owner INTEGER, id TEXT, title TEXT, revision INTEGER, content TEXT,
    updated INTEGER, PRIMARY KEY(owner,id))`);
  sql.exec('ALTER TABLE trial_notes ADD COLUMN updated INTEGER');
  sql.exec('ALTER TABLE trial_notes ADD COLUMN deleted INTEGER');
  sql.exec('ALTER TABLE notes ADD COLUMN deleted INTEGER');
  sql.exec(`CREATE TABLE task_cards(owner INTEGER NOT NULL, id TEXT NOT NULL, number INTEGER NOT NULL,
    title TEXT NOT NULL, project TEXT NOT NULL, status TEXT NOT NULL, details TEXT NOT NULL, links TEXT NOT NULL,
    revision INTEGER NOT NULL, operation TEXT NOT NULL, updated INTEGER NOT NULL, deleted INTEGER NOT NULL,
    PRIMARY KEY(owner, id))`);
  sql.exec('ALTER TABLE task_cards ADD COLUMN delivery TEXT');
  for (const table of ['notes', 'trial_notes', 'task_cards']) {
    sql.exec(`ALTER TABLE ${table} ADD COLUMN files TEXT`);
    sql.exec(`ALTER TABLE ${table} ADD COLUMN share_epoch INTEGER`);
  }
  sql.exec(`CREATE TABLE entry_shares(recipient INTEGER NOT NULL, owner INTEGER NOT NULL, kind TEXT NOT NULL,
    entry TEXT NOT NULL, epoch INTEGER NOT NULL, handle TEXT NOT NULL, role TEXT NOT NULL, state TEXT NOT NULL,
    digest TEXT, expires INTEGER NOT NULL, PRIMARY KEY(recipient, owner, kind, entry))`);
  return {
    async all(query, params) { return sql.prepare(query).all(params); },
    async get(query, params) { return sql.prepare(query).get(params) ?? null; },
    async run(query, params) { return { rowsAffected: Number(sql.prepare(query).run(params).changes) }; },
  };
}