import { useEffect, useState } from "react";
import { Health } from "@setti/contracts";

export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((response) => response.json())
      .then((body) => setHealth(Health.parse(body)))
      .catch((reason: unknown) => setError(String(reason)));
  }, []);

  return (
    <main className="p-8 font-sans">
      <h1 className="text-2xl">Setti</h1>
      <p>{health ? `API ${health.service} is up · ${health.time}` : error ?? "Connecting to the API…"}</p>
    </main>
  );
}
