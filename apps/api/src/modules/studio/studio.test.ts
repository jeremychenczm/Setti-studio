import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../app.js";
import { cookieFrom, ORIGIN, signUpWithStudio } from "../../../test/helpers.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

describe("studio", () => {
  it("makes the creator the owner, and a new sign-in (cookie or bearer) works in that studio", async () => {
    const { email, password, studio } = await signUpWithStudio(app, "Harbor Interiors");
    expect(studio.role).toBe("owner");

    const signIn = await app.inject({ method: "POST", url: "/api/auth/sign-in/email", headers: ORIGIN, payload: { email, password } });
    const token = signIn.headers["set-auth-token"];
    expect(token).toBeTruthy();

    for (const headers of [{ cookie: cookieFrom(signIn) }, { authorization: `Bearer ${token}` }]) {
      const me = (await app.inject({ method: "GET", url: "/api/me", headers })).json();
      expect(me.studio).toEqual({ id: studio.id, name: "Harbor Interiors", role: "owner" });
    }
  });

  it("lets two studios share a name", async () => {
    const first = await signUpWithStudio(app, "Same Name Studio");
    const second = await signUpWithStudio(app, "Same Name Studio");
    expect(second.studio.id).not.toBe(first.studio.id);
  });
});
