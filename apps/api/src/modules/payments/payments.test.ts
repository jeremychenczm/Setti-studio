import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import type { CheckoutStart, ClientPayments, Item, PaymentNode, ProjectPayments, Version, VersionSummary } from "@setti/contracts";
import { buildApp } from "../../app.js";
import { studioMembers } from "../../shared/auth/index.js";
import { db } from "../../shared/db/client.js";
import { ORIGIN, signUp, signUpWithStudio } from "../../../test/helpers.js";
import { fakeProvider } from "./providers/index.js";
import { paymentOperations } from "./schema.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
});
afterAll(() => app.close());
afterEach(() => {
  delete process.env.PAYMENT_PROVIDER;
});

type Person = { cookie: string };
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
const call = (as: Person, method: Method, url: string, payload?: object, key?: string) =>
  app.inject({ method, url, payload, headers: { ...ORIGIN, cookie: as.cookie, "user-agent": "payments-test", ...(key && { "idempotency-key": key }) } });
async function ok<T>(response: Awaited<ReturnType<typeof call>>, status = 200): Promise<T> {
  expect(response.statusCode, response.body).toBe(status);
  return response.json() as T;
}
const key = () => `key-${randomUUID()}`;

interface ItemSpec { type: Item["type"]; name: string; unitPrice: number; paymentTerms?: object[]; reject?: boolean }

/** A studio, a project with these items, a client who accepted an invite, approved (or rejected) each item and signed V1. */
async function signedProject(specs: ItemSpec[]) {
  const designer = await signUpWithStudio(app);
  const project = await ok<{ id: string }>(await call(designer, "POST", "/api/projects", { name: "Harbor Loft" }), 201);
  const ids: Record<string, string> = {};
  for (const spec of specs) {
    const body: Partial<ItemSpec> = { ...spec };
    delete body.reject;
    ids[spec.name] = (await ok<Item>(await call(designer, "POST", `/api/projects/${project.id}/items`, body), 201)).id;
  }
  const client = await invite(designer, project.id);
  await signVersion(designer, client, project.id, specs.filter((spec) => spec.reject).map((spec) => ids[spec.name]!));
  return { designer, client, project, ids };
}

async function invite(designer: Person, projectId: string) {
  const { url } = await ok<{ url: string }>(await call(designer, "POST", `/api/projects/${projectId}/invitations`, { name: "Ava Chen", email: `client-${randomUUID()}@example.com` }), 201);
  const client = await signUp(app);
  await ok(await call(client, "POST", `/api/invitations/${url.split("/").pop()}/accept`));
  return client;
}

/** Send the next version and have the client sign it, rejecting `rejected` and approving the rest. */
async function signVersion(designer: Person, client: Person, projectId: string, rejected: string[] = []) {
  const sent = await ok<VersionSummary>(await call(designer, "POST", `/api/projects/${projectId}/versions`), 201);
  const base = `/api/portal/projects/${projectId}/versions/${sent.number}`;
  let version = await ok<Version>(await call(client, "GET", base));
  for (const item of version.snapshot.items) {
    const decision = rejected.includes(item.itemId) ? { decision: "rejected", comment: "Not this one" } : { decision: "approved" };
    version = await ok<Version>(await call(client, "PUT", `${base}/items/${item.itemId}/decision`, decision));
  }
  await ok(await call(client, "POST", `${base}/sign`, { name: "Ava Chen", revision: version.revision, agree: true }));
}

const studioView = async (designer: Person, projectId: string) => ok<ProjectPayments>(await call(designer, "GET", `/api/projects/${projectId}/payments`));
const clientView = async (client: Person, projectId: string) => ok<ClientPayments>(await call(client, "GET", `/api/portal/projects/${projectId}/payments`));
const part = (view: { nodes: PaymentNode[] }, itemId: string, nodeKey = "full") => view.nodes.find((node) => node.itemId === itemId && node.nodeKey === nodeKey)!;

const portal = (projectId: string) => `/api/portal/projects/${projectId}`;
const studio = (projectId: string) => `/api/projects/${projectId}/payments`;

/** What the buyer does on the provider's page: approve (the test provider's stand-in). */
const approve = async (as: Person, ref: unknown) => expect((await call(as, "POST", "/api/payments/test-provider/approve", { ref })).statusCode).toBe(204);
/** Approve a checkout the client started, then finish it. */
async function approveAndFinish(client: Person, projectId: string, start: CheckoutStart) {
  await approve(client, start.data.approve);
  return call(client, "POST", `${portal(projectId)}/payments/checkout/finish`, { operationId: start.operationId });
}

/** The client saves a payment method: approves it with the provider and finishes it. */
async function saveMethod(client: Person, projectId: string) {
  const start = await ok<CheckoutStart>(await call(client, "POST", `${portal(projectId)}/payment-methods/start`, undefined, key()));
  await approve(client, start.data.approve);
  return ok<ClientPayments>(await call(client, "POST", `${portal(projectId)}/payment-methods/finish`, { operationId: start.operationId }));
}

