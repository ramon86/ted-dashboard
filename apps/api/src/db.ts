import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  const version = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (version.user_version > 3) throw new Error("Database schema is newer than this application.");
  if (version.user_version === 0) db.exec(`
    BEGIN;
    CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
    CREATE TABLE activity (id TEXT PRIMARY KEY, taskId TEXT NOT NULL, occurredAt TEXT NOT NULL, action TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE transcripts (id TEXT PRIMARY KEY, meetingDate TEXT NOT NULL, text TEXT NOT NULL, mode TEXT NOT NULL, createdAt TEXT NOT NULL, processingError TEXT);
    CREATE TABLE proposals (id TEXT PRIMARY KEY, transcriptId TEXT NOT NULL REFERENCES transcripts(id), data TEXT NOT NULL, taskVersion INTEGER, state TEXT NOT NULL, createdAt TEXT NOT NULL);
    CREATE TABLE availability (id TEXT PRIMARY KEY, person TEXT NOT NULL, startsAt TEXT, endsAt TEXT NOT NULL, timezone TEXT NOT NULL, transcriptId TEXT NOT NULL REFERENCES transcripts(id));
    CREATE TABLE summaries (id TEXT PRIMARY KEY, startDate TEXT NOT NULL, endDate TEXT NOT NULL, mode TEXT NOT NULL, content TEXT NOT NULL, sourceTranscriptIds TEXT NOT NULL, sourceActivityIds TEXT NOT NULL, state TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
    PRAGMA user_version = 1;
    COMMIT;
  `);
  if (version.user_version < 2) db.exec(`
    BEGIN;
    CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT NOT NULL, createdAt TEXT NOT NULL);
    ALTER TABLE tasks ADD COLUMN ownerId TEXT REFERENCES members(id);
    ALTER TABLE activity ADD COLUMN ownerName TEXT;
    PRAGMA user_version = 2;
    COMMIT;
  `);
  if (version.user_version < 3) db.exec(`
    BEGIN;
    UPDATE transcripts SET mode='genai' WHERE mode='anthropic';
    UPDATE summaries SET mode='genai' WHERE mode='anthropic';
    UPDATE transcripts
      SET processingError=replace(replace(replace(processingError, 'ANTHROPIC_API_KEY', 'GenAI API key'), 'Anthropic', 'GenAI'), 'anthropic', 'GenAI')
      WHERE processingError IS NOT NULL;
    PRAGMA user_version = 3;
    COMMIT;
  `);
  return db;
}

export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
