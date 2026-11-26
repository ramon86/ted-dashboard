import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DateTime } from "luxon";
import { availabilityProposalSchema, type Availability } from "@ted/shared";
import { mergeFullDayAbsences } from "./absences";

export function openDatabase(path: string): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
  const version = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (version.user_version > 4) throw new Error("Database schema is newer than this application.");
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
  if (version.user_version < 4) transaction(db, () => {
    db.exec("ALTER TABLE availability ADD COLUMN startDate TEXT; ALTER TABLE availability ADD COLUMN endDate TEXT;");
    const notices = db.prepare("SELECT * FROM availability").all() as unknown as Omit<Availability, "startDate" | "endDate">[];
    const fullDays = [];
    for (const notice of notices) {
      const start = DateTime.fromISO(notice.startsAt ?? notice.endsAt, { zone: notice.timezone });
      const end = DateTime.fromISO(notice.endsAt, { zone: notice.timezone });
      const startDate = start.toISODate(), endDate = end.toISODate();
      if (!startDate || !endDate) throw new Error("Cannot migrate an absence with an invalid date or timezone.");
      db.prepare("UPDATE availability SET startDate=?, endDate=? WHERE id=?").run(startDate, endDate, notice.id);
      if (notice.startsAt === null && end.toMillis() === end.endOf("day").toMillis()) {
        fullDays.push({
          id: notice.id, transcriptId: JSON.stringify([notice.transcriptId, notice.timezone]),
          data: { kind: "availability" as const, person: notice.person, date: startDate, endDate, startTime: null, endTime: null },
        });
      }
    }
    for (const group of mergeFullDayAbsences(fullDays)) {
      if (!group.mergedIds.length) continue;
      const notice = notices.find(item => item.id === group.id);
      if (!notice) throw new Error("Cannot find an absence being migrated.");
      const end = DateTime.fromISO(group.data.endDate, { zone: notice.timezone }).endOf("day").toUTC().toISO();
      db.prepare("UPDATE availability SET endDate=?, endsAt=? WHERE id=?").run(group.data.endDate, end, group.id);
      for (const id of group.mergedIds) db.prepare("DELETE FROM availability WHERE id=?").run(id);
    }
    const pending = (db.prepare("SELECT id, transcriptId, data FROM proposals WHERE state='pending' AND json_extract(data, '$.kind')='availability'").all() as { id: string; transcriptId: string; data: string }[])
      .map(row => ({ ...row, data: availabilityProposalSchema.parse(JSON.parse(row.data)) }));
    for (const group of mergeFullDayAbsences(pending)) {
      db.prepare("UPDATE proposals SET data=? WHERE id=?").run(JSON.stringify(group.data), group.id);
      for (const id of group.mergedIds) db.prepare("DELETE FROM proposals WHERE id=?").run(id);
    }
    db.exec("PRAGMA user_version = 4;");
  });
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
