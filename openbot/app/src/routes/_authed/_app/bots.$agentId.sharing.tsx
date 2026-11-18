import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { SharingSections } from "@/components/bot-profile/sharing";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/sharing")({
  component: SharingPage,
});

function SharingPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="Quien más puede usar este asistente. Las conversaciones de cada persona con él son privadas."
      title="Uso compartido"
    >
      {(agent) => <SharingSections agent={agent} />}
    </BotSubpage>
  );
}
