import { createBrowserRouter, type RouteObject } from "react-router";
import { CreateStudio } from "../features/auth/CreateStudio";
import { RequireStudio } from "../features/auth/RequireStudio";
import { SignIn } from "../features/auth/SignIn";
import { SignUp } from "../features/auth/SignUp";
import { Home } from "./Home";

const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [{ path: "/dev/ui", lazy: async () => ({ Component: (await import("../dev/UiCatalog")).UiCatalog }) }]
  : [];

export const router = createBrowserRouter([
  { path: "/sign-in", Component: SignIn },
  { path: "/sign-up", Component: SignUp },
  { element: <RequireStudio studio={false} />, children: [{ path: "/create-studio", Component: CreateStudio }] },
  { element: <RequireStudio />, children: [{ path: "/", Component: Home }] },
  ...devRoutes,
]);