const operationsOf = (projectId: string) => db.select().from(paymentOperations).where(eq(paymentOperations.projectId, projectId)).orderBy(paymentOperations.createdAt);
const liveHoldOf = async (projectId: string, itemId: string) =>
  (await operationsOf(projectId)).find((operation) => operation.kind === "hold" && operation.itemId === itemId && operation.endedAt === null && operation.status === "succeeded");

const PRODUCTS: ItemSpec[] = [
  { type: "product", name: "Sofa", unitPrice: 100000 },
  { type: "product", name: "Lamp", unitPrice: 20000 },
  { type: "product", name: "Chair", unitPrice: 30000 },
  { type: "service", name: "Design fee", unitPrice: 50000 },
];

describe("products: hold when signed, charge when ordered (decisions 38, 43, 44, 53)", () => {
  it("holds each approved product with the saved method, charges less than held, refunds, releases and renews", async () => {
    const { designer, client, project, ids } = await signedProject(PRODUCTS);
    const before = await clientView(client, project.id);
    expect(before.toHold.map((hold) => [hold.itemName, hold.amount])).toEqual([["Sofa", 100000], ["Lamp", 20000], ["Chair", 30000]]);
    expect(before.holds && before.savesMethods).toBe(true);

    const saved = await saveMethod(client, project.id);
    expect(saved.methods).toHaveLength(1);
    expect(saved.toHold).toEqual([]);
    expect([ids.Sofa, ids.Lamp, ids.Chair].map((id) => [part(saved, id!).state, part(saved, id!).held])).toEqual([["held", 100000], ["held", 20000], ["held", 30000]]);

    // Ordered for less: charge 900.00 of the 1,000.00 held; the rest is let go with it.
    let view = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Sofa, nodeKey: "full", amount: 90000, reason: "lower_price" }, key()));
    expect(part(view, ids.Sofa!)).toMatchObject({ state: "paid", held: 0, charged: 90000, refundable: 90000 });
    expect((await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Lamp, nodeKey: "full", amount: 20001 }, key())).statusCode).toBe(400);

    view = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/refund`, { itemId: ids.Sofa, nodeKey: "full", amount: 20000 }, key()));
    expect(part(view, ids.Sofa!)).toMatchObject({ state: "paid", refunded: 20000, refundable: 70000 });

    view = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/release`, { itemId: ids.Lamp, nodeKey: "full" }, key()));
    expect(part(view, ids.Lamp!)).toMatchObject({ state: "released", held: 0, charged: 0 });
    expect((await clientView(client, project.id)).toHold).toEqual([]); // a released product isn't asked for again in the same version

    // Renew: the new hold goes in, then the old one ends (replaced) and is released at the provider.
    const old = (await liveHoldOf(project.id, ids.Chair!))!;
    view = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/renew`, { itemId: ids.Chair, nodeKey: "full" }, key()));
    const renewed = (await liveHoldOf(project.id, ids.Chair!))!;
    expect(renewed.id).not.toBe(old.id);
    expect(part(view, ids.Chair!)).toMatchObject({ state: "held", held: 30000 });
    expect(fakeProvider().find(old.providerRef!)!.status).toBe("released");
    expect((await operationsOf(project.id)).find((operation) => operation.id === old.id)!.endReason).toBe("replaced");

    // Fees come off what was charged: 3% + 0.30 on 900.00.
    expect(view.summary).toEqual({ held: 30000, charged: 90000, refunded: 20000, fees: 2730, net: 90000 - 20000 - 2730 });
  });

  it("asks again for a hold that ran out, and renews it with the same method", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    const hold = (await liveHoldOf(project.id, ids.Sofa!))!;
    fakeProvider().expire(hold.providerRef!);
    await db.update(paymentOperations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(paymentOperations.id, hold.id));

    const view = await studioView(designer, project.id);
    expect(part(view, ids.Sofa!)).toMatchObject({ state: "due", held: 0 });
    expect(part(view, ids.Sofa!).note).toMatch(/expired/);
    expect((await clientView(client, project.id)).toHold).toHaveLength(1);
    const again = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/renew`, { itemId: ids.Sofa, nodeKey: "full" }, key()));
    expect(part(again, ids.Sofa!)).toMatchObject({ state: "held", held: 100000 });
  });

  it("charges at once where holds aren't possible, and a release becomes a refund of the same amount", async () => {
    process.env.PAYMENT_PROVIDER = "fake-no-hold";
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    const saved = await saveMethod(client, project.id);
    expect(saved.holds).toBe(false);
    expect(part(saved, ids.Sofa!)).toMatchObject({ state: "paid", charged: 100000, held: 0 });
    expect((await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Sofa, nodeKey: "full", amount: 100000 }, key())).statusCode).toBe(400);
    const released = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/release`, { itemId: ids.Sofa, nodeKey: "full" }, key()));
    expect(part(released, ids.Sofa!)).toMatchObject({ state: "refunded", charged: 100000, refunded: 100000, refundable: 0 });
  });

  it("takes each product through its own checkout where methods can't be saved", async () => {
    process.env.PAYMENT_PROVIDER = "fake-no-saved";
    const { client, project, ids } = await signedProject([PRODUCTS[0]!, PRODUCTS[1]!]);
    expect((await call(client, "POST", `${portal(project.id)}/payment-methods/start`, undefined, key())).statusCode).toBe(400);
    for (const id of [ids.Sofa, ids.Lamp]) {
      const start = await ok<CheckoutStart>(await call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "hold", itemId: id, nodeKey: "full" } }, key()));
      expect(start.data).toHaveProperty("approve");
      await ok(await approveAndFinish(client, project.id, start));
    }
    const view = await clientView(client, project.id);
    expect([part(view, ids.Sofa!).state, part(view, ids.Lamp!).state, view.methods]).toEqual(["held", "held", []]);
  });

  it("owes nothing for a $0 product", async () => {
    const { client, project, ids } = await signedProject([{ type: "product", name: "Sample", unitPrice: 0 }]);
    const view = await clientView(client, project.id);
    expect([view.toHold, part(view, ids.Sample!).state]).toEqual([[], "not_due"]);
  });
});

describe.each(["fake", "fake-no-hold", "fake-no-saved"])("requests with the %s provider (decision 48)", (provider) => {
  it("collects requested parts in one checkout, refunds one part, and pays the next with a saved method", async () => {
    process.env.PAYMENT_PROVIDER = provider;
    const { designer, client, project, ids } = await signedProject([
      { type: "work", name: "Joinery", unitPrice: 100000 }, // 30/40/30
      { type: "service", name: "Design fee", unitPrice: 50000 },
    ]);
    const asked = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids.Joinery, nodeKey: "deposit" }, { itemId: ids["Design fee"], nodeKey: "full" }] }));
    expect(part(asked, ids.Joinery!, "deposit").state).toBe("requested");
    expect(part(asked, ids.Joinery!, "progress").state).toBe("ready");
    // Asking again (a double click) is fine and asks once.
    expect((await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids.Joinery, nodeKey: "deposit" }] })).statusCode).toBe(200);
    expect((await clientView(client, project.id)).requested).toHaveLength(2);

    const view = await clientView(client, project.id);
    expect(view.requested.map((request) => [request.label, request.amount])).toEqual([["Deposit", 30000], ["Full payment", 50000]]);
    const start = await ok<CheckoutStart>(await call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "requests", requestIds: view.requested.map((request) => request.id) }, saveMethod: true }, key()));
    const paid = await ok<ClientPayments>(await approveAndFinish(client, project.id, start));
    expect([part(paid, ids.Joinery!, "deposit").state, part(paid, ids["Design fee"]!).state, paid.requested]).toEqual(["paid", "paid", []]);
    const charge = (await operationsOf(project.id)).find((operation) => operation.kind === "charge")!;
    expect(charge.amount).toBe(80000);

    // One payment covered two parts; a refund comes off one of them only.
    const refunded = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/refund`, { itemId: ids["Design fee"], nodeKey: "full", amount: 10000 }, key()));
    expect([part(refunded, ids["Design fee"]!).refundable, part(refunded, ids.Joinery!, "deposit").refundable]).toEqual([40000, 30000]);

    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids.Joinery, nodeKey: "progress" }] }));
    const next = await clientView(client, project.id);
    if (provider === "fake-no-saved") {
      expect(next.methods).toEqual([]);
      return;
    }
    const afterPay = await ok<ClientPayments>(await call(client, "POST", `${portal(project.id)}/payments/pay`, { requestIds: [next.requested[0]!.id], methodId: next.methods[0]!.id }, key()));
    expect(part(afterPay, ids.Joinery!, "progress")).toMatchObject({ state: "paid", charged: 40000 });
  });
});

