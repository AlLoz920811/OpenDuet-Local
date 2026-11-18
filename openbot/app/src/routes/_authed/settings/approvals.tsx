import { createFileRoute } from "@tanstack/react-router";
import { ApprovalSettings } from "@/components/approvals/settings";
import { PageShell } from "@/components/layout/page-shell";
import { TeamBotConsents } from "@/components/settings/team-bot-consents";

export const Route = createFileRoute("/_authed/settings/approvals")({
  component: ApprovalsSettingsPage,
});

function ApprovalsSettingsPage() {
  return (
    <PageShell
      description="Elige cuando tus asistentes pregunten antes de cambiar las cosas. Las reglas aquí se aplican a todos ellos."
      // Named as the Settings row that opens it.
      title="Reglas de aprobación"
    >
      <ApprovalSettings />
      <TeamBotConsents />
    </PageShell>
  );
}
