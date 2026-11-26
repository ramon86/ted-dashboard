import { afterEach, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import type { Sources, Task } from "@ted/shared";

const mocks = vi.hoisted(() => ({ create: vi.fn(), constructor: vi.fn() }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    static AuthenticationError = class extends Error {};
    static RateLimitError = class extends Error {};
    static APIError = class extends Error {};
    messages = { create: mocks.create };
    constructor(options: unknown) { mocks.constructor(options); }
  },
}));
import { getProvider } from "./providers";
import { createApp } from "./app";
import { openDatabase } from "./db";

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("GenAI provider", () => {
  it("uses the current default model and accepts a thinking block before the tool call", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    vi.stubEnv("ANTHROPIC_MODEL", "");
    mocks.create.mockResolvedValueOnce({ stop_reason: "tool_use", content: [
      { type: "thinking", thinking: "", signature: "synthetic" },
      { type: "tool_use", name: "submit_proposals", input: { proposals: [] } },
    ] });
    await expect(getProvider("genai").proposals("synthetic", "2026-01-01", [], [])).resolves.toEqual([]);
    expect(mocks.create.mock.calls[0][0].model).toBe("claude-sonnet-5-5");
  });

  it("sends selected context to the configured provider and validates returned proposals", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    vi.stubEnv("ANTHROPIC_MODEL", "test-model");
    mocks.create.mockResolvedValueOnce({ stop_reason: "tool_use", content: [
      { type: "text", text: "Here are the extracted proposals:" },
      { type: "tool_use", name: "submit_proposals", input: { proposals: [{ kind: "task", action: "create", taskId: null, title: "Follow up", description: "", suggestedOwnerId: "00000000-0000-4000-8000-000000000001" }] } },
    ] });
    const tasks: Task[] = [{ id: "task-1", title: "Existing", description: "", status: "open", ownerId: null, version: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01" }];
    const members = [{ id: "00000000-0000-4000-8000-000000000001", name: "Alex" }];
    const result = await getProvider("genai").proposals("Synthetic meeting", "2026-01-01", tasks, members);
    expect(result).toMatchObject([{ suggestedOwnerId: members[0].id }]);
    expect(mocks.constructor).toHaveBeenCalledWith({ apiKey: "test-key" });
    const request = mocks.create.mock.calls[0][0];
    expect(request.model).toBe("test-model");
    expect(JSON.parse(request.messages[0].content)).toMatchObject({ transcript: "Synthetic meeting", meetingDate: "2026-01-01", tasks, members });
    expect(request.system).toContain("Never include absence reasons");
    expect(request.system).toContain("a period when a person is unavailable, not when they are available");
    expect(request.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(request.system).toContain("Always call submit_proposals exactly once");
    expect(request.tools[0]).toMatchObject({ name: "submit_proposals", input_schema: { type: "object", required: ["proposals"] } });
  });

  it("fails explicitly for missing credentials and invalid structured output", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(() => getProvider("genai")).toThrow("not configured");
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    mocks.create.mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "```json\n[]\n```" }] });
    await expect(getProvider("genai").proposals("synthetic", "2026-01-01", [], [])).rejects.toThrow("expected structured proposals");
    mocks.create.mockResolvedValueOnce({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "submit_proposals", input: { proposals: [{ kind: "availability", person: "Alex", date: "2026-01-01", startTime: null, endTime: null, reason: "private" }] } }] });
    await expect(getProvider("genai").proposals("synthetic", "2026-01-01", [], [])).rejects.toThrow("invalid proposal data");
  });

  it("accepts an empty proposal list and rejects missing, unexpected or truncated tool responses", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const provider = getProvider("genai");
    mocks.create.mockResolvedValueOnce({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "submit_proposals", input: { proposals: [] } }] });
    await expect(provider.proposals("synthetic", "2026-01-01", [], [])).resolves.toEqual([]);
    mocks.create.mockResolvedValueOnce({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "other", input: { proposals: [] } }] });
    await expect(provider.proposals("synthetic", "2026-01-01", [], [])).rejects.toThrow("expected structured proposals");
    mocks.create.mockResolvedValueOnce({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "submit_proposals", input: { proposals: [] } }, { type: "tool_use", name: "submit_proposals", input: { proposals: [] } }] });
    await expect(provider.proposals("synthetic", "2026-01-01", [], [])).rejects.toThrow("expected structured proposals");
    mocks.create.mockResolvedValueOnce({ stop_reason: "max_tokens", content: [] });
    await expect(provider.proposals("synthetic", "2026-01-01", [], [])).rejects.toThrow("output limit");
  });

  it("requests and accepts one multi-day absence range", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const absence = { kind: "availability", person: "Alex", date: "2027-01-04", endDate: "2027-01-10", startTime: null, endTime: null };
    mocks.create.mockResolvedValueOnce({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "submit_proposals", input: { proposals: [absence] } }] });
    await expect(getProvider("genai").proposals("Synthetic week off", "2027-01-01", [], [])).resolves.toEqual([absence]);
    expect(mocks.create.mock.calls[0][0].system).toContain("Return one proposal for each continuous absence, not one per day");
  });

  it("creates reviewable proposals through the transcript API from structured output", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    mocks.create.mockResolvedValueOnce({ stop_reason: "tool_use", content: [
      { type: "text", text: "Here is the result." },
      { type: "tool_use", name: "submit_proposals", input: { proposals: [{ kind: "task", action: "create", taskId: null, title: "Synthetic follow-up", description: "" }] } },
    ] });
    const db = openDatabase(":memory:");
    const app = createApp(db, { timezone: "Europe/Amsterdam" });
    const server = await new Promise<ReturnType<typeof app.listen>>(resolve => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
      const response = await fetch(`${base}/transcripts`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Synthetic transcript", meetingDate: "2026-01-01", mode: "genai" }) });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ proposalCount: 1 });
      const proposals = await (await fetch(`${base}/proposals`)).json();
      expect(proposals).toMatchObject([{ state: "pending", data: { title: "Synthetic follow-up" } }]);
      expect(await (await fetch(`${base}/tasks`)).json()).toEqual([]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      db.close();
    }
  });

  it("sends only selected sources to summary generation and surfaces provider failures", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const sources: Sources = { transcripts: [{ id: "meeting", meetingDate: "2026-01-01", text: "synthetic", mode: "mock", createdAt: "2026-01-01", processingError: null }], activities: [] };
    mocks.create.mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "Reviewed content [meeting]" }] });
    const provider = getProvider("genai");
    expect(await provider.summary(sources, "2026-01-01", "2026-01-14")).toBe("Reviewed content [meeting]");
    expect(JSON.parse(mocks.create.mock.calls[0][0].messages[0].content).sources).toEqual(sources);
    mocks.create.mockRejectedValueOnce(new Error("network error"));
    await expect(provider.summary(sources, "2026-01-01", "2026-01-14")).rejects.toThrow("GenAI request failed");
  });
});
