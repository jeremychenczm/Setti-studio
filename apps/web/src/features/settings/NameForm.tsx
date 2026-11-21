import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Button, Card, Field, Input } from "../../shared/ui";

/** One name and a Save button; Save is off until the name actually changes. */
export function NameForm({ label, value, save }: { label: string; value: string; save: (name: string) => Promise<unknown> }) {
  const [name, setName] = useState(value);
  const mutation = useMutation({ mutationFn: save });
  const changed = name.trim() !== "" && name.trim() !== value;

  return (
    <Card className="p-5">
      <form
        className="max-w-sm space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          mutation.mutate(name.trim());
        }}
      >
        <Field label={label}>
          <Input
            value={name}
            required
            maxLength={80}
            onChange={(event) => {
              setName(event.target.value);
              mutation.reset();
            }}
          />
        </Field>
        {mutation.error && <p className="text-[13px] text-danger">{mutation.error.message}</p>}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={!changed || mutation.isPending}>Save</Button>
          {mutation.isSuccess && <span className="text-[13px] text-muted">Saved</span>}
        </div>
      </form>
    </Card>
  );
}
