import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { AgentsPage } from "@/components/agents/agents-page";
import { legacyAgentsTarget } from "@/lib/agents/legacy-routes";

/** Preserve old deep links while using the plain route for harness observability. */
export const Route = createFileRoute("/_authed/_app/agents/")({
  validateSearch: z.object({
    new: z.boolean().optional(),
    agent: z.string().optional(),
  }),
  beforeLoad: ({ search }) => {
    if (search.agent || search.new) throw redirect(legacyAgentsTarget(search));
  },
  component: AgentsPage,
});
