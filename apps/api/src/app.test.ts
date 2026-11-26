import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { DateTime } from "luxon";
import { milestoneProgress, visibleAvailability, type Member, type Proposal, type ProposalData, type Sources, type SprintSummary, type Task, type Transcript } from "@ted/shared";
import { createApp } from "./app";
import { openDatabase } from "./db";
import type { Provider } from "./providers";
import { loadMilestones, MilestoneDataError } from "./milestones";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()?.(); });

async function setup(provider?: Provider) {
  const dir = mkdtempSync(join(tmpdir(), "ted-dashboard-test-"));
  const path = join(dir, "test.sqlite");
  const db = openDatabase(path);
  const server: Server = await new Promise(resolve => {
    const app = createApp(db, { timezone: "Europe/Amsterdam", ...(provider ? { provider: () => provider } : {}) });
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  cleanup.push(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function api<T>(url: string, method = "GET", body?: unknown): Promise<{ status: number; data: T }> {
    const response = await fetch(base + url, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() as T };
  }
  return { api, db, path };
}

describe("TED dashboard API", () => {
  it("permanently deletes one absence range while preserving other absences and meeting history", async () => {
    const { api, db, path } = await setup();
    await api("/transcripts", "POST", { text: "Synthetic", meetingDate: "2099-12-24", mode: "mock" });
    const proposal = (await api<Proposal[]>("/proposals")).data.find(p => p.data.kind === "availability")!;
    expect((await api(`/proposals/${proposal.id}/review`, "POST", {
      decision: "approve",
      availability: { kind: "availability", person: "Alex", date: "2099-12-24", endDate: "2099-12-30", startTime: null, endTime: null },
    })).status).toBe(200);
    const [absence] = (await api<{ id: string; transcriptId: string }[]>("/availability")).data;
    db.prepare("INSERT INTO availability (id, person, startsAt, endsAt, timezone, transcriptId, startDate, endDate) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)")
      .run("other", "Sam", "2099-12-31T22:59:59.999Z", "Europe/Amsterdam", absence.transcriptId, "2099-12-31", "2099-12-31");
    expect((await api(`/availability/${absence.id}`, "DELETE")).status).toBe(200);
    const repeated = await api<{ error: string }>(`/availability/${absence.id}`, "DELETE");
    expect(repeated.status).toBe(404);
    expect(repeated.data.error).toBe("Absence not found.");
    expect((await api<{ id: string }[]>("/availability")).data.map(item => item.id)).toEqual(["other"]);
    expect((await api<Transcript[]>("/transcripts")).data).toHaveLength(1);
    expect((await api<Proposal[]>("/proposals")).data.find(item => item.id === proposal.id)?.state).toBe("approved");
    const reopened = openDatabase(path);
    try { expect(reopened.prepare("SELECT id FROM availability WHERE id=?").get(absence.id)).toBeUndefined(); }
    finally { reopened.close(); }
  });

  it("uses GenAI as the processing mode in saved transcripts and summaries", async () => {
    const provider: Provider = {
      async proposals() { return []; },
      async summary() { return "## Sprint\n\n**Done**"; },
    };
    const { api, db } = await setup(provider);
    const transcript = await api<{ id: string }>("/transcripts", "POST", { text: "Synthetic meeting", meetingDate: "2026-03-29", mode: "genai" });
    expect(transcript.status).toBe(201);
    expect((await api<Transcript[]>("/transcripts")).data[0].mode).toBe("genai");
    const summary = await api<SprintSummary>("/summaries", "POST", { startDate: "2026-03-29", endDate: "2026-03-29", mode: "genai", transcriptIds: [transcript.data.id], activityIds: [] });
    expect(summary.status).toBe(201);
    expect(summary.data).toMatchObject({ mode: "genai", content: "## Sprint\n\n**Done**" });
    expect(db.prepare("SELECT mode FROM transcripts WHERE id=?").get(transcript.data.id)).toMatchObject({ mode: "genai" });
    expect(db.prepare("SELECT mode FROM summaries WHERE id=?").get(summary.data.id)).toMatchObject({ mode: "genai" });
  });

  it("requires a real owner, supports reassignment and preserves activity owner names", async () => {
    const { api, db, path } = await setup();
    const alex = (await api<Member>("/members", "POST", { name: "Alex" })).data;
    const sam = (await api<Member>("/members", "POST", { name: "Sam" })).data;
    expect((await api("/tasks", "POST", { title: "Work", description: "", status: "open" })).status).toBe(400);
    expect((await api("/tasks", "POST", { title: "Work", description: "", status: "open", ownerId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
    const task = (await api<Task>("/tasks", "POST", { title: "Work", description: "", status: "open", ownerId: alex.id })).data;
    expect((await api(`/members/${alex.id}`, "DELETE")).status).toBe(409);
    expect((await api("/members/" + alex.id, "PUT", { name: "Alexander" })).status).toBe(200);
    expect((await api<Member[]>("/members")).data.find(member => member.id === alex.id)?.name).toBe("Alexander");
    const result = await api<Task>(`/tasks/${task.id}`, "PUT", { title: task.title, description: task.description, status: task.status, ownerId: sam.id, version: task.version });
    expect(result.data.ownerId).toBe(sam.id);
    expect((await api(`/members/${alex.id}`, "DELETE")).status).toBe(200);
    expect((await api<Member[]>("/members")).data.map(member => member.name)).toEqual(["Sam"]);
    expect(db.prepare("SELECT ownerName FROM activity ORDER BY rowid").all().map(row => row.ownerName)).toEqual(["Alex", "Sam"]);
    const reopened = openDatabase(path);
    try { expect(reopened.prepare("SELECT ownerId FROM tasks WHERE id=?").get(task.id)).toMatchObject({ ownerId: sam.id }); }
    finally { reopened.close(); }
  });

  it("persists manual task creation, editing, closing and reopening with activity", async () => {
    const { api, path } = await setup();
    const member = (await api<Member>("/members", "POST", { name: "Alex" })).data;
    const created = await api<Task>("/tasks", "POST", { title: "Plan session", description: "", status: "open", ownerId: member.id });
    expect(created.status).toBe(201);
    let task = created.data;
    for (const [title, status] of [["Updated plan", "open"], ["Updated plan", "closed"], ["Updated plan", "open"]] as const) {
      const result = await api<Task>(`/tasks/${task.id}`, "PUT", { title, description: "Details", status, ownerId: member.id, version: task.version });
      expect(result.status).toBe(200);
      task = result.data;
    }
    const reopened = openDatabase(path);
    try {
      expect(reopened.prepare("SELECT title, status, version, ownerId FROM tasks WHERE id=?").get(task.id)).toMatchObject({ title: "Updated plan", status: "open", version: 4, ownerId: member.id });
      expect(reopened.prepare("SELECT action FROM activity ORDER BY rowid").all().map(row => row.action)).toEqual(["created", "updated", "closed", "reopened"]);
    } finally { reopened.close(); }
    expect((await api(`/tasks/${task.id}`, "PUT", { title: "Stale", description: "", status: "open", ownerId: member.id, version: 1 })).status).toBe(409);
  });

  it("deletes a task, its activity and proposals targeting it without deleting other records", async () => {
    const { api, db, path } = await setup();
    const member = (await api<Member>("/members", "POST", { name: "Alex" })).data;
    const task = (await api<Task>("/tasks", "POST", { title: "Delete", description: "", status: "open", ownerId: member.id })).data;
    const other = (await api<Task>("/tasks", "POST", { title: "Keep", description: "", status: "open", ownerId: member.id })).data;
    const transcript = (await api<{ id: string }>("/transcripts", "POST", { text: "Synthetic", meetingDate: "2099-01-01", mode: "mock" })).data;
    db.prepare("INSERT INTO proposals VALUES (?, ?, ?, ?, 'pending', ?)").run("targeted", transcript.id, JSON.stringify({ kind: "task", action: "close", taskId: task.id, title: task.title, description: "" }), task.version, "2099-01-01");
    const otherProposals = (await api<Proposal[]>("/proposals")).data.filter(p => p.id !== "targeted");
    expect((await api(`/tasks/${task.id}`, "DELETE")).status).toBe(200);
    expect((await api(`/tasks/${task.id}`, "DELETE")).status).toBe(404);
    expect((await api<Task[]>("/tasks")).data.map(item => item.id)).toEqual([other.id]);
    expect((await api<Proposal[]>("/proposals")).data.map(item => item.id).sort()).toEqual(otherProposals.map(item => item.id).sort());
    expect((await api<Transcript[]>("/transcripts")).data).toHaveLength(1);
    const reopened = openDatabase(path);
    try {
      expect(reopened.prepare("SELECT id FROM tasks WHERE id=?").get(task.id)).toBeUndefined();
      expect(reopened.prepare("SELECT id FROM activity WHERE taskId=?").all(task.id)).toEqual([]);
      expect(reopened.prepare("SELECT id FROM activity WHERE taskId=?").all(other.id)).toHaveLength(1);
    } finally { reopened.close(); }
  });

  it("deletes a transcript with its proposals and absences while preserving created tasks and other transcripts", async () => {
    const { api } = await setup();
    const member = (await api<Member>("/members", "POST", { name: "Alex" })).data;
    const first = (await api<{ id: string }>("/transcripts", "POST", { text: "First", meetingDate: "2099-01-01", mode: "mock" })).data;
    const second = (await api<{ id: string }>("/transcripts", "POST", { text: "Second", meetingDate: "2099-01-02", mode: "mock" })).data;
    const proposals = (await api<Proposal[]>("/proposals")).data.filter(p => p.transcriptId === first.id);
    const task = proposals.find(p => p.data.kind === "task")!;
    const absence = proposals.find(p => p.data.kind === "availability")!;
    expect((await api(`/proposals/${task.id}/review`, "POST", { decision: "approve", ownerId: member.id })).status).toBe(200);
    expect((await api(`/proposals/${absence.id}/review`, "POST", { decision: "approve" })).status).toBe(200);
    expect((await api(`/transcripts/${first.id}`, "DELETE")).status).toBe(200);
    expect((await api(`/transcripts/${first.id}`, "DELETE")).status).toBe(404);
    expect((await api<Transcript[]>("/transcripts")).data.map(item => item.id)).toEqual([second.id]);
    expect((await api<Proposal[]>("/proposals")).data.every(p => p.transcriptId === second.id)).toBe(true);
    expect((await api<unknown[]>("/availability")).data).toEqual([]);
    expect((await api<Task[]>("/tasks")).data).toHaveLength(1);
  });

  it("deletes individual proposals and published summaries without deleting their sources", async () => {
    const { api, db } = await setup();
    const transcript = (await api<{ id: string }>("/transcripts", "POST", { text: "Synthetic", meetingDate: "2099-01-01", mode: "mock" })).data;
    const proposals = (await api<Proposal[]>("/proposals")).data;
    expect((await api(`/proposals/${proposals[0].id}`, "DELETE")).status).toBe(200);
    expect((await api(`/proposals/${proposals[0].id}`, "DELETE")).status).toBe(404);
    db.prepare("INSERT INTO summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run("summary", "2099-01-01", "2099-01-14", "mock", "Summary", JSON.stringify([transcript.id]), "[]", "published", "2099-01-01", "2099-01-01");
    expect((await api("/summaries/summary", "DELETE")).status).toBe(200);
    expect((await api("/summaries/summary", "DELETE")).status).toBe(404);
    expect((await api<SprintSummary[]>("/summaries")).data).toEqual([]);
    expect((await api<Transcript[]>("/transcripts")).data).toHaveLength(1);
    expect((await api<Proposal[]>("/proposals")).data).toHaveLength(1);
  });

  it("does not recreate proposals if a transcript is deleted during processing", async () => {
    let start!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const provider: Provider = {
      async proposals() { start(); await finished; return []; },
      async summary() { return "summary"; },
    };
    const { api } = await setup(provider);
    const processing = api<{ error: string }>("/transcripts", "POST", { text: "Synthetic", meetingDate: "2099-01-01", mode: "mock" });
    await started;
    const transcript = (await api<Transcript[]>("/transcripts")).data[0];
    expect((await api(`/transcripts/${transcript.id}`, "DELETE")).status).toBe(200);
    finish();
    expect((await processing).status).toBe(409);
    expect((await api<Proposal[]>("/proposals")).data).toEqual([]);
    expect((await api<Transcript[]>("/transcripts")).data).toEqual([]);
  });

  it("does not create proposals targeting a task deleted during processing", async () => {
    let start!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const provider: Provider = {
      async proposals(_text, _date, tasks) {
        start(); await finished;
        return [{ kind: "task", action: "close", taskId: tasks[0].id, title: tasks[0].title, description: "" }];
      },
      async summary() { return "summary"; },
    };
    const { api } = await setup(provider);
    const member = (await api<Member>("/members", "POST", { name: "Alex" })).data;
    const task = (await api<Task>("/tasks", "POST", { title: "Work", description: "", status: "open", ownerId: member.id })).data;
    const processing = api<{ error: string }>("/transcripts", "POST", { text: "Synthetic", meetingDate: "2099-01-01", mode: "mock" });
    await started;
    expect((await api(`/tasks/${task.id}`, "DELETE")).status).toBe(200);
    finish();
    const response = await processing;
    expect(response.status).toBe(502);
    expect(response.data.error).toContain("deleted during processing");
    expect((await api<Proposal[]>("/proposals")).data).toEqual([]);
    expect((await api<Transcript[]>("/transcripts")).data[0].processingError).toContain("deleted during processing");
  });

  it("does not save a summary when a source is deleted during generation", async () => {
    let start!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const provider: Provider = {
      async proposals() { return []; },
      async summary() { start(); await finished; return "Summary"; },
    };
    const { api } = await setup(provider);
    const transcript = (await api<{ id: string }>("/transcripts", "POST", { text: "Synthetic", meetingDate: "2099-01-01", mode: "mock" })).data;
    const generation = api<{ error: string }>("/summaries", "POST", { startDate: "2099-01-01", endDate: "2099-01-14", mode: "mock", transcriptIds: [transcript.id], activityIds: [] });
    await started;
    expect((await api(`/transcripts/${transcript.id}`, "DELETE")).status).toBe(200);
    finish();
    expect((await generation).status).toBe(409);
    expect((await api<SprintSummary[]>("/summaries")).data).toEqual([]);
  });

  it("migrates existing tasks without inventing owners and allows them to be assigned", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ted-dashboard-migration-"));
    const path = join(dir, "legacy.sqlite");
    const legacy = new DatabaseSync(path);
    legacy.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE TABLE activity (id TEXT PRIMARY KEY, taskId TEXT NOT NULL, occurredAt TEXT NOT NULL, action TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE transcripts (id TEXT PRIMARY KEY, meetingDate TEXT NOT NULL, text TEXT NOT NULL, mode TEXT NOT NULL, createdAt TEXT NOT NULL, processingError TEXT);
      CREATE TABLE proposals (id TEXT PRIMARY KEY, transcriptId TEXT NOT NULL REFERENCES transcripts(id), data TEXT NOT NULL, taskVersion INTEGER, state TEXT NOT NULL, createdAt TEXT NOT NULL);
      CREATE TABLE availability (id TEXT PRIMARY KEY, person TEXT NOT NULL, startsAt TEXT, endsAt TEXT NOT NULL, timezone TEXT NOT NULL, transcriptId TEXT NOT NULL REFERENCES transcripts(id));
      CREATE TABLE summaries (id TEXT PRIMARY KEY, startDate TEXT NOT NULL, endDate TEXT NOT NULL, mode TEXT NOT NULL, content TEXT NOT NULL, sourceTranscriptIds TEXT NOT NULL, sourceActivityIds TEXT NOT NULL, state TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
      INSERT INTO tasks VALUES ('old', 'Existing task', '', 'open', 3, '2026-01-01', '2026-01-01');
      INSERT INTO activity VALUES ('event', 'old', '2026-01-01', 'created', 'Existing task', '', 'open');
      PRAGMA user_version=1;
    `);
    legacy.close();
    const db = openDatabase(path);
    const server: Server = await new Promise(resolve => {
      const listening = createApp(db, { timezone: "Europe/Amsterdam" }).listen(0, "127.0.0.1", () => resolve(listening));
    });
    try {
      expect(db.prepare("SELECT title, version, ownerId FROM tasks").get()).toMatchObject({ title: "Existing task", version: 3, ownerId: null });
      expect(db.prepare("SELECT ownerName FROM activity").get()).toMatchObject({ ownerName: null });
      expect(db.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 4 });
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
      const memberResponse = await fetch(`${base}/members`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Alex" }) });
      const member = await memberResponse.json() as Member;
      const response = await fetch(`${base}/tasks/old`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Existing task", description: "", status: "closed", version: 3, ownerId: member.id }) });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: "old", ownerId: member.id, status: "closed", version: 4 });
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires individual review and defaults availability to local end of day", async () => {
    const { api, db } = await setup();
    const member = (await api<Member>("/members", "POST", { name: "Alex" })).data;
    const submitted = await api<{ id: string }>("/transcripts", "POST", { text: "Synthetic transcript", meetingDate: "2099-12-30", mode: "mock" });
    expect(submitted.status).toBe(201);
    const proposals = (await api<Proposal[]>("/proposals")).data;
    expect(proposals).toHaveLength(2);
    expect((await api<Task[]>("/tasks")).data).toHaveLength(0);
    expect((await api<unknown[]>("/availability")).data).toHaveLength(0);
    const task = proposals.find(p => p.data.kind === "task")!;
    const availability = proposals.find(p => p.data.kind === "availability")!;
    expect((await api(`/proposals/${task.id}/review`, "POST", { decision: "approve" })).status).toBe(400);
    expect((await api(`/proposals/${task.id}/review`, "POST", { decision: "approve", ownerId: member.id })).status).toBe(200);
    expect((await api<Task[]>("/tasks")).data).toMatchObject([{ ownerId: member.id }]);
    expect((await api(`/proposals/${task.id}/review`, "POST", { decision: "approve", ownerId: member.id })).status).toBe(409);
    expect((await api(`/proposals/${availability.id}/review`, "POST", { decision: "approve", availability: { kind: "availability", person: "Alex", date: "2099-12-30", startTime: "14:00", endTime: null } })).status).toBe(200);
    const rows = (await api<{ person: string; startsAt: string; endsAt: string }[]>("/availability")).data;
    expect(rows).toHaveLength(1);
    expect(rows[0].person).toBe("Alex");
    expect(DateTime.fromISO(rows[0].startsAt).setZone("Europe/Amsterdam").toFormat("HH:mm")).toBe("14:00");
    expect(DateTime.fromISO(rows[0].endsAt).setZone("Europe/Amsterdam").toFormat("HH:mm:ss.SSS")).toBe("23:59:59.999");
    db.prepare("UPDATE availability SET endsAt='2000-01-01T00:00:00.000Z'").run();
    expect((await api<unknown[]>("/availability")).data).toHaveLength(0);
  });

  it("rejects stale task proposals without changing the task", async () => {
    const provider: Provider = {
      async proposals(_text, _date, tasks) { return [{ kind: "task", action: "close", taskId: tasks[0].id, title: tasks[0].title, description: "" }]; },
      async summary() { return "summary"; },
    };
    const { api } = await setup(provider);
    const member = (await api<Member>("/members", "POST", { name: "Alex" })).data;
    const task = (await api<Task>("/tasks", "POST", { title: "Initial", description: "", status: "open", ownerId: member.id })).data;
    await api("/transcripts", "POST", { text: "Transcript", meetingDate: "2026-03-29", mode: "genai" });
    const proposal = (await api<Proposal[]>("/proposals")).data[0];
    await api(`/tasks/${task.id}`, "PUT", { title: "Changed", description: "", status: "open", ownerId: member.id, version: task.version });
    expect((await api(`/proposals/${proposal.id}/review`, "POST", { decision: "approve", ownerId: member.id })).status).toBe(409);
    expect((await api<Task[]>("/tasks")).data[0]).toMatchObject({ title: "Changed", status: "open" });
    expect((await api<Proposal[]>("/proposals")).data[0].state).toBe("pending");
    expect((await api(`/proposals/${proposal.id}/review`, "POST", { decision: "reject" })).status).toBe(200);
  });

  it("combines seven full-day absence proposals into one review and persisted range", async () => {
    const provider: Provider = {
      async proposals() { return Array.from({ length: 7 }, (_, i) => ({
        kind: "availability" as const, person: "Alex", date: `2099-12-${24 + i}`, startTime: null, endTime: null,
      })); },
      async summary() { return "summary"; },
    };
    const { api, path } = await setup(provider);
    const submitted = await api<{ proposalCount: number }>("/transcripts", "POST", { text: "Synthetic week off", meetingDate: "2099-12-01", mode: "genai" });
    expect(submitted.status).toBe(201);
    expect(submitted.data.proposalCount).toBe(1);
    const proposals = (await api<Proposal[]>("/proposals")).data;
    expect(proposals).toHaveLength(1);
    expect(proposals[0].data).toMatchObject({ date: "2099-12-24", endDate: "2099-12-30" });
    expect((await api(`/proposals/${proposals[0].id}/review`, "POST", { decision: "approve" })).status).toBe(200);
    const notices = (await api<{ startDate: string; endDate: string; startsAt: string | null; endsAt: string }[]>("/availability")).data;
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ startDate: "2099-12-24", endDate: "2099-12-30", startsAt: null, endsAt: "2099-12-30T22:59:59.999Z" });
    const reopened = openDatabase(path);
    try { expect(reopened.prepare("SELECT startDate, endDate FROM availability").get()).toMatchObject({ startDate: "2099-12-24", endDate: "2099-12-30" }); }
    finally { reopened.close(); }
  });

  it("keeps separate people, gaps and partial-day absences separate", async () => {
    const provider: Provider = {
      async proposals() { return [
        { kind: "availability", person: "Alex", date: "2099-12-24", startTime: null, endTime: null },
        { kind: "availability", person: "Sam", date: "2099-12-25", startTime: null, endTime: null },
        { kind: "availability", person: "Alex", date: "2099-12-26", startTime: null, endTime: null },
        { kind: "availability", person: "Alex", date: "2099-12-27", startTime: "14:00", endTime: "16:00" },
      ]; },
      async summary() { return "summary"; },
    };
    const { api } = await setup(provider);
    const result = await api<{ proposalCount: number }>("/transcripts", "POST", { text: "Synthetic", meetingDate: "2099-12-01", mode: "mock" });
    expect(result.data.proposalCount).toBe(4);
  });

  it("validates and permits edited multi-day ranges with first/last-day times across daylight saving", async () => {
    const { api } = await setup();
    await api("/transcripts", "POST", { text: "Synthetic", meetingDate: "2027-03-27", mode: "mock" });
    const proposal = (await api<Proposal[]>("/proposals")).data.find(p => p.data.kind === "availability")!;
    const availability = { kind: "availability", person: "Alex", date: "2027-03-27", endDate: "2027-03-29", startTime: "14:00", endTime: "10:00" };
    expect((await api(`/proposals/${proposal.id}/review`, "POST", { decision: "approve", availability: { ...availability, endDate: "2027-03-26" } })).status).toBe(400);
    expect((await api(`/proposals/${proposal.id}/review`, "POST", { decision: "approve", availability: { ...availability, endDate: "2027-02-30" } })).status).toBe(400);
    expect((await api(`/proposals/${proposal.id}/review`, "POST", { decision: "approve", availability: { ...availability, endDate: availability.date } })).status).toBe(400);
    expect((await api(`/proposals/${proposal.id}/review`, "POST", { decision: "approve", availability })).status).toBe(200);
    expect((await api<unknown[]>("/availability")).data).toMatchObject([{
      startDate: "2027-03-27", endDate: "2027-03-29", startsAt: "2027-03-27T13:00:00.000Z", endsAt: "2027-03-29T08:00:00.000Z",
    }]);
  });

  it("preserves or explicitly changes the owner when approving a task proposal", async () => {
    const provider: Provider = {
      async proposals(_text, _date, tasks) { return [{ kind: "task", action: "close", taskId: tasks[0].id, title: tasks[0].title, description: "" }]; },
      async summary() { return "summary"; },
    };
    const { api } = await setup(provider);
    const alex = (await api<Member>("/members", "POST", { name: "Alex" })).data;
    const sam = (await api<Member>("/members", "POST", { name: "Sam" })).data;
    const task = (await api<Task>("/tasks", "POST", { title: "Initial", description: "", status: "open", ownerId: alex.id })).data;
    await api("/transcripts", "POST", { text: "Transcript", meetingDate: "2026-03-29", mode: "mock" });
    const proposal = (await api<Proposal[]>("/proposals")).data[0];
    expect((await api(`/proposals/${proposal.id}/review`, "POST", { decision: "approve", ownerId: "00000000-0000-4000-8000-000000000000" })).status).toBe(400);
    expect((await api<Task[]>("/tasks")).data[0]).toMatchObject({ status: "open", ownerId: alex.id });
    expect((await api(`/proposals/${proposal.id}/review`, "POST", { decision: "approve", ownerId: sam.id })).status).toBe(200);
    expect((await api<Task[]>("/tasks")).data[0]).toMatchObject({ status: "closed", ownerId: sam.id });
    expect(task.id).toBe((await api<Task[]>("/tasks")).data[0].id);
  });

  it("persists a suggested owner for review but allows the reviewer to choose another", async () => {
    const provider: Provider = {
      async proposals(_text, _date, _tasks, members) {
        return [{ kind: "task", action: "create", taskId: null, title: "Follow up", description: "", suggestedOwnerId: members.find(member => member.name === "Alex")!.id }];
      },
      async summary() { return "summary"; },
    };
    const { api, path } = await setup(provider);
    const alex = (await api<Member>("/members", "POST", { name: "Alex" })).data;
    const sam = (await api<Member>("/members", "POST", { name: "Sam" })).data;
    expect((await api("/transcripts", "POST", { text: "Synthetic transcript", meetingDate: "2026-01-01", mode: "genai" })).status).toBe(201);
    const proposal = (await api<Proposal[]>("/proposals")).data[0];
    expect(proposal.data).toMatchObject({ suggestedOwnerId: alex.id });
    expect((await api<Task[]>("/tasks")).data).toEqual([]);
    const reopened = openDatabase(path);
    try { expect(JSON.parse((reopened.prepare("SELECT data FROM proposals WHERE id=?").get(proposal.id) as { data: string }).data)).toMatchObject({ suggestedOwnerId: alex.id }); }
    finally { reopened.close(); }
    expect((await api(`/proposals/${proposal.id}/review`, "POST", { decision: "approve", ownerId: sam.id })).status).toBe(200);
    expect((await api<Task[]>("/tasks")).data).toMatchObject([{ ownerId: sam.id }]);
  });

  it("rejects unknown suggested owners without creating any proposals", async () => {
    const provider: Provider = {
      async proposals() { return [
        { kind: "task", action: "create", taskId: null, title: "Valid", description: "" },
        { kind: "task", action: "create", taskId: null, title: "Invalid", description: "", suggestedOwnerId: "00000000-0000-4000-8000-000000000001" },
      ]; },
      async summary() { return "summary"; },
    };
    const { api } = await setup(provider);
    const result = await api<{ error: string }>("/transcripts", "POST", { text: "Synthetic transcript", meetingDate: "2026-01-01", mode: "genai" });
    expect(result.status).toBe(502);
    expect(result.data.error).toContain("unknown task owner");
    expect((await api<Proposal[]>("/proposals")).data).toEqual([]);
  });

  it("rejects malformed or sensitive availability fields without falling back to mock", async () => {
    const provider: Provider = {
      async proposals() { return [{ kind: "availability", person: "Alex", date: "2099-01-01", startTime: null, endTime: null, reason: "private" } as ProposalData]; },
      async summary() { throw new Error("Provider unavailable"); },
    };
    const { api } = await setup(provider);
    const result = await api<{ error: string }>("/transcripts", "POST", { text: "Transcript", meetingDate: "2099-01-01", mode: "genai" });
    expect(result.status).toBe(502);
    expect(result.data.error).toContain("invalid proposal data");
    expect((await api<Proposal[]>("/proposals")).data).toHaveLength(0);
    expect((await api<Transcript[]>("/transcripts")).data[0].processingError).toContain("invalid proposal data");
  });

  it("uses inclusive meeting dates and local-day task activity, checks preview, and persists reviewed summaries", async () => {
    const { api, db, path } = await setup();
    const insertTranscript = db.prepare("INSERT INTO transcripts VALUES (?, ?, ?, 'mock', ?, NULL)");
    insertTranscript.run("before", "2026-03-28", "outside", "2026-03-28T12:00:00.000Z");
    insertTranscript.run("inside", "2026-03-29", "inside", "2026-04-04T12:00:00.000Z");
    const insertActivity = db.prepare("INSERT INTO activity (id, taskId, occurredAt, action, title, description, status) VALUES (?, ?, ?, ?, ?, ?, ?)");
    insertActivity.run("early", "t", "2026-03-28T22:59:59.999Z", "created", "outside", "", "open");
    insertActivity.run("start", "t", "2026-03-28T23:00:00.000Z", "created", "inside", "", "open");
    insertActivity.run("end", "t", "2026-03-29T21:59:59.999Z", "closed", "inside", "", "closed");
    insertActivity.run("late", "t", "2026-03-29T22:00:00.000Z", "closed", "outside", "", "closed");
    const pathQuery = "/sources?startDate=2026-03-29&endDate=2026-03-29";
    const sources = (await api<Sources>(pathQuery)).data;
    expect(sources.transcripts.map(t => t.id)).toEqual(["inside"]);
    expect(sources.activities.map(a => a.id)).toEqual(["start", "end"]);
    const payload = { startDate: "2026-03-29", endDate: "2026-03-29", mode: "mock", transcriptIds: ["inside"], activityIds: ["start", "end"] };
    expect((await api("/summaries", "POST", { ...payload, activityIds: [] })).status).toBe(409);
    const summary = await api<SprintSummary>("/summaries", "POST", payload);
    expect(summary.status).toBe(201);
    expect(summary.data.state).toBe("draft");
    expect(summary.data.content).toContain("synthetic");
    expect((await api(`/summaries/${summary.data.id}`, "PUT", { content: "Reviewed sprint summary", state: "published" })).status).toBe(200);
    const reopened = openDatabase(path);
    try { expect(reopened.prepare("SELECT content, state FROM summaries WHERE id=?").get(summary.data.id)).toMatchObject({ content: "Reviewed sprint summary", state: "published" }); }
    finally { reopened.close(); }
    expect((await api("/summaries", "POST", { startDate: "2020-01-01", endDate: "2020-01-02", mode: "mock", transcriptIds: [], activityIds: [] })).status).toBe(400);
  });
});

it("maps epics to milestones and combines PBIs across features without counting Resolved as closed", () => {
  const dir = mkdtempSync(join(tmpdir(), "ted-milestones-"));
  const path = join(dir, "milestones.json");
  try {
    writeFileSync(path, JSON.stringify({ epics: [
      { id: 1, title: "Milestone", targetDate: "2026-04-15", features: [
        { title: "Ignored feature", productBacklogItems: [{ id: 10, title: "Done", state: "Closed" }, { id: 11, title: "Resolved", state: "Resolved" }] },
        { title: "Other feature", productBacklogItems: [{ id: 12, title: "Active", state: "Active" }] },
      ] },
      { id: 2, title: "Empty", targetDate: null, features: [] },
    ] }));
    const milestones = loadMilestones(path);
    expect(milestones).toMatchObject([
      { id: "1", title: "Milestone", quarter: "2026 Q2", items: [
        { id: "10", title: "Done", state: "Closed" },
        { id: "11", title: "Resolved", state: "Resolved" },
        { id: "12", title: "Active", state: "Active" },
      ] },
      { id: "2", title: "Empty", quarter: "No target date", items: [] },
    ]);
    expect(milestoneProgress(milestones[0])).toEqual({ total: 3, segments: [
      { state: "New", count: 0, percent: 0 },
      { state: "Active", count: 1, percent: 100 / 3 },
      { state: "Resolved", count: 1, percent: 100 / 3 },
      { state: "Closed", count: 1, percent: 100 / 3 },
    ] });
    expect(milestoneProgress(milestones[1]).segments.every(segment => segment.percent === 0)).toBe(true);
    writeFileSync(path, "{");
    expect(() => loadMilestones(path)).toThrow("not valid JSON");
    writeFileSync(path, JSON.stringify({ epics: [{ id: 1, title: "Invalid", targetDate: null, features: [{}] }] }));
    expect(() => loadMilestones(path)).toThrow("invalid epic, feature, or PBI structure");
    expect(() => loadMilestones(join(dir, "missing.json"))).toThrow(MilestoneDataError);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("migrates stored provider metadata without rewriting transcripts or summaries", () => {
  const dir = mkdtempSync(join(tmpdir(), "ted-dashboard-mode-"));
  const path = join(dir, "legacy.sqlite");
  const legacy = openDatabase(path);
  legacy.prepare("INSERT INTO transcripts VALUES (?, ?, ?, ?, ?, ?)").run("t", "2026-01-01", "Original Anthropic transcript", "anthropic", "2026-01-01", "Anthropic is not configured. Set ANTHROPIC_API_KEY in the backend environment.");
  legacy.prepare("INSERT INTO summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run("s", "2026-01-01", "2026-01-14", "anthropic", "Original Anthropic summary", "[]", "[]", "published", "2026-01-01", "2026-01-01");
  legacy.exec("ALTER TABLE availability DROP COLUMN startDate; ALTER TABLE availability DROP COLUMN endDate; PRAGMA user_version=2");
  legacy.close();
  const db = openDatabase(path);
  try {
    expect(db.prepare("SELECT mode, text, processingError FROM transcripts WHERE id='t'").get()).toMatchObject({
      mode: "genai", text: "Original Anthropic transcript", processingError: "GenAI is not configured. Set GenAI API key in the backend environment.",
    });
    expect(db.prepare("SELECT mode, content FROM summaries WHERE id='s'").get()).toMatchObject({ mode: "genai", content: "Original Anthropic summary" });
    expect(db.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 4 });
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("keeps availability visible through its end time and hides it immediately afterward", () => {
  const items = [{ id: "1", person: "Alex", startDate: "2099-12-24", endDate: "2099-12-30", startsAt: null, endsAt: "2099-12-30T22:59:59.999Z", timezone: "Europe/Amsterdam", transcriptId: "t" }];
  const end = Date.parse(items[0].endsAt);
  expect(visibleAvailability(items, end)).toHaveLength(1);
  expect(visibleAvailability(items, end + 1)).toHaveLength(0);
});

it("migrates existing consecutive full-day notices and pending approvals into ranges", () => {
  const dir = mkdtempSync(join(tmpdir(), "ted-absence-migration-"));
  const path = join(dir, "legacy.sqlite");
  let db = openDatabase(path);
  try {
    db.exec("ALTER TABLE availability DROP COLUMN startDate; ALTER TABLE availability DROP COLUMN endDate; PRAGMA user_version=3");
    db.prepare("INSERT INTO transcripts VALUES (?, ?, ?, 'mock', ?, NULL)").run("t", "2099-12-01", "Synthetic", "2099-12-01");
    for (let i = 0; i < 7; i++) {
      const date = `2099-12-${24 + i}`;
      db.prepare("INSERT INTO availability VALUES (?, ?, NULL, ?, ?, ?)").run(`a${i}`, "Alex", DateTime.fromISO(date, { zone: "Europe/Amsterdam" }).endOf("day").toUTC().toISO(), "Europe/Amsterdam", "t");
      db.prepare("INSERT INTO proposals VALUES (?, ?, ?, NULL, 'pending', ?)").run(`p${i}`, "t", JSON.stringify({ kind: "availability", person: "Alex", date, startTime: null, endTime: null }), "2099-12-01");
    }
    db.close();
    db = openDatabase(path);
    expect(db.prepare("SELECT startDate, endDate FROM availability").all()).toEqual([{ startDate: "2099-12-24", endDate: "2099-12-30" }]);
    const proposals = db.prepare("SELECT data FROM proposals").all() as { data: string }[];
    expect(proposals).toHaveLength(1);
    expect(JSON.parse(proposals[0].data)).toMatchObject({ date: "2099-12-24", endDate: "2099-12-30" });
    db.close();
    db = openDatabase(path);
    expect(db.prepare("SELECT id FROM availability").all()).toHaveLength(1);
    expect(db.prepare("SELECT id FROM proposals").all()).toHaveLength(1);
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});
