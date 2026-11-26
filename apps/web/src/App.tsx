import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { milestoneProgress, visibleAvailability } from "@ted/shared";
import type { Activity, Availability, Member, Milestone, Mode, Proposal, Sources, SprintSummary, Task, TaskInput, Transcript } from "@ted/shared";
import { Markdown } from "./Markdown";
import teamLogo from "./ted-logo.jpg";

type Tab = "overview" | "tasks" | "members" | "meetings" | "sprints";
type Data = { tasks: Task[]; members: Member[]; transcripts: Transcript[]; proposals: Proposal[]; availability: Availability[]; milestones: Milestone[]; milestoneError: string | null; summaries: SprintSummary[]; timezone: string };
const emptyData: Data = { tasks: [], members: [], transcripts: [], proposals: [], availability: [], milestones: [], milestoneError: null, summaries: [], timezone: "UTC" };

async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const result: unknown = await response.json();
  if (!response.ok) {
    const message = typeof result === "object" && result !== null && "error" in result && typeof result.error === "string" ? result.error : `Request failed (${response.status}).`;
    throw new Error(message);
  }
  return result as T;
}

function dayInZone(zone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}
function formatTime(value: string, zone: string): string {
  return new Intl.DateTimeFormat(undefined, { timeZone: zone, dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}
function ModeSelect({ value, onChange }: { value: Mode; onChange: (value: Mode) => void }) {
  return <label>Processing mode<select value={value} onChange={event => onChange(event.target.value as Mode)}>
    <option value="mock">Mock - synthetic example</option><option value="genai">GenAI - external AI</option>
  </select></label>;
}
function modeLabel(mode: Mode): string { return mode === "genai" ? "GenAI" : "Mock"; }
function Disclosure({ mode, kind }: { mode: Mode; kind: "transcript" | "summary" }) {
  return mode === "genai"
    ? <p className="notice warning">Submitting sends {kind === "transcript" ? "the transcript, current task details, and team member names and IDs" : "the selected transcripts and task activity"} to an external GenAI provider. This may incur charges. Check for sensitive information first.</p>
    : <p className="notice">Mock mode generates synthetic examples. It does not interpret your {kind === "transcript" ? "transcript" : "sources"}.</p>;
}
function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`card ${className}`}>{children}</section>;
}

