import { createBrowserRouter, Navigate, type RouteObject } from "react-router";
import { CreateStudio } from "../features/auth/CreateStudio";
import { RequireStudio } from "../features/auth/RequireStudio";
import { SignIn } from "../features/auth/SignIn";
import { SignUp } from "../features/auth/SignUp";
import { ProjectList } from "../features/projects/ProjectList";
import { ProjectOverview } from "../features/projects/ProjectOverview";
import { AccountSettings, StudioSettings } from "../features/settings/SettingsPages";
import { NotFound } from "./NotFound";
import { ProjectLayout, SettingsLayout, StudioLayout } from "./shell/layouts";

const devRoutes: RouteObject[] = import.meta.env.DEV
  ? [{ path: "/dev/ui", lazy: async () => ({ Component: (await import("../dev/UiCatalog")).UiCatalog }) }]
  : [];

export const router = createBrowserRouter([
  { path: "/sign-in", Component: SignIn },
  { path: "/sign-up", Component: SignUp },
  { element: <RequireStudio studio={false} />, children: [{ path: "/create-studio", Component: CreateStudio }] },
  {
    element: <RequireStudio />,
    children: [
      { path: "/", element: <Navigate to="/projects" replace /> },
      { element: <StudioLayout />, children: [{ path: "/projects", Component: ProjectList }] },
      { path: "/projects/:projectId", element: <ProjectLayout />, children: [{ index: true, Component: ProjectOverview }] },
      {
        path: "/settings",
        element: <SettingsLayout />,
        children: [
          { index: true, element: <Navigate to="account" replace /> },
          { path: "account", Component: AccountSettings },
          { path: "studio", Component: StudioSettings },
        ],
      },
    ],
  },
  ...devRoutes,
  { path: "*", Component: NotFound },
]);
