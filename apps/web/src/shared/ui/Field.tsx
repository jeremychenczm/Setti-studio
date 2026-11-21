import type { FormEvent, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from "react";
import { cx } from "./cx";

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** What the browser would say about an invalid field, in English. */
function englishMessage(field: Control) {
  const { validity } = field;
  if (validity.valueMissing) return field.type === "checkbox" ? "Please tick this box to continue." : field instanceof HTMLSelectElement ? "Please choose one from the list." : "Please fill in this field.";
  if (validity.typeMismatch) return field.type === "url" ? "Please enter a full web address, starting with https://." : "Please enter a valid email address.";
  if (validity.tooShort && !(field instanceof HTMLSelectElement)) return `Please use at least ${field.minLength} characters.`;
  if (field instanceof HTMLInputElement) {
    if (validity.badInput) return "Please enter a number.";
    if (validity.rangeUnderflow) return `Please enter ${field.min} or more.`;
    if (validity.rangeOverflow) return `Please enter ${field.max} or less.`;
    if (validity.stepMismatch) {
      const places = field.step.split(".")[1]?.length ?? 0;
      return places === 0 ? "Please enter a whole number." : `Please use at most ${places} decimal place${places === 1 ? "" : "s"}.`;
    }
  }
  return "Please check this field.";
}

/**
 * Browsers word their validation bubbles in the browser's language; Setti is English everywhere.
 * Runs on submit (invalid) and on every edit, because a bubble still on screen re-reads the message as
 * the user types. Clearing first lets the browser judge the new value; only a still-invalid field gets
 * the English message back, so a fixed field never stays blocked.
 */
function speakEnglish(event: FormEvent<Control>) {
  const field = event.currentTarget;
  field.setCustomValidity("");
  if (!field.validity.valid) field.setCustomValidity(englishMessage(field));
}

const english = { onInvalid: speakEnglish, onInput: speakEnglish };

const control = "w-full rounded-ui border border-line bg-surface px-3 outline-none focus:border-ink";

/** A field's caption; Field uses it, and so does a control that isn't a single input (a calendar). */
export const Label = ({ children }: { children: ReactNode }) => <span className="mb-1 block text-[13px] font-medium">{children}</span>;

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <label className="block">
      <Label>{label}</Label>
      {children}
      {error && <span className="mt-1 block text-[12px] text-danger">{error}</span>}
      {!error && hint && <span className="mt-1 block text-[12px] text-muted">{hint}</span>}
    </label>
  );
}

export const Input = ({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) => (
  <input className={cx(control, "h-9", className)} {...english} {...props} />
);

export const Textarea = ({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea className={cx(control, "min-h-20 py-2", className)} {...english} {...props} />
);

export const Select = ({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select className={cx(control, "h-9", className)} {...english} {...props} />
);

/** A checkbox whose "required" message is English too. */
export const Checkbox = ({ className, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) => (
  <input type="checkbox" className={cx("h-4 w-4 accent-[var(--action)]", className)} {...english} {...props} />
);
