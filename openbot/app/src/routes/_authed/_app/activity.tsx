import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * What Activity listed as handled for you is under Resolved on Tasks.
 */
export const Route = createFileRoute("/_authed/_app/activity")({
  beforeLoad: () => {
    throw redirect({ to: "/tasks", replace: true });
  },
});
