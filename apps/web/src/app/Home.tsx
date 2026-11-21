import { useQuery } from "@tanstack/react-query";
import { Health } from "@setti/contracts";
import { api } from "../shared/api/client";

/** Placeholder until the projects list arrives in Step 4: shows the API is reachable. */
export function Home() {
  const health = useQuery({ queryKey: ["health"], queryFn: () => api("/health", Health) });

  return (
    <main className="p-8">
      <h1 className="text-[22px] font-semibold">Setti</h1>
      <p className="mt-2 text-muted">
        {health.data ? `API ${health.data.service} is up · ${health.data.time}` : health.error ? String(health.error) : "Connecting to the API…"}
      </p>
    </main>
  );
}
