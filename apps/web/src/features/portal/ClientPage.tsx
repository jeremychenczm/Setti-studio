import { useState } from "react";
import { useParams } from "react-router";
import { Check, Copy, UserRound } from "lucide-react";
import type { ProjectClient } from "@setti/contracts";
import { relativeTime } from "../../shared/format";
import { Button, Card, EmptyState, Field, Input, Menu, PageHeader } from "../../shared/ui";
import { useClients, useInvite, useRevoke } from "./api";

/** Designer side: invite the client to this project, copy the link to send, see who has access. */
export function ClientPage() {
  const { projectId = "" } = useParams();
  const clients = useClients(projectId);
  const invite = useInvite(projectId);
  const revoke = useRevoke(projectId);
  const [link, setLink] = useState<string | null>(null);

  return (
    <>
      <PageHeader title="Client" subtitle="Invite your client to review and approve this project's items." />

      <Card className="p-5">
        <form
          className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            invite.mutate(
              { name: String(form.get("name")), email: String(form.get("email")) },
              { onSuccess: (created) => setLink(`${window.location.origin}${created.url}`) },
            );
            event.currentTarget.reset();
          }}
        >
          <Field label="Client name"><Input name="name" required maxLength={120} placeholder="Emma Lewis" /></Field>
          <Field label="Email"><Input name="email" type="email" required maxLength={200} placeholder="emma@example.com" /></Field>
          <Button type="submit" variant="primary" disabled={invite.isPending}>Create invite link</Button>
        </form>
        {invite.error && <p className="mt-3 text-[13px] text-danger">{invite.error.message}</p>}
        {link && <InviteLink link={link} />}
      </Card>

      <h2 className="mt-8 mb-2 px-1 font-medium">People</h2>
      <Card>
        {clients.data?.length ? (
          <ul className="divide-y divide-line">
            {clients.data.map((client) => <ClientRow key={client.id} client={client} onRevoke={() => revoke.mutate(client)} />)}
          </ul>
        ) : clients.data ? (
          <EmptyState icon={<UserRound size={28} />} title="No one invited yet" text="Create an invite link above and send it to your client." />
        ) : null}
      </Card>
      {revoke.error && <p className="mt-3 text-[13px] text-danger">{revoke.error.message}</p>}
    </>
  );
}

/** The link is shown once (only its hash is stored), so make copying it the obvious next step. */
function InviteLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-4 rounded-ui border border-line bg-canvas p-3">
      <p className="text-[13px] text-muted">Send this link to your client. It works once, and you won't see it again after leaving this page.</p>
      <div className="mt-2 flex items-center gap-2">
        <Input readOnly value={link} aria-label="Invite link" onFocus={(event) => event.currentTarget.select()} />
        <Button onClick={async () => {
          await navigator.clipboard.writeText(link);
          setCopied(true);
        }}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

function ClientRow({ client, onRevoke }: { client: ProjectClient; onRevoke: () => void }) {
  const detail = client.status === "invited"
    ? `Invited ${relativeTime(client.since)} · waiting for them to open the link`
    : `Joined ${relativeTime(client.since)}${client.accountEmail && client.accountEmail.toLowerCase() !== client.email.toLowerCase() ? ` · signed in as ${client.accountEmail}` : ""}`;
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{client.name} <span className="font-normal text-muted">· {client.email}</span></p>
        <p className="mt-0.5 truncate text-[13px] text-muted">{detail}</p>
      </div>
      <Menu
        label={`Actions for ${client.name}`}
        items={[{ label: client.status === "invited" ? "Withdraw invite" : "Remove access", danger: true, onSelect: onRevoke }]}
      />
    </li>
  );
}
