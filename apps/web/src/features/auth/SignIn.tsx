import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { Field, Input } from "../../shared/ui";
import { AuthLayout } from "./AuthLayout";
import { signIn } from "./api";

export function SignIn() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: signIn,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["me"] });
      navigate("/");
    },
  });

  return (
    <AuthLayout
      title="Sign in"
      submitLabel="Sign in"
      busy={mutation.isPending}
      error={mutation.error?.message}
      onSubmit={(form) => mutation.mutate({ email: String(form.get("email")), password: String(form.get("password")) })}
      footer={<>New to Setti? <Link to="/sign-up" className="text-ink underline">Create an account</Link></>}
    >
      <Field label="Email">
        <Input name="email" type="email" required autoComplete="email" autoFocus />
      </Field>
      <Field label="Password">
        <Input name="password" type="password" required autoComplete="current-password" />
      </Field>
    </AuthLayout>
  );
}
