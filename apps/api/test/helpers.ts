import { randomUUID } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";

/** Requests to Better Auth must come from the web app's origin. */
export const ORIGIN = { origin: process.env.WEB_ORIGIN ?? "http://localhost:5173" };

/** The session cookie a response set, ready to send back. */
export function cookieFrom(response: LightMyRequestResponse): string {
  const set = response.headers["set-cookie"];
  return (Array.isArray(set) ? set : [set ?? ""]).map((cookie) => cookie.split(";")[0]).join("; ");
}

export async function signUp(app: FastifyInstance) {
  const email = `test-${randomUUID()}@example.com`;
  const password = "a-long-test-password";
  const response = await app.inject({ method: "POST", url: "/api/auth/sign-up/email", headers: ORIGIN, payload: { name: "Test Designer", email, password } });
  if (response.statusCode !== 200) throw new Error(`sign-up failed: ${response.body}`);
  return { email, password, cookie: cookieFrom(response) };
}

/** A fresh user with their own studio: what every database test starts from. */
export async function signUpWithStudio(app: FastifyInstance, studioName = "Test Studio") {
  const user = await signUp(app);
  const response = await app.inject({ method: "POST", url: "/api/studios", headers: { ...ORIGIN, cookie: user.cookie }, payload: { name: studioName } });
  if (response.statusCode !== 201) throw new Error(`create studio failed: ${response.body}`);
  return { ...user, studio: response.json() as { id: string; name: string; role: string } };
}