export function App() {
  const [data, setData] = useState<Data>(emptyData);
  const [tab, setTab] = useState<Tab>("overview");
  const [openedTaskId, setOpenedTaskId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    const [tasks, members, transcripts, proposals, availability, milestoneResult, summaries, config] = await Promise.all([
      request<Task[]>("/tasks"), request<Member[]>("/members"), request<Transcript[]>("/transcripts"), request<Proposal[]>("/proposals"),
      request<Availability[]>("/availability"), request<Milestone[]>("/milestones").then(milestones => ({ milestones, error: null })).catch(error => ({ milestones: [] as Milestone[], error: error instanceof Error ? error.message : "Could not load milestones." })), request<SprintSummary[]>("/summaries"),
      request<{ timezone: string }>("/config"),
    ]);
    setData({ tasks, members, transcripts, proposals, availability, milestones: milestoneResult.milestones, milestoneError: milestoneResult.error, summaries, timezone: config.timezone });
  }, []);
  useEffect(() => { refresh().catch(e => setError(e instanceof Error ? e.message : "Could not load dashboard.")).finally(() => setLoading(false)); }, [refresh]);
  async function action(fn: () => Promise<unknown>, success: string): Promise<boolean> {
    setError(""); setNotice(""); setBusy(true);
    try { await fn(); await refresh(); setNotice(success); return true; }
    catch (e) {
      setError(e instanceof Error ? e.message : "Request failed.");
      try { await refresh(); } catch { setError(previous => `${previous} Dashboard refresh also failed.`); }
      return false;
    } finally { setBusy(false); }
  }
  const pending = data.proposals.filter(p => p.state === "pending").length;
  const open = data.tasks.filter(t => t.status === "open").length;
  function navigate(next: Tab) { setOpenedTaskId(null); setTab(next); }
  function openTask(id: string) { setOpenedTaskId(id); setTab("tasks"); }
  const headings: Record<Tab, [string, string]> = {
    overview: ["Your team's work, in one place.", "A little clarity for everything outside the backlog."],
    tasks: ["Team tasks", "The work you're tracking outside Azure DevOps."],
    members: ["Team members", "Manage the people who own team tasks."],
    meetings: ["Meeting review", "Turn conversations into useful, reviewed updates."],
    sprints: ["Sprint summaries", "Look back at the work and conversations that shaped your sprint."],
  };
  return <div className="shell">
    <aside className="sidebar">
      <div className="brand"><img className="brand-mark" src={teamLogo} alt="" /><div><strong>TED</strong><span>team dashboard</span></div></div>
      <div className="nav-label">WORKSPACE</div>
      <nav aria-label="Main navigation">
        {([["overview", "◫", "Overview"], ["tasks", "✓", "Team tasks"], ["members", "♙", "Team members"], ["meetings", "▤", "Meeting review"], ["sprints", "◷", "Sprint summaries"]] as const).map(([id, icon, label]) =>
          <button key={id} className={tab === id ? "nav-item active" : "nav-item"} onClick={() => navigate(id)} aria-current={tab === id ? "page" : undefined}>
            <span className="nav-icon" aria-hidden="true">{icon}</span>{label}{id === "meetings" && pending > 0 && <span className="nav-count">{pending}</span>}
          </button>)}
      </nav>
      <div className="sidebar-foot"><span className="status-dot" /> Local workspace <small>Data stays on this device unless you choose GenAI.</small></div>
    </aside>
    <main>
      <header className="topbar"><span>TED <span className="separator">/</span> {tab === "overview" ? "Overview" : headings[tab][0]}</span><span className="top-pill">● &nbsp; Local prototype</span></header>
      <div className="content">
        <div className="page-heading"><div><p className="eyebrow">YOUR TEAM SPACE</p><h1>{headings[tab][0]}</h1><p className="subtitle">{headings[tab][1]}</p></div><div className="date-badge">{dayInZone(data.timezone)} <span>{data.timezone}</span></div></div>
        {error && <div role="alert" className="alert error">{error}<button onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
        {notice && <div role="status" className="alert success">{notice}<button onClick={() => setNotice("")} aria-label="Dismiss message">×</button></div>}
        {loading ? <Card>Loading dashboard…</Card> : <>
          {tab === "overview" && <Overview data={data} open={open} pending={pending} navigate={navigate} openTask={openTask} action={action} busy={busy} />}
          {tab === "tasks" && <Tasks tasks={data.tasks} members={data.members} action={action} busy={busy} navigate={navigate} initialTaskId={openedTaskId} />}
          {tab === "members" && <Members members={data.members} tasks={data.tasks} action={action} busy={busy} />}
          {tab === "meetings" && <Meetings data={data} action={action} busy={busy} />}
          {tab === "sprints" && <Sprints data={data} action={action} busy={busy} reportError={setError} />}
        </>}
      </div>
    </main>
  </div>;
}

