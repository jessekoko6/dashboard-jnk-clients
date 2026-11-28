import {
  EmptyState,
  ErrorState,
  LoadingState,
  StatusBadge,
} from "@/components/retention-primitives";
import { useRetentionWorkspace } from "@/contexts/RetentionWorkspaceContext";
import {
  dueLabel,
  errorText,
  formatDateTime,
  isOverdue,
} from "@/lib/retention-format";
import type { FollowUpTask, RetentionCase } from "@shared/retention";
import { ArrowRight, CalendarClock, MessageSquareText } from "lucide-react";
import { Link } from "wouter";

export default function FollowUpsPage() {
  const { dashboard, mode, access, auth } = useRetentionWorkspace();

  if (mode === "live" && auth.loading)
    return <LoadingState label="Checking live access" />;
  if (mode === "live" && !access.isLoading && !access.data && !access.error)
    return <LiveSignInPrompt />;
  if (mode === "live" && access.data?.role === "pending")
    return <AccessPending />;
  if (dashboard.isLoading)
    return <LoadingState label="Loading follow-up work" />;
  if (dashboard.isError)
    return (
      <ErrorState
        detail={errorText(dashboard.error)}
        onRetry={() => void dashboard.refetch()}
      />
    );
  if (!dashboard.data) return null;

  const caseById = new Map(dashboard.data.cases.map(item => [item.id, item]));
  const due = dashboard.data.tasks.filter(item => item.status === "due");
  const upcoming = dashboard.data.tasks.filter(
    item => item.status === "upcoming"
  );

  return (
    <div className="page-stack">
      <section className="page-intro-split">
        <div>
          <p className="eyebrow">COACH-FACING WORK</p>
          <h2>Follow up with context, not a sequence.</h2>
          <p className="page-lede">
            These are review prompts based on recorded history. They do not send
            messages, and recommendations stop when a response, resolution, or
            request for space is recorded.
          </p>
        </div>
        <div className="follow-up-guidance">
          <MessageSquareText size={19} aria-hidden="true" />
          <p>
            <strong>No automatic outreach.</strong> Review the case evidence
            before deciding whether any contact is appropriate.
          </p>
        </div>
      </section>

      <TaskSection
        title="Due now"
        subtitle="Work requiring review or a recorded outcome"
        tasks={due}
        caseById={caseById}
      />
      <TaskSection
        title="Upcoming"
        subtitle="Context-aware reminders; not a client message schedule"
        tasks={upcoming}
        caseById={caseById}
      />
    </div>
  );
}

function TaskSection({
  title,
  subtitle,
  tasks,
  caseById,
}: {
  title: string;
  subtitle: string;
  tasks: FollowUpTask[];
  caseById: Map<string, RetentionCase>;
}) {
  return (
    <section className="task-section">
      <div className="section-heading">
        <div>
          <h2>{title}</h2>
          <p>{subtitle}</p>
        </div>
        <span>
          {tasks.length} task{tasks.length === 1 ? "" : "s"}
        </span>
      </div>
      {tasks.length === 0 ? (
        <EmptyState
          title={`No ${title.toLowerCase()} tasks`}
          detail="No action is currently scheduled for this part of the queue."
        />
      ) : (
        <div className="task-list">
          {tasks.map(task => (
            <TaskRow
              key={task.id}
              task={task}
              item={caseById.get(task.caseId)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function TaskRow({
  task,
  item,
}: {
  task: FollowUpTask;
  item: RetentionCase | undefined;
}) {
  const stopContext = item?.requestedSpace
    ? "Stop context: the client requested space. Do not add follow-up suggestions."
    : item?.status === "Resolved"
      ? "Stop context: the case is resolved."
      : item?.confirmedIntent
        ? `Recorded intent: ${item.confirmedIntent}`
        : "No recorded response or stop condition.";

  return (
    <Link href={`/clients/${task.caseId}`} className="task-row">
      <div
        className={
          isOverdue(task.dueAt) ? "task-date task-date-overdue" : "task-date"
        }
      >
        <CalendarClock size={17} aria-hidden="true" />
        <strong>{dueLabel(task.dueAt)}</strong>
        <span>{formatDateTime(task.dueAt)}</span>
      </div>
      <div className="task-copy">
        <h3>{task.title}</h3>
        <p>
          {task.clientName} · Owner: {task.coachName}
        </p>
        <small>{stopContext}</small>
      </div>
      <div className="task-status">
        {item ? <StatusBadge status={item.status} /> : null}
        <ArrowRight size={18} aria-hidden="true" />
      </div>
    </Link>
  );
}

function LiveSignInPrompt() {
  return (
    <section className="restricted-panel">
      <h2>Sign in to review live follow-ups</h2>
      <p>
        Live assigned work is shown only after Google sign-in and server access
        approval.
      </p>
    </section>
  );
}

function AccessPending() {
  return (
    <section className="restricted-panel">
      <p className="eyebrow">ACCESS PENDING</p>
      <h2>Live follow-ups are not available to this account</h2>
      <p>
        Ask a Head Coach to approve a role and coach assignment. No live task
        data has been loaded.
      </p>
    </section>
  );
}
