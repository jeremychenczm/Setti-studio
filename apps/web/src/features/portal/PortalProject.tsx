import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { FileCheck2 } from "lucide-react";
import { SIGN_STATEMENT, type SnapshotItem, type Version } from "@setti/contracts";
import { formatMoney, relativeTime } from "../../shared/format";
import { Button, Card, Checkbox, EmptyState, Field, Input, PageHeader, Textarea } from "../../shared/ui";
import { useClientPayments } from "../payments/api";
import { useClientVersion, useClientVersions, useDecide, usePortalProjects, useSign } from "./api";
import { approvedTotal, DecisionBadge, Receipt, VersionItems } from "./VersionItems";

const imageUrl = (projectId: string, number: number) => (position: number) => `/api/portal/projects/${projectId}/versions/${number}/images/${position}`;

/** A project in the portal: the version waiting for review first, then the signed ones. */
export function PortalProjectPage() {
  const { projectId = "" } = useParams();
  const projects = usePortalProjects();
  const project = projects.data?.find((candidate) => candidate.id === projectId);
  const versions = useClientVersions(projectId);
  if (projects.data && !project) {
    return (
      <Card>
        <EmptyState icon={<FileCheck2 size={28} />} title="Project not found" text="It may have been removed, or your access was taken away." action={<Link to="/portal" className="underline">Your projects</Link>} />
      </Card>
    );
  }
  if (!project || !versions.data) return null;
  const pending = versions.data.find((version) => version.status === "pending");
  const signed = versions.data.filter((version) => version.status === "signed");
  return (
    <>
      <PageHeader title={project.name} subtitle={project.studioName} />
      {signed.length > 0 && <PaymentsLine projectId={projectId} />}
      {pending ? <Review projectId={projectId} number={pending.number} /> : (
        <Card className="mb-8">
          <EmptyState icon={<FileCheck2 size={28} />} title="Nothing to review right now" text={`When ${project.studioName} sends items for approval, they show up here.`} />
        </Card>
      )}
      {signed.length > 0 && (
        <>
          <h2 className="mt-8 mb-2 px-1 font-medium">Signed versions</h2>
          <Card>
            <ul className="divide-y divide-line">
              {signed.map((version) => (
                <li key={version.number}>
                  <Link to={`/portal/projects/${projectId}/versions/${version.number}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-canvas/60">
                    <span className="font-medium">Version {version.number}</span>
                    <span className="text-[13px] text-muted">Signed {relativeTime(version.signedAt!)} · {version.itemCount} items</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </>
  );
}

/** Once something is signed: what's waiting to be paid, and the way to the payments page. */
function PaymentsLine({ projectId }: { projectId: string }) {
  const payments = useClientPayments(projectId).data;
  if (!payments) return null;
  const todo = [
    payments.toHold.length > 0 && `${payments.toHold.length} ${payments.toHold.length === 1 ? "product" : "products"} to ${payments.holds ? "hold" : "pay"}`,
    payments.requested.length > 0 && `${payments.requested.length} ${payments.requested.length === 1 ? "payment" : "payments"} requested`,
    payments.open.some((open) => open.status === "needs_buyer") && "an approval to finish",
  ].filter(Boolean);
  return (
    <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 p-4">
      <p>{todo.length ? <><span className="font-medium">Payments:</span> {todo.join(", ")}</> : <span className="text-muted">Payments are up to date.</span>}</p>
      <Link to={`/portal/projects/${projectId}/payments`} className={todo.length ? "inline-flex h-9 items-center rounded-ui bg-action px-4 font-medium text-on-action hover:bg-action-hover" : "underline"}>
        {todo.length ? "Open payments" : "See payments"}
      </Link>
    </Card>
  );
}

/** One version: still to review, or its receipt once signed. */
export function PortalVersionPage() {
  const { projectId = "", number = "" } = useParams();
  const version = useClientVersion(projectId, Number(number));
  if (version.error) return <p className="text-danger">{version.error.message}</p>;
  if (!version.data) return null;
  return (
    <>
      <PageHeader title={`Version ${version.data.number}`} subtitle={<Link to={`/portal/projects/${projectId}`} className="underline">Back to {version.data.snapshot.projectName}</Link>} />
      {version.data.signature ? <Receipt version={version.data} imageUrl={imageUrl(projectId, version.data.number)} /> : <Review projectId={projectId} number={version.data.number} />}
    </>
  );
}

/** Approve or reject each item (a rejection says why), then sign once everything has a decision. */
function Review({ projectId, number }: { projectId: string; number: number }) {
  const query = useClientVersion(projectId, number);
  const decide = useDecide(projectId, number);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const version = query.data;
  if (!version) return null;
  if (version.signature) return <Receipt version={version} imageUrl={imageUrl(projectId, number)} />;

  const decisions = new Map(version.decisions.map((decision) => [decision.itemId, decision]));
  const reviewed = version.snapshot.items.filter((item) => decisions.has(item.itemId)).length;
  const total = version.snapshot.items.length;
  const money = (cents: number) => formatMoney(cents, version.snapshot.currency);

  // After a decision, move on to the next item still waiting.
  const next = (after: string) => {
    const order = version.snapshot.items.map((item) => item.itemId);
    const rest = [...order.slice(order.indexOf(after) + 1), ...order.slice(0, order.indexOf(after))];
    const target = rest.find((itemId) => !decisions.has(itemId) && itemId !== after);
    if (target) document.getElementById(`item-${target}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const record = (item: SnapshotItem, decision: "approved" | "rejected", comment = "") =>
    decide.mutate({ itemId: item.itemId, decision, comment }, { onSuccess: () => { setRejecting(null); next(item.itemId); } });

  return (
    <>
      <div className="sticky top-0 z-10 -mx-4 mb-4 border-b border-line bg-canvas/95 px-4 py-3 backdrop-blur md:-mx-8 md:px-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium">Version {number} · {reviewed} of {total} reviewed</p>
          <p className="text-[13px] text-muted">Sent {relativeTime(version.sentAt)} · Approved so far {money(approvedTotal(version))} of {money(version.total)}</p>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full bg-action transition-all" style={{ width: `${(reviewed / total) * 100}%` }} /></div>
      </div>
      {decide.error && <ErrorLine error={decide.error} />}

      <VersionItems
        snapshot={version.snapshot}
        imageUrl={imageUrl(projectId, number)}
        aside={(item) => rejecting === item.itemId ? (
          <form className="space-y-2" onSubmit={(event) => {
            event.preventDefault();
            record(item, "rejected", String(new FormData(event.currentTarget).get("comment")));
          }}>
            <Textarea name="comment" required maxLength={1000} autoFocus placeholder="What would you like changed?" aria-label={`Why reject ${item.name}`} />
            <div className="flex gap-2">
              <Button type="submit" size="sm" variant="primary" disabled={decide.isPending}>Reject</Button>
              <Button size="sm" variant="ghost" onClick={() => setRejecting(null)}>Cancel</Button>
            </div>
          </form>
        ) : (
          <div className="space-y-2">
            <DecisionBadge decision={decisions.get(item.itemId)} />
            <div className="flex gap-2">
              <Button size="sm" variant={decisions.get(item.itemId)?.decision === "approved" ? "secondary" : "primary"} disabled={decide.isPending} onClick={() => record(item, "approved")} aria-label={`Approve ${item.name}`}>Approve</Button>
              <Button size="sm" disabled={decide.isPending} onClick={() => setRejecting(item.itemId)} aria-label={`Reject ${item.name}`}>Reject</Button>
            </div>
          </div>
        )}
      />

      {reviewed === total ? <SignPanel projectId={projectId} version={version} /> : (
        <p className="mt-6 text-center text-muted">Decide on every item to sign this version. {total - reviewed} left.</p>
      )}
    </>
  );
}

function SignPanel({ projectId, version }: { projectId: string; version: Version }) {
  const navigate = useNavigate();
  const sign = useSign(projectId, version.number, () => navigate(`/portal/projects/${projectId}/versions/${version.number}`));
  const money = (cents: number) => formatMoney(cents, version.snapshot.currency);
  const approved = version.decisions.filter((decision) => decision.decision === "approved").length;
  return (
    <Card className="mt-6 p-5">
      <h2 className="font-semibold">Sign version {version.number}</h2>
      <p className="mt-1 text-muted">
        You approve {approved} of {version.snapshot.items.length} items, {money(approvedTotal(version))} in total. Once signed, this version can't be changed.
      </p>
      <form className="mt-4 space-y-4" onSubmit={(event) => {
        event.preventDefault();
        if (!sign.isPending) sign.mutate({ name: String(new FormData(event.currentTarget).get("name")), revision: version.revision, agree: true });
      }}>
        <Field label="Your full name"><Input name="name" required maxLength={120} autoComplete="name" /></Field>
        <label className="flex items-start gap-2">
          <Checkbox name="agree" required className="mt-1 shrink-0" />
          <span>{SIGN_STATEMENT}</span>
        </label>
        {sign.error && <ErrorLine error={sign.error} />}
        <Button type="submit" variant="primary" disabled={sign.isPending}>Sign version {version.number}</Button>
      </form>
    </Card>
  );
}

/** A refused change; a 409 has already reloaded the version, so the message is all that's needed. */
const ErrorLine = ({ error }: { error: Error }) => <p className="mb-3 text-[13px] text-danger">{error.message}</p>;
