import { createFileRoute } from "@tanstack/react-router";
import { TeamApprovalSettings } from "@/components/approvals/team-settings";
import { PageShell } from "@/components/layout/page-shell";

export const Route = createFileRoute("/_authed/admin/approvals")({
  component: AdminApprovalsPage,
});

function AdminApprovalsPage() {
  return (
    <PageShell
      description="Lo que los miembros asistentes deben preguntar antes de actuar, reglas para todos, y solicitudes para usar cuentas compartidas."
      title="Aprobaciones"
    >
      <TeamApprovalSettings />
    </PageShell>
  );
}
