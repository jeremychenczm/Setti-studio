import { projectsToReconcile } from "./operations.js";
import { reconcileProject } from "./service.js";

export { paymentRoutes } from "./routes.js";
export { keepPartsWithMoney } from "./service.js";
export { currentProvider as checkPaymentsConfigured } from "./providers/index.js";

/**
 * Check open payments against their providers every few minutes (decision 49), so a payment that
 * settles or a hold that runs out is recorded even when nobody opens the page. Only the server runs it.
 */
export function startPaymentChecks(everyMs = 10 * 60_000) {
  const check = async () => {
    for (const { projectId } of await projectsToReconcile()) {
      await reconcileProject(projectId).catch((error: unknown) => console.error(`payments: checking project ${projectId} failed`, error));
    }
  };
  const timer = setInterval(() => void check().catch((error: unknown) => console.error("payments: check failed", error)), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
