import { createFileRoute, redirect } from "@tanstack/react-router";

/** Open Chat for old links to the former gallery. */
export const Route = createFileRoute("/_authed/_app/pages/")({
  beforeLoad: () => {
    throw redirect({ to: "/", replace: true });
  },
});
