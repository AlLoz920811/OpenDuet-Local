import { createFileRoute, redirect } from "@tanstack/react-router";

/** The former gallery now opens Chat. Saved page links still use its child route. */
export const Route = createFileRoute("/_authed/_app/make")({
  beforeLoad: ({ location }) => {
    if (location.pathname.replace(/\/+$/, "") === "/make") {
      throw redirect({ to: "/", replace: true });
    }
  },
});
