import { Navigate, Outlet } from "react-router";
import { ApiRequestError } from "../../shared/api/client";
import { usePortalProjects } from "../portal/api";
import { useMe } from "./api";

/**
 * Gate for the app: signed-out visitors go to sign-in; users without a studio go to the client portal
 * when they are someone's client, or else to create a studio; users with a studio skip the
 * create-studio page (there is no way to switch studios yet).
 */
export function RequireStudio({ studio = true }: { studio?: boolean }) {
  const me = useMe();
  // Someone without a studio may be a client: ask the portal before offering to create a studio.
  const portal = usePortalProjects(me.data !== undefined && !me.data.studio);
  if (me.isPending) return null;
  if (me.error) return me.error instanceof ApiRequestError && me.error.status === 401 ? <Navigate to="/sign-in" replace /> : <p className="p-8 text-danger">{me.error.message}</p>;
  if (!me.data.studio && portal.isPending) return null;
  if (studio && !me.data.studio) return <Navigate to={portal.data?.length ? "/portal" : "/create-studio"} replace />;
  if (!studio && me.data.studio) return <Navigate to="/" replace />;
  return <Outlet />;
}