describe("results the provider gives (decisions 49, 51)", () => {
  it("doesn't count a processing charge until it settles", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    fakeProvider().script("capture", { kind: "done", reported: { status: "processing" } }, true);
    const view = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Sofa, nodeKey: "full", amount: 100000 }, key()));
    expect(part(view, ids.Sofa!)).toMatchObject({ state: "in_progress", charged: 0 });
    const later = await studioView(designer, project.id); // reconcile looks it up
    expect(part(later, ids.Sofa!)).toMatchObject({ state: "paid", charged: 100000 });
  });

  it("finds out what happened to a lost answer by asking again with the same key: one hold, not two", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    // The hold happens, but its answer is lost; the next look at the page asks again with the same key.
    fakeProvider().script("hold", { kind: "unknown", message: "socket hang up" }, true);
    await saveMethod(client, project.id);
    const hold = (await operationsOf(project.id)).find((operation) => operation.kind === "hold")!;
    const view = await studioView(designer, project.id);
    expect(part(view, ids.Sofa!)).toMatchObject({ state: "held", held: 100000 });
    expect(fakeProvider().calls.filter((entry) => entry.key === hold.id)).toHaveLength(2); // sent twice, same key…
    expect(fakeProvider().find(hold.providerRef!)!.reference).toBe(hold.id); // …one hold, and it's this one
  });

  it("marks for review what can't be found once the provider's window has passed", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    // Lost twice (the first try and the page's retry), then the provider's window passes.
    fakeProvider().script("hold", { kind: "unknown", message: "timeout" });
    fakeProvider().script("hold", { kind: "unknown", message: "timeout again" });
    await saveMethod(client, project.id);
    await db.update(paymentOperations).set({ createdAt: new Date(Date.now() - 7 * 3_600_000), updatedAt: new Date(Date.now() - 7 * 3_600_000) })
      .where(and(eq(paymentOperations.projectId, project.id), eq(paymentOperations.kind, "hold")));
    const view = await studioView(designer, project.id);
    expect(part(view, ids.Sofa!).state).toBe("in_progress");
    expect(part(view, ids.Sofa!).note).toMatch(/couldn't be found/);
    expect((await operationsOf(project.id)).find((operation) => operation.kind === "hold")!.status).toBe("needs_review");
  });

  it("shows a hold waiting for the client's approval, and frees a request when its payment is refused", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!, PRODUCTS[3]!]);
    fakeProvider().script("hold", { kind: "done", reported: { status: "needs_buyer", checkoutRef: "check-1", buyerData: { approve: "check-1" } } });
    const saved = await saveMethod(client, project.id);
    expect(saved.open.map((open) => [open.kind, open.status, open.checkout])).toEqual([["hold", "needs_buyer", { approve: "check-1" }]]);
    expect(part(await studioView(designer, project.id), ids.Sofa!).note).toMatch(/approve/);

    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    const view = await clientView(client, project.id);
    fakeProvider().script("charge", { kind: "rejected", code: "INSTRUMENT_DECLINED", message: "Declined" });
    const declined = await call(client, "POST", `${portal(project.id)}/payments/pay`, { requestIds: [view.requested[0]!.id], methodId: view.methods[0]!.id }, key());
    expect([declined.statusCode, declined.json().error]).toEqual([402, "payment_failed"]);
    expect((await clientView(client, project.id)).requested).toHaveLength(1); // free to pay another way
  });
});

