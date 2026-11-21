import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { Field, Input } from "../../shared/ui";
import { AuthLayout } from "./AuthLayout";
import { createStudio } from "./api";

export function CreateStudio() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: createStudio,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      navigate("/");
    },
  });

  return (
    <AuthLayout
      title="Name your studio"
      subtitle="Projects, clients and payments all belong to your studio."
      submitLabel="Create studio"
      busy={mutation.isPending}
      error={mutation.error?.message}
      onSubmit={(form) => mutation.mutate({ name: String(form.get("name")) })}
    >
      <Field label="Studio name">
        <Input name="name" required maxLength={80} autoFocus placeholder="Harbor Interiors" />
      </Field>
    </AuthLayout>
  );
}