function Overview({ data, open, pending, navigate, openTask, action, busy }: { data: Data; open: number; pending: number; navigate: (tab: Tab) => void; openTask: (id: string) => void; action: Action; busy: boolean }) {
  const [clock, setClock] = useState(Date.now);
  const availability = visibleAvailability(data.availability, clock);
  useEffect(() => {
    const next = Math.min(...availability.map(item => Date.parse(item.endsAt)));
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setClock(Date.now()), Math.min(Math.max(1, next - Date.now() + 1), 2147483647));
    return () => window.clearTimeout(timer);
  }, [availability, clock]);
  const published = data.summaries.filter(item => item.state === "published");
  return <>
    <div className="stats">
      <button className="stat" onClick={() => navigate("tasks")}><span className="stat-icon mint">✓</span><span><small>OPEN TASKS</small><strong>{open}</strong><em>Across the team</em></span><b>↗</b></button>
      <button className="stat" onClick={() => navigate("meetings")}><span className="stat-icon peach">▤</span><span><small>NEEDS REVIEW</small><strong>{pending}</strong><em>Meeting proposals</em></span><b>↗</b></button>
      <div className="stat"><span className="stat-icon lavender">◷</span><span><small>ABSENCE NOTICES</small><strong>{availability.length}</strong><em>Current & upcoming</em></span></div>
    </div>
    <div className="grid overview-grid">
      <Card><div className="section-head"><div><p className="eyebrow">KEEP MOVING</p><h2>Open team tasks</h2></div><button className="text-button" onClick={() => navigate("tasks")}>View all →</button></div>
        {data.tasks.filter(t => t.status === "open").slice(0, 5).map(task => <div className="simple-row" key={task.id}><span className="check-circle" /><div className="grow"><strong>{task.title}</strong><small>Owner: {ownerName(task.ownerId, data.members)}</small>{task.description && <Markdown text={task.description} />}</div><button className="secondary small" aria-label={`Open task ${task.title}`} onClick={() => openTask(task.id)}>Open</button></div>)}
        {!open && <Empty text="No open tasks yet. Add one to get started." />}
      </Card>
      <Card><div className="section-head"><div><p className="eyebrow">GOOD TO KNOW</p><h2>Team absences</h2></div><span className="round-icon">◷</span></div>
        {availability.map(item => <AbsenceNotice key={item.id} item={item} action={action} busy={busy} />)}
        {!availability.length && <Empty text="No current or upcoming absences recorded." />}
      </Card>
    </div>
    <div className="section-title"><div><p className="eyebrow">THE BIGGER PICTURE</p><h2>Quarterly milestones</h2></div><span className="tag purple">IMPORTED SNAPSHOT</span></div>
    {data.milestoneError ? <p className="alert error" role="alert">{data.milestoneError}</p> : !data.milestones.length && <Empty text="No milestones in the imported snapshot." />}
    <div className="milestone-grid">{data.milestones.map(milestone => <MilestoneCard key={milestone.id} milestone={milestone} />)}</div>
    <Card className="summary-preview"><div className="section-head"><div><p className="eyebrow">LOOKING BACK</p><h2>Latest sprint summary</h2></div><button className="text-button" onClick={() => navigate("sprints")}>View summaries →</button></div>
      {published.length ? <><div className="meta">{published[0].startDate} – {published[0].endDate} · {modeLabel(published[0].mode)}</div><Markdown text={published[0].content} /></> : <Empty text="No published sprint summary yet." />}
    </Card>
  </>;
}

export function MilestoneCard({ milestone }: { milestone: Milestone }) {
  const { total, segments } = milestoneProgress(milestone);
  return <Card><div className="milestone-top"><span className="tag purple">{milestone.quarter}</span><span className="round-icon">↗</span></div><h3>{milestone.title}</h3>
    {!total ? <p className="muted">No linked PBIs</p> : <><div className="progress-label"><span>PBI states</span><strong>{total} PBIs</strong></div><div className="progress" role="img" aria-label={`${milestone.title}: ${segments.map(segment => `${segment.state}: ${segment.count}`).join(", ")}`}>
      {segments.filter(segment => segment.count > 0).map(segment => <span key={segment.state} className={`state-${segment.state.toLowerCase()}`} style={{ width: `${segment.percent}%` }} title={`${segment.state}: ${segment.count} (${segment.percent.toFixed(1)}%)`} />)}
    </div><ul className="state-legend">{segments.map(segment => <li key={segment.state}><span className={`state-swatch state-${segment.state.toLowerCase()}`} aria-hidden="true" />{segment.state}: {segment.count}</li>)}</ul></>}
    <details><summary>Linked PBIs</summary>{milestone.items.map(item => <p className="muted" key={item.id}>{item.state === "Closed" ? "✓" : "○"} {item.id} · {item.title} · {item.state}</p>)}</details>
  </Card>;
}
export function AbsenceNotice({ item, action, busy }: { item: Availability; action: Action; busy: boolean }) {
  const formatDate = (date: string) => new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "medium" }).format(new Date(`${date}T00:00:00Z`));
  const lastTime = new Intl.DateTimeFormat("en-GB", { timeZone: item.timezone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(item.endsAt));
  const start = item.startsAt ? formatTime(item.startsAt, item.timezone) : formatDate(item.startDate);
  const end = lastTime === "23:59:59" ? formatDate(item.endDate) : formatTime(item.endsAt, item.timezone);
  const remove = () => {
    if (!window.confirm(`Permanently delete the absence for ${item.person} (${item.startDate} to ${item.endDate})? The transcript and review history will remain.`)) return;
    void action(() => request(`/availability/${item.id}`, "DELETE"), "Absence deleted.");
  };
  return <div className="availability-row"><span className="avatar">{item.person.slice(0, 1).toUpperCase()}</span><div className="grow"><strong>{item.person}</strong><small>Unavailable {start}{start !== end && ` – ${end}`}</small><small>{item.timezone}</small></div><button className="text-button" disabled={busy} aria-label={`Delete absence for ${item.person} ${item.startDate} to ${item.endDate}`} onClick={remove}>Delete</button></div>;
}
function Empty({ text }: { text: string }) { return <p className="empty">{text}</p>; }

