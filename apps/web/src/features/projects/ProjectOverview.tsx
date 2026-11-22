import { useState } from "react";
import { Link, useParams } from "react-router";
import { Archive, Pencil } from "lucide-react";
import type { Project } from "@setti/contracts";
import { ApiRequestError } from "../../shared/api/client";
import { formatMoney, formatPercent, relativeTime } from "../../shared/format";
import { useItems } from "../items/api";
import { useProjectPayments } from "../payments/api";
import { Button, Dialog, PageHeader } from "../../shared/ui";
import { useProject, useReloadProject, useSetArchived, useUpdateProject } from "./api";
import { DateRangeChip } from "./DateRangeChip";
import { changedDetails, DetailFields } from "./ProjectFields";
import { StatusChip } from "./StatusChip";

/** The project layout has already loaded the project (and handles not-found). */
export function ProjectOverview() {
  const { projectId = "" } = useParams();
  const project = useProject(projectId).data;
  return project ? <Overview project={project} /> : null;
}

function Overview({ project }: { project: Project }) {
  const update = useUpdateProject(project.id);
  const setArchived = useSetArchived();
  const [editing, setEditing] = useState(false);

  return (
    <>
      {project.archivedAt && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-ui border border-line bg-surface px-4 py-3">
          <span className="flex items-center gap-2">
            <Archive size={16} className="text-muted" />
            This project is archived and hidden from your projects list.
          </span>
          <Button size="sm" disabled={setArchived.isPending} onClick={() => setArchived.mutate({ id: project.id, archived: false })}>Restore</Button>
        </div>
      )}

      <PageHeader
        title={project.name}
        subtitle={[project.clientName, `Edited ${relativeTime(project.updatedAt)}`].filter(Boolean).join(" · ")}
        actions={
          <Button size="sm" onClick={() => setEditing(true)}>
            <Pencil size={14} />
            Edit details
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <StatusChip value={project.status} disabled={update.isPending} onChange={(status) => update.mutate({ status, version: project.version })} />
        <DateRangeChip project={project} disabled={update.isPending} onChange={(changes) => update.mutate(changes)} />
      </div>
      {update.error && <SaveError error={update.error} projectId={project.id} onReloaded={update.reset} />}

      <section className="mt-8">
        <h2 className="text-[13px] font-medium text-muted">Scope</h2>
        <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{project.scope || <span className="text-muted">No scope yet. Use Edit details to describe the work.</span>}</p>
      </section>

      <section className="mt-6">
        <h2 className="text-[13px] font-medium text-muted">Pricing</h2>
        <p className="mt-1">{project.currency} · Default markup {formatPercent(project.defaultMarkupBps)} · Sales tax {formatPercent(project.taxRateBps)}</p>
      </section>

      <ItemsSummary project={project} />
      <PaymentsSummary project={project} />

      {editing && <EditDetailsDialog project={project} onClose={() => setEditing(false)} />}
    </>
  );
}

/** Edits what the dialog opened with; a refetch while it is open doesn't change the form or its version. */
function EditDetailsDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const [opened] = useState(project);
  const update = useUpdateProject(project.id);
  return (
    <Dialog
      title="Edit details"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="edit-project" variant="primary" disabled={update.isPending}>Save</Button>
        </>
      }
    >
      <form
        id="edit-project"
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const changes = changedDetails(new FormData(event.currentTarget), opened);
          if (Object.keys(changes).length === 0) return onClose();
          update.mutate({ ...changes, version: opened.version }, { onSuccess: onClose });
        }}
      >
        <DetailFields project={opened} />
        {/* After a reload the dialog closes; opening it again starts from the latest version. */}
        {update.error && <SaveError error={update.error} projectId={project.id} onReloaded={onClose} />}
      </form>
    </Dialog>
  );
}

/** A failed save. When someone else changed the project first (409), offer to load their version. */
function SaveError({ error, projectId, onReloaded }: { error: Error; projectId: string; onReloaded: () => void }) {
  const reload = useReloadProject();
  const stale = error instanceof ApiRequestError && error.code === "conflict";
  return (
    <p className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-danger">
      {error.message}
      {stale && (
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            await reload(projectId);
            onReloaded();
          }}
        >
          Reload
        </Button>
      )}
    </p>
  );
}

/** Once something is signed: what's been collected and what's held, and the way to the payments page. */
function PaymentsSummary({ project }: { project: Project }) {
  const payments = useProjectPayments(project.id).data;
  if (!payments?.version) return null;
  const money = (cents: number) => formatMoney(cents, payments.currency);
  return (
    <section className="mt-6">
      <h2 className="text-[13px] font-medium text-muted">Payments</h2>
      <p className="mt-1">
        {`Collected ${money(payments.summary.charged)}${payments.summary.refunded > 0 ? ` · Refunded ${money(payments.summary.refunded)}` : ""} · Held ${money(payments.summary.held)}`}
        {" · "}
        <Link to={`/projects/${project.id}/payments`} className="underline">Open payments</Link>
      </p>
    </section>
  );
}

/** The one number most people open a project for, and the way to the list behind it. */
function ItemsSummary({ project }: { project: Project }) {
  const summary = useItems(project.id, false).data?.summary;
  if (!summary) return null;
  return (
    <section className="mt-6">
      <h2 className="text-[13px] font-medium text-muted">Items</h2>
      <p className="mt-1">
        {summary.count === 0 ? "No items yet" : `${summary.count} ${summary.count === 1 ? "item" : "items"} · Total ${formatMoney(summary.total, project.currency)}${summary.tax > 0 ? ` including ${formatMoney(summary.tax, project.currency)} tax` : ""}`}
        {" · "}
        <Link to={`/projects/${project.id}/items`} className="underline">{summary.count === 0 ? "Add the first item" : "Open items"}</Link>
      </p>
    </section>
  );
}
