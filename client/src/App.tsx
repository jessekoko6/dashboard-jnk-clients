import { useState } from "react";
import { Link, Route, Switch, useParams } from "wouter";
import { trpc } from "./api";

function when(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

async function logout() {
  await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
  window.location.href = "/";
}

export function App() {
  const me = trpc.auth.me.useQuery();
  if (me.isLoading) return <Screen title="Opening the desk…" />;
  if (me.isError) return <Screen title="The desk didn't answer." body={me.error.message} />;
  if (!me.data.user) return <Login devLogin={me.data.devLogin} googleConfigured={me.data.googleConfigured} />;
  if (!me.data.allowed) return <Denied email={me.data.user.email} />;
  return <Desk role={me.data.role ?? "coach"} who={me.data.user.name || me.data.user.email} />;
}

function Screen({ title, body }: { title: string; body?: string }) {
  return (
    <main className="center">
      <section className="login panel">
        <img src="/brand/jnk-method.jpg" alt="JNK Method" width={72} height={72} />
        <h1>{title}</h1>
        {body ? <p className="error">{body}</p> : <p className="muted">Client Care</p>}
      </section>
    </main>
  );
}

function Login({ devLogin, googleConfigured }: { devLogin: boolean; googleConfigured: boolean }) {
  const notice = new URLSearchParams(window.location.search).get("auth");
  return (
    <main className="center">
      <section className="login panel stack">
        <img src="/brand/jnk-method.jpg" alt="JNK Method" width={72} height={72} />
        <p className="muted">JNK Client Care</p>
        <h1>Who needs a coach today.</h1>
        <p>Sign in with the Google account on the coaching roster. One login per coach.</p>
        {notice ? <p className="error">Google sign-in didn't finish. Try again, and confirm the redirect URL matches this site.</p> : null}
        {googleConfigured ? <a className="solid" href="/api/auth/google">Continue with Google</a> : <p className="muted">Google sign-in isn't configured on this server yet.</p>}
        {devLogin ? <DevLogin /> : null}
      </section>
    </main>
  );
}

function DevLogin() {
  const [error, setError] = useState("");
  return (
    <form
      className="stack"
      onSubmit={async (event) => {
        event.preventDefault();
        setError("");
        const email = String(new FormData(event.currentTarget).get("email") ?? "");
        const response = await fetch("/api/auth/dev-login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ email }),
        });
        if (!response.ok) {
          setError("That sign-in was refused.");
          return;
        }
        window.location.href = "/";
      }}
    >
      <label className="stack">
        Local sign-in
        <input name="email" type="email" required placeholder="jessekoko6@gmail.com" />
      </label>
      <button className="ghost" type="submit">Sign in on this machine</button>
      {error ? <p className="error">{error}</p> : <p className="muted">Only available outside production, so the roster gate can be tested before Google is connected.</p>}
    </form>
  );
}

function Denied({ email }: { email: string }) {
  return (
    <main className="center">
      <section className="login panel stack">
        <h1>Not on the roster.</h1>
        <p>{email} signed in, but that address is not an active coach. Ask Jesse to add it under Team.</p>
        <button className="ghost" type="button" onClick={() => logout()}>Sign out</button>
      </section>
    </main>
  );
}

function Desk({ role, who }: { role: "head_coach" | "coach"; who: string }) {
  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <img src="/brand/jnk-method.jpg" alt="" />
          <div>
            <h1>Client Care</h1>
            <p>{who}</p>
          </div>
        </div>
        <button className="ghost" type="button" onClick={() => logout()}>Sign out</button>
      </header>
      <nav className="nav">
        <Link href="/">Roster</Link>
        <Link href="/tasks">Follow-ups</Link>
        <Link href="/cases">Risk cases</Link>
        {role === "head_coach" ? <Link href="/team">Team</Link> : null}
      </nav>
      <Switch>
        <Route path="/tasks" component={TasksPage} />
        <Route path="/cases" component={CasesPage} />
        <Route path="/team" component={TeamPage} />
        <Route path="/clients/:id" component={ClientPage} />
        <Route path="/" component={() => <RosterPage head={role === "head_coach"} />} />
      </Switch>
    </div>
  );
}

function RosterPage({ head }: { head: boolean }) {
  const [filter, setFilter] = useState("");
  const utils = trpc.useUtils();
  const summary = trpc.roster.summary.useQuery();
  const list = trpc.roster.list.useQuery({ q: filter });
  const runs = trpc.roster.runs.useQuery();
  const run = trpc.roster.run.useMutation({
    onSuccess: async () => {
      await Promise.all([utils.roster.runs.invalidate(), utils.roster.list.invalidate(), utils.roster.summary.invalidate()]);
    },
  });
  const rows = list.data ?? [];
  return (
    <main className="page">
      {summary.isLoading ? <p>Loading the roster…</p> : null}
      {summary.isError ? <p className="error">Couldn't load the summary. {summary.error.message}</p> : null}
      {summary.data ? (
        <section className="cards">
          <article className="card"><span>At risk</span><strong>{summary.data.atRisk}</strong></article>
          <article className="card"><span>Watch</span><strong>{summary.data.watch}</strong></article>
          <article className="card"><span>Open follow-ups</span><strong>{summary.data.openTasks}</strong></article>
          <article className="card"><span>Clients</span><strong>{summary.data.clients}</strong></article>
        </section>
      ) : null}
      <section className="panel">
        <input placeholder="Search name, email, or coach" value={filter} onChange={(event) => setFilter(event.target.value)} />
        {list.isLoading ? <p>Loading clients…</p> : null}
        {list.isError ? <p className="error">Couldn't load clients. {list.error.message}</p> : null}
        {!list.isLoading && rows.length === 0 ? (
          <p>The roster is empty. It fills when GoHighLevel sync runs, or when a missed check-in arrives from the reminder branch.</p>
        ) : null}
        {rows.length > 0 ? (
          <table>
            <thead>
              <tr><th>Client</th><th>Risk</th><th>Coach</th><th>Check-in</th><th>Last workout</th></tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td><Link href={`/clients/${row.id}`}>{row.name}</Link><div className="muted">{row.email}</div></td>
                  <td><span className={`pill ${row.riskLevel}`}>{row.riskLevel.replace("_", " ")}</span><div className="muted">{row.riskSummary}</div></td>
                  <td>{row.coachName || "—"}</td>
                  <td>{when(row.lastCheckInAt)}</td>
                  <td>{when(row.lastActivityAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
      <section className="panel" style={{ marginTop: 14 }}>
        <h2>Sync</h2>
        {runs.isLoading ? <p>Loading job history…</p> : null}
        {runs.isError ? <p className="error">{runs.error.message}</p> : null}
        {runs.data && runs.data.length === 0 ? <p className="muted">No jobs have run yet. The scheduler starts shortly after boot.</p> : null}
        <ul>
          {(runs.data ?? []).slice(0, 8).map((runRow) => (
            <li key={runRow.id}><strong>{runRow.jobName}</strong> · {runRow.status} · {runRow.detail}</li>
          ))}
        </ul>
        {head ? (
          <div className="row">
            {["ghl-roster", "check-ins", "retention", "trainerize-activity", "trainerize-messages"].map((job) => (
              <button key={job} className="ghost" type="button" disabled={run.isPending} onClick={() => run.mutate({ job })}>{job}</button>
            ))}
          </div>
        ) : null}
        {run.error ? <p className="error">{run.error.message}</p> : null}
      </section>
    </main>
  );
}

function ClientPage() {
  const params = useParams();
  const id = Number(params.id);
  const utils = trpc.useUtils();
  const client = trpc.clients.byId.useQuery({ id }, { enabled: Number.isFinite(id) });
  const mark = trpc.clients.markCheckIn.useMutation({ onSuccess: () => utils.clients.byId.invalidate({ id }) });
  const draft = trpc.clients.draft.useMutation({ onSuccess: () => utils.clients.byId.invalidate({ id }) });
  const save = trpc.drafts.update.useMutation({ onSuccess: () => utils.clients.byId.invalidate({ id }) });
  const [body, setBody] = useState<string | null>(null);
  if (!Number.isFinite(id)) return <main className="page"><p className="error">That client link is broken.</p></main>;
  if (client.isLoading) return <main className="page"><p>Loading this client…</p></main>;
  if (client.isError) return <main className="page"><p className="error">Couldn't open this client. {client.error.message}</p></main>;
  if (!client.data) return <main className="page"><p>No client here.</p></main>;
  const data = client.data;
  const currentDraft = body ?? data.drafts[0]?.body ?? "";
  return (
    <main className="page">
      <p><Link href="/">Back to the roster</Link></p>
      <div className="split">
        <section className="panel stack">
          <h2>{data.name}</h2>
          <p>{data.email || "No email"} · {data.coachName || "No coach assigned"} · <span className={`pill ${data.riskLevel}`}>{data.riskLevel.replace("_", " ")}</span></p>
          <p>{data.riskSummary || "Nothing is flagging right now."}</p>
          <p className="muted">Program {data.startedOn || "—"} to {data.endsOn || "—"}</p>
          <div className="row">
            <button className="solid" type="button" disabled={mark.isPending} onClick={() => mark.mutate({ id })}>Check-in received</button>
          </div>
          {mark.error ? <p className="error">{mark.error.message}</p> : null}
          <h3>This week's window</h3>
          {data.cycles.length === 0 ? <p className="muted">No check-in cycle yet. The 15-minute monitor opens one after Wednesday 5:00 CT.</p> : null}
          <ul>
            {data.cycles.map((cycle) => (
              <li key={cycle.id}>{cycle.cycleDate} · <span className={`pill ${cycle.status}`}>{cycle.status}</span> · due {when(cycle.dueAt)}</li>
            ))}
          </ul>
          <h3>Messages</h3>
          {data.messages.length === 0 ? <p className="muted">No Trainerize messages stored for this client yet.</p> : null}
          <ul>
            {data.messages.map((message) => (
              <li key={message.id}><strong>{message.fromName || "Message"}</strong> · {when(message.receivedAt)}<div>{message.body || "No text stored"}</div></li>
            ))}
          </ul>
        </section>
        <section className="stack">
          <article className="panel stack">
            <h3>Coach note</h3>
            {data.insights.length === 0 ? <p className="muted">Insights show up after a missed check-in, or when a model key is set and a draft is generated.</p> : null}
            {data.insights.map((insight) => (
              <p key={insight.id}>{insight.body}{insight.degraded ? " (plain summary, no model key)" : ""}</p>
            ))}
          </article>
          <article className="panel stack">
            <h3>Message draft</h3>
            <textarea value={currentDraft} onChange={(event) => setBody(event.target.value)} placeholder="Write the note you'd actually send." />
            <div className="row">
              <button className="ghost" type="button" disabled={draft.isPending} onClick={() => draft.mutate({ id })}>Write a draft</button>
              <button
                className="solid"
                type="button"
                disabled={!data.drafts[0] || save.isPending}
                onClick={() => data.drafts[0] && save.mutate({ id: data.drafts[0].id, body: currentDraft, status: "copied" })}
              >
                Mark copied
              </button>
            </div>
            {draft.data?.degraded ? <p className="muted">No model key is set, so this draft is a plain template you can edit.</p> : null}
            {draft.error || save.error ? <p className="error">{(draft.error || save.error)?.message}</p> : null}
          </article>
        </section>
      </div>
    </main>
  );
}

function TasksPage() {
  const utils = trpc.useUtils();
  const tasks = trpc.tasks.list.useQuery();
  const complete = trpc.tasks.complete.useMutation({ onSuccess: () => utils.tasks.list.invalidate() });
  const snooze = trpc.tasks.snooze.useMutation({ onSuccess: () => utils.tasks.list.invalidate() });
  return (
    <main className="page">
      <h2>Follow-ups</h2>
      {tasks.isLoading ? <p>Loading follow-ups…</p> : null}
      {tasks.isError ? <p className="error">Couldn't load follow-ups. {tasks.error.message}</p> : null}
      {tasks.data && tasks.data.length === 0 ? <p>No follow-ups yet. They open when a client lands on the risk list.</p> : null}
      <div className="stack">
        {(tasks.data ?? []).map((task) => (
          <article className="panel" key={task.id}>
            <strong>{task.title}</strong>
            <p className="muted">{task.clientName} · {task.status} · due {when(task.dueAt)}</p>
            <p>{task.notes}</p>
            {task.status === "open" ? (
              <div className="row">
                <button className="solid" type="button" onClick={() => complete.mutate({ id: task.id })}>Done</button>
                <button className="ghost" type="button" onClick={() => snooze.mutate({ id: task.id })}>Snooze 2 days</button>
                <Link href={`/clients/${task.clientId}`}>Open client</Link>
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </main>
  );
}

function CasesPage() {
  const utils = trpc.useUtils();
  const cases = trpc.cases.list.useQuery({});
  const resolve = trpc.cases.resolve.useMutation({
    onSuccess: async () => {
      await utils.cases.list.invalidate();
      await utils.roster.summary.invalidate();
    },
  });
  return (
    <main className="page">
      <h2>Risk cases</h2>
      {cases.isLoading ? <p>Loading cases…</p> : null}
      {cases.isError ? <p className="error">Couldn't load cases. {cases.error.message}</p> : null}
      {cases.data && cases.data.length === 0 ? <p>No risk cases. A missed check-in or a quiet first month opens one.</p> : null}
      <div className="stack">
        {(cases.data ?? []).map((item) => (
          <article className="panel" key={item.id}>
            <strong>{item.clientName}</strong> <span className={`pill ${item.status === "resolved" ? "clear" : item.severity}`}>{item.status === "resolved" ? "resolved" : item.severity.replace("_", " ")}</span>
            <p>{item.reason}</p>
            <p className="muted">{item.status} · opened {when(item.openedAt)}</p>
            <div className="row">
              <Link href={`/clients/${item.clientId}`}>Open client</Link>
              {item.status === "open" ? <button className="ghost" type="button" onClick={() => resolve.mutate({ id: item.id })}>Resolve</button> : null}
            </div>
          </article>
        ))}
      </div>
    </main>
  );
}

function TeamPage() {
  const utils = trpc.useUtils();
  const team = trpc.team.list.useQuery();
  const add = trpc.team.add.useMutation({ onSuccess: () => utils.team.list.invalidate() });
  const toggle = trpc.team.setActive.useMutation({ onSuccess: () => utils.team.list.invalidate() });
  if (team.isError) {
    return <main className="page"><p className="error">{team.error.message}</p></main>;
  }
  return (
    <main className="page">
      <h2>Coaching roster</h2>
      <p className="muted">Google sign-in only opens the desk when the email is active here. Jesse is seeded as head coach.</p>
      {team.isLoading ? <p>Loading the team…</p> : null}
      <ul>
        {(team.data ?? []).map((member) => (
          <li key={member.email}>
            {member.email} · {member.role} · {member.active ? "active" : "off"}
            <button className="ghost" type="button" onClick={() => toggle.mutate({ email: member.email, active: !member.active })}>
              {member.active ? "Turn off" : "Turn on"}
            </button>
          </li>
        ))}
      </ul>
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          add.mutate({ email: String(data.get("email")), role: "coach" });
          event.currentTarget.reset();
        }}
      >
        <input name="email" type="email" required placeholder="coach@email.com" />
        <button className="solid" type="submit">Add coach</button>
      </form>
      {add.error ? <p className="error">{add.error.message}</p> : null}
    </main>
  );
}
