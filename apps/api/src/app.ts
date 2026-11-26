import express from "express";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DateTime, IANAZone } from "luxon";
import { z, ZodError } from "zod";
import {
  availabilityProposalSchema, dateSchema, memberInputSchema, modeSchema, proposalDataSchema, taskInputSchema,
  type Activity, type Availability, type Member, type Mode, type Proposal, type ProposalData,
  type Sources, type SprintSummary, type Task, type TaskInput, type Transcript,
} from "@ted/shared";
import { transaction } from "./db";
import { getProvider, type Provider } from "./providers";
import { loadMilestones, MilestoneDataError } from "./milestones";
import { mergeFullDayAbsences } from "./absences";

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

type ProposalRow = Omit<Proposal, "data"> & { data: string };
type SummaryRow = Omit<SprintSummary, "sourceTranscriptIds" | "sourceActivityIds"> & { sourceTranscriptIds: string; sourceActivityIds: string };
const now = () => new Date().toISOString();
const readProposal = (row: ProposalRow): Proposal => ({ ...row, data: JSON.parse(row.data) as ProposalData });
const readSummary = (row: SummaryRow): SprintSummary => ({
  ...row, sourceTranscriptIds: JSON.parse(row.sourceTranscriptIds) as string[],
  sourceActivityIds: JSON.parse(row.sourceActivityIds) as string[],
});

