import { useNavigate } from "react-router";
import type { ProjectStatus } from "@setti/contracts";
import { Button, Dialog, Field, Select } from "../../shared/ui";
import { useCreateProject } from "./api";
import { DateFields, DetailFields, readDates, readDetails } from "./ProjectFields";
import { STATUS_ORDER, STATUSES } from "./status";

/** Mounted only while open, so every opening starts from an empty form. A new project opens its overview. */
export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const create = useCreateProject();

  return (
    <Dialog
      title="New project"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="new-project" variant="primary" disabled={create.isPending}>Create project</Button>
        </>
      }
    >
      <form
        id="new-project"
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          create.mutate(
            { ...readDetails(form), ...readDates(form), status: form.get("status") as ProjectStatus },
            { onSuccess: (project) => navigate(`/projects/${project.id}`) },
          );
        }}
      >
        <DetailFields />
        <Field label="Status">
          <Select name="status" defaultValue="planned">
            {STATUS_ORDER.map((status) => <option key={status} value={status}>{STATUSES[status].label}</option>)}
          </Select>
        </Field>
        <DateFields />
        {create.error && <p className="text-[13px] text-danger">{create.error.message}</p>}
      </form>
    </Dialog>
  );
}
