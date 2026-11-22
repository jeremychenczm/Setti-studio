import { useState } from "react";
import { Link, useParams } from "react-router";
import { FileCheck2, Send } from "lucide-react";
import type { VersionSummary } from "@setti/contracts";
import { formatMoney, relativeTime } from "../../shared/format";
import { Button, Card, Dialog, Dot, EmptyState, PageHeader, type Tone } from "../../shared/ui";
import { useItems } from "../items/api";
import { useProject } from "../projects/api";
import { useClients, useSendVersion, useVersion, useVersions, useWithdrawVersion } from "./api";
import { DecisionBadge, Receipt, VersionItems } from "./VersionItems";

const STATUS: Record<VersionSummary["status"], { label: string; tone: Tone }> = {
  pending: { label: "Waiting for the client", tone: "warning" },
  signed: { label: "Signed", tone: "success" },
  withdrawn: { label: "Withdrawn", tone: "neutral" },
};

/** Studio side: send the current items to the client as the next version, and follow each version. */
export function ApprovalsPage() {
  const { projectId = "" } = useParams();
  const project = useProject(projectId).data;
  const versions = useVersions(projectId);
  const [sending, setSending] = useState(false);
  if (!project || !versions.data) return null;
  const sendButton = (
    <Button variant="primary" onClick={() => setSending(true)}>
      <Send size={16} />
      Send for approval
    </Button>
  );
  return (
    <>
      <PageHeader title="Approvals" subtitle="Send the items to your client as a version to approve and sign." actions={sendButton} />
      <Card>
        {versions.data.length === 0 ? (
          <EmptyState icon={<FileCheck2 size={28} />} title="Nothing sent yet" text="When the items are ready, send them to your client as version 1." action={sendButton} />
        ) : (
          <ul className="divide-y divide-line">
            {versions.data.map((version) => (
              <li key={version.number}>
                <Link to={`/projects/${projectId}/approvals/${version.number}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-canvas/60">
                  <span className="font-medium">Version {version.number}</span>
                  <span className="flex items-center gap-1.5 text-[13px]"><Dot tone={STATUS[version.status].tone} />{STATUS[version.status].label}</span>
                  <span className="ml-auto text-[13px] text-muted">
                    {version.itemCount} items · {formatMoney(version.total, project.currency)} · sent {relativeTime(version.sentAt)}
                    {version.signedAt && ` · signed ${relativeTime(version.signedAt)}`}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {sending && <SendDialog projectId={projectId} currency={project.currency} hasPending={versions.data.some((version) => version.status === "pending")} onClose={() => setSending(false)} />}
    </>
  );
}

/** Says exactly what goes out, and what happens to a version still waiting, before anything is sent. */
function SendDialog({ projectId, currency, hasPending, onClose }: { projectId: string; currency: string; hasPending: boolean; onClose: () => void }) {
  const summary = useItems(projectId, false).data?.summary;
  const clients = useClients(projectId).data;
  const send = useSendVersion(projectId);
  const nextNumber = (useVersions(projectId).data?.[0]?.number ?? 0) + 1;
  const nobodyJoined = clients !== undefined && !clients.some((client) => client.status === "active");
  const blocked = !summary || summary.count === 0 || summary.unpriced > 0;
  return (
    <Dialog
      title={`Send version ${nextNumber}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={blocked || send.isPending} onClick={() => send.mutate(undefined, { onSuccess: onClose })}>Send version {nextNumber}</Button>
        </>
      }
    >
      {summary && (
        <div className="space-y-3">
          {summary.count === 0 ? <p>There are no items to send yet.</p> : summary.unpriced > 0 ? (
            <p className="text-danger">{summary.unpriced} {summary.unpriced === 1 ? "item has" : "items have"} no price yet. Give every item a price before sending.</p>
          ) : (
            <p>Your client will review <span className="font-medium">{summary.count} items</span> totalling <span className="font-medium">{formatMoney(summary.total, currency)}</span>{summary.tax > 0 && <> including {formatMoney(summary.tax, currency)} tax</>}. They see client prices only, never cost or markup.</p>
          )}
          {hasPending && <p className="text-muted">The version still waiting for your client will be withdrawn and replaced by this one.</p>}
          {nobodyJoined && <p className="text-muted">No client has joined this project yet. Invite them on the Client page so they can see it.</p>}
          {send.error && <p className="text-[13px] text-danger">{send.error.message}</p>}
        </div>
      )}
    </Dialog>
  );
}

/** One version from the studio side: the client's decisions as they come in, or the signed receipt. */
export function ApprovalVersionPage() {
  const { projectId = "", number = "" } = useParams();
  const version = useVersion(projectId, Number(number));
  const withdraw = useWithdrawVersion(projectId);
  if (version.error) return <p className="text-danger">{version.error.message}</p>;
  if (!version.data) return null;
  const data = version.data;
  const imageUrl = (position: number) => `/api/projects/${projectId}/versions/${data.number}/images/${position}`;
  const decisions = new Map(data.decisions.map((decision) => [decision.itemId, decision]));
  return (
    <>
      <PageHeader
        title={`Version ${data.number}`}
        subtitle={<><Link to={`/projects/${projectId}/approvals`} className="underline">Approvals</Link> · {STATUS[data.status].label} · sent {relativeTime(data.sentAt)}</>}
        actions={data.status === "pending" && <Button disabled={withdraw.isPending} onClick={() => withdraw.mutate(data.number)}>Withdraw</Button>}
      />
      {withdraw.error && <p className="mb-3 text-[13px] text-danger">{withdraw.error.message}</p>}
      {data.signature ? <Receipt version={data} imageUrl={imageUrl} /> : (
        <>
          {data.status === "pending" && <p className="mb-3 text-muted">{data.decisions.length} of {data.itemCount} decided by your client so far.</p>}
          <VersionItems snapshot={data.snapshot} imageUrl={imageUrl} aside={(item) => <DecisionBadge decision={decisions.get(item.itemId)} />} />
        </>
      )}
    </>
  );
}
