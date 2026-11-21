import type { FormEvent, ReactNode } from "react";
import { BrandMark, Button, Card } from "../../shared/ui";

/** The centered card every sign-in step uses. */
export function AuthLayout({ title, subtitle, error, submitLabel, busy, onSubmit, children, footer }: {
  title: string;
  subtitle?: string;
  error?: string | null;
  submitLabel: string;
  busy: boolean;
  onSubmit: (form: FormData) => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit(new FormData(event.currentTarget));
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4 py-10">
      <BrandMark />
      <Card className="mt-6 w-full max-w-sm p-6">
        <h1 className="text-[18px] font-semibold">{title}</h1>
        {subtitle && <p className="mt-1 text-muted">{subtitle}</p>}
        <form onSubmit={submit} className="mt-5 space-y-4">
          {children}
          {error && <p className="text-[13px] text-danger">{error}</p>}
          <Button type="submit" variant="primary" className="w-full" disabled={busy}>
            {submitLabel}
          </Button>
        </form>
      </Card>
      {footer && <p className="mt-4 text-muted">{footer}</p>}
    </main>
  );
}
