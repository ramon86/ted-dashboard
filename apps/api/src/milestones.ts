import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { milestoneStateSchema, type Milestone } from "@ted/shared";

const sourceSchema = z.object({
  epics: z.array(z.object({
    id: z.number().int(),
    title: z.string().min(1),
    targetDate: z.iso.date().nullable(),
    features: z.array(z.object({
      productBacklogItems: z.array(z.object({
        id: z.number().int(),
        title: z.string().min(1),
        state: milestoneStateSchema,
      })),
    })),
  })),
});

export class MilestoneDataError extends Error {}

export function loadMilestones(path = fileURLToPath(new URL("../../../data/milestones.json", import.meta.url))): Milestone[] {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new MilestoneDataError("Milestone data is missing. Add data/milestones.json as described in the README.");
    }
    throw error;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(contents); }
  catch (error) {
    if (error instanceof SyntaxError) throw new MilestoneDataError("Milestone data is not valid JSON.");
    throw error;
  }
  const result = sourceSchema.safeParse(parsed);
  if (!result.success) throw new MilestoneDataError("Milestone data has an invalid epic, feature, or PBI structure.");
  return result.data.epics.map(epic => {
    const quarter = epic.targetDate
      ? `${epic.targetDate.slice(0, 4)} Q${Math.ceil(Number(epic.targetDate.slice(5, 7)) / 3)}`
      : "No target date";
    return {
      id: String(epic.id),
      title: epic.title,
      quarter,
      items: epic.features.flatMap(feature => feature.productBacklogItems.map(item => ({
        id: String(item.id),
        title: item.title,
        state: item.state,
      }))),
    };
  });
}