type Action = (fn: () => Promise<unknown>, success: string) => Promise<boolean>;
function ownerName(id: string | null, members: Member[]): string {
  return members.find(member => member.id === id)?.name ?? "Unassigned";
}
function OwnerSelect({ members, value, onChange }: { members: Member[]; value: string; onChange: (value: string) => void }) {
  return <label>Owner<select required value={value} onChange={event => onChange(event.target.value)}><option value="">Select a team member</option>{members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>;
}
function Tasks({ tasks, members, action, busy, navigate, initialTaskId }: { tasks: Task[]; members: Member[]; action: Action; busy: boolean; navigate: (tab: Tab) => void; initialTaskId: string | null }) {
  const initialTask = tasks.find(task => task.id === initialTaskId);
  const [title, setTitle] = useState(initialTask?.title ?? "");
  const [description, setDescription] = useState(initialTask?.description ?? "");
  const [ownerId, setOwnerId] = useState(initialTask?.ownerId ?? "");
  const [editing, setEditing] = useState<Task | null>(initialTask ?? null);
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (initialTaskId !== null) titleRef.current?.focus(); }, [initialTaskId]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const input: TaskInput = { title, description, status: editing?.status ?? "open", ownerId };
    const ok = await action(() => editing ? request(`/tasks/${editing.id}`, "PUT", { ...input, version: editing.version }) : request("/tasks", "POST", input), editing ? "Task updated." : "Task created.");
    if (ok) { setTitle(""); setDescription(""); setOwnerId(""); setEditing(null); }
  }

  function edit(task: Task) { setEditing(task); setTitle(task.title); setDescription(task.description); setOwnerId(task.ownerId ?? ""); }
  async function toggle(task: Task) {
    if (!task.ownerId) return;
    await action(() => request(`/tasks/${task.id}`, "PUT", { title: task.title, description: task.description, ownerId: task.ownerId, status: task.status === "open" ? "closed" : "open", version: task.version }), task.status === "open" ? "Task closed." : "Task reopened.");
  }
  async function remove(task: Task) {
    if (!window.confirm(`Permanently delete "${task.title}"? Its task activity and review proposals targeting it will also be deleted. Transcripts and summaries may still mention it.`)) return;
    const ok = await action(() => request(`/tasks/${task.id}`, "DELETE"), "Task deleted.");
    if (ok && editing?.id === task.id) { setTitle(""); setDescription(""); setOwnerId(""); setEditing(null); }
  }
  return <div className="grid task-grid">
    <Card><div className="section-head"><div><p className="eyebrow">YOUR WORK</p><h2>Tasks</h2></div><span className="tag">{tasks.filter(t => t.status === "open").length} open</span></div>
      {!tasks.length && <Empty text="No tasks yet. Add a task to get started." />}
      {(["open", "closed"] as const).map(status => <div key={status}>{tasks.some(t => t.status === status) && <h3 className="list-heading">{status === "open" ? "Open" : "Closed"}</h3>}
        {tasks.filter(t => t.status === status).map(task => <div className="task-row" key={task.id}><span className={status === "closed" ? "check-circle checked" : "check-circle"}>{status === "closed" ? "✓" : ""}</span><div className="grow"><strong>{task.title}</strong><small>Owner: {ownerName(task.ownerId, members)}{!task.ownerId && " — edit to assign an owner"}</small>{task.description && <Markdown text={task.description} />}</div><div className="row-actions"><button className="text-button" disabled={busy} onClick={() => edit(task)}>Edit</button><button className="text-button" disabled={busy || !task.ownerId} onClick={() => void toggle(task)}>{status === "open" ? "Close" : "Reopen"}</button><button className="text-button" disabled={busy} aria-label={`Delete task ${task.title}`} onClick={() => void remove(task)}>Delete</button></div></div>)}
      </div>)}
    </Card>
    <Card><p className="eyebrow">ADD THE DETAILS</p><h2>{editing ? "Edit task" : "New task"}</h2>{!members.length && <p className="notice">Add a <button className="text-button" onClick={() => navigate("members")}>team member</button> before assigning a task.</p>}<form onSubmit={submit}><label>Title<input ref={titleRef} required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} placeholder="What needs to be done?" /></label><label>Description <span className="optional">optional</span><textarea maxLength={4000} value={description} onChange={e => setDescription(e.target.value)} placeholder="Add a little context..." /></label><OwnerSelect members={members} value={ownerId} onChange={setOwnerId} /><div className="button-row"><button className="primary" disabled={busy || !members.length}>{editing ? "Save changes" : "Add task"} <span>→</span></button>{editing && <button type="button" className="secondary" onClick={() => { setEditing(null); setTitle(""); setDescription(""); setOwnerId(""); }}>Cancel</button>}</div></form></Card>
  </div>;
}

