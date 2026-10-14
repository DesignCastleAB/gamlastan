// The server's one SQLite file: accounts, sessions, magic links and a key-value
// drawer per user for later features. Node's built-in `node:sqlite` (v22, behind
// an ExperimentalWarning that the package.json scripts silence); nothing to install.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

/** Applied in order, once each; the `migrations` table remembers how far we got. */
const MIGRATIONS: string[] = [
  `CREATE TABLE users (
     id TEXT PRIMARY KEY,
     name TEXT UNIQUE COLLATE NOCASE NOT NULL,
     look TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     last_seen INTEGER NOT NULL
   );
   CREATE TABLE emails (
     email TEXT PRIMARY KEY COLLATE NOCASE,
     user_id TEXT UNIQUE NOT NULL REFERENCES users(id),
     verified_at INTEGER NOT NULL
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id),
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     last_used INTEGER NOT NULL
   );
   CREATE INDEX sessions_user ON sessions(user_id);
   CREATE TABLE magic_links (
     token_hash TEXT PRIMARY KEY,
     email TEXT NOT NULL COLLATE NOCASE,
     name TEXT NOT NULL,
     look TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     used_at INTEGER
   );
   CREATE INDEX magic_links_email ON magic_links(email);
   CREATE TABLE kv (
     user_id TEXT NOT NULL,
     key TEXT NOT NULL,
     value TEXT NOT NULL,
     PRIMARY KEY (user_id, key)
   );`,
];

/** `DATA_DIR`, or `apps/server/data/` next to this source (gitignored). */
export function defaultDataDir(): string {
  return process.env.DATA_DIR || fileURLToPath(new URL("../data/", import.meta.url));
}

/** The file inside the data dir; `":memory:"` is passed through for tests. */
export function defaultDbPath(): string {
  return join(defaultDataDir(), "gamlastan.sqlite");
}

/** Open (creating the directory and file as needed), set WAL, and migrate. */
export function openDb(path: string = defaultDbPath()): Db {
  if (path !== ":memory:") mkdirSync(join(path, ".."), { recursive: true });
  const db = new DatabaseSync(path);
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  migrate(db);
  return db;
}

export function migrate(db: Db): number {
  db.exec(`CREATE TABLE IF NOT EXISTS migrations (id INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`);
  const row = db.prepare("SELECT COALESCE(MAX(id), 0) AS n FROM migrations").get() as { n: number };
  let applied = 0;
  for (let i = row.n; i < MIGRATIONS.length; i++) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[i]!);
      db.prepare("INSERT INTO migrations (id, applied_at) VALUES (?, ?)").run(i + 1, Date.now());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    applied++;
  }
  return applied;
}
