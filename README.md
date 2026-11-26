# TED dashboard

A local prototype for TED's work outside Azure DevOps: tasks, reviewed meeting updates, sprint summaries and quarterly milestones.

## Requirements and setup

- Node.js 24 or newer and npm.
- From the repository root:

```powershell
npm install
Copy-Item .env.example .env
npm run dev
```

Open the local address printed by Vite (normally http://127.0.0.1:5173). The API listens on `127.0.0.1:3001`. Stop both with Ctrl+C. Both ports must be available.

Mock mode works without a key. To use GenAI, set `ANTHROPIC_API_KEY` in the root `.env` file and restart the API. The configured provider is Anthropic. Optionally configure `ANTHROPIC_MODEL`; the default is `claude-sonnet-5-5`. Any value already set in `.env` overrides the default. Transcript processing requires a model that supports tool use. Check your provider account for model availability and pricing. Set `TED_TIMEZONE` to your IANA timezone; it controls meeting-related times, notice expiry, and task activity included in a sprint. Without it, the API uses the machine's timezone. `TED_DB_PATH` may be absolute or relative to the repository root.

```powershell
npm test
npm run build
```

## How to use

1. **Team members and tasks:** Add team members, then create, edit, close and reopen work tracked outside Azure DevOps. Use **Open** on the homepage to edit a specific task. Every new or updated task requires an owner. Tasks from older databases remain unassigned until edited; assign an owner before closing or reopening them. Member names can be edited without changing their task assignments; reassign all their tasks before removing a member.
2. **Meeting review:** Paste a Teams Facilitator transcript, enter its meeting date, and select mock or GenAI processing. GenAI can suggest a task owner when the transcript clearly identifies a team member. Check or change the suggested owner and approve or reject each proposal individually. Existing task proposals retain their current owner when no suggestion is made. Absences have inclusive start and end dates, with optional times on the first and last day. A continuous multi-day absence is one approval and one dashboard entry. Consecutive full-day absences for the same person in one meeting are combined, including existing pending proposals and notices on database migration. Separate meetings, date gaps and partial-day absences remain distinct. No end time means the end of the last day. Notices disappear after the range expires.
3. **Sprint summaries:** Choose inclusive sprint dates and preview the transcripts and task events that will be used. Generate a draft in mock or GenAI mode, review and edit it, then publish. Summaries, task descriptions and transcripts support Markdown; the summary editor includes a live preview, and original transcript text can be viewed separately. Embedded HTML is not rendered and images are shown as alt text. A changed source set requires a new preview. The dashboard displays the latest published summary.
4. **Quarterly milestones:** Copy an Azure DevOps export to the Git-ignored `data/milestones.json`. Each epic is a milestone; PBIs under its features are combined into one list. The quarter comes from the epic's target date, when present. The horizontal bar shows proportional PBI counts in state order: New (gray), Active (blue), Resolved (purple), Closed (green), with a labeled count legend. Other PBI states are rejected explicitly. A milestone without PBIs shows “No linked PBIs.” Replace the file to update the snapshot; it is read again when the dashboard refreshes.

Mock transcript proposals and summaries are **synthetic examples**, not an analysis of the supplied text. Milestones come from the local JSON snapshot, not a live connection. There is no live Teams or Azure DevOps connection and no PBIs are changed. Live GenAI processing requires explicit selection and submission; a failed request never silently switches to mock mode.

If transcript processing fails, the transcript remains in meeting history with the error. To try again, open its original text, copy it into a new submission, and process it again; this creates a separate history entry.

Tasks, absence notices, pending review proposals, saved transcripts and draft or published summaries can be permanently deleted after confirmation. Use **Delete** beside an absence on the dashboard to remove its entire range; its transcript and review history remain. Deleting a task also deletes its activity and proposals targeting it. Deleting a transcript also deletes its proposals and absence notices, but leaves tasks created or changed from it. Deleting a proposal or summary leaves its other records intact. Existing transcripts and summaries can still mention deleted items, and summaries retain their historical source IDs.

## Privacy and limitations

- The local SQLite database retains complete transcripts, including personal or sensitive information, as well as team members, proposals, review states, task activity, absence notices and summaries. The imported milestone snapshot is stored separately in `data/milestones.json`. The data directory, database and `.env` are ignored by Git. Set `TED_DB_PATH` if another location is preferred.
- Selecting GenAI and submitting sends the selected transcript, current task details, and team member names and IDs, or the selected sprint transcripts and task activity, to the configured external provider. This may incur charges. The API key remains on the backend, never in the browser. Consult your team's policies and obtain appropriate permission before processing meeting content.
- Absence proposals are structured without an absence-reason field. The model is also instructed to omit personal and medical details from summaries, but model output is not guaranteed to do so. Review and edit all generated content before approval or publication.
- To remove all local data, stop the application and delete the configured SQLite database, its `-wal` and `-shm` sidecar files if present, and `data/milestones.json`. Deleting individual records or the database does not delete information already sent to a provider; consult that provider's data policy.
- This is a single-user local prototype without authentication, authorization, backups or multi-user synchronization. It is not suitable for exposure on a network or use as a production team deployment. A future shared deployment needs an explicit security and data-retention design.

## Repository structure

- `apps/web`: React, TypeScript and Vite dashboard.
- `apps/api`: Node.js API, SQLite storage, processing providers and milestone snapshot import.
- `packages/shared`: shared domain types, input validation and milestone calculation.

The API uses the SQLite module built into Node.js and initializes its schema when a database is first opened. The provider boundary allows a future Teams or Azure DevOps integration without treating the current snapshot as live.