function Members({ members, tasks, action, busy }: { members: Member[]; tasks: Task[]; action: Action; busy: boolean }) {
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<Member | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const ok = await action(() => editing ? request(`/members/${editing.id}`, "PUT", { name }) : request("/members", "POST", { name }), editing ? "Team member updated." : "Team member added.");
    if (ok) { setName(""); setEditing(null); }
  }
  async function remove(member: Member) {
    if (!window.confirm(`Remove ${member.name} from the team?`)) return;
    const ok = await action(() => request(`/members/${member.id}`, "DELETE"), "Team member removed.");
    if (ok && editing?.id === member.id) { setName(""); setEditing(null); }
  }
  return <div className="grid task-grid">
    <Card><div className="section-head"><div><p className="eyebrow">YOUR TEAM</p><h2>Team members</h2></div><span className="tag">{members.length} members</span></div>
      {!members.length && <Empty text="No team members yet. Add someone to assign tasks." />}
      {members.map(member => {
        const assigned = tasks.filter(task => task.ownerId === member.id);
        return <div className="task-row" key={member.id}><div className="grow"><strong>{member.name}</strong><small>{assigned.length} assigned tasks ({assigned.filter(task => task.status === "open").length} open)</small>{assigned.length > 0 && <small>Reassign all tasks before removing this member.</small>}</div><div className="row-actions"><button className="text-button" disabled={busy} onClick={() => { setEditing(member); setName(member.name); }}>Edit</button><button className="text-button" disabled={busy || assigned.length > 0} onClick={() => void remove(member)}>Remove</button></div></div>;
      })}
    </Card>
    <Card><p className="eyebrow">TEAM DETAILS</p><h2>{editing ? "Edit team member" : "Add team member"}</h2><form onSubmit={submit}><label>Name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder="Team member name" /></label><div className="button-row"><button className="primary" disabled={busy}>{editing ? "Save changes" : "Add member"}</button>{editing && <button type="button" className="secondary" onClick={() => { setEditing(null); setName(""); }}>Cancel</button>}</div></form></Card>
  </div>;
}

  function Meetings({ data, action, busy }: { data: Data; action: Action; busy: boolean }) {
    const [text, setText] = useState("");
    const [date, setDate] = useState("");
    const [mode, setMode] = useState<Mode>("mock");
    useEffect(() => { setDate(previous => previous || dayInZone(data.timezone)); }, [data.timezone]);
    async function submit(event: FormEvent) {
      event.preventDefault();
      const ok = await action(() => request("/transcripts", "POST", { text, meetingDate: date, mode }), "Transcript saved. Review the proposals below.");
      if (ok) setText("");
    }
    async function removeTranscript(item: Transcript) {
      if (!window.confirm(`Permanently delete the transcript for ${item.meetingDate}? Its review proposals and absence notices will also be deleted. Tasks and summaries remain and may contain information from it.`)) return;
      await action(() => request(`/transcripts/${item.id}`, "DELETE"), "Transcript deleted.");
    }
    const pending = data.proposals.filter(item => item.state === "pending");
    return <>
      <div className="grid meeting-grid">
        <Card><p className="eyebrow">CAPTURE THE CONVERSATION</p><h2>Add a meeting transcript</h2><p className="muted">Paste a Teams Facilitator transcript and choose how to process it.</p>
          <form onSubmit={submit}><label>Meeting date<input type="date" required value={date} onChange={event => setDate(event.target.value)} /></label>
            <label>Transcript<textarea required maxLength={500000} rows={8} value={text} onChange={event => setText(event.target.value)} placeholder="Paste transcript text here..." /></label>
            <ModeSelect value={mode} onChange={setMode} /><Disclosure mode={mode} kind="transcript" />
            <p className="privacy-note">The complete transcript is retained in the local database, including any personal details.</p>
            {mode === "genai" && <details><summary>Current task context sent to GenAI ({data.tasks.length})</summary>{data.tasks.map(task => <div className="muted" key={task.id}><p>{task.id} · {task.status} · {task.title} · owner ID: {task.ownerId ?? "unassigned"}</p>{task.description && <Markdown text={task.description} />}</div>)}</details>}
            {mode === "genai" && <details><summary>Team members sent to GenAI ({data.members.length})</summary>{data.members.map(member => <p className="muted" key={member.id}>{member.name} · {member.id}</p>)}</details>}
            <button className="primary" disabled={busy}>Save and process <span>→</span></button>
          </form>
        </Card>
        <Card><div className="section-head"><div><p className="eyebrow">YOUR REVIEW QUEUE</p><h2>Proposed updates</h2></div><span className="tag">{pending.length} pending</span></div>
          {!pending.length && <Empty text="Nothing to review. Proposals from a meeting will appear here." />}
          {pending.map(proposal => <ProposalReview key={proposal.id} proposal={proposal} tasks={data.tasks} members={data.members} timezone={data.timezone} action={action} busy={busy} />)}
        </Card>
      </div>
      <Card className="history"><p className="eyebrow">MEETING HISTORY</p><h2>Saved transcripts</h2><p className="muted">Raw transcripts are stored locally. Processing failures are retained here.</p>
        {!data.transcripts.length && <Empty text="No transcripts saved yet." />}
        {data.transcripts.map(item => <details className="history-item" key={item.id}><summary>{item.meetingDate} · {modeLabel(item.mode)} · {item.id.slice(0, 8)} {item.processingError ? "· Processing failed" : ""}</summary>
          {item.processingError && <p className="error-text">{item.processingError}</p>}
          <Markdown text={item.text} />
          <details><summary>View original transcript text</summary><p className="preserve">{item.text}</p></details>
          <p className="muted">Review history: {data.proposals.filter(p => p.transcriptId === item.id).map(p => `${p.data.kind === "availability" ? "absence" : "task"}: ${p.state}`).join(", ") || "No proposals"}</p>
          <button className="secondary small" disabled={busy} aria-label={`Delete transcript ${item.meetingDate} ${item.id.slice(0, 8)}`} onClick={() => void removeTranscript(item)}>Delete transcript</button>
        </details>)}
      </Card>
    </>;
  }

  export function ProposalReview({ proposal, tasks, members, timezone, action, busy }: { proposal: Proposal; tasks: Task[]; members: Member[]; timezone: string; action: Action; busy: boolean }) {
    const initial = proposal.data.kind === "availability" ? proposal.data : null;
    const taskId = proposal.data.kind === "task" ? proposal.data.taskId : null;
    const target = tasks.find(task => task.id === taskId);
    const suggestedOwnerId = proposal.data.kind === "task" ? proposal.data.suggestedOwnerId : null;
    const suggestedOwner = members.find(member => member.id === suggestedOwnerId);
    const [ownerId, setOwnerId] = useState(suggestedOwner?.id ?? target?.ownerId ?? "");
    const validOwner = members.some(member => member.id === ownerId);
    const [person, setPerson] = useState(initial?.person ?? "");
    const [date, setDate] = useState(initial?.date ?? "");
    const [endDate, setEndDate] = useState(initial?.endDate ?? initial?.date ?? "");
    const [startTime, setStartTime] = useState(initial?.startTime ?? "");
    const [endTime, setEndTime] = useState(initial?.endTime ?? "");
    const review = (decision: "approve" | "reject") => {
      const availability = initial && decision === "approve" ? { kind: "availability", person, date, endDate, startTime: startTime || null, endTime: endTime || null } : undefined;
      return action(() => request(`/proposals/${proposal.id}/review`, "POST", { decision, ...(availability ? { availability } : {}), ...(proposal.data.kind === "task" && decision === "approve" ? { ownerId } : {}) }), decision === "approve" ? "Proposal approved." : "Proposal rejected.");
    };
    const remove = () => {
      if (!window.confirm("Permanently delete this proposal? The transcript will remain.")) return;
      void action(() => request(`/proposals/${proposal.id}`, "DELETE"), "Proposal deleted.");
    };
    return <div className="proposal"><div className="proposal-header"><span className="tag purple">{proposal.data.kind === "task" ? `TASK · ${proposal.data.action.toUpperCase()}` : "ABSENCE"}</span><small>Transcript {proposal.transcriptId.slice(0, 8)}</small></div>
      {proposal.data.kind === "task" ? <><h3>{proposal.data.title}</h3>{proposal.data.description && <Markdown text={proposal.data.description} />}{proposal.data.taskId && <small className="muted">Target: {proposal.data.taskId}</small>}{suggestedOwnerId && <p className="notice">{suggestedOwner ? `Suggested owner: ${suggestedOwner.name}. Check before approving.` : "The suggested owner is no longer a team member. Choose or confirm an owner before approving."}</p>}<OwnerSelect members={members} value={validOwner ? ownerId : ""} onChange={setOwnerId} />{!members.length && <p className="notice">Add a team member before approving this task.</p>}</>
        : <><p className="privacy-note">Review when this person is unavailable and remove any personal or medical reasons. Times use {timezone}.</p>
          <label>Person<input required maxLength={100} value={person} onChange={e => setPerson(e.target.value)} /></label>
          <div className="field-row"><label>Start date<input type="date" required value={date} onChange={e => setDate(e.target.value)} /></label><label>End date<input type="date" required min={date} value={endDate} onChange={e => setEndDate(e.target.value)} /></label></div>
          <div className="field-row"><label>Start time <span className="optional">optional</span><input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} /></label><label>End time <span className="optional">optional</span><input type="time" value={endTime} onChange={e => setEndTime(e.target.value)} /></label></div>
          <small className="muted">Dates are inclusive. Times apply to the first and last day. No end time means the end of the last day; an unspecified start remains unspecified.</small></>}
      <div className="button-row"><button className="primary small" disabled={busy || (initial !== null ? (!person.trim() || !date || !endDate || endDate < date) : !validOwner)} onClick={() => void review("approve")}>Approve</button><button className="secondary small" disabled={busy} onClick={() => void review("reject")}>Reject</button><button className="secondary small" disabled={busy} onClick={remove}>Delete proposal</button></div>
    </div>;
  }

  function Sprints({ data, action, busy, reportError }: { data: Data; action: Action; busy: boolean; reportError: (message: string) => void }) {
    const [startDate, setStartDate] = useState("");
    const [endDate, setEndDate] = useState("");
    const [mode, setMode] = useState<Mode>("mock");
    const [preview, setPreview] = useState<{ startDate: string; endDate: string; sources: Sources } | null>(null);
    const [previewing, setPreviewing] = useState(false);
    useEffect(() => {
      const today = dayInZone(data.timezone);
      setEndDate(previous => previous || today);
      const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 13);
      setStartDate(previous => previous || d.toISOString().slice(0, 10));
    }, [data.timezone]);
    async function loadPreview(event: FormEvent) {
      event.preventDefault(); reportError(""); setPreviewing(true); setPreview(null);
      try { setPreview({ startDate, endDate, sources: await request<Sources>(`/sources?startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`) }); }
      catch (error) { reportError(error instanceof Error ? error.message : "Could not load sources."); }
      finally { setPreviewing(false); }
    }
    async function generate() {
      if (!preview) return;
      const ok = await action(() => request("/summaries", "POST", {
        startDate: preview.startDate, endDate: preview.endDate, mode,
        transcriptIds: preview.sources.transcripts.map(item => item.id),
        activityIds: preview.sources.activities.map(item => item.id),
      }), "Draft summary generated. Review it before publishing.");
      if (!ok) setPreview(null);
    }
    const currentPreview = preview && preview.startDate === startDate && preview.endDate === endDate ? preview : null;
    return <div className="grid sprint-grid">
      <Card><p className="eyebrow">LOOK BACK TO MOVE FORWARD</p><h2>Generate a summary</h2><p className="muted">Select inclusive sprint dates. Sources use the meeting date and task activity in {data.timezone}.</p>
        <form onSubmit={loadPreview}><div className="field-row"><label>Start date<input type="date" required value={startDate} onChange={e => setStartDate(e.target.value)} /></label><label>End date<input type="date" required value={endDate} onChange={e => setEndDate(e.target.value)} /></label></div><button className="secondary" disabled={previewing || busy}>Preview sources</button></form>
        {currentPreview && <div className="source-preview"><h3>Selected sources</h3><p className="muted">{currentPreview.sources.transcripts.length} transcripts · {currentPreview.sources.activities.length} task events</p>
          {currentPreview.sources.transcripts.map(item => <details key={item.id}><summary>Transcript {item.meetingDate} · {item.id}</summary><Markdown text={item.text} /><details><summary>View original transcript text</summary><p className="preserve">{item.text}</p></details></details>)}
          {currentPreview.sources.activities.map(item => <ActivitySource key={item.id} activity={item} timezone={data.timezone} />)}
          {!currentPreview.sources.transcripts.length && !currentPreview.sources.activities.length ? <Empty text="No sources in this date range. Add a transcript or task activity first." /> : <>
            <ModeSelect value={mode} onChange={setMode} /><Disclosure mode={mode} kind="summary" />
            <p className="privacy-note">Review the complete draft for personal or medical details before publishing. AI filtering is not guaranteed.</p>
            <button className="primary" disabled={busy} onClick={() => void generate()}>Generate draft <span>→</span></button>
          </>}
        </div>}
      </Card>
      <Card><div className="section-head"><div><p className="eyebrow">REFLECT & SHARE</p><h2>Summaries</h2></div></div>
        {!data.summaries.length && <Empty text="No summaries yet. Preview a sprint to get started." />}
        {data.summaries.map(summary => <SummaryEditor key={`${summary.id}-${summary.updatedAt}`} summary={summary} action={action} busy={busy} />)}
      </Card>
    </div>;
  }

  function ActivitySource({ activity, timezone }: { activity: Activity; timezone: string }) {
    return <details><summary>Task {activity.action} · {activity.title} · {activity.id}</summary><p className="muted">{formatTime(activity.occurredAt, timezone)} · {activity.status} · owner: {activity.ownerName ?? "unassigned"}</p>{activity.description && <Markdown text={activity.description} />}</details>;
  }
  function SummaryEditor({ summary, action, busy }: { summary: SprintSummary; action: Action; busy: boolean }) {
    const [content, setContent] = useState(summary.content);
    const save = (state: "draft" | "published") => action(() => request(`/summaries/${summary.id}`, "PUT", { content, state }), state === "published" ? "Summary published." : "Draft saved.");
    const remove = () => {
      if (!window.confirm(`Permanently delete the ${summary.state} summary for ${summary.startDate} – ${summary.endDate}? Its source transcripts and task activity will remain.`)) return;
      void action(() => request(`/summaries/${summary.id}`, "DELETE"), "Summary deleted.");
    };
    return <div className="summary-editor"><div className="proposal-header"><span className="tag purple">{summary.state.toUpperCase()} · {modeLabel(summary.mode)}</span><small>{summary.startDate} – {summary.endDate}</small></div>
      <label>Summary content<textarea rows={8} value={content} maxLength={20000} onChange={e => setContent(e.target.value)} /></label>
      <div className="markdown-preview"><h3>Markdown preview</h3><Markdown text={content} /></div>
      <details><summary>Source references</summary><p className="muted">Transcripts: {summary.sourceTranscriptIds.join(", ") || "none"}</p><p className="muted">Task events: {summary.sourceActivityIds.join(", ") || "none"}</p></details>
      <p className="privacy-note">Check facts and remove personal or medical details before publishing.</p>
      <div className="button-row"><button className="primary small" disabled={busy || !content.trim()} onClick={() => void save("published")}>{summary.state === "published" ? "Update published" : "Publish"}</button><button className="secondary small" disabled={busy || !content.trim()} onClick={() => void save("draft")}>{summary.state === "published" ? "Move to draft" : "Save draft"}</button><button className="secondary small" disabled={busy} aria-label={`Delete ${summary.state} summary ${summary.startDate} to ${summary.endDate}`} onClick={remove}>Delete summary</button></div>
    </div>;
  }
