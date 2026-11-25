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

Mock mode works without a key. To use GenAI, set `ANTHROPIC_API_KEY` in the root `.env` file and restart the API. The configured provider is Anthropic. Optionally configure `ANTHROPIC_MODEL`; the example defaults to `claude-sonnet-4-5`. Check your provider account for model availability and pricing. Set `TED_TIMEZONE` to your IANA timezone; it controls meeting-related times, notice expiry, and task activity included in a sprint. Without it, the API uses the machine's timezone. `TED_DB_PATH` may be absolute or relative to the repository root.

```powershell
npm test
npm run build
```

## How to use

1. **Team members and tasks:** Add team members, then create, edit, close and reopen work tracked outside Azure DevOps. Every new or updated task requires an owner. Tasks from older databases remain unassigned until edited; assign an owner before closing or reopening them. Member names can be edited without changing their task assignments; reassign all their tasks before removing a member.
2. **Meeting review:** Paste a Teams Facilitator transcript, enter its meeting date, and select mock or GenAI processing. Approve or reject each proposal individually and select an owner when approving a task. Availability notices include only a person, date and time; check the fields before approving. An unspecified end defaults to the end of the selected day. Notices disappear after expiry.
3. **Sprint summaries:** Choose inclusive sprint dates and preview the transcripts and task events that will be used. Generate a draft in mock or GenAI mode, review and edit it, then publish. Summaries, task descriptions and transcripts support Markdown; the summary editor includes a live preview, and original transcript text can be viewed separately. Embedded HTML is not rendered and images are shown as alt text. A changed source set requires a new preview. The dashboard displays the latest published summary.
4. **Quarterly milestones:** Synthetic Azure DevOps work items demonstrate progress as completed items divided by all linked items. No items is shown as “No linked work items.”

Mock transcript proposals and summaries are **synthetic examples**, not an analysis of the supplied text. Milestones and their linked work items are also mock data. There is no live Teams or Azure DevOps connection and no PBIs are changed. Live GenAI processing requires explicit selection and submission; a failed request never silently switches to mock mode.

## Privacy and limitations

- The local SQLite database retains complete transcripts, including personal or sensitive information, as well as team members, proposals, review states, task activity, availability and summaries. The database and `.env` are ignored by Git. Set `TED_DB_PATH` if another location is preferred.
- Selecting GenAI and submitting sends the selected transcript and current task details, or the selected sprint transcripts and task activity, to the configured external provider. This may incur charges. The API key remains on the backend, never in the browser. Consult your team's policies and obtain appropriate permission before processing meeting content.
- Availability proposals are structured without an absence-reason field. The model is also instructed to omit personal and medical details from summaries, but model output is not guaranteed to do so. Review and edit all generated content before approval or publication.
- To remove all local data, stop the application and delete the configured SQLite database and its `-wal` and `-shm` sidecar files if present. This removes all tasks, history and summaries. Deleting the database does not delete information already sent to a provider; consult that provider's data policy.
- This is a single-user local prototype without authentication, authorization, backups or multi-user synchronization. It is not suitable for exposure on a network or use as a production team deployment. A future shared deployment needs an explicit security and data-retention design.

## Repository structure

- `apps/web`: React, TypeScript and Vite dashboard.
- `apps/api`: Node.js API, SQLite storage, processing providers and mock Azure DevOps data.
- `packages/shared`: shared domain types, input validation and milestone calculation.

The API uses the SQLite module built into Node.js and initializes its schema when a database is first opened. The provider boundary allows a future Teams or Azure DevOps integration without treating the current sample data as live.
