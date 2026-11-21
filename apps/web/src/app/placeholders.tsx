import { PageHeader } from "../shared/ui";

/** A temporary settings page so the shell can be checked; Step 5 replaces it. */
export const SettingsPlaceholder = ({ title }: { title: string }) => <PageHeader title={title} subtitle="This settings page arrives in Step 5." />;
