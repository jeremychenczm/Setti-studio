import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { signOut, useMe } from "../features/auth/api";
import { Button } from "../shared/ui";

/** Placeholder until the shell (Step 3) and the projects list (Step 4) arrive. */
export function Home() {
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const leave = async () => {
    await signOut();
    queryClient.clear();
    navigate("/sign-in");
  };

  return (
    <main className="p-8">
      <h1 className="text-[22px] font-semibold">{me.data?.studio?.name}</h1>
      <p className="mt-1 text-muted">Signed in as {me.data?.user.name} ({me.data?.user.email}) · {me.data?.studio?.role}</p>
      <Button className="mt-4" onClick={leave}>Sign out</Button>
    </main>
  );
}
