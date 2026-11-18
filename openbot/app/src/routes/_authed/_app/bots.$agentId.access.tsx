import { createFileRoute } from "@tanstack/react-router";
import { AccessSections } from "@/components/bot-profile/access";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/access")({
  component: AccessPage,
});

function AccessPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="Las habilidades, aplicaciones y otros asistentes que este asistente puede utilizar."
      title="Habilidades y acceso"
    >
      {(agent) => <AccessSections agent={agent} />}
    </BotSubpage>
  );
}
