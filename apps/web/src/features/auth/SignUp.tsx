import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router";
import { Field, Input } from "../../shared/ui";
import { AuthLayout } from "./AuthLayout";
import { signUp } from "./api";

export function SignUp() {
  const navigate = useNavigate();
  const mutation = useMutation({ mutationFn: signUp, onSuccess: () => navigate("/create-studio") });

  return (
    <AuthLayout
      title="Create your account"
      submitLabel="Create account"
      busy={mutation.isPending}
      error={mutation.error?.message}
      onSubmit={(form) => mutation.mutate({ name: String(form.get("name")), email: String(form.get("email")), password: String(form.get("password")) })}
      footer={<>Already have an account? <Link to="/sign-in" className="text-ink underline">Sign in</Link></>}
    >
      <Field label="Your name">
        <Input name="name" required autoComplete="name" autoFocus />
      </Field>
      <Field label="Email">
        <Input name="email" type="email" required autoComplete="email" />
      </Field>
      <Field label="Password" hint="At least 8 characters.">
        <Input name="password" type="password" required minLength={8} autoComplete="new-password" />
      </Field>
    </AuthLayout>
  );
}
