import { createBrowserRouter, type RouteObject } from "react-router";
import { Home } from "./Home";

const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [{ path: "/dev/ui", lazy: async () => ({ Component: (await import("../dev/UiCatalog")).UiCatalog }) }]
  : [];

export const router = createBrowserRouter([{ path: "/", Component: Home }, ...devRoutes]);
