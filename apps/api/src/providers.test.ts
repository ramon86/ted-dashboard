import { afterEach, describe, expect, it, vi } from "vitest";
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

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("GenAI provider", () => {
  it("sends selected context to the configured provider and validates returned proposals", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    vi.stubEnv("ANTHROPIC_MODEL", "test-model");
    mocks.create.mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify([{ kind: "task", action: "create", taskId: null, title: "Follow up", description: "" }]) }] });
    const tasks: Task[] = [{ id: "task-1", title: "Existing", description: "", status: "open", ownerId: null, version: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01" }];
    const result = await getProvider("genai").proposals("Synthetic meeting", "2026-01-01", tasks);
    expect(result).toHaveLength(1);
    expect(mocks.constructor).toHaveBeenCalledWith({ apiKey: "test-key" });
    const request = mocks.create.mock.calls[0][0];
    expect(request.model).toBe("test-model");
    expect(JSON.parse(request.messages[0].content)).toMatchObject({ transcript: "Synthetic meeting", meetingDate: "2026-01-01", tasks });
    expect(request.system).toContain("Never include absence reasons");
  });

  it("fails explicitly for missing credentials and malformed model output", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(() => getProvider("genai")).toThrow("not configured");
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    mocks.create.mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: "not JSON" }] });
    await expect(getProvider("genai").proposals("synthetic", "2026-01-01", [])).rejects.toThrow("invalid JSON");
    mocks.create.mockResolvedValueOnce({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify([{ kind: "availability", person: "Alex", date: "2026-01-01", startTime: null, endTime: null, reason: "private" }]) }] });
    await expect(getProvider("genai").proposals("synthetic", "2026-01-01", [])).rejects.toThrow("invalid proposal data");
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
