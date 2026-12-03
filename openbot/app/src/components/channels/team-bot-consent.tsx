import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { DecisionPrompt, PillButton } from "@/components/duet/decision-prompt";
import { chatServiceLanguage } from "@/lib/plugins/chat-activity";
import {
  type TeamBotConsentDecision,
  teamBotConsentMutationOptions,
} from "@/lib/team-bots";

/**
 * A Team Bot asking to use this person's own account on one server, where its owner has not
 * connected one. Allow once covers the next call, Always allow covers this Bot (or every Team Bot)
 * until cleared in Team Bots, Skip leaves it using nothing of theirs. The Bot is then asked again by the person.
 */
export function TeamBotConsentCard({
  botId,
  serverId,
}: {
  botId: string;
  serverId: string;
  message: string;
}) {
  const answer = useMutation(teamBotConsentMutationOptions());
  const [chosen, setChosen] = useState<TeamBotConsentDecision | null>(null);
  const choose = (decision: TeamBotConsentDecision) =>
    answer.mutate(
      { botId, serverId, decision },
      { onSuccess: () => setChosen(decision) },
    );
  const receipt = chosen === "skip" ? "Omitiste el acceso." : chosen === "allow_once" ? "Autorizaste un uso."
    : chosen === "allow_always" ? "Autorizaste a este asistente." : chosen ? "Autorizaste a todos los asistentes del equipo." : null;
  return (
    <DecisionPrompt data-team-bot-consent={serverId} question={chatServiceLanguage(`¿Permites que este asistente use tu cuenta de ${serverId}?`)}
      status={receipt} error={answer.error?.message}>
      <PillButton disabled={answer.isPending} onClick={() => choose("skip")}>Omitir</PillButton>
      <PillButton disabled={answer.isPending} onClick={() => choose("allow_once")} primary>Permitir una vez</PillButton>
      <PillButton disabled={answer.isPending} onClick={() => choose("allow_always")}>Siempre para este asistente</PillButton>
      <PillButton disabled={answer.isPending} onClick={() => choose("allow_all_team_bots")}>Siempre para todo el equipo</PillButton>
    </DecisionPrompt>
  );
}