export function createApp(db: DatabaseSync, options: { timezone: string; provider?: (mode: Mode) => Provider }) {
  if (!IANAZone.isValidZone(options.timezone)) throw new Error("TED_TIMEZONE must be a valid IANA timezone.");
  const provider = options.provider ?? getProvider;
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  function validDate(date: string): string {
    dateSchema.parse(date);
    const parsed = DateTime.fromISO(date, { zone: options.timezone });
    if (!parsed.isValid || parsed.toISODate() !== date) throw new HttpError(400, "Invalid calendar date.");
    return date;
  }
  function getTask(id: string): Task {
    const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Task | undefined;
    if (!task) throw new HttpError(404, "Task not found.");
    return task;
  }
  function getMember(id: string): Member {
    const member = db.prepare("SELECT * FROM members WHERE id = ?").get(id) as Member | undefined;
    if (!member) throw new HttpError(400, "Select a valid team member as the task owner.");
    return member;
  }
  function saveTask(input: TaskInput, id?: string, expectedVersion?: number): Task {
    const timestamp = now();
    const old = id ? getTask(id) : undefined;
    if (old && expectedVersion !== undefined && old.version !== expectedVersion) throw new HttpError(409, "Task changed since it was loaded. Review the current task before trying again.");
    const owner = getMember(input.ownerId);
    const task: Task = { ...input, id: old?.id ?? randomUUID(), version: old ? old.version + 1 : 1, createdAt: old?.createdAt ?? timestamp, updatedAt: timestamp };
    if (old) db.prepare("UPDATE tasks SET title=?, description=?, status=?, ownerId=?, version=?, updatedAt=? WHERE id=?")
      .run(task.title, task.description, task.status, input.ownerId, task.version, task.updatedAt, task.id);
    else db.prepare("INSERT INTO tasks (id, title, description, status, version, createdAt, updatedAt, ownerId) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(task.id, task.title, task.description, task.status, task.version, task.createdAt, task.updatedAt, input.ownerId);
    const action = !old ? "created" : old.status !== task.status ? (task.status === "closed" ? "closed" : "reopened") : "updated";
    db.prepare("INSERT INTO activity (id, taskId, occurredAt, action, title, description, status, ownerName) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), task.id, timestamp, action, task.title, task.description, task.status, owner.name);
    return task;
  }
  function timeFor(date: string, time: string): DateTime {
    validDate(date);
    const dt = DateTime.fromISO(`${date}T${time}`, { zone: options.timezone });
    if (!dt.isValid || dt.toFormat("yyyy-MM-dd'T'HH:mm") !== `${date}T${time}`) throw new HttpError(400, "Invalid local time for the configured timezone.");
    return dt;
  }
  function absenceTimes(data: z.infer<typeof availabilityProposalSchema>) {
    const startDate = validDate(data.date), endDate = validDate(data.endDate ?? data.date);
    if (endDate < startDate) throw new HttpError(400, "Absence end date must not be before its start date.");
    const start = data.startTime ? timeFor(startDate, data.startTime) : null;
    const end = data.endTime ? timeFor(endDate, data.endTime) : DateTime.fromISO(endDate, { zone: options.timezone }).endOf("day");
    const effectiveStart = start ?? DateTime.fromISO(startDate, { zone: options.timezone }).startOf("day");
    if (end <= effectiveStart) throw new HttpError(400, "End time must be after start time.");
    return { startDate, endDate, start, end };
  }
  function sourceRange(startDate: string, endDate: string): Sources {
    validDate(startDate); validDate(endDate);
    if (startDate > endDate) throw new HttpError(400, "Start date must not be after end date.");
    const start = DateTime.fromISO(startDate, { zone: options.timezone }).startOf("day").toUTC().toISO();
    const end = DateTime.fromISO(endDate, { zone: options.timezone }).plus({ days: 1 }).startOf("day").toUTC().toISO();
    if (!start || !end) throw new HttpError(400, "Invalid date range.");
    return {
      transcripts: db.prepare("SELECT * FROM transcripts WHERE meetingDate >= ? AND meetingDate <= ? ORDER BY meetingDate, createdAt").all(startDate, endDate) as unknown as Transcript[],
      activities: db.prepare("SELECT * FROM activity WHERE occurredAt >= ? AND occurredAt < ? ORDER BY occurredAt").all(start, end) as unknown as Activity[],
    };
  }
  function requireSummary(id: string): SprintSummary {
    const row = db.prepare("SELECT * FROM summaries WHERE id=?").get(id) as SummaryRow | undefined;
    if (!row) throw new HttpError(404, "Summary not found.");
    return readSummary(row);
  }
  app.get("/api/config", (_req, res) => res.json({ timezone: options.timezone }));
  app.get("/api/members", (_req, res) => res.json(db.prepare("SELECT * FROM members ORDER BY name COLLATE NOCASE, id").all()));
  app.post("/api/members", (req, res) => {
    const input = memberInputSchema.parse(req.body);
    const member: Member = { id: randomUUID(), name: input.name, createdAt: now() };
    db.prepare("INSERT INTO members VALUES (?, ?, ?)").run(member.id, member.name, member.createdAt);
    res.status(201).json(member);
  });
  app.put("/api/members/:id", (req, res) => {
    const input = memberInputSchema.parse(req.body);
    const member = getMember(req.params.id);
    db.prepare("UPDATE members SET name=? WHERE id=?").run(input.name, member.id);
    res.json({ ...member, name: input.name });
  });
  app.delete("/api/members/:id", (req, res) => {
    transaction(db, () => {
      const member = getMember(req.params.id);
      const assigned = db.prepare("SELECT COUNT(*) AS count FROM tasks WHERE ownerId=?").get(member.id) as { count: number };
      if (assigned.count) throw new HttpError(409, "Reassign this member's tasks before removing them.");
      db.prepare("DELETE FROM members WHERE id=?").run(member.id);
    });
    res.json({ ok: true });
  });
  app.get("/api/tasks", (_req, res) => res.json(db.prepare("SELECT * FROM tasks ORDER BY updatedAt DESC").all()));
  app.post("/api/tasks", (req, res) => {
    const input = taskInputSchema.parse(req.body);
    res.status(201).json(transaction(db, () => saveTask(input)));
  });
  app.put("/api/tasks/:id", (req, res) => {
    const input = taskInputSchema.extend({ version: z.number().int().positive() }).parse(req.body);
    const { version, ...task } = input;
    res.json(transaction(db, () => saveTask(task, req.params.id, version)));
  });
  app.delete("/api/tasks/:id", (req, res) => {
    transaction(db, () => {
      getTask(req.params.id);
      db.prepare("DELETE FROM proposals WHERE json_extract(data, '$.kind') = 'task' AND json_extract(data, '$.taskId') = ?").run(req.params.id);
      db.prepare("DELETE FROM activity WHERE taskId = ?").run(req.params.id);
      db.prepare("DELETE FROM tasks WHERE id = ?").run(req.params.id);
    });
    res.json({ ok: true });
  });

  app.get("/api/transcripts", (_req, res) => res.json(db.prepare("SELECT * FROM transcripts ORDER BY createdAt DESC").all()));
  app.get("/api/proposals", (_req, res) => res.json((db.prepare("SELECT * FROM proposals ORDER BY createdAt DESC").all() as unknown as ProposalRow[]).map(readProposal)));
  app.delete("/api/transcripts/:id", (req, res) => {
    transaction(db, () => {
      if (!db.prepare("SELECT id FROM transcripts WHERE id = ?").get(req.params.id)) throw new HttpError(404, "Transcript not found.");
      db.prepare("DELETE FROM proposals WHERE transcriptId = ?").run(req.params.id);
      db.prepare("DELETE FROM availability WHERE transcriptId = ?").run(req.params.id);
      db.prepare("DELETE FROM transcripts WHERE id = ?").run(req.params.id);
    });
    res.json({ ok: true });
  });
  app.delete("/api/proposals/:id", (req, res) => {
    if (!db.prepare("DELETE FROM proposals WHERE id = ?").run(req.params.id).changes) throw new HttpError(404, "Proposal not found.");
    res.json({ ok: true });
  });
  app.post("/api/transcripts", async (req, res) => {
    const input = z.object({ text: z.string().trim().min(1).max(500000), meetingDate: dateSchema, mode: modeSchema }).strict().parse(req.body);
    validDate(input.meetingDate);
    const id = randomUUID();
    db.prepare("INSERT INTO transcripts VALUES (?, ?, ?, ?, ?, NULL)").run(id, input.meetingDate, input.text, input.mode, now());
    try {
      const tasks = db.prepare("SELECT * FROM tasks ORDER BY updatedAt DESC").all() as unknown as Task[];
      const members = db.prepare("SELECT id, name FROM members ORDER BY name COLLATE NOCASE, id").all() as unknown as Pick<Member, "id" | "name">[];
      const result = z.array(proposalDataSchema).max(100).safeParse(await provider(input.mode).proposals(input.text, input.meetingDate, tasks, members));
      if (!result.success) throw new Error("Provider returned invalid proposal data; no proposals were created.");
      const absenceRecords = result.data.filter(data => data.kind === "availability").map(data => {
        absenceTimes(data);
        return { id: randomUUID(), transcriptId: id, data };
      });
      const proposals = [
        ...result.data.filter(data => data.kind === "task"),
        ...mergeFullDayAbsences(absenceRecords).map(record => record.data),
      ];
      transaction(db, () => {
        if (!db.prepare("SELECT id FROM transcripts WHERE id = ?").get(id)) throw new HttpError(409, "Transcript was deleted during processing.");
        for (const data of proposals) {
          let version: number | null = null;
          if (data.kind === "task") {
            if (data.suggestedOwnerId && !members.some(member => member.id === data.suggestedOwnerId)) {
              throw new Error("Provider suggested an unknown task owner; no proposals were created.");
            }
            if (data.action === "create" && data.taskId !== null) throw new Error("Provider returned an invalid create proposal.");
            if (data.action !== "create") {
              const task = tasks.find(item => item.id === data.taskId);
              if (!task) throw new Error("Provider referenced a task that does not exist.");
              if (!db.prepare("SELECT id FROM tasks WHERE id = ?").get(task.id)) throw new Error("A referenced task was deleted during processing; no proposals were created.");
              version = task.version;
            }
          }
          db.prepare("INSERT INTO proposals VALUES (?, ?, ?, ?, 'pending', ?)").run(randomUUID(), id, JSON.stringify(data), version, now());
        }
      });
      res.status(201).json({ id, proposalCount: proposals.length });
    } catch (error) {
      if (!db.prepare("SELECT id FROM transcripts WHERE id = ?").get(id)) throw new HttpError(409, "Transcript was deleted during processing.");
      const message = error instanceof Error ? error.message : "Transcript processing failed.";
      db.prepare("UPDATE transcripts SET processingError=? WHERE id=?").run(message, id);
      throw new HttpError(502, `Transcript saved, but processing failed: ${message}`);
    }
  });
  app.post("/api/proposals/:id/review", (req, res) => {
    const input = z.object({ decision: z.enum(["approve", "reject"]), availability: availabilityProposalSchema.optional(), ownerId: z.string().uuid().optional() }).strict().parse(req.body);
    transaction(db, () => {
      const row = db.prepare("SELECT * FROM proposals WHERE id=?").get(req.params.id) as ProposalRow | undefined;
      if (!row) throw new HttpError(404, "Proposal not found.");
      const proposal = readProposal(row);
      if (proposal.state !== "pending") throw new HttpError(409, "Proposal has already been reviewed.");
      if (input.decision === "approve") {
        if (proposal.data.kind === "task") {
          if (input.availability) throw new HttpError(400, "Absence details do not apply to a task.");
          const data = proposal.data;
          if (data.action === "create") {
            if (!input.ownerId) throw new HttpError(400, "Select a task owner before approving.");
            saveTask({ title: data.title, description: data.description, status: "open", ownerId: input.ownerId });
          }
          else {
            if (!data.taskId || proposal.taskVersion === null) throw new HttpError(400, "Proposal has no valid task target.");
            const old = getTask(data.taskId);
            const ownerId = input.ownerId ?? old.ownerId;
            if (!ownerId) throw new HttpError(400, "Select a task owner before approving.");
            const next = data.action === "close" ? { title: old.title, description: old.description, status: "closed" as const, ownerId } : { title: data.title, description: data.description, status: old.status, ownerId };
            saveTask(next, data.taskId, proposal.taskVersion);
          }
        } else {
          if (input.ownerId) throw new HttpError(400, "Task owner does not apply to an absence.");
          const data = input.availability ?? proposal.data;
          const { startDate, endDate, start, end } = absenceTimes(data);
          db.prepare("INSERT INTO availability (id, person, startsAt, endsAt, timezone, transcriptId, startDate, endDate) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
            .run(randomUUID(), data.person, start?.toUTC().toISO() ?? null, end.toUTC().toISO(), options.timezone, proposal.transcriptId, startDate, endDate);
        }
      }
      db.prepare("UPDATE proposals SET state=? WHERE id=?").run(input.decision === "approve" ? "approved" : "rejected", proposal.id);
    });
    res.json({ ok: true });
  });
  app.get("/api/availability", (_req, res) => res.json(db.prepare("SELECT * FROM availability WHERE endsAt >= ? ORDER BY endsAt").all(now()) as unknown as Availability[]));
  app.delete("/api/availability/:id", (req, res) => {
    if (!db.prepare("DELETE FROM availability WHERE id=?").run(req.params.id).changes) throw new HttpError(404, "Absence not found.");
    res.json({ ok: true });
  });
  app.get("/api/milestones", (_req, res) => {
    try { res.json(loadMilestones()); }
    catch (error) {
      if (error instanceof MilestoneDataError) throw new HttpError(503, error.message);
      throw error;
    }
  });
  app.get("/api/sources", (req, res) => {
    const { startDate, endDate } = z.object({ startDate: dateSchema, endDate: dateSchema }).parse(req.query);
    res.json(sourceRange(startDate, endDate));
  });
  app.get("/api/summaries", (_req, res) => res.json((db.prepare("SELECT * FROM summaries ORDER BY updatedAt DESC").all() as unknown as SummaryRow[]).map(readSummary)));
  app.post("/api/summaries", async (req, res) => {
    const input = z.object({ startDate: dateSchema, endDate: dateSchema, mode: modeSchema, transcriptIds: z.array(z.string()), activityIds: z.array(z.string()) }).strict().parse(req.body);
    const sources = sourceRange(input.startDate, input.endDate);
    if (!sources.transcripts.length && !sources.activities.length) throw new HttpError(400, "No transcripts or task activity in this date range.");
    const sameIds = (left: string[], right: string[]) => left.length === right.length && [...left].sort().every((id, i) => id === [...right].sort()[i]);
    if (!sameIds(input.transcriptIds, sources.transcripts.map(t => t.id)) || !sameIds(input.activityIds, sources.activities.map(a => a.id))) {
      throw new HttpError(409, "Sources changed since preview. Preview the date range again.");
    }
    let content: string;
    try { content = await provider(input.mode).summary(sources, input.startDate, input.endDate); }
    catch (error) { throw new HttpError(502, error instanceof Error ? error.message : "Summary generation failed."); }
    if (!content.trim() || content.length > 20000) throw new HttpError(502, "Provider returned an empty or oversized summary.");
    const currentSources = sourceRange(input.startDate, input.endDate);
    if (!sameIds(input.transcriptIds, currentSources.transcripts.map(t => t.id)) || !sameIds(input.activityIds, currentSources.activities.map(a => a.id))) {
      throw new HttpError(409, "Sources changed during generation. Preview the date range again.");
    }
    const id = randomUUID(), timestamp = now();
    db.prepare("INSERT INTO summaries VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)")
      .run(id, input.startDate, input.endDate, input.mode, content, JSON.stringify(sources.transcripts.map(t => t.id)), JSON.stringify(sources.activities.map(a => a.id)), timestamp, timestamp);
    res.status(201).json(requireSummary(id));
  });
  app.put("/api/summaries/:id", (req, res) => {
    const input = z.object({ content: z.string().trim().min(1).max(20000), state: z.enum(["draft", "published"]) }).strict().parse(req.body);
    requireSummary(req.params.id);
    db.prepare("UPDATE summaries SET content=?, state=?, updatedAt=? WHERE id=?").run(input.content, input.state, now(), req.params.id);
    res.json(requireSummary(req.params.id));
  });
  app.delete("/api/summaries/:id", (req, res) => {
    if (!db.prepare("DELETE FROM summaries WHERE id = ?").run(req.params.id).changes) throw new HttpError(404, "Summary not found.");
    res.json({ ok: true });
  });
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof ZodError) { res.status(400).json({ error: `Invalid input: ${error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; ")}` }); return; }
    if (error instanceof HttpError) { res.status(error.status).json({ error: error.message }); return; }
    if (error instanceof SyntaxError && "body" in error) { res.status(400).json({ error: "Invalid JSON request." }); return; }
    if (error instanceof Error && "type" in error && error.type === "entity.too.large") { res.status(413).json({ error: "Request is too large." }); return; }
    console.error("Unexpected API error", error instanceof Error ? error.name : "Unknown error");
    res.status(500).json({ error: "Unexpected server error. Check the API logs." });
  });
  return app;
}
