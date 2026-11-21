import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { SIGN_STATEMENT, type Version, type VersionSummary } from "@setti/contracts";
import { buildApp } from "../../app.js";
import { studioMembers } from "../../shared/auth/index.js";
import { db } from "../../shared/db/client.js";
import { ORIGIN, signUp, signUpWithStudio } from "../../../test/helpers.js";
import { receiptHashOf } from "./signing.js";
import { canonicalJson, sha256 } from "./versions.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());

type Person = { cookie: string; email?: string };
const call = (as: Person, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url, payload, headers: { ...ORIGIN, cookie: as.cookie, "user-agent": "signing-test" } });

/** A studio with a project of three priced items, sent as V1, and a client who accepted an invite. */
async function setUp() {
  const designer = await signUpWithStudio(app);
  const project = (await call(designer, "POST", "/api/projects", { name: "Harbor Loft" })).json() as { id: string };
  for (const [name, price] of [["Sofa", 120000], ["Rug", 45000], ["Design fee", 300000]] as const) {
    await call(designer, "POST", `/api/projects/${project.id}/items`, { type: name === "Design fee" ? "service" : "product", name, unitPrice: price });
  }
  const invited = `client-${randomUUID()}@example.com`;
  const { url } = (await call(designer, "POST", `/api/projects/${project.id}/invitations`, { name: "Ava Chen", email: invited })).json() as { url: string };
  const client = await signUp(app);
  await call(client, "POST", `/api/invitations/${url.split("/").pop()}/accept`);
  const sent = (await call(designer, "POST", `/api/projects/${project.id}/versions`)).json() as VersionSummary;
  const base = `/api/portal/projects/${project.id}/versions/${sent.number}`;
  const version = (await call(client, "GET", base)).json() as Version;
  return { designer, client, invited, project, base, version, items: version.snapshot.items.map((item) => item.itemId) };
}

const decide = (as: Person, base: string, itemId: string, decision: "approved" | "rejected", comment = "") =>
  call(as, "PUT", `${base}/items/${itemId}/decision`, { decision, comment });
const signAs = (as: Person, base: string, revision: number, name = "Ava Chen") => call(as, "POST", `${base}/sign`, { name, revision, agree: true });

