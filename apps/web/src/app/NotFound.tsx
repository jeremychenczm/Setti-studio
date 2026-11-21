import { Link } from "react-router";
import { EmptyState } from "../shared/ui";

/** Any address the router doesn't know. "/" sends people to their projects or to sign-in. */
export const NotFound = () => (
  <main className="flex min-h-screen items-center justify-center px-4">
    <EmptyState title="Page not found" text="The address may be mistyped, or the page has moved." action={<Link to="/" className="underline">Go to Setti</Link>} />
  </main>
);