describe("retries and races (decision 45)", () => {
  it("refunds once for a repeated key, and never more than is left across different refunds", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    await ok(await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Sofa, nodeKey: "full", amount: 100000 }, key()));

    const same = key();
    const twice = await Promise.all([1, 2].map(() => call(designer, "POST", `${studio(project.id)}/refund`, { itemId: ids.Sofa, nodeKey: "full", amount: 30000 }, same)));
    expect(twice.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(part(await studioView(designer, project.id), ids.Sofa!).refunded).toBe(30000);

    const racing = await Promise.all([1, 2].map(() => call(designer, "POST", `${studio(project.id)}/refund`, { itemId: ids.Sofa, nodeKey: "full", amount: 50000 }, key())));
    expect(racing.map((response) => response.statusCode).sort()).toEqual([200, 400]);
    expect(part(await studioView(designer, project.id), ids.Sofa!)).toMatchObject({ refunded: 80000, refundable: 20000 });
    expect((await call(designer, "POST", `${studio(project.id)}/refund`, { itemId: ids.Sofa, nodeKey: "full", amount: 20000 })).statusCode).toBe(400); // no key, no money
  });

  it("holds each product once when holds are placed twice at the same moment", async () => {
    const { client, project } = await signedProject([PRODUCTS[0]!, PRODUCTS[1]!]);
    // The holds placed right after saving are refused, so both products are due again; then two tabs place them at once.
    fakeProvider().script("hold", { kind: "rejected", code: "DECLINED", message: "Declined" });
    fakeProvider().script("hold", { kind: "rejected", code: "DECLINED", message: "Declined" });
    const saved = await saveMethod(client, project.id).catch(() => clientView(client, project.id));
    expect(saved.toHold).toHaveLength(2);
    const methodId = saved.methods[0]!.id;
    await Promise.all([1, 2].map(() => call(client, "POST", `${portal(project.id)}/payments/holds`, { methodId })));
    const holds = (await operationsOf(project.id)).filter((operation) => operation.kind === "hold" && operation.endedAt === null);
    expect(holds.map((operation) => operation.itemId).sort()).toEqual([...new Set(holds.map((operation) => operation.itemId))].sort());
    expect(holds).toHaveLength(2);
  });

  it("charges a request once when two tabs pay it together", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[3]!]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    const [request] = (await clientView(client, project.id)).requested;
    const tabs = await Promise.all([1, 2].map(() => call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "requests", requestIds: [request!.id] } }, key())));
    expect(tabs.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  });
});