describe("decisions and signing", () => {
  it("signs only when every item is decided, at the revision the client saw", async () => {
    const { client, base, items } = await setUp();
    expect((await decide(client, base, items[0]!, "rejected")).statusCode).toBe(400); // a rejection says why
    await decide(client, base, items[0]!, "approved");
    const afterOne = (await decide(client, base, items[1]!, "rejected", "Too dark for the room")).json() as Version;
    expect((await signAs(client, base, afterOne.revision)).statusCode).toBe(400); // one item left

    const seen = (await decide(client, base, items[2]!, "approved")).json() as Version;
    await decide(client, base, items[2]!, "rejected", "Changed my mind"); // a decision after the page was loaded…
    expect((await signAs(client, base, seen.revision)).statusCode).toBe(409); // …makes that view stale
  });

  it("locks the version once signed, and keeps a receipt that checks out", async () => {
    const { designer, client, invited, project, base, items } = await setUp();
    await decide(client, base, items[0]!, "approved");
    await decide(client, base, items[1]!, "rejected", "Too dark");
    const ready = (await decide(client, base, items[2]!, "approved")).json() as Version;
    const signed = (await signAs(client, base, ready.revision, "Ava M. Chen")).json() as Version;

    expect(signed.status).toBe("signed");
    const receipt = signed.signature!;
    expect(receipt).toMatchObject({ name: "Ava M. Chen", accountEmail: client.email, invitedEmail: invited, statement: SIGN_STATEMENT, userAgent: "signing-test", snapshotHash: signed.snapshotHash });
    expect(receipt.decisions.map((d) => [d.itemId, d.decision, d.comment])).toEqual([[items[0], "approved", ""], [items[1], "rejected", "Too dark"], [items[2], "approved", ""]]);
    expect(receiptHashOf(receipt)).toBe(receipt.receiptHash); // anyone holding the receipt can check its seal

    // Locked: no more decisions, no second signature, no withdrawing.
    expect((await decide(client, base, items[0]!, "rejected", "Too late")).statusCode).toBe(409);
    expect((await signAs(client, base, signed.revision)).statusCode).toBe(409);
    expect((await call(designer, "POST", `/api/projects/${project.id}/versions/1/withdraw`)).statusCode).toBe(409);

    // The studio sees the same receipt, and it doesn't move when the items change afterwards.
    const item = (await call(designer, "GET", `/api/items/${items[0]}`)).json() as { version: number };
    await app.inject({ method: "PATCH", url: `/api/items/${items[0]}`, headers: { ...ORIGIN, cookie: designer.cookie }, payload: { unitPrice: 1, version: item.version } });
    const later = (await call(designer, "GET", `/api/projects/${project.id}/versions/1`)).json() as Version;
    expect(later.signature).toEqual(receipt);
    expect(later.snapshot).toEqual(signed.snapshot);
    expect(sha256(canonicalJson(later.snapshot))).toBe(later.snapshotHash);
  });

  it("never ends up both signed and withdrawn when V2 is sent while V1 is being signed", async () => {
    for (let round = 0; round < 20; round += 1) {
      const { designer, client, project, base, items } = await setUp();
      for (const itemId of items) await decide(client, base, itemId, "approved");
      const { revision } = (await call(client, "GET", base)).json() as Version;
      const [sendV2, signV1] = await Promise.all([call(designer, "POST", `/api/projects/${project.id}/versions`), signAs(client, base, revision)]);
      const v1 = (await call(designer, "GET", `/api/projects/${project.id}/versions/1`)).json() as Version;
      const v2 = (await call(designer, "GET", `/api/projects/${project.id}/versions/2`)).json() as Version;
      expect(sendV2.statusCode, sendV2.body).toBe(201);
      // V2 is always compared with what was really signed: V1 if its signature landed first, nothing otherwise.
      if (v1.status === "signed") expect([signV1.statusCode, v1.signature !== null, v1.withdrawnAt, v2.snapshot.basedOn]).toEqual([200, true, null, 1]);
      else expect([v1.status, signV1.statusCode, v1.signature, v2.snapshot.basedOn]).toEqual(["withdrawn", 409, null, null]);
    }
  }, 120_000);

  it("keeps decisions to the invited client of that project, not the studio's team or other clients", async () => {
    const first = await setUp();
    const second = await setUp();
    // A client of another project can't see or decide on this one; a withdrawn version is gone for the client.
    expect((await call(second.client, "GET", first.base)).statusCode).toBe(404);
    expect((await decide(second.client, first.base, first.items[0]!, "approved")).statusCode).toBe(404);
    await call(first.designer, "POST", `/api/projects/${first.project.id}/versions/1/withdraw`);
    expect((await call(first.client, "GET", first.base)).statusCode).toBe(404);

    // Someone who is both the client and on the studio's team can't approve as the client.
    const { designer, client, project, base, items } = await setUp();
    const studio = (await call(designer, "GET", "/api/me")).json() as { studio: { id: string } };
    const me = (await call(client, "GET", "/api/me")).json() as { user: { id: string } };
    await db.insert(studioMembers).values({ id: randomUUID(), organizationId: studio.studio.id, userId: me.user.id, role: "member", createdAt: new Date() });
    expect((await decide(client, base, items[0]!, "approved")).statusCode).toBe(403);
    expect((await call(designer, "GET", `/api/projects/${project.id}/versions/1`)).json().decisions).toEqual([]);
  });

  it("builds V2 on the signed V1: unchanged items keep their decision, only changes and new items need one", async () => {
    const { designer, client, project, base, items: [sofa, rug, fee] } = await setUp();
    await decide(client, base, sofa!, "approved");
    await decide(client, base, rug!, "rejected", "Too dark");
    const ready = (await decide(client, base, fee!, "approved")).json() as Version;
    const v1 = (await signAs(client, base, ready.revision)).json() as Version;

    // After signing: the sofa's price changes, the fee is saved without a visible change, the rug goes, a lamp is new.
    const patch = async (id: string, body: object) => {
      const item = (await call(designer, "GET", `/api/items/${id}`)).json() as { version: number };
      return app.inject({ method: "PATCH", url: `/api/items/${id}`, headers: { ...ORIGIN, cookie: designer.cookie }, payload: { ...body, version: item.version } });
    };
    expect((await patch(sofa!, { unitPrice: 135000 })).statusCode).toBe(200);
    expect((await patch(fee!, { description: "" })).statusCode).toBe(200); // a save that changes nothing the client sees
    expect((await call(designer, "POST", `/api/items/${rug}/remove`)).statusCode).toBe(200);
    const lamp = (await call(designer, "POST", `/api/projects/${project.id}/items`, { type: "product", name: "Lamp", unitPrice: 9000 })).json() as { id: string };

    const sent = (await call(designer, "POST", `/api/projects/${project.id}/versions`)).json() as VersionSummary;
    const v2Base = `/api/portal/projects/${project.id}/versions/${sent.number}`;
    const v2 = (await call(client, "GET", v2Base)).json() as Version;
    expect(v2.snapshot.basedOn).toBe(1);
    expect(v2.snapshot.items.map((item) => [item.itemId, item.change])).toEqual([[sofa, "changed"], [fee, "same"], [lamp.id, "new"]]);
    expect(v2.snapshot.removed.map((item) => [item.itemId, item.lineTotal])).toEqual([[rug, 45000]]);
    expect(v2.decisions.map((decision) => [decision.itemId, decision.decision, decision.carriedFrom])).toEqual([[fee, "approved", 1]]);

    // Only the changed sofa and the new lamp still need a decision.
    expect((await signAs(client, v2Base, v2.revision)).json().message).toContain("2 left");
    await decide(client, v2Base, sofa!, "approved");
    const v2Ready = (await decide(client, v2Base, lamp.id, "approved")).json() as Version;
    const v2Signed = (await signAs(client, v2Base, v2Ready.revision)).json() as Version;
    expect(v2Signed.status).toBe("signed");
    expect(v2Signed.signature!.decisions.find((decision) => decision.itemId === fee)?.carriedFrom).toBe(1);

    // V1 and its receipt are untouched.
    const v1Again = (await call(designer, "GET", `/api/projects/${project.id}/versions/1`)).json() as Version;
    expect([v1Again.snapshot, v1Again.signature]).toEqual([v1.snapshot, v1.signature]);
  });

  it("flags an item as changed on the Items page exactly when the next version would ask again", async () => {
    const { designer, client, project, base, items: [sofa, rug, fee] } = await setUp();
    for (const itemId of [sofa!, rug!, fee!]) await decide(client, base, itemId, "approved");
    await signAs(client, base, ((await call(client, "GET", base)).json() as Version).revision);
    const edit = async (id: string, body: object) => {
      const item = (await call(designer, "GET", `/api/items/${id}`)).json() as { version: number };
      await app.inject({ method: "PATCH", url: `/api/items/${id}`, headers: { ...ORIGIN, cookie: designer.cookie }, payload: { ...body, version: item.version } });
    };
    await edit(sofa!, { unitCost: 50000 }); // invisible to the client
    await edit(rug!, { unitPrice: 47000 }); // visible
    await call(designer, "POST", `/api/items/${fee}/remove`);
    await call(designer, "POST", `/api/items/${fee}/restore`); // back as it was

    const statuses = (await call(designer, "GET", `/api/projects/${project.id}/item-status`)).json() as Array<{ itemId: string; state: string; changed: boolean }>;
    const byId = new Map(statuses.map((status) => [status.itemId, [status.state, status.changed]]));
    expect([byId.get(sofa!), byId.get(rug!), byId.get(fee!)]).toEqual([["approved", false], ["approved", true], ["approved", false]]);

    const sent = (await call(designer, "POST", `/api/projects/${project.id}/versions`)).json() as VersionSummary;
    const v2 = (await call(designer, "GET", `/api/projects/${project.id}/versions/${sent.number}`)).json() as Version;
    expect(v2.snapshot.items.map((item) => [item.itemId, item.change])).toEqual([[sofa, "same"], [rug, "changed"], [fee, "same"]]);
  });
});
