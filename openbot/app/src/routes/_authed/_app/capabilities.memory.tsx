import { createFileRoute } from "@tanstack/react-router";
import { CapabilitiesShell } from "@/components/capabilities/capabilities-shell";
import { MemoryList, RememberFact } from "@/components/memory/memories";

export const Route = createFileRoute("/_authed/_app/capabilities/memory")({
  component: MemoryPage,
});

function MemoryPage() {
  return (
    <CapabilitiesShell width="wide">
      <MemoryList
        action={<RememberFact />}
        description="Lo que tus asistentes saben sobre ti. Todos pueden consultar los datos que agregas. Lo que aprende cada asistente queda en su propia memoria."
      />
    </CapabilitiesShell>
  );
}
