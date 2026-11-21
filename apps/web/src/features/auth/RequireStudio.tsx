import { Navigate, Outlet } from "react-router";
import { ApiRequestError } from "../../shared/api/client";
import { useMe } from "./api";

/**
 * Gate for the app: signed-out visitors go to sign-in; users without a studio go to create one, and
 * users with one skip the create-studio page (M1 has no way to switch studios).
 */
export function RequireStudio({ studio = true }: { studio?: boolean }) {
  const me = useMe();
  if (me.isPending) return null;
  if (me.error) return me.error instanceof ApiRequestError && me.error.status === 401 ? <Navigate to="/sign-in" replace /> : <p className="p-8 text-danger">{me.error.message}</p>;
  if (studio && !me.data.studio) return <Navigate to="/create-studio" replace />;
  if (!studio && me.data.studio) return <Navigate to="/" replace />;
  return <Outlet />;
}
