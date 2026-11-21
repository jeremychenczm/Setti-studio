import { useQueryClient } from "@tanstack/react-query";
import { Me, Studio } from "@setti/contracts";
import { api } from "../../shared/api/client";
import { PageHeader } from "../../shared/ui";
import { meQuery, useMe } from "../auth/api";
import { NameForm } from "./NameForm";

/** Save, then re-read /api/me so the sidebar and every page show the new name. */
function useAfterSave() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
}

export function AccountSettings() {
  const me = useMe().data;
  const refresh = useAfterSave();
  if (!me) return null;
  return (
    <>
      <PageHeader title="My account" subtitle={`Signed in as ${me.user.email}`} />
      <NameForm label="Your name" value={me.user.name} save={(name) => api("/me", Me, { method: "PATCH", body: { name } }).then(refresh)} />
    </>
  );
}

export function StudioSettings() {
  const studio = useMe().data?.studio;
  const refresh = useAfterSave();
  if (!studio) return null;
  return (
    <>
      <PageHeader title="Studio" />
      <NameForm label="Studio name" value={studio.name} save={(name) => api("/studio", Studio, { method: "PATCH", body: { name } }).then(refresh)} />
    </>
  );
}
