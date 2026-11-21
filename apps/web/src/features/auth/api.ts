import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { Me, Studio, type CreateStudio } from "@setti/contracts";
import { api } from "../../shared/api/client";

/** Better Auth's own endpoints answer errors as { message }; surface that message. */
async function authPost(path: string, body: Record<string, string> = {}) {
  const response = await fetch(`/api/auth${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as { message?: string } | null;
    throw new Error(error?.message ?? "Something went wrong. Try again.");
  }
}

export const signUp = (input: { name: string; email: string; password: string }) => authPost("/sign-up/email", input);
export const signIn = (input: { email: string; password: string }) => authPost("/sign-in/email", input);
export const signOut = () => authPost("/sign-out");
export const createStudio = (input: CreateStudio) => api("/studios", Studio, { method: "POST", body: input });

export const meQuery = { queryKey: ["me"], queryFn: () => api("/me", Me) };
export const useMe = () => useQuery(meQuery);

/** Sign out, forget every cached answer, and go to the sign-in page. */
export function useSignOut() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return async () => {
    await signOut();
    queryClient.clear();
    navigate("/sign-in");
  };
}
