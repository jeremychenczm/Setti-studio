import { createBrowserRouter, Navigate, type RouteObject } from "react-router";
import { CreateStudio } from "../features/auth/CreateStudio";
import { RequireStudio } from "../features/auth/RequireStudio";
import { SignIn } from "../features/auth/SignIn";
import { SignUp } from "../features/auth/SignUp";
import { ProjectList } from "../features/projects/ProjectList";
import { ItemsPage } from "../features/items/ItemsPage";
import { LibraryPage } from "../features/library/LibraryPage";
import { ApprovalsPage, ApprovalVersionPage } from "../features/portal/ApprovalsPage";
import { ClientPage } from "../features/portal/ClientPage";
import { InvitePage } from "../features/portal/InvitePage";
import { PortalHome, PortalLayout } from "../features/portal/PortalHome";
import { PortalProjectPage, PortalVersionPage } from "../features/portal/PortalProject";
import { ClientPaymentsPage } from "../features/payments/ClientPaymentsPage";
import { ProjectPaymentsPage } from "../features/payments/ProjectPaymentsPage";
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
  { path: "/invite/:token", Component: InvitePage },
  { path: "/portal", Component: PortalLayout, children: [{ index: true, Component: PortalHome }, { path: "projects/:projectId", Component: PortalProjectPage }, { path: "projects/:projectId/versions/:number", Component: PortalVersionPage }, { path: "projects/:projectId/payments", Component: ClientPaymentsPage }] },
  { element: <RequireStudio studio={false} />, children: [{ path: "/create-studio", Component: CreateStudio }] },
  {
    element: <RequireStudio />,
    children: [
      { path: "/", element: <Navigate to="/projects" replace /> },
      { element: <StudioLayout />, children: [{ path: "/projects", Component: ProjectList }, { path: "/library", Component: LibraryPage }] },
      { path: "/projects/:projectId", element: <ProjectLayout />, children: [{ index: true, Component: ProjectOverview }, { path: "items", Component: ItemsPage }, { path: "client", Component: ClientPage }, { path: "approvals", Component: ApprovalsPage }, { path: "payments", Component: ProjectPaymentsPage }, { path: "approvals/:number", Component: ApprovalVersionPage }] },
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