describe("what the latest signed version owes (decision 47)", () => {
  it("owes nothing for rejected items or a version sent before payments", async () => {
    const { client, project, ids } = await signedProject([PRODUCTS[0]!, { ...PRODUCTS[1]!, reject: true }]);
    const view = await clientView(client, project.id);
    expect([view.toHold.map((hold) => hold.itemName), part(view, ids.Lamp!).state]).toEqual([["Sofa"], "not_due"]);

    // Store V1 the way M3 did (format 1): no tax, no schedule. The portal's table, reached by name (it isn't this module's).
    const [row] = await db.execute<{ id: string; snapshot: string }>(sql`SELECT id, snapshot FROM portal_versions WHERE project_id = ${project.id}`);
    const format1: Record<string, unknown> = { ...JSON.parse(row!.snapshot), format: 1, removed: [] };
    format1.total = format1.subtotal;
    delete format1.subtotal;
    delete format1.tax;
    format1.items = (format1.items as Array<Record<string, unknown>>).map((item) => {
      const old = { ...item };
      for (const field of ["tax", "total", "payment"]) delete old[field];
      return old;
    });
    await db.execute(sql`UPDATE portal_versions SET snapshot = ${JSON.stringify(format1)} WHERE id = ${row!.id}`);
    const before = await clientView(client, project.id);
    expect([before.version?.collectable, before.toHold]).toEqual([false, []]);
  });

  it("stops charging money held for a product that a later signed version changed or dropped", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!, PRODUCTS[1]!]);
    await saveMethod(client, project.id);
    const sofa = await ok<Item>(await call(designer, "GET", `/api/items/${ids.Sofa}`));
    await ok(await call(designer, "PATCH", `/api/items/${ids.Sofa}`, { unitPrice: 110000, version: sofa.version }));
    await signVersion(designer, client, project.id, [ids.Lamp!]); // V2: sofa repriced and approved, lamp rejected

    const view = await studioView(designer, project.id);
    expect([part(view, ids.Sofa!).state, part(view, ids.Lamp!).state]).toEqual(["changed", "changed"]);
    expect((await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Sofa, nodeKey: "full", amount: 100000 }, key())).statusCode).toBe(409);
    expect((await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Lamp, nodeKey: "full", amount: 20000 }, key())).statusCode).toBe(409);
    expect((await call(designer, "POST", `${studio(project.id)}/renew`, { itemId: ids.Lamp, nodeKey: "full" }, key())).statusCode).toBe(409);
    const released = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/release`, { itemId: ids.Lamp, nodeKey: "full" }, key()));
    expect(part(released, ids.Lamp!)).toMatchObject({ state: "not_due", held: 0 });
  });
});

describe("payment methods belong to the client who saved them (decision 52)", () => {
  it("lists, uses and removes only one's own; removing one leaves its holds alone", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!, PRODUCTS[3]!]);
    const second = await invite(designer, project.id);
    const mine = (await saveMethod(client, project.id)).methods[0]!;
    expect((await clientView(second, project.id)).methods).toEqual([]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    const { requested } = await clientView(second, project.id);
    expect((await call(second, "POST", `${portal(project.id)}/payments/pay`, { requestIds: [requested[0]!.id], methodId: mine.id }, key())).statusCode).toBe(404);
    expect((await call(second, "DELETE", `${portal(project.id)}/payment-methods/${mine.id}`)).statusCode).toBe(404);

    const removed = await ok<ClientPayments>(await call(client, "DELETE", `${portal(project.id)}/payment-methods/${mine.id}`));
    expect([removed.methods, part(removed, ids.Sofa!).state]).toEqual([[], "held"]);
    const renew = await call(designer, "POST", `${studio(project.id)}/renew`, { itemId: ids.Sofa, nodeKey: "full" }, key());
    expect([renew.statusCode, renew.json().message]).toEqual([400, expect.stringMatching(/removed/)]);
  });
});

describe("schedules with money on them (decision 53)", () => {
  it("keeps a paid part in the schedule: rename and re-weight it, never drop it", async () => {
    const { designer, client, project, ids } = await signedProject([{ type: "work", name: "Joinery", unitPrice: 100000 }]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids.Joinery, nodeKey: "deposit" }] }));
    const { requested } = await clientView(client, project.id);
    const start = await ok<CheckoutStart>(await call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "requests", requestIds: [requested[0]!.id] } }, key()));
    await ok(await approveAndFinish(client, project.id, start));

    const item = await ok<Item>(await call(designer, "GET", `/api/items/${ids.Joinery}`));
    const dropped = await call(designer, "PATCH", `/api/items/${ids.Joinery}`, { paymentTerms: [{ label: "All at once", percentBps: 10000 }], version: item.version });
    expect([dropped.statusCode, dropped.json().message]).toEqual([400, expect.stringMatching(/Deposit/)]);
    expect((await call(designer, "PATCH", `/api/items/${ids.Joinery}`, { paymentTerms: null, version: item.version })).statusCode).toBe(200); // back to the default keeps "deposit"
    const renamed = [{ key: "deposit", label: "Booking", percentBps: 5000 }, { key: "completion", label: "Completion", percentBps: 5000 }];
    expect((await call(designer, "PATCH", `/api/items/${ids.Joinery}`, { paymentTerms: renamed, version: item.version + 1 })).statusCode).toBe(200);
  });
});

describe("who may move money", () => {
  it("keeps other studios, other projects' clients and the studio's own team out", async () => {
    const { designer, client, project } = await signedProject([PRODUCTS[0]!]);
    const outsider = await signUpWithStudio(app);
    expect((await call(outsider, "GET", studio(project.id))).statusCode).toBe(404);
    expect((await call(outsider, "POST", `${studio(project.id)}/release`, { itemId: randomUUID(), nodeKey: "full" }, key())).statusCode).toBe(404);
    const other = await signedProject([PRODUCTS[1]!]);
    expect((await call(other.client, "GET", `${portal(project.id)}/payments`)).statusCode).toBe(404);
    expect((await call(designer, "GET", `${portal(project.id)}/payments`)).statusCode).toBe(404);

    // A client who later joins the studio's team can look, but not pay or save methods.
    const team = await ok<{ studio: { id: string } }>(await call(designer, "GET", "/api/me"));
    const me = await ok<{ user: { id: string } }>(await call(client, "GET", "/api/me"));
    await db.insert(studioMembers).values({ id: randomUUID(), organizationId: team.studio.id, userId: me.user.id, role: "member", createdAt: new Date() });
    expect((await call(client, "GET", `${portal(project.id)}/payments`)).statusCode).toBe(200);
    expect((await call(client, "POST", `${portal(project.id)}/payment-methods/start`, undefined, key())).statusCode).toBe(403);
  });

  it("refuses money requests without an Idempotency-Key", async () => {
    const { client, project } = await signedProject([PRODUCTS[0]!]);
    expect((await call(client, "POST", `${portal(project.id)}/payment-methods/start`)).statusCode).toBe(400);
  });
});

describe("payment rules don't know any provider (decision 54)", () => {
  it("has no provider's name in the payment rules", () => {
    const folder = new URL(".", import.meta.url);
    const rules = readdirSync(folder).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    expect(rules.length).toBeGreaterThan(4);
    for (const file of rules) expect(readFileSync(new URL(file, folder), "utf8"), file).not.toMatch(/paypal|stripe|adyen|alipay|braintree|square/i);
  });
});

describe("fixes from the Step 1 review", () => {
  const age = (id: string, ms: number) => db.update(paymentOperations).set({ createdAt: new Date(Date.now() - ms), updatedAt: new Date(Date.now() - ms) }).where(eq(paymentOperations.id, id));

  it("calls the provider once when the same key arrives twice at once (1)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    await ok(await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Sofa, nodeKey: "full", amount: 100000 }, key()));
    const same = key();
    const before = fakeProvider().calls.filter((entry) => entry.call === "refund").length;
    await Promise.all([1, 2, 3].map(() => call(designer, "POST", `${studio(project.id)}/refund`, { itemId: ids.Sofa, nodeKey: "full", amount: 30000 }, same)));
    expect(fakeProvider().calls.filter((entry) => entry.call === "refund").length - before).toBe(1);
    expect(part(await studioView(designer, project.id), ids.Sofa!).refunded).toBe(30000);
  });

  it("asks the provider before giving up on an old approval: paid stays paid, unapproved is called off (2)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[3]!, { type: "service", name: "Site visits", unitPrice: 20000 }]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }, { itemId: ids["Site visits"], nodeKey: "full" }] }));
    const [fee, visits] = (await clientView(client, project.id)).requested;
    const paid = await ok<CheckoutStart>(await call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "requests", requestIds: [fee!.id] } }, key()));
    const left = await ok<CheckoutStart>(await call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "requests", requestIds: [visits!.id] } }, key()));
    await age(paid.operationId, 4 * 3_600_000);
    await age(left.operationId, 4 * 3_600_000);
    // The first was approved at the provider but the browser never came back; the second was never approved.
    await approve(client, paid.data.approve);
    const view = await clientView(client, project.id);
    expect(part(view, ids["Design fee"]!).state).toBe("paid");
    expect([part(view, ids["Site visits"]!).state, view.requested.map((request) => request.id)]).toEqual(["requested", [visits!.id]]);
  });

  it("lets the studio clear an operation under review once they've checked the provider (3)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[3]!]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    const { requested, methods } = await saveMethod(client, project.id);
    fakeProvider().script("charge", { kind: "unknown", message: "lost" });
    fakeProvider().script("charge", { kind: "unknown", message: "lost again" });
    await call(client, "POST", `${portal(project.id)}/payments/pay`, { requestIds: [requested[0]!.id], methodId: methods[0]!.id }, key());
    const charge = (await operationsOf(project.id)).find((operation) => operation.kind === "charge")!;
    await age(charge.id, 7 * 3_600_000);
    expect(part(await studioView(designer, project.id), ids["Design fee"]!).state).toBe("in_progress");
    expect((await operationsOf(project.id)).find((operation) => operation.id === charge.id)!.status).toBe("needs_review");
    const cleared = await ok<ProjectPayments>(await call(designer, "POST", `${studio(project.id)}/operations/${charge.id}/not-done`));
    expect(part(cleared, ids["Design fee"]!).state).toBe("requested");
    expect((await clientView(client, project.id)).requested).toHaveLength(1); // free to pay again
  });

  it("won't release while a renewal is still moving (4)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    // The renewal is lost twice (the first try and the page check's retry), so it stays in flight.
    fakeProvider().script("hold", { kind: "unknown", message: "lost" });
    fakeProvider().script("hold", { kind: "unknown", message: "lost again" });
    await ok(await call(designer, "POST", `${studio(project.id)}/renew`, { itemId: ids.Sofa, nodeKey: "full" }, key()));
    const refused = await call(designer, "POST", `${studio(project.id)}/release`, { itemId: ids.Sofa, nodeKey: "full" }, key());
    expect(refused.statusCode).toBe(409);
  });

  it("asks for a fresh hold at the new amount after a changed product's hold is released (5)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    const sofa = await ok<Item>(await call(designer, "GET", `/api/items/${ids.Sofa}`));
    await ok(await call(designer, "PATCH", `/api/items/${ids.Sofa}`, { unitPrice: 110000, version: sofa.version }));
    await signVersion(designer, client, project.id);
    await ok(await call(designer, "POST", `${studio(project.id)}/release`, { itemId: ids.Sofa, nodeKey: "full" }, key()));
    const view = await clientView(client, project.id);
    expect([part(view, ids.Sofa!).state, view.toHold.map((hold) => hold.amount)]).toEqual(["due", [110000]]);
  });

  it("doesn't complete an approval for an item a newer signed version dropped (6)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[3]!, PRODUCTS[1]!]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    const { requested } = await clientView(client, project.id);
    const start = await ok<CheckoutStart>(await call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "requests", requestIds: [requested[0]!.id] } }, key()));
    await signVersion(designer, client, project.id, [ids["Design fee"]!]); // V2: the fee is rejected
    const finished = await approveAndFinish(client, project.id, start);
    expect(finished.statusCode).toBe(402);
    expect(part(await studioView(designer, project.id), ids["Design fee"]!)).toMatchObject({ charged: 0 });
    expect((await operationsOf(project.id)).find((operation) => operation.id === start.operationId)!.failureCode).toBe("PROJECT_CHANGED");
  });

  it("keeps both pages working when the provider can't be reached during the check (7)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    fakeProvider().script("capture", { kind: "done", reported: { status: "processing" } }, true);
    await ok(await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Sofa, nodeKey: "full", amount: 100000 }, key()));
    const lookup = fakeProvider().lookup;
    fakeProvider().lookup = () => Promise.reject(Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } }));
    try {
      expect((await call(designer, "GET", studio(project.id))).statusCode).toBe(200);
      expect((await call(client, "GET", `${portal(project.id)}/payments`)).statusCode).toBe(200);
    } finally {
      fakeProvider().lookup = lookup;
    }
    expect(part(await studioView(designer, project.id), ids.Sofa!).state).toBe("paid");
  });

  it("gives a hold the provider's days when it doesn't say when the hold lapses (8)", async () => {
    const { client, project, ids } = await signedProject([PRODUCTS[0]!]);
    fakeProvider().script("hold", { kind: "done", reported: { status: "succeeded", ref: "hold-without-date" } });
    await saveMethod(client, project.id);
    const hold = (await liveHoldOf(project.id, ids.Sofa!))!;
    const days = (hold.expiresAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(28.9);
    expect(days).toBeLessThan(29.1);
  });

  it("shows the client a renewal that needs their approval, and lets them finish it (9)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    const checkout = await fakeProvider().startCheckout({ payee: null, idempotencyKey: randomUUID(), reference: randomUUID(), currency: "USD" }, { intent: "hold", amount: 100000, description: "", saveMethod: false });
    const checkoutRef = checkout.kind === "done" ? checkout.reported.checkoutRef! : "";
    fakeProvider().script("hold", { kind: "done", reported: { status: "needs_buyer", checkoutRef, buyerData: { approve: checkoutRef } } });
    await ok(await call(designer, "POST", `${studio(project.id)}/renew`, { itemId: ids.Sofa, nodeKey: "full" }, key()));
    const view = await clientView(client, project.id);
    expect(view.open.map((open) => [open.kind, open.status])).toEqual([["hold", "needs_buyer"]]);
    await approve(client, checkoutRef);
    const done = await ok<ClientPayments>(await call(client, "POST", `${portal(project.id)}/payments/checkout/finish`, { operationId: view.open[0]!.operationId }));
    expect([done.open, part(done, ids.Sofa!).state]).toEqual([[], "held"]);
  });

  it("keeps a product charged in place of a hold open after a partial refund (11)", async () => {
    process.env.PAYMENT_PROVIDER = "fake-no-hold";
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    await ok(await call(designer, "POST", `${studio(project.id)}/refund`, { itemId: ids.Sofa, nodeKey: "full", amount: 50000 }, key()));
    const charge = (await operationsOf(project.id)).find((operation) => operation.kind === "charge")!;
    expect(charge.endedAt).toBeNull();
  });

  it("asks again at the new amount when a later version changes a requested part (12)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[3]!]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    const fee = await ok<Item>(await call(designer, "GET", `/api/items/${ids["Design fee"]}`));
    await ok(await call(designer, "PATCH", `/api/items/${ids["Design fee"]}`, { unitPrice: 60000, version: fee.version }));
    await signVersion(designer, client, project.id);
    const stale = await studioView(designer, project.id);
    expect(part(stale, ids["Design fee"]!)).toMatchObject({ state: "ready", amount: 60000 });
    expect((await clientView(client, project.id)).requested).toEqual([]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    expect((await clientView(client, project.id)).requested.map((request) => request.amount)).toEqual([60000]);
  });
});

describe("fixes from the Step 3 and 4 reviews", () => {
  it("finishes an approval once when the return and the page's check arrive together (S3 1)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[3]!]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    const { requested } = await clientView(client, project.id);
    const start = await ok<CheckoutStart>(await call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "requests", requestIds: [requested[0]!.id] } }, key()));
    await approve(client, start.data.approve);
    await db.update(paymentOperations).set({ updatedAt: new Date(Date.now() - 5 * 60_000) }).where(eq(paymentOperations.id, start.operationId));
    const before = fakeProvider().calls.filter((entry) => entry.call === "finishCheckout").length;
    await Promise.all([
      call(client, "POST", `${portal(project.id)}/payments/checkout/finish`, { operationId: start.operationId }),
      call(client, "GET", `${portal(project.id)}/payments`),
      call(designer, "GET", studio(project.id)),
    ]);
    expect(fakeProvider().calls.filter((entry) => entry.call === "finishCheckout").length - before).toBe(1);
    expect(part(await studioView(designer, project.id), ids["Design fee"]!)).toMatchObject({ state: "paid", charged: 50000 });
  });

  it("lets the client call off an approval they left, freeing the request at once (S3 2)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[3]!]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    const { requested } = await clientView(client, project.id);
    const start = await ok<CheckoutStart>(await call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "requests", requestIds: [requested[0]!.id] } }, key()));
    expect((await clientView(client, project.id)).requested).toEqual([]); // claimed while approving
    const after = await ok<ClientPayments>(await call(client, "POST", `${portal(project.id)}/payments/checkout/cancel`, { operationId: start.operationId }));
    expect([after.requested.length, after.open]).toEqual([1, []]);
  });

  it("records an approval that went through even when the client then cancels (S3 2)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[3]!]);
    await ok(await call(designer, "POST", `${studio(project.id)}/requests`, { nodes: [{ itemId: ids["Design fee"], nodeKey: "full" }] }));
    const { requested } = await clientView(client, project.id);
    const start = await ok<CheckoutStart>(await call(client, "POST", `${portal(project.id)}/payments/checkout/start`, { target: { kind: "requests", requestIds: [requested[0]!.id] } }, key()));
    await approve(client, start.data.approve);
    // The provider finished it on its side before the client pressed cancel (a provider that charges at approval).
    await fakeProvider().finishCheckout({ payee: null, idempotencyKey: `${start.operationId}:finish`, reference: start.operationId, currency: "USD" }, (await operationsOf(project.id)).find((o) => o.id === start.operationId)!.checkoutRef!);
    const after = await ok<ClientPayments>(await call(client, "POST", `${portal(project.id)}/payments/checkout/cancel`, { operationId: start.operationId }));
    expect(part(after, ids["Design fee"]!).state).toBe("paid");
  });

  it("keeps a released product released in its version, and asks for a hold again in a new one (S4 2)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!, PRODUCTS[1]!]);
    await saveMethod(client, project.id);
    await ok(await call(designer, "POST", `${studio(project.id)}/release`, { itemId: ids.Sofa, nodeKey: "full" }, key()));
    expect([part(await studioView(designer, project.id), ids.Sofa!).state, (await clientView(client, project.id)).toHold]).toEqual(["released", []]);
    await signVersion(designer, client, project.id); // V2, same price
    expect((await clientView(client, project.id)).toHold.map((hold) => hold.itemName)).toEqual(["Sofa"]);
  });

  it("offers renewing only while the hold's own method is saved (S4 5)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    const { methods } = await saveMethod(client, project.id);
    expect(part(await studioView(designer, project.id), ids.Sofa!).canRenew).toBe(true);
    await ok(await call(client, "DELETE", `${portal(project.id)}/payment-methods/${methods[0]!.id}`));
    expect(part(await studioView(designer, project.id), ids.Sofa!).canRenew).toBe(false);
  });
});

describe("fixes from the final review", () => {
  it("asks again for a product refunded in full where the provider can't hold, once a new version is signed (5)", async () => {
    process.env.PAYMENT_PROVIDER = "fake-no-hold";
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    await ok(await call(designer, "POST", `${studio(project.id)}/release`, { itemId: ids.Sofa, nodeKey: "full" }, key()));
    expect([part(await studioView(designer, project.id), ids.Sofa!).state, (await clientView(client, project.id)).toHold]).toEqual(["refunded", []]);
    await signVersion(designer, client, project.id);
    expect((await clientView(client, project.id)).toHold.map((hold) => hold.itemName)).toEqual(["Sofa"]);
  });

  it("refuses charging less than the hold without a reason, on the server too (6)", async () => {
    const { designer, client, project, ids } = await signedProject([PRODUCTS[0]!]);
    await saveMethod(client, project.id);
    const response = await call(designer, "POST", `${studio(project.id)}/capture`, { itemId: ids.Sofa, nodeKey: "full", amount: 90000, reason: "full" }, key());
    expect(response.statusCode).toBe(400);
  });

  it("shows a client only their own payment methods in the history, and none of the studio's notes (3)", async () => {
    const { designer, client, project } = await signedProject([PRODUCTS[0]!]);
    const second = await invite(designer, project.id);
    await saveMethod(client, project.id);
    const theirs = await clientView(second, project.id);
    expect(theirs.operations.every((operation) => operation.methodLabel === null)).toBe(true);
    expect(theirs.nodes.every((node) => node.note === null)).toBe(true);
  });
});
