// The built server (dist/) runs as production unless told otherwise, so the test payment provider
// can't be on by accident; this has to be set before the payment providers load.
process.env.NODE_ENV ??= import.meta.url.includes("/dist/") ? "production" : "development";
const { buildApp } = await import("./app.js");
const { checkPaymentsConfigured, startPaymentChecks } = await import("./modules/payments/index.js");

checkPaymentsConfigured(); // refuse to start without a usable provider
const app = await buildApp();
startPaymentChecks();
await app.listen({ port: Number(process.env.API_PORT ?? 4000), host: "0.0.0.0" });
