import { useState } from "react";
import { FolderOpen } from "lucide-react";
import { Button, Card, Chip, Dialog, EmptyState, Field, Input, Menu, PageHeader, Select, Textarea } from "../shared/ui";

/** Development-only page listing every base component (/dev/ui). */
export function UiCatalog() {
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <main className="mx-auto max-w-3xl space-y-10 p-8">
      <PageHeader title="UI components" subtitle="Base components and tokens. Development only." actions={<Button variant="primary">Primary action</Button>} />

      <section className="space-y-3">
        <h2 className="font-semibold">Buttons</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary">Primary</Button>
          <Button>Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">Danger</Button>
          <Button size="sm">Small</Button>
          <Button disabled>Disabled</Button>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">Chips</h2>
        <div className="flex flex-wrap gap-2">
          <Chip dot>Planned</Chip>
          <Chip tone="info" dot>Active</Chip>
          <Chip tone="warning" dot>On hold</Chip>
          <Chip tone="success" dot>Completed</Chip>
          <Chip tone="danger" dot>Cancelled</Chip>
          <Chip tone="brand" dot>Brand highlight (rare)</Chip>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">Fields</h2>
        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <Field label="Project name" hint="Shown to your client.">
            <Input placeholder="Harbor Loft" />
          </Field>
          <Field label="Status">
            <Select defaultValue="planned">
              <option value="planned">Planned</option>
              <option value="active">Active</option>
            </Select>
          </Field>
          <Field label="Client name" error="Enter the client's name.">
            <Input />
          </Field>
          <Field label="Scope">
            <Textarea placeholder="Kitchen and dining" />
          </Field>
        </Card>
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">Menu and dialog</h2>
        <div className="flex items-center gap-3">
          <Menu items={[{ label: "Rename", onSelect: () => {} }, { label: "Archive", onSelect: () => {}, danger: true }]} />
          <Button onClick={() => setDialogOpen(true)}>Open dialog</Button>
        </div>
        {dialogOpen && (
          <Dialog
            title="New project"
            onClose={() => setDialogOpen(false)}
            footer={
              <>
                <Button onClick={() => setDialogOpen(false)}>Cancel</Button>
                <Button variant="primary">Create project</Button>
              </>
            }
          >
            <Field label="Project name">
              <Input autoFocus />
            </Field>
          </Dialog>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="font-semibold">Empty state</h2>
        <Card>
          <EmptyState icon={<FolderOpen size={28} />} title="No projects yet" text="Create your first project to start adding items." action={<Button variant="primary">New project</Button>} />
        </Card>
      </section>
    </main>
  );
}
