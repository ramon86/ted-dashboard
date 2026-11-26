import { DateTime } from "luxon";
import type { AvailabilityProposal } from "@ted/shared";

type AbsenceRecord = { id: string; transcriptId: string; data: AvailabilityProposal };

export function mergeFullDayAbsences(records: AbsenceRecord[]) {
  const groups: (Omit<AbsenceRecord, "data"> & { data: AvailabilityProposal & { endDate: string }; mergedIds: string[] })[] = [];
  for (const record of [...records].sort((a, b) => a.data.date.localeCompare(b.data.date))) {
    const data = { ...record.data, endDate: record.data.endDate ?? record.data.date };
    const start = DateTime.fromISO(data.date, { zone: "UTC" });
    const end = DateTime.fromISO(data.endDate, { zone: "UTC" });
    if (start.toISODate() !== data.date || end.toISODate() !== data.endDate || end < start) {
      throw new Error("Cannot combine absences with an invalid date range.");
    }
    const previous = groups.find(group =>
      group.transcriptId === record.transcriptId && group.data.person === data.person &&
      group.data.startTime === null && group.data.endTime === null &&
      data.startTime === null && data.endTime === null &&
      DateTime.fromISO(group.data.endDate, { zone: "UTC" }).plus({ days: 1 }).toMillis() >= start.toMillis(),
    );
    if (previous) {
      previous.data.endDate = previous.data.endDate > data.endDate ? previous.data.endDate : data.endDate;
      previous.mergedIds.push(record.id);
    } else {
      groups.push({ ...record, data, mergedIds: [] });
    }
  }
  return groups;
}
