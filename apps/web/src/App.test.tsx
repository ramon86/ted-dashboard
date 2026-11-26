import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Member, Proposal, Task } from "@ted/shared";
import { AbsenceNotice, MilestoneCard, ProposalReview } from "./App";

const alex: Member = { id: "00000000-0000-4000-8000-000000000001", name: "Alex", createdAt: "2026-01-01" };
const sam: Member = { id: "00000000-0000-4000-8000-000000000002", name: "Sam", createdAt: "2026-01-01" };
const task: Task = { id: "task-1", title: "Work", description: "", status: "open", ownerId: sam.id, version: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01" };

function renderProposal(data: Proposal["data"], members: Member[], tasks: Task[] = []) {
  const proposal: Proposal = { id: "proposal", transcriptId: "transcript", data, taskVersion: null, state: "pending", createdAt: "2026-01-01" };
  return renderToStaticMarkup(<ProposalReview proposal={proposal} tasks={tasks} members={members} timezone="UTC" action={vi.fn()} busy={false} />);
}

describe("task proposal owner review", () => {
  it("preselects and identifies the suggested owner for review", () => {
    const html = renderProposal({ kind: "task", action: "update", taskId: task.id, title: "Work", description: "", suggestedOwnerId: alex.id }, [alex, sam], [task]);
    expect(html).toContain("Suggested owner: Alex. Check before approving.");
    expect(html).toContain(`value="${alex.id}" selected=""`);
  });

  it("renders proportional segments in state order and a labeled legend", () => {
    const html = renderToStaticMarkup(<MilestoneCard milestone={{ id: "1", title: "Milestone", quarter: "2026 Q4", items: [
      { id: "10", title: "Done", state: "Closed" },
      { id: "11", title: "In review", state: "Resolved" },
      { id: "12", title: "Started", state: "Active" },
      { id: "13", title: "New", state: "New" },
      { id: "14", title: "New too", state: "New" },
    ] }} />);
    expect(html).toContain('class="state-new" style="width:40%"');
    expect(html).toContain('class="state-active" style="width:20%"');
    expect(html).toContain('class="state-resolved" style="width:20%"');
    expect(html).toContain('class="state-closed" style="width:20%"');
    expect(html.indexOf('class="state-new"')).toBeLessThan(html.indexOf('class="state-active"'));
    expect(html.indexOf('class="state-active"')).toBeLessThan(html.indexOf('class="state-resolved"'));
    expect(html.indexOf('class="state-resolved"')).toBeLessThan(html.indexOf('class="state-closed"'));
    expect(html).toContain('aria-label="Milestone: New: 2, Active: 1, Resolved: 1, Closed: 1"');
    expect(html).toContain("In review · Resolved");
  });

  it("renders one absence approval with inclusive start and end dates", () => {
    const html = renderProposal({ kind: "availability", person: "Alex", date: "2099-12-24", endDate: "2099-12-30", startTime: null, endTime: null }, []);
    expect(html).toContain("Start date");
    expect(html).toContain('value="2099-12-24"');
    expect(html).toContain("End date");
    expect(html).toContain('value="2099-12-30"');
    expect(html.match(/>Approve</g)).toHaveLength(1);
  });

  it("shows a full-day absence range without implying a time was specified", () => {
    const html = renderToStaticMarkup(<AbsenceNotice action={vi.fn()} busy={false} item={{
      id: "absence", person: "Alex", startDate: "2099-12-24", endDate: "2099-12-30",
      startsAt: null, endsAt: "2099-12-30T22:59:59.999Z", timezone: "Europe/Amsterdam", transcriptId: "t",
    }} />);
    const dates = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "medium" });
    expect(html).toContain(`Unavailable ${dates.format(new Date("2099-12-24T00:00:00Z"))} – ${dates.format(new Date("2099-12-30T00:00:00Z"))}`);
    expect(html).not.toContain("23:59");
  });

  it("keeps the existing owner for a legacy proposal with no suggestion", () => {
    const html = renderProposal({ kind: "task", action: "update", taskId: task.id, title: "Work", description: "" }, [alex, sam], [task]);
    expect(html).toContain(`value="${sam.id}" selected=""`);
    expect(html).not.toContain("Suggested owner:");
  });

  it("does not select a removed suggested owner", () => {
    const html = renderProposal({ kind: "task", action: "create", taskId: null, title: "Work", description: "", suggestedOwnerId: alex.id }, [sam]);
    expect(html).toContain("The suggested owner is no longer a team member");
    expect(html).toContain('value="" selected=""');
    expect(html).toContain("disabled=\"\"");
  });
});
