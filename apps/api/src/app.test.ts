import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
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
import { milestones } from "./milestones";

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

  it("migrates existing tasks without inventing owners and allows them to be assigned", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ted-dashboard-migration-"));
    const path = join(dir, "legacy.sqlite");
    const legacy = new DatabaseSync(path);
    legacy.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);
      CREATE TABLE activity (id TEXT PRIMARY KEY, taskId TEXT NOT NULL, occurredAt TEXT NOT NULL, action TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, status TEXT NOT NULL);
      CREATE TABLE transcripts (id TEXT PRIMARY KEY, meetingDate TEXT NOT NULL, text TEXT NOT NULL, mode TEXT NOT NULL, createdAt TEXT NOT NULL, processingError TEXT);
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
      expect(db.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 3 });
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

it("calculates milestone progress from completed linked work items", () => {
  expect(milestoneProgress(milestones[0])).toEqual({ completed: 1, total: 3, percent: 33 });
  expect(milestoneProgress(milestones[1])).toEqual({ completed: 2, total: 2, percent: 100 });
  expect(milestoneProgress(milestones[2])).toEqual({ completed: 0, total: 0, percent: null });
});

it("migrates stored provider metadata without rewriting transcripts or summaries", () => {
  const dir = mkdtempSync(join(tmpdir(), "ted-dashboard-mode-"));
  const path = join(dir, "legacy.sqlite");
  const legacy = openDatabase(path);
  legacy.prepare("INSERT INTO transcripts VALUES (?, ?, ?, ?, ?, ?)").run("t", "2026-01-01", "Original Anthropic transcript", "anthropic", "2026-01-01", "Anthropic is not configured. Set ANTHROPIC_API_KEY in the backend environment.");
  legacy.prepare("INSERT INTO summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run("s", "2026-01-01", "2026-01-14", "anthropic", "Original Anthropic summary", "[]", "[]", "published", "2026-01-01", "2026-01-01");
  legacy.exec("PRAGMA user_version=2");
  legacy.close();
  const db = openDatabase(path);
  try {
    expect(db.prepare("SELECT mode, text, processingError FROM transcripts WHERE id='t'").get()).toMatchObject({
      mode: "genai", text: "Original Anthropic transcript", processingError: "GenAI is not configured. Set GenAI API key in the backend environment.",
    });
    expect(db.prepare("SELECT mode, content FROM summaries WHERE id='s'").get()).toMatchObject({ mode: "genai", content: "Original Anthropic summary" });
    expect(db.prepare("PRAGMA user_version").get()).toMatchObject({ user_version: 3 });
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }); }
});

it("keeps availability visible through its end time and hides it immediately afterward", () => {
  const items = [{ id: "1", person: "Alex", startsAt: null, endsAt: "2099-12-30T22:59:59.999Z", timezone: "Europe/Amsterdam", transcriptId: "t" }];
  const end = Date.parse(items[0].endsAt);
  expect(visibleAvailability(items, end)).toHaveLength(1);
  expect(visibleAvailability(items, end + 1)).toHaveLength(0);
});
