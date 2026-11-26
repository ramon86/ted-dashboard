import { z } from "zod";

export const modeSchema = z.enum(["mock", "genai"]);
export type Mode = z.infer<typeof modeSchema>;
export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const memberInputSchema = z.object({ name: z.string().trim().min(1).max(100) }).strict();
export type Member = { id: string; name: string; createdAt: string };
export const taskInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4000),
  status: z.enum(["open", "closed"]),
  ownerId: z.string().uuid(),
}).strict();
export type TaskInput = z.infer<typeof taskInputSchema>;
export type Task = Omit<TaskInput, "ownerId"> & { ownerId: string | null; id: string; version: number; createdAt: string; updatedAt: string };
export const taskProposalSchema = z.object({
  kind: z.literal("task"),
  action: z.enum(["create", "update", "close"]),
  taskId: z.string().nullable(),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4000),
  suggestedOwnerId: z.string().uuid().nullable().optional(),
}).strict();
export const availabilityProposalSchema = z.object({
  kind: z.literal("availability"),
  person: z.string().trim().min(1).max(100),
  date: dateSchema,
  endDate: dateSchema.optional(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
}).strict();
export const proposalDataSchema = z.discriminatedUnion("kind", [taskProposalSchema, availabilityProposalSchema]);
export type AvailabilityProposal = z.infer<typeof availabilityProposalSchema>;
export type ProposalData = z.infer<typeof proposalDataSchema>;
export type Proposal = { id: string; transcriptId: string; data: ProposalData; taskVersion: number | null; state: "pending" | "approved" | "rejected"; createdAt: string };
export type Transcript = { id: string; meetingDate: string; text: string; mode: Mode; createdAt: string; processingError: string | null };
export type Availability = { id: string; person: string; startDate: string; endDate: string; startsAt: string | null; endsAt: string; timezone: string; transcriptId: string };
export function visibleAvailability(items: Availability[], now: number): Availability[] {
  return items.filter(item => Date.parse(item.endsAt) >= now);
}
export type Activity = { id: string; taskId: string; occurredAt: string; action: string; title: string; description: string; status: string; ownerName: string | null };
export type Sources = { transcripts: Transcript[]; activities: Activity[] };
export type SprintSummary = { id: string; startDate: string; endDate: string; mode: Mode; content: string; sourceTranscriptIds: string[]; sourceActivityIds: string[]; state: "draft" | "published"; createdAt: string; updatedAt: string };
export const milestoneStates = ["New", "Active", "Resolved", "Closed"] as const;
export const milestoneStateSchema = z.enum(milestoneStates);
export type MilestoneState = z.infer<typeof milestoneStateSchema>;
export type Milestone = { id: string; title: string; quarter: string; items: { id: string; title: string; state: MilestoneState }[] };
export function milestoneProgress(milestone: Milestone) {
  const total = milestone.items.length;
  return {
    total,
    segments: milestoneStates.map(state => {
      const count = milestone.items.filter(item => item.state === state).length;
      return { state, count, percent: total ? count * 100 / total : 0 };
    }),
  };
}
