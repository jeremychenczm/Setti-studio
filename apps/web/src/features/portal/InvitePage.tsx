import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { InvitationInfo } from "@setti/contracts";
import { BrandMark, Button, Card, Field, Input } from "../../shared/ui";
import { meQuery, signIn, signUp } from "../auth/api";
import { useAcceptInvitation, useInvitation } from "./api";

/**
 * Where an invite link lands. Signed out: create an account or sign in, then accept. Signed in: say
 * which account will accept and whom the invite was sent to, so nobody accepts as the wrong person.
 */
export function InvitePage() {
  const { token = "" } = useParams();
  const invitation = useInvitation(token);
  if (invitation.error) return <Frame title="This invite link isn't valid">Ask your designer to send you a new one.</Frame>;
  if (!invitation.data) return null;
  if (!invitation.data.usable) {
    return (
      <Frame title="This invite has already been used">
        If you accepted it, <Link to="/sign-in" className="underline">sign in</Link> to see the project. Otherwise ask {invitation.data.studioName} for a new link.
      </Frame>
    );
  }
  return <Accept token={token} invitation={invitation.data} />;
}

function Accept({ token, invitation }: { token: string; invitation: InvitationInfo }) {
  const me = useQuery({ ...meQuery, retry: false });
  const accept = useAcceptInvitation(token);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"sign-up" | "sign-in">("sign-up");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const intro = `${invitation.studioName} invited you to review ${invitation.projectName}.`;

  const join = () => accept.mutate(undefined, {
    onSuccess: async (project) => {
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      navigate(`/portal/projects/${project.id}`);
    },
  });

  if (me.isPending) return null;
  if (me.data) {
    return (
      <Frame title="You're invited" intro={intro}>
        <p className="text-[13px] text-muted">Signed in as {me.data.user.email} · this invite was sent to {invitation.email}</p>
        {accept.error && <p className="mt-3 text-[13px] text-danger">{accept.error.message}</p>}
        <Button variant="primary" className="mt-4 w-full" disabled={accept.isPending} onClick={join}>Accept and open the project</Button>
      </Frame>
    );
  }

  // Signed out: an account first (sign-up signs in straight away), then accept.
  const submit = async (form: FormData) => {
    setError(null);
    setBusy(true);
    try {
      const email = String(form.get("email"));
      const password = String(form.get("password"));
      if (mode === "sign-up") await signUp({ name: String(form.get("name")), email, password });
      else await signIn({ email, password });
      await queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
      join();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Frame title={mode === "sign-up" ? "Create your account" : "Sign in"} intro={intro}>
      <form className="space-y-4" onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}>
        {mode === "sign-up" && <Field label="Your name"><Input name="name" required autoComplete="name" autoFocus /></Field>}
        <Field label="Email"><Input name="email" type="email" required autoComplete="email" defaultValue={invitation.email} /></Field>
        <Field label="Password" hint={mode === "sign-up" ? "At least 8 characters." : undefined}>
          <Input name="password" type="password" required minLength={mode === "sign-up" ? 8 : undefined} autoComplete={mode === "sign-up" ? "new-password" : "current-password"} />
        </Field>
        {(error ?? accept.error?.message) && <p className="text-[13px] text-danger">{error ?? accept.error?.message}</p>}
        <Button type="submit" variant="primary" className="w-full" disabled={busy || accept.isPending}>
          {mode === "sign-up" ? "Create account and open the project" : "Sign in and open the project"}
        </Button>
      </form>
      <p className="mt-4 text-center text-[13px] text-muted">
        {mode === "sign-up" ? "Already have an account? " : "New here? "}
        <button type="button" className="text-ink underline" onClick={() => setMode(mode === "sign-up" ? "sign-in" : "sign-up")}>
          {mode === "sign-up" ? "Sign in" : "Create an account"}
        </button>
      </p>
    </Frame>
  );
}

function Frame({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <BrandMark />
      <Card className="mt-6 w-full max-w-sm p-6">
        <h1 className="text-[18px] font-semibold">{title}</h1>
        {intro && <p className="mt-1 text-muted">{intro}</p>}
        <div className="mt-5">{children}</div>
      </Card>
    </main>
  );
}
