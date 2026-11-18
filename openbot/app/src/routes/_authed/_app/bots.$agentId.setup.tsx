import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { SetupSections } from "@/components/bot-profile/setup";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/setup")({
  component: SetupPage,
});

function SetupPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="Quién es este asistente, quién puede encontrarlo, y dónde corre."
      title="Configuración"
    >
      {(agent) => <SetupSections agent={agent} />}
    </BotSubpage>
  );
}
