import { createFileRoute, Link } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { MemorySources } from "@/components/memory/sources";

export const Route = createFileRoute("/_authed/_app/bots/$agentId/memory")({
  component: MemoryPage,
});

function MemoryPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      agentId={agentId}
      description="Las fuentes que este asistente puede consultar cuando se lo pides."
      title="Memoria"
    >
      {(agent) => (
        <>
          <p className="mt-6 text-muted-foreground text-sm">
            Lo que tus asistentes recuerdan de ti está en{" "}
            <Link
              className="underline underline-offset-4"
              to="/capabilities/memory"
            >
              Capacidades
            </Link>
            .
          </p>
          <MemorySources agentId={agent.id} />
        </>
      )}
    </BotSubpage>
  );
}
